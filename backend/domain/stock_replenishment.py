"""Replenishment estimates. Brand policy takes precedence over supplier defaults."""
from collections import defaultdict
from decimal import Decimal
from fractions import Fraction
from math import ceil

from domain.smiley_replenishment import smiley_plan
from domain.brand_replenishment import brand_plan


def _number(value):
    return Decimal(str(value or 0))


def _days(stock, demand):
    if demand <= 0:
        return None
    value = Fraction(max(_number(stock), Decimal(0))) / demand
    return str((Decimal(value.numerator) / value.denominator).quantize(Decimal("0.1")))


def valid_manual_allocation(item, quantities):
    proposed = item.get("allocation") or item.get("preview_allocation")
    return bool(proposed and quantities is not None and quantities.keys() == proposed.keys()
                and sum(quantities.values()) == item["suggested_quantity"]
                and all(quantities.get(row["name"], 0) >= row.get("order_shortage", 0)
                        for row in item["size_details"]))


def evaluate_replenishment(item, rule, *, deduct_transit=False, brand_rules=None):
    if "brand_metrics" in item:
        return {**{k: v for k, v in item.items() if k != "brand_metrics"}, **brand_plan(item, rules=brand_rules)}
    if item.get("brand") == "smiley":
        plan = smiley_plan(sales_180=item.get("sales_180"), sales_365=item.get("sales_365"),
                           names=[size["name"] for size in item["sizes"]], available=item["available_quantity"],
                           stock=item["stock_by_size"], transit=item["transit_by_size"],
                           issues=item["issues"], size_issues=item["size_issues"], rules=brand_rules)
        return {**item, **plan}
    issues = list(item["issues"])
    daily = Fraction(max(_number(item["net_sales"]), Decimal(0))) / item["observation_days"] if item["observation_days"] else Fraction(0)
    stock_days = _days(item["available_quantity"], daily) if not issues else None
    if not item["supplier"]:
        issues.append("商品档案未填写供应商")
    elif not rule:
        issues.append("请填写供应商交期、合计起订量及尺码配比")
    ratios = (rule or {}).get("size_ratios", {}).get(item["size_group"], {})
    size_names = [size["name"] for size in item["sizes"]]
    if not size_names:
        issues.append("商品尺码组缺失或没有尺码")
    elif rule and (set(ratios) != set(size_names) or not any(ratios.values())):
        issues.append("请补齐当前尺码组的配比（尺码组变动后需重新保存）")
    issues.extend(item["size_issues"])
    details, quantity, basis = [], 0, {}
    reason = "待完善数据或规则"
    if not issues:
        ratio_total = sum(ratios.values())
        horizon = rule["lead_days"] + rule["cover_days"]
        for name in size_names:
            demand = daily * ratios[name] / ratio_total
            available = max(_number(item["stock_by_size"].get(name)), Decimal(0))
            transit = max(_number(item["transit_by_size"].get(name)), Decimal(0))
            inventory = available + (transit if deduct_transit else Decimal(0))
            target = demand * horizon
            shortage = max(target - Fraction(inventory), Fraction(0))
            suggested = ceil(shortage)
            quantity += suggested
            # In-transit has no ETA: current-stock risk must not disappear when it is deducted.
            at_risk = demand > 0 and Fraction(available) <= demand * rule["lead_days"]
            details.append({"name": name, "ratio": ratios[name], "available_quantity": str(available),
                            "target_demand": f"{float(target):.2f}",
                            "purchase_in_transit": str(transit), "daily_demand": str((Decimal(demand.numerator) / demand.denominator).quantize(Decimal("0.01"))),
                            "stock_days": _days(available, demand), "at_risk": at_risk, "suggested_quantity": suggested})
        short_sizes = sum(row["suggested_quantity"] > 0 for row in details)
        reason = (f"{horizon} 天内有 {short_sizes} 个尺码库存不足" if quantity else
                  "各码库存已覆盖目标需求" if daily else "统计期内无正净销")
        basis["日均需求"] = (f"净销 {item['net_sales']} 双 ÷ {item['observation_days']} 天，约 {float(daily):.2f} 双/天"
                            if daily else "统计期内无正净销，按零需求计算")
        basis["备货周期"] = f"供应商交期 {rule['lead_days']} 天 + 到货后备货 {rule['cover_days']} 天 = {horizon} 天"
        basis["分码目标"] = f"日均需求 × {horizon} 天 × 各码配比 ÷ 配比合计 {ratio_total}"
        deduction = "扣除同码现货和采购在途" if deduct_transit else "仅扣除同码现货，未抵扣采购在途"
        basis["库存抵扣"] = f"{deduction}。按未取整的目标计算，逐码将正缺口向上取整后合计 {quantity} 双，供应商起订量仅作提示"
    return {**item, "replenishment_reason": reason, "calculation_basis": basis,
            "daily_sales": str((Decimal(daily.numerator) / daily.denominator).quantize(Decimal("0.01"))) if not item["issues"] else None,
            "stock_days": stock_days, "suggested_quantity": quantity if not issues else None,
            "size_details": details, "pending_reasons": list(dict.fromkeys(issues)),
            "lead_days": rule["lead_days"] if rule else None, "cover_days": rule["cover_days"] if rule else None}


def select_replenishment(facts, rules, *, supplier="", query="", status="suggested", grade="", page=1, page_size=25,
                         deduct_transit=False, blocked=None, brand_rules=None):
    # Blocked products must not contribute to the supplier's minimum-order quantities.
    blocked = blocked or {}
    evaluated = []
    for item in facts["items"]:
        if item["id"] in blocked:
            graded = {k: v for k, v in item.items() if k != "brand_metrics"}
            if "brand_metrics" in item:
                graded.update(grade=brand_plan(item, rules=brand_rules)["grade"], original_grade=item["brand_metrics"].get("original"),
                              replenishment_reason=blocked[item["id"]])
            if item.get("brand") == "smiley":
                graded = {**item, "grade": evaluate_replenishment(item, None, brand_rules=brand_rules)["grade"],
                          "replenishment_reason": blocked[item["id"]]}
            evaluated.append({**graded, "suggested_quantity": None, "pending_reasons": [],
                              "size_details": [], "blocked_reason": blocked[item["id"]],
                              "cover_days": None, "lead_days": None, "daily_sales": None, "stock_days": None})
        else:
            evaluated.append(evaluate_replenishment(item, rules.get(item["supplier"]), deduct_transit=deduct_transit,
                                                      brand_rules=brand_rules))
    supplier_totals = defaultdict(lambda: {"suggested_quantity": 0, "pending_products": 0, "suggested_products": 0})
    for item in evaluated:
        if not item["supplier"]:
            continue
        total = supplier_totals[item["supplier"]]
        total["pending_products"] += bool(item["pending_reasons"])
        total["suggested_quantity"] += item["suggested_quantity"] or 0
        total["suggested_products"] += (item["suggested_quantity"] or 0) > 0
    summaries = []
    for name, total in sorted(supplier_totals.items()):
        minimum = None if facts.get("brand_grades") else rules.get(name, {}).get("min_order_qty")
        gap = max(0, minimum - total["suggested_quantity"]) if minimum is not None else None
        summaries.append({"supplier": name, **total, "min_order_qty": minimum, "moq_gap": gap,
                          "meets_moq": gap == 0 if minimum is not None else None})
    lookup = {item["supplier"]: item for item in summaries}
    counts, filtered, total_quantity = {"suggested": 0, "pending": 0, "all": 0}, [], 0
    needle = query.strip().casefold()
    for item in evaluated:
        if supplier and item["supplier"] != supplier:
            continue
        if grade and item.get("grade") != grade:
            continue
        if needle and not any(needle in str(item.get(field) or "").casefold() for field in ("sku", "original_sku", "product_name", "color", "supplier")):
            continue
        flags = {"suggested": (item["suggested_quantity"] or 0) > 0, "pending": bool(item["pending_reasons"]), "all": True}
        for key, flag in flags.items():
            counts[key] += int(flag)
        total_quantity += item["suggested_quantity"] or 0
        if flags[status]:
            filtered.append({**item, "supplier_summary": lookup.get(item["supplier"])})
    filtered.sort(key=lambda item: (-(item["suggested_quantity"] or 0), item["sku"], item["id"]))
    total = len(filtered)
    page = min(page, max(1, (total + page_size - 1) // page_size))
    return {**{key: value for key, value in facts.items() if key != "items"},
            "items": filtered[(page - 1) * page_size:page * page_size], "total": total, "page": page, "page_size": page_size,
            "counts": counts, "suggested_quantity": total_quantity,
            "supplier_summaries": [item for item in summaries if not supplier or item["supplier"] == supplier]}
