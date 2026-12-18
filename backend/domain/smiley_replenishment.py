"""Smiley replenishment uses on-hand triggers and size targets net of open purchases."""
from decimal import Decimal

from domain.stock_phase_two import allocate


RATIOS = {"35": 10, "36": 21, "37": 26, "38": 21, "39": 14, "40": 8}
TARGETS = {"动销": 150, "爆款": 300}


def _weights(names):
    """A combined size can represent adjacent sizes, each exactly once."""
    used, weights = set(), {}
    for name in names:
        parts = name.split("-")
        if not any(part in RATIOS for part in parts):
            continue
        if (len(parts) > 2 or any(part not in RATIOS or part in used for part in parts)
                or (len(parts) == 2 and int(parts[1]) != int(parts[0]) + 1)):
            return {}
        used.update(parts)
        weights[name] = sum(RATIOS[part] for part in parts)
    return weights if used == RATIOS.keys() else {}


def _grade(sales_180, sales_365, available):
    if sales_180 is None:
        return "待核对"
    if sales_180 >= 500:
        return "爆款"
    if sales_180 >= 300:
        return "动销"
    if sales_365 is None:
        return "待核对"
    if sales_365 <= 30:
        return "切货" if available > 100 else "滞销"
    return "未分级"


def smiley_plan(*, sales_180, sales_365, names, available, stock, transit, issues=(), size_issues=()):
    available = Decimal(str(available))
    grade = _grade(sales_180, sales_365, available)
    # Stock issues prevent ordering but don't invalidate a sales-only grade.
    if issues and grade in ("切货", "滞销"):
        grade = "待核对"
    target = TARGETS.get(grade)
    pending = list(issues)
    weights = _weights(names)
    if grade == "待核对" and not pending:
        pending.append(f"近 {180 if sales_180 is None else 365} 天日销不完整，无法确认分级")
    if target and (grade == "动销" or available < target):
        pending.extend(size_issues)
        if not weights:
            pending.append("档案尺码组无法完整匹配 35–40 码配比")
    reasons = []
    if target and available < target:
        reasons.append(f"现货 {available} 双＜{target} 双")
    low = [name for name in weights if grade == "动销" and Decimal(str(stock.get(name, 0))) < 10]
    if low:
        reasons.append(f"{'、'.join(low)} 码现货＜10 双")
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
    return {"grade": grade, "target_quantity": target, "replenishment_reason": reason,
            "suggested_quantity": None if pending else quantity, "size_details": details,
            "pending_reasons": list(dict.fromkeys(pending)), "lead_days": None, "cover_days": None,
            "daily_sales": None, "stock_days": None}
