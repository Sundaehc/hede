"""选款标记的平台来自当前人员目录，只用于展示，不参与授权。"""


_PLATFORMS = ("唯品", "京东", "得物", "拼多多", "天猫", "抖音")
_GROUPS = {f"{name}组": name for name in _PLATFORMS}


def picking_platform(department: str | None, department_id: str | None, overrides: dict[str, str]) -> str | None:
    """精确匹配主部门。其他名称、多个渠道或无记录均允许本人选择。"""
    configured = overrides.get(department_id, "").strip() if department_id else ""
    if configured and len(configured) <= 32:
        return configured
    return _GROUPS.get((department or "").strip())


def platform_options(overrides: dict[str, str]) -> list[str]:
    extra = {value.strip() for value in overrides.values() if 0 < len(value.strip()) <= 32}
    return [*_PLATFORMS, *sorted(extra.difference(_PLATFORMS))]
