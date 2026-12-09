from __future__ import annotations

from datetime import date
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request

from api.operation_log_utils import localize_mcp_token_log_item
from api.page_access import LOG_PAGES, feature_access, require_feature
from api.routes.auth import get_current_user_from_request, require_permission
from api.product_cost_access import redact_product_cost_log_item, user_can_view_product_cost
from storage.inventory_price_log_details import enrich_legacy_purchase_price_logs


router = APIRouter(prefix="/operation-logs")


MODULE_PERMISSIONS = {
    "product": "product.view",
    "size_group": "product.view",
    "color_barcode": "product.view",
    "product_auxiliary_attribute": "product.view",
    "product_tag": "product.view",
    "product_goods": "product.view",
    "fine_table": "fine_table.view",
    "inventory": "inventory.view",
    "purchase": "purchase.view",
    "purchase_order_detail": "purchase.view",
    "purchase_inbound_detail": "inventory.view",
    "sales_detail": "inventory.view",
    "supplier": "inventory.view",
    "supplier_brand": "inventory.view",
    "warehouse": "inventory.view",
    "account_subject": "inventory.view",
    "general_customer": "inventory.view",
    "user": "system.admin",
}


@router.get("")
def list_operation_logs(
    request: Request,
    module: str = Query(...),
    query: str | None = None,
    page: int = 1,
    page_size: int = 20,
    document_date_start: date | None = None,
    document_date_end: date | None = None,
    warehouse: list[str] | None = Query(default=None),
    time_sort: Literal["asc", "desc"] = "desc",
):
    permission = MODULE_PERMISSIONS.get(module)
    if permission is None:
        raise HTTPException(status_code=400, detail="日志模块无效")
    page_path = LOG_PAGES[module]
    user = get_current_user_from_request(request)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录")
    request.state.current_user = user
    require_feature(request, page_path, "logs")
    if feature_access(user, page_path, "logs") != "allow":
        user = require_permission(request, permission)
    if module == "product_tag":
        role_code = str(user.get("role_code") or "").strip()
        department_code = str(user.get("department_code") or "").strip()
        if role_code != "super_admin" and department_code not in {"开发部", "财务部"}:
            raise HTTPException(status_code=403, detail="商品标签操作日志仅限开发部、财务部和超级管理员查看")
    elif module in {"size_group", "color_barcode", "product_auxiliary_attribute"}:
        role_code = str(user.get("role_code") or "").strip()
        department_code = str(user.get("department_code") or "").strip()
        if role_code != "super_admin" and department_code not in {"商品部", "开发部", "财务部"}:
            module_label = {
                "size_group": "尺码组管理",
                "color_barcode": "颜色管理",
                "product_auxiliary_attribute": "辅助属性管理",
            }[module]
            raise HTTPException(status_code=403, detail=f"{module_label}操作日志仅限商品部、开发部、财务部和超级管理员查看")
    page = max(1, page)
    page_size = min(max(1, page_size), 100)
    filters = {}
    if module == "inventory":
        if document_date_start and document_date_end and document_date_start > document_date_end:
            raise HTTPException(status_code=400, detail="单据开始日期不能晚于结束日期")
        warehouses = list(dict.fromkeys(name.strip() for name in warehouse or [] if name.strip()))
        if any(len(name) > 200 for name in warehouses):
            raise HTTPException(status_code=400, detail="仓库名称长度不能超过 200 个字符")
        filters = {
            "document_date_start": document_date_start,
            "document_date_end": document_date_end,
            "warehouses": warehouses,
            "time_sort": time_sort,
        }
    repository = request.app.state.operation_log_repository
    result = repository.list_logs(
        module=module,
        query=query,
        page=page,
        page_size=page_size,
        exclude_super_admin_logs=str(user.get("role_code") or "") != "super_admin",
        **filters,
    )
    if module == "product" and not user_can_view_product_cost(user):
        result["items"] = [redact_product_cost_log_item(item) for item in result["items"]]
    elif module == "user":
        result["items"] = [localize_mcp_token_log_item(item) for item in result["items"]]
    elif module == "inventory":
        enrich_legacy_purchase_price_logs(repository, result["items"])
    return result
