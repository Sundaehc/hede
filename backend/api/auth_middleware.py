from __future__ import annotations

import re

from fastapi import Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from api.product_image_auth import authorize_product_image_token
from api.routes.auth import get_current_user_from_request, user_has_permission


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
        return "fine_table.export" if "export" in path and method != "GET" else "fine_table.view"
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
    if any(path == public or path.startswith(public + "/") for public in PUBLIC_PATHS):
        return await call_next(request)

    repository = getattr(request.app.state, "auth_repository", None)
    if repository is None:
        return await call_next(request)

    user = await run_in_threadpool(get_current_user_from_request, request)
    if user is None:
        if not await run_in_threadpool(repository.has_users):
            return await call_next(request)
        return JSONResponse({"detail": "未登录"}, status_code=401)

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
        request.method, path, export_mode=request.query_params.get("mode")
    )
    if isinstance(permission, tuple):
        allowed = any(user_has_permission(user, item) for item in permission)
    else:
        allowed = user_has_permission(user, permission)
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
                path == "/inventory/batch-update-costs"
                or path.startswith(("/inventory/account-subjects", "/inventory/general-customer-"))
            ))
        )
    ):
        return JSONResponse({"detail": "经营历程仅允许查看和导出"}, status_code=403)

    request.state.current_user = user
    return await call_next(request)
