"""Batch reads for shoe-brand decisions. All dates share the stock snapshot cutoff."""
from bisect import bisect_left, bisect_right
from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import text

from domain.brand_grading import EBLAN, MEN, WOMEN, price_review, season_days
from domain.brand_replenishment import eu_size, mens_demand
from domain.factory_channel_sales import platform_name, product_for_sale, product_index
from domain.stock_alerts import launch_day
from domain.stock_portfolio import style_year


def _complete(coverage, start, end):
    return start <= end and bool(coverage) and all(
        bisect_right(dates, end) - bisect_left(dates, start) == (end - start).days + 1
        for dates in coverage.values())


def _windows(conn, brand, end, launches):
    recent = end - timedelta(days=6)
    last_year = end.replace(year=end.year - 1, day=28 if (end.month, end.day) == (2, 29) else end.day)
    summer = end.year - int(end.month < 4)
    params = {"brand": brand, "end": end, "week": recent, "three": end - timedelta(days=2),
              "five": end - timedelta(days=4), "two": end - timedelta(days=13),
              "month": end - timedelta(days=29), "four": end - timedelta(days=27),
              "prior": last_year, "prior_start": last_year - timedelta(days=6),
              "april": date(summer, 4, 1), "sept": date(summer, 9, 30)}
    params["start"] = {"cbanner_womens": recent, MEN: min(params["prior_start"], params["april"]),
                       EBLAN: params["two"]}[brand]
    if brand != WOMEN:
        params["start"] = min(params["start"], min((d for d in launches.values() if d), default=end))
    # Aggregate once per SKU/day before counting days with sales across channels.
    rows = conn.execute(text("""WITH days AS (
        SELECT product_code, sales_date, sum(gross_quantity) gross,
          sum(CASE WHEN channel_group != 'clearance' THEN gross_quantity ELSE 0 END) regular,
          sum(CASE WHEN channel_group != 'clearance' THEN quantity ELSE 0 END) net,
          sum(CASE WHEN channel_group != 'clearance' THEN return_quantity ELSE 0 END) returned,
          sum(quantity) all_net
        FROM factory_channel_sales_daily_summaries
        WHERE brand=:brand AND match_status='matched' AND sales_date BETWEEN :start AND :end
        GROUP BY product_code,sales_date)
        SELECT product_code,
          sum(gross) FILTER (WHERE sales_date >= :week) week,
          sum(regular) FILTER (WHERE sales_date >= :week) regular,
          count(*) FILTER (WHERE sales_date >= :week AND regular>0) selling,
          count(*) FILTER (WHERE sales_date >= :five AND regular>0) last5,
          sum(regular) FILTER (WHERE sales_date >= :three) last3,
          sum(net) FILTER (WHERE sales_date >= :week) net7,
          sum(net) FILTER (WHERE sales_date >= :two) net14,
          sum(regular) FILTER (WHERE sales_date >= :two) gross14,
          sum(returned) FILTER (WHERE sales_date >= :two) returns14,
          sum(gross) FILTER (WHERE sales_date >= :two AND sales_date < :week) prev,
          sum(net) FILTER (WHERE sales_date >= :four AND sales_date < :week) net21,
          sum(net) FILTER (WHERE sales_date BETWEEN :prior_start AND :prior) prior_net,
          sum(gross) FILTER (WHERE sales_date >= :month) AS "month",
          sum(gross) FILTER (WHERE sales_date BETWEEN :april AND :sept) summer,
          sum(gross) history, sum(all_net) lifetime, min(sales_date) first_sale
        FROM days GROUP BY product_code"""), params)
    result = {}
    for row in rows.mappings():
        result[row["product_code"]] = {k: int(v or 0) for k, v in row.items() if k not in ("product_code", "first_sale")}
        result[row["product_code"]]["first_sale"] = launch_day(row["first_sale"])
    return result, params


def _receipts(conn, inspector, matcher, brand, keys, end):
    totals = defaultdict(int)
    delayed = set()
    if not inspector.has_table("mv_jst_purchase_inbound_age_reference") or not keys:
        return totals, delayed
    codes = matcher.source_codes(keys)
    for goods, style, original, received, last in conn.execute(text("""SELECT goods_code,style_color_code,
        original_sku,received_quantity,last_inbound_date FROM mv_jst_purchase_inbound_age_reference
        WHERE goods_code=ANY(:codes) OR style_color_code=ANY(:codes) OR original_sku=ANY(:codes)"""), {"codes": codes}):
        key = matcher.resolve(goods, style, original)
        if key and key[0] == brand:
            totals[key] += int(received or 0)
            if last and last > end:
                delayed.add(key)
    return totals, delayed


def _mens_clearance(conn, inspector, end, products):
    """Only use explicit shop mappings. Generic clearance also contains livestreams."""
    if not inspector.has_table("product_goods_shop_channel_mappings"):
        return {}
    shops = [shop for shop, channel in conn.execute(text("""SELECT shop_name,channel
        FROM product_goods_shop_channel_mappings WHERE brand=:brand"""), {"brand": MEN})
        if shop and platform_name(channel) == "拼多多清仓"]
    if not shops:
        return {}
    by_sku, by_prefix, styles = product_index(products)
    evidence = defaultdict(set)
    rows = conn.execute(text("""SELECT DISTINCT product_code,style_code,channel FROM jst_daily_sales
        WHERE channel=ANY(:shops) AND sales_date<=:end AND sales_quantity>0"""), {"shops": shops, "end": end})
    for goods, style, channel in rows:
        product = product_for_sale(goods, style, by_sku=by_sku, by_prefix=by_prefix, unique_style_matches=styles)
        if product:
            evidence[product["sku"]].add(channel)
    return {sku: sorted(names) for sku, names in evidence.items()}


def _recent_vip_returns(conn, inspector, params, products):
    """Channel summaries only deduct JST returns. Match the same VIP product keys."""
    counts = defaultdict(int)
    if "return_quantity" not in {col["name"] for col in inspector.get_columns("vip_daily_sales")}:
        return counts
    by_sku, by_prefix, styles = product_index(products)
    rows = conn.execute(text("""SELECT goods_code,style_code,sum(return_quantity)
        FROM vip_daily_sales WHERE sales_date BETWEEN :two AND :end AND return_quantity>0
        GROUP BY goods_code,style_code"""), params)
    for goods, style, value in rows:
        product = product_for_sale(goods, style, by_sku=by_sku, by_prefix=by_prefix, unique_style_matches=styles)
        if product:
            counts[product["sku"]] += int(value)
    return counts


def _prices(conn, inspector, params, products, prior_ok):
    prices = {}
    vip = defaultdict(lambda: {"week": 0, "net21": 0, "prior_net": 0, "amount": 0, "low": None})
    if inspector.has_table("vip_product_ops"):
        prices = dict(conn.execute(text("""SELECT goods_code,min(vip_price) FROM vip_product_ops
            GROUP BY goods_code HAVING min(vip_price)=max(vip_price)""")).all())
    if {"lowest_take_home_price", "sales_amount", "sales_quantity", "goods_code"} <= {
            c["name"] for c in inspector.get_columns("vip_daily_sales")}:
        by_sku, by_prefix, styles = product_index(products)
        rows = conn.execute(text("""SELECT goods_code,style_code,
                   min(lowest_take_home_price) FILTER (WHERE sales_date>=:week AND lowest_take_home_price>0),
                   sum(sales_amount) FILTER (WHERE sales_date>=:week),
                   sum(sales_quantity) FILTER (WHERE sales_date>=:week),
                   sum(sales_quantity) FILTER (WHERE sales_date>=:four AND sales_date<:week),
                   sum(sales_quantity) FILTER (WHERE sales_date<=:prior)
                   FROM vip_daily_sales WHERE sales_date BETWEEN :start_price AND :end
                   OR sales_date BETWEEN :prior_start AND :prior GROUP BY goods_code,style_code"""),
                   {**params, "start_price": params["four"] if prior_ok else params["week"]})
        for goods, style, low, amount, sold, prior21, prior in rows:
            product = product_for_sale(goods, style, by_sku=by_sku, by_prefix=by_prefix, unique_style_matches=styles)
            if not product:
                continue
            data = vip[product["sku"]]
            if low is not None:
                data["low"] = min(low, data["low"] or low)
            data["amount"] += amount or 0
            data["week"] += int(sold or 0)
            data["net21"] += int(prior21 or 0)
            data["prior_net"] += int(prior or 0)
    return prices, vip


def _arrivals(conn, inspector, matcher, brand, groups, today, items):
    from storage.stock_phase_two import _order_progress

    if not inspector.has_table("stock_confirmed_arrivals"):
        return
    ids = set(conn.execute(text("""SELECT DISTINCT product_id FROM stock_confirmed_arrivals
        WHERE brand=:brand AND eta>=:today"""), {"brand": brand, "today": today}).scalars())
    if not ids:
        return
    orders = _order_progress(conn, inspector, matcher, brand, groups, today, shortlist=ids)
    remaining = {}
    for order in sorted(orders or [], key=lambda row: (row["confirmation"] or {}).get("eta") or date.max):
        entry = order["confirmation"]
        item = items.get(order["product_id"])
        if not item or not entry or not entry["credible"]:
            continue
        if brand == MEN and entry["eta"] <= today:
            continue
        limits = remaining.setdefault(item["id"], {k: int(float(v)) for k, v in item["transit_by_size"].items()})
        sizes = {}
        for n, value in entry["sizes"].items():
            sizes[n] = max(0, min(int(value), limits.get(n, 0)))
            limits[n] = limits.get(n, 0) - sizes[n]
        if sum(sizes.values()):
            item["brand_metrics"].setdefault("arrivals", []).append({"day": (entry["eta"] - today).days, "sizes": sizes})


def _rank(items):
    eligible = [item["brand_metrics"] for item in items if not item["brand_metrics"]["issues"]
                and item["brand_metrics"].get("gross14", 0) > 0]
    sales = sorted(-m["net14"] for m in eligible)
    for m in eligible:
        m["rank"] = 100 * (1 + bisect_left(sales, -m["net14"])) / len(sales)
    gross = sum(m["gross14"] for m in eligible)
    average = 100 * sum(m["returns14"] for m in eligible) / gross if gross else None
    for m in eligible:
        m["avg_return"] = average
        m["return_rate"] = 100 * m["returns14"] / m["gross14"]


def attach_metrics(conn, inspector, matcher, groups, items, brand, today, end, coverage, warehouses,
                   warehouse_sizes, ambiguous, bad_stock):
    keys = [(brand, i["id"]) for i in items]
    products = matcher.products
    launches = {k: launch_day(products[k].get("launch_date")) for k in keys}
    overrides = {}
    if inspector.has_table("product_goods_overrides"):
        overrides = {row["product_id"]: row for row in conn.execute(text("""SELECT product_id,product_role,
            product_type,clearance FROM product_goods_overrides WHERE brand=:brand"""), {"brand": brand}).mappings()}
    if not end:
        for i in items:
            i["brand_metrics"] = {"issues": ["缺少日销截止日"]}
        return
    windows, params = _windows(conn, brand, end, launches)
    prior_ok = _complete(coverage, params["prior_start"], params["prior"])
    if brand == EBLAN:
        receipts, delayed = _receipts(conn, inspector, matcher, brand, keys, end)
        vip_returns = _recent_vip_returns(conn, inspector, params, [p for k, p in products.items() if k[0] == brand])
    if brand == MEN:
        men = [p for k, p in products.items() if k[0] == MEN]
        prices, vip = _prices(conn, inspector, params, men, prior_ok)
        clearance = _mens_clearance(conn, inspector, end, men)
    summer_ok = _complete(coverage, params["april"], params["sept"])
    for item, key in zip(items, keys):
        product, launch = products[key], launches[key]
        m = dict.fromkeys(("week", "regular", "selling", "last5", "last3", "net7", "net14", "gross14",
                           "returns14", "prev", "net21", "prior_net", "month", "summer", "history", "lifetime"), 0)
        m.update(windows.get(item["sku"], {}))
        item["brand_metrics"] = m
        errors = m["issues"] = []
        age = (end - launch).days + 1 if launch else None
        m.update(age=age, season=str(product.get("season_category") or ""),
                 style=" ".join(str(product.get(k) or "") for k in ("category", "product_name", "group_name")),
                 original=str(product.get("product_level") or "").strip().upper(),
                 warehouse=int(warehouses[key]), warehouse_sizes={s["name"]: int(warehouse_sizes[key, s["name"]])
                 for s in item["sizes"] if brand != EBLAN and warehouse_sizes[key, s["name"]]})
        override = overrides.get(item["id"], {})
        status = " ".join(str(override.get(k) or "") for k in ("product_role", "product_type", "clearance"))
        if any(s in status for s in ("停产", "已取消", "不补", "淘汰", "停款", "清仓")) or override.get("clearance") == "是":
            m["stop"] = "档案标记清仓、停款或不补，停止追单"
        m["test"] = any(s in status for s in ("测款", "测试", "滞销"))
        if key in ambiguous:
            errors.append("档案货号重复")
        if not item["seen"] or key in bad_stock:
            errors.append("缺少库存快照或负库存异常")
        required = params["two"] if brand == EBLAN else params["week"]
        if not _complete(coverage, max(launch or required, required), end):
            errors.append("品牌销量窗口缺日或上市日晚于截止日")
        first_sale = m.pop("first_sale", None)
        if launch and first_sale and first_sale < launch:
            m["prelaunch"] = True
            if 0 < age < (14 if brand == EBLAN else 7):
                errors.append("上市前存在销售，核对首上日及有效销售天数")
        if brand == WOMEN:
            m["week"] = m["regular"]
        elif brand == MEN:
            year = int(style_year(product.get("year")) or 0) or None
            m.update(current_year=year == end.year, older=bool(year and year < end.year),
                     future_year=bool(year and year > end.year), winter_review=end.month in (10, 11, 12, 1, 2, 3),
                     month_ok=_complete(coverage, max(launch or params["month"], params["month"]), end))
            if not summer_ok:
                m["summer"] = None
            if not launch or not _complete(coverage, launch, end):
                m["history"] = None
            sales = vip[item["sku"]]
            m["pdd_clearance"] = clearance.get(item["sku"], [])
            m["vip7"] = sales["week"]
            if prior_ok and _complete(coverage, params["four"], end) and launch and launch <= params["prior_start"]:
                m["comparison"] = float(mens_demand(m["net7"], sales["week"], 7) * .5
                                        + mens_demand(m["net21"], sales["net21"], 21) * .3
                                        + mens_demand(m["prior_net"], sales["prior_net"], 7) * .2)
            sku = item.get("original_sku") or item["sku"]
            average = sales["amount"] / sales["week"] if sales["week"] > 0 else None
            flags, missing, _ = price_review(product.get("cost_price"), prices.get(sku), sales["low"], average)
            m.update(risks=flags, missing_prices=missing)
        else:
            left = season_days(today, m["season"])
            m.update(remaining=left, in_season=bool(left))
            returns = vip_returns[item["sku"]]
            m["returns14"] += returns
            m["net14"] -= returns
            m["lifetime"] -= returns
            if key in delayed:
                m["sell_issue"] = "最近入库晚于日销截止日，请核实净售罄"
            elif launch and _complete(coverage, launch, end) and receipts[key] > 0 and not m.get("prelaunch"):
                if 0 <= m["lifetime"] <= receipts[key]:
                    m["sell"] = 100 * m["lifetime"] / receipts[key]
                else:
                    m["sell_issue"] = "累计净销与入库量不符，核对采购入库及退货"
            by_size = {eu_size(n): float(v) for n, v in item["stock_by_size"].items() if n in item["explicit_sizes"]}
            if all(n in by_size for n in ("36", "37", "38")) and not item["size_issues"]:
                m["core"] = 100 * sum(by_size[n] > 0 for n in ("36", "37", "38")) / 3
    if brand == EBLAN:
        _rank(items)
    else:
        _arrivals(conn, inspector, matcher, brand, groups, today, {i["id"]: i for i in items})
