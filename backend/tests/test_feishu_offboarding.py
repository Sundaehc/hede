import base64
import hashlib
import json
import time
from datetime import datetime, timedelta, timezone
from threading import Event
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.pool import StaticPool

from api import feishu_offboarding_check as reconciliation
from api.auth_middleware import auth_middleware
from api.routes import auth_feishu
from api.routes import feishu_offboarding as webhook
from api.routes.auth import router as auth_router
from api.routes.auth_feishu import feishu_config
from domain.auth_schema import AUTH_FEISHU_BINDINGS, AUTH_FEISHU_OFFBOARDING_EVENTS, AUTH_SESSION_TABLE, METADATA
from storage.auth_repository import AuthRepository, SESSION_COOKIE_NAME
from storage.feishu_offboarding import offboard_employee


OPEN_ID = "ou_test_employee"
SUPER_ADMIN_ID = "ou_test_admin"


@pytest.fixture
def application():
    repo = AuthRepository("sqlite://")
    repo.engine.dispose()
    repo.engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    METADATA.create_all(repo.engine)
    repo.seed_defaults()
    with repo.engine.begin() as conn:
        conn.exec_driver_sql("ATTACH DATABASE ':memory:' AS mcp_private")
        conn.exec_driver_sql("CREATE TABLE mcp_private.tokens (user_id integer, revoked_at datetime)")
        conn.exec_driver_sql("""CREATE TABLE operation_logs (
            id integer primary key, module text, action text, entity_type text, entity_id text,
            entity_label text, summary text, display_name text, changed_fields json, before_data json, after_data json
        )""")
    employee = repo.create_user({
        "username": "employee", "password": "test-password", "display_name": "测试员工", "department_code": "商品部",
    }, first_user_is_admin=False)
    admin = repo.create_user({
        "username": "administrator", "password": "test-password", "display_name": "共享账号",
        "department_code": "开发部", "role_code": "super_admin",
    })
    settings = SimpleNamespace(
        feishu_app_id="cli_test", feishu_app_secret="test-app-secret", feishu_tenant_key="test-tenant",
        feishu_redirect_uri="https://example.test/api/auth/feishu/callback",
        feishu_offboarding_enabled=True, feishu_event_verification_token="verification-token",
        feishu_event_encrypt_key="test-encrypt-key",
    )
    with repo.engine.begin() as conn:
        for user, open_id in ((employee, OPEN_ID), (admin, SUPER_ADMIN_ID)):
            conn.execute(AUTH_FEISHU_BINDINGS.insert().values(
                app_id=settings.feishu_app_id, tenant_key=settings.feishu_tenant_key,
                open_id=open_id, user_id=user["id"],
            ))
            conn.execute(text("INSERT INTO mcp_private.tokens(user_id) VALUES (:user_id)"), {"user_id": user["id"]})
    session = repo.create_session(employee["id"])[0]
    app = FastAPI()
    app.state.settings = settings
    app.state.auth_repository = repo
    app.middleware("http")(auth_middleware)
    app.include_router(webhook.router)
    app.include_router(auth_router)
    app.include_router(auth_feishu.router)
    app.add_api_route("/products", lambda: {"items": []}, methods=["GET", "POST"])
    with TestClient(app, base_url="https://example.test") as client:
        yield SimpleNamespace(client=client, repo=repo, employee=employee, admin=admin, session=session, settings=settings)
    repo.engine.dispose()


def event_payload(app, event_type=webhook.USER_DELETED, open_id=OPEN_ID, event_id="test-event", status=None):
    return {
        "schema": "2.0",
        "header": {"event_id": event_id, "event_type": event_type, "app_id": app.settings.feishu_app_id,
                   "tenant_key": app.settings.feishu_tenant_key, "token": app.settings.feishu_event_verification_token},
        "event": {"object": {"open_id": open_id, "status": status}},
    }


def encrypted_request(app, payload, *, age=0):
    key = app.settings.feishu_event_encrypt_key
    iv = bytes(range(16))
    padder = padding.PKCS7(128).padder()
    padded = padder.update(json.dumps(payload).encode()) + padder.finalize()
    cipher = Cipher(algorithms.AES(hashlib.sha256(key.encode()).digest()), modes.CBC(iv)).encryptor()
    content = json.dumps({"encrypt": base64.b64encode(iv + cipher.update(padded) + cipher.finalize()).decode()}).encode()
    timestamp = str(int(time.time()) - age)
    nonce = "test-nonce"
    signature = hashlib.sha256((timestamp + nonce + key).encode() + content).hexdigest()
    return content, {
        "content-type": "application/json", "x-lark-request-timestamp": timestamp,
        "x-lark-request-nonce": nonce, "x-lark-signature": signature,
    }


def post_event(app, payload, *, age=0):
    content, headers = encrypted_request(app, payload, age=age)
    return app.client.post(webhook.FEISHU_EVENTS_PATH, content=content, headers=headers)


@pytest.mark.parametrize("event_type,status", [(webhook.USER_DELETED, None), (webhook.USER_UPDATED, {"is_resigned": True})])
def test_offboarding_disables_both_logins_and_revokes_credentials(application, event_type, status):
    app = application
    payload = event_payload(app, event_type, status=status)
    assert post_event(app, payload).status_code == 200
    user_id = app.employee["id"]
    assert app.repo.get_user(user_id)["status"] == "disabled"
    assert app.repo.get_user_by_session(app.session) is None
    assert app.client.post("/auth/login", json={"username": "employee", "password": "test-password"}).status_code == 401
    assert app.repo.create_session(user_id) is None
    assert app.repo.create_feishu_session(
        app.settings.feishu_app_id, app.settings.feishu_tenant_key, OPEN_ID, ip_address=None, user_agent=None,
    ) is None
    # An administrator can restore the account, but old credentials stay revoked
    # and a retry of the original event must not disable the restored account.
    app.repo.update_user(user_id, {"status": "active"})
    assert post_event(app, payload).status_code == 200
    assert app.repo.get_user(user_id)["status"] == "active"
    assert app.repo.get_user_by_session(app.session) is None
    with app.repo.engine.connect() as conn:
        assert conn.scalar(select(AUTH_SESSION_TABLE.c.revoked_at)) is not None
        tokens = dict(conn.execute(text("SELECT user_id, revoked_at FROM mcp_private.tokens")).all())
        assert tokens[user_id] is not None
        assert tokens[app.admin["id"]] is None
        assert conn.scalar(select(AUTH_FEISHU_OFFBOARDING_EVENTS.c.outcome)) == "offboarded"
        log = conn.execute(text("SELECT entity_id, after_data FROM operation_logs")).one()
        assert log.entity_id == str(user_id)
        assert json.loads(log.after_data)["revoked_mcp_tokens"] == 1


def test_challenge_and_irrelevant_events_do_not_change_accounts(application):
    app = application
    path = webhook.FEISHU_EVENTS_PATH
    challenge = {"type": "url_verification", "token": app.settings.feishu_event_verification_token,
                 "challenge": "challenge-value"}
    assert app.client.post(path, json=challenge).json() == {"challenge": "challenge-value"}
    encrypted, _headers = encrypted_request(app, challenge)
    assert app.client.post(path, content=encrypted).json() == {"challenge": "challenge-value"}
    assert app.client.post(path, json={**challenge, "token": "wrong"}).status_code == 403
    assert post_event(app, event_payload(app, webhook.USER_UPDATED, status={
        "is_resigned": False, "is_frozen": True, "is_exited": True,
    })).status_code == 200
    assert post_event(app, event_payload(app, open_id=SUPER_ADMIN_ID, event_id="admin-event")).status_code == 200
    assert post_event(app, event_payload(app, open_id="ou_unbound", event_id="unbound-event")).status_code == 200
    assert app.repo.get_user(app.employee["id"])["status"] == "active"
    assert app.repo.get_user(app.admin["id"])["status"] == "active"


def test_callback_rejects_plaintext_expired_tampered_and_wrong_tenant(application):
    app = application
    payload = event_payload(app)
    path = webhook.FEISHU_EVENTS_PATH
    assert app.client.post(path, json=payload).status_code == 403
    assert post_event(app, payload, age=360).status_code == 403
    content, headers = encrypted_request(app, payload)
    unsigned = app.client.post(path, content=content)
    invalid = app.client.post(path, json={"encrypt": "invalid"})
    assert unsigned.status_code == invalid.status_code == 403
    assert unsigned.json() == invalid.json()
    assert app.client.post(path, content=content + b" ", headers=headers).status_code == 403
    payload["header"]["tenant_key"] = "different-tenant"
    assert post_event(app, payload).status_code == 403
    app.settings.feishu_offboarding_enabled = False
    assert post_event(app, event_payload(app)).status_code == 503
    assert app.repo.get_user(app.employee["id"])["status"] == "active"


def test_failed_audit_rolls_back_revocation_and_can_retry(application):
    app = application
    with app.repo.engine.begin() as conn:
        conn.exec_driver_sql("CREATE TRIGGER fail_log BEFORE INSERT ON operation_logs BEGIN SELECT RAISE(ABORT, 'no'); END")
    payload = event_payload(app)
    assert post_event(app, payload).status_code == 503
    assert app.repo.get_user_by_session(app.session)["id"] == app.employee["id"]
    with app.repo.engine.begin() as conn:
        assert conn.scalar(select(AUTH_FEISHU_OFFBOARDING_EVENTS.c.event_id)) is None
        conn.exec_driver_sql("DROP TRIGGER fail_log")
    assert post_event(app, payload).status_code == 200
    assert app.repo.get_user_by_session(app.session) is None


def test_offboarding_revokes_credentials_of_a_manually_disabled_account(application):
    app = application
    user_id = app.employee["id"]
    app.repo.update_user(user_id, {"status": "disabled"})
    assert post_event(app, event_payload(app)).status_code == 200
    app.repo.update_user(user_id, {"status": "active"})
    assert app.repo.get_user_by_session(app.session) is None
    with app.repo.engine.connect() as conn:
        assert conn.scalar(text("SELECT revoked_at FROM mcp_private.tokens WHERE user_id = :id"), {"id": user_id})


@pytest.mark.parametrize("result,disabled", [("resigned", True), ("not_found", False), ("wrong_identity", False)])
def test_daily_check_requires_confirmed_resignation(application, monkeypatch, result, disabled):
    app = application

    def fake_request(method, path, **kwargs):
        if method == "POST":
            return {"tenant_access_token": "test-tenant-token"}
        assert f"/{OPEN_ID}?user_id_type=open_id" in path
        assert kwargs["access_token"] == "test-tenant-token"
        if result == "not_found":
            raise reconciliation.FeishuAPIError("not found or outside application scope")
        return {"data": {"user": {
            "open_id": OPEN_ID if result == "resigned" else "ou_other",
            "status": {"is_resigned": True},
        }}}

    monkeypatch.setattr(reconciliation, "feishu_request", fake_request)
    stats = reconciliation.check_bound_employees(feishu_config(app.settings), app.repo.engine, Event())
    assert stats == {"bound": 1, "checked": int(disabled), "offboarded": int(disabled), "unverified": int(not disabled)}
    assert (app.repo.get_user(app.employee["id"])["status"] == "disabled") == disabled
    assert app.repo.get_user(app.admin["id"])["status"] == "active"


def test_departure_is_scoped_to_the_current_app_and_binding(application):
    app = application
    assert offboard_employee(app.repo.engine, "other-app", app.settings.feishu_tenant_key,
                             OPEN_ID, source="check") == "unbound"
    assert app.repo.get_user_by_session(app.session)["id"] == app.employee["id"]


def test_unbound_account_can_bind_before_using_business_routes(application, monkeypatch):
    app = application
    assert app.repo.unbind_feishu(app.settings.feishu_app_id, app.settings.feishu_tenant_key, app.employee["id"])
    app.repo.update_user_page_access(app.employee["id"], {"/account-settings": "deny"}, {})
    origin = "https://example.test"
    login = app.client.post("/auth/login", json={"username": "employee", "password": "test-password"})
    assert login.status_code == 200
    assert login.json()["user"]["feishu_binding"] == {"origin": origin, "allowed": True}
    assert app.client.get("/auth/me").json()["user"]["feishu_bound"] is False
    assert app.client.get("/auth/feishu/status").json() == {"enabled": True, "bound": False}
    for method in ("GET", "POST"):
        response = app.client.request(method, "/products")
        assert response.status_code == 403
        assert response.json()["code"] == "feishu_binding_required"

    start = app.client.post("/auth/feishu/start", headers={"Origin": origin}, json={
        "mode": "bind",
    })
    assert start.status_code == 200
    state = parse_qs(urlsplit(start.json()["authorize_url"]).query)["state"][0]
    monkeypatch.setattr(auth_feishu, "_feishu_user", lambda config, code: (OPEN_ID, config.tenant_key, None))
    # The public proxy strips /api from the URL before it reaches the router.
    cookies = "; ".join(f"{name}={app.client.cookies[name]}" for name in (SESSION_COOKIE_NAME, auth_feishu.OAUTH_COOKIE))
    response = app.client.get("/auth/feishu/callback", params={"state": state, "code": "test-code"},
                              headers={"Cookie": cookies}, follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"] == f"{origin}/products"
    profile = app.client.get("/auth/me").json()["user"]
    assert profile["feishu_bound"] is True
    assert "feishu_binding" not in profile
    assert app.client.get("/products").status_code == 200


def test_passwordless_binding_requires_recent_login_in_the_same_session(application):
    app = application
    origin = "https://example.test"
    assert app.repo.unbind_feishu(app.settings.feishu_app_id, app.settings.feishu_tenant_key, app.employee["id"])
    credentials = {"username": "employee", "password": "test-password"}
    assert app.client.post("/auth/login", json=credentials).status_code == 200
    old_token = app.client.cookies[SESSION_COOKIE_NAME]
    with app.repo.engine.begin() as conn:
        conn.execute(AUTH_SESSION_TABLE.update().where(
            AUTH_SESSION_TABLE.c.token_hash == auth_feishu.hash_session_token(old_token),
        ).values(created_at=datetime.now(timezone.utc) - timedelta(minutes=11)))
    assert app.client.post("/auth/login", json=credentials).status_code == 200

    headers = {"Origin": origin, "Cookie": f"{SESSION_COOKIE_NAME}={old_token}"}
    response = app.client.post("/auth/feishu/start", headers=headers, json={"mode": "bind"})
    assert response.status_code == 403
    assert "重新登录" in response.json()["detail"]
    response = app.client.post("/auth/feishu/start", headers={"Origin": origin}, json={"mode": "bind"})
    assert response.status_code == 200


def test_binding_gate_preserves_logout_and_covers_super_admin(application):
    app = application
    for user in (app.employee, app.admin):
        assert app.repo.unbind_feishu(app.settings.feishu_app_id, app.settings.feishu_tenant_key, user["id"])

    app.repo.update_user_page_access(app.employee["id"], {"/account-settings:feishu": "deny"}, {})
    login = app.client.post("/auth/login", json={"username": "employee", "password": "test-password"})
    assert login.json()["user"]["feishu_binding"]["allowed"] is False
    start = app.client.post("/auth/feishu/start", headers={"Origin": "https://example.test"}, json={
        "mode": "bind",
    })
    assert start.status_code == 403
    assert app.client.post("/auth/logout").status_code == 200
    assert app.client.get("/auth/me").status_code == 401

    login = app.client.post("/auth/login", json={"username": "administrator", "password": "test-password"})
    assert login.status_code == 200
    assert login.json()["user"]["feishu_binding"]["allowed"] is True
    assert app.client.get("/products").json()["code"] == "feishu_binding_required"

    app.settings.feishu_redirect_uri = ""
    assert "feishu_binding" not in app.client.get("/auth/me").json()["user"]
    assert app.client.get("/products").status_code == 200


@pytest.mark.parametrize("role_code", ["super_admin", "product_user"])
def test_hede_is_exempt_only_as_super_admin(application, role_code):
    app = application
    app.repo.create_user({
        "username": "hede", "password": "test-password", "display_name": "测试账号",
        "department_code": "商品部", "role_code": role_code,
    }, first_user_is_admin=False)

    login = app.client.post("/auth/login", json={"username": "hede", "password": "test-password"})
    assert login.status_code == 200
    exempt = role_code == "super_admin"
    for profile in (login.json()["user"], app.client.get("/auth/me").json()["user"]):
        assert profile["feishu_bound"] is False
        assert ("feishu_binding" not in profile) == exempt
    assert app.client.get("/products").status_code == (200 if exempt else 403)
    if exempt:
        headers = {"Origin": "https://example.test"}
        response = app.client.post("/auth/feishu/start", headers=headers, json={"mode": "bind"})
        assert response.status_code == 403
        assert "验证中台账号密码" in response.json()["detail"]
        response = app.client.post("/auth/feishu/start", headers=headers, json={"mode": "bind", "password": "test-password"})
        assert response.status_code == 200
