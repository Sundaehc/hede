"""Load a bounded, read-only snapshot for the 伊伴 stocking report."""
from collections import Counter, defaultdict
from datetime import timedelta
from threading import Lock
from time import monotonic

from sqlalchemy import func, inspect, null, select, text

from domain.factory_channel_sales import is_clearance_channel, platform_name, shop_channel_key
from domain.new_product_stocking import BRAND, GROUP_LABELS, NEW_PRODUCT_DAYS, stocking_decision
from domain.stock_alerts import ArchiveMatcher, launch_day
from domain.vip_schema import VIP_DAILY_TABLE
from storage.fine_table_compass import compass_metric_column
from storage.seasonal_analysis_facts import _indexed_sales_codes
from storage.stock_alert_facts import _sales_dates
from storage.stock_alert_tasks import business_today
from storage.stock_phase_two import _size_from_source
from storage.stock_replenishment_facts import _catalog

_cache_lock = Lock()
_cached = None


def _sales(connection, inspector, matcher, targets, groups, params, window_start):
    daily, by_size, shops = defaultdict(Counter), defaultdict(Counter), defaultdict(set)
    unmatched = set()
    vip_days = set()
    mappings = {}
    if inspector.has_table("product_goods_shop_channel_mappings"):
        mappings = {shop_channel_key(shop): channel for shop, channel in connection.execute(text(
            "SELECT shop_name, channel FROM product_goods_shop_channel_mappings WHERE brand = :brand"), {"brand": BRAND})}

    def add(key, day, goods, spec, barcode, quantity, shop, *, explicit=False):
        if not quantity:
            return
        product = matcher.products[key]
        daily[key][day] += quantity
        if day < window_start:
            return
        size = _size_from_source(groups.get(product["size_range"], []), spec, barcode or goods, product, explicit=explicit)
        if size:
            by_size[key][size] += quantity
        else:
            unmatched.add(key)
        if shop:
            shops[key].add(shop)

    with connection.execute(text("""SELECT sales_date, goods_code, style_code, size_name, barcode,
        sum(coalesce(sales_quantity, 0) - coalesce(return_quantity, 0))
        FROM vip_daily_sales WHERE sales_date BETWEEN :start AND :end
        AND (goods_code = ANY(:codes) OR style_code = ANY(:codes) OR barcode = ANY(:codes))
        GROUP BY sales_date, goods_code, style_code, size_name, barcode""").execution_options(yield_per=5000), params) as rows:
        for day, goods, style, spec, barcode, quantity in rows:
            key = matcher.resolve(barcode or goods, goods, style)
            if key in targets and day >= targets[key]:
                vip_days.add((key, day))
                add(key, day, goods, spec, barcode, quantity, "唯品会", explicit=True)

    with connection.execute(text("""SELECT sales_date, product_code, style_code, color_spec, barcode, channel,
        sum(coalesce(net_sales_quantity, coalesce(sales_quantity, 0) - coalesce(return_quantity, 0)))
        FROM jst_daily_sales WHERE sales_date BETWEEN :start AND :end
        AND (product_code = ANY(:codes) OR style_code = ANY(:codes) OR barcode = ANY(:codes))
        AND coalesce(channel, '') NOT ILIKE '%采购%' AND coalesce(channel, '') NOT ILIKE '%-公司'
        AND coalesce(channel, '') NOT ILIKE '%VMI%'
        GROUP BY sales_date, product_code, style_code, color_spec, barcode, channel""").execution_options(yield_per=5000), params) as rows:
        for day, goods, style, spec, barcode, shop, quantity in rows:
            key = matcher.resolve(barcode or goods, goods, style)
            if key not in targets or day < targets[key]:
                continue
            platform = platform_name(shop, mappings)
            if is_clearance_channel(shop, platform) or (platform in {"唯品", "唯品会"} and (key, day) in vip_days):
                continue
            add(key, day, goods, spec, barcode, quantity, shop)
    return daily, by_size, shops, unmatched


def _stock(connection, matcher, targets, groups, stock_date):
    available, transit = Counter(), Counter()
    size_stock, size_transit = defaultdict(Counter), defaultdict(Counter)
    unmatched = set()
    codes = _indexed_sales_codes(matcher, targets, matcher.source_codes(targets))
    with connection.execute(text("""SELECT product_code, style_code, size,
        sum(available_qty), sum(purchase_in_transit_qty) FROM jst_full_stock
        WHERE sync_date = :day AND (product_code = ANY(:codes) OR style_code = ANY(:codes))
        GROUP BY product_code, style_code, size""").execution_options(yield_per=5000),
        {"day": stock_date, "codes": codes}) as rows:
        for goods, style, spec, on_hand, incoming in rows:
            key = matcher.resolve(goods, style)
            if key not in targets:
                continue
            available[key] += on_hand or 0
            transit[key] += incoming or 0
            product = matcher.products[key]
            size = _size_from_source(groups.get(product["size_range"], []), spec, goods, product, explicit=True)
            if size:
                size_stock[key][size] += on_hand or 0
                size_transit[key][size] += incoming or 0
            elif on_hand or incoming:
                unmatched.add(key)
    return available, transit, size_stock, size_transit, unmatched


def _product_metadata(connection, inspector, repository, items):
    if not items:
        return
    table = repository._table_for_brand(BRAND)
    main_style = (compass_metric_column(func.trim(table.c.sku), "main_style")
                  if inspector.has_table(VIP_DAILY_TABLE.name) else null())
    statement = select(table.c.id, table.c.product_level, main_style).where(
        table.c.id.in_([item["id"] for item in items]))
    metadata = {product_id: (level, style) for product_id, level, style in connection.execute(statement)}
    for item in items:
        item["level"], item["main_style"] = metadata.get(item["id"], (None, None))


def _load(connection, repository, today):
    result = {"brand": BRAND, "ready": False, "sales_start": None, "sales_end": None, "stock_date": None,
              "items": [], "counts": dict.fromkeys(GROUP_LABELS, 0), "suggested_quantity": 0, "notices": []}
    inspector = inspect(connection)
    sources = ("jst_daily_sales", "vip_daily_sales")
    missing = [name for name in (*sources, "jst_full_stock", repository._table_for_brand(BRAND).name)
               if not inspector.has_table(name)]
    notices = result["notices"]
    if missing:
        notices.append("缺少数据源：" + "、".join(missing))
        return result
    if "return_quantity" not in {column["name"] for column in inspector.get_columns("vip_daily_sales")}:
        notices.append("唯品日销缺少退货件数字段，暂无法计算净销。")
        return result
    yesterday = today - timedelta(days=1)
    date_sets = [set(_sales_dates(connection, source, yesterday, yesterday - timedelta(days=36))) for source in sources]
    common = date_sets[0] & date_sets[1]
    end = max(common, default=None)
    stock_date = connection.execute(text("SELECT max(sync_date) FROM jst_full_stock WHERE sync_date <= :today"),
                                    {"today": today}).scalar()
    if stock_date:
        result["stock_date"] = stock_date.isoformat()
    if not end or not stock_date:
        notices.append("缺少可对齐的聚水潭、唯品日销或聚水潭库存快照。")
        return result
    start = end - timedelta(days=6)
    history_start = end - timedelta(days=13)
    result.update(ready=True, sales_start=start.isoformat(), sales_end=end.isoformat())
    if end < yesterday:
        notices.append(f"日销未更新至 {yesterday}，当前使用两边均已同步的 {end}。")
    if stock_date < today:
        notices.append(f"库存取 {stock_date} 快照。")
    missing_days = {start + timedelta(days=offset) for offset in range(7)} - common
    if missing_days:
        notices.append("日销窗口缺少 " + "、".join(day.isoformat() for day in sorted(missing_days)) + "，涉及这些日期的新品暂不判断。")
    previous_week_missing = {history_start + timedelta(days=offset) for offset in range(7)} - common

    archive, groups = _catalog(connection, repository, inspector=inspector, display_brand=BRAND)
    matcher = ArchiveMatcher(archive, {name: {size["barcode"] for size in sizes if size["barcode"]}
                                      for name, sizes in groups.items()})
    targets = {}
    for key, product in matcher.products.items():
        if key[0] != BRAND:
            continue
        launch = launch_day(product.get("launch_date"))
        if launch and 0 <= (end - launch).days < NEW_PRODUCT_DAYS and not any(day >= launch for day in missing_days):
            targets[key] = launch
    if not targets:
        return result
    params = {"start": max(history_start, min(targets.values())), "end": end,
              "codes": _indexed_sales_codes(matcher, targets, matcher.source_codes(targets))}
    daily, size_sales, shops, unmatched_sales = _sales(connection, inspector, matcher, targets, groups, params, start)
    if not daily:
        return result
    available, transit, size_stock, size_transit, unmatched_stock = _stock(connection, matcher, daily, groups, stock_date)
    items = result["items"]
    for key, days in daily.items():
        product = matcher.products[key]
        sizes = [size["name"] for size in groups.get(product["size_range"], [])]
        decision = stocking_decision(launch=targets[key], cutoff=end, days=days, sizes=sizes,
            size_sales=size_sales[key], available=size_stock[key], in_transit=size_transit[key],
            stock_seen=key in available, unmatched_sizes=key in unmatched_sales or key in unmatched_stock,
            previous_window_complete=start - timedelta(days=1) in common or targets[key] >= start,
            prior_week_complete=not any(day >= targets[key] for day in previous_week_missing),
            total_available=available.get(key), total_transit=transit.get(key),
            year=product.get("year"), season=product.get("season_category"), business_day=today)
        if decision is None:
            continue
        items.append({**decision, "id": product["id"], "sku": product["sku"], "original_sku": product["original_sku"],
            "product_name": product["product_name"], "color": product["color"], "season": product.get("season_category"),
            "year": product.get("year"), "launch_date": targets[key].isoformat(), "shops": sorted(shops[key]),
            "available": available.get(key), "in_transit": transit.get(key),
            "sizes": [{"name": name, "sales": size_sales[key][name], "available": size_stock[key].get(name),
                       "in_transit": size_transit[key].get(name)} for name in sizes],
            "daily_sales": [{"day": day.isoformat(), "quantity": days.get(day, 0) if day >= targets[key] else None}
                            for day in (start + timedelta(days=offset) for offset in range(7))]})
        result["counts"][decision["group"]] += 1
        result["suggested_quantity"] += decision["suggested_quantity"] or 0
    _product_metadata(connection, inspector, repository, items)
    items.sort(key=lambda item: (-item["sales_7"], item["sku"], item["id"]))
    return result


def load_new_product_stocking(repository, *, refresh=False):
    global _cached
    today = business_today()
    key = repository.engine, today
    with _cache_lock:
        if not refresh and _cached and _cached[0] == key and monotonic() - _cached[1] < 120:
            return _cached[2]
        with repository.engine.connect().execution_options(isolation_level="REPEATABLE READ") as connection, connection.begin():
            connection.execute(text("SET TRANSACTION READ ONLY"))
            connection.execute(text("SET LOCAL statement_timeout = '25s'"))
            result = _load(connection, repository, today)
        _cached = key, monotonic(), result
        return result
