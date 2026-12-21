from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from jinbankuai.access_catalog import PAGE_LABELS
from jinbankuai.api.routes import auth, jinbankuai as routes
from jinbankuai.integration import install
from storage.auth_repository import DEFAULT_ROLES


def _client(monkeypatch, *, permissions=None, page_access=None, open_id=None):
    app = FastAPI()
    install(app)
    app.state.settings = SimpleNamespace(feishu_app_id="hede-app", feishu_tenant_key="tenant")
    app.state.auth_repository = SimpleNamespace(feishu_open_id=lambda app_id, *_: open_id if app_id == "hede-app" else None)
    from jinbankuai.config import Settings

    monkeypatch.setattr(auth, "get_settings", lambda: Settings())
    monkeypatch.setattr("jinbankuai.api.oplog._save", lambda *_: None)
    app.dependency_overrides[routes.get_db] = lambda: None
    monkeypatch.setattr(routes.repo, "list_styles", lambda *args, **kwargs: ([], 0))
    if permissions is not None:
        user = {"id": 3, "username": "buyer", "department_code": "运营部", "role_code": "operation_user",
                "permissions": permissions, "page_access": page_access or {}}

        @app.middleware("http")
        async def set_hede_user(request: Request, call_next):
            request.state.current_user = user
            return await call_next(request)
    return TestClient(app)


def test_module_routes_are_registered_and_require_hede_session(monkeypatch):
    client = _client(monkeypatch)
    assert client.get("/jinbankuai/session").status_code == 401
    paths = client.get("/openapi.json").json()["paths"]
    assert {
        "/jinbankuai/styles",
        "/jinbankuai/tasks",
        "/jinbankuai/notification-settings",
        "/jinbankuai/purchase-requests/pending",
        "/jinbankuai/purchase-requests/{request_id}/{line_no}/decision",
    } <= paths.keys()
    assert "/api/auth/me" not in paths


def test_default_visibility_does_not_grant_business_actions_or_management(monkeypatch):
    client = _client(monkeypatch, permissions=[], open_id="ou_test")
    response = client.get("/jinbankuai/session")
    assert response.status_code == 200
    assert response.json()["data"]["allowed_actions"] == []
    assert response.json()["data"]["picking_role"] is None
    assert response.json()["data"]["can_approve_tasks"] is False
    assert client.get("/jinbankuai/styles").status_code == 200
    for path in ("operation-logs", "flow/owner-persons", "purchase-requests/pending", "tasks/assignees"):
        assert client.get(f"/jinbankuai/{path}").status_code == 403
    for path in ("buyer-submissions", "stocking-requests", "styles/batch/node", "materials-collection/style/submit",
                 "review-conclusions/style/decision", "qc-registrations/style/assign"):
        assert client.post(f"/jinbankuai/{path}", json={}).status_code == 403
    assert client.delete("/jinbankuai/buyer-submissions/test?expected_revision=1").status_code == 403
    assert client.put("/jinbankuai/notification-settings", json={}).status_code == 403
    assert client.put("/jinbankuai/buyer-sources/candidate/operations-mark", json={}).status_code == 403


@pytest.mark.parametrize("role", DEFAULT_ROLES, ids=lambda role: role["code"])
def test_all_builtin_roles_can_view_standard_pages(role):
    user = {"role_code": role["code"], "permissions": role["permissions"].split(",")}
    for path in PAGE_LABELS:
        page = path.rsplit("/", 1)[-1]
        restricted = page in {"purchase-requests", "operation-logs", "flow-settings"}
        expected = not restricted or role["code"] in {"finance_user", "super_admin"}
        assert auth._viewer(user, page) is expected
    assert not auth._viewer(user, "unknown-page")


def test_read_only_despite_assignment_and_workflow_events_require_specific_grants():
    actor = {"main_user": {"permissions": []}, "open_id": "ou_assigned"}
    db = SimpleNamespace(scalar=lambda statement: 100)
    for approval in (False, True):
        with pytest.raises(HTTPException) as error:
            auth.require_task_actor(db, 100, actor, approval=approval)
        assert error.value.status_code == 403
    for event in ("internal_review", "price_confirmed", "qc_assigned"):
        with pytest.raises(HTTPException) as error:
            auth.require_workflow_event(actor, event)
        assert error.value.status_code == 403

    actor["main_user"]["page_access"] = {
        "/jinbankuai/tasks:complete": "allow", "/jinbankuai/review-conclusions:approve": "deny",
        "/jinbankuai/pricing:edit": "allow",
    }
    auth.require_task_actor(db, 100, actor)
    auth.require_workflow_event(actor, "price_confirmed")
    with pytest.raises(HTTPException) as error:
        auth.require_task_actor(db, 100, actor, approval=True)
    assert error.value.status_code == 403


def test_page_denials_override_default_visibility_and_feature_grants(monkeypatch):
    client = _client(monkeypatch, permissions=[], page_access={
        "/jinbankuai/styles": "deny", "/jinbankuai/styles:edit": "allow", "/jinbankuai/pricing:edit": "allow",
    })
    assert client.get("/jinbankuai/styles").status_code == 403
    assert client.get("/jinbankuai/styles?overdue=true").status_code == 200
    assert client.get("/jinbankuai/session").json()["data"]["allowed_actions"] == ["pricing:edit"]
    client = _client(monkeypatch, permissions=["jinbankuai.view"], page_access={path: "deny" for path in PAGE_LABELS})
    assert client.get("/jinbankuai/session").status_code == 403


def test_existing_role_grants_and_action_overrides(monkeypatch):
    client = _client(monkeypatch, permissions=["jinbankuai.view", "jinbankuai.manage"],
                     page_access={"/jinbankuai/buyer-submissions:edit": "deny"})
    actions = client.get("/jinbankuai/session").json()["data"]["allowed_actions"]
    assert {"tasks:complete", "tasks:assign", "stocking-requests:submit", "notification-settings:edit",
            "purchase-requests:review", "pricing:edit"} <= set(actions)
    assert "buyer-submissions:edit" not in actions
    assert "flow-settings:edit" not in actions
    assert client.post("/jinbankuai/buyer-submissions", json={}).status_code == 403


def test_existing_purchase_roles_do_not_grant_purchase_review(monkeypatch):
    client = _client(monkeypatch, permissions=["purchase.manage"], open_id="ou_test")
    assert client.get("/jinbankuai/session").status_code == 200
    assert client.post("/jinbankuai/purchase-requests/85e5e8e4-069c-4e06-9c42-05ed649f7ab5/1/decision",
                       json={"decision": "approved"}).status_code == 403


def test_scoped_navigation_can_be_granted_without_shared_purchase_permissions(monkeypatch):
    client = _client(monkeypatch, permissions=[], page_access={"/jinbankuai/picking": "allow"}, open_id="ou_test")
    response = client.get("/jinbankuai/session")
    assert response.status_code == 200
    assert response.json()["data"]["picking_role"] == "operations"
    assert client.get("/jinbankuai/operation-logs").status_code == 403
    response = client.post("/jinbankuai/buyer-sources/candidate/decide", json={})
    assert response.status_code == 403


def test_unbound_hede_user_uses_local_account_identity(monkeypatch):
    client = _client(monkeypatch, permissions=["jinbankuai.view"])
    result = client.get("/jinbankuai/session")
    assert result.status_code == 200
    assert result.json()["data"]["open_id"] == "hede-user:3"


def test_current_hede_binding_works_without_a_jinbankuai_contact(monkeypatch):
    def check_module_directory(*args):
        raise AssertionError("current Hede binding must not depend on the legacy directory")

    monkeypatch.setattr(auth, "_active_contact", check_module_directory)
    client = _client(monkeypatch, permissions=["jinbankuai.view"], open_id="ou_hede")
    result = client.get("/jinbankuai/session")
    assert result.status_code == 200
    assert result.json()["data"]["open_id"] == "ou_hede"


def test_task_actor_must_be_assigned_when_delegation_is_absent():
    actor = {"main_user": {"permissions": ["jinbankuai.view"]}, "open_id": "ou_other"}
    db = SimpleNamespace(scalar=lambda statement: None)
    with pytest.raises(HTTPException) as error:
        auth.require_task_actor(db, 100, actor)
    assert error.value.status_code == 403


def test_legacy_mapping_keeps_history_and_falls_back_when_inactive(monkeypatch):
    settings = SimpleNamespace(jinbankuai_user_open_ids={3: "ou_module"}, jbk_feishu_app_id="",
                               jinbankuai_feishu_tenant_key="")
    main = SimpleNamespace(feishu_app_id="main", feishu_tenant_key="tenant")
    repo = SimpleNamespace(feishu_open_id=lambda app, *_: "ou_main" if app == "main" else None)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(settings=main, auth_repository=repo)))
    monkeypatch.setattr(auth, "get_settings", lambda: settings)
    monkeypatch.setattr(auth, "_active_contact", lambda open_id: open_id == "ou_module")
    assert auth._identity(request, {"id": 3}) == auth.IdentityMatch("ou_module", "legacy")
    monkeypatch.setattr(auth, "_active_contact", lambda open_id: False)
    assert auth._identity(request, {"id": 3}) == auth.IdentityMatch("ou_main", "hede")


def test_hede_notification_uses_current_binding_and_never_legacy_directory(monkeypatch):
    from datetime import datetime, timedelta, timezone
    from uuid import uuid4

    from jinbankuai import notification_scheduler as scheduler
    from jinbankuai.domain.notifications import notification_recipient

    actor = {"main_user": {"id": 3}, "open_id": "ou_current", "identity_provider": "hede"}
    key = notification_recipient(actor)
    now = datetime.now(timezone.utc)
    job = SimpleNamespace(id=uuid4(), open_id=key, next_attempt_at=now, expires_at=now + timedelta(minutes=5),
                          kind="node", attempts=0)
    db = SimpleNamespace(get=lambda *args: job)
    monkeypatch.setattr(scheduler, "lock_setting", lambda *args, **kwargs: SimpleNamespace(enabled=True, preferences={}))
    monkeypatch.setattr(scheduler, "_node_message", lambda *args: {"title": "test"})
    sent = []

    def send(open_id, *_):
        sent.append(open_id)
        return "message-id"

    scheduler.deliver(db, key, job.id, now, "http://localhost", send, hede_open_id="ou_current")
    assert sent == ["ou_current"]
    assert job.outcome == "sent"

    job.next_attempt_at = now
    scheduler.deliver(db, key, job.id, now, "http://localhost", send)
    assert sent == ["ou_current"]
    assert job.outcome == "skipped"
