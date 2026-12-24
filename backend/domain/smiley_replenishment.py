"""Smiley replenishment uses on-hand triggers and size targets net of open purchases."""
from decimal import Decimal

from domain.stock_phase_two import allocate
from domain.stock_brand_rules import DEFAULTS, SMILEY, W_SIZES


RATIOS = dict(zip(W_SIZES, DEFAULTS[SMILEY]["ratios"]))


def _weights(names, ratios):
    """A combined size can represent adjacent sizes, each exactly once."""
    used, weights = set(), {}
    for name in names:
        parts = name.split("-")
        if not any(part in ratios for part in parts):
            continue
        if (len(parts) > 2 or any(part not in ratios or part in used for part in parts)
                or (len(parts) == 2 and int(parts[1]) != int(parts[0]) + 1)):
            return {}
        used.update(parts)
        weights[name] = sum(ratios[part] for part in parts)
    return weights if used == ratios.keys() else {}


def _grade(sales_180, sales_365, available, rules):
    if sales_180 is None:
        return "待核对"
    if sales_180 >= rules["hot_sales"]:
        return "爆款"
    if sales_180 >= rules["active_sales"]:
        return "动销"
    if sales_365 is None:
        return "待核对"
    if sales_365 <= rules["slow_sales"]:
        return "切货" if available > rules["clear_stock"] else "滞销"
    return "未分级"


def smiley_plan(*, sales_180, sales_365, names, available, stock, transit, issues=(), size_issues=(), rules=None):
    rules = rules or DEFAULTS[SMILEY]
    available = Decimal(str(available))
    grade = _grade(sales_180, sales_365, available, rules)
    # Stock issues prevent ordering but don't invalidate a sales-only grade.
    if issues and grade in ("切货", "滞销"):
        grade = "待核对"
    target = {"动销": rules["active_target"], "爆款": rules["hot_target"]}.get(grade)
    pending = list(issues)
    weights = _weights(names, dict(zip(W_SIZES, rules["ratios"])))
    if grade == "待核对" and not pending:
        pending.append(f"近 {180 if sales_180 is None else 365} 天日销不完整，无法确认分级")
    if target and (grade == "动销" or available < target):
        pending.extend(size_issues)
        if not weights:
            pending.append("档案尺码组无法完整匹配 35–40 码配比")
    reasons = []
    if target and available < target:
        reasons.append(f"现货 {available} 双＜{target} 双")
    low = [name for name in weights if grade == "动销" and Decimal(str(stock.get(name, 0))) < rules["low_size"]]
    if low:
        reasons.append(f"{'、'.join(low)} 码现货＜{rules['low_size']} 双")
    triggered = bool(reasons) and not pending
    targets = allocate(list(weights), weights, {}, target) if weights and target else {}
    details, quantity = [], 0
    for name, ratio in weights.items() if not pending else ():
        on_hand = int(Decimal(str(stock.get(name, 0))))
        incoming = max(0, int(Decimal(str(transit.get(name, 0)))))
        shortage = max(0, targets[name] - on_hand - incoming) if triggered else 0
        quantity += shortage
        details.append({"name": name, "ratio": ratio, "available_quantity": str(on_hand),
                        "purchase_in_transit": str(incoming), "target_quantity": targets.get(name),
                        "suggested_quantity": shortage, "at_risk": name in low, "daily_demand": None, "stock_days": None})
        if triggered and on_hand + incoming < 0:
            details[-1]["order_shortage"] = -on_hand - incoming
    if pending:
        reason = "；".join(pending)
    elif not target:
        reason = "未达到分级条件，暂不补单" if grade == "未分级" else f"{grade}不补单"
    elif not triggered:
        reason = "现货未触发补单"
    else:
        reason = "，".join(reasons)
        if not quantity:
            reason += "，现货和采购在途已覆盖各码目标"
    basis = {}
    if target and not pending:
        threshold = rules["hot_sales" if grade == "爆款" else "active_sales"]
        basis["商品分级"] = f"近 180 天净销 {sales_180} 双，达到{grade}标准 {threshold} 双"
        trigger = f"现货总量低于 {target} 双"
        if grade == "动销":
            trigger += f"或任一码现货低于 {rules['low_size']} 双"
        basis["现货判断"] = f"现货共 {available} 双。{trigger}时触发补货，判断时不计采购在途"
        if low:
            sizes = "、".join(f"{name} 码 {stock.get(name, 0)} 双" for name in low)
            basis["单码不足"] = f"{sizes}，低于单码下限 {rules['low_size']} 双"
        if triggered:
            basis["分码计算"] = (f"按配比将 {target} 双分到各码。各码目标 − 同码现货 − 同码采购在途，"
                              f"只合计正缺口，尺码之间不抵扣，共补 {quantity} 双")
    return {"grade": grade, "target_quantity": target, "replenishment_reason": reason, "calculation_basis": basis,
            "allocation_basis": "笑脸固定配比" if quantity else None,
            "allocation": {row["name"]: row["suggested_quantity"] for row in details} if quantity else None,
            "suggested_quantity": None if pending else quantity, "size_details": details,
            "pending_reasons": list(dict.fromkeys(pending)), "lead_days": None, "cover_days": None,
            "daily_sales": None, "stock_days": None}
