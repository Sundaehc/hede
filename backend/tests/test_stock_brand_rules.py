from datetime import date
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.pool import StaticPool

from api.page_access import api_feature, api_page
from api.routes import stock_overview as overview_api, stock_phase_two as planning
from api.routes import stock_replenishment as api
from domain.brand_replenishment import brand_plan, first_order
from domain.smiley_replenishment import smiley_plan
from domain.stock_brand_rules import DEFAULTS, EBLAN, MEN, SMILEY, WOMEN, W_SIZES, M_SIZES, validate
from storage import stock_overview
from storage.stock_alert_rules import RuleConflict
from storage.stock_brand_rules import BRAND_RULES, StockBrandRuleRepository
from storage.stock_operating_rules import META as OPERATING_META, StockOperatingRepository


@pytest.fixture
def repo():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    repository = StockBrandRuleRepository(engine)
    repository.create_tables()
    yield repository
    engine.dispose()


def test_defaults_survive_restarts_and_changes_are_isolated(repo):
    for brand, values in DEFAULTS.items():
        assert repo.get(brand)["values"] == values
    changed = {**DEFAULTS[SMILEY], "hot_target": 420}
    assert repo.save(brand=SMILEY, values=changed, version=1, user_id=23)["version"] == 2
    repo.create_tables()
    with pytest.raises(RuleConflict):
        repo.save(brand=SMILEY, values=DEFAULTS[SMILEY], version=1, user_id=24)
    assert repo.get(SMILEY)["values"] == changed
    assert repo.get(WOMEN)["version"] == 1
    with repo.engine.connect() as conn:
        assert conn.scalar(select(BRAND_RULES.c.updated_by).where(BRAND_RULES.c.brand == SMILEY)) == 23


def test_existing_mens_settings_get_extended_template_without_losing_overrides(repo):
    settings = {**DEFAULTS[MEN], "sample": 75}
    del settings["extended"]
    with repo.engine.begin() as conn:
        conn.execute(BRAND_RULES.update().where(BRAND_RULES.c.brand == MEN).values(settings=settings, version=9))
    before = repo.get(MEN)
    assert before["version"] == 9
    assert before["values"] == {**settings, "extended": DEFAULTS[MEN]["extended"]}
    before["values"]["extended"] = [16] * 10
    repo.save(brand=MEN, values=before["values"], version=9, user_id=1)
    assert repo.get(MEN)["values"]["extended"] == [16] * 10


@pytest.mark.parametrize("brand,values", [
    (SMILEY, {"hot_sales": True}), (SMILEY, {"hot_sales": 250}),
    (SMILEY, {"ratios": [10, 20, 26, 21, 14, 8]}), (SMILEY, {"low_size": None}),
    (WOMEN, {"hot": [35, 30, 20]}), (MEN, {"lead": 22}),
    (MEN, {"first_100": [100]}), (EBLAN, {"daily": 1.15}),
    (EBLAN, {"cutoffs": [4.3, 3.5, 3.5, 2]}), (EBLAN, {"unknown": "test"}),
])
def test_invalid_values(brand, values):
    with pytest.raises(ValueError):
        validate(brand, {**DEFAULTS[brand], **values})


def test_smiley_thresholds_and_ratios():
    args = dict(sales_180=420, sales_365=600, names=W_SIZES, available=0, stock={}, transit={})
    assert smiley_plan(**args)["suggested_quantity"] == 150
    plan = smiley_plan(**args, rules={**DEFAULTS[SMILEY], "hot_sales": 400, "hot_target": 400,
                                      "ratios": [15, 16, 26, 21, 14, 8]})
    assert plan["grade"] == "爆款" and plan["suggested_quantity"] == 400
    assert plan["size_details"][0]["suggested_quantity"] == 60


def test_shoe_trials_and_first_order():
    def item(brand, **metrics):
        return dict(brand=brand, available_quantity=60, purchase_in_transit=0, supplier="A", sizes=[],
                    size_issues=[], brand_metrics=dict(age=100, week=42, selling=7, last3=18, **metrics))

    women = item(WOMEN)
    assert brand_plan(women)["grade"] == "一般"
    trial = brand_plan(women, rules={**DEFAULTS[WOMEN], "hot_sales": 40, "hot": [20, 31, 35]})
    assert trial["grade"] == "好卖" and trial["suggested_quantity"] == 126
    men = item(MEN, regular=42, prev=10, month=150, original="S", core_ok=True, month_ok=True,
               margin=".08", net7=42)
    assert brand_plan(men)["grade"] == "S"
    trial = brand_plan(men, rules={**DEFAULTS[MEN], "s_sales": 45, "s_horizon": 35})
    assert trial["grade"] == "A" and trial["cover_days"] == 35
    assert not first_order(MEN, M_SIZES, "", 99)
    assert first_order(MEN, M_SIZES, "", 40, rules={**DEFAULTS[MEN], "first_40": [4, 4, 8, 8, 8, 5, 3]})["38"] == 4
    eblan = item(EBLAN, net14=140, sell=70, rank=10, return_rate=40, core=100, remaining=40)
    assert brand_plan(eblan)["suggested_quantity"] == 90
    assert brand_plan(eblan, rules={**DEFAULTS[EBLAN], "safety": 6})["suggested_quantity"] == 100
    assert brand_plan(eblan, rules={**DEFAULTS[EBLAN], "test_days": 120})["grade"] == "测试T"


def test_api_respects_view_edit_denial_and_version(repo, monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    app.state.repository = SimpleNamespace(product_archive_brands=lambda: list(DEFAULTS))
    app.state.stock_brand_rules = repo
    logs = []
    monkeypatch.setattr(api, "write_operation_log", lambda _, **kw: logs.append(kw))
    user = {"id": 7, "permissions": ["product.view"], "page_access": {}}
    page = "/stock-alerts/replenishment"
    path = page + "/brand-rules"

    @app.middleware("http")
    async def current_user(request, call_next):
        assert api_page(request) == page
        assert api_feature(request, page) == ("rules" if request.method == "PUT" else None)
        request.state.current_user = user
        return await call_next(request)

    client = TestClient(app)
    assert client.get(path, params={"brand": "other"}).status_code == 422
    data = client.get(path, params={"brand": SMILEY}).json()
    assert data["groups"] and not data["can_edit"]
    payload = dict(brand=SMILEY, version=data["version"], values={**data["values"], "hot_sales": 490})
    assert client.put(path, json=payload).status_code == 403
    user["permissions"].append("product.manage")
    user["page_access"][page + ":rules"] = "deny"
    assert client.put(path, json=payload).status_code == 403
    user["page_access"].clear()
    assert client.put(path, json={**payload, "values": {}}).status_code == 422
    assert client.put(path, json=payload).json()["version"] == 2
    assert client.put(path, json=payload).status_code == 409
    assert len(logs) == 1 and logs[0]["after_data"]["values"]["hot_sales"] == 490
    user["page_access"][page] = "deny"
    assert client.get(path, params={"brand": SMILEY}).status_code == 403
    user["page_access"] = {page + ":rules": "allow"}
    user["permissions"] = ["product.view"]
    assert client.get(path, params={"brand": SMILEY}).json()["can_edit"]


def test_manual_allocation_requires_a_grant_and_saves_for_the_current_snapshot(repo, monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    app.state.repository = SimpleNamespace(product_archive_brands=lambda: [SMILEY, MEN])
    app.state.stock_replenishment_rules = SimpleNamespace(list_rules=lambda _: {})
    OPERATING_META.create_all(repo.engine)
    app.state.stock_operating = StockOperatingRepository(repo.engine)
    user = {"id": 8, "permissions": ["product.view"], "page_access": {}}
    path = "/stock-alerts/replenishment"

    @app.middleware("http")
    async def current_user(request, call_next):
        request.state.current_user = user
        if request.method == "PUT":
            assert api_page(request) == path
            assert api_feature(request, path) == "allocation"
        return await call_next(request)

    item = dict(id=1, brand=SMILEY, sku="S1", supplier="X", size_group="G", available_quantity="-1",
                sizes=[{"name": size} for size in W_SIZES], stock_by_size={"35": "-1"}, transit_by_size={},
                issues=[], size_issues=[], sales_180=420, sales_365=600)
    facts = dict(items=[item], stock_date="2026-12-20", sales_end="2026-12-19")
    logs = []
    monkeypatch.setattr(api, "load_replenishment_facts", lambda *args, **kwargs: facts)
    monkeypatch.setattr(api, "write_operation_log", lambda _, **kw: logs.append(kw))
    client = TestClient(app)
    query = {"brand": SMILEY}
    auto = client.get(path, params=query).json()["items"][0]["allocation"]
    manual = {**auto, "36": auto["36"] - 1}
    edit = path + "/allocation"
    payload = dict(brand=SMILEY, product_id=1, stock_date=facts["stock_date"], sales_end=facts["sales_end"],
                   version=0, sizes=manual)

    assert client.put(edit, json=payload).status_code == 403
    user["permissions"].append("product.manage")
    user["page_access"][path + ":allocation"] = "deny"
    assert client.put(edit, json=payload).status_code == 403
    user["permissions"].pop()
    user["page_access"] = {path + ":allocation": "allow", path + ":brand:smiley": "allow"}
    assert client.put(edit, json={**payload, "brand": MEN}).status_code == 403
    assert client.put(edit, json={**payload, "sizes": {**auto, "35": auto["35"] + 1}}).status_code == 422
    assert client.put(edit, json={**payload, "sizes": {**manual, "35": 0}}).status_code == 422
    assert client.put(edit, json=payload).json() == {"version": 1, "sizes": manual}
    assert client.put(edit, json=payload).status_code == 409
    saved = client.get(path, params=query).json()["items"][0]
    assert saved["manual_allocation"] == manual
    assert saved["allocation"] == auto
    assert sum(saved["manual_allocation"].values()) == saved["suggested_quantity"] - 1
    assert saved["allocation_version"] == 1

    facts["stock_date"] = "2026-12-21"
    assert "manual_allocation" not in client.get(path, params=query).json()["items"][0]
    assert client.put(edit, json={**payload, "version": 1}).status_code == 409
    reset = {**payload, "stock_date": facts["stock_date"], "version": 1, "sizes": None}
    assert client.put(edit, json=reset).json() == {"version": 2, "sizes": None}
    assert "manual_allocation" not in client.get(path, params=query).json()["items"][0]
    assert [entry["after_data"]["version"] for entry in logs] == [1, 2]


def test_saved_rule_applies_to_cached_overview_list_and_trial(repo, monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    app.state.repository = SimpleNamespace(engine=repo.engine, product_archive_brands=lambda: [SMILEY])
    app.state.stock_brand_rules = repo
    OPERATING_META.create_all(repo.engine)
    app.state.stock_operating = StockOperatingRepository(repo.engine)
    app.state.stock_alert_rules = app.state.stock_replenishment_rules = SimpleNamespace(list_rules=lambda _: {})

    @app.middleware("http")
    async def current_user(request, call_next):
        request.state.current_user = {"id": 8, "permissions": ["product.view", "product.manage"]}
        return await call_next(request)

    today = date(2026, 12, 1)
    item = dict(id=1, brand=SMILEY, sku="S1", supplier="X", size_group="G", available_quantity="0",
                sizes=[{"name": s} for s in W_SIZES], explicit_sizes=W_SIZES, stock_by_size={}, transit_by_size={},
                issues=[], size_issues=[], ambiguous_sales=False, seen=True, unexplained_negative_stock=False,
                regular_7=14, regular_30=60, clearance_7=0, clearance_30=0, sales_180=420, sales_365=600)
    facts = dict(items=[item], stock_date=today.isoformat(), sales_end="2026-11-30",
                 window_complete={"7": True, "30": True})
    loads = []
    monkeypatch.setattr(stock_overview, "_overview_facts", lambda *args: loads.append(args) or (facts, {"items": []}))
    monkeypatch.setattr(api, "load_replenishment_facts", lambda *args, **kwargs: facts)
    trial = dict.fromkeys(("sku", "product_name", "category", "size_group", "sales_start", "cutoff", "baseline",
                           "orders", "known_volume", "sales_volume", "color", "season", "allocation_season",
                           "allocation_seasons", "heel_group", "related_categories", "other_colors", "reference",
                           "legacy_baseline"))
    trial.update(sizes=W_SIZES, stock_date=today, stock_ready=True, stock={}, source_transit={}, sales={},
                 sales_180=420, sales_365=600, sales_total=60, sales_days=30, sales_complete=True, confirmations=[])
    monkeypatch.setattr(planning, "_load", lambda *args, **kwargs: trial)
    monkeypatch.setattr(planning, "campaigns", lambda *args: [])
    path = "/stock-alerts/replenishment"
    client = TestClient(app)

    def verify(grade, qty):
        listing = client.get(path, params={"brand": SMILEY, "grade": grade}).json()
        overview = overview_api._overview(app.state, SMILEY, today)["recommendations"][0]
        with repo.engine.connect() as conn:
            plan = planning._planning_result(conn, app.state, SMILEY, 1, today, today, None, None, {})
        assert listing["items"][0]["grade"] == plan["grade"] == overview["grade"] == grade
        assert listing["brand_rules"] == plan["brand_rules"]
        assert listing["suggested_quantity"] == plan["recommended_total"] == overview["quantity"] == qty
        assert sum(plan["suggested"].values()) == qty

    verify("动销", 150)
    values = {**DEFAULTS[SMILEY], "hot_sales": 400, "hot_target": 410}
    response = client.put(path + "/brand-rules", json=dict(brand=SMILEY, version=1, values=values))
    assert response.status_code == 200
    verify("爆款", 410)
    assert len(loads) == 1
