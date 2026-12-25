from datetime import date
from decimal import Decimal

import pytest

from domain.brand_grading import EBLAN, MEN, WOMEN, eblan_grade, mens_trial, price_review, season_days
from domain.brand_replenishment import brand_plan, first_order, mens_demand, mens_gap, split_gaps
from domain.stock_brand_rules import DEFAULTS
from domain.stock_replenishment import select_replenishment


def shoe(brand, qty, transit=0, **values):
    metrics = dict(week=42, regular=42, prev=10, month=150, summer=100, history=500, month_ok=True,
                   net7=42, age=100, selling=7, last5=5, last3=18, original="S", core_ok=True,
                   margin=".08", season="秋冬", style="女单鞋", special=False, arrivals=[],
                   net14=140, gross14=200, sell=70, rank=10, return_rate=40, core=100, remaining=40)
    metrics.update(values)
    return dict(brand=brand, id=1, sku="A", supplier="X", available_quantity=str(qty),
                purchase_in_transit=str(transit), sizes=[], size_issues=[], brand_metrics=metrics)


@pytest.mark.parametrize("week,stock,left,moq,expected", [
    (42, 96, 60, 60, 0), (35, 75, 60, 60, 60), (35, 75, 60, 100, 0),
    (140, 400, 60, 60, 200), (140, 400, 15, 60, 0), (140, 100, 20, 60, 300),
])
def test_women_turnover_and_single_color_minimum(week, stock, left, moq, expected):
    plan = brand_plan(shoe(WOMEN, stock, week=week, last3=week * 3 // 7), remaining=left, minimum=moq)
    assert plan["suggested_quantity"] == expected


def test_basis_uses_confirmed_arrivals_and_actual_minimum_for_women():
    item = shoe(WOMEN, 55, 80, arrivals=[{"day": 3, "sizes": {"37": 20}}])
    rules = {**DEFAULTS[WOMEN], "active": [14, 21, 28], "minimum": 65}
    row = select_replenishment({"items": [item]}, {}, brand_rules=rules)["items"][0]
    basis = row["calculation_basis"]
    assert "在仓 55 双 + 已确认到货 20 双 = 75 双" in basis["周转判断"]
    assert "不超过 14 天" in basis["周转判断"]
    assert "21 天" in basis["目标缺口"] and "缺口 51 双" in basis["目标缺口"]
    assert "最多可补 93 双" in basis["目标缺口"]
    assert "起订 65 双" in basis["起订与上限"] and row["suggested_quantity"] == 65


def test_mens_basis_tracks_peak_before_later_arrival_and_box_rounding():
    item = shoe(MEN, 0, 340, net7=77, vip7=0, arrivals=[{"day": 20, "sizes": {"40": 300}},
                                                        {"day": 31, "sizes": {"40": 40}}])
    rules = {**DEFAULTS[MEN], "box": 12}
    plan = brand_plan(item, rules=rules)
    basis = plan["calculation_basis"]
    assert "期内确认到货 300 双" in basis["测算范围"]
    assert "第 19 天缺口最大" in basis["最大缺口"] and "第 15–19 天需求约 55.00 双" in basis["最大缺口"]
    assert "缺货 14 天" in basis["到货前缺货"]
    assert "每箱 12 双" in basis["起订与箱规"] and plan["suggested_quantity"] == 60
    item["brand_metrics"]["stop"] = "档案停补"
    stopped = brand_plan(item, rules=rules)
    assert stopped["suggested_quantity"] == 0 and not stopped["calculation_basis"]


def test_eblan_basis_explains_core_size_trigger_and_actual_transit():
    item = shoe(EBLAN, 100, 10, sell=29, core=66)
    plan = brand_plan(item, rules={**DEFAULTS[EBLAN], "safety": 6})
    basis = plan["calculation_basis"]
    assert "核心齐码率 66.00% 低于 80%" in basis["触发条件"]
    assert "安全库存 6 天" in basis["需求目标"] and "160.00 双" in basis["需求目标"]
    assert "在仓 100 双 − 采购在途 10 双" in basis["库存抵扣"] and plan["suggested_quantity"] == 50


@pytest.mark.parametrize("deduct,quantity", [(False, 4), (True, 2)])
def test_supplier_basis_keeps_size_rounding_and_transit_choice(deduct, quantity):
    item = dict(id=1, sku="A", supplier="X", size_group="G", sizes=[{"name": "35"}, {"name": "36"}],
                net_sales="7", observation_days=7, available_quantity="0", stock_by_size={},
                transit_by_size={"35": 10}, issues=[], size_issues=[])
    rules = {"X": dict(lead_days=1, cover_days=2, size_ratios={"G": {"35": 1, "36": 1}})}
    row = select_replenishment({"items": [item]}, rules, deduct_transit=deduct)["items"][0]
    assert "1 天 + 到货后备货 2 天 = 3 天" in row["calculation_basis"]["备货周期"]
    assert ("未抵扣" in row["calculation_basis"]["库存抵扣"]) == (not deduct)
    assert row["size_details"][0]["target_demand"] == "1.50"
    assert row["suggested_quantity"] == quantity
    assert f"合计 {quantity} 双" in row["calculation_basis"]["库存抵扣"]


@pytest.mark.parametrize("inbound,expected", [([5, 0, 10], [10, 34, 16]), ([0, 5, 10], [15, 29, 16])])
def test_women_verified_size_gaps(inbound, expected):
    names = ["36", "37", "38"]
    item = shoe(WOMEN, 45, 15, arrivals=[{"day": 5, "sizes": dict(zip(names, inbound))}],
                size_sales=dict(zip(names, [60, 80, 60])))
    item.update(sizes=[{"name": n} for n in names], stock_by_size=dict(zip(names, [21, 14, 10])))
    trial = brand_plan(item, remaining=35)
    assert trial["suggested_quantity"] == 60 and trial["allocation"] is None
    result = brand_plan(item, remaining=35, verified=True)
    assert list(result["allocation"].values()) == expected
    item["stock_by_size"]["36"] += 1
    assert brand_plan(item, verified=True)["allocation"] is None


def test_women_initial_days_decline_and_late_shipment():
    assert brand_plan(shoe(WOMEN, 0, age=5, week=70))["grade"] == "一般"
    assert brand_plan(shoe(WOMEN, 0, age=6, last5=4))["grade"] == "新品观察"
    assert brand_plan(shoe(WOMEN, 0, week=70, last3=21))["suggested_quantity"] == 0
    item = shoe(WOMEN, 6, 40, week=21, last3=9, size_sales={"37": 1},
                arrivals=[{"day": 5, "sizes": {"37": 40}}])
    item.update(sizes=[{"name": "37"}], stock_by_size={"37": 6})
    result = brand_plan(item, verified=True)
    assert result["size_details"][0]["shortage"] == 9
    assert result["suggested_quantity"] == 0


@pytest.mark.parametrize("brand", [WOMEN, EBLAN])
def test_size_sales_batch_matches_single_style_and_list_preview(monkeypatch, brand):
    from datetime import timedelta
    from types import SimpleNamespace
    from sqlalchemy import create_engine, inspect, text
    from api.routes import stock_phase_two as api
    from domain.stock_alerts import ArchiveMatcher
    from domain.stock_brand_rules import DEFAULTS
    from storage import brand_replenishment_facts as metrics, stock_replenishment_facts as store
    from storage.stock_phase_two import _size_sales

    today = date(2026, 12, 21)
    products = [dict(id=i, sku=f"W{i}", size_range="G", launch_date="2026-11-21",
                     product_name="女单鞋", season_category="冬", brand=brand, supplier_name="厂商") for i in [1, 2]]
    names = [str(n) for n in range(220, 251, 5)]
    sizes = [dict(name=n, barcode=n) for n in names]
    matcher = ArchiveMatcher(products, {"G": set(names)})
    monkeypatch.setattr(store, "_catalog", lambda *args, **kwargs: (products, {"G": sizes}))
    monkeypatch.setattr(metrics, "_receipts", lambda *args: ({k: 90 for k in matcher.products}, set()))
    with create_engine("sqlite://").connect() as conn:
        conn.exec_driver_sql("""CREATE TABLE jst_full_stock (
            sync_date date, product_code text, style_code text, size text, available_qty int,
            purchase_in_transit_qty int, actual_stock_qty int, order_occupy_qty int, purchase_warehouse_stock_qty int)""")
        conn.exec_driver_sql("""CREATE TABLE factory_channel_sales_daily_summaries (
            sales_date date, brand text, match_status text, channel_group text, product_code text,
            quantity int, return_quantity int, gross_quantity int)""")
        conn.exec_driver_sql("""CREATE TABLE jst_daily_sales (sales_date date, product_code text,
            style_code text, color_spec text, barcode text, channel text, net_sales_quantity int)""")
        conn.exec_driver_sql("""CREATE TABLE vip_daily_sales (sales_date date, goods_code text,
            style_code text, size_name text, barcode text, sales_quantity int, return_quantity int)""")
        dates = [dict(day=today - timedelta(days=i), brand=brand) for i in range(1, 31)]
        for table in ("jst_daily_sales", "vip_daily_sales"):
            conn.execute(text(f"INSERT INTO {table} (sales_date) VALUES (:day)"), dates)
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries (sales_date,brand,match_status)
            VALUES (:day,:brand,'date_marker')"""), dates)
        for sku in ("W1", "W2"):
            conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries VALUES
                (:day,:brand,'matched','traditional',:sku,10,0,10)"""), [dict(row, sku=sku) for row in dates[:7]])
            conn.execute(text("""INSERT INTO jst_full_stock VALUES
                ('2026-12-21',:sku,:sku,:size,0,0,0,0,0)"""), [dict(sku=sku, size=n) for n in names])
        conn.exec_driver_sql("""UPDATE jst_full_stock SET available_qty=-3,order_occupy_qty=3
            WHERE product_code='W1' AND size='225'""")
        conn.exec_driver_sql("""INSERT INTO vip_daily_sales VALUES
            ('2026-12-20','W1','W1','36',null,20,2)""")
        if brand == EBLAN:
            conn.exec_driver_sql("INSERT INTO vip_daily_sales VALUES ('2026-12-19','W1','W1','36',null,1,1)")
            conn.exec_driver_sql("INSERT INTO jst_daily_sales VALUES ('2026-12-19','W1','W1','黑;230',null,'唯品',1)")
        conn.exec_driver_sql("""INSERT INTO jst_daily_sales VALUES
            ('2026-12-20','W1','W1','黑;230',null,'唯品',100),
            ('2026-12-20','W1','W1','黑;235',null,'天猫',30),
            ('2026-12-20','W1','W1','黑;240',null,'拼多多清仓',200),
            ('2026-12-20','W2','W2','白;240',null,'唯品',15)""")
        if brand == WOMEN:
            conn.exec_driver_sql("DELETE FROM vip_daily_sales WHERE sales_date='2026-12-01'")
            conn.exec_driver_sql("INSERT INTO jst_daily_sales VALUES ('2026-12-01','W1','W1','黑;240',null,'天猫',99)")
        facts = store._load(conn, None, brand, today, 30, allocation_rules=DEFAULTS[brand])
        source = facts["items"][0]["brand_metrics"]
        single = _size_sales(conn, inspect(conn), matcher, (brand, 1), sizes, ["W1"], today)
        expected = {"230": 18 if brand == EBLAN else 20, "235": 30}
        assert single["sales"] == expected
        assert source["size_sales_days"] == (30 if brand == EBLAN else 29)
        assert source["size_sales"] == dict.fromkeys(names, 0) | expected
        assert facts["items"][1]["brand_metrics"]["size_sales"]["240"] == 15
        rows = {r["id"]: r for r in select_replenishment(facts, {}, status="all")["items"]}
        plan = rows[1]
        split = plan["preview_allocation"] if brand == WOMEN else plan["allocation"]
        assert split["225"] == 3 and sum(split.values()) == plan["suggested_quantity"]
        assert plan["size_details"][1]["order_shortage"] == 3
        if brand == EBLAN:
            assert all(split[n] >= 1 for n in ("230", "235", "240"))
        else:
            assert split["240"] == 0 and plan["allocation"] is None
        assert sum(brand_plan(facts["items"][0], verified=True, total=60)["allocation"].values()) == 60
        assert brand_plan(facts["items"][0], total=999)["allocation"] is None
        detail = dict.fromkeys(("sku", "product_name", "category", "size_group", "baseline", "orders", "color",
                               "season", "allocation_season", "allocation_seasons", "heel_group", "related_categories",
                               "other_colors", "reference", "legacy_baseline"))
        detail.update(single, sizes=names, stock_date=today, stock_ready=True, stock={"225": -3}, source_transit={},
                      confirmations=[], brand_item=facts["items"][0], grade_end=facts["sales_end"])
        monkeypatch.setattr(api, "_load", lambda *args, **kwargs: detail)
        monkeypatch.setattr(api, "campaigns", lambda *args: [])
        state = SimpleNamespace(stock_operating=SimpleNamespace(decisions=lambda brand: {}))
        preview = api._planning_result(None, state, brand, 1, today, today, None, None, {})
        assert preview["suggested"] == split
        assert preview["requires_verification"] == (brand == WOMEN)
        assert preview["allocation_basis"] == plan["allocation_basis"]
        approved = api._planning_result(None, state, brand, 1, today, today, 60, None, {}, trial={"verified": True})
        assert not approved["requires_verification"] and sum(approved["suggested"].values()) == 60
        assert approved["total"] == 60 and approved["recommended_total"] == plan["suggested_quantity"]


def test_womens_sample_and_brand_specific_limits():
    item = shoe(WOMEN, 0, size_sales={"230": 30, "235": 60})
    item.update(sizes=[{"name": "230"}, {"name": "235"}], stock_by_size={})
    assert brand_plan(item, total=59, verified=True)["allocation"] is None
    assert brand_plan(item, total=60)["preview_allocation"] == {"230": 20, "235": 40}
    assert brand_plan(item, total=60, verified=True)["allocation"] == {"230": 20, "235": 40}
    assert brand_plan(item, total=60, verified=True, reference={})["allocation"] is None
    assert brand_plan(item, total=60, verified=True, reference={"230": 3, "235": 1})["allocation"] == {"230": 45, "235": 15}
    item["brand_metrics"].pop("size_sales")
    pending = brand_plan(item)
    assert not pending["allocation"] and any("样本" in issue for issue in pending["pending_reasons"])


def test_eblan_fallback_and_same_size_transit_before_core_replenishment():
    names = [str(n) for n in range(220, 251, 5)]
    item = shoe(EBLAN, -5, transit=3, order_holds_checked=True, core=0, size_sales_issue="无分码净销")
    item.update(sizes=[{"name": n} for n in names], stock_by_size={"230": -5}, transit_by_size={"230": 3})
    plan = brand_plan(item, total=5)
    assert "品类模板" in plan["allocation_basis"]
    assert plan["allocation"]["230"] == 3 and plan["allocation"]["235"] == 1 and plan["allocation"]["240"] == 1
    assert not brand_plan(item, total=4)["allocation"]
    item["brand_metrics"]["core"] = None
    assert not brand_plan(item)["allocation"]
    item["brand_metrics"].update(core=0, style="其他")
    assert not brand_plan(item)["allocation"]


def test_mens_approval_quantity_and_pack():
    assert mens_demand(70, 70, 7) == 5.5
    assert mens_demand(70, 0, 7) == 10
    assert mens_demand(140, 70, 7) == 15.5
    item = shoe(MEN, 100, 20, arrivals=[{"day": 10, "sizes": {"40": 20}}])
    assert brand_plan(item, daily="10", gross=True)["suggested_quantity"] == 45
    plan = brand_plan(item, daily="5.5")
    assert plan["gap"] == plan["suggested_quantity"] == 45
    assert brand_plan(item, daily="5.5", box=40)["suggested_quantity"] == 80
    assert brand_plan(item, daily="5.5", box=40, remaining=30)["suggested_quantity"] == 0
    item["brand_metrics"]["original"] = "D"
    assert brand_plan(item, daily="5.5")["suggested_quantity"] == 0
    item["brand_metrics"].update(original="S", pdd_clearance=["清仓门店一"])
    stopped = brand_plan(item, daily="5.5")
    assert stopped["suggested_quantity"] == 0 and "清仓门店一" in stopped["rule_notes"][-1]
    assert mens_gap(5, 0, {6: 100}, 3, 10) == (15, [1, 2])
    assert mens_gap(5, 0, {3: 40}, 3, 10, safety=2, backlog=5) == (7, [1, 2])


def test_mens_grading_protection_and_risk():
    m = shoe(MEN, 200)["brand_metrics"]
    assert mens_trial(m, 200, 0)[0] == "S"
    assert mens_trial(m | {"core_ok": False}, 200, 0)[0] == "B"
    assert mens_trial(m | {"margin": None}, 200, 0)[0] == "待核对"
    assert mens_trial(m | {"margin": "0.049"}, 200, 0)[0] == "B"
    summer = m | {"style": "男凉鞋", "winter_review": True}
    assert mens_trial(summer, 70, 0)[0] == "B"
    assert mens_trial(summer, 71, 0)[0] == "C"
    old = m | dict(regular=1, month=7, week=1)
    assert any("清仓复核" in s for s in mens_trial(old, 273, 0)[1])
    assert mens_trial(old | {"age": 60}, 273, 0)[0] == "B"
    assert mens_trial(old | {"age": 60, "original": "C"}, 273, 0)[0] == "待核对"
    assert mens_trial(old | {"month": 0, "history": 0, "current_year": True}, 273, 0)[0] == "D"
    flags, missing, rate = price_review(100, 200, 199, 201, "-19.28", 100)
    assert flags == ["到手价"] and not missing and rate == Decimal("-0.0964")
    assert price_review(100, 200, 199, 201, "-19.26", 100)[2] is None


def test_mens_allocation_uses_actual_sizes_and_separate_approved_quantity():
    names = [str(n) for n in range(240, 286, 5)]
    weights = dict(zip(names, [43, 95, 209, 247, 273, 170, 98, 0, 0, 0]))
    stock = dict(zip(names, [19, 17, 45, 45, 43, 15, 13, 0, 0, 0]))
    item = shoe(MEN, sum(stock.values()), original="B", shipped=weights, net7=156, vip7=4,
                shipment_days=354, shipment_window=365, order_holds_checked=True)
    item.update(sizes=[{"name": n} for n in names], stock_by_size=stock)
    trial = brand_plan(item)
    assert trial["suggested_quantity"] == 155
    assert list(trial["allocation"].values()) == [0, 13, 30, 35, 39, 24, 14, 0, 0, 0]
    assert "354 天" in trial["allocation_basis"]
    assert any("缺 11 天" in line for line in trial["rule_notes"])
    listing = select_replenishment({"items": [item]}, {})["items"][0]
    assert listing["allocation"] == trial["allocation"] and "brand_metrics" not in listing
    assert sum(brand_plan(item, total=100)["allocation"].values()) == 100
    assert brand_plan(item, total=156)["allocation"] is None
    assert brand_plan(item, total=39)["allocation"] is None
    assert brand_plan(item, total=99, box=10)["allocation"] is None
    assert brand_plan(item, template="standard")["allocation"] is None
    extended = brand_plan(item, template="extended", total=100)
    assert extended["allocation"]["285"] > 0 and sum(extended["allocation"].values()) == 100
    assert not first_order(MEN, names, "", 100)
    item["brand_metrics"]["shipped"] = dict.fromkeys(names, 1)
    assert brand_plan(item)["allocation"] is None
    item["brand_metrics"]["style_shipped"] = weights
    assert brand_plan(item)["allocation"] == trial["allocation"]
    item["brand_metrics"]["stale_stock"] = True
    assert brand_plan(item)["allocation"] is None


def test_mens_commitments_are_reserved_once_and_only_against_same_size_confirmations():
    item = shoe(MEN, 4, transit=4, original="B", shipped={"240": 0, "245": 100}, order_holds_checked=True)
    item.update(sizes=[{"name": "240"}, {"name": "245"}], stock_by_size={"240": -6, "245": 10})
    plan = brand_plan(item, daily=10)
    assert plan["suggested_quantity"] == 76 and plan["allocation"] == {"240": 6, "245": 70}
    item["brand_metrics"]["arrivals"] = [{"day": 10, "sizes": {"240": 4}}]
    partial = brand_plan(item, daily=10)
    assert partial["suggested_quantity"] == 72 and partial["allocation"] == {"240": 2, "245": 70}
    assert partial["size_details"][0]["order_shortage"] == 2
    item["purchase_in_transit"] = "6"
    item["brand_metrics"]["arrivals"] = [{"day": 15, "sizes": {"240": 6}}]
    covered = brand_plan(item, daily=10)
    assert covered["allocation"] == {"240": 0, "245": 70}
    assert "order_shortage" not in covered["size_details"][0]
    item["brand_metrics"]["arrivals"] = [{"day": 16, "sizes": {"240": 6}}]
    assert brand_plan(item, daily=10)["allocation"]["240"] == 6
    item["brand_metrics"]["arrivals"] = [{"day": 10, "sizes": {"245": 4}}]
    assert brand_plan(item, daily=10)["allocation"]["240"] == 6
    item["brand_metrics"]["order_holds_checked"] = False
    assert brand_plan(item, daily=10)["allocation"] is None
    item["brand_metrics"]["order_holds_checked"] = True
    item["stock_by_size"]["245"] = 11
    assert brand_plan(item, daily=10)["allocation"] is None


def test_mens_surplus_other_sizes_cannot_cancel_held_orders_or_bypass_minimum():
    item = shoe(MEN, 190, original="B", month=500, shipped={"240": 0, "245": 100}, order_holds_checked=True)
    item.update(sizes=[{"name": "240"}, {"name": "245"}], stock_by_size={"240": -50, "245": 240})
    plan = brand_plan(item, daily=10, remaining=21)
    assert plan["gap"] == 50 and plan["allocation"] == {"240": 50, "245": 0}
    assert brand_plan(item, daily=10, minimum=60)["suggested_quantity"] == 0
    assert brand_plan(item, daily=10, remaining=21, box=12)["suggested_quantity"] == 0
    rejected = brand_plan(item, daily=10, total=40)
    assert not rejected["allocation"] and any("订单占用缺口 50" in reason for reason in rejected["pending_reasons"])


def test_mens_plan_previews_the_same_sizes_as_list_without_30_day_forecast(monkeypatch):
    from types import SimpleNamespace
    from api.routes import stock_phase_two as api

    today = date(2026, 12, 21)
    names = [str(n) for n in range(240, 286, 5)]
    item = shoe(MEN, 0, net7=70, original="B", shipped=dict.fromkeys(names, 10))
    item.update(sizes=[{"name": n} for n in names], stock_by_size={})
    facts = dict.fromkeys(("sku", "product_name", "category", "size_group", "sales_start", "cutoff", "baseline",
                          "orders", "known_volume", "sales_volume", "color", "season", "allocation_season",
                          "allocation_seasons", "heel_group", "related_categories", "other_colors", "reference",
                          "legacy_baseline"))
    facts.update(sizes=names, stock_date=today, stock_ready=True, stock={}, source_transit={}, sales={},
                 sales_total=0, sales_days=30, sales_complete=False, confirmations=[], brand_item=item, grade_end=today)
    monkeypatch.setattr(api, "_load", lambda *args, **kwargs: facts)
    monkeypatch.setattr(api, "campaigns", lambda *args: [])
    state = SimpleNamespace(stock_operating=SimpleNamespace(decisions=lambda brand: {}))
    preview = api._planning_result(None, state, MEN, 1, today, today, None, None, {})
    assert preview["total"] is None and preview["recommended_total"] == 70
    assert preview["suggested"] == select_replenishment({"items": [item]}, {})["items"][0]["allocation"]
    assert preview["demand"]["normal"] is None
    approved = api._planning_result(None, state, MEN, 1, today, today, 50, None, {}, trial={"template": "extended"})
    assert approved["total"] == sum(approved["suggested"].values()) == 50
    assert approved["allocation_basis"] == "指定特大码补单模板"
    assert approved["weights"]["285"] == 3


def test_mens_list_reads_valid_shipment_days_and_does_not_mix_styles(monkeypatch):
    from datetime import timedelta
    from sqlalchemy import create_engine, text
    from storage import stock_replenishment_facts as store
    from domain.stock_brand_rules import DEFAULTS

    today = date(2026, 12, 21)
    products = [dict(id=i, sku=f"M{i}", size_range="G", launch_date="2026-01-01",
                     product_level="B", brand=MEN, supplier_name="厂商") for i in [1, 2, 3]]
    groups = {"G": [{"name": n, "barcode": n} for n in ("240", "245")]}
    monkeypatch.setattr(store, "_catalog", lambda *args, **kwargs: (products, groups))
    with create_engine("sqlite://").connect() as conn:
        conn.exec_driver_sql("""CREATE TABLE jst_full_stock (
            sync_date date, product_code text, style_code text, size text, available_qty int,
            purchase_in_transit_qty int, actual_stock_qty int, order_occupy_qty int, purchase_warehouse_stock_qty int)""")
        conn.exec_driver_sql("""CREATE TABLE factory_channel_sales_daily_summaries (
            sales_date date, brand text, match_status text, channel_group text, product_code text,
            quantity int, return_quantity int, gross_quantity int)""")
        conn.exec_driver_sql("""CREATE TABLE jst_daily_sales (sales_date date, product_code text,
            style_code text, color_spec text, barcode text, channel text, shipped_quantity int)""")
        conn.exec_driver_sql("CREATE TABLE vip_daily_sales (sales_date date)")
        dates = [{"day": (today - timedelta(days=i)).isoformat()} for i in range(1, 355)]
        for table in ("jst_daily_sales", "vip_daily_sales"):
            conn.execute(text(f"INSERT INTO {table} (sales_date) VALUES (:day)"), dates)
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries (sales_date,brand,match_status)
            VALUES (:day,'cbanner_mens','date_marker')"""), dates)
        for sku in ("M1", "M2", "M3"):
            conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries VALUES
                ('2026-12-20','cbanner_mens','matched','traditional',:sku,70,0,70)"""), {"sku": sku})
        conn.exec_driver_sql("""INSERT INTO jst_full_stock VALUES
            ('2026-12-21','M1','M1','240',-6,0,0,6,1), ('2026-12-21','M1','M1','245',10,0,10,0,0),
            ('2026-12-21','M2','M2','240',2,0,2,0,0), ('2026-12-21','M3','M3','240',-2,0,1,1,0)""")
        conn.exec_driver_sql("""INSERT INTO jst_daily_sales VALUES
            ('2026-01-05','M1','M1','黑;245',null,'天猫',100),
            ('2026-11-04','M1','M1','黑;240',null,'拼多多清仓',200),
            ('2026-11-04','M1','M1','黑;240',null,'VMI',200),
            ('2026-11-04','M2','M2','白;240',null,'天猫',45),
            ('2026-11-05','M2','M2','白;999',null,'天猫',15)""")
        facts = store._load(conn, None, MEN, today, 30, allocation_rules=DEFAULTS[MEN])
        rows = {r["id"]: r for r in select_replenishment(facts, {}, status="all")["items"]}
        assert rows[1]["allocation"] == {"240": 5, "245": 70}
        assert rows[1]["allocation_basis"] == "本款发货 100 双 · 覆盖 354 天"
        assert rows[1]["stock_by_size"] == {"240": "-6", "245": "10"}
        assert rows[1]["purchase_warehouse_by_size"] == {"240": "1", "245": "0"}
        assert rows[2]["allocation"] is None and any("映射" in s for s in rows[2]["pending_reasons"])
        assert rows[3]["suggested_quantity"] is None and rows[3]["allocation"] is None


def test_shoe_size_templates_and_approved_distribution():
    names = [str(n) for n in range(38, 47)]
    weights = dict(zip(names, [76, 143, 190, 253, 268, 157, 72, 91, 54]))
    inv = dict(zip(names, [0, 8.70, 23.03, 24.08, 18.96, 12.71, 0, 5.08, 0]))
    assert list(split_gaps(names, weights, inv, 100).values()) == [11, 12, 5, 13, 21, 11, 11, 8, 8]
    assert not first_order(MEN, names, "", 100)
    assert first_order(MEN, names[:7], "", 100)["40"] == 21
    assert first_order(MEN, names[:7], "", 100, cotton=True)["40"] == 20
    mm = [str(n) for n in range(220, 251, 5)]
    assert first_order(EBLAN, mm, "女凉鞋", 100)["250"] == 8
    assert first_order(EBLAN, mm, "女单鞋", 100)["220"] == 0
    assert not first_order(EBLAN, mm, "女靴", 100)
    assert split_gaps(names[:2], {"38": 1, "39": 1}, {}, 1) == {"38": 1, "39": 0}


def test_eblan_score_calendar_and_triggers():
    item = shoe(EBLAN, 100, 10)
    m = item["brand_metrics"]
    assert eblan_grade(m, 10, []) == "S"
    assert eblan_grade(m | {"return_rate": 65, "avg_return": 60}, 10, []) == "A"
    assert eblan_grade(m | {"age": 14}, 10, []) == "测试T"
    assert eblan_grade(m | {"sell": None}, 10, []) == "待核对"
    assert season_days(date(2026, 12, 20), "秋冬") == 42
    assert season_days(date(2027, 1, 1), "冬季") == 30
    assert season_days(date(2026, 12, 20), "春秋") == 0
    assert brand_plan(item)["suggested_quantity"] == 40
    assert brand_plan(item, factor="1.2")["suggested_quantity"] == 70
    assert brand_plan(item, remaining=15)["suggested_quantity"] == 0
    assert brand_plan(item, recoverable=331)["suggested_quantity"] == 0
    unknown = shoe(EBLAN, 100, 10, sell=None, sell_issue="入库待核")
    assert brand_plan(unknown)["suggested_quantity"] is None
    assert brand_plan(unknown, sell="70")["suggested_quantity"] == 40
    assert brand_plan(item, two_weeks_below=True)["grade"] == "A"
    assert brand_plan(shoe(EBLAN, 150))["suggested_quantity"] == 0
    assert brand_plan(shoe(EBLAN, 100, sell=29, core=80))["suggested_quantity"] == 0
    assert brand_plan(shoe(EBLAN, 100, sell=29, core=66))["suggested_quantity"] == 50


def test_block_and_filters_override_supplier_rules():
    facts = {"items": [shoe(WOMEN, 60)], "brand_grades": ["一般"]}
    rules = {"X": {"min_order_qty": 300}}
    result = select_replenishment(facts, rules, grade="一般")
    assert result["suggested_quantity"] == 60
    assert result["supplier_summaries"][0]["moq_gap"] is None
    assert "brand_metrics" not in result["items"][0]
    blocked = select_replenishment(facts, rules, blocked={1: "清仓"}, status="all")
    assert blocked["suggested_quantity"] == 0 and blocked["items"][0]["grade"] == "一般"
    assert not blocked["items"][0].get("calculation_basis")


def test_eblan_winter_control_consistent_with_stocking_report():
    from datetime import timedelta
    from domain.new_product_stocking import stocking_decision

    end = date(2027, 1, 16)
    data = dict(launch=end - timedelta(days=18), cutoff=end, sizes=["235"],
                days={end - timedelta(days=d): 10 for d in range(14)},
                size_sales={"235": 70}, available={"235": 1}, in_transit={},
                stock_seen=True, unmatched_sizes=False, year="2026", season="冬季")
    report = stocking_decision(**data)
    assert report["lifecycle"] == "控量期" and report["suggested_quantity"] is None
    assert stocking_decision(**data, business_day=date(2027, 2, 1)) is None


def test_eblan_core_sizes_first_without_increasing_total():
    item = shoe(EBLAN, 100, 10, core=0, size_sales={"36": 0, "37": 1, "38": 0, "39": 200})
    item.update(sizes=[{"name": n} for n in ("36", "37", "38", "39")],
                stock_by_size={"39": 100}, transit_by_size={"39": 10})
    plan = brand_plan(item)
    assert sum(plan["allocation"].values()) == 40
    assert all(plan["allocation"][n] > 0 for n in ("36", "37", "38"))


def test_grade_filter_rejects_cross_brand_values_and_hides_internal_metrics(monkeypatch):
    from types import SimpleNamespace
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routes import stock_replenishment as api

    app = FastAPI()
    app.include_router(api.router)
    app.state.repository = SimpleNamespace(product_archive_brands=lambda: [MEN, WOMEN, EBLAN])
    app.state.stock_replenishment_rules = SimpleNamespace(list_rules=lambda _: {})
    monkeypatch.setattr(api, "load_replenishment_facts", lambda repo, brand, **kw: {
        "items": [shoe(brand, 60)], "brand_grades": list(api.GRADES[brand])})
    client = TestClient(app)
    path = "/stock-alerts/replenishment"
    assert client.get(path, params={"brand": MEN, "grade": "好卖"}).status_code == 422
    for brand, grade in [(WOMEN, "一般"), (EBLAN, "S"), (MEN, "S")]:
        response = client.get(path, params={"brand": brand, "grade": grade, "status": "all"})
        assert response.status_code == 200
        data = response.json()
        assert data["items"][0]["grade"] == grade
        assert data["items"][0]["calculation_basis"]["日均需求"]
        assert "brand_metrics" not in response.text and "cost_price" not in response.text


def test_brand_windows_group_same_day_orders_and_keep_clearance_out():
    from datetime import timedelta
    from sqlalchemy import create_engine, text
    from storage.brand_replenishment_facts import _windows

    end = date(2026, 12, 19)
    with create_engine("sqlite://").begin() as conn:
        conn.exec_driver_sql("""CREATE TABLE factory_channel_sales_daily_summaries (
            brand text, sales_date date, product_code text, match_status text, channel_group text,
            quantity int, gross_quantity int, return_quantity int)""")
        for days, channel, gross in [(0, "live", 3), (0, "traditional", 7), (1, "clearance", 50),
                                    (6, "traditional", 1), (7, "traditional", 9)]:
            conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries
                VALUES (:brand,:day,'SKU','matched',:channel,:net,:gross,1)"""),
                dict(brand=MEN, day=end-timedelta(days=days), channel=channel, net=gross-1, gross=gross))
        windows, _ = _windows(conn, MEN, end, {})
        m = windows["SKU"]
        assert (m["week"], m["regular"], m["prev"], m["net7"], m["selling"]) == (61, 11, 9, 8, 2)
