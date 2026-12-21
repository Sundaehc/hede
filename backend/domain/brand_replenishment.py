"""Read-only trial calculations for the three shoe brands."""
from collections import defaultdict
from decimal import Decimal
from fractions import Fraction
from math import ceil, floor

from domain.brand_grading import EBLAN, MEN, WOMEN, eblan_grade, mens_trial
from domain.stock_brand_rules import DEFAULTS


def _qty(n):
    return int(Decimal(str(n or 0)))


def eu_size(name):
    if name.isdigit() and 220 <= int(name) <= 290 and int(name) % 5 == 0:
        return str(int(name) // 5 - 10)
    return name


def _template(names, first, values, *, allow_extra=False):
    if not values:
        return {}
    reference = {str(first + idx): v for idx, v in enumerate(values)}
    actual = {eu_size(n) for n in names}
    if len(actual) != len(names) or not reference.keys() <= actual:
        return {}
    if not allow_extra and len(actual) != len(values):
        return {}
    return {n: reference.get(eu_size(n), 0) for n in names}


def first_order(brand, names, style, total, cotton=False, rules=None):
    rules = rules or DEFAULTS.get(brand, {})
    if brand == MEN:
        values = rules.get("first_cotton" if cotton and total == 100 else f"first_{total}")
        return _template(names, 38, values)
    if brand == EBLAN:
        values = next((rules[key] for key in ("长靴", "凉鞋", "休闲鞋", "女单鞋") if key in style), [])
        return _template(names, 35, values, allow_extra=True)
    return {}


def split_gaps(names, weights, inventory, total):
    """Allocate exactly the approved quantity, using positive gaps after replenishment."""
    volume = sum(weights.values())
    if not volume or not total or set(weights) != set(names) or min(weights.values()) < 0:
        return {}
    after = sum(Fraction(str(inventory.get(n, 0))) for n in names) + total
    gaps = {n: max(0, after * weights[n] / volume - Fraction(str(inventory.get(n, 0)))) for n in names}
    denominator = sum(gaps.values())
    if not denominator:
        return {}
    quotas = {n: total * gap / denominator for n, gap in gaps.items()}
    result = {n: floor(q) for n, q in quotas.items()}
    order = sorted(names, key=lambda n: -round(quotas[n] - result[n], 10))
    for n in order[:total - sum(result.values())]:
        result[n] += 1
    return result


def _batches(m, name=None):
    shipments = defaultdict(int)
    for entry in m.get("arrivals", []):
        sizes = entry["sizes"]
        shipments[entry["day"]] += sizes.get(name, 0) if name else sum(sizes.values())
    return shipments


def mens_demand(net, gross_only, days):
    """The combined summary includes gross-only VIP sales, everything else is net."""
    return (Fraction(net) - Fraction(gross_only) * Fraction(45, 100)) / days


def mens_gap(daily, stock, shipments, lead, horizon, safety=0, backlog=0):
    """Day one is tomorrow. Lost demand before lead time is not a back order."""
    remaining, lost, peak = stock + shipments.get(0, 0), [], 0
    for day in range(1, horizon + 1):
        remaining += shipments.get(day, 0) - daily
        if day < lead:
            if remaining < 0:
                lost.append(day)
                remaining = 0
        else:
            peak = max(peak, backlog + (safety if day == horizon else 0) - remaining)
    return ceil(peak), lost


def _mens(m, stock, transit, p, result, notes, pending, rules):
    if "margin" in p:
        m = {**m, "margin": Decimal(str(p["margin"])) / 100}
        notes.append("试评使用人工核实的原毛利率")
    if "core" in p:
        m = {**m, "core_ok": p["core"] == "full"}
    if p.get("regular_style"):
        m = {**m, "special": False}
    if p.get("avg_check") and "成交均价" in m.get("missing_prices", []):
        flags = list(m.get("risks", []))
        if p["avg_check"] == "low":
            flags.append("成交均价")
        m = {**m, "missing_prices": [v for v in m["missing_prices"] if v != "成交均价"], "risks": flags}
        notes.append("成交均价倍率由人工核实")
    grade, trial = mens_trial(m, stock, transit, rules)
    original = m.get("original")
    result.update(grade=grade, original_grade=original, lead_days=p.get("lead", rules["lead"]),
                  cover_days=p.get("horizon") or rules["s_horizon" if original == "S" else "horizon"])
    notes.extend([f"常规周销 {m['regular']}，上周总销 {m['prev']}，月销 {m['month']}", *trial])
    if isinstance(m.get("pdd_clearance"), list) and m["pdd_clearance"]:
        notes.append("拼多多清仓店销售记录：" + "、".join(m["pdd_clearance"]))
    if original in ("C", "D", "E", "F") or m.get("pdd_clearance"):
        return 0, "原清仓等级或拼多多清仓店有销售，停止补单"
    if original not in ("S", "A", "B"):
        pending.append("核对档案原等级")
        return None, "原等级待核实"
    if (grade == "B" or (grade == "待核对" and original == "B")) and m["month"] and stock * 30 > m["month"] * rules["pause_days"] and not any("反季保护" in s for s in trial):
        return 0, f"常规B款库存超过{rules['pause_days']}天，暂停追单并周复评"
    if m.get("test"):
        pending.append("测试或滞销款交采购确认")
        return None, "暂停自动补单"
    if m.get("comparison") is not None:
        notes.append(f"50/30/20 日销对照 {m['comparison']:.2f}，未经回测不用于补量")
    else:
        notes.append("去年同期或前21天数据不全，不用零填补")
    if p.get("daily"):
        daily = Fraction(str(p["daily"]))
        if p.get("gross"):
            daily *= Fraction(55, 100)
            notes.append("人工毛日销按退货45%折算")
    else:
        daily = mens_demand(m["net7"], m.get("vip7", 0), min(7, m["age"] or 7))
        notes.append("聚水潭取净销，唯品未扣退部分按55%折算")
    if daily <= 0:
        pending.append("缺少有效常规日销")
        return None, "需求待确认"
    result["daily"] = daily
    lead, horizon, left = result["lead_days"], result["cover_days"], p.get("remaining")
    if left is not None:
        horizon = result["cover_days"] = min(left, horizon)
    if horizon < lead:
        pending.append("到货晚于目标末日")
        return 0, "先调拨或催交"
    shipments = _batches(m)
    if shipments:
        notes.append("确认可售日 " + "、".join(f"第{d}天 {shipments[d]}双" for d in sorted(shipments)))
    safety = 0 if horizon == left else p.get("safety", 0)
    backlog = p.get("backlog", 0)
    gap, lost = mens_gap(daily, stock, shipments, lead, horizon, safety, backlog)
    result["gap"] = gap
    if lost:
        next_day = min((day for day in shipments if day > lost[0] and shipments[day]), default=None)
        notes.append(f"第{lost[0]}天起到货前缺货共{len(lost)}天，优先催交/调拨" +
                     (f"，下一批第{next_day}天到" if next_day else ""))
    if not gap:
        return 0, "目标期内无需新增订单，跟踪已有在途"
    minimum, box = p.get("minimum", rules["minimum"]), p.get("box", rules["box"])
    if gap < minimum:
        pending.append(f"缺口 {gap} 双不足起订 {minimum} 双")
        return 0, "暂缓，不凑单"
    batch = ceil(gap / box) * box
    if left is not None:
        capacity = stock + shipments.get(0, 0)
        for day in range(1, lead):
            capacity = max(0, capacity + shipments.get(day, 0) - daily)
        room = daily * (left - lead + 1) + backlog - capacity - sum(v for d, v in shipments.items() if lead <= d <= left)
        if batch > ceil(room):
            pending.append("季末前无法消化起订量或整箱量")
            return 0, "季末暂缓"
    else:
        pending.append("待确认季末日期")
    if not p.get("daily"):
        pending.append("按近7天常规净销试算，待核正常日销")
    pending.append("采购复核商品状态、清仓店、成本、货期及供应商")
    notes.append(f"目标 {horizon} 天，交期 {lead} 天，起订 {minimum}，箱规 {box}，多订 {batch - gap} 双")
    return batch, f"到货后最大缺口 {gap} 双，待采购审核"


def _womens(m, stock, transit, p, result, notes, pending, rules):
    age, week, days = m.get("age"), m["week"], m["selling"]
    result.update(lead_days=rules["lead"], grade="待核对")
    if not age:
        pending.append("开售日期待核")
        return None, "无法区分新品"
    daily = Fraction(week, min(7, age))
    result["daily"] = daily
    if age < 7:
        grade = "一般" if age >= 5 and week >= rules["active_sales"] and m["last5"] == 5 else "新品观察"
    else:
        grade = "好卖" if week >= rules["hot_sales"] and days >= rules["hot_days"] else (
            "一般" if week >= rules["active_sales"] and days >= rules["active_days"] else "较差")
    result["grade"] = grade
    before = stock + sum(_batches(m).values())
    result["turnover_stock"] = before
    notes.append(f"近{min(age, 7)}天销 {week} 双，出单 {days} 天，补前库存 {before} 双")
    if grade == "新品观察":
        return 0, "新品先看断码，第5–6天复核连续出单"
    if grade == "较差":
        return 0, "消化余货，回暖后重评"
    left = p.get("remaining")
    if left is not None and left <= rules["stop_days"]:
        return 0, f"剩余正价期不超过{rules['stop_days']}天，停补"
    trend = Fraction(m["last3"], 3)
    if trend * 100 <= daily * (100 - rules["trend"]) or m.get("abnormal_returns") or p.get("exception"):
        pending.append("核对活动、断码和退货，取7个正常有货日重算")
        return 0, f"日销下降至少{rules['trend']}%或销售异常，暂停追单"
    if trend * 100 >= daily * (100 + rules["trend"]):
        notes.append(f"日销上涨至少{rules['trend']}%，按新速度复查断码")
        result["risk_daily"] = trend
    trigger, target, limit = rules["hot" if grade == "好卖" else "active"]
    if left is not None:
        target, limit = min(target, left), min(limit, left)
    result["cover_days"] = target
    if before > daily * trigger:
        return 0, f"整款周转高于{trigger}天，断码仅调货或催交"
    gap = max(0, ceil(daily * target - before))
    cap = max(0, floor(daily * limit - before))
    minimum = p.get("minimum", rules["minimum"])
    result["gap"] = gap
    notes.append(f"目标 {target} 天，缺口 {gap} 双，起订 {minimum} 双，上限 {cap} 双")
    if not gap:
        return 0, "目标已覆盖"
    if minimum > cap:
        pending.append("起订量超过周转上限")
        return 0, "暂缓，复核工厂起订量"
    if left is None:
        pending.append("按正价期充足试算，请输入剩余正价天数")
    return min(cap, max(minimum, gap)), f"整款周转≤{trigger}天，按同款同色补至{target}天"


def _eblan(m, stock, transit, p, result, notes, pending, rules):
    if "sell" in p:
        m = {**m, "sell": float(p["sell"])}
        notes.append("使用人工核实的净售罄率")
    elif m.get("sell_issue"):
        pending.append(m["sell_issue"])
    if p.get("two_weeks_below"):
        m = {**m, "two_weeks_below": True}
    daily = Fraction(m["net14"], min(14, m.get("age") or 14))
    days = stock / daily if daily > 0 else None
    grade = eblan_grade(m, days, notes, rules)
    result.update(grade=grade, daily=daily, lead_days=rules["lead"], cover_days=rules["lead"] + rules["safety"])
    left = p.get("remaining", m.get("remaining"))
    sell, core = m.get("sell"), m.get("core")
    notes.append(" · ".join(f"{key} {round(value, 1)}%" if value is not None else f"{key}待核"
                            for key, value in (("净售罄", sell), ("核心齐码", core), ("退货", m.get("return_rate")))))
    if left is not None:
        notes.append(f"剩余销售期 {left} 天")
    if grade in ("C", "D") or m.get("edge_only") or p.get("exception"):
        return 0, "C/D、季末下架或核心码无潜力，停补"
    if left is not None and left <= rules["stop_days"]:
        return 0, f"剩余销售期不超过{rules['stop_days']}天"
    if days is not None and days > 45 and sell is not None and sell < rules["min_sell"]:
        return 0, f"可售超过45天且售罄不足{rules['min_sell']}%"
    if daily < Fraction(str(rules["daily"])) or days >= rules["cover"]:
        return 0, f"日均净销不足{rules['daily']}双或可售达到{rules['cover']}天"
    if grade in ("测试T", "待核对") or left is None:
        pending.append("核实测试期、四项评分及季末日期")
        return None, "待复核后再补"
    if sell < rules["min_sell"] and core is None:
        pending.append("核对36–38码库存")
        return None, f"净售罄不足{rules['min_sell']}%，核心齐码率待确认"
    if sell < rules["min_sell"] and core >= rules["core"]:
        return 0, f"净售罄未达{rules['min_sell']}%，未确认核心断码"
    if stock + transit + p.get("recoverable", 0) > daily * left * Fraction(rules["limit"], 100):
        return 0, f"含预计回流退货的库存超过剩余需求{rules['limit']}%"
    factor = Fraction(str(p.get("factor", 1)))
    batch = max(0, ceil(daily * result["cover_days"] * factor - stock - transit))
    notes.append(f"系数 {float(factor):g}，核心码目标 {'80%以上' if grade == 'B' else '100%'}")
    return batch, f"{rules['lead']}天交期+{rules['safety']}天安全库存，扣可用与采购在途" if batch else "采购在途已覆盖"


def _distribute(item, m, p, result, notes, pending, total, rules):
    brand, daily = item["brand"], result.get("daily", 0)
    names = [s["name"] for s in item["sizes"]]
    if not names or item["size_issues"] or len(set(names)) != len(names):
        pending.extend(item["size_issues"] or ["尺码组待核"])
        return
    stock = {n: _qty(item["stock_by_size"].get(n)) + m.get("warehouse_sizes", {}).get(n, 0) for n in names}
    if sum(stock.values()) != result["warehouse_stock"] or min(stock.values()) < 0:
        pending.append("分码与整款在仓不一致或出现负库存")
        return
    if brand == MEN:
        names.sort(key=lambda n: (int(n) if n.isdigit() else 10000, n))
        weights = m.get("shipped", {})
        basis = "同色近一年发货"
        if sum(weights.values()) < rules["sample"]:
            weights = m.get("style_shipped", {})
            basis = "同主款同尺码段近一年发货"
        if sum(weights.values()) < rules["sample"]:
            weights = _template(names, 38, rules[p["template"]] if p.get("template") in ("cotton", "standard") else [])
            basis = "人工指定补单模板"
    else:
        weights = m.get("size_sales", {})
        basis = "近30天分码实销，需复核活动及断码日"
        if brand == WOMEN and p.get("reference"):
            weights, basis = p["reference"], "人工指定参考款，需核对同楦型同类"
        elif brand == WOMEN and sum(weights.values()) < rules["size_min"]:
            weights = {}
        if brand == EBLAN and not weights:
            weights = first_order(brand, names, m["style"], total, rules=rules)
            basis = "品类首单比例参考，复核退换及实销"
    if not weights or set(weights) != set(names) or min(weights.values()) < 0 or not sum(weights.values()):
        if total:
            pending.append("配码待确认，核实尺码段及有效分码样本")
        return
    if brand == WOMEN and total and not p.get("verified"):
        pending.append("请核实齐码销售日及活动后再配码")
    if brand == MEN and total and not p.get("total"):
        pending.append("先输入采购审核总量再配码")
    notes.append(basis)
    volume = sum(weights.values())
    inventory, rows = {}, []
    for name in names:
        shipments = _batches(m, name)
        demand = daily * weights[name] / volume
        lead = result.get("lead_days") or 15
        transit = (_qty(item["transit_by_size"].get(name)) if brand == EBLAN
                   else sum(v for day, v in shipments.items() if brand != MEN or day <= lead))
        before = stock[name] + transit
        inventory[name] = max(0, before - demand * (lead - 1)) if brand == MEN else before
        risk_demand = result.get("risk_daily", daily) * weights[name] / volume
        supply, deficit = stock[name], -1
        for day in sorted(d for d in shipments if d <= lead):
            deficit = max(deficit, risk_demand * day - supply)
            supply += shipments[day]
        deficit = max(deficit, risk_demand * lead - supply)
        rows.append({"name": name, "ratio": weights[name], "available_quantity": str(stock[name]),
                     "purchase_in_transit": str(transit), "daily_demand": f"{float(demand):.2f}",
                     "stock_days": f"{float(stock[name] / demand):.1f}" if demand else None,
                     "at_risk": risk_demand > 0 and deficit >= 0, "shortage": ceil(max(0, deficit)),
                     "suggested_quantity": 0})
    result["size_details"] = rows
    if not total or (brand == WOMEN and not p.get("verified")) or (brand == MEN and not p.get("total")):
        return
    if brand == EBLAN:
        core = [n for n in names if eu_size(n) in ("36", "37", "38")]
        if len(set(map(eu_size, core))) != 3 or m.get("core") is None:
            pending.append("核心码库存待核实，保留整款试算")
            return
        # With three core sizes even the B floor of 80% requires all three.
        missing = [n for n in core if inventory[n] < 1]
        if len(missing) > total:
            pending.append("补量不足以补齐核心码，先核实调拨")
            return
        seeded = {n: v + int(n in missing) for n, v in inventory.items()}
        split = split_gaps(names, weights, seeded, total - len(missing))
        split = {n: split.get(n, 0) + int(n in missing) for n in names}
    else:
        split = split_gaps(names, weights, inventory, total)
    for row in rows:
        n = row["name"]
        row["suggested_quantity"] = split.get(n, 0)
        diff = inventory[n] + split.get(n, 0) - (sum(inventory.values()) + total) * weights[n] / volume
        if abs(diff) >= 1:
            row["variance"] = round(float(diff), 1)
    if sum(split.values()) == total:
        result["allocation"] = split


def brand_plan(item, *, rules=None, **params):
    m, brand = item["brand_metrics"], item["brand"]
    rules = rules or DEFAULTS[brand]
    p = {k: v for k, v in params.items() if v is not None}
    stock = _qty(item["available_quantity"]) + m.get("warehouse", 0)
    transit = _qty(item["purchase_in_transit"])
    pending, notes = list(m.get("issues", [])), []
    result = {"grade": "待核对", "size_details": [], "pending_reasons": pending, "rule_notes": notes,
              "lead_days": None, "cover_days": None, "warehouse_stock": stock, "original_grade": m.get("original"),
              "confirmed_transit": sum(_batches(m).values()), "allocation": None}
    if pending or stock < 0 or transit < 0:
        pending.extend(["核对库存异常"] if stock < 0 or transit < 0 else [])
        qty, reason = None, "数据待核对"
    else:
        qty, reason = {MEN: _mens, WOMEN: _womens, EBLAN: _eblan}[brand](m, stock, transit, p, result, notes, pending, rules)
    if m.get("stop"):
        qty, reason = 0, m["stop"]
        pending.clear()
    if brand == MEN and p.get("exception"):
        qty, reason = 0, "清仓店有销售、停补或活动异常，暂停补单"
    if brand != EBLAN and transit != result["confirmed_transit"] and (qty or result.get("gap")) and not m.get("stop"):
        pending.append("在途未全部确认，未确认部分未抵扣")
    if qty and not item.get("supplier"):
        pending.append("请核实供应商")
    if qty or (brand == WOMEN and result.get("daily") and not m.get("stop")):
        approved = p.get("total") if brand == MEN else None
        if approved and (approved < p.get("minimum", rules["minimum"]) or approved % p.get("box", rules["box"]) or approved > qty):
            pending.append("审核量须满足起订、箱规且不超过本次建议")
        else:
            _distribute(item, m, p, result, notes, pending, approved or qty, rules)
    daily, before = result.pop("daily", None), result.pop("turnover_stock", stock)
    result.pop("risk_daily", None)
    return {**result, "daily_sales": f"{float(daily):.2f}" if daily is not None else None,
            "stock_days": f"{float(before / daily):.1f}" if daily and daily > 0 else None,
            "suggested_quantity": qty, "replenishment_reason": reason}
