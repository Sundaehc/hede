"""Adapt the Hede session to the identity used in existing workflow records."""

import re
from dataclasses import dataclass

from fastapi import HTTPException, Request
from sqlalchemy import select

from api.page_access import feature_access, page_access
from api.routes.auth import user_has_permission
from jinbankuai.access_catalog import MANAGE, PAGE_LABELS, PREFIX, VIEW
from jinbankuai.config import get_settings
from jinbankuai.storage.db import get_session_factory
from jinbankuai.storage.models import JbkPerson, JbkStyle, JbkTask

TEST_PREFIX = "dev_test:"
_READ = {"GET", "HEAD"}
_MANAGEMENT_PAGES = {"flow-settings", "operation-logs", "purchase-requests"}
_PERSONAL_RESOURCES = {
    "tasks", "buyer-submissions", "stocking-requests", "notification-settings",
    "workflow-requests", "picking-requests", "archive-requests",
}
_PAGE_BY_RESOURCE = {
    "styles": "styles", "archive-gaps": "materials", "missing": "materials",
    "archive-drafts": "materials", "archive-candidates": "materials",
    "archive-requests": "materials", "product-archive": "materials",
    "materials-collection": "materials",
    "picking-requests": "picking", "buyer-sources": "picking",
    "buyer-style-links": "picking", "selections": "picking", "identity": "picking",
    "buyer-assets": "buyer-submissions", "suppliers": "buyer-submissions",
    "pricing-products": "pricing", "qc-registrations": "qc-registration",
    "purchase-orders": "styles", "flow": "flow-settings", "departments": "flow-settings",
    "persons": "flow-settings", "activity-logs": "operation-logs",
    "workflow-requests": "tasks", "import": "styles",
    "status": "flow-settings",
}
_PAGE_BY_ACTIVITY = {
    "buyer": "buyer-submissions", "picking": "picking", "materials": "materials",
    "tasks": "tasks", "settings": "flow-settings", "review": "review-conclusions",
    "pricing": "pricing", "qc": "qc-registration",
}


def _secret() -> str:
    secret = get_settings().active_session_secret
    if len(secret) < 32:
        raise HTTPException(503, "进板块资料签名配置暂不可用")
    return secret


def _main_user(request: Request) -> dict | None:
    return getattr(request.state, "current_user", None)


def _viewer(user: dict, page: str) -> bool:
    path = f"{PREFIX}/{page}"
    override = page_access(user, path)
    if override is not None:
        return override == "allow"
    return user_has_permission(user, MANAGE if page in _MANAGEMENT_PAGES else VIEW)


def _can_act(user: dict, page: str, action: str) -> bool:
    path = f"{PREFIX}/{page}"
    if not _viewer(user, page):
        return False
    override = feature_access(user, path, action)
    if override is not None:
        return override == "allow"
    if page == "flow-settings":
        return user_has_permission(user, "system.admin")
    return user_has_permission(user, MANAGE)


@dataclass(frozen=True)
class IdentityMatch:
    open_id: str | None = None
    provider: str | None = None


def _active_contact(open_id: str) -> bool:
    with get_session_factory()() as db:
        active_id = db.scalar(select(JbkPerson.open_id).where(
            JbkPerson.open_id == open_id, JbkPerson.status == 1,
        ))
    return active_id is not None


def _identity(request: Request, user: dict) -> IdentityMatch:
    settings = get_settings()
    user_id = int(user["id"])
    mappings = settings.jinbankuai_user_open_ids
    if (open_id := mappings.get(user_id)) and _active_contact(open_id):
        return IdentityMatch(open_id, "legacy")

    main = request.app.state.settings
    main_app, main_tenant = main.feishu_app_id, main.feishu_tenant_key
    module_app = settings.jbk_feishu_app_id
    module_tenant = settings.jinbankuai_feishu_tenant_key or main_tenant
    repo = request.app.state.auth_repository
    if module_app and module_tenant and (module_app, module_tenant) != (main_app, main_tenant):
        linked_id = repo.feishu_open_id(module_app, module_tenant, user_id)
        if linked_id and linked_id not in mappings.values() and _active_contact(linked_id):
            return IdentityMatch(linked_id, "legacy")
    main_open_id = repo.feishu_open_id(main_app, main_tenant, user_id) if main_app and main_tenant else None
    if main_open_id and main_open_id not in mappings.values():
        return IdentityMatch(main_open_id, "hede")
    # Hede can already allow particular accounts without a Feishu binding.
    # Give those accounts their own record key without borrowing a Feishu identity.
    return IdentityMatch(f"hede-user:{user_id}", "account")


def current_user(request: Request) -> dict | None:
    # Only resolve the module identity after the route has checked basic access.
    return getattr(request.state, "jinbankuai_user", None)


def can_view_all_tasks(user: dict) -> bool:
    primary = user["main_user"]
    decision = feature_access(primary, f"{PREFIX}/tasks", "view_all")
    if decision == "deny":
        return False
    designated = get_settings().jinbankuai_task_all_viewer_open_id.strip()
    return _can_act(primary, "tasks", "view_all") or bool(designated and user.get("open_id") == designated)


def picking_role(user: dict) -> str | None:
    primary = user["main_user"]
    path = f"{PREFIX}/picking"
    open_id = user.get("open_id")
    if not open_id or not _viewer(primary, "picking"):
        return None
    designated = {value.strip() for value in get_settings().jinbankuai_picking_product_group_open_ids.split(",")}
    approve = feature_access(primary, path, "approve")
    mark = feature_access(primary, path, "mark")
    if approve == "allow" or (approve != "deny" and open_id in designated):
        return "product_group"
    if mark == "allow" or (mark != "deny" and primary.get("department_code") == "运营部"):
        return "operations"
    return None


def _route_pages(resource: str, tail: str, method: str) -> tuple[str, ...]:
    if resource == "flow" and tail == "/definition":
        return tuple(path.rsplit("/", 1)[-1] for path in PAGE_LABELS)
    if resource == "styles" and method in _READ:
        return ("styles", "overdue", "tasks")
    if resource == "buyer-assets":
        return ("buyer-submissions", "picking", "materials")
    if resource == "stocking-requests" and tail in {"/detail", "/goods-image", "/"}:
        return ("stocking-requests", "purchase-requests")
    if resource == "styles" and tail.endswith("/archive"):
        return ("materials",)
    if resource == "styles" and tail.endswith("/owners"):
        return ("flow-settings",)
    if resource == "styles" and tail.endswith("/workflow/events"):
        return ("styles", "pricing", "qc-registration", "review-conclusions")
    if resource == "workflow-requests":
        return ("tasks", "pricing", "qc-registration", "review-conclusions")
    return (_PAGE_BY_RESOURCE.get(resource, resource),)


def _write_rule(actor: dict, resource: str, tail: str) -> None:
    user = actor["main_user"]
    page = _PAGE_BY_RESOURCE.get(resource, resource)
    action = "edit"
    if resource == "stocking-requests" and not _viewer(user, "stocking-requests"):
        raise HTTPException(403, "当前账号没有运营备货申请提交权限")
    if resource in {"buyer-submissions", "stocking-requests", "notification-settings"}:
        return
    if resource == "tasks":
        if tail.endswith(("/complete", "/approve")):
            return  # the handler checks the assigned actor in the writing transaction
        action = "assign"
    if resource == "buyer-sources":
        if tail.endswith("/decide") and picking_role(actor) == "product_group":
            return
        if tail.endswith("/operations-mark") and picking_role(actor) == "operations":
            return
        if tail.endswith(("/decide", "/operations-mark")):
            raise HTTPException(403, "当前账号没有对应选款权限")
        action = "bind"
    if resource in {"identity", "buyer-style-links"}:
        action = "bind"
    if resource == "qc-registrations":
        action = "assign"
    if resource == "review-conclusions":
        action = "approve"
    if resource == "purchase-requests":
        action = "review"
    if resource == "styles":
        if tail.endswith("/owners"):
            page = "flow-settings"
        elif tail.endswith(("/archive", "/materials/import")):
            page = "materials"
        elif tail.endswith("/workflow/events"):
            # Each workflow event is checked according to its business action in the handler.
            return
    if not _can_act(user, page, action):
        raise HTTPException(403, "当前账号没有对应进板块办理权限")


def require_business_session(request: Request) -> dict:
    cached = current_user(request)
    if cached is not None:
        return cached
    user = _main_user(request)
    if user is None:
        raise HTTPException(401, "请先登录赫德")
    resource, _, suffix = request.url.path.removeprefix(PREFIX + "/").partition("/")
    tail = "/" + suffix
    pages = _route_pages(resource, tail, request.method)
    if resource == "activity-logs" and request.query_params.get("category", "business") == "business":
        if request.query_params.get("style_reference"):
            pages += ("styles",)
        if page := _PAGE_BY_ACTIVITY.get(request.query_params.get("module")):
            pages += (page,)
    if resource == "session":
        permitted = any(_viewer(user, path.rsplit("/", 1)[-1]) for path in PAGE_LABELS)
    else:
        permitted = any(_viewer(user, page) for page in pages)
    if not permitted:
        raise HTTPException(403, "当前账号没有进板块访问权限")

    scoped_activity = resource == "activity-logs" and not _viewer(user, "operation-logs")
    activity_actor_needed = scoped_activity and request.query_params.get("module") in {"buyer", "tasks"}
    identity_needed = (resource == "session" or request.method not in _READ
                       or resource in _PERSONAL_RESOURCES or activity_actor_needed)
    identity = _identity(request, user) if identity_needed else IdentityMatch()
    actor = {
        "main_user": user, "open_id": identity.open_id, "name": user.get("display_name") or user["username"],
        "avatar_url": user.get("avatar_url"),
        "identity_provider": identity.provider,
        "restrict_activity_actor": activity_actor_needed,
    }
    if request.method not in _READ:
        _write_rule(actor, resource, tail)
    request.state.jinbankuai_user = actor
    return actor


def require_task_actor(db, task_id: int, actor: dict, *, approval: bool = False) -> None:
    from jinbankuai.storage.jinbankuai_repository import _task_assignee_filter

    if approval and feature_access(actor["main_user"], f"{PREFIX}/review-conclusions", "approve") == "deny":
        raise HTTPException(403, "当前账号没有审批权限")
    if _can_act(actor["main_user"], "tasks", "assign") or (approval and _can_act(
        actor["main_user"], "review-conclusions", "approve",
    )):
        return
    # Workflow writers lock the style first, then its tasks.
    locked_style = db.scalar(select(JbkStyle.id).join(JbkTask, JbkTask.style_no == JbkStyle.style_no)
                             .where(JbkTask.id == task_id).with_for_update(of=JbkStyle))
    if locked_style is None or db.scalar(select(JbkTask.id).where(
        JbkTask.id == task_id, _task_assignee_filter(actor["open_id"]),
    ).with_for_update(of=JbkTask)) is None:
        raise HTTPException(403, "只能办理分配给当前账号的任务")


def require_workflow_event(actor: dict, event_type: str) -> None:
    page, action = {
        "internal_review": ("review-conclusions", "approve"),
        "third_party_review": ("review-conclusions", "approve"),
        "price_confirmed": ("pricing", "edit"),
        "qc_assigned": ("qc-registration", "assign"),
    }.get(event_type, ("styles", "edit"))
    if not _can_act(actor["main_user"], page, action):
        raise HTTPException(403, "当前账号没有对应流程办理权限")


def can_view_stocking_history(actor: dict, *, allow_purchase_review: bool = False) -> bool:
    user = actor["main_user"]
    return (_can_act(user, "stocking-requests", "view_all")
            or (allow_purchase_review and _viewer(user, "purchase-requests")))
