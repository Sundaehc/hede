from datetime import date, datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, inspect, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.pool import StaticPool

from api.access_audit import AccessAuditMiddleware
from api.app import create_app
from api.auth_middleware import auth_middleware
from api.operation_log_utils import write_operation_log
from api.request_rate_limit import RequestRateLimitMiddleware, _client_ip
from api.routes import auth, auth_feishu, inventory, operation_logs
from domain.operation_log_schema import ACCESS_AUDIT_TABLE
from storage import operation_log_repository as audit_storage
from storage.auth_repository import SESSION_COOKIE_NAME
from storage.operation_log_repository import OperationLogRepository


def test_app_wires_audit_outside_auth_and_rate_limit_without_changing_responses():
    settings = SimpleNamespace(
        database_url=None, frontend_origin="http://localhost", stock_quality_report_root=None,
        ucloud_us3_configured=False, request_rate_limit_requests=1, request_rate_limit_burst=0,
    )
    logs = Mock()
    auth_repo = Mock()
    auth_repo.authenticate.return_value = None
    app = create_app(settings=settings, repository=SimpleNamespace(), inventory_repository=SimpleNamespace(),
                     auth_repository=auth_repo, operation_log_repository=logs)
    client = TestClient(app, client=("127.0.0.1", 9999))
    try:
        for expected in [401, 429]:
            response = client.post("/auth/login", json={"username": "auditor", "password": "private-password"},
                                   headers={"x-forwarded-for": "192.0.2.11"})
            assert response.status_code == expected
            assert "192.0.2.11" not in response.text
        events = [call.args[0] for call in logs.record_access.call_args_list]
        assert [(row["event_type"], row["client_ip"], row["outcome"]) for row in events] == [
            ("login", "192.0.2.11", "failed"), ("login", "192.0.2.11", "rate_limited"),
        ]
        assert "private-password" not in str(events)
    finally:
        client.close()
        app.state.product_copywriting_executor.shutdown()


@pytest.fixture
def audit():
    repo = OperationLogRepository("sqlite://")
    repo.engine.dispose()
    repo.engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    ACCESS_AUDIT_TABLE.create(repo.engine)
    actor = {"id": 42, "username": "auditor", "display_name": "测试", "role_code": "staff",
             "department_code": "商品部", "permissions": ["product.view", "inventory.view"]}
    sessions = Mock()
    sessions.has_users.return_value = True
    sessions.authenticate.return_value = actor
    sessions.create_session.return_value = ("private-session", None)
    sessions.get_user_by_session.side_effect = lambda token, **kw: actor if token == "private-session" else None
    app = FastAPI()
    app.state.settings = SimpleNamespace(frontend_origin="https://example.test")
    app.state.auth_repository = sessions
    app.state.operation_log_repository = repo
    app.state.inventory_repository = SimpleNamespace(list_supplier_brands=Mock(return_value=[]))
    app.middleware("http")(auth_middleware)
    app.add_middleware(RequestRateLimitMiddleware, enabled=False, trusted_proxy_ips=("127.0.0.1", "::1"))
    app.add_middleware(AccessAuditMiddleware)
    app.include_router(auth.router)
    app.include_router(auth_feishu.router)
    app.include_router(operation_logs.router)
    app.add_api_route("/inventory/{record_id}/details/query", inventory.query_inventory_details, methods=["POST"])
    app.add_api_route("/products", lambda: {"items": []})
    app.add_api_route("/products/brands", lambda: {"items": []})
    app.add_api_route("/products/{brand}/search-options", lambda: {})
    app.add_api_route("/inventory/import-template/tasks/{task_id}", inventory.get_inventory_template_task)
    app.add_api_route("/inventory/import-purchase/tasks/{task_id}", inventory.get_purchase_import_task)
    app.add_api_route("/inventory/export/jobs/{job_id}", inventory.get_inventory_export_job)
    app.add_api_route("/inventory/export/jobs/{job_id}/download", lambda: {})
    app.add_api_route("/inventory/export/jobs/{job_id}", lambda: {}, methods=["DELETE"])
    app.add_api_route("/inventory/import-template/tasks/{task_id}", lambda: {}, methods=["POST"])
    app.add_api_route("/product-goods", lambda: {"items": []})
    app.add_api_route("/suppliers/{supplier_id}", lambda supplier_id: {"id": supplier_id})
    app.add_api_route("/inventory/counterparty-ledger", lambda: {})
    app.add_api_route("/images/serve/{path:path}", lambda: {})
    app.add_api_route("/jinbankuai/styles/{style_no}", lambda: {})

    @app.post("/inventory/import")
    async def upload(request: Request):
        return {"bytes": len(await request.body())}

    @app.put("/inventory/{record_id}")
    def update(request: Request, record_id: int):
        write_operation_log(request, module="inventory", action="edit", entity_type="record",
                            entity_id=record_id, summary="private-business-content")
        return {"ok": True}

    @app.get("/broken")
    def broken():
        raise ValueError("private-error")

    def events():
        with repo.engine.connect() as conn:
            return conn.execute(select(ACCESS_AUDIT_TABLE).order_by(ACCESS_AUDIT_TABLE.c.id)).mappings().all()

    with TestClient(app, client=("127.0.0.1", 8901), raise_server_exceptions=False) as client:
        client.cookies.set(SESSION_COOKIE_NAME, "private-session")
        yield SimpleNamespace(client=client, app=app, events=events, sessions=sessions, actor=actor, repo=repo)
    repo.engine.dispose()


@pytest.mark.parametrize(("peer", "headers", "expected"), [
    ("192.0.2.7", [(b"x-forwarded-for", b"203.0.113.8"), (b"x-real-ip", b"203.0.113.9")], "192.0.2.7"),
    ("::ffff:127.0.0.1", [(b"x-forwarded-for", b"203.0.113.8"), (b"x-forwarded-for", b"192.0.2.7, ::1")], "192.0.2.7"),
    ("127.0.0.1", [(b"x-forwarded-for", b"203.0.113.8, invalid")], "127.0.0.1"),
])
def test_proxy_chain_respects_the_actual_peer(peer, headers, expected):
    request = Request({"type": "http", "client": (peer, 123), "headers": headers})
    assert _client_ip(request, frozenset({"127.0.0.1", "::1"})) == expected


def test_login_logout_and_failure_use_one_trusted_ip_without_credentials(audit):
    client = audit.client
    client.cookies.clear()
    client.headers["x-forwarded-for"] = "203.0.113.9, 198.51.100.5, ::1"
    client.headers["authorization"] = "Bearer private-header"
    credentials = {"username": " auditor ", "password": "private-password"}
    assert client.post("/auth/login?token=private-token", json=credentials).status_code == 200
    assert audit.sessions.create_session.call_args.kwargs["ip_address"] == "198.51.100.5"
    assert client.get("/auth/me").status_code == 200
    assert client.post("/auth/logout").status_code == 200
    audit.sessions.authenticate.return_value = None
    assert client.post("/auth/login", json=credentials).status_code == 401
    assert client.post("/auth/login", json={"password": "private-password"}).status_code == 422
    rows = audit.events()
    assert [(r.event_type, r.username, r.outcome) for r in rows] == [
        ("login", "auditor", "success"), ("logout", "auditor", "success"),
        ("login", None, "failed"), ("login", None, "failed"),
    ]
    assert rows[2].details == {"attempted_username": "auditor"}
    assert all(r.client_ip == "198.51.100.5" for r in rows)
    assert "private-" not in str(rows)


def test_read_write_and_search_capture_only_bounded_business_fields(audit, monkeypatch):
    client = audit.client
    client.headers["x-real-ip"] = "2001:db8::1"
    assert client.get("/products", params={"brand": "smiley", "query": "鞋款\nAA", "password": "private-pw",
                                           "access_token": "private-token", "sku": "x" * 250}).status_code == 200
    assert client.get("/suppliers/31").status_code == 200
    client.get("/inventory/counterparty-ledger", params={"name": "测试工厂", "counterparty_type": "supplier"})
    client.get("/jinbankuai/styles/QM007?q=abc")
    client.get("/products", params={"query": "password=private-text"})
    client.get("/images/serve/some.jpg")
    monkeypatch.setattr(inventory, "_list_inventory_details", lambda *args, **kwargs: {})
    codes = [f"QM{i}" for i in range(10)]
    assert client.post("/inventory/22/details/query", json={
        "product_code_values": codes, "password": "private-nested",
    }).status_code == 200
    audit.actor["permissions"].append("inventory.manage")
    body = b"private-upload" * 2048
    assert client.post("/inventory/import", content=body).json() == {"bytes": len(body)}
    rows = audit.events()
    assert [r.event_type for r in rows] == ["search", "view", "view", "search", "search", "search", "write"]
    assert all(r.user_id == 42 and r.client_ip == "2001:db8::1" for r in rows)
    assert rows[0].details["filters"] == {"brand": "smiley", "query": "鞋款 AA", "sku": "x" * 128}
    assert rows[1].route == "/suppliers/{supplier_id}" and rows[1].details == {"supplier_id": "31"}
    assert rows[2].details["filters"]["name"] == "测试工厂"
    assert rows[3].details["style_no"] == "QM007"
    assert rows[4].details["filters"]["query"] == "[redacted]"
    assert rows[5].details["filters"]["product_code_values"] == codes[:8]
    assert rows[5].details["filters"]["product_code_count"] == 10
    assert "private-" not in str(rows)


def test_suppress_only_successful_background_options_not_search_or_denials(audit):
    client = audit.client
    assert client.get("/products/brands").status_code == 200
    assert client.get("/products/smiley/search-options").status_code == 200
    assert audit.events() == []
    client.get("/products/brands?query=ABC")
    client.get("/products?brand=smiley")
    client.get("/products?brand=smiley")
    client.cookies.clear()
    assert client.get("/products/brands").status_code == 401
    assert [(r.event_type, r.status_code) for r in audit.events()] == [
        ("search", 200), ("view", 200), ("view", 200), ("view", 401),
    ]


def test_task_polls_keep_final_outcomes_errors_and_real_operations(audit):
    audit.actor.update(role_code="super_admin", permissions=["*"])
    client = audit.client
    imports, exports = Mock(), Mock()
    audit.app.state.inventory_import_tasks = imports
    audit.app.state.inventory_export_jobs = exports
    template = "/inventory/import-template/tasks/abc"
    purchase = "/inventory/import-purchase/tasks/abc"
    export = "/inventory/export/jobs/ffffffff-ffff-ffff-ffff-ffffffffffff"
    for status in ("queued", "running", "running"):
        imports.get.return_value = {"id": "abc", "filename": "private-file", "status": status}
        exports.status.return_value = {"status": status}
        for path in (template, purchase, export):
            assert client.get(path).json()["status"] == status
    assert audit.events() == []
    imports.get.return_value = {"id": "abc", "filename": "private-file", "status": "failed"}
    assert client.get(purchase).status_code == 200
    imports.get.return_value = None
    assert client.get(template).status_code == 404
    for status in ("failed", "ready", "cancelled"):
        exports.status.return_value = {"status": status}
        assert client.get(export).status_code == 200
    assert client.post(template).status_code == 200
    assert client.get(export + "/download").status_code == 200
    assert client.delete(export).status_code == 200
    rows = audit.events()
    assert [r.outcome for r in rows[:5]] == ["failed", "failed", "failed", "success", "success"]
    assert [r.details.get("task_status") for r in rows[:5]] == ["failed", None, "failed", "ready", "cancelled"]
    assert [r.event_type for r in rows] == ["view"] * 5 + ["write", "export", "export"]
    assert "private-file" not in str(rows)


def test_ui_activity_is_authenticated_and_private(audit):
    client = audit.client
    page = {"event": "page_view", "page_path": "/suppliers/31/ledger"}
    search = {"event": "supplier_search", "supplier_id": 31, "brand": "eblan", "query": "ABC"}
    assert client.post("/auth/me/activity", json=page).status_code == 204
    assert client.post("/auth/me/activity", json=search).status_code == 204
    assert client.post("/auth/me/activity", json={**page, "user_id": 2}).status_code == 422
    assert client.post("/auth/me/activity", json={**page, "page_path": "/products?token=private-query"}).status_code == 422
    assert client.get("/operation-logs?module=access_audit_logs").status_code == 400
    assert "/auth/me/activity" not in audit.app.openapi()["paths"]
    client.cookies.clear()
    assert client.post("/auth/me/activity", json=page).status_code == 401
    rows = audit.events()
    assert rows[0].event_type == "page_view" and rows[0].details == {"page_path": page["page_path"]}
    assert rows[1].event_type == "supplier_search" and rows[1].details["supplier_id"] == 31
    assert rows[-1].user_id is None and rows[-1].status_code == 401
    assert "private-" not in str(rows)


def test_links_existing_log_ids_and_minimizes_column_filter_values(audit, monkeypatch):
    log = Mock(return_value={"id": 1234})
    monkeypatch.setattr(audit.repo, "create_log", log)
    audit.actor["permissions"].append("inventory.manage")
    client = audit.client
    assert client.put("/inventory/84").json() == {"ok": True}
    assert "client_ip" not in log.call_args.kwargs
    assert client.get("/product-goods", params={
        "filters": '[{"field":"sku","values":["ABC123"]},{"field":"remark","value":"private-note"}]',
    }).status_code == 200
    edit, search = audit.events()
    assert edit.details == {"operation_log_ids": [1234], "record_id": "84"}
    assert search.event_type == "search"
    assert search.details["filters"]["columns"] == {"count": 2, "sku": ["ABC123"]}
    assert "private-" not in str((edit, search))


def test_audit_table_migration_is_idempotent_in_an_isolated_database(monkeypatch):
    from importlib.util import module_from_spec, spec_from_file_location
    from pathlib import Path

    path = Path(__file__).parents[1] / "alembic/versions/20261229_0100_access_audit_logs.py"
    spec = spec_from_file_location("access_audit_migration", path)
    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)
    with create_engine("sqlite://").begin() as connection:
        monkeypatch.setattr(migration.op, "get_bind", lambda: connection)
        migration.upgrade()
        migration.upgrade()
        assert inspect(connection).has_table("access_audit_logs")
        migration.downgrade()
        assert not inspect(connection).has_table("access_audit_logs")


def test_feishu_redirects_distinguish_success_and_failure(audit, monkeypatch):
    client = audit.client
    client.cookies.clear()
    client.cookies.set(auth_feishu.OAUTH_COOKIE, "private-cookie")
    config = SimpleNamespace(app_id="app", tenant_key="tenant", origin="https://example.test", secure=True)
    monkeypatch.setattr(auth_feishu, "_config", lambda request: config)
    monkeypatch.setattr(auth_feishu, "_feishu_user", lambda *_: ("private-open-id", "tenant", None))
    audit.sessions.take_feishu_attempt.side_effect = [None, {"mode": "login"}, {"mode": "login"}]
    audit.sessions.create_feishu_session.return_value = ("private-session", None)
    for code in ["private-code", "", "private-code"]:
        response = client.get("/auth/feishu/callback", params={"state": "private-state", "code": code},
                              follow_redirects=False)
        assert response.status_code == 303
    rows = audit.events()
    assert [(r.event_type, r.outcome, r.details["result"]) for r in rows] == [
        ("feishu_login", "failed", "expired"), ("feishu_login", "failed", "cancelled"),
        ("feishu_login", "success", "signed_in"),
    ]
    assert rows[-1].user_id == 42
    assert "private-" not in str(rows)


def test_denials_server_errors_and_audit_failure_do_not_change_http_result(audit, monkeypatch, caplog):
    client = audit.client
    assert client.get("/auth/admin/users").status_code == 403
    assert client.get("/broken").status_code == 500
    assert [(r.status_code, r.outcome, r.username) for r in audit.events()] == [
        (403, "denied", "auditor"), (500, "failed", "auditor"),
    ]
    monkeypatch.setattr(audit.repo, "record_access", Mock(side_effect=RuntimeError("private-param")))
    assert client.get("/products").json() == {"items": []}
    assert "Failed to persist private access audit event" in caplog.text
    assert "private-param" not in caplog.text


def test_access_logs_require_an_active_super_admin_even_with_admin_and_page_grants(audit):
    endpoint = "/auth/admin/access-logs"
    audit.actor.update(status="active", permissions=["system.admin"],
                       page_access={"/admin": "allow", "/access-logs": "allow", "/admin:logs": "allow"})
    assert audit.client.get(endpoint).status_code == 403
    assert audit.client.put("/auth/me/page-tabs", json={"page_path": "/access-logs"}).status_code == 403
    audit.actor.update(role_code="super_admin", status="disabled", permissions=["*"])
    assert audit.client.get(endpoint).status_code == 403
    audit.actor.update(status="active", permissions=["product.view"])
    assert audit.client.get(endpoint).status_code == 403
    audit.client.cookies.clear()
    assert audit.client.get(endpoint).status_code == 401
    assert endpoint not in audit.app.openapi()["paths"]
    assert audit.client.get("/operation-logs?module=access_audit_logs").status_code != 200
    audit.app.state.inventory_repository.list_supplier_brands.assert_not_called()


def test_access_log_brand_labels_use_current_catalog_without_rewriting_history(audit):
    audit.actor.update(status="active", role_code="super_admin", permissions=["*"])
    load = audit.app.state.inventory_repository.list_supplier_brands
    code = "supplier_brand_5e9a195c253d"
    audit.client.get("/products", params={"brand": code, "query": "LCQBCA7271002"})
    audit.client.get("/products", params={"brand": "all"})
    endpoint = "/auth/admin/access-logs"
    first = audit.client.get(endpoint).json()
    assert first["brand_labels"][code] == "Lee Cooper"
    assert first["brand_labels"]["all"] == "全部品牌"
    assert first["brand_labels"]["cbanner_womens"] == "千百度女鞋"
    assert [row["details"]["filters"]["brand"] for row in first["items"]] == ["all", code]
    load.assert_called_once_with()
    load.return_value = [{"code": code, "name": "更新后的名称"}, {"code": "supplier_brand_new", "name": "新品牌"}]
    second = audit.client.get(endpoint, params={"snapshot_id": first["snapshot_id"]}).json()
    assert second["brand_labels"][code] == "更新后的名称"
    assert second["brand_labels"]["supplier_brand_new"] == "新品牌"
    assert second["items"] == first["items"]


def test_super_admin_log_filters_beijing_dates_and_snapshot_pagination(audit):
    audit.actor.update(status="active", role_code="super_admin", permissions=["*"])
    client = audit.client
    endpoint = "/auth/admin/access-logs"
    for hour, day in [(15, 20), (16, 20), (15, 21), (16, 21)]:
        audit.repo.record_access({
            "created_at": datetime(2026, 12, day, hour, tzinfo=timezone.utc),
            "event_type": "login", "outcome": "failed", "method": "POST", "route": "/auth/login",
            "client_ip": "198.51.100.5", "status_code": 401, "duration_ms": 8,
            "details": {"attempted_username": "test_100%"},
        })
    params = {"page_size": 2, "all_dates": True}
    response = client.get(endpoint, params=params)
    assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
    first = response.json()
    assert first["total"] == 4 and [item["id"] for item in first["items"]] == [4, 3]
    second = client.get(endpoint, params={**params, "snapshot_id": first["snapshot_id"], "page": 2}).json()
    assert second["total"] == 4 and [item["id"] for item in second["items"]] == [2, 1]
    filters = {"date_start": "2026-12-21", "date_end": "2026-12-21", "event_type": "login", "outcome": "failed"}
    for query in ["198.51.100.5", "TEST_100%", "/auth/login"]:
        result = client.get(endpoint, params={**filters, "query": query}).json()
        assert [item["id"] for item in result["items"]] == [3, 2]
    assert client.get(endpoint, params={"query": "test_2%"}).json()["total"] == 0
    assert client.get(endpoint, params={"query": "%", "all_dates": True}).json()["total"] == 4
    assert client.get(endpoint, params={"query": "测试", "outcome": "success"}).json()["total"] > 0
    assert client.get(endpoint, params={"date_start": "2026-12-23", "date_end": "2026-12-21"}).status_code == 400
    assert client.get(endpoint, params={"page_size": 101}).status_code == 422
    assert client.get(endpoint, params={"query": "private-filter"}).status_code == 200
    assert audit.events()[-1].route == endpoint and "private-filter" not in str(audit.events())


def test_default_week_daily_counts_and_lightweight_page_turns(audit, monkeypatch):
    audit.actor.update(status="active", role_code="super_admin", permissions=["*"])
    monkeypatch.setattr(audit_storage, "_audit_today", lambda: date(2027, 1, 2))
    endpoint = "/auth/admin/access-logs"
    for instant in ["2026-12-26T15:59:59Z", "2026-12-26T16:00:00Z", "2026-12-31T16:00:00Z",
                    "2027-01-01T15:59:59.999999Z", "2027-01-02T15:59:59.999999Z", "2027-01-02T16:00:00Z"]:
        audit.repo.record_access({
            "created_at": datetime.fromisoformat(instant), "event_type": "login", "outcome": "success",
            "method": "POST", "route": "/auth/login", "status_code": 200, "duration_ms": 2, "details": {},
        })
    statements = []
    event.listen(audit.repo.engine, "before_cursor_execute", lambda conn, cur, sql, *args: statements.append(sql.lower()))
    first = audit.client.get(endpoint, params={"page_size": 2}).json()
    assert first["total"] == 4 and [row["id"] for row in first["items"]] == [5, 4]
    assert first["daily_counts"][0]["date"] == "2026-12-27"
    assert first["daily_counts"][-1]["date"] == "2027-01-02"
    assert [day["count"] for day in first["daily_counts"]] == [1, 0, 0, 0, 0, 2, 1]
    assert first["storage_bytes"] is None
    assert sum("count(" in sql for sql in statements) == 1
    snapshot = {"snapshot_id": first["snapshot_id"]}
    statements.clear()
    second = audit.client.get(endpoint, params={**snapshot, "include_summary": False, "page": 2, "page_size": 2}).json()
    assert [row["id"] for row in second["items"]] == [3, 2]
    assert not {"daily_counts", "total", "storage_bytes", "brand_labels"}.intersection(second)
    assert not any("count(" in sql for sql in statements)
    audit.app.state.inventory_repository.list_supplier_brands.assert_called_once_with()
    filtered = audit.client.get(endpoint, params={**snapshot, "outcome": "failed"}).json()
    assert filtered["total"] == 0 and filtered["daily_counts"] == first["daily_counts"]
    assert audit.client.get(endpoint, params={**snapshot, "all_dates": True}).json()["total"] == 6
    assert audit.client.get(endpoint, params={"include_summary": False}).status_code == 400
    assert audit.client.get(endpoint, params={"all_dates": True, "date_end": "2026-12-20"}).status_code == 400


def test_storage_size_is_for_the_audit_relation_and_optional_on_error():
    connection = Mock()
    connection.dialect.name = "postgresql"
    connection.scalar.return_value = 40960
    assert audit_storage._audit_storage_bytes(connection) == 40960
    assert "pg_total_relation_size('access_audit_logs'::regclass)" in str(connection.scalar.call_args.args[0])
    connection.scalar.side_effect = SQLAlchemyError("unavailable")
    assert audit_storage._audit_storage_bytes(connection) is None
