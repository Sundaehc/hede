"""Check the validated brand before hitting a cache, fetching data or mutating a record."""

from fastapi import HTTPException

from domain.access_policy import brand_visible


def can_view_brand(request, page, brand):
    user = getattr(getattr(request, "state", None), "current_user", None)
    return brand_visible(user, page, brand)


def require_brand(request, page, brand):
    if not can_view_brand(request, page, brand):
        raise HTTPException(403, "无权访问该品牌，请选择已授权的品牌")


def require_supplier_ledger_brand(request, name):
    if not can_view_brand(request, "/suppliers", None):
        supplier = request.app.state.inventory_repository.get_supplier_by_name(name)
        require_brand(request, "/suppliers", (supplier or {}).get("brand"))


CUSTOMERS = "/general-customer-shops"
WAREHOUSES = "/warehouses"


def directory_names(request, page):
    """These directories store the brand name on children, but grants use stable IDs."""
    if can_view_brand(request, page, None):
        return None
    repository = request.app.state.inventory_repository
    rows = (repository.list_warehouse_brands() if page == WAREHOUSES
            else repository.list_general_customer_brands())
    return {row["name"] for row in rows if can_view_brand(request, page, str(row["id"]))}


def require_directory_brand(request, page, name):
    names = directory_names(request, page)
    if names is not None and name not in names:
        raise HTTPException(403, "无权访问该品牌")


def customer_ledger_names(request):
    allowed = directory_names(request, CUSTOMERS)
    if allowed is None:
        return None
    repository = request.app.state.inventory_repository
    visible, hidden = set(), set()
    for rows, field in ((repository.list_general_customer_shops(), "shop_name"),
                        (repository.list_general_customer_units(), "unit_name")):
        for row in rows:
            (visible if row["customer_name"] in allowed else hidden).add(row[field])
    # Names shared with hidden brands cannot be separated in the ledger.
    return visible - hidden


def require_customer_ledger(request, name):
    names = customer_ledger_names(request)
    if names is not None and name not in names:
        raise HTTPException(403, "无权访问该品牌的账本")
