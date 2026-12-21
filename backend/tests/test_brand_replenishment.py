from datetime import date
from decimal import Decimal

import pytest

from domain.brand_grading import EBLAN, MEN, WOMEN, eblan_grade, mens_trial, price_review, season_days
from domain.brand_replenishment import brand_plan, first_order, mens_demand, mens_gap, split_gaps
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
