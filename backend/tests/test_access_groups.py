from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.auth_middleware import auth_middleware
from api.routes import auth, products, import_export, fine_table, product_goods, suppliers, warehouses, inventory
from domain.access_policy import brand_visible, resolve_access
from domain.auth_schema import METADATA
from storage.auth_repository import AuthRepository


def account(name):
    return dict(username=name, display_name=name, department_code="商品部", role_code="product_user",
                password="test-password")


@pytest.fixture()
def admin(tmp_path):
    repo = AuthRepository(f"sqlite:///{tmp_path / 'auth.db'}")
    METADATA.create_all(repo.engine)
    repo.seed_defaults()
    root = repo.create_user(account("admin"))
    app = FastAPI()
    app.middleware("http")(auth_middleware)
    app.state.auth_repository = repo
    app.state.repository = SimpleNamespace()
    app.state.operation_log_repository = Mock()
    app.state.inventory_repository = SimpleNamespace(
        list_supplier_brands=lambda: [],
        list_product_archive_brands=lambda: [{"code": "smiley"}, {"code": "eblan"}],
    )
    for module in (auth, products, import_export, fine_table, product_goods, suppliers, warehouses, inventory):
        app.include_router(module.router)
    with TestClient(app) as client:
        client.cookies.set("hede_session", repo.create_session(root["id"])[0])
        yield client, repo
    repo.engine.dispose()


def create_group(client, name, settings):
    res = client.post("/auth/admin/access-groups", json={"name": name, "settings": settings})
    assert res.status_code == 201, res.text
    return res.json()["item"]


def test_membership_creation_edit_conflict_removal_and_session_refresh(admin):
    client, repo = admin
    group = create_group(client, "运营组", {"/products": "ro", "/fine-table": "rw"})
    gid = group["id"]
    personal = {"/fine-table:export": "deny"}
    result = client.post("/auth/admin/users", json={**account("alice"), "group_ids": [gid], "page_access": personal})
    assert result.status_code == 201, result.text
    user = result.json()["item"]
    assert user["personal_access"] == personal
    assert user["page_access"]["/products:edit"] == "deny"
    assert user["page_access"]["/fine-table:export"] == "deny"
    assert user["page_access"]["/suppliers"] == "deny"
    assert user["group_ids"] == [gid]
    token = repo.create_session(user["id"])[0]
    listing = client.get("/auth/admin/users").json()
    assert listing["access_groups"][0]["member_count"] == 1
    assert next(u for u in listing["items"] if u["id"] == user["id"])["group_ids"] == [gid]
    path = f"/auth/admin/access-groups/{gid}"
    assert client.delete(path + "?version=1").status_code == 409
    patch = {"name": "档案组", "version": 1, "settings": {"/products": "rw"}}
    assert client.put(path, json=patch).status_code == 200
    assert client.put(path, json=patch).status_code == 409
    assert repo.get_user_by_session(token)["page_access"]["/products:edit"] == "allow"
    assert repo.authenticate("alice", "test-password")["group_ids"] == [gid]
    url = f"/auth/admin/users/{user['id']}/page-access"
    change = {"settings": personal, "expected": personal, "group_ids": [], "expected_group_ids": [gid]}
    assert client.put(url, json=change).status_code == 200
    assert client.put(url, json=change).status_code == 409
    assert repo.get_user_by_session(token)["page_access"] == personal
    assert client.delete(path + "?version=2").status_code == 200


def test_membership_failure_rolls_back_creation_and_privileged_accounts_are_protected(admin):
    client, repo = admin
    assert client.post("/auth/admin/users", json={**account("bad"), "group_ids": [404]}).status_code == 400
    assert client.post("/auth/admin/users", json={**account("bad"), "role_code": "super_admin", "group_ids": [1]}).status_code == 403
    assert len(repo.list_users()) == 1
    for invalid in [{"/invalid": "ro"}, {"/inventory:brand:abc": "deny"}, {"/products:brand:": "deny"},
                    {"/products:edit": "rw"}, {"/products:brand:all": "allow"}]:
        assert client.post("/auth/admin/access-groups", json={"name": "测试", "settings": invalid}).status_code == 400
    user = repo.create_user(account("ordinary"))
    client.cookies.set("hede_session", repo.create_session(user["id"])[0])
    assert client.post("/auth/admin/access-groups", json={"name": "测试", "settings": {}}).status_code == 403
    assert client.get("/auth/admin/users").status_code == 403


def test_deny_wins_and_read_write_beats_read_only_in_any_order():
    one = {"id": 1, "settings": {"/products": "rw", "/products:brand:eblan": "allow"}}
    two = {"id": 2, "settings": {"/products": "ro", "/products:edit": "deny"}}
    for groups in ([one, two], [two, one]):
        user = resolve_access({"/products:edit": "allow", "/products:brand:eblan": "deny"}, groups)
        assert user["page_access"]["/products:create"] == "allow"
        assert user["page_access"]["/products:edit"] == "deny"
        assert not brand_visible(user, "/products", "eblan")
        assert not brand_visible(user, "/products", "smiley")
        assert brand_visible(user, "/fine-table", "smiley")
        assert resolve_access({"/products": "deny"}, groups)["page_access"]["/products"] == "deny"
        assert resolve_access({"/products": "ro"}, [one])["page_levels"]["/products"] == "rw"
        assert resolve_access({"/products": "rw"}, [two])["page_levels"]["/products"] == "rw"
        assert not resolve_access({"/products": "deny"}, groups, super_admin=True)["page_access"]


def test_brand_restrictions_apply_before_queries_exports_and_fallbacks(admin):
    client, repo = admin
    group = create_group(client, "笑脸", {
        "/products": "rw", "/products:brand:smiley": "allow", "/fine-table": "ro",
        "/fine-table:brand:cbanner_mens": "deny", "/product-goods": "ro", "/product-goods:brand:eblan": "allow",
    })
    user = repo.create_user({**account("reader"), "group_ids": [group["id"]]})
    client.cookies.set("hede_session", repo.create_session(user["id"])[0])
    assert client.get("/products/brands").json()["items"] == [{"code": "smiley"}]
    for url in ("/products?brand=all", "/products?brand=eblan", "/products/eblan/1", "/products/recycle-bin",
                "/export?brand=eblan", "/export?brand=all", "/fine-table", "/fine-table?brand=cbanner_mens",
                "/product-goods", "/product-goods?brand=eblan&purpose=export"):
        assert client.get(url).status_code == 403, url
    assert client.post("/fine-table/snapshots?brand=eblan").status_code == 403
    assert client.patch("/product-goods/1?brand=eblan", json={}).status_code == 403
    assert client.post("/products/batch-delete", json={"items": [{"brand": "eblan", "id": 5}]}).status_code == 403


def test_separate_supplier_warehouse_and_customer_rules(admin):
    client, repo = admin
    inventory_repo = client.app.state.inventory_repository
    inventory_repo.list_supplier_brands = lambda: [{"code": "brand_test", "name": "测试", "product_archive_enabled": True}]
    inventory_repo.list_warehouse_brands = lambda: [{"id": 1, "name": "甲"}, {"id": 2, "name": "乙"}]
    inventory_repo.list_warehouses = lambda: [{"id": 11, "brand": "甲"}, {"id": 12, "brand": "乙"}]
    inventory_repo.get_warehouse = lambda _: {"id": 12, "brand": "乙"}
    inventory_repo.list_general_customer_brands = lambda **kwargs: [{"id": 1, "name": "客户甲"}, {"id": 2, "name": "客户乙"}]
    inventory_repo.list_general_customer_shops = lambda **kwargs: [{"customer_name": "客户甲"}, {"customer_name": "客户乙"}]
    inventory_repo.get_supplier = lambda _: {"brand": "blocked"}
    inventory_repo.get_supplier_brand_by_code = lambda code: {"code": code}
    group = create_group(client, "按页限制", {
        "/suppliers": "rw", "/suppliers:brand:brand_test": "allow",
        "/warehouses": "rw", "/warehouses:brand:1": "allow",
        "/general-customer-shops": "ro", "/general-customer-shops:brand:1": "deny",
    })
    inventory_repo.list_color_brand_codes = lambda: ["archive_brand", "smiley"]
    brands = client.get("/auth/admin/users").json()["access_brands"]
    assert len([b for b in brands if b.get("page") != "/color-barcodes"]) == 5
    assert {b["code"] for b in brands if b.get("page") == "/color-barcodes"} == {
        "cbanner_mens", "cbanner_womens", "smiley", "ni", "archive_brand",
    }
    user = repo.create_user({**account("directory"), "department_code": "财务部", "role_code": "finance_user",
                             "group_ids": [group["id"]]})
    client.cookies.set("hede_session", repo.create_session(user["id"])[0])
    assert client.get("/warehouse-brands").json()["items"] == [{"id": 1, "name": "甲"}]
    assert client.get("/warehouses").json()["items"] == [{"id": 11, "brand": "甲"}]
    assert client.get("/warehouses/12/inventory").status_code == 403
    assert client.get("/inventory/general-customer-shops").json()["items"] == [{"customer_name": "客户乙"}]
    assert client.get("/suppliers/1").status_code == 403
    assert client.get("/suppliers?page=1").status_code == 403
    assert client.get("/suppliers/export?brand=blocked").status_code == 403
    assert client.post("/inventory/general-customer-brands", json={"name": "新增"}).status_code == 403


def test_legacy_allow_keeps_defaults_and_group_deny_beats_personal_rw():
    legacy = {"/products": "allow", "/products:edit": "deny"}
    assert resolve_access(legacy, [])["page_access"] == legacy
    group = {"id": 1, "settings": {"/products": "deny", "/jinbankuai/styles": "ro"}}
    user = resolve_access({"/products": "rw"}, [group])
    assert user["page_access"]["/products"] == "deny"
    assert user["page_access"]["/jinbankuai/styles:edit"] == "deny"


def test_account_admin_can_assign_but_not_redefine_groups_or_grant_personal_access(admin):
    from domain.auth_schema import AUTH_ROLE_TABLE

    client, repo = admin
    group = create_group(client, "商品查看", {"/products": "ro"})
    with repo.engine.begin() as connection:
        connection.execute(AUTH_ROLE_TABLE.insert().values(
            code="accounts", name="账号管理员", permissions="system.admin", is_system=False,
        ))
    manager = repo.create_user({**account("manager"), "role_code": "accounts"})
    client.cookies.set("hede_session", repo.create_session(manager["id"])[0])
    assert client.get("/auth/admin/access-groups").json()["items"][0]["id"] == group["id"]
    assert client.post("/auth/admin/access-groups", json={"name": "new", "settings": {}}).status_code == 403
    response = client.post("/auth/admin/users", json={**account("new"), "group_ids": [group["id"]]})
    assert response.status_code == 201
    user = response.json()["item"]
    assert user["group_ids"] == [group["id"]]
    path = f"/auth/admin/users/{user['id']}/page-access"
    remove = {"settings": {}, "expected": {}, "expected_group_ids": user["group_ids"], "group_ids": []}
    assert client.put(path, json={**remove, "settings": {"/products": "rw"}}).status_code == 403
    assert client.put(path, json=remove).status_code == 200
    assert client.put(f"/auth/admin/users/{manager['id']}/page-access", json=remove).status_code == 403
    assert client.put("/auth/admin/users/1/page-access", json=remove).status_code == 403


def test_promoting_user_removes_membership_without_affecting_other_members(admin):
    client, repo = admin
    group = create_group(client, "仅看商品", {"/products": "ro"})
    first, second = [repo.create_user({**account(name), "group_ids": [group["id"]]}) for name in ("one", "two")]
    updated = repo.update_user(first["id"], {"role_code": "super_admin"})
    assert updated["group_ids"] == [] and updated["page_access"] == {}
    assert repo.list_access_groups()[0]["member_count"] == 1
    assert repo.get_user(second["id"])["page_levels"] == {"/products": "ro"}
    assert repo.update_user(first["id"], {"role_code": "product_user"})["group_ids"] == []


def test_access_group_migration_is_idempotent_and_preserves_legacy_access(monkeypatch):
    from importlib.util import module_from_spec, spec_from_file_location
    from pathlib import Path

    from sqlalchemy import inspect
    from domain.auth_schema import AUTH_ACCESS_GROUP_TABLE, AUTH_GROUP_MEMBER_TABLE

    repo = AuthRepository("sqlite://")
    METADATA.create_all(repo.engine)
    repo.seed_defaults()
    spec = spec_from_file_location("access_groups_upgrade", Path(__file__).parents[1] /
                                  "alembic/versions/20261222_0099_auth_access_groups.py")
    revision = module_from_spec(spec)
    spec.loader.exec_module(revision)
    legacy = {"/products": "allow", "/products:edit": "deny"}
    member = repo.create_user(account("old"), first_user_is_admin=False, page_access=legacy)
    with repo.engine.begin() as connection:
        monkeypatch.setattr(revision.op, "get_bind", lambda: connection)
        revision.downgrade()
        revision.upgrade()
        revision.upgrade()
        for table in (AUTH_ACCESS_GROUP_TABLE, AUTH_GROUP_MEMBER_TABLE):
            assert inspect(connection).has_table(table.name)
    assert repo.get_user(member["id"])["page_access"] == legacy
    repo.engine.dispose()
