from __future__ import annotations

import re

from fastapi import Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from api.product_image_auth import authorize_product_image_token
from api.page_access import (
    FEATURE_LABELS, INVENTORY_DOCUMENT_PAGES, PAGE_DEPARTMENTS, PAGE_LABELS, api_feature, api_feature_override, api_page, feature_access,
    inventory_history_action, is_inventory_detail_query, is_page_data_read, is_shared_page_read, page_access,
)
from api.supplier_review_permissions import may_review_supplier_changes
from api.routes.auth import get_current_user_from_request, requires_feishu_binding, user_has_permission
from api.routes.feishu_offboarding import FEISHU_EVENTS_PATH
from jinbankuai.access_catalog import PREFIX as JINBANKUAI_PREFIX


PUBLIC_PATHS = (
    "/auth/login",
    "/auth/register",
    "/auth/options",
    "/auth/feishu/status",
    "/auth/feishu/start",
    "/auth/feishu/callback",
    "/public/docs",
    "/public/openapi.json",
    "/public/redoc",
)

INVENTORY_REFERENCE_READS = {
    "/inventory/brands", "/inventory/detail-lookup", "/inventory/detail-candidates",
    "/inventory/account-subjects", "/inventory/general-customer-brands",
    "/inventory/general-customer-shops", "/inventory/general-customer-units",
    "/warehouses", "/warehouse-brands",
}


def required_permission_for_request(
    method: str, path: str, *, export_mode: str | None = None
) -> str | tuple[str, ...] | None:
    if path.startswith("/auth/admin"):
        return "system.admin"
    if path.startswith("/auth/"):
        return None
    if path == "/purchase-order-details/export":
        return "purchase.export"
    if path == "/purchase-order-details" or path.startswith("/purchase-order-details/"):
        return "purchase.view"
    if path in {"/inventory-reports/sales-details/export", "/inventory-reports/purchase-inbound-details/export"}:
        return "inventory.export"
    if path.startswith("/operation-logs"):
        return ("system.admin", "product.view", "fine_table.view", "inventory.view", "purchase.view")
    if path.startswith("/product-copywriting"):
        return "product.view"
    if path == "/stock-alerts/tasks" or path.startswith("/stock-alerts/tasks/"):
        # Task routes enforce assignment rights and owner-only updates themselves.
        return "product.view"
    if path == "/stock-alerts/planning/clearance-week/recovery":
        # The route grants the narrow financial confirmation action by department.
        return "product.view"
    if path == "/stock-alerts" or path.startswith("/stock-alerts/"):
        return "product.view" if method in {"GET", "HEAD"} else "product.manage"
    if path == "/products/barcodes/export":
        return "product.export"
    if path == "/products/selection/export":
        if method == "POST" and export_mode == "price":
            return ("product.export", "product.price_export")
        return "product.export"
    if path.startswith("/products"):
        if method == "PUT" and re.fullmatch(r"/products/[^/]+/[0-9]+", path):
            return ("product.manage", "product.edit")
        return "product.view" if method == "GET" else "product.manage"
    if path == "/export":
        if method in {"GET", "HEAD"} and export_mode == "price":
            return ("product.export", "product.price_export")
        return "product.export"
    if path == "/import/template":
        return "product.import"
    if path == "/import":
        return "product.import"
    if path.startswith("/images/refresh-product-images"):
        return "product.manage"
    if path.startswith("/images"):
        return "product.view"
    if path.startswith("/size-groups"):
        return None
    if path.startswith("/fine-table"):
        return "fine_table.export" if path in {"/fine-table/export-log", "/fine-table/export-access"} else "fine_table.view"
    if path.startswith("/supplier-brands"):
        return "inventory.view" if method == "GET" else "inventory.manage"
    if path == "/suppliers/change-requests" or path.startswith("/suppliers/change-requests/"):
        return ("supplier.manage", "inventory.manage")
    if path.startswith("/suppliers"):
        if method == "GET":
            return "inventory.view"
        if method == "POST":
            return ("supplier.create", "inventory.manage")
        return ("supplier.manage", "inventory.manage")
    if re.fullmatch(r"/warehouses/[0-9]+/inventory/export", path):
        return "inventory.export"
    if path.startswith("/warehouses"):
        return "inventory.view" if method == "GET" else "inventory.manage"
    if path.startswith("/purchase-print-template") or path.startswith("/purchase-print-templates"):
        return ("purchase.view", "inventory.view")
    if path == "/inventory/supplier-ledger/export":
        return "inventory.export"
    if path.startswith("/inventory/export"):
        return ("inventory.export", "purchase.export")
    if path.startswith("/inventory/import") or "import" in path:
        return ("inventory.manage", "purchase.import", "purchase.manage")
    if is_inventory_detail_query(method, path):
        return "inventory.view"
    if path.startswith("/inventory"):
        return "inventory.view" if method == "GET" else ("inventory.manage", "purchase.manage")
    return None


async def auth_middleware(request: Request, call_next):
    token_response = await authorize_product_image_token(request, call_next)
    if token_response is not None:
        return token_response

    if request.method == "OPTIONS":
        return await call_next(request)

    path = request.url.path
    if request.method == "POST" and path == FEISHU_EVENTS_PATH:
        return await call_next(request)
    if any(path == public or path.startswith(public + "/") for public in PUBLIC_PATHS):
        return await call_next(request)
    export_mode = None
    if path in {"/export", "/products/selection/export"} and request.scope.get("query_string"):
        if len(request.query_params.getlist("mode")) > 1:
            return JSONResponse({"detail": "导出模式只能指定一次"}, status_code=400)
        export_mode = request.query_params.get("mode")

    repository = getattr(request.app.state, "auth_repository", None)
    if repository is None:
        return await call_next(request)

    user = await run_in_threadpool(get_current_user_from_request, request)
    if user is None:
        if not await run_in_threadpool(repository.has_users):
            return await call_next(request)
        return JSONResponse({"detail": "未登录"}, status_code=401)

    # Keep the authenticated identity even for a subsequent permission denial.
    request.state.audit_actor = user
    if requires_feishu_binding(user) and (request.method, path) not in {("GET", "/auth/me"), ("POST", "/auth/logout")}:
        return JSONResponse(
            {"detail": "请先绑定飞书后再使用中台功能", "code": "feishu_binding_required"},
            status_code=403, headers={"Cache-Control": "no-store"},
        )

    if path.startswith(JINBANKUAI_PREFIX + "/"):
        origin = request.headers.get("origin")
        settings = request.app.state.settings
        allowed_origins = getattr(settings, "frontend_origins", (settings.frontend_origin,))
        if request.method in {"POST", "PUT", "PATCH", "DELETE"} and origin and origin not in allowed_origins:
            return JSONResponse({"detail": "请从赫德站内发起办理"}, status_code=403)
        request.state.current_user = user
        response = await call_next(request)
        response.headers["Cache-Control"] = "private, no-store"
        response.headers.add_vary_header("Cookie")
        return response

    page = api_page(request) if user.get("page_access") else None
    override = page_access(user, page) if page else None
    read_request = request.method in {"GET", "HEAD"} or is_inventory_detail_query(request.method, path)
    if page == "/admin" and not user_has_permission(user, "system.admin"):
        return JSONResponse({"detail": "权限不足"}, status_code=403)
    if page and (user.get("page_levels") or {}).get(page) == "ro" and not read_request:
        return JSONResponse({"detail": f"{PAGE_LABELS[page]}仅允许查看"}, status_code=403)
    if page and override == "deny" and not is_shared_page_read(request):
        return JSONResponse({"detail": f"没有{PAGE_LABELS[page]}的访问权限"}, status_code=403)
    if page and (action := api_feature(request, page)):
        decision = api_feature_override(user, page, action)
        if decision == "deny":
            return JSONResponse({"detail": f"没有{FEATURE_LABELS[f'{page}:{action}']}权限"}, status_code=403)
        if decision == "allow":
            request.state.current_user = user
            return await call_next(request)
    if path == "/stock-alerts/options" and request.method in {"GET", "HEAD"}:
        if any(key.startswith("/stock-alerts/") and ":" not in key and value == "allow"
               for key, value in (user.get("page_access") or {}).items()):
            request.state.current_user = user
            return await call_next(request)
    history_action = inventory_history_action(request) if user.get("page_access") else None
    history_decision = feature_access(user, "/inventory", history_action) if history_action else None
    if page == "/inventory" and history_decision == "deny":
        label = FEATURE_LABELS[f"/inventory:{history_action}"]
        return JSONResponse({"detail": f"没有{label}权限"}, status_code=403)
    if path == "/suppliers/change-requests" or path.startswith("/suppliers/change-requests/"):
        if may_review_supplier_changes(user):
            request.state.current_user = user
            return await call_next(request)
    if page == "/inventory" and history_decision == "allow":
        request.state.current_user = user
        return await call_next(request)
    if page and override == "allow" and is_page_data_read(request):
        allowed_departments = PAGE_DEPARTMENTS.get(page)
        if allowed_departments is None or user.get("department_code") in allowed_departments:
            request.state.current_user = user
            return await call_next(request)
    if page == "/inventory" and override == "allow" and not read_request:
        if not user_has_permission(user, "inventory.manage"):
            return JSONResponse({"detail": "没有经营历程编辑权限"}, status_code=403)
    if page == "/product-goods" and override == "allow" and request.method not in {"GET", "HEAD"}:
        permission = "product.export" if path == "/product-goods/export-log" else "product.manage"
        if not user_has_permission(user, permission):
            return JSONResponse({"detail": "权限不足"}, status_code=403)

    if path.startswith("/product-goods") or path.startswith("/factory-channel-dashboard"):
        role_code = str(user.get("role_code") or "").strip()
        department_code = str(user.get("department_code") or "").strip()
        if role_code != "super_admin" and department_code not in {"商品部", "开发部", "运营部", "财务部"}:
            return JSONResponse({"detail": "商品货品表及渠道看板仅限商品部、运营部、开发部、财务部和超级管理员访问"}, status_code=403)
        request.state.current_user = user
        return await call_next(request)

    if path.startswith("/scheduled-tasks"):
        role_code = str(user.get("role_code") or "").strip()
        department_code = str(user.get("department_code") or "").strip()
        if role_code != "super_admin" and department_code != "开发部":
            return JSONResponse(
                {"detail": "定时任务执行情况仅限开发部和超级管理员查看"},
                status_code=403,
            )
        request.state.current_user = user
        return await call_next(request)

    if path.startswith("/color-barcodes"):
        role_code = str(user.get("role_code") or "").strip()
        department_code = str(user.get("department_code") or "").strip()
        if role_code != "super_admin" and department_code not in {"商品部", "开发部", "财务部"}:
            return JSONResponse({"detail": "颜色管理仅限商品部、开发部、财务部和超级管理员访问"}, status_code=403)
        request.state.current_user = user
        return await call_next(request)

    if path.startswith("/product-auxiliary-attributes"):
        role_code = str(user.get("role_code") or "").strip()
        department_code = str(user.get("department_code") or "").strip()
        if role_code != "super_admin" and department_code not in {"商品部", "开发部", "财务部"}:
            return JSONResponse({"detail": "辅助属性管理仅限商品部、开发部、财务部和超级管理员访问"}, status_code=403)
        request.state.current_user = user
        return await call_next(request)

    if path.startswith("/product-tags"):
        role_code = str(user.get("role_code") or "").strip()
        department_code = str(user.get("department_code") or "").strip()
        if role_code != "super_admin" and department_code not in {"开发部", "财务部"}:
            return JSONResponse({"detail": "商品标签管理仅限开发部、财务部和超级管理员访问"}, status_code=403)
        request.state.current_user = user
        return await call_next(request)

    if path.startswith("/size-groups"):
        role_code = str(user.get("role_code") or "").strip()
        department_code = str(user.get("department_code") or "").strip()
        if request.method == "GET" and path == "/size-groups/options":
            allowed = any(
                user_has_permission(user, permission)
                for permission in ("product.view", "purchase.view", "inventory.view")
            )
            if not allowed:
                return JSONResponse({"detail": "权限不足"}, status_code=403)
            request.state.current_user = user
            return await call_next(request)
        if role_code != "super_admin" and department_code not in {"商品部", "开发部", "财务部"}:
            return JSONResponse({"detail": "尺码组管理仅限商品部、开发部、财务部和超级管理员访问"}, status_code=403)
        request.state.current_user = user
        return await call_next(request)

    permission = required_permission_for_request(
        request.method, path, export_mode=export_mode
    )
    if path in {"/fine-table", "/fine-table/snapshots/by-date"} and request.query_params.get("purpose") == "export":
        permission = "fine_table.export"
    if isinstance(permission, tuple):
        allowed = any(user_has_permission(user, item) for item in permission)
    else:
        allowed = user_has_permission(user, permission)
    if not allowed and path.startswith("/inventory/export"):
        allowed = any(feature_access(user, item, "export") == "allow" for item in INVENTORY_DOCUMENT_PAGES)
    if not allowed and path == "/inventory/selection-ids":
        allowed = any(feature_access(user, item, action) == "allow" for item in INVENTORY_DOCUMENT_PAGES for action in ("export", "delete"))
    if not allowed and path == "/products/selection-ids":
        allowed = any(feature_access(user, "/products", action) == "allow" for action in ("export", "price_export", "delete"))
    if not allowed and path == "/stock-alerts/rules" and request.method == "PUT":
        allowed = any(feature_access(user, item, "rules") == "allow" for item in ("/stock-alerts/new-products", "/stock-alerts/slow-sales"))
    if not allowed and request.method in {"GET", "HEAD"} and page_access(user, "/inventory") == "allow":
        allowed = path in INVENTORY_REFERENCE_READS or (path == "/suppliers" and is_shared_page_read(request))
    if not allowed and page is None and (
        history_decision == "allow" or (history_action and feature_access(user, "/purchase-orders", history_action) == "allow")
    ):
        # Shared document handlers also authorize against the actual document type.
        allowed = True
    if not allowed and read_request and (
        path in {"/inventory", "/inventory/recycle-bin"}
        or re.fullmatch(r"/inventory/[0-9]+(?:/details(?:/(?:query|(?:unit-price|product-code)-options))?)?", path)
    ):
        allowed = any(page_access(user, item) == "allow" for item in INVENTORY_DOCUMENT_PAGES)
    if not allowed:
        return JSONResponse({"detail": "权限不足"}, status_code=403)

    if (
        user_has_permission(user, "inventory.history_readonly")
        and "*" not in user["permissions"]
        and path.startswith("/inventory/")
        and (
            path == "/inventory/import"
            or path.startswith(("/inventory/import-template", "/inventory/import-jst-stock"))
            or (request.method not in {"GET", "HEAD"} and (
                path in {"/inventory/batch-update-costs", "/inventory/auto-fill-purchase-prices"}
                or path.startswith(("/inventory/account-subjects", "/inventory/general-customer-"))
            ))
        )
        and history_decision != "allow"
    ):
        return JSONResponse({"detail": "经营历程仅允许查看和导出"}, status_code=403)

    request.state.current_user = user
    return await call_next(request)
