from datetime import date, timedelta

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, text

from api.routes import stock_overview as routes
from domain.stock_overview import build_overview
from storage.stock_alert_tasks import StockAlertTaskRepository, TaskConflict
from storage.stock_overview import load_stock_overview
from storage import stock_overview as overview_store
from storage import stock_replenishment_facts as replenishment_store

TODAY = date(2026, 11, 20)
BRAND = "cbanner_womens"


def facts(*, regular_7=70, regular_30=300, clearance_30=0, complete=True, stock=(0, 1000), stock_date=TODAY):
    row = {"id": 1, "brand": BRAND, "sku": "SHOE", "year": "2024", "season": "winter", "launch_date": "2024-10-01",
           "supplier": "Maker", "size_group": "G", "sizes": [{"name": "37"}, {"name": "40"}],
           "available_quantity": str(sum(stock)), "stock_by_size": dict(zip(("37", "40"), stock)), "transit_by_size": {},
           "explicit_sizes": ["37", "40"], "size_issues": [], "issues": [], "ambiguous_sales": False, "seen": True,
           "unexplained_negative_stock": False, "regular_7": regular_7, "regular_30": regular_30,
           "clearance_7": 0, "clearance_30": clearance_30}
    return {"items": [row], "stock_date": stock_date.isoformat(), "sales_end": (TODAY - timedelta(days=1)).isoformat(),
            "window_complete": {"7": complete, "30": complete}}


def history(recent, *, gross=9300, net=9000, confirmed=False, issues=None):
    return {**recent, "items": [{**recent["items"][0], "listed_days": 770,
                 "gross_sales": str(gross), "net_sales": str(net), "purchase_received_reference": "10000",
                 "sales_issues": issues or [], "inbound_issues": [], "zero_confirmed": confirmed}]}


SUPPLIERS = {"Maker": {"size_ratios": {"G": {"37": 4, "40": 1}}, "lead_days": 15, "cover_days": 14}}


def build(recent, prior=None, *, decisions=None):
    return build_overview(recent, prior or history(recent), {}, SUPPLIERS, TODAY, decisions=decisions)


def test_regular_demand_generates_replenishment_and_keeps_clearance_sales_in_totals():
    recent = facts(stock=(0, 1000), clearance_30=2000)
    result = build(recent)
    rows = result["recommendations"]
    assert {row["kind"] for row in rows} == {"replenish"}
    assert rows[0]["sizes"] == [{"name": "37", "available": 0, "quantity": 232}]
    assert result["inventory"]["total_30"] == 2300
    assert sum(bucket["units"] for bucket in result["inventory"]["buckets"]) == 1000


def test_low_sell_through_remains_actionable_without_an_exit_rule():
    recent = facts(regular_7=0, regular_30=0)
    result = build(recent, history(recent, gross=1100, net=1000))
    assert {row["kind"] for row in result["recommendations"]} == {"slow"}


def test_clearance_sales_do_not_cause_replenishment_and_missing_sales_is_unknown():
    recent = facts(regular_7=0, regular_30=0, clearance_30=1000)
    assert "replenish" not in {row["kind"] for row in build(recent)["recommendations"]}
    result = build(facts(complete=False))
    assert {row["kind"] for row in result["recommendations"]} == {"review"}
    assert result["inventory"]["regular_30"] is None
    assert result["inventory"]["coverage_days"] is None


def test_confirmed_clearance_blocks_replenishment_and_missing_size_is_not_zero():
    recent = facts(stock=(0, 0))
    assert {row["kind"] for row in build(recent)["recommendations"]} == {"replenish"}
    assert not build(recent, decisions={1: {"confirmed": True}})["recommendations"]
    recent["items"][0]["explicit_sizes"] = ["40"]
    assert not build(recent)["recommendations"]


def test_overview_explains_negative_stock_and_size_mismatches(monkeypatch):
    engine = create_engine("sqlite://")
    end = TODAY - timedelta(days=1)
    sizes = {
        "G": [{"name": "37", "barcode": "37"}, {"name": "40", "barcode": "40"}],
        "女鞋尺码组220-250": [{"name": str(size), "barcode": str(size)} for size in range(220, 251, 5)],
    }
    products = [
        {"id": product_id, "brand": BRAND, "sku": f"SHOE{product_id}", "size_range": "G",
         "supplier_name": "Maker", "launch_date": "2024-10-01", "year": "2024", "season_category": "winter"}
        for product_id in range(1, 8)
    ]
    products[4].update(size_range="女鞋尺码组220-250", color_code="02")
    products[6].update(size_range="")
    monkeypatch.setattr(replenishment_store, "_catalog", lambda *args, **kwargs: (products, sizes))

    with engine.connect() as conn:
        conn.exec_driver_sql("""CREATE TABLE jst_full_stock (
            sync_date date, product_code text, style_code text, size text,
            available_qty int, purchase_in_transit_qty int, actual_stock_qty int, order_occupy_qty int
        )""")
        conn.exec_driver_sql("CREATE TABLE jst_daily_sales (sales_date date)")
        conn.exec_driver_sql("CREATE TABLE vip_daily_sales (sales_date date)")
        conn.exec_driver_sql("CREATE TABLE jst_daily_stock (stock_date_value date, product_code text, available_qty int)")
        conn.exec_driver_sql("""CREATE TABLE factory_channel_sales_daily_summaries (
            sales_date date, brand text, match_status text, channel_group text, product_code text, quantity int
        )""")
        conn.execute(text("""INSERT INTO jst_full_stock VALUES
            (:day,'ITEM1-37','SHOE1','37',-2,0,0,2), (:day,'ITEM1-40','SHOE1','40',344,0,344,0),
            (:day,'ITEM2-37','SHOE2','37',-2,0,0,0), (:day,'ITEM2-37','SHOE2','37',0,0,2,2),
            (:day,'ITEM2-40','SHOE2','40',344,0,344,0),
            (:day,'ITEM3-37','SHOE3','37',-2,0,0,2), (:day,'ITEM3-40','SHOE3','40',0,0,0,0),
            (:day,'ITEM4-37','SHOE4','37',-2,0,0,NULL), (:day,'ITEM4-40','SHOE4','40',344,0,344,0),
            (:day,'SHOE640','SHOE6','37',2,3,2,0), (:day,'SHOE7-37','SHOE7','37',2,0,2,0)
        """), {"day": TODAY})
        conn.execute(text("INSERT INTO jst_full_stock VALUES (:day,:code,'SHOE5',:size,:qty,0,:qty,0)"), [
            {"day": TODAY, "code": f"SHOE502{size}", "size": str(size), "qty": qty}
            for size, qty in zip(range(34, 41), (6, 8, 9, 11, 10, 8, 5))
        ])
        coverage = [{"day": end - timedelta(days=i), "brand": BRAND} for i in range(30)]
        conn.execute(text("INSERT INTO jst_daily_sales VALUES (:day)"), coverage)
        conn.execute(text("INSERT INTO vip_daily_sales VALUES (:day)"), coverage)
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries (sales_date,brand,match_status)
            VALUES (:day,:brand,'date_marker')"""), coverage)
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries VALUES
            (:day,:brand,'matched','traditional','SHOE3',30),
            (:day,:brand,'matched','traditional','SHOE1',30)"""), {"day": end, "brand": BRAND})
        recent = replenishment_store._load(conn, None, BRAND, TODAY, 30, overview=True)
        conn.execute(text("INSERT INTO jst_daily_stock VALUES (:day,'SHOE1',300)"), {"day": TODAY})
        tomorrow = TODAY + timedelta(days=1)
        conn.execute(text("UPDATE jst_full_stock SET sync_date = :day"), {"day": tomorrow})
        conn.execute(text("INSERT INTO jst_daily_sales VALUES (:day)"), {"day": TODAY})
        conn.execute(text("INSERT INTO vip_daily_sales VALUES (:day)"), {"day": TODAY})
        previous = replenishment_store._load(conn, None, BRAND, tomorrow, 30, overview=True, use_aligned_snapshot=True)
        conn.execute(text("""INSERT INTO factory_channel_sales_daily_summaries (sales_date,brand,match_status)
            VALUES (:day,:brand,'date_marker')"""), {"day": TODAY, "brand": BRAND})
        updated = replenishment_store._load(conn, None, BRAND, tomorrow, 30, overview=True, use_aligned_snapshot=True)
    engine.dispose()

    result = build(recent, {**recent, "items": []})
    reviews = {row["id"]: row for row in result["recommendations"] if row["kind"] == "review"}
    assert set(reviews) == {2, 4, 5, 6, 7}
    assert all("负可售库存与订单占用不符" in reviews[product_id]["reason"] for product_id in (2, 4))
    assert reviews[5]["reason"] == "档案尺码组「女鞋尺码组220-250」，聚水潭尺码在该组中无法匹配：34、35、36、37、38、39、40（涉及可售 57 双）"
    assert reviews[5]["available_quantity"] == 57
    assert reviews[6]["reason"] == "档案尺码组「G」，库存尺码与编码解析结果冲突：尺码 37，编码 SHOE640 对应 40（涉及可售 2 双、采购在途 3 双）"
    assert reviews[7]["reason"] == "商品档案未填写尺码组，未配置可用尺码，聚水潭尺码无法匹配：37（涉及可售 2 双）"
    assert next(row for row in result["portfolio"] if row["id"] == 1)["available_quantity"] == 342
    replenishment = next(row for row in result["recommendations"] if row["id"] == 3 and row["kind"] == "replenish")
    assert replenishment["available_quantity"] == -2
    assert replenishment["sizes"][0]["available"] == 0
    assert result["sources"]["scope_complete"] is True
    fallback = build_overview(previous, history(previous), {}, SUPPLIERS, tomorrow)
    assert fallback["sources"]["historical"] and not fallback["sources"]["aligned"]
    assert not fallback["sources"]["stock_detail_available"]
    assert fallback["sources"]["stock_date"] == TODAY.isoformat()
    assert fallback["sources"]["sales_end"] == end.isoformat()
    assert fallback["inventory"]["available"] == 300
    assert fallback["inventory"]["total_30"] == 60
    assert fallback["inventory"]["coverage_days"] is None  # Another selling SKU is missing from the historical stock file.
    pending, = fallback["recommendations"]
    assert pending["id"] == 3 and "缺少该商品的库存快照明细" in pending["reason"]
    current = build_overview(updated, history(updated), {}, SUPPLIERS, tomorrow)["sources"]
    assert current["aligned"] and not current["historical"] and current["stock_detail_available"]


def test_zero_requires_raw_confirmation_and_stale_snapshot_blocks_actions():
    recent = facts(regular_7=0, regular_30=0)
    prior = history(recent, net=0, gross=0)
    pending, = build(recent, prior)["recommendations"]
    assert pending["kind"] == "review"
    assert "原始日销核对未完成" in pending["reason"]
    prior["items"][0]["zero_sales_evidence"] = {
        "date": "2026-07-15", "source": "聚水潭", "channel": "京东旗舰店", "spec": "米/蓝;235",
        "gross": 1, "returns": 1, "net": 0,
    }
    review, = build(recent, prior)["recommendations"]
    assert review["kind"] == "review"
    assert review["reason"] == ("渠道汇总无销量，原始日销有销售记录，该笔已全退："
                                "2026-07-15 · 聚水潭 · 京东旗舰店 · 235 码，销售 1 双、退货 1 双、净销 0 双")
    assert {row["kind"] for row in build(recent, history(recent, net=0, gross=0, confirmed=True))["recommendations"]} == {"zero"}
    old = facts(stock_date=TODAY - timedelta(days=1))
    assert {row["kind"] for row in build(old)["recommendations"]} == {"review"}


def test_workflow_reuses_tasks_history_and_rejects_duplicate_or_opposite_action():
    repo = StockAlertTaskRepository(create_engine("sqlite://"))
    repo.create_tables()
    actor = {"id": 1, "username": "operator"}
    snapshot = {"brand": BRAND, "id": 9, "sku": "SHOE", "quantity": 50}
    def assign(kind):
        return repo.create(kind=kind, assignee=actor, actor=actor, snapshot=snapshot, due_date=TODAY, measures="review")
    item = assign("clearance")
    for kind in ("clearance", "replenish"):
        with pytest.raises(TaskConflict):
            assign(kind)
    active = repo.overview_active(BRAND)
    assert active[(9, "clearance")]["id"] == item["id"]
    assert repo.get(item["id"])["snapshot"]["quantity"] == 50
    repo.save(item["id"], version=1, values={"status": "completed", "result": "done"}, actor=actor)
    first = item["created_at"].date() - timedelta(days=1)
    summary, completed, clearance = repo.overview_week(BRAND, first, first + timedelta(days=6))
    assert (summary["created"], summary["completed"], completed, clearance) == (1, 1, {9}, {9})
    assert assign("replenish")["kind"] == "replenish"


def test_assignment_route_rejects_stale_snapshot_and_revalidates_permissions(monkeypatch):
    app = FastAPI()
    app.include_router(routes.router)
    app.state.repository = type("Catalog", (), {"product_archive_brands": lambda self: [BRAND]})()
    app.state.auth_repository = type("Accounts", (), {"get_user": lambda self, _: {"status": "active", "id": 1, "permissions": ["product.view"]}})()
    candidate = {"id": 1, "kind": "clearance", "due_date": (TODAY + timedelta(days=30)).isoformat()}
    overview = {"recommendations": [candidate], "sources": {"historical": False}}
    monkeypatch.setattr(routes, "_overview", lambda *_: overview)
    monkeypatch.setattr(routes, "business_today", lambda: TODAY)

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.current_user = {"id": 1, "permissions": ["product.view", *(["product.manage"] if request.headers.get("test-manager") else [])]}
        return await call_next(request)

    with TestClient(app) as client:
        body = {"brand": BRAND, "product_id": 1, "kind": "clearance", "signature": "0" * 64,
                "assignee_id": 1, "due_date": TODAY.isoformat()}
        url = "/stock-alerts/tasks/from-overview"
        assert client.post(url, json=body).status_code == 403
        assert client.post(url, json=body, headers={"test-manager": "1"}).status_code == 409
        body.update(signature=routes._signature(candidate), due_date=(TODAY + timedelta(days=31)).isoformat())
        assert client.post(url, json=body, headers={"test-manager": "1"}).status_code == 400
        overview["sources"]["historical"] = True
        rejected = client.post(url, json={**body, "due_date": TODAY.isoformat()}, headers={"test-manager": "1"})
        assert rejected.status_code == 409
        assert "当前显示历史快照" in rejected.json()["detail"]


def test_batch_assigns_by_kind_and_keeps_successes_when_other_rows_fail(monkeypatch):
    from types import SimpleNamespace
    from sqlalchemy.pool import StaticPool

    app = FastAPI()
    app.include_router(routes.router)
    app.state.repository = SimpleNamespace(product_archive_brands=lambda: [BRAND])
    app.state.auth_repository = SimpleNamespace(get_user=lambda user_id: {
        "status": "active", "id": user_id, "username": "operator", "permissions": ["product.view"]})
    repo = app.state.stock_alert_tasks = StockAlertTaskRepository(create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}))
    repo.create_tables()
    actor = {"id": 1, "username": "manager"}
    repo.create(snapshot={"brand": BRAND, "id": 4, "sku": "SHOE-4"}, kind="clearance",
        assignee=actor, due_date=TODAY, measures="", actor=actor)
    repo.create(snapshot={"brand": BRAND, "id": 6, "sku": "SHOE-6"}, kind="slow",
        assignee=actor, due_date=TODAY, measures="", actor=actor)
    due = (TODAY + timedelta(days=3)).isoformat()
    selections = [(1, "slow"), (1, "clearance"), (2, "zero"), (3, "clearance"), (4, "replenish"), (6, "slow"), (7, "zero")]
    rows = [{"brand": BRAND, "id": number, "sku": f"SHOE-{number}", "kind": kind,
             "due_date": TODAY.isoformat() if number == 3 else due, "quantity": 10}
            for number, kind in selections if number != 7]
    signed = {(row["id"], row["kind"]): routes._signature(row) for row in rows}
    items = [{"product_id": number, "kind": kind,
              "signature": signed[(number, kind)] if number not in (2, 7) else "0" * 64}
             for number, kind in selections]
    calls = []
    monkeypatch.setattr(routes, "_overview", lambda *_: calls.append(1) or {"recommendations": rows})
    monkeypatch.setattr(routes, "business_today", lambda: TODAY)
    monkeypatch.setattr("api.routes.stock_alert_tasks.write_operation_log", lambda *_, **__: None)

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.current_user = {**actor, "permissions": ["product.view", *(
            ["product.manage"] if request.headers.get("test-manager") else [])]}
        return await call_next(request)

    url = "/stock-alerts/tasks/batch-from-overview"
    body = {"brand": BRAND, "assignee_id": 8, "due_date": due, "measures": " review ", "items": items}
    headers = {"test-manager": "1"}
    with TestClient(app) as client:
        assert client.post(url, json=body).status_code == 403
        assert client.post(url, json={**body, "items": [items[0], items[0]]}, headers=headers).status_code == 400
        result = client.post(url, json=body, headers=headers)
        assert result.status_code == 200
        payload = result.json()
        assert payload["total"] == 7
        assert payload["succeeded"] == ["1/slow", "1/clearance"]
        failures = {row["id"]: row["reason"] for row in payload["failed"]}
        assert set(failures) == {"2/zero", "3/clearance", "4/replenish", "6/slow", "7/zero"}
        assert failures["2/zero"] == failures["7/zero"] and "重新勾选" in failures["2/zero"]
        assert "最晚处理日" in failures["3/clearance"]
        assert "相反" in failures["4/replenish"]
        assert "已有未完成" in failures["6/slow"]
        assert len(calls) == 1
    active = repo.overview_active(BRAND)
    assert set(active) == {(1, "slow"), (1, "clearance"), (4, "clearance"), (6, "slow")}
    for key in ((1, "slow"), (1, "clearance")):
        task = repo.get(active[key]["id"])
        assert task["assignee_id"] == 8 and task["measures"] == "review"
        assert routes._signature(task["snapshot"]) == signed[key]
        assert repo.events(task["id"])["items"][0]["action"] == "created"


def test_overview_cache_reuses_recommendations_but_reads_new_rules(monkeypatch):
    class Repository:
        engine = object()

    recent = facts()
    calls = []
    monkeypatch.setattr(overview_store, "_overview_facts", lambda *args: (calls.append(args) or recent, history(recent)))
    repository = Repository()
    decisions = {}

    def read_rules():
        return {}, SUPPLIERS

    def read_decisions():
        return dict(decisions)

    original = load_stock_overview(repository, BRAND, TODAY, refresh=False, read_rules=read_rules, read_decisions=read_decisions)
    again = load_stock_overview(repository, BRAND, TODAY, refresh=False, read_rules=read_rules, read_decisions=read_decisions)
    assert again == original and len(calls) == 1
    assert any(row["kind"] == "replenish" for row in original["recommendations"])
    decisions[1] = {"confirmed": True}
    edited = load_stock_overview(repository, BRAND, TODAY, refresh=False, read_rules=read_rules, read_decisions=read_decisions)
    assert len(calls) == 1
    assert not edited["recommendations"]
    assert edited["portfolio"][0]["status"] == "confirmed"
    load_stock_overview(repository, BRAND, TODAY + timedelta(days=1), refresh=False, read_rules=read_rules)
    assert len(calls) == 2


def test_overview_pages_keep_priority_when_crossing_live_task_and_review_groups(monkeypatch):
    import json
    from pathlib import Path
    from types import SimpleNamespace

    from domain.sources import IMAGE_BRAND_KEYS

    kinds = ["clearance"] * 20 + ["zero"] * 12 + ["review"] * 6
    rows = [{"id": i, "sku": f"item{i}", "kind": kind, "reason": "reason"}
            for i, kind in enumerate(kinds)]
    active = {(i, kinds[i]): {"id": i + 100} for i in (1, 3, 25)}
    active[(2, "replenish")] = {"id": 102}
    lookups = []

    def image_paths(brand, ids):
        lookups.append((brand, ids))
        return {0: "/photos/stock/photo #1.jpg"} if 0 in ids else {}

    state = SimpleNamespace(
        stock_alert_tasks=SimpleNamespace(overview_active=lambda _: active),
        repository=SimpleNamespace(product_image_paths_by_id=image_paths),
        settings=SimpleNamespace(image_roots={IMAGE_BRAND_KEYS[BRAND]: Path("/photos/stock")}),
    )
    request = SimpleNamespace(app=SimpleNamespace(state=state))
    payload = {"recommendations": rows, "inventory": {}}
    monkeypatch.setattr(routes, "_actor", lambda _: None)
    monkeypatch.setattr(routes, "_validate_brand", lambda *_: None)
    monkeypatch.setattr(routes, "_overview", lambda *_: payload)
    first = json.loads(routes.stock_overview(request, BRAND, "all", "", 1).body)
    second = json.loads(routes.stock_overview(request, BRAND, "all", "", 2).body)
    assert first["total"] == second["total"] == len(rows)
    assert first["assignable"] == 28 and first["in_progress"] == 4
    assert [row["id"] for row in first["items"] + second["items"]] == sorted(
        range(len(rows)), key=lambda i: 2 if kinds[i] == "review" else int(i in {1, 2, 3, 25}))
    assert lookups == [(BRAND, {row["id"] for row in page["items"]}) for page in (first, second)]
    assert first["items"][0]["image_url"] == f"/images/serve/{BRAND}/photo%20%231.jpg"
    assert first["items"][1]["image_url"] is None
    assert "image_url" not in rows[0]  # Presentation fields must not mutate cached calculations.
    assert next(row for row in second["items"] if row["id"] == 2)["task"] == {"id": 102}
