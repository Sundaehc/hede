"""Decision rules for the 伊伴 new-product stocking report."""
from datetime import date, timedelta
from fractions import Fraction
from math import ceil

from domain.stock_portfolio import SEASONS, sale_seasons, style_year

BRAND = "eblan"
NEW_PRODUCT_DAYS = 30
WEEKLY_MINIMUM = 20
THREE_DAY_MINIMUM = 15
STOCKING_LOTS = (40, 60, 80, 100, 200)
RECENT_POSITIVE_DAYS = 2
NEXT_DAY_RATIO = 80
SPIKE_MULTIPLE = 2
SPIKE_EXTRA_PAIRS = 3
GROWTH_PERCENT = 130
DECLINE_PERCENT = 70
HOT_WEEKLY_SALES = 40
HOT_SELLING_DAYS = 5
SEASON_CONTROL_DAYS = 15
GROUP_LABELS = {"stocking": "新品提前备货", "size_risk": "断码预警", "watch": "重点观察次日销售"}
LIFECYCLE_LABELS = {"launch": "启动期", "growth": "加速期", "hot": "热销期", "steady": "平销期",
                    "control": "控量期", "decline": "衰退期", "ended": "结束期"}


def _season_end(launch, year, season):
    seasons = sale_seasons(season)
    if not seasons or any(name not in SEASONS for name in seasons) or len(seasons) == 4:
        return None
    archive_year = style_year(year)
    if not archive_year:
        return None
    year = int(archive_year)
    ends = sorted({"春": date(year, 5, 31), "夏": date(year, 8, 31), "秋": date(year, 11, 30),
                   "冬": date(year + 1, 1, 31)}[name] for name in seasons)
    if seasons in (("春", "夏"), ("秋", "冬")):
        return ends[-1]
    return next((end for end in ends if end >= launch), ends[-1])


def _lifecycle(week, last_three, previous_three, previous_week, season_end, cutoff):
    if season_end is not None:
        remaining = (season_end - cutoff).days
        if remaining < 0:
            return "ended"
        if remaining <= SEASON_CONTROL_DAYS:
            return "control"
    current_week = sum(week)
    if previous_week is not None:
        if previous_week <= 0:
            return "launch"
        if previous_three > 0 and current_week * 100 >= previous_week * GROWTH_PERCENT and last_three * 100 >= previous_three * GROWTH_PERCENT:
            return "growth"
        if previous_three > 0 and current_week * 100 <= previous_week * DECLINE_PERCENT and last_three * 100 <= previous_three * DECLINE_PERCENT:
            return "decline"
    if current_week >= HOT_WEEKLY_SALES and sum(quantity > 0 for quantity in week) >= HOT_SELLING_DAYS:
        return "hot"
    return "steady"


def _allocate_lot(names, sales, available, in_transit, demand, lot):
    positive_sales = sum(max(0, sales.get(name, 0)) for name in names)
    if not positive_sales:
        return {}
    weights = {name: max(0, Fraction(sales[name] * demand, positive_sales)
                     - available.get(name, 0) - in_transit.get(name, 0))
               for name in names if sales.get(name, 0) > 0}
    total = sum(weights.values())
    if total <= 0:
        return {}
    quotas = {name: weight * lot / total for name, weight in weights.items() if weight > 0}
    quantities = {name: int(quota) for name, quota in quotas.items()}
    by_remainder = sorted(quotas, key=lambda name: (-(quotas[name] - quantities[name]), name))
    for name in by_remainder[:lot - sum(quantities.values())]:
        quantities[name] += 1
    return {name: quantity for name, quantity in quantities.items() if quantity}


def stocking_decision(*, launch, cutoff, days, sizes, size_sales, available, in_transit,
                      stock_seen, unmatched_sizes, previous_window_complete=True,
                      prior_week_complete=True, total_available=None, total_transit=None, year=None, season=None,
                      business_day=None):
    if not launch or not 0 <= (cutoff - launch).days < NEW_PRODUCT_DAYS:
        return None
    history = [days.get(cutoff - timedelta(days=offset), 0) for offset in range(14)]
    week = history[:7]
    last_three, last_seven = sum(week[:3]), sum(week)
    if last_seven <= 0:
        return None
    current, previous = week[:2]
    prior_days = min(6, (cutoff - launch).days)
    baseline = Fraction(max(0, sum(week[1:])), max(1, prior_days))
    prior_baseline = Fraction(max(0, sum(history[2:8])), max(1, min(6, (cutoff - launch).days - 1)))
    spike = current >= SPIKE_MULTIPLE * baseline and current >= baseline + SPIKE_EXTRA_PAIRS
    previous_spike = previous >= SPIKE_MULTIPLE * prior_baseline and previous >= prior_baseline + SPIKE_EXTRA_PAIRS
    confirmed = (previous_window_complete and previous_spike
                 and current * 100 >= previous * NEXT_DAY_RATIO and current > prior_baseline)
    broken = [name for name in sizes if size_sales.get(name, 0) > 0 and name in available and available[name] <= 0]
    qualifies = last_seven >= WEEKLY_MINIMUM and last_three >= THREE_DAY_MINIMUM
    prior_qualified = (previous_window_complete and sum(history[1:8]) >= WEEKLY_MINIMUM
                       and sum(history[1:4]) >= THREE_DAY_MINIMUM
                       and sum(value > 0 for value in history[1:4]) >= RECENT_POSITIVE_DAYS)
    sustained = (sum(value > 0 for value in week[:3]) >= RECENT_POSITIVE_DAYS
                 and not previous_spike and (not spike or prior_qualified))
    stockable = qualifies and (sustained or confirmed)
    lifecycle = _lifecycle(week, last_three, sum(history[3:6]),
                           sum(history[7:14]) if prior_week_complete else None,
                           _season_end(launch, year, season), business_day or cutoff)
    if lifecycle == "ended" and not broken:
        return None
    demand = last_seven
    if lifecycle == "ended":
        demand = 0
    elif lifecycle in {"control", "decline"}:
        demand = ceil(Fraction(last_seven, 2))
    if broken:
        group = "size_risk"
    elif stockable:
        group = "stocking"
    elif spike or qualifies or confirmed:
        group = "watch"
    else:
        return None

    reason = f"近7天净销 {last_seven} 双，近3天净销 {last_three} 双。"
    if broken:
        reason += f"有净销量的尺码 {'、'.join(broken)} 可售库存已降至 0 或以下。"
    if confirmed:
        reason += f"前一日净销 {previous} 双，次日净销 {current} 双，达到首日 {NEXT_DAY_RATIO}% 且高于此前日均。"
        if not qualifies:
            reason += "近7天或近3天净销尚未达到备货门槛。"
    elif not stockable:
        if spike:
            reason += f"最新日净销 {current} 双，高于此前日均 {float(baseline):.1f} 双，等待下一日数据确认。"
        elif sum(value > 0 for value in week[:3]) < RECENT_POSITIVE_DAYS:
            reason += f"近3天还未达到 {RECENT_POSITIVE_DAYS} 个正净销日，暂不备货。"
        else:
            reason += "短期放量尚未通过次日复核，暂不备货。"
    on_hand = sum(available.values()) if total_available is None else total_available
    inbound = sum(in_transit.values()) if total_transit is None else total_transit
    coverage = on_hand + inbound if stock_seen else None
    shortage = max(0, demand - coverage) if coverage is not None else None
    allocation = {}
    if lifecycle == "ended":
        reason += "销售季已结束，停止常规备货。"
        shortage = 0
    elif lifecycle == "control":
        reason += "距季末不超过15天，仅观察缺口，暂停补单。"
    elif coverage is not None and shortage == 0:
        if group == "stocking":
            return None
        reason += f"可售及采购在途共 {coverage} 双，已覆盖 {demand} 双备货需求。"
    elif stockable:
        if coverage is None:
            reason += "缺少该色号的库存快照，未生成建议量。"
        elif unmatched_sizes:
            reason += "部分销量或库存无法匹配档案尺码，未生成建议量。"
        else:
            lot = next((quantity for quantity in STOCKING_LOTS if quantity >= shortage), STOCKING_LOTS[-1])
            allocation = _allocate_lot(sizes, size_sales, available, in_transit, demand, lot)
            if allocation:
                reason += f"需求 {demand} 双，可售及在途覆盖 {coverage} 双，缺口 {shortage} 双，按 {lot} 双档分码。"
                if shortage > lot:
                    reason += f"剩余 {shortage - lot} 双缺口需单独核对。"
            else:
                reason += "缺少有效的分码缺口，未生成建议量。"
    if lifecycle == "control" and group == "stocking":
        group = "watch"
    return {"group": group, "sales_7": last_seven, "sales_3": last_three, "sales_1": current,
            "broken_sizes": broken, "lifecycle": LIFECYCLE_LABELS[lifecycle], "demand": demand,
            "coverage": coverage, "shortage": shortage,
            "suggested_by_size": allocation, "suggested_quantity": sum(allocation.values()) or None, "reason": reason}
