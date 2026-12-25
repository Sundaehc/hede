"""Bounded, read-only recent sales and size stock; no raw sales-detail scans."""
from bisect import bisect_left
from collections import OrderedDict, defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from threading import Lock
from time import monotonic
from zlib import compress, decompress

import orjson
from sqlalchemy import inspect, select, text

from domain.size_group_schema import SIZE_GROUPS_TABLE, SIZE_GROUP_ITEMS_TABLE
from domain.brand_grading import EBLAN, GRADES, MEN, WOMEN
from domain.brand_replenishment import brand_plan, size_sales_metrics
from storage.brand_replenishment_facts import attach_metrics
from domain.excluded_skus import not_excluded_sku_condition
from domain.product_defaults import apply_product_defaults
from domain.stock_alerts import ArchiveMatcher, code, launch_day
from storage.stock_alert_facts import _sales_dates, _stock_sales_dates

_cache, _lock, _build_lock = OrderedDict(), Lock(), Lock()
TTL, MAX_BYTES = 120, 8 * 1024 * 1024
# Check each warehouse separately. Order commitments may legitimately exceed stock.
UNEXPLAINED_NEGATIVE = """max(CASE WHEN available_qty < 0 AND (
    actual_stock_qty >= 0 AND order_occupy_qty > actual_stock_qty
    AND available_qty = actual_stock_qty - order_occupy_qty
) IS NOT TRUE THEN 1 ELSE 0 END)"""


def negative_stock_check(columns):
    if {"actual_stock_qty", "order_occupy_qty"} <= columns:
        return UNEXPLAINED_NEGATIVE
    return "max(CASE WHEN available_qty < 0 THEN 1 ELSE 0 END)"


def _catalog(connection, repository, brand=None, *, overview=False, inspector=None, allocation=False,
             display_brand=None):
    products, groups = [], defaultdict(list)
    inspector = inspector if inspector is not None else inspect(connection)
    for key in ([brand] if brand else repository.product_archive_brands()):
        table = repository._table_for_brand(key)
        if not inspector.has_table(table.name):
            continue
        fields = ("id", "sku", "original_sku", "color_code", "barcode_build_rule", "size_range")
        if display_brand is None or key == display_brand:
            fields += ("product_name", "color", "supplier_name", "launch_date")
            fields += tuple(field for field in ("season_category", "year") if field in table.c)
            if display_brand in GRADES:
                fields += tuple(field for field in ("product_level", "group_name", "category") if field in table.c)
                if display_brand == MEN and "cost_price" in table.c:
                    fields += ("cost_price",)
            if overview:
                fields += tuple(field for field in ("upper_material", "category") if field in table.c and field not in fields)
            if allocation:
                fields += tuple(field for field in ("heel_height", "rear_heel_height") if field in table.c)
        selection = select(*(table.c[field] for field in fields)).where(
            table.c.deleted_at.is_(None), not_excluded_sku_condition(table.c.sku, table.c.original_sku))
        for row in connection.execute(selection).mappings():
            products.append(dict(row) | {"brand": key})
    if inspector.has_table(SIZE_GROUPS_TABLE.name) and inspector.has_table(SIZE_GROUP_ITEMS_TABLE.name):
        rows = connection.execute(select(SIZE_GROUPS_TABLE.c.name, SIZE_GROUP_ITEMS_TABLE.c.size_name,
            SIZE_GROUP_ITEMS_TABLE.c.barcode).join(SIZE_GROUP_ITEMS_TABLE,
            SIZE_GROUP_ITEMS_TABLE.c.size_group_id == SIZE_GROUPS_TABLE.c.id)
            .order_by(SIZE_GROUPS_TABLE.c.name, SIZE_GROUP_ITEMS_TABLE.c.sort_order, SIZE_GROUP_ITEMS_TABLE.c.id))
        for group, name, barcode in rows:
            groups[group].append({"name": str(name), "barcode": code(barcode)})
    return products, dict(groups)


def supplier_catalog(repository, brand):
    with repository.engine.connect() as connection:
        products, groups = _catalog(connection, repository, brand)
    suppliers = defaultdict(set)
    for item in products:
        if item["brand"] != brand or not code(item.get("sku")):
            continue
        apply_product_defaults(brand, item)
        supplier = str(item.get("supplier_name") or "").strip()
        if supplier:
            suppliers[supplier].add(str(item.get("size_range") or ""))
    return {supplier: {group: groups.get(group, []) for group in sorted(names)}
            for supplier, names in sorted(suppliers.items())}


def _stock_size_issues(group, mismatches):
    archive = f"档案尺码组「{group}」" if group else "商品档案未填写尺码组"
    issues = []
    for reason, details in sorted(mismatches.items()):
        observations = sorted(details)
        shown = "、".join(observations[:8])
        if len(observations) > 8:
            shown += f"等 {len(observations)} 项"
        available = sum(values[0] for values in details.values())
        transit = sum(values[1] for values in details.values())
        affected = f"涉及可售 {available} 双"
        if transit:
            affected += f"、采购在途 {transit} 双"
        issues.append(f"{archive}，{reason}：{shown}（{affected}）")
    return issues


def _aligned_overview_end(connection, brand, cutoff):
    if not cutoff:
        return None
    result = connection.execute(text("""SELECT summary.sales_date
        FROM factory_channel_sales_daily_summaries summary
        WHERE summary.brand = :brand AND summary.match_status = 'date_marker' AND summary.sales_date <= :cutoff
        AND EXISTS (SELECT 1 FROM jst_daily_sales jst WHERE jst.sales_date = summary.sales_date)
        AND EXISTS (SELECT 1 FROM vip_daily_sales vip WHERE vip.sales_date = summary.sales_date)
        ORDER BY summary.sales_date DESC LIMIT 1"""),
        {"brand": brand, "cutoff": cutoff}).scalar()
    return launch_day(result)


def _overview_stock_date(connection, inspector, stock_date, end):
    if not end or end == stock_date - timedelta(days=1):
        return stock_date, False
    # The full import replaces its previous batch. Historical daily stock uses
    # the explicit available quantity, but has no warehouse or transit fields.
    snapshot_date = end + timedelta(days=1)
    params = {"day": snapshot_date}
    if connection.execute(text("SELECT 1 FROM jst_full_stock WHERE sync_date = :day LIMIT 1"), params).scalar():
        return snapshot_date, False
    if inspector.has_table("jst_daily_stock") and connection.execute(text(
        "SELECT 1 FROM jst_daily_stock WHERE stock_date_value = :day LIMIT 1"), params).scalar():
        return snapshot_date, True
    return stock_date, False


def _coverage(connection, brand, first, last):
    if not first or not last or first > last:
        return {}
    coverage = {name: _sales_dates(connection, name, last, first) for name in ("jst_daily_sales", "vip_daily_sales")}
    coverage["factory_channel_sales_daily_summaries"] = list(connection.execute(text("""SELECT DISTINCT sales_date
        FROM factory_channel_sales_daily_summaries WHERE sales_date BETWEEN :start AND :end
        AND brand = :brand AND match_status = 'date_marker' ORDER BY sales_date"""),
        {"start": first, "end": last, "brand": brand}).scalars())
    if connection.dialect.name != "postgresql":
        coverage = {name: [launch_day(day) for day in dates] for name, dates in coverage.items()}
    return coverage


def smiley_sales(connection, end, launches_by_sku, *, covered=None, single_sku=None):
    """A missing day in the annual window must not invalidate a complete 180-day window."""
    if not end:
        return {}
    start, recent = end - timedelta(days=364), end - timedelta(days=179)
    if covered is None:
        covered = _coverage(connection, "smiley", start, end)
    restriction = "AND product_code = :sku" if single_sku is not None else ""
    rows = connection.execute(text(f"""SELECT product_code,
        sum(quantity) FILTER (WHERE sales_date >= :recent), sum(quantity)
        FROM factory_channel_sales_daily_summaries
        WHERE brand = :brand AND match_status = 'matched' AND sales_date BETWEEN :start AND :end
        {restriction} GROUP BY product_code"""),
        {"brand": "smiley", "start": start, "recent": recent, "end": end, "sku": single_sku})
    totals = {sku: (int(net180 or 0), int(net365 or 0)) for sku, net180, net365 in rows}
    result = {}
    for sku, launch in launches_by_sku.items():
        result[sku] = {}
        for days, first, value in zip((180, 365), (recent, start), totals.get(sku, (0, 0))):
            first = max(first, launch) if launch else first
            expected = (end - first).days + 1
            complete = expected > 0 and covered and all(
                len(dates) - bisect_left(dates, first) == expected for dates in covered.values())
            result[sku][f"sales_{days}"] = value if complete else None
    return result


def _load(connection, repository, brand, today, window_days, *, overview=False, shared=None,
          use_aligned_snapshot=False, allocation_rules=None):
    inspector = inspect(connection)
    products, groups = _catalog(connection, repository, overview=overview, inspector=inspector, display_brand=brand)
    matcher = ArchiveMatcher(products, {name: {size["barcode"] for size in sizes if size["barcode"]} for name, sizes in groups.items()})
    del products
    selected = {key: value for key, value in matcher.products.items() if key[0] == brand}
    options = {}
    if not overview:
        catalog = defaultdict(set)
        for item in selected.values():
            supplier = str(item.get("supplier_name") or "").strip()
            if supplier:
                catalog[supplier].add(str(item.get("size_range") or ""))
        options = {supplier: {group: groups.get(group, []) for group in sorted(names)} for supplier, names in sorted(catalog.items())}
    required = ("jst_full_stock", "jst_daily_sales", "vip_daily_sales", "factory_channel_sales_daily_summaries")
    missing = [name for name in required if not inspector.has_table(name)]
    base = {"window_days": window_days, "supplier_options": options, "stock_date": None, "sales_start": None,
            "sales_end": None, "ready": False, "unmatched_stock_rows": 0, "source_issues": []}
    if missing:
        return {**base, "items": [], "source_issues": ["缺少数据源：" + "、".join(missing)]}
    stock_date, jst_date, vip_date = map(launch_day, _stock_sales_dates(connection))
    end = (
        min(today - timedelta(days=1), stock_date - timedelta(days=1), jst_date, vip_date)
        if stock_date and jst_date and vip_date else None
    )
    historical_stock = False
    if use_aligned_snapshot:
        end = _aligned_overview_end(connection, brand, end)
        stock_date, historical_stock = _overview_stock_date(connection, inspector, stock_date, end)
    start = end - timedelta(days=window_days - 1) if end else None
    stocks, stock_sizes, transits, transit_sizes = (defaultdict(Decimal) for _ in range(4))
    warehouses, warehouse_sizes = defaultdict(Decimal), defaultdict(Decimal)
    branded = brand in GRADES and "gross_quantity" in {
        c["name"] for c in inspector.get_columns("factory_channel_sales_daily_summaries")}
    stock_columns = {c["name"] for c in inspector.get_columns("jst_full_stock")}
    include_warehouse = branded and brand != EBLAN
    has_warehouse = (branded or brand == "smiley") and not historical_stock and "purchase_warehouse_stock_qty" in stock_columns
    warehouse_sql = "sum(purchase_warehouse_stock_qty)" if has_warehouse else "0"
    seen, size_mismatches, unmatched = set(), defaultdict(lambda: defaultdict(dict)), 0
    explicit_sizes, unexplained_negative_stock, order_holds = defaultdict(set), set(), set()
    size_names, size_barcodes = defaultdict(set), defaultdict(set)
    for group, sizes in groups.items():
        for size in sizes:
            size_names[group, code(size["name"])].add(size["name"])
            if size["barcode"]:
                size_names[group, size["barcode"]].add(size["name"])
                size_barcodes[group, size["barcode"]].add(size["name"])
    negative_sql = negative_stock_check(stock_columns) if overview or brand == "smiley" or branded else "0"
    stock_query = """SELECT product_code, NULL, NULL, available_qty, 0, 0, 0
        FROM jst_daily_stock WHERE stock_date_value = :day""" if historical_stock else f"""SELECT product_code, style_code, size,
        sum(available_qty) AS available, sum(purchase_in_transit_qty) AS transit,
        {negative_sql} AS unexplained_negative, {warehouse_sql}
        FROM jst_full_stock WHERE sync_date = :day GROUP BY product_code, style_code, size"""
    rows = connection.execute(text(stock_query).execution_options(yield_per=5000), {"day": stock_date})
    for product_code, style_code, size, available, transit, unexplained_negative, warehouse in rows:
        identity = matcher.resolve(product_code, style_code)
        if identity is None:
            unmatched += 1
            continue
        if identity not in selected:
            continue
        item = selected[identity]
        seen.add(identity)
        available, transit = Decimal(str(available or 0)), Decimal(str(transit or 0))
        stocks[identity] += available
        if include_warehouse:
            warehouses[identity] += Decimal(str(warehouse or 0))
        transits[identity] += transit
        if unexplained_negative and (available < 0 or brand == "smiley" or branded):
            unexplained_negative_stock.add(identity)
        if (branded or brand == "smiley") and ((include_warehouse and Decimal(str(warehouse or 0)) < 0) or transit < 0):
            unexplained_negative_stock.add(identity)
        if branded and available < 0:
            order_holds.add(identity)
        group = str(item.get("size_range") or "")
        raw_size = code(size)
        named = size_names.get((group, raw_size)) if raw_size else None
        raw_code, prefix = code(product_code), item["barcode_base"]
        suffix = raw_code[len(prefix):] if raw_code.startswith(prefix) else ""
        encoded = size_barcodes.get((group, suffix)) if suffix else None
        # Explicit size and rule-based barcode parsing must agree when both resolve.
        matches = named & encoded if named and encoded else named or encoded
        if not matches or len(matches) != 1:
            if not historical_stock and (available or transit or (include_warehouse and warehouse)):
                observation = raw_size or f"无尺码（商品编码 {raw_code or '为空'}）"
                if not groups.get(group):
                    reason = "未配置可用尺码，聚水潭尺码无法匹配"
                elif named and encoded and not matches:
                    reason = "库存尺码与编码解析结果冲突"
                    observation = f"尺码 {raw_size}，编码 {raw_code} 对应 {'、'.join(sorted(encoded))}"
                elif matches:
                    reason = "聚水潭尺码或编码对应多个档案尺码"
                    observation = f"{observation} 对应 {'、'.join(sorted(matches))}"
                else:
                    reason = "聚水潭尺码在该组中无法匹配"
                quantities = size_mismatches[identity][reason].setdefault(observation, [Decimal(0), Decimal(0)])
                quantities[0] += available
                quantities[1] += transit
        else:
            size_name = next(iter(matches))
            if overview or brand == "smiley" or branded:
                explicit_sizes[identity].add(size_name)
            warehouse_sizes[identity, size_name] += Decimal(str(warehouse or 0))
            stock_sizes[identity, size_name] += available
            transit_sizes[identity, size_name] += transit
    rows.close()
    launch_dates = {}
    for key, item in selected.items():
        value = item.get("launch_date")
        if value not in launch_dates:
            launch_dates[value] = launch_day(value)
    launches = {key: launch_dates[item.get("launch_date")] for key, item in selected.items()}
    # The overview also checks lifetime coverage. Use the same date lookups for
    # both windows, and keep the separate cutoffs when the stock snapshot lags.
    historic_end = end if use_aligned_snapshot else (
        min(today - timedelta(days=1), jst_date, vip_date) if jst_date and vip_date else None
    )
    first, last = start, end
    if shared is not None and historic_end:
        active_launches = [launches[key] for key, qty in stocks.items()
                           if qty > 0 and launches[key] and launches[key] <= historic_end]
        first = min([*active_launches, *([start] if start else [])], default=None)
        last = historic_end
    if brand == "smiley" and end:
        first = min(first, end - timedelta(days=364))
    if branded and end:
        first = min(first, end - timedelta(days=370 if brand == MEN else 13))
        if brand != WOMEN:
            first = min(first, min((d for d in launches.values() if d and d <= end), default=end))
    coverage = _coverage(connection, brand, first, last)
    covered = {name: dates[:bisect_left(dates, end + timedelta(days=1))] for name, dates in coverage.items()} if end else {}
    if shared is not None:
        shared.update(matcher=matcher, inspector=inspector,
                      stock={key: qty for key, qty in stocks.items() if qty > 0},
                      stock_date=stock_date, sales_end=historic_end, coverage=coverage)
    sku_keys = {item["sku"]: key for key, item in selected.items()}
    ambiguous = set()
    if overview or brand == "smiley" or branded:
        sku_groups = defaultdict(list)
        for key, item in selected.items():
            sku_groups[item["sku"]].append(key)
        ambiguous = {key for keys in sku_groups.values() if len(keys) != 1 for key in keys}
        sku_keys = {sku: keys[0] for sku, keys in sku_groups.items() if len(keys) == 1}
    long_sales = smiley_sales(connection, end, {sku: launches[key] for sku, key in sku_keys.items()},
                              covered=covered) if brand == "smiley" else {}
    recent = defaultdict(lambda: defaultdict(int))
    sales, returns = defaultdict(Decimal), defaultdict(Decimal)
    if end:
        if overview:
            # One result per SKU, including zero-net SKUs with recorded sales rows.
            statement = text("""SELECT product_code,
                sum(quantity) AS net30, sum(quantity) FILTER (WHERE channel_group = 'clearance') AS clearance30,
                sum(quantity) FILTER (WHERE sales_date >= :recent) AS net7,
                sum(quantity) FILTER (WHERE sales_date >= :recent AND channel_group = 'clearance') AS clearance7
                FROM factory_channel_sales_daily_summaries
                WHERE brand = :brand AND match_status = 'matched' AND sales_date BETWEEN :start AND :end
                GROUP BY product_code""")
            params = {"brand": brand, "start": start, "end": end, "recent": end - timedelta(days=6)}
        else:
            statement = text("""SELECT product_code, sales_date, sum(quantity) AS net, sum(return_quantity) AS returns
                FROM factory_channel_sales_daily_summaries
                WHERE brand = :brand AND match_status = 'matched' AND sales_date BETWEEN :start AND :end
                GROUP BY product_code, sales_date""")
            params = {"brand": brand, "start": start, "end": end}
        with connection.execute(statement.execution_options(yield_per=5000), params) as rows:
            for row in rows.mappings():
                identity = sku_keys.get(row["product_code"])
                if identity is None:
                    continue
                if overview:
                    for window in (7, 30):
                        net = int(row[f"net{window}"] or 0)
                        clearance = int(row[f"clearance{window}"] or 0)
                        recent[identity][f"regular_{window}"] = net - clearance
                        recent[identity][f"clearance_{window}"] = clearance
                elif not launches[identity] or launch_day(row["sales_date"]) >= launches[identity]:
                    sales[identity] += Decimal(str(row["net"] or 0))
                    returns[identity] += Decimal(str(row["returns"] or 0))
    items = []
    for identity, item in selected.items():
        # Include sold-out products with recent sales, as well as stock/in-transit.
        windows = long_sales.get(item["sku"], {})
        if not (stocks[identity] or transits[identity] or warehouses[identity] or sales[identity] or returns[identity] or (overview and recent.get(identity))
                or (branded and identity in seen)
                or (brand == "smiley" and (identity in seen or any(windows.values()) or identity in ambiguous))):
            continue
        launch, issues = launches[identity], []
        item_start = max(start, launch) if start and launch else start
        observation_days = (end - item_start).days + 1 if end and item_start and item_start <= end else 0
        if not stock_date or identity not in seen:
            issues.append("缺少该商品的库存快照明细")
        if not end:
            issues.append("缺少有效日销截止日")
        elif not observation_days:
            issues.append("上市时间晚于日销截止日")
        else:
            for name, label in (("jst_daily_sales", "聚水潭日销"), ("vip_daily_sales", "唯品日销"),
                                ("factory_channel_sales_daily_summaries", "日销计算汇总")):
                dates = covered[name]
                count = len(dates) - bisect_left(dates, item_start)
                if count < observation_days:
                    issues.append(f"{label}缺少 {observation_days - count} 天")
        if identity in ambiguous:
            issues.append("档案货号重复，近销无法唯一匹配")
        group = str(item.get("size_range") or "")
        sizes = groups.get(group, [])
        items.append({"id": item["id"], "brand": brand, "sku": item["sku"], "original_sku": item.get("original_sku"),
                      "product_name": item.get("product_name"), "color": item.get("color"),
                      "supplier": str(item.get("supplier_name") or "").strip(), "size_group": group, "sizes": sizes,
                      "available_quantity": str(stocks[identity]), "purchase_in_transit": str(transits[identity]),
                      "stock_by_size": {size["name"]: str(stock_sizes[identity, size["name"]]) for size in sizes},
                      "transit_by_size": {size["name"]: str(transit_sizes[identity, size["name"]]) for size in sizes},
                      "net_sales": str(sales[identity]), "sales_returns": str(returns[identity]),
                      "season": item.get("season_category"), "year": item.get("year"), "category": item.get("category"),
                      "observation_days": observation_days, "issues": issues,
                      "size_issues": _stock_size_issues(group, size_mismatches.get(identity, {}))})
        if has_warehouse:
            items[-1]["purchase_warehouse_by_size"] = {
                size["name"]: str(warehouse_sizes[identity, size["name"]]) for size in sizes}
        if brand == "smiley":
            items[-1].update(sales_180=windows.get("sales_180"), sales_365=windows.get("sales_365"))
            if stock_date != today and not overview:
                items[-1]["size_issues"].append("库存快照非当日，暂停配码")
            if identity in unexplained_negative_stock:
                items[-1]["size_issues"].append("负可售库存与订单占用不符或采购在途异常，请核对库存")
            if not explicit_sizes[identity] and not items[-1]["size_issues"]:
                items[-1]["size_issues"].append("缺少可匹配的分码库存明细")
        if branded:
            items[-1].update(seen=identity in seen, explicit_sizes=sorted(explicit_sizes[identity]))
        if overview:
            items[-1].update(launch_date=launch.isoformat() if launch else None,
                season=item.get("season_category"), year=item.get("year"), upper_material=item.get("upper_material"),
                seen=identity in seen, explicit_sizes=sorted(explicit_sizes[identity]),
                unexplained_negative_stock=identity in unexplained_negative_stock, ambiguous_sales=identity in ambiguous,
                **{key: recent[identity][key] for key in ("regular_7", "clearance_7", "regular_30", "clearance_30")})
    notices = ["近 7/15/30 天净销量来自聚水潭、唯品日销生成的渠道日汇总，沿用唯品同商品同日去重；唯品日销未单列退货。",
               "分码日需求按使用者填写的尺码配比估算，并非实际尺码销量；近期无正净销量时不生成补货量。",
               "需求覆盖供应商交期加到货后的备货天数。按尺码目标需求减去库存，缺口逐码向上取整。",
               "在途仅展示聚水潭采购在途，不含调拨、退货在途；没有明确到货日期，默认不抵扣。勾选抵扣表示假设全部在途能按时到货。",
               "起订量按当前品牌同一供应商全部商品的有效补货建议合计，与搜索、分页无关；未达起订量只提示差额，不自动凑单。",
               "新增商品或修改货号后，历史销量匹配需等待已有渠道日汇总重建，本页刷新不会重建来源数据。"]
    if brand == "smiley":
        notices = ["分级使用聚水潭、唯品去重后的全渠道净销量。两个周期分别校验日销，缺日显示为 —，上市前不要求覆盖。",
                   "补单只看可售现货。逐码扣除现货和采购在途，不含调拨和退货在途。因订单占用产生的负可售数会抵减在途。",
                   "合码比例相加，其他尺码只计入现货总数。",
                   "未分级商品不补单。请核对采购到货时间，建议不会自动生成采购单。", *notices[-2:]]
    if branded:
        attach_metrics(connection, inspector, matcher, groups, items, brand, today, end, covered, warehouses,
                       warehouse_sizes, ambiguous, unexplained_negative_stock)
        candidates = {}
        for item in items:
            key = (brand, item["id"])
            m = item["brand_metrics"]
            m["order_holds_checked"] = not historical_stock and key in order_holds and key not in unexplained_negative_stock
            m["stale_stock"] = stock_date != today
            if (not allocation_rules or m["stale_stock"] or m["issues"] or m.get("stop")
                    or not item["sizes"] or item["size_issues"]):
                continue
            if brand == MEN and (m.get("original") not in ("S", "A", "B") or m["net7"] <= 0):
                continue
            if brand_plan(item, rules=allocation_rules, allocate_sizes=False)["suggested_quantity"]:
                candidates[key] = item
        if candidates:
            # One batch per channel in the same snapshot as the stock and velocity figures.
            from storage.stock_phase_two import _mens_shipments, _size_sales_batch

            if brand == MEN:
                samples = _mens_shipments(connection, inspector, matcher, list(candidates), groups, today,
                                          dates=coverage["jst_daily_sales"] if end == today - timedelta(days=1) else None)
                for key, sample in samples.items():
                    candidates[key]["brand_metrics"].update(sample)
            else:
                sizes = {key: item["sizes"] for key, item in candidates.items()}
                samples = _size_sales_batch(connection, inspector, matcher, sizes, today)
                for key, sample in samples.items():
                    metrics = size_sales_metrics(sample, [s["name"] for s in sizes[key]])
                    candidates[key]["brand_metrics"].update(metrics)
        base["brand_grades"] = list(GRADES[brand])
        notices = ["品牌规则使用固定销量窗口，沿用聚水潭与唯品按货号、日期去重。试算不创建采购单，也不修改等级或成本。",
                   {WOMEN: "以非清仓毛销量统计出单，含进货仓和已确认在途。核实正价期、活动、断码、退货与特殊起订量后再决定。",
                    MEN: "含进货仓，仅抵扣已确认到货。原等级决定能否追单，试评需校验唯品毛利及核心码。确认店铺及活动口径后再下单。",
                    EBLAN: "贡献暂按近14天非清仓净销排名，退货率取同期，含唯品明细退货。累计售罄为渠道汇总与采购入库估算，早期唯品退货和连续两周未达标需复核。"}[brand]]
    if stock_date and stock_date < today:
        notices.append(f"库存快照为 {stock_date}，请核对库存时效。")
    if end and end < today - timedelta(days=1):
        notices.append(f"销量截至 {end}，未更新至昨日，结果仅供参考。")
    return {**base, "items": items, "stock_date": str(stock_date) if stock_date else None,
            "sales_start": str(start) if start else None, "sales_end": str(end) if end else None,
            "ready": bool(stock_date and end), "unmatched_stock_rows": unmatched, "source_issues": notices,
            **({"stock_detail_available": not historical_stock, "window_complete": {str(window): bool(end and covered and all(
                len(dates) - bisect_left(dates, end - timedelta(days=window - 1)) == window
                for dates in covered.values())) for window in (7, 30)}} if overview else {})}


def load_replenishment_facts(repository, brand, *, window_days=30, refresh=False, today=None, overview=False,
                             allocation_rules=None):
    today = today or datetime.now(timezone(timedelta(hours=8))).date()
    key = (id(repository.engine), brand, today, window_days, overview,
           orjson.dumps(allocation_rules, option=orjson.OPT_SORT_KEYS) if allocation_rules else None)

    def cached():
        with _lock:
            hit = _cache.get(key)
            if hit and monotonic() - hit[0] < TTL:
                _cache.move_to_end(key)
                return orjson.loads(decompress(hit[1]))

    if not refresh:
        hit = cached()
        if hit is not None:
            return hit
    with _build_lock:
        if not refresh:
            hit = cached()
            if hit is not None:
                return hit
        with repository.engine.connect().execution_options(isolation_level="REPEATABLE READ") as connection, connection.begin():
            connection.execute(text("SET TRANSACTION READ ONLY"))
            connection.execute(text("SET LOCAL statement_timeout = '25s'"))
            result = _load(connection, repository, brand, today, window_days, overview=overview, allocation_rules=allocation_rules)
        encoded = compress(orjson.dumps(result), level=1)
        with _lock:
            _cache.pop(key, None)
            if len(encoded) <= MAX_BYTES:
                _cache[key] = monotonic(), encoded
            while _cache and (len(_cache) > 4 or sum(len(entry[1]) for entry in _cache.values()) > MAX_BYTES):
                _cache.popitem(last=False)
        return result
