from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from api.routes import stock_phase_two, stock_replenishment
from domain.smiley_replenishment import RATIOS
from domain.stock_overview import build_overview
from domain.stock_replenishment import evaluate_replenishment, select_replenishment
from storage import stock_replenishment_facts as store


TODAY = date(2026, 12, 18)
END = TODAY - timedelta(days=1)


def product(sales=300, annual=400, stock=None, transit=None, sizes=tuple(RATIOS)):
    stock, transit = stock or {}, transit or {}
    return {"id": 1, "brand": "smiley", "sku": "S1", "supplier": "Factory", "size_group": "G",
            "sales_180": sales, "sales_365": annual, "available_quantity": str(sum(stock.values())),
            "sizes": [{"name": size} for size in sizes], "stock_by_size": stock, "transit_by_size": transit,
            "issues": [], "size_issues": []}


@pytest.mark.parametrize("recent,annual,on_hand,grade,quantity", [
    (30, 30, 100, "滞销", 0), (0, 30, 101, "切货", 0), (10, 31, 0, "未分级", 0),
    (299, 320, 0, "未分级", 0), (300, 300, 0, "动销", 150), (499, 510, 0, "动销", 150),
    (500, 500, 0, "爆款", 300), (501, None, 0, "爆款", 300), (0, None, 0, "待核对", None),
    (None, None, 0, "待核对", None),
])
def test_grade_boundaries_and_partial_year(recent, annual, on_hand, grade, quantity):
    item = product(recent, annual, {"37": on_hand})
    result = evaluate_replenishment(item, None)
    assert (result["grade"], result["suggested_quantity"]) == (grade, quantity)


def test_grading_uses_available_stock_only_and_is_exclusive_to_smiley():
    item = product(sales=30, annual=30, stock={"37": 100}, transit={"37": 200})
    assert evaluate_replenishment(item, None, deduct_transit=True)["grade"] == "滞销"
    item.update(available_quantity="101", stock_by_size={"37": 101})
    assert evaluate_replenishment(item, None)["grade"] == "切货"
    item.update(brand="cbanner_womens", net_sales="30", observation_days=30)
    result = evaluate_replenishment(item, None)
    assert "grade" not in result and result["pending_reasons"]


def test_exact_stock_thresholds_do_not_trigger_or_use_extra_sizes():
    item = product(stock={"35": 10, "36": 30, "37": 40, "38": 30, "39": 25, "40": 15}, sizes=["34", *RATIOS, "41"])
    assert evaluate_replenishment(item, None)["suggested_quantity"] == 0
    item.update(stock_by_size={**item["stock_by_size"], "35": 9, "37": 41})
    result = evaluate_replenishment(item, None)
    assert result["suggested_quantity"] == 9
    assert [s["name"] for s in result["size_details"] if s["at_risk"]] == ["35"]
    assert [s["target_quantity"] for s in result["size_details"]] == [15, 32, 39, 31, 21, 12]
    hot = product(500, 510, {"37": 300})
    assert evaluate_replenishment(hot, None)["suggested_quantity"] == 0
    hot = product(500, 510, {"37": 299})
    assert evaluate_replenishment(hot, None)["suggested_quantity"] == 222


def test_one_missing_size_triggers_even_above_total_and_each_size_is_checked():
    item = product(sales=336, stock=dict(zip(RATIOS, [14, 32, 54, 33, 21, 0])))
    result = evaluate_replenishment(item, None)
    assert result["replenishment_reason"] == "40 码现货＜10 双"
    basis = result["calculation_basis"]
    assert "336 双" in basis["商品分级"] and "动销标准 300 双" in basis["商品分级"]
    assert "现货共 154 双" in basis["现货判断"] and "40 码 0 双" in basis["单码不足"]
    assert "尺码之间不抵扣，共补 13 双" in basis["分码计算"]
    assert [s["suggested_quantity"] for s in result["size_details"]] == [1, 0, 0, 0, 0, 12]
    assert result["suggested_quantity"] == 13
    item = product(stock=dict(zip(RATIOS, [15, 32, 39, 31, 21, 11])))
    assert evaluate_replenishment(item, None)["suggested_quantity"] == 1


def test_stock_only_triggers_but_open_purchases_reduce_each_size_and_never_go_negative():
    item = product(stock={"35": 2}, transit={"35": 1000, "36": 10})
    result = evaluate_replenishment(item, None, deduct_transit=False)
    assert [s["suggested_quantity"] for s in result["size_details"]] == [0, 22, 39, 31, 21, 12]
    covered = evaluate_replenishment(product(transit=dict.fromkeys(RATIOS, 100)), None)
    assert covered["suggested_quantity"] == 0
    assert "已覆盖" in covered["replenishment_reason"]
    combined = evaluate_replenishment(product(sizes=["35-36", "37-38", "39-40"]), None)
    assert [s["ratio"] for s in combined["size_details"]] == [31, 47, 22]
    assert sum(s["suggested_quantity"] for s in combined["size_details"]) == 150
    for sizes in (["38", "39", "40", "41"], ["35-36", *RATIOS], []):
        assert evaluate_replenishment(product(sizes=sizes), None)["pending_reasons"]


def test_filtered_grades_respect_manual_clearance_and_supplier_totals():
    facts = {"items": [product(), {**product(500, 600), "id": 2, "sku": "S2"}]}
    response = select_replenishment(facts, {}, status="all", grade="爆款", blocked={2: "已确认清仓"})
    assert response["counts"] == {"suggested": 0, "pending": 0, "all": 1}
    assert response["items"][0]["blocked_reason"] == "已确认清仓"
    assert response["items"][0]["size_details"] == []
    assert response["supplier_summaries"][0]["suggested_quantity"] == 150
    assert not select_replenishment(facts, {}, status="pending")["items"]


def test_api_grade_filter_and_clearance(monkeypatch):
    app = FastAPI()
    app.include_router(stock_replenishment.router)
    app.state.repository = SimpleNamespace(product_archive_brands=lambda: ["smiley"])
    app.state.stock_replenishment_rules = SimpleNamespace(list_rules=lambda _: {})
    app.state.stock_operating = SimpleNamespace(decisions=lambda _: {2: {"confirmed": True}},
                                                replenishment_allocations=lambda *_: {})
    facts = {"items": [product(), {**product(500, 600), "id": 2, "sku": "S2"}]}
    monkeypatch.setattr(stock_replenishment, "load_replenishment_facts", lambda *args, **kwargs: facts)
    client = TestClient(app)
    url = "/stock-alerts/replenishment"
    response = client.get(url, params={"brand": "smiley", "status": "all", "grade": "爆款"})
    assert response.status_code == 200
    result = response.json()
    assert result["total"] == 1 and result["suggested_quantity"] == 0
    assert result["items"][0]["replenishment_reason"] == "商品组已确认清仓"
    assert client.get(url, params={"brand": "smiley"}).json()["suggested_quantity"] == 150


def test_daily_coverage_windows_and_overview_match_without_recent_sales(monkeypatch):
    products = [{"id": n, "brand": "smiley", "sku": f"S{n}", "size_range": "G",
                 "launch_date": "2026-01-01" if n == 2 else "2025-01-01"} for n in range(1, 5)]
    sizes = {"G": [{"name": name, "barcode": name} for name in RATIOS]}
    monkeypatch.setattr(store, "_catalog", lambda *args, **kwargs: (products, sizes))
    with create_engine("sqlite://").connect() as conn:
        conn.exec_driver_sql("""CREATE TABLE jst_full_stock (
            sync_date date, product_code text, style_code text, size text, available_qty int,
            purchase_in_transit_qty int, actual_stock_qty int, order_occupy_qty int)""")
        conn.exec_driver_sql("""CREATE TABLE factory_channel_sales_daily_summaries (
            sales_date date, brand text, match_status text, channel_group text, product_code text,
            quantity int, return_quantity int)""")
        dates = [{"day": (END - timedelta(days=i)).isoformat()} for i in range(351)]
        for table in ("jst_daily_sales", "vip_daily_sales"):
            conn.exec_driver_sql(f"CREATE TABLE {table} (sales_date date)")
            conn.execute(text(f"INSERT INTO {table} VALUES (:day)"), dates)
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries (sales_date,brand,match_status)
            VALUES (:day,'smiley','date_marker')"""), dates)
        conn.execute(text("""INSERT INTO jst_full_stock VALUES
            (:today,'S135','S1','35',0,0,0,0), (:today,'S235','S2','35',101,0,101,0),
            (:today,'S335','S3','35',1,0,1,0)"""), {"today": TODAY.isoformat()})
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries VALUES
            (:first,'smiley','matched','traditional','S1',300,0),
            (:previous,'smiley','matched','traditional','S1',250,0),
            (:first,'smiley','matched','traditional','S4',500,0),
            (:first,'other','matched','traditional','S1',200,0)"""),
            {"first": (END - timedelta(days=179)).isoformat(), "previous": (END - timedelta(days=180)).isoformat()})
        facts = store._load(conn, None, "smiley", TODAY, 7)
        rows = {r["id"]: r for r in select_replenishment(facts, {}, status="all")["items"]}
        assert rows[1]["sales_180"] == 300 and rows[1]["sales_365"] is None
        assert rows[1]["suggested_quantity"] == 150
        assert rows[2]["grade"] == "切货" and rows[2]["sales_365"] == 0
        assert rows[3]["grade"] == "待核对"
        assert rows[4]["grade"] == "爆款" and rows[4]["suggested_quantity"] is None
        assert "缺少该商品的库存快照明细" in rows[4]["pending_reasons"]
        overview = store._load(conn, None, "smiley", TODAY, 30, overview=True, shared={}, use_aligned_snapshot=True)
        actions = build_overview(overview, {**overview, "items": []}, {}, {}, TODAY)["recommendations"]
        action, = [r for r in actions if r["kind"] == "replenish"]
        assert action["id"] == 1 and action["quantity"] == 150 and "动销" in action["reason"]
        assert len(action["sizes"]) == 6
        conn.exec_driver_sql("""UPDATE jst_full_stock SET available_qty=-5, order_occupy_qty=5,
            purchase_in_transit_qty=10 WHERE style_code='S1'""")
        current = store._load(conn, None, "smiley", TODAY, 30)
        assert select_replenishment(current, {})["suggested_quantity"] == 145
        conn.exec_driver_sql("UPDATE jst_full_stock SET order_occupy_qty=0 WHERE style_code='S1'")
        current = store._load(conn, None, "smiley", TODAY, 30)
        assert not select_replenishment(current, {})["items"]
        extra_days = [{"day": (END - timedelta(days=i)).isoformat()} for i in range(351, 365)]
        for table in ("jst_daily_sales", "vip_daily_sales"):
            conn.execute(text(f"INSERT INTO {table} VALUES (:day)"), extra_days)
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries (sales_date,brand,match_status)
            VALUES (:day,'smiley','date_marker')"""), extra_days)
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries VALUES
            (:first,'smiley','matched','traditional','S1',10,0),
            (:previous,'smiley','matched','traditional','S1',50,0)"""),
            {"first": (END - timedelta(days=364)).isoformat(), "previous": (END - timedelta(days=365)).isoformat()})
        assert store.smiley_sales(conn, END, {"S1": None})["S1"] == {"sales_180": 300, "sales_365": 560}
        conn.execute(text("DELETE FROM vip_daily_sales WHERE sales_date=:day"), dates[140])
        assert store.smiley_sales(conn, END, {"S1": None}, single_sku="S1")["S1"]["sales_180"] is None


def test_smiley_trial_balances_all_transit_while_forecast_uses_only_confirmed(monkeypatch):
    facts = dict.fromkeys(("sku", "product_name", "category", "size_group", "sales_start", "cutoff", "baseline",
                          "orders", "known_volume", "sales_volume", "color", "season", "allocation_season",
                          "allocation_seasons", "heel_group", "related_categories", "other_colors", "reference",
                          "legacy_baseline"))
    facts.update(sizes=["34", *RATIOS], stock_date=TODAY, stock_ready=True, stock={"35": 5}, source_transit={"35": 10},
                 sales={}, sales_180=300, sales_365=600, sales_total=300, sales_days=30, sales_complete=True, confirmations=[])
    monkeypatch.setattr(stock_phase_two, "_load", lambda *args, **kwargs: facts)
    monkeypatch.setattr(stock_phase_two, "campaigns", lambda *args: [])
    state = SimpleNamespace(stock_operating=SimpleNamespace(decisions=lambda brand: {}))

    def trial(total):
        return stock_phase_two._planning_result(None, state, "smiley", 1, TODAY, TODAY, total, None, {})

    plan = trial(None)
    assert plan["recommended_total"] == 135 and plan["suggested"]["35"] == 0
    assert plan["eligible_transit"]["35"] == 0 and plan["demand"]["normal_shortage"] == 5
    manual = trial(85)["suggested"]
    assert sum(manual.values()) == 85 and manual["35"] == manual["34"] == 0
    facts["stock"]["35"] = -15
    held = trial(None)
    assert held["suggested"]["35"] == 20
    assert held["allocation_basis"] == "笑脸固定配比"
    assert trial(4)["suggested"] is None
    assert trial(5)["suggested"]["35"] == 5
    assert sum(trial(75)["suggested"].values()) == 75
    facts.update(sales_180=10, sales_365=30)
    assert trial(85)["suggested"] is None and trial(85)["blocked_reason"] == "滞销不补单"
