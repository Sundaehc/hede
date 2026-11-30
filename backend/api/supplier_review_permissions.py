from collections.abc import Mapping

from storage.auth_repository import normalize_department_code


def may_manage_suppliers(user: Mapping[str, object]) -> bool:
    permissions = user.get("permissions")
    return isinstance(permissions, list) and any(
        permission in permissions for permission in ("*", "supplier.manage", "inventory.manage")
    )


def may_review_supplier_changes(user: Mapping[str, object]) -> bool:
    return may_manage_suppliers(user) and (
        user.get("role_code") == "super_admin"
        or normalize_department_code(user.get("department_code")) == "商品部"
    )
