"""Account-specific page access layered on top of existing business permissions."""
import re
from collections.abc import Mapping

from fastapi import HTTPException, Request

from api.feature_catalog import PAGE_FEATURES
from domain.inventory_sources import normalize_document_type
from jinbankuai.access_catalog import MANAGE as JINBANKUAI_MANAGE, PAGE_LABELS as JINBANKUAI_PAGES


PAGE_LABELS = {
    **JINBANKUAI_PAGES,
    "/products": "商品信息档案",
    "/fine-table": "商品精细表",
    "/product-goods": "商品货品表",
    "/factory-channel-dashboard": "工厂渠道看板",
    "/purchase-orders": "采购单管理",
    "/purchase-order-details": "采购明细",
    "/inventory": "经营历程",
    "/inventory-purchase-details": "商品进货明细",
    "/inventory-sales-details": "商品销售明细",
    "/suppliers": "供应商管理",
    "/supplier-brands": "品牌管理",
    "/warehouses": "仓库管理",
    "/general-customer-shops": "一般客户",
    "/account-subjects": "科目管理",
    "/stock-alerts/overview": "库存经营总览",
    "/stock-alerts/seasonal-analysis": "季度新品分析",
    "/stock-alerts/new-product-stocking": "新品提前备货分析",
    "/stock-alerts/new-products": "新品零动销预警",
    "/stock-alerts/slow-sales": "低售罄、滞销预警",
    "/stock-alerts/replenishment": "补货建议",
    "/stock-alerts/tasks": "预警待办",
    "/size-groups": "尺码组管理",
    "/color-barcodes": "颜色管理",
    "/auxiliary-attributes": "辅助属性管理",
    "/product-tags": "商品标签",
    "/scheduled-tasks": "定时任务",
    "/admin": "用户管理",
    "/account-settings": "个人设置",
}

HISTORY_FEATURES = ("export", "create", "edit", "delete", "import")
PURCHASE_FEATURES = (*HISTORY_FEATURES, "print", "print_template", "requirements")
PAGE_VIEW_PERMISSIONS = {
    "/products": "product.view", "/product-goods": "product.view", "/factory-channel-dashboard": "product.view",
    "/fine-table": "fine_table.view", "/purchase-orders": "purchase.view", "/purchase-order-details": "purchase.view",
    "/admin": "system.admin",
}

# Read actions on these pages still require the existing department checks.
PAGE_DEPARTMENTS = {
    "/product-goods": {"商品部", "开发部", "运营部", "财务部"},
    "/factory-channel-dashboard": {"商品部", "开发部", "运营部", "财务部"},
    "/size-groups": {"商品部", "开发部", "财务部"},
    "/color-barcodes": {"商品部", "开发部", "财务部"},
    "/auxiliary-attributes": {"商品部", "开发部", "财务部"},
    "/product-tags": {"开发部", "财务部"},
    "/scheduled-tasks": {"开发部"},
}

PAGE_API_PREFIXES = (
    ("/product-goods/factory-channel-dashboard", "/factory-channel-dashboard"),
    ("/factory-channel-dashboard", "/factory-channel-dashboard"),
    ("/product-goods", "/product-goods"),
    ("/products", "/products"),
    ("/images/refresh-product-images", "/products"),
    ("/product-copywriting", "/products"),
    ("/fine-table", "/fine-table"),
    ("/purchase-order-details", "/purchase-order-details"),
    ("/purchase-print-template", "/purchase-orders"),
    ("/purchase-print-templates", "/purchase-orders"),
    ("/inventory/import-purchase", "/purchase-orders"),
    ("/inventory/purchase-order-requirements", "/purchase-orders"),
    ("/inventory-reports/purchase-inbound-details", "/inventory-purchase-details"),
    ("/inventory-reports/sales-details", "/inventory-sales-details"),
    ("/suppliers", "/suppliers"),
    ("/supplier-brands", "/supplier-brands"),
    ("/warehouses", "/warehouses"),
    ("/warehouse-brands", "/warehouses"),
    ("/inventory/general-customer-", "/general-customer-shops"),
    ("/inventory/counterparty-ledger", "/general-customer-shops"),
    ("/inventory/supplier-ledger", "/suppliers"),
    ("/inventory/account-subjects", "/account-subjects"),
    ("/stock-alerts/planning", "/stock-alerts/overview"),
    ("/stock-alerts/overview", "/stock-alerts/overview"),
    ("/stock-alerts/seasonal-analysis", "/stock-alerts/seasonal-analysis"),
    ("/stock-alerts/new-product-stocking", "/stock-alerts/new-product-stocking"),
    ("/stock-alerts/replenishment", "/stock-alerts/replenishment"),
    ("/stock-alerts/tasks", "/stock-alerts/tasks"),
    ("/size-groups", "/size-groups"),
    ("/color-barcodes", "/color-barcodes"),
    ("/product-auxiliary-attributes", "/auxiliary-attributes"),
    ("/product-tags", "/product-tags"),
    ("/scheduled-tasks", "/scheduled-tasks"),
    ("/auth/admin/users", "/admin"),
)

SHARED_READS = {
    "/products/brands", "/products/color-barcodes", "/products/auxiliary-options",
    "/size-groups/options", "/warehouses", "/warehouse-brands", "/supplier-brands", "/inventory/account-subjects",
    "/inventory/general-customer-shops", "/inventory/general-customer-brands",
    "/inventory/general-customer-units", "/stock-alerts/tasks/reminders",
}

LOG_PAGES = {
    "product": "/products", "fine_table": "/fine-table", "product_goods": "/product-goods",
    "purchase": "/purchase-orders", "purchase_order_detail": "/purchase-order-details",
    "inventory": "/inventory", "purchase_inbound_detail": "/inventory-purchase-details",
    "sales_detail": "/inventory-sales-details", "supplier": "/suppliers", "supplier_brand": "/supplier-brands",
    "warehouse": "/warehouses", "general_customer": "/general-customer-shops", "account_subject": "/account-subjects",
    "size_group": "/size-groups", "color_barcode": "/color-barcodes",
    "product_auxiliary_attribute": "/auxiliary-attributes", "product_tag": "/product-tags",
    "user": "/admin",
}

FEATURE_LABELS = {
    f"{page}:{action}": f"{PAGE_LABELS[page]} · {label}"
    for page, actions in PAGE_FEATURES.items()
    for action, label in actions.items()
}
FEATURE_LABELS.update({f"{page}:logs": f"{PAGE_LABELS[page]} · 查看操作日志" for page in LOG_PAGES.values()})
ACCESS_LABELS = {**PAGE_LABELS, **FEATURE_LABELS}


def page_view_permission(page: str) -> str | None:
    """None means any signed-in account may view the page unless explicitly denied."""
    if page in JINBANKUAI_PAGES:
        return JINBANKUAI_MANAGE if page.rsplit("/", 1)[-1] in {"flow-settings", "operation-logs", "purchase-requests"} else None
    if page.startswith("/stock-alerts/") or page in PAGE_DEPARTMENTS:
        return "product.view"
    return PAGE_VIEW_PERMISSIONS.get(page, "inventory.view")

def page_access(user: Mapping[str, object] | None, page: str) -> str | None:
    if not user or user.get("role_code") == "super_admin":
        return None
    settings = user.get("page_access")
    value = settings.get(page) if isinstance(settings, Mapping) else None
    return value if value in ("allow", "deny") else None


def require_page_access(request: Request, page: str) -> None:
    if page_access(getattr(request.state, "current_user", None), page) == "deny":
        raise HTTPException(403, f"没有{PAGE_LABELS[page]}的访问权限")


def feature_access(user: Mapping[str, object] | None, page: str, action: str) -> str | None:
    page_override = page_access(user, page)
    if page_override == "deny":
        return "deny"
    override = page_access(user, f"{page}:{action}")
    if override == "allow":
        permissions = (user or {}).get("permissions") or ()
        if page in PAGE_DEPARTMENTS and (user or {}).get("department_code") not in PAGE_DEPARTMENTS[page]:
            return "deny"
        if page == "/admin" and not {"*", "system.admin"}.intersection(permissions):
            return "deny"
        required = page_view_permission(page)
        if required and page not in PAGE_DEPARTMENTS and page != "/account-settings" and page_override != "allow" and not {"*", required}.intersection(permissions):
            return "deny"
    return override


def require_feature(request: Request, page: str, action: str) -> None:
    if feature_access(getattr(request.state, "current_user", None), page, action) == "deny":
        raise HTTPException(403, f"没有{FEATURE_LABELS[f'{page}:{action}']}权限")


def has_history_feature_settings(user: Mapping[str, object] | None) -> bool:
    return any(page_access(user, f"/inventory:{action}") for action in HISTORY_FEATURES)


def has_purchase_feature_settings(user: Mapping[str, object] | None) -> bool:
    return any(page_access(user, f"/purchase-orders:{action}") for action in PURCHASE_FEATURES)


def inventory_history_action(request: Request) -> str | None:
    method, path = request.method, request.url.path
    if path == "/inventory" and method == "POST":
        return "create"
    if path in {"/inventory/batch-restore", "/inventory/batch-delete", "/inventory/recycle-bin/batch-delete"}:
        return "delete"
    if path in {"/inventory/auto-fill-purchase-prices", "/inventory/batch-update-costs", "/inventory/cost-update-document-options"}:
        return "edit"
    if path in {"/inventory/import", "/inventory/import-purchase"} or path.startswith("/inventory/import-template"):
        return "import"
    match = re.fullmatch(r"/inventory/[0-9]+(?:/(.*))?", path)
    if not match:
        return None
    segment = match.group(1)
    if segment == "details/import-replace":
        return "import"
    if segment == "print-labels":
        return "print"
    if method == "DELETE" or segment in {"restore", "details/batch-delete"}:
        return "delete"
    if method == "PUT" or (segment and segment.endswith("/archive-price-options")):
        return "edit"
    if method == "POST" and segment == "details":
        return "create"
    return None


PURCHASE_DOCUMENT_TYPE = "进货订单"
INVENTORY_DOCUMENT_PAGES = ("/inventory", "/purchase-orders")


def inventory_document_page(record: Mapping[str, object]) -> str:
    return "/purchase-orders" if normalize_document_type(record.get("document_type")) == PURCHASE_DOCUMENT_TYPE else "/inventory"


def require_inventory_document_access(
    request: Request, record: Mapping[str, object] | None, *, action: str | None = None,
) -> None:
    if record is None:
        return
    page = inventory_document_page(record)
    user = getattr(request.state, "current_user", None) or {}
    override = page_access(user, page)
    require_page_access(request, page)
    permissions = user.get("permissions") or ()
    history_settings = has_history_feature_settings(user)
    purchase_settings = has_purchase_feature_settings(user)
    if action and f"{page}:{action}" in FEATURE_LABELS:
        decision = feature_access(user, page, action)
        if decision == "deny":
            raise HTTPException(403, f"没有{FEATURE_LABELS[f'{page}:{action}']}权限")
        if decision == "allow":
            return
    if page == "/inventory":
        if override is None and (history_settings or purchase_settings) and not {"*", "inventory.view"}.intersection(permissions):
            raise HTTPException(403, "没有经营历程的访问权限")
        if action and (history_settings or purchase_settings):
            if not {"*", "inventory.manage"}.intersection(permissions):
                raise HTTPException(403, "没有经营历程操作权限")
    elif history_settings or purchase_settings or page_access(user, "/inventory") == "allow":
        if action is None and override != "allow" and not {"*", "inventory.view", "purchase.view"}.intersection(permissions):
            raise HTTPException(403, "没有采购单的访问权限")
        allowed = {"*", "inventory.manage", "purchase.manage"}.intersection(permissions)
        if action in {"create", "edit", "delete", "import"} and not allowed and not (action == "import" and "purchase.import" in permissions):
            raise HTTPException(403, "没有采购单操作权限")
    if override is None or (action in {None, "print"} and getattr(request, "method", None) in {"GET", "HEAD"}):
        return
    allowed = "*" in permissions or "inventory.manage" in permissions or (
        page == "/purchase-orders" and (
            "purchase.manage" in permissions or (action == "import" and "purchase.import" in permissions)
        )
    )
    if not allowed:
        raise HTTPException(403, f"权限不足，无法操作{PAGE_LABELS[page]}单据")


def restrict_inventory_filters(
    user: Mapping[str, object] | None, filters: dict, *, exporting: bool = False, enforce_scope: bool = False,
) -> dict:
    user = user or {}
    feature_settings = has_history_feature_settings(user) or has_purchase_feature_settings(user)
    if not enforce_scope and not feature_settings and not any(page_access(user, page) for page in INVENTORY_DOCUMENT_PAGES):
        return filters
    permissions = user.get("permissions") or ()
    def allowed(page: str, permission: str) -> bool:
        override = page_access(user, page)
        if override == "deny":
            return False
        if exporting and feature_settings:
            decision = feature_access(user, page, "export")
            if decision is not None:
                return decision == "allow"
        return "*" in permissions or permission in permissions or (not exporting and override == "allow")

    history = allowed("/inventory", "inventory.export" if exporting else "inventory.view")
    purchase = allowed("/purchase-orders", "purchase.export" if exporting else "purchase.view")
    if not exporting and "inventory.view" in permissions and page_access(user, "/purchase-orders") != "deny":
        purchase = True
    exact_type = filters.get("document_type")
    types = filters.get("document_types") or ([exact_type] if exact_type else [])
    excluded = filters.get("exclude_document_type")
    wants_purchase = excluded != PURCHASE_DOCUMENT_TYPE and (not types or PURCHASE_DOCUMENT_TYPE in types)
    wants_history = not types or any(kind not in {excluded, PURCHASE_DOCUMENT_TYPE} for kind in types)
    if not ((wants_history and history) or (wants_purchase and purchase)):
        raise HTTPException(403, "没有相应单据的权限")
    if not history:
        restricted = {**filters, "document_type": PURCHASE_DOCUMENT_TYPE}
        if "document_types" in restricted:
            restricted["document_types"] = [PURCHASE_DOCUMENT_TYPE] if filters["document_types"] else []
        return restricted
    if not purchase and wants_purchase:
        return {**filters, "exclude_document_type": PURCHASE_DOCUMENT_TYPE}
    return filters


def api_page(request: Request) -> str | None:
    path = request.url.path
    if path == "/inventory/import-purchase":
        # The submitted type decides whether this imports a purchase order or a history record.
        return None
    if path == "/operation-logs":
        return LOG_PAGES.get(request.query_params.get("module", ""))
    if path in {"/export", "/import", "/import/template"}:
        return "/products"
    if path == "/stock-alerts":
        return "/stock-alerts/slow-sales" if request.query_params.get("kind") == "slow" else "/stock-alerts/new-products"
    if path in {"/inventory/auto-fill-purchase-prices", "/inventory/batch-update-costs", "/inventory/cost-update-document-options",
                "/inventory/ending-balance", "/inventory/import", "/inventory/import-jst-stock"} or path.startswith("/inventory/import-template"):
        return "/inventory"
    if path == "/inventory/counterparty-ledger" and request.query_params.get("counterparty_type", "").strip() == "supplier":
        return "/suppliers"
    return next((
        page for prefix, page in PAGE_API_PREFIXES
        if path == prefix or path.startswith(prefix + "/") or (prefix.endswith("-") and path.startswith(prefix))
    ), None)


def api_feature(request: Request, page: str) -> str | None:
    path, method = request.url.path, request.method
    reads = {"GET", "HEAD"}
    if path == "/operation-logs":
        return "logs"
    if page == "/inventory":
        return inventory_history_action(request)
    if page == "/products":
        if path.startswith("/images/refresh-product-images"):
            return "refresh_images"
        if path.startswith("/product-copywriting"):
            return "copywriting"
        if "/quality-reports" in path:
            return "quality"
        if path in {"/export", "/products/selection/export"} and request.query_params.get("mode") == "price":
            return "price_export"
        if path == "/import" or path.startswith("/import/"):
            return "import"
        if path == "/products/selection-ids":
            return None
        if path.startswith("/products/recycle-bin") or path == "/products/batch-delete":
            return "delete"
    if page == "/fine-table":
        if path == "/fine-table/snapshots" and method == "POST":
            return "snapshot"
        if request.query_params.get("purpose") == "export" and path in {
            "/fine-table", "/fine-table/snapshots/by-date",
        }:
            return "export"
    if page == "/product-goods" and request.query_params.get("purpose") == "export":
        return "export"
    if page == "/purchase-orders":
        if path.startswith("/inventory/import-purchase"):
            return "import"
        if path.startswith("/purchase-print-template"):
            return ("print_template" if method not in reads else None)
        if path.startswith("/inventory/purchase-order-requirements"):
            return "requirements" if method not in reads else None
    if page == "/suppliers":
        if path.startswith("/suppliers/change-requests"):
            return None  # The route also offers read access to a user's own requests.
        if path == "/inventory/supplier-ledger/export":
            return "ledger_export"
        if path == "/inventory/counterparty-ledger":
            return "ledger"
    if page == "/general-customer-shops" and path == "/inventory/counterparty-ledger":
        return "ledger"
    if page == "/warehouses" and (
        path == "/warehouses/inventory-summary" or re.fullmatch(r"/warehouses/[0-9]+/inventory(?:/movements)?", path)
    ):
        return "inventory"
    if page == "/stock-alerts/overview":
        if path.startswith(("/stock-alerts/overview/items/", "/stock-alerts/planning/items/")):
            return "detail"
        if path == "/stock-alerts/planning/arrivals" and method in reads:
            return "arrivals"
        if path == "/stock-alerts/planning/clearance-week/recovery":
            return "recovery"
        if path.endswith("/auto-assignment") or method not in reads:
            return "edit"
    if page == "/stock-alerts/seasonal-analysis" and "/items/" in path:
        return "detail"
    if page in {"/stock-alerts/new-products", "/stock-alerts/slow-sales", "/stock-alerts/replenishment"}:
        if path == "/stock-alerts/replenishment/brand-rules":
            return None if method in reads else "rules"
        return "rules" if path.endswith("/rules") else None
    if page == "/stock-alerts/tasks":
        if path.endswith(("/assignees", "/batch-create", "/from-overview", "/batch-from-overview")) or (path == page and method == "POST"):
            return "assign"
        return None  # Editing and assignment can occur in the same payload.
    if page == "/product-tags" and path.endswith("/rebuild-from-products"):
        return "rebuild"
    if page == "/scheduled-tasks":
        return {"runs": "runs", "history": "history", "business-statuses": "business"}.get(path.rsplit("/", 1)[-1])
    if page == "/admin":
        if path.endswith("/page-access"):
            return None
        if path.endswith("/feishu"):
            return "unbind"
    if path.rsplit("/", 1)[-1] in {"export", "export-log", "export-access"}:
        return "export"
    if method in {"POST", "PUT", "PATCH", "DELETE"}:
        return {"POST": "create", "PUT": "edit", "PATCH": "edit", "DELETE": "delete"}[method]
    return None


FEATURE_PREREQUISITES = {
    ("/suppliers", "ledger_export"): "ledger",
    ("/general-customer-shops", "export"): "ledger",
    ("/warehouses", "export"): "inventory",
    ("/scheduled-tasks", "history"): "runs",
}


def api_feature_override(user: Mapping[str, object], page: str, action: str) -> str | None:
    if f"{page}:{action}" not in FEATURE_LABELS:
        return None
    prerequisite = FEATURE_PREREQUISITES.get((page, action))
    if prerequisite and feature_access(user, page, prerequisite) == "deny":
        return "deny"
    return feature_access(user, page, action)


def is_shared_page_read(request: Request) -> bool:
    if request.method not in {"GET", "HEAD"}:
        return False
    path = request.url.path
    if path == "/suppliers":
        return not {"page", "page_size", "query", "include_balances", "date_start", "date_end"}.intersection(request.query_params)
    if path == "/warehouses":
        return request.query_params.get("purpose") != "management"
    return path in SHARED_READS


def is_page_data_read(request: Request) -> bool:
    path = request.url.path
    return (
        request.method in {"GET", "HEAD"}
        and request.query_params.get("purpose") != "export"
        and path != "/operation-logs"
        and not any(part.startswith(("export", "import")) for part in path.split("/"))
        and path not in {"/export", "/inventory/supplier-ledger", "/inventory/counterparty-ledger"}
        and not path.startswith("/suppliers/change-requests")
    )
