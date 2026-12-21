"""Brand-specific trials. No grade or cost is persisted."""
from datetime import date
from decimal import Decimal

from domain.stock_portfolio import sale_seasons
from domain.stock_brand_rules import DEFAULTS, MEN, WOMEN, EBLAN

GRADES = {
    MEN: (*"SABCDEF", "无库存", "待核对"),
    WOMEN: ("好卖", "一般", "较差", "新品观察", "待核对"),
    EBLAN: (*"SABCD", "测试T", "待核对"),
}


def price_review(cost, price, low, average, profit=None, discounted=None):
    """Return only risk signals. Missing or ambiguous source values must be passed as None."""
    cost, price, low, average, profit, discounted = [
        Decimal(str(v)) if v is not None else None for v in (cost, price, low, average, profit, discounted)]
    flags, missing, margin = [], [], None
    for name, value in (("表价", price), ("到手价", low), ("成交均价", average)):
        if not cost or cost <= 0 or not value or value <= 0:
            missing.append(name)
        elif value < cost * 2:
            flags.append(name)
    if ("表价" not in missing and profit is not None and discounted is not None
            and abs(profit - (price * Decimal("0.5036") - 20 - discounted)) < Decimal("0.02")):
        margin = (profit + discounted - cost) / price
    return flags, missing, margin


def _initial_mens(m, qty, margin, off, rules):
    week, regular, prev, month, history = (m.get(k) for k in ("week", "regular", "prev", "month", "history"))
    if off:
        summer = m.get("summer")
        if summer is None:
            return "待核对"
        if summer >= rules["summer_high"]:
            return "B" if qty * 10 <= summer * 7 else "C"
        if summer >= rules["summer_low"]:
            return "D"
        return "待核对" if history is None else "E" if history else "F"
    if regular >= rules["s_sales"] and prev >= rules["s_prev"] and margin * 100 >= rules["s_margin"]:
        return "S"
    if regular >= rules["a_sales"]:
        return "A" if margin * 100 >= rules["a_margin"] else "B"
    if month == 0:
        return "待核对" if history is None else "D" if history >= rules["history_d"] else "E" if history >= rules["history_e"] else "F"
    if m.get("older") and any(s in m["season"] for s in "春秋") and month < rules["month_sales"]:
        return "C" if week else "D"
    if regular >= 3 and regular > prev and regular * 2 >= month:
        return "B"
    if week and not regular:
        return "C" if month >= rules["month_sales"] else "D"
    if month >= rules["month_sales"] and ((qty * 5 <= month * 7 and (margin >= 0 or regular >= 2))
                       or (regular >= 2 and margin >= 0)):
        return "B"
    return "C" if month >= rules["month_sales"] or week else "D"


def mens_trial(m, qty, transit, rules=None):
    rules = rules or DEFAULTS[MEN]
    original, age, season = m.get("original"), m.get("age"), m.get("season", "")
    positive = original in ("S", "A", "B")
    flags, missing = m.get("risks", []), m.get("missing_prices", [])
    margin = Decimal(str(m["margin"])) if m.get("margin") is not None else None
    regular, month = m["regular"], m["month"]
    summer = m.get("summer")
    style = m.get("style", "")
    off = m.get("winter_review") and (
        any(s in style for s in ("凉鞋", "男拖鞋", "沙滩拖", "人字拖", "户外拖", "勃肯鞋"))
        or ("冬" not in season and "棉鞋" not in style and "冬靴" not in style
            and (season.startswith("夏") or ("夏" in season and any(s in style for s in ("冲孔", "网面", "透气"))))
            and (summer or 0) >= rules["summer_high"] and regular < rules["a_sales"]))
    notes = []
    if flags:
        notes.append("低于原成本两倍：" + "、".join(flags))
    if missing:
        notes.append("价格待核：" + "、".join(missing))
    if margin is not None and margin < 0:
        notes.append("原毛利为负")
    if qty <= 0:
        return "无库存", ["无在仓库存，单列核对"]
    if m.get("future_year") or (age is not None and age <= 0) or not m.get("month_ok"):
        grade = "待核对"
        notes.append("核对年份、首上日及近30天数据")
    elif margin is None:
        grade = "待核对"
        notes.append("缺少可还原的唯品原毛利")
    else:
        grade = _initial_mens(m, qty, margin, off, rules)
        if off:
            notes.append("反季保护，核对4–9月销售")
        if grade in ("E", "F") and m.get("current_year"):
            grade = "D"
        if grade in ("C", "D", "E", "F") and (age is None or age <= rules["protect_days"]):
            grade = "B" if age and positive else "待核对"
            notes.append(f"首上处于{rules['protect_days']}天保护期或日期待核")
        if grade in ("S", "A"):
            if qty < rules["promo_stock"] or "成交均价" in flags or m.get("core_ok") is False:
                grade = "B"
                notes.append("主推保护，核价或补齐核心码")
            elif m.get("core_ok") is None or "成交均价" in missing:
                grade = "待核对"
                notes.append("主推款核心码或成交均价待核")
    clear = (positive and grade in ("C", "D") and month > 0 and qty > month * 3 and qty >= 10
             and not transit and m.get("core_ok") and (age or 0) > rules["protect_days"] and m.get("special") is False
             and not off and season and season not in ("春夏", "春夏季", "夏", "夏季"))
    if positive and grade in ("C", "D", "E", "F"):
        notes.append("清仓复核，核连续在售21天和审批" if clear else "暂缓清仓，保留原等级")
    if original in ("C", "D", "E", "F"):
        restore = grade in ("S", "A", "B") and regular >= 2 and margin >= 0 and not flags and not missing
        notes.append("复核恢复正价" if restore else "核止损价和在途")
    priority = "P2"
    if positive:
        if "表价" in flags or "成交均价" in flags:
            priority = "P0"
        elif flags or missing or margin is None or margin < 0 or clear or grade == "待核对":
            priority = "P1"
    return grade, [priority, *notes]


def season_days(today: date, season: str):
    """Use the active selling season, including January of the preceding winter."""
    if len(sale_seasons(season)) == 4:
        return None
    periods = {"春": (2, 5, 31), "夏": (5, 8, 31), "秋": (8, 11, 30), "冬": (11, 1, 31)}
    ends = []
    for key, (start, end, day) in periods.items():
        if key not in season:
            continue
        if start <= today.month <= end or (key == "冬" and today.month in (11, 12, 1)):
            ends.append(date(today.year + int(today.month > end), end, day))
    if ends:
        return (max(ends) - today).days
    return 0 if any(key in season for key in periods) else None


def eblan_grade(m, days, notes, rules=None):
    rules = rules or DEFAULTS[EBLAN]
    age, sell, rate, rank = (m.get(k) for k in ("age", "sell", "return_rate", "rank"))
    if age is None or age <= 0:
        return "待核对"
    if age <= rules["test_days"]:
        if age >= 7 and m.get("in_season") and m.get("gross14") == 0:
            notes.append("应季零动销，先调价换图，调整一周仍零销转C/D复核")
        return "测试T"
    if None in (sell, rate, rank):
        notes.append("核对累计净售罄、销售排名和退货率")
        return "待核对"

    def score(value, limits):
        return 5 - sum(value > threshold for threshold in limits)

    points = [score(rank, rules["rank"]), score(-sell, [-n for n in rules["sell"]]),
              score(days if days is not None else float("inf"), rules["days"]), score(rate, rules["returns"])]
    total = sum(v * w for v, w in zip(points, rules["weights"]))
    notes.append(f"贡献/售罄/可售/退货 { '/'.join(map(str, points)) }，加权 {total / 100:.2f} 分")
    level = sum(total < round(cutoff * 100) for cutoff in rules["cutoffs"])
    if m.get("avg_return") is not None and rate >= m["avg_return"] + rules["return_diff"]:
        notes.append(f"退货率高出均值至少{rules['return_diff']}个百分点，降一级")
        level += 1
    if m.get("two_weeks_below"):
        notes.append("连续两周未达标，降一级")
        level += 1
    return "SABCD"[min(level, 4)]
