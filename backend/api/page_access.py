"""Account-specific page access layered on top of existing business permissions."""
from collections.abc import Mapping

from fastapi import HTTPException, Request

from domain.inventory_sources import normalize_document_type


PAGE_LABELS = {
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
}


def page_access(user: Mapping[str, object] | None, page: str) -> str | None:
    if not user or user.get("role_code") == "super_admin":
        return None
    settings = user.get("page_access")
    value = settings.get(page) if isinstance(settings, Mapping) else None
    return value if value in ("allow", "deny") else None


def require_page_access(request: Request, page: str) -> None:
    if page_access(getattr(request.state, "current_user", None), page) == "deny":
        raise HTTPException(403, f"没有{PAGE_LABELS[page]}的访问权限")


PURCHASE_DOCUMENT_TYPE = "进货订单"
INVENTORY_DOCUMENT_PAGES = ("/inventory", "/purchase-orders")


def inventory_document_page(record: Mapping[str, object]) -> str:
    return "/purchase-orders" if normalize_document_type(record.get("document_type")) == PURCHASE_DOCUMENT_TYPE else "/inventory"


def require_inventory_document_access(request: Request, record: Mapping[str, object] | None) -> None:
    if record is None:
        return
    page = inventory_document_page(record)
    user = getattr(request.state, "current_user", None) or {}
    override = page_access(user, page)
    if override is None:
        return
    require_page_access(request, page)
    if request.method in {"GET", "HEAD"}:
        return
    permissions = user.get("permissions") or ()
    allowed = "*" in permissions or "inventory.manage" in permissions or (
        page == "/purchase-orders" and "purchase.manage" in permissions
    )
    if not allowed:
        raise HTTPException(403, f"权限不足，无法操作{PAGE_LABELS[page]}单据")


def restrict_inventory_filters(user: Mapping[str, object] | None, filters: dict, *, exporting: bool = False) -> dict:
    user = user or {}
    if not any(page_access(user, page) for page in INVENTORY_DOCUMENT_PAGES):
        return filters
    permissions = user.get("permissions") or ()
    def allowed(page: str, permission: str) -> bool:
        override = page_access(user, page)
        if override == "deny":
            return False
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
    if wants_history and not history:
        restricted = {**filters, "document_type": PURCHASE_DOCUMENT_TYPE}
        if "document_types" in restricted:
            restricted["document_types"] = [PURCHASE_DOCUMENT_TYPE] if filters["document_types"] else []
        return restricted
    if wants_purchase and not purchase:
        return {**filters, "exclude_document_type": PURCHASE_DOCUMENT_TYPE}
    return filters


def api_page(request: Request) -> str | None:
    path = request.url.path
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


def is_shared_page_read(request: Request) -> bool:
    if request.method not in {"GET", "HEAD"}:
        return False
    path = request.url.path
    if path == "/suppliers":
        return not {"page", "page_size", "query", "include_balances", "date_start", "date_end"}.intersection(request.query_params)
    return path in SHARED_READS


def is_page_data_read(request: Request) -> bool:
    path = request.url.path
    return (
        request.method in {"GET", "HEAD"}
        and path != "/operation-logs"
        and not any(part.startswith(("export", "import")) for part in path.split("/"))
        and path not in {"/export", "/inventory/supplier-ledger", "/inventory/counterparty-ledger"}
        and not path.startswith("/suppliers/change-requests")
    )
