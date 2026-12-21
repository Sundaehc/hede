from collections import Counter, defaultdict
from datetime import timedelta
from decimal import Decimal

from domain.stock_alerts import evaluate_alert, launch_day, resolve_rule
from domain.stock_replenishment import evaluate_replenishment
from domain.stock_portfolio import replenishment_block

PRIORITY = {"clearance": 1, "zero": 2, "replenish": 3, "slow": 4, "review": 5}
BUCKETS = ("selling", "size_imbalance", "watch", "review")


def _units(value):
    try:
        return int(value or 0)
    except ValueError:
        return int(Decimal(value))


def _recent(item, facts, window, channel):
    return item[f"{channel}_{window}"] if facts.get("window_complete", {}).get(str(window)) and not item["ambiguous_sales"] else None


def _zero_review_reason(prior):
    sale = prior.get("zero_sales_evidence")
    if not sale:
        if "zero_sales_evidence" in prior:
            return "渠道汇总无销量，原始日销有疑似销售记录，货号匹配待核对"
        return "渠道汇总无销量，原始日销核对未完成，暂无法确认零动销"
    spec = (sale["spec"] or "").strip()
    size = spec.replace("；", ";").rsplit(";", 1)[-1].strip()
    location = " · ".join(str(value).strip() for value in (
        sale["date"], sale["source"], sale["channel"], f"{size} 码" if size.isdigit() else spec,
    ) if value and str(value).strip())
    quantities = [f"销售 {_units(sale['gross'])} 双"]
    if sale["returns"] is not None:
        quantities.append(f"退货 {_units(sale['returns'])} 双")
    if sale["net"] is not None:
        quantities.append(f"净销 {_units(sale['net'])} 双")
    outcome = "有销售记录，该笔已全退" if sale["net"] == 0 and sale["returns"] == sale["gross"] else "有销售记录"
    return f"渠道汇总无销量，原始日销{outcome}：{location}，{'、'.join(quantities)}"


def build_overview(facts, alerts, alert_rules, supplier_rules, today, *, decisions=None, brand_rules=None):
    decisions = decisions or {}
    stock_date, sales_end = launch_day(facts.get("stock_date")), launch_day(facts.get("sales_end"))
    snapshot_aligned = bool(stock_date and sales_end == stock_date - timedelta(days=1))
    aligned = snapshot_aligned and stock_date == today
    historical = snapshot_aligned and stock_date < today
    calculation_day = stock_date if historical else today
    same_sources = facts.get("stock_date") == alerts.get("stock_date") and facts.get("sales_end") == alerts.get("sales_end")
    history = {item["id"]: item for item in alerts["items"]} if same_sources else {}
    available, counts = Counter(), Counter()
    totals = defaultdict(int)
    ambiguous = any(item["ambiguous_sales"] for item in facts["items"])
    full_stock_scope = all(
        item["seen"] and not (item["unexplained_negative_stock"] and _units(item["available_quantity"]) < 0)
        for item in facts["items"]
    )
    metrics = [(f"{channel}_{window}", window, channel) for window in (7, 30) for channel in ("regular", "clearance")]
    covered_sales = {key: facts.get("window_complete", {}).get(str(window)) and not ambiguous for key, window, _ in metrics}
    recommendations, portfolio, unobservable = [], [], {}
    for item in facts["items"]:
        current = _units(item["available_quantity"])
        recent = {key: _recent(item, facts, window, channel) for key, window, channel in metrics}
        for key, value in recent.items():
            totals[key] += value or 0
        season = str(item.get("season") or "").strip()
        if season == "0":
            season = ""
        prior = history.get(item["id"])
        if current > 0:
            historical_unknown = []
            if not prior or prior.get("sales_issues"):
                historical_unknown.extend(("zero", "slow"))
            elif not prior.get("zero_confirmed") and not _units(prior.get("gross_sales")):
                historical_unknown.append("zero")
            if prior and prior.get("inbound_issues"):
                historical_unknown.append("slow")
            if historical_unknown:
                unobservable[str(item["id"])] = sorted(set(historical_unknown))
        issues = []
        actions = []
        common = {key: item.get(key) for key in ("id", "brand", "sku", "original_sku", "product_name", "color", "season", "year", "category", "upper_material", "launch_date")}
        common.update(available_quantity=current, **recent,
                      first_inbound_date=prior.get("first_inbound_date") if prior else None,
                      last_inbound_date=prior.get("last_inbound_date") if prior else None,
                      sell_through_rate=prior.get("sell_through_rate") if prior and not prior["sales_issues"] else None,
                      stock_date=facts.get("stock_date"), sales_end=facts.get("sales_end"))
        if not snapshot_aligned:
            issues.append("库存须更新至今日、日销须覆盖至昨日")
        issues.extend(item["issues"])
        issues.extend(item["size_issues"])
        if item["unexplained_negative_stock"]:
            issues.append("负可售库存与订单占用不符，请核对库存")
        if current > 0 and not item.get("launch_date"):
            issues.append("有可售库存，但档案上市日期待核对")
        if current > 0 and not same_sources:
            issues.append("生命周期历史与当前快照尚未对齐")
        if current > 0 and any(recent[f"regular_{window}"] is None for window in (7, 30)):
            issues.append("近 7 ／ 30 天非清仓有日销缺口或货号歧义")
        stock_usable = snapshot_aligned and item["seen"] and not item["issues"] and not item["unexplained_negative_stock"]
        supplier = supplier_rules.get(item["supplier"])
        ratios = (supplier or {}).get("size_ratios", {}).get(item["size_group"], {})
        peak = max(ratios.values(), default=0)
        core = {name for name, weight in ratios.items() if weight == peak and peak > 0}
        confirmed = bool(replenishment_block(item["id"], decisions))
        live_performance = (recent["regular_7"] or 0) > 0 and (recent["regular_30"] or 0) > 0
        replenishment = []
        can_replenish = stock_usable and facts.get("stock_detail_available", True) and not confirmed
        reason_to_replenish = "核心尺码现货不足以覆盖交期，建议按供应商配比复核补码"
        if "brand_metrics" in item:
            computed = evaluate_replenishment(item, None, brand_rules=brand_rules)
            common["grade"] = computed["grade"]
            core = set()
            if can_replenish:
                issues.extend(computed["pending_reasons"])
                if computed["suggested_quantity"] and computed["allocation"] and not issues:
                    reason_to_replenish = f'{computed["grade"]} · {computed["replenishment_reason"]}，需人工确认'
                    replenishment = [{"name": size["name"], "available": _units(size["available_quantity"]),
                                      "quantity": size["suggested_quantity"]} for size in computed["size_details"]
                                     if size["suggested_quantity"] > 0]
                elif computed["suggested_quantity"]:
                    issues.append(f'{computed["grade"]} · 整款试算 {computed["suggested_quantity"]} 双，去补货建议复核')
        elif item["brand"] == "smiley":
            computed = evaluate_replenishment(item, None, brand_rules=brand_rules)
            common["grade"] = computed["grade"]
            core = {size["name"] for size in computed["size_details"]}
            if can_replenish:
                issues.extend(computed["pending_reasons"])
                reason_to_replenish = f'{computed["grade"]} · {computed["replenishment_reason"]}，已按码抵扣采购在途'
                replenishment = [{"name": size["name"], "available": _units(size["available_quantity"]),
                                  "quantity": size["suggested_quantity"]} for size in computed["size_details"]
                                 if size["suggested_quantity"] > 0]
        elif can_replenish and live_performance and item.get("launch_date") and core and supplier:
            # Use normal-channel demand so clearance sales cannot drive replenishment.
            listed_days = (sales_end - launch_day(item["launch_date"])).days + 1 if item.get("launch_date") else 0
            fact = {**item, "net_sales": recent["regular_30"], "observation_days": min(30, max(0, listed_days))}
            computed = evaluate_replenishment(fact, supplier)
            replenishment = [{"name": size["name"], "available": _units(size["available_quantity"]), "quantity": size["suggested_quantity"]}
                for size in computed["size_details"] if size["name"] in core and size["name"] in item["explicit_sizes"]
                and size["at_risk"] and size["suggested_quantity"] > 0]
        if stock_usable and current > 0 and prior and not confirmed and common.get("grade") not in ("动销", "爆款"):
            for kind in ("zero", "slow"):
                candidate = evaluate_alert(prior, kind, resolve_rule(alert_rules, kind, season))
                if not candidate["warning"]:
                    continue
                if kind == "zero":
                    if not prior.get("zero_confirmed"):
                        issues.append(_zero_review_reason(prior))
                        break
                    reason = f"档案上市满 {candidate['rule_age_days']} 天未见销售；核对渠道上架、曝光和核心尺码"
                elif live_performance or recent["regular_7"] is None or recent["regular_30"] is None:
                    continue
                else:
                    reason = f"参考售罄率低于 {candidate['rule_rate']}%，且近期非清仓净销未同时为正；复核是否需退出"
                actions.append({"kind": kind, "reason": reason, "quantity": None, "sizes": [],
                                "due_date": (calculation_day + timedelta(days=2 if kind == 'zero' else 5)).isoformat(), "channel": None,
                                "rule_age_days": candidate["rule_age_days"], "rule_rate": candidate["rule_rate"]})
                break
        if replenishment:
            actions.append({"kind": "replenish", "reason": reason_to_replenish,
                            "quantity": sum(size["quantity"] for size in replenishment), "sizes": replenishment,
                            "due_date": calculation_day.isoformat(), "channel": None})
        kinds = {action["kind"] for action in actions}
        low_sizes = {size["name"] for size in replenishment}
        other_stock = sum(max(0, _units(value)) for name, value in item["stock_by_size"].items() if name not in core)
        if current > 0:
            bucket = ("review" if not stock_usable else "size_imbalance" if low_sizes and other_stock else
                      "review" if issues and not actions else "selling" if live_performance and not actions else "watch")
            available[bucket] += current
            counts[bucket] += 1
            portfolio.append({key: common[key] for key in ("id", "sku", "original_sku", "product_name",
                "color", "season", "year", "category", "available_quantity")} | {
                    "status": "confirmed" if confirmed else bucket,
                    "historic_received": _units(prior["purchase_received_reference"]) if prior
                        and not prior["sales_issues"] and not prior["inbound_issues"] else 0,
                    "historic_net": _units(prior["net_sales"]) if prior and not prior["sales_issues"] else 0,
                })
        if issues and (current != 0 or recent["regular_30"] or recent["clearance_30"] or actions
                       or common.get("grade") in ("动销", "爆款")):
            actions.append({"kind": "review", "reason": "；".join(dict.fromkeys(issues)), "quantity": None, "sizes": [], "due_date": None, "channel": None})
        for action in actions:
            size_names = {size["name"] for size in action["sizes"]}
            size_inventory = [{"name": size["name"], "available": _units(item["stock_by_size"].get(size["name"])) if size["name"] in item["explicit_sizes"] else None,
                               "core": size["name"] in core, "in_action": size["name"] in size_names} for size in item["sizes"]]
            recommendations.append({**common, **action, "size_inventory": size_inventory})
    recommendations.sort(key=lambda row: (PRIORITY[row["kind"]], row["due_date"] or "9999", -(row["quantity"] or max(row["available_quantity"], 0)), row["sku"], row["id"]))
    stock = sum(available.values()) if stock_date else None
    sales = {key: totals[key] if valid else None for key, valid in covered_sales.items()}
    sales["total_30"] = sales["regular_30"] + sales["clearance_30"] if sales["regular_30"] is not None else None
    sales["coverage_days"] = (round(stock * 30 / sales["total_30"], 1)
        if snapshot_aligned and full_stock_scope and stock is not None and sales["total_30"] and sales["total_30"] > 0 else None)
    return {"recommendations": recommendations, "portfolio": portfolio, "unobservable": unobservable, "inventory": {"available": stock,
            "buckets": [{"key": key, "units": available[key], "styles": counts[key]} for key in BUCKETS] if stock is not None else [], **sales},
            "sources": {"stock_date": facts.get("stock_date"), "sales_end": facts.get("sales_end"), "aligned": aligned,
                        "historical": historical,
                        "stock_detail_available": facts.get("stock_detail_available", True),
                        "history_aligned": same_sources, "scope_complete": bool(stock_date and full_stock_scope),
                        "unmatched_stock_rows": facts.get("unmatched_stock_rows", 0)}}
