from __future__ import annotations

import logging
import re

from collections.abc import Mapping
from datetime import date
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Body, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException

from api.feishu_config import feishu_config
from api.operation_log_utils import (
    USER_FIELD_LABELS,
    build_changed_fields,
    summarize_changes,
    write_operation_log,
)
from api.page_access import ACCESS_LABELS, FEATURE_LABELS, PURCHASE_DOCUMENT_TYPE, feature_access, page_access, require_feature
from api.request_rate_limit import request_client_ip
from domain.access_policy import BRAND_PAGES, PAGE_LABELS
from domain.color_barcode_schema import color_brand_catalog
from domain.inventory_brands import INVENTORY_BRAND_LABELS
from domain.sources import CBANNER_HEJIN_BRAND, LEE_COOPER_BRAND
from storage.auth_repository import SESSION_COOKIE_NAME, SESSION_MAX_AGE_SECONDS


class AuthRoute(APIRoute):
    """Do not echo submitted credentials or cache authentication responses."""

    def get_route_handler(self):
        original_handler = super().get_route_handler()

        async def handler(request: Request) -> Response:
            try:
                response = await original_handler(request)
            except RequestValidationError:
                # Missing fields can include the entire JSON body in the
                # default validation response, including sibling passwords.
                response = JSONResponse(
                    status_code=422,
                    content={"detail": "请求参数格式不正确，请检查必填项和字段格式"},
                )
            except StarletteHTTPException as error:
                response = JSONResponse(
                    status_code=error.status_code,
                    content={"detail": error.detail},
                    headers=error.headers,
                )
            response.headers["Cache-Control"] = "no-store"
            return response

        return handler


router = APIRouter(prefix="/auth", route_class=AuthRoute)


DepartmentCode = str
StatusCode = Literal["active", "disabled"]
PageAccessSettings = Annotated[dict[str, Literal["allow", "deny", "ro", "rw"]], Field(max_length=2000)]
GroupIds = Annotated[list[Annotated[int, Field(strict=True, gt=0)]], Field(max_length=100)]
PageTabPath = Literal[
    "/products", "/fine-table", "/product-goods", "/factory-channel-dashboard",
    "/purchase-orders", "/purchase-order-details", "/inventory", "/inventory-purchase-details", "/inventory-sales-details", "/suppliers",
    "/supplier-brands", "/warehouses", "/general-customer-shops", "/account-subjects",
    "/size-groups", "/color-barcodes", "/auxiliary-attributes", "/product-tags",
    "/admin", "/scheduled-tasks", "/admin/mcp-tokens", "/access-logs",
    "/stock-alerts/overview", "/stock-alerts/seasonal-analysis",
    "/stock-alerts/new-products", "/stock-alerts/slow-sales", "/stock-alerts/replenishment", "/stock-alerts/brand-rules", "/stock-alerts/tasks",
    "/jinbankuai/styles", "/jinbankuai/tasks", "/jinbankuai/buyer-submissions", "/jinbankuai/picking",
    "/jinbankuai/materials", "/jinbankuai/review-conclusions", "/jinbankuai/pricing", "/jinbankuai/qc-registration",
    "/jinbankuai/stocking-requests", "/jinbankuai/purchase-requests", "/jinbankuai/overdue", "/jinbankuai/stats",
    "/jinbankuai/flow-settings", "/jinbankuai/notification-settings", "/jinbankuai/operation-logs",
]


PURCHASE_TAB_PREFIX = "/purchase-orders/"


class PageTabRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page_path: PageTabPath | Annotated[str, Field(pattern=r"^/purchase-orders/[1-9][0-9]{0,15}$")]

    @field_validator("page_path")
    @classmethod
    def validate_purchase_id(cls, path: str) -> str:
        # Match purchaseDetailId's Number.isSafeInteger check in the browser.
        if path.startswith(PURCHASE_TAB_PREFIX) and int(path.removeprefix(PURCHASE_TAB_PREFIX)) > 2**53 - 1:
            raise ValueError("采购单编号无效")
        return path


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str
    password: str = Field(repr=False)


class PageView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event: Literal["page_view"]
    page_path: str = Field(max_length=160)

    @field_validator("page_path")
    @classmethod
    def known_page(cls, path: str) -> str:
        if path in PAGE_LABELS or path in {
            "/admin/mcp-tokens", "/access-logs", "/stock-alerts/brand-rules", "/jinbankuai/stocking-requests/new",
            "/jinbankuai/stocking-requests/view", "/jinbankuai/purchase-requests/view",
        }:
            return path
        if re.fullmatch(r"/(?:purchase-orders/[1-9][0-9]{0,15}|suppliers/[1-9][0-9]{0,15}/ledger|jinbankuai/styles/[\w.-]{1,80})", path):
            return path
        raise ValueError("无效页面")


class SupplierSearch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event: Literal["supplier_search"]
    supplier_id: int = Field(strict=True, gt=0, le=2**53 - 1)
    brand: str = Field(max_length=80)
    query: str = Field(max_length=128)


class AdminUserUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: str | None = None
    department_code: DepartmentCode | None = None
    role_code: str | None = None
    status: StatusCode | None = None
    password: str | None = Field(default=None, repr=False)

class AdminPageAccessRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    settings: PageAccessSettings
    expected: PageAccessSettings
    group_ids: GroupIds | None = None
    expected_group_ids: GroupIds | None = None


class AdminUserCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str
    password: str = Field(repr=False)
    display_name: str
    department_code: DepartmentCode
    role_code: str
    status: StatusCode = "active"
    page_access: PageAccessSettings = Field(default_factory=dict)
    group_ids: GroupIds = Field(default_factory=list)


def validate_page_access_keys(*settings: PageAccessSettings) -> None:
    for item in settings:
        for key, value in item.items():
            page, _, brand = key.partition(":brand:")
            valid_brand = page in BRAND_PAGES and brand != "all" and re.fullmatch(r"[\w.-]{1,100}", brand)
            if key not in ACCESS_LABELS and not valid_brand:
                raise HTTPException(400, "包含不可配置的页面、功能或品牌")
            if value in {"ro", "rw"} and key not in PAGE_LABELS:
                raise HTTPException(400, "只有页面可以设置读写级别")


def page_access_changes(before: Mapping[str, str], after: Mapping[str, str]) -> list[dict[str, object]]:
    changes = []
    for key in sorted(before.keys() | after.keys()):
        page, _, brand = key.partition(":brand:")
        label = ACCESS_LABELS.get(key, f"{PAGE_LABELS.get(page, page)} · 品牌 {brand}")
        if before.get(key) == after.get(key):
            continue
        display = {None: "沿用默认", "allow": "允许使用", "deny": "禁止使用"} if key in FEATURE_LABELS else {
            None: "沿用默认", "allow": "允许访问", "deny": "禁止访问",
        }
        display.update(ro="只读 RO", rw="读写 RW")
        changes.append({
            "field": key, "label": label, "before": display.get(before.get(key), "沿用默认"),
            "after": display[after.get(key)],
        })
    return changes


def sanitize_user(user: dict[str, object]) -> dict[str, object]:
    return {key: value for key, value in user.items() if key not in {"password", "password_hash"}}


def requires_feishu_binding(user: Mapping[str, object]) -> bool:
    exempt = user.get("username") == "hede" and user.get("role_code") == "super_admin"
    return user.get("feishu_bound") is False and not exempt


def can_bind_feishu(user: Mapping[str, object]) -> bool:
    if requires_feishu_binding(user):
        # The mandatory binding dialog is independent of access to account settings.
        return page_access(user, "/account-settings:feishu") != "deny"
    return feature_access(user, "/account-settings", "feishu") != "deny"


def current_user_profile(request: Request, user: dict[str, object]) -> dict[str, object]:
    profile = sanitize_user(user)
    config = feishu_config(getattr(request.app.state, "settings", None))
    if config is not None:
        repository = request.app.state.auth_repository
        if "feishu_bound" not in profile:
            profile.update(repository.feishu_binding_profile(config.app_id, config.tenant_key, int(user["id"])))
        if requires_feishu_binding(profile):
            profile["feishu_binding"] = {"origin": config.origin, "allowed": can_bind_feishu(profile)}
    return profile


USER_STATUS_LABELS = {
    "active": "启用",
    "disabled": "禁用",
}


def user_entity_label(user: Mapping[str, object] | None) -> str:
    if not user:
        return ""
    return str(user.get("username") or user.get("display_name") or user.get("id") or "").strip()


def user_log_payload(user: Mapping[str, object] | None) -> dict[str, object]:
    if not user:
        return {}
    status = str(user.get("status") or "").strip()
    return {
        "username": user.get("username") or "",
        "display_name": user.get("display_name") or "",
        "department_name": user.get("department_name") or user.get("department_code") or "",
        "role_name": user.get("role_name") or user.get("role_code") or "",
        "status": USER_STATUS_LABELS.get(status, status),
    }


def user_has_permission(user: dict[str, object] | None, permission: str | None) -> bool:
    if permission is None:
        return True
    if user is None:
        return False
    permissions = user.get("permissions")
    if not isinstance(permissions, list):
        return False
    return "*" in permissions or permission in permissions


def get_current_user_from_request(request: Request) -> dict[str, object] | None:
    user = getattr(request.state, "current_user", None)
    if user is not None:
        return user
    repository = request.app.state.auth_repository
    token = request.cookies.get(SESSION_COOKIE_NAME)
    config = feishu_config(getattr(request.app.state, "settings", None))
    if config is None:
        return repository.get_user_by_session(token)
    return repository.get_user_by_session(token, feishu_app=(config.app_id, config.tenant_key))


def session_cookie_is_secure(request: Request) -> bool:
    """Use Secure cookies at the public HTTPS proxy while retaining LAN HTTP access."""
    forwarded_proto = request.headers.get("x-forwarded-proto", "")
    if forwarded_proto:
        return forwarded_proto.split(",", 1)[0].strip().lower() == "https"

    origin = request.headers.get("origin", "").strip()
    if origin:
        return urlsplit(origin).scheme.lower() == "https"

    return request.url.scheme.lower() == "https"


def require_permission(request: Request, permission: str) -> dict[str, object]:
    user = get_current_user_from_request(request)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录")
    if not user_has_permission(user, permission):
        raise HTTPException(status_code=403, detail="权限不足")
    return user


def set_session_cookie(response: Response, token: str, *, secure: bool) -> None:
    response.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        httponly=True,
        max_age=SESSION_MAX_AGE_SECONDS,
        samesite="lax",
        secure=secure,
        path="/",
    )


@router.post("/login")
def login(request: Request, response: Response, body: LoginRequest):
    repository = request.app.state.auth_repository
    request.state.audit_login_name = body.username.strip()
    user = repository.authenticate(body.username.strip(), body.password.strip())
    if user is None:
        raise HTTPException(status_code=401, detail="用户名或密码错误")

    session = repository.create_session(
        int(user["id"]), ip_address=request_client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )
    if session is None:
        raise HTTPException(status_code=401, detail="账号已停用")
    token, _expires_at = session
    request.state.audit_actor = user
    set_session_cookie(response, token, secure=session_cookie_is_secure(request))
    return {"user": current_user_profile(request, user), "message": "登录成功"}


@router.post("/register")
def register():
    raise HTTPException(status_code=403, detail="注册功能已关闭，请联系管理员创建账号")


@router.post("/logout")
def logout(request: Request, response: Response):
    repository = request.app.state.auth_repository
    repository.revoke_session(request.cookies.get(SESSION_COOKIE_NAME))
    response.delete_cookie(
        SESSION_COOKIE_NAME,
        path="/",
        secure=session_cookie_is_secure(request),
        httponly=True,
        samesite="lax",
    )
    return {"message": "已退出登录"}


@router.get("/me")
def me(request: Request):
    user = get_current_user_from_request(request)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录")
    return {"user": current_user_profile(request, user)}


@router.post("/me/activity", status_code=204, include_in_schema=False)
def report_activity(request: Request, body: Annotated[PageView | SupplierSearch, Body(discriminator="event")]):
    if not getattr(request.state, "current_user", None):
        raise HTTPException(401, "未登录")
    # Only the typed UI event comes from the client. Never accept an actor or IP here.
    request.state.audit_activity = body.model_dump()
    return Response(status_code=204)


@router.get("/options")
def options(request: Request):
    repository = request.app.state.auth_repository
    return {
        "departments": repository.list_departments(),
        "roles": repository.list_roles(),
        "has_users": repository.has_users(),
    }


def _can_view_purchase_tabs(user: dict[str, object]) -> bool:
    override = page_access(user, "/purchase-orders")
    return override == "allow" or (override is None and user_has_permission(user, "purchase.view"))


def _page_tabs_response(request: Request, user: dict[str, object], paths: list[str]) -> dict[str, object]:
    ids = [int(path.removeprefix(PURCHASE_TAB_PREFIX)) for path in paths if path.startswith(PURCHASE_TAB_PREFIX)]
    if not ids:
        return {"pinned_paths": paths}

    # Resolve titles in one query. Never return summaries after a permission change or deletion.
    details = {}
    if _can_view_purchase_tabs(user):
        for record in request.app.state.inventory_repository.get_records_by_ids(ids):
            if record["document_type"] != PURCHASE_DOCUMENT_TYPE:
                continue
            details[f"{PURCHASE_TAB_PREFIX}{record['id']}"] = {
                "id": record["id"],
                "document_number": record.get("document_number") or str(record["id"]),
                "summary": record.get("summary") or "",
            }
    return {
        "pinned_paths": [path for path in paths if not path.startswith(PURCHASE_TAB_PREFIX) or path in details],
        "purchase_details": [details[path] for path in paths if path in details],
    }


@router.get("/me/page-tabs")
def list_my_page_tabs(request: Request):
    user = get_current_user_from_request(request)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录")
    paths = request.app.state.auth_repository.list_pinned_page_tabs(int(user["id"]))
    return _page_tabs_response(request, user, paths)


@router.put("/me/page-tabs")
def pin_my_page_tab(request: Request, body: PageTabRequest):
    user = get_current_user_from_request(request)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录")
    if body.page_path == "/access-logs":
        _require_access_log_admin(user)
    if body.page_path.startswith(PURCHASE_TAB_PREFIX):
        if not _can_view_purchase_tabs(user):
            raise HTTPException(403, "没有采购单的访问权限")
        record_id = int(body.page_path.removeprefix(PURCHASE_TAB_PREFIX))
        record = request.app.state.inventory_repository.get_record(record_id)
        if not record or record["document_type"] != PURCHASE_DOCUMENT_TYPE:
            raise HTTPException(404, "采购单不存在或已移入回收站")
    paths = request.app.state.auth_repository.pin_page_tab(int(user["id"]), body.page_path)
    return _page_tabs_response(request, user, paths)


@router.delete("/me/page-tabs")
def unpin_my_page_tab(request: Request, body: PageTabRequest):
    user = get_current_user_from_request(request)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录")
    paths = request.app.state.auth_repository.unpin_page_tab(int(user["id"]), body.page_path)
    return _page_tabs_response(request, user, paths)


def _require_access_log_admin(user: dict[str, object]) -> None:
    if (user.get("role_code") != "super_admin" or user.get("status") != "active"
            or not user_has_permission(user, "system.admin")):
        raise HTTPException(403, "仅超级管理员可以查看访问审计日志")


@router.get("/admin/access-logs", include_in_schema=False)
def admin_access_logs(
    request: Request,
    query: str = Query("", max_length=128),
    event_type: Literal["login", "logout", "feishu_start", "feishu_login", "feishu_bind",
                        "page_view", "view", "search", "supplier_search", "write", "export"] | None = None,
    outcome: Literal["success", "failed", "denied", "rate_limited", "skipped"] | None = None,
    date_start: date | None = None,
    date_end: date | None = None,
    page: int = Query(1, ge=1, le=10_000_000),
    page_size: int = Query(50, ge=1, le=100),
    snapshot_id: int | None = Query(None, ge=0, le=2**63 - 1),
    all_dates: bool = False,
    include_summary: bool = True,
):
    user = require_permission(request, "system.admin")
    _require_access_log_admin(user)
    if not include_summary and snapshot_id is None:
        raise HTTPException(400, "复用统计时需要提供日志快照编号")
    if all_dates and (date_start or date_end):
        raise HTTPException(400, "查询全部日期时请清空起止日期")
    if date_start and date_end and date_start > date_end:
        raise HTTPException(400, "开始日期不能晚于结束日期")
    if (date_start and date_start.year < 1970) or "\x00" in query:
        raise HTTPException(400, "日期或搜索内容无效")
    payload = request.app.state.operation_log_repository.list_access_logs(
        query=query.strip(), event_type=event_type, outcome=outcome, date_start=date_start,
        date_end=date_end, page=page, page_size=page_size, snapshot_id=snapshot_id,
        all_dates=all_dates, include_summary=include_summary,
    )
    if not include_summary:
        return payload
    # Resolve historical codes once per page while preserving the original audit fields.
    brands = request.app.state.inventory_repository.list_supplier_brands()
    payload["brand_labels"] = {
        **INVENTORY_BRAND_LABELS,
        LEE_COOPER_BRAND: "Lee Cooper",
        CBANNER_HEJIN_BRAND: "千百度赫锦",
        **{brand["code"]: brand["name"].strip() for brand in brands if (brand.get("name") or "").strip()},
        "all": "全部品牌",
    }
    return payload


@router.get("/admin/users")
def admin_list_users(
    request: Request,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    name_query: str | None = None,
    status: StatusCode | None = None,
):
    require_permission(request, "system.admin")
    repository = request.app.state.auth_repository
    payload = repository.list_users_page(page=page, page_size=page_size, name_query=name_query, status=status)
    settings = getattr(request.app.state, "settings", None)
    app_id = getattr(settings, "feishu_app_id", "")
    tenant = getattr(settings, "feishu_tenant_key", "")
    items = [sanitize_user(user) for user in payload["items"]]
    if app_id and tenant:
        bound_ids = repository.feishu_bound_user_ids(app_id, tenant, [int(user["id"]) for user in items])
        for user in items:
            user["feishu_bound"] = user["id"] in bound_ids
    return {
        **payload,
        **(access_catalog(request) if hasattr(repository, "list_access_groups") else {}),
        "items": items,
    }


@router.post("/admin/users", status_code=201)
def admin_create_user(request: Request, body: AdminUserCreateRequest):
    actor = require_permission(request, "system.admin")
    request.state.current_user = actor
    require_feature(request, "/admin", "create")
    repository = request.app.state.auth_repository

    payload = body.model_dump(exclude={"page_access", "group_ids"})
    if body.group_ids:
        payload["group_ids"] = sorted(set(body.group_ids))
    payload["username"] = body.username.strip()
    payload["display_name"] = body.display_name.strip()
    payload["department_code"] = body.department_code.strip()
    payload["role_code"] = body.role_code.strip()
    if payload["role_code"] == "super_admin" and actor.get("role_code") != "super_admin":
        raise HTTPException(403, "只有超级管理员可以创建超级管理员账号")
    if body.page_access or body.group_ids:
        if body.page_access and actor.get("role_code") != "super_admin":
            raise HTTPException(403, "只有超级管理员可以设置页面权限")
        if payload["role_code"] == "super_admin":
            raise HTTPException(403, "超级管理员拥有全部页面权限")
        validate_page_access_keys(body.page_access)

    if len(str(payload["username"])) < 2:
        raise HTTPException(status_code=400, detail="账号至少需要 2 个字符")
    if any(character.isspace() for character in str(payload["username"])):
        raise HTTPException(status_code=400, detail="账号不能包含空格")
    if not payload["display_name"]:
        raise HTTPException(status_code=400, detail="姓名不能为空")
    if len(body.password) < 8:
        raise HTTPException(status_code=400, detail="密码至少需要 8 个字符")

    departments = {str(item["code"]) for item in repository.list_departments()}
    if payload["department_code"] not in departments:
        raise HTTPException(status_code=400, detail="所选部门不存在")

    role = next(
        (
            item
            for item in repository.list_roles()
            if str(item.get("code") or "") == payload["role_code"]
        ),
        None,
    )
    if role is None:
        raise HTTPException(status_code=400, detail="所选角色不存在")
    role_department = str(role.get("department_code") or "").strip()
    if role_department and role_department != payload["department_code"]:
        raise HTTPException(status_code=400, detail="所选角色不属于该部门")

    try:
        user = repository.create_user(payload, first_user_is_admin=False, page_access=body.page_access)
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="该账号已存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    after_log = user_log_payload(user)
    after_log["password"] = "已设置"
    changes = build_changed_fields({}, after_log, USER_FIELD_LABELS)
    changes.extend(page_access_changes({}, body.page_access))
    changes.extend(membership_changes([], body.group_ids))
    label = user_entity_label(user)
    write_operation_log(
        request,
        module="user",
        action="create",
        entity_type="auth_user",
        entity_id=user.get("id"),
        entity_label=label,
        summary=f"创建用户 {label}",
        changed_fields=changes,
        after_data=after_log,
    )
    return {"item": sanitize_user(user), "message": f"账号 {label} 已创建"}


@router.patch("/admin/users/{user_id}")
def admin_update_user(request: Request, user_id: int, body: AdminUserUpdateRequest):
    actor = require_permission(request, "system.admin")
    request.state.current_user = actor
    require_feature(request, "/admin", "edit")
    repository = request.app.state.auth_repository
    before = repository.get_user(user_id)
    if before is None:
        raise HTTPException(status_code=404, detail="用户不存在")

    payload = body.model_dump(exclude_none=True)
    if actor.get("role_code") != "super_admin" and (
        before.get("role_code") == "super_admin" or str(payload.get("role_code") or "").strip() == "super_admin"
    ):
        raise HTTPException(403, "只有超级管理员可以管理超级管理员账号")
    password_changed = bool(str(payload.get("password") or ""))
    user = repository.update_user(user_id, payload)
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")

    before_log = user_log_payload(before)
    after_log = user_log_payload(user)
    if password_changed:
        before_log["password"] = "未修改"
        after_log["password"] = "已修改"
    changes = build_changed_fields(before_log, after_log, USER_FIELD_LABELS)
    label = user_entity_label(user)
    write_operation_log(
        request,
        module="user",
        action="update",
        entity_type="auth_user",
        entity_id=user_id,
        entity_label=label,
        summary=summarize_changes("编辑用户", label, changes),
        changed_fields=changes,
        before_data=before_log,
        after_data=after_log,
    )
    return {"item": sanitize_user(user), "message": "用户已更新"}


@router.put("/admin/users/{user_id}/page-access")
def admin_update_page_access(request: Request, user_id: int, body: AdminPageAccessRequest):
    actor = require_permission(request, "system.admin")
    request.state.current_user = actor
    if actor.get("role_code") != "super_admin":
        if user_id == actor["id"] or body.group_ids is None or body.settings != body.expected:
            raise HTTPException(403, "只有超级管理员可以修改页面权限")
        require_feature(request, "/admin", "edit")
        target = request.app.state.auth_repository.get_user(user_id)
        if target and user_has_permission(target, "system.admin"):
            raise HTTPException(403, "只有超级管理员可以管理管理员分组")
    validate_page_access_keys(body.settings, body.expected)
    if (body.group_ids is None) != (body.expected_group_ids is None):
        raise HTTPException(400, "请同时提交当前分组和原分组")
    membership = {} if body.group_ids is None else {
        "group_ids": body.group_ids, "expected_group_ids": body.expected_group_ids,
    }
    try:
        result = request.app.state.auth_repository.update_user_page_access(user_id, body.settings, body.expected, **membership)
    except PermissionError as error:
        raise HTTPException(403, str(error)) from error
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    if result is None:
        raise HTTPException(404, "用户不存在")
    before, user = result
    label = user_entity_label(user)
    changes = page_access_changes(before, body.settings)
    changes.extend(membership_changes(body.expected_group_ids or [], body.group_ids or []))
    if changes:
        try:
            write_operation_log(
                request, module="user", action="update", entity_type="auth_user", entity_id=user_id,
                entity_label=label, summary=f"修改 {label} 的页面权限", changed_fields=changes,
            )
        except Exception:
            logging.getLogger(__name__).exception("Could not write user page access audit log")
    return {"item": sanitize_user(user), "message": "页面权限已保存"}


def membership_changes(before, after):
    if set(before) == set(after):
        return []
    return [{"field": "group_ids", "label": "权限分组", "before": sorted(set(before)), "after": sorted(set(after))}]


def access_catalog(request: Request):
    inventory = getattr(request.app.state, "inventory_repository", None)
    brands = inventory.list_supplier_brands() if inventory else []
    colors = color_brand_catalog(
        {b["code"]: b["name"] for b in brands if b.get("product_archive_enabled")},
        getattr(inventory, "list_color_brand_codes", lambda: [])(),
    )
    directories = [
        {"code": str(row["id"]), "name": row["name"], "page": page, "archive": False}
        for page, loader in (("/warehouses", "list_warehouse_brands"),
                             ("/general-customer-shops", "list_general_customer_brands"))
        for row in getattr(inventory, loader, lambda: [])()
    ]
    directories.extend({"code": code, "name": label, "page": "/color-barcodes", "archive": False}
                       for code, label in colors.items())
    return {
        "access_groups": request.app.state.auth_repository.list_access_groups(),
        "access_brands": [{"code": brand["code"], "name": brand["name"],
                           "archive": bool(brand.get("product_archive_enabled"))} for brand in brands] + directories,
    }


class AccessGroupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=50)
    settings: PageAccessSettings
    version: int | None = Field(default=None, gt=0)


def group_admin(request):
    actor = require_permission(request, "system.admin")
    if actor.get("role_code") != "super_admin":
        raise HTTPException(403, "只有超级管理员可以定义分组权限")
    request.state.current_user = actor
    return request.app.state.auth_repository


@router.get("/admin/access-groups")
def list_groups(request: Request):
    require_permission(request, "system.admin")
    return {"items": request.app.state.auth_repository.list_access_groups()}


@router.post("/admin/access-groups", status_code=201)
@router.put("/admin/access-groups/{group_id}")
def save_group(request: Request, body: AccessGroupRequest, group_id: int | None = None):
    repository = group_admin(request)
    validate_page_access_keys(body.settings)
    if request.method == "POST" and group_id is not None:
        raise HTTPException(400, "创建分组时不能指定编号")
    try:
        before, item = repository.save_access_group(body.name, body.settings, group_id=group_id, version=body.version)
    except IntegrityError as exc:
        raise HTTPException(409, "分组名称已存在") from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    changes = page_access_changes(before.get("settings", {}), body.settings)
    if before.get("name") != body.name:
        changes.append({"field": "name", "label": "分组名称", "before": before.get("name"), "after": body.name})
    write_operation_log(
        request, module="user", action="update" if before else "create", entity_type="auth_access_group",
        entity_id=item["id"], entity_label=body.name, summary=f"保存权限分组 {body.name}", changed_fields=changes,
    )
    return {"item": item}


@router.delete("/admin/access-groups/{group_id}")
def delete_group(request: Request, group_id: int, version: int = Query(gt=0)):
    repository = group_admin(request)
    try:
        item = repository.delete_access_group(group_id, version)
    except (ValueError, IntegrityError) as exc:
        raise HTTPException(409, str(exc) if isinstance(exc, ValueError) else "分组仍有成员") from exc
    write_operation_log(request, module="user", action="delete", entity_type="auth_access_group",
                        entity_id=group_id, entity_label=item["name"], summary=f"删除权限分组 {item['name']}")
    return {"message": "分组已删除"}
