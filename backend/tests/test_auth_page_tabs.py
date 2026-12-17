from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select

from api.routes.auth import router
from domain.auth_schema import AUTH_USER_TABLE, METADATA
from storage.auth_repository import AuthRepository


@pytest.fixture
def tab_repository():
    repository = AuthRepository("sqlite://")
    METADATA.create_all(repository.engine)
    repository.seed_defaults()
    for user_id in (1, 2):
        repository.create_user({
            "username": f"tabs-{user_id}", "password": "test-password", "display_name": f"User {user_id}",
            "department_code": "开发部", "role_code": "super_admin", "status": "active",
        }, first_user_is_admin=False)
    yield repository
    repository.engine.dispose()


def test_fixed_tabs_are_isolated_by_account_and_duplicate_pins_are_idempotent(tab_repository):
    assert tab_repository.list_pinned_page_tabs(1) == []
    assert tab_repository.pin_page_tab(1, "/products") == ["/products"]
    assert tab_repository.pin_page_tab(1, "/products") == ["/products"]
    assert tab_repository.pin_page_tab(2, "/inventory") == ["/inventory"]
    assert tab_repository.list_pinned_page_tabs(1) == ["/products"]
    assert tab_repository.unpin_page_tab(2, "/products") == ["/inventory"]
    assert tab_repository.list_pinned_page_tabs(1) == ["/products"]
    assert tab_repository.unpin_page_tab(1, "/products") == []
    assert tab_repository.unpin_page_tab(1, "/products") == []


def test_updating_one_fixed_tab_preserves_others_and_does_not_change_account_data(tab_repository):
    with tab_repository.engine.connect() as connection:
        before = dict(connection.execute(select(AUTH_USER_TABLE).where(AUTH_USER_TABLE.c.id == 1)).mappings().one())
    tab_repository.pin_page_tab(1, "/products")
    tab_repository.pin_page_tab(1, "/inventory")
    assert set(tab_repository.unpin_page_tab(1, "/products")) == {"/inventory"}
    with tab_repository.engine.connect() as connection:
        after = dict(connection.execute(select(AUTH_USER_TABLE).where(AUTH_USER_TABLE.c.id == 1)).mappings().one())
    assert after == before


def test_fixed_tab_table_can_be_added_to_existing_accounts_without_rewriting_them():
    from domain.auth_schema import AUTH_DEPARTMENT_TABLE, AUTH_PINNED_PAGE_TAB_TABLE, AUTH_ROLE_TABLE, AUTH_SESSION_TABLE

    engine = create_engine("sqlite://")
    try:
        METADATA.create_all(engine, tables=[AUTH_DEPARTMENT_TABLE, AUTH_ROLE_TABLE, AUTH_USER_TABLE, AUTH_SESSION_TABLE])
        AUTH_PINNED_PAGE_TAB_TABLE.create(engine, checkfirst=True)
        AUTH_PINNED_PAGE_TAB_TABLE.create(engine, checkfirst=True)
        with engine.connect() as connection:
            assert list(connection.execute(select(AUTH_PINNED_PAGE_TAB_TABLE)).mappings()) == []
    finally:
        engine.dispose()


class TabRepository:
    def __init__(self):
        self.pins = {1: [], 2: ["/inventory"]}
        self.user = {"id": 1, "permissions": []}

    def get_user_by_session(self, token):
        return self.user if token == "valid-session" else None

    def list_pinned_page_tabs(self, user_id):
        return self.pins[user_id]

    def pin_page_tab(self, user_id, page_path):
        if page_path not in self.pins[user_id]:
            self.pins[user_id].append(page_path)
        return self.pins[user_id]

    def unpin_page_tab(self, user_id, page_path):
        self.pins[user_id] = [path for path in self.pins[user_id] if path != page_path]
        return self.pins[user_id]


@pytest.fixture
def tab_client():
    app = FastAPI()
    app.include_router(router)
    app.state.auth_repository = TabRepository()
    with TestClient(app) as client:
        yield client, app.state.auth_repository


@pytest.mark.parametrize("method", ["GET", "PUT", "DELETE"])
def test_fixed_tab_endpoints_require_login(tab_client, method):
    client, _repository = tab_client
    response = client.request(method, "/auth/me/page-tabs", **({} if method == "GET" else {"json": {"page_path": "/products"}}))
    assert response.status_code == 401


def test_fixed_tab_api_only_mutates_the_logged_in_account(tab_client):
    client, repository = tab_client
    client.cookies.set("hede_session", "valid-session")
    assert client.get("/auth/me/page-tabs").json() == {"pinned_paths": []}
    assert client.put("/auth/me/page-tabs", json={"page_path": "/products"}).json() == {"pinned_paths": ["/products"]}
    assert client.request("DELETE", "/auth/me/page-tabs", json={"page_path": "/products"}).json() == {"pinned_paths": []}
    assert repository.pins[2] == ["/inventory"]


@pytest.mark.parametrize("page_path", [
    "https://example.com", "//example.com", "/login", "/products?sku=secret", "/unknown",
    "/purchase-orders/0", "/purchase-orders/-1", "/purchase-orders/01", "/purchase-orders/42?query=1",
    "/purchase-orders/42/", "/purchase-orders/42#extra", "/purchase-orders/9007199254740992",
    "/purchase-orders/1/../../admin", "/purchase-orders/invalid",
])
def test_fixed_tab_api_rejects_unknown_or_external_pages(tab_client, page_path):
    client, repository = tab_client
    client.cookies.set("hede_session", "valid-session")
    assert client.put("/auth/me/page-tabs", json={"page_path": page_path}).status_code == 422
    assert repository.pins[1] == []


def test_fixed_tab_api_rejects_user_id_in_payload(tab_client):
    client, repository = tab_client
    client.cookies.set("hede_session", "valid-session")
    assert client.put("/auth/me/page-tabs", json={"page_path": "/products", "user_id": 2}).status_code == 422
    assert repository.pins == {1: [], 2: ["/inventory"]}


class PurchaseRecords:
    def __init__(self):
        self.rows = {
            42: {"id": 42, "document_type": "进货订单", "document_number": "PO-42", "summary": "秋冬补货", "amount": 100},
            43: {"id": 43, "document_type": "进货订单", "document_number": "PO-43", "summary": None},
            44: {"id": 44, "document_type": "销售单", "summary": "非采购单"},
        }

    def get_record(self, record_id):
        return self.rows.get(record_id)

    def get_records_by_ids(self, ids):
        return [self.rows[i] for i in ids if i in self.rows]


def test_pinned_orders_restore_current_titles_in_pin_order_and_exclude_deleted_documents(tab_client):
    client, repository = tab_client
    client.cookies.set("hede_session", "valid-session")
    client.app.state.inventory_repository = records = PurchaseRecords()
    repository.user["permissions"] = ["purchase.view"]
    url = "/auth/me/page-tabs"
    for path in ["/purchase-orders/43", "/products", "/purchase-orders/42", "/purchase-orders/43"]:
        assert client.put(url, json={"page_path": path}).status_code == 200
    records.rows[42]["summary"] = "修改后的摘要"
    assert client.get(url).json() == {
        "pinned_paths": ["/purchase-orders/43", "/products", "/purchase-orders/42"],
        "purchase_details": [
            {"id": 43, "document_number": "PO-43", "summary": ""},
            {"id": 42, "document_number": "PO-42", "summary": "修改后的摘要"},
        ],
    }
    del records.rows[42]
    assert client.get(url).json()["pinned_paths"] == ["/purchase-orders/43", "/products"]
    assert client.request("DELETE", url, json={"page_path": "/purchase-orders/43"}).json()["pinned_paths"] == ["/products"]
    assert repository.pins[2] == ["/inventory"]


def test_pinned_order_access_honors_explicit_grants_denials_and_document_type(tab_client):
    client, repository = tab_client
    client.cookies.set("hede_session", "valid-session")
    client.app.state.inventory_repository = PurchaseRecords()
    url = "/auth/me/page-tabs"
    path = {"page_path": "/purchase-orders/42"}
    assert client.put(url, json=path).status_code == 403
    repository.user["page_access"] = {"/purchase-orders": "allow"}
    for record_id in [44, 99]:
        assert client.put(url, json={"page_path": f"/purchase-orders/{record_id}"}).status_code == 404
    assert repository.pins[1] == []
    assert client.put(url, json=path).status_code == 200
    repository.user.update(permissions=["purchase.view"], page_access={"/purchase-orders": "deny"})
    assert client.get(url).json() == {"pinned_paths": [], "purchase_details": []}
    assert client.put(url, json=path).status_code == 403
    assert client.put(url, json={"page_path": "/products"}).json() == {"pinned_paths": ["/products"], "purchase_details": []}
    assert client.request("DELETE", url, json=path).json() == {"pinned_paths": ["/products"]}
