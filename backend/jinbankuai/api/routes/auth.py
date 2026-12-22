"""Adapt the Hede session to the identity used in existing workflow records."""

import re
from dataclasses import dataclass

from fastapi import HTTPException, Request
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from api.page_access import feature_access, page_access, page_view_permission
from api.routes.auth import user_has_permission
from jinbankuai.access_catalog import MANAGE, PAGE_FEATURES, PAGE_LABELS, PREFIX, VIEW
from jinbankuai.config import get_settings
from jinbankuai.domain.purchase_access import PurchaseAccess, directory_role, purchase_access
from jinbankuai.storage.db import get_session_factory
from jinbankuai.storage.models import JbkPerson, JbkPersonJobTitle, JbkStyle, JbkTask

TEST_PREFIX = "dev_test:"
_READ = {"GET", "HEAD"}
# These actions previously came with the role's VIEW grant. Default visibility
# must not silently give new readers permission to submit or modify records.
_VIEW_ROLE_ACTIONS = {
    ("tasks", "complete"), ("buyer-submissions", "edit"),
    ("stocking-requests", "submit"), ("notification-settings", "edit"),
}
_PERSONAL_RESOURCES = {
    "tasks", "buyer-submissions", "stocking-requests", "notification-settings",
    "workflow-requests", "picking-requests", "archive-requests", "buyer-owners", "purchase-requests", "buyer-sources",
}
_PAGE_BY_RESOURCE = {
    "styles": "styles", "archive-gaps": "materials", "missing": "materials",
    "archive-drafts": "materials", "archive-candidates": "materials",
    "archive-requests": "materials", "product-archive": "materials",
    "materials-collection": "materials",
    "picking-requests": "picking", "buyer-sources": "picking",
    "buyer-style-links": "picking", "selections": "picking", "identity": "picking",
    "buyer-owners": "buyer-submissions",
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
    if path not in PAGE_LABELS:
        return False
    override = page_access(user, path)
    if override is not None:
        return override == "allow"
    return user_has_permission(user, page_view_permission(path))


def _can_act(user: dict, page: str, action: str) -> bool:
    path = f"{PREFIX}/{page}"
    if not _viewer(user, page):
        return False
    override = feature_access(user, path, action)
    if override is not None:
        return override == "allow"
    if (page, action) in _VIEW_ROLE_ACTIONS:
        return user_has_permission(user, VIEW)
    if page == "purchase-requests" and action in {"create", "confirm"}:
        return user_has_permission(user, "system.admin")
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
    operations = primary.get("department_code") == "运营部" and (
        user_has_permission(primary, VIEW) or page_access(primary, path) == "allow"
    )
    if mark == "allow" or (mark != "deny" and operations):
        return "operations"
    return None


def _directory_access(open_id: str) -> PurchaseAccess:
    settings = get_settings()
    denied = PurchaseAccess(open_id, False, False, False, False, False, False)
    if not open_id.startswith("ou_"):
        return denied
    try:
        with get_session_factory()() as db:
            contact = db.execute(
                select(JbkPerson.primary_department_id, JbkPerson.department_ids, JbkPersonJobTitle.job_title)
                .outerjoin(JbkPersonJobTitle, JbkPersonJobTitle.open_id == JbkPerson.open_id)
                .where(JbkPerson.open_id == open_id, JbkPerson.status == 1)
            ).one_or_none()
    except SQLAlchemyError:
        raise HTTPException(503, "暂时无法核验采购权限，请稍后重试") from None
    if not contact:
        return denied
    role = directory_role(settings, open_id, *contact)
    return purchase_access({"open_id": open_id, "_directory_purchase_role": role})


def _purchase_permissions(actor: dict) -> PurchaseAccess:
    user, key = actor["main_user"], actor["open_id"]
    settings = get_settings()
    page = "purchase-requests"
    can_view = _viewer(user, page)
    stock = _can_act(user, "stocking-requests", "submit")
    review = _can_act(user, page, "review")
    # Keep Hede as the sole login. Explicit directory settings narrow the
    # established grants and designate the product group and the final reviewer.
    configured = any((
        settings.jinbankuai_purchase_product_department_id, settings.jinbankuai_stocking_operations_department_ids,
        settings.jinbankuai_purchase_creator_open_ids, settings.jinbankuai_purchase_reviewer_open_ids,
        settings.jinbankuai_purchase_confirmer_open_ids, settings.jinbankuai_purchase_reader_open_ids,
    ))
    if configured and (stock or can_view):
        directory = _directory_access(key)

        def permitted(action: str) -> bool:
            return can_view and feature_access(user, f"{PREFIX}/{page}", action) != "deny"

        can_review = review and directory.review
        can_confirm = directory.confirm and permitted("confirm")
        # A denied action cannot implicitly grant access to the team's records.
        readers = {item.strip() for item in settings.jinbankuai_purchase_reader_open_ids.split(",") if item.strip()}
        team = can_view and directory.team and (can_review or can_confirm or key in readers)
        return PurchaseAccess(key, stock and directory.stocking, directory.create and permitted("create"),
                              can_review, can_confirm, team, directory.writable)
    confirm = _can_act(user, page, "confirm")
    return PurchaseAccess(key, stock, _can_act(user, page, "create"), review, confirm, review or confirm,
                          settings.jinbankuai_write_enabled)


def session_access(actor: dict) -> dict:
    """Expose the same action decisions used by the write routes to the workspace."""
    user = actor["main_user"]
    role = picking_role(actor)
    purchase = purchase_access(actor)
    special = {
        "stocking-requests:submit": purchase.stocking,
        "purchase-requests:create": purchase.create,
        "purchase-requests:review": purchase.review,
        "purchase-requests:confirm": purchase.confirm,
        "picking:approve": role == "product_group",
        "picking:mark": role == "operations",
        "tasks:view_all": can_view_all_tasks(actor),
    }
    granted = []
    for path, actions in PAGE_FEATURES.items():
        page = path.rsplit("/", 1)[-1]
        for action in actions:
            key = f"{page}:{action}"
            allowed = special[key] if key in special else _can_act(user, page, action)
            if allowed:
                granted.append(key)
    return {
        **({"purchase_access": purchase.public()} if _viewer(user, "purchase-requests") else {}),
        "can_create_stocking_request": purchase.can_stock,
        "picking_role": role,
        "can_view_all_tasks": bool(actor["open_id"]) and special["tasks:view_all"],
        "can_approve_tasks": _task_scope(user, approval=True) is not None,
        "allowed_actions": granted,
    }


def _route_pages(resource: str, tail: str, method: str) -> tuple[str, ...]:
    if resource == "flow" and tail == "/definition":
        return tuple(path.rsplit("/", 1)[-1] for path in PAGE_LABELS)
    if resource == "styles" and method in _READ:
        if re.fullmatch(r"/[^/]+/image", tail):
            return ("styles", "overdue", "tasks", "materials", "pricing", "qc-registration", "review-conclusions")
        return ("styles",) if tail == "/" else ("styles", "overdue", "tasks")
    if resource == "suppliers" and method in _READ:
        return ("buyer-submissions", "materials")
    if resource == "buyer-assets":
        return ("buyer-submissions", "picking", "materials")
    if resource == "stocking-requests" and method in _READ and tail in {"/detail", "/progress", "/goods-image", "/goods-image-fallback"}:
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
    if resource == "stocking-requests":
        action = "submit"
    if resource == "tasks":
        if tail.endswith(("/complete", "/approve")):
            return  # the handler checks the assigned actor in the writing transaction
        action = "assign"
    if resource == "buyer-sources":
        if tail.endswith("/decide") and picking_role(actor) == "product_group":
            return
        if tail.endswith(("/operations-mark", "/operations-mark/cancel")) and picking_role(actor) == "operations":
            return
        if tail.endswith(("/decide", "/operations-mark", "/operations-mark/cancel")):
            raise HTTPException(403, "当前账号没有对应选款权限")
        action = "bind"
    if resource in {"identity", "buyer-style-links"}:
        action = "bind"
    if resource == "qc-registrations":
        action = "assign"
    if resource == "review-conclusions":
        action = "approve"
    if resource == "purchase-requests":
        action = {"/": "create", "/confirmations": "confirm"}.get(tail, "review")
        access = purchase_access(actor)
        access.check_write(action, actor["open_id"])
        return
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
    if resource == "styles" and tail == "/" and request.method in _READ and request.query_params.get("overdue") in {"true", "1"}:
        pages += ("overdue",)
    if resource == "activity-logs" and request.query_params.get("category", "business") == "business":
        if request.query_params.get("style_reference"):
            pages += ("styles",)
        if page := _PAGE_BY_ACTIVITY.get(request.query_params.get("module")):
            pages += (page,)
    if resource == "session":
        permitted = any(_viewer(user, path.rsplit("/", 1)[-1]) for path in PAGE_LABELS)
    else:
        permitted = any(_viewer(user, page) for page in pages)
    owner_search = resource == "flow" and tail == "/owner-persons" and request.method in _READ and not permitted
    if owner_search:
        permitted = _can_act(user, "buyer-submissions", "edit")
    if resource == "persons" and request.method in _READ and request.query_params.get("open_id"):
        permitted = permitted or _viewer(user, "purchase-requests") or _viewer(user, "stocking-requests")
    if not permitted:
        raise HTTPException(403, "当前账号没有进板块访问权限")

    scoped_activity = resource == "activity-logs" and not _viewer(user, "operation-logs")
    activity_actor_needed = scoped_activity and request.query_params.get("module") in {"buyer", "tasks"}
    identity_needed = (owner_search or resource == "session" or request.method not in _READ
                       or resource in _PERSONAL_RESOURCES or activity_actor_needed
                       or (resource == "materials-collection" and tail.startswith("/requests/")))
    identity = _identity(request, user) if identity_needed else IdentityMatch()
    actor = {
        "main_user": user, "open_id": identity.open_id, "name": user.get("display_name") or user["username"],
        "avatar_url": user.get("avatar_url"),
        "identity_provider": identity.provider,
        "restrict_activity_actor": activity_actor_needed,
    }
    if resource in {"session", "purchase-requests"} or (resource == "stocking-requests" and tail in {"/", "/detail", "/progress"}):
        actor["_purchase_access"] = _purchase_permissions(actor)
    if resource == "buyer-owners":
        actor["can_edit_buyer"] = _can_act(user, "buyer-submissions", "edit")
    if owner_search:
        from jinbankuai.storage.buyer_owners import can_assign

        with get_session_factory()() as db:
            if not can_assign(db, actor):
                raise HTTPException(403, "当前账号没有负责人改派权限")
    if request.method not in _READ:
        _write_rule(actor, resource, tail)
    request.state.jinbankuai_user = actor
    return actor


def _task_scope(user: dict, *, approval: bool) -> str | None:
    if not _viewer(user, "tasks"):
        return None
    if approval and feature_access(user, f"{PREFIX}/review-conclusions", "approve") == "deny":
        return None
    if _can_act(user, "tasks", "assign") or (approval and _can_act(user, "review-conclusions", "approve")):
        return "all"
    return "mine" if _can_act(user, "tasks", "complete") else None


def require_task_actor(db, task_id: int, actor: dict, *, approval: bool = False) -> None:
    from jinbankuai.storage.jinbankuai_repository import _task_assignee_filter

    scope = _task_scope(actor["main_user"], approval=approval)
    if scope == "all":
        return
    if scope is None:
        raise HTTPException(403, "当前账号没有审批权限" if approval else "当前账号没有待办办理权限")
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
            or (allow_purchase_review and purchase_access(actor).team))
