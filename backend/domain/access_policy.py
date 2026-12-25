"""Actions that can be configured independently on each business page."""

from jinbankuai.access_catalog import PAGE_FEATURES as JINBANKUAI_FEATURES, PAGE_LABELS as JINBANKUAI_PAGES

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

CRUD = {"create": "新增", "edit": "编辑", "delete": "删除"}
DOCUMENT = {**CRUD, "delete": "删除与恢复", "import": "导入", "export": "导出"}
EXPORT = {"export": "导出"}

PAGE_FEATURES = {
    **JINBANKUAI_FEATURES,
    "/products": {
        **DOCUMENT, "price_export": "物价导出", "refresh_images": "刷新图片", "copywriting": "生成图片提示词",
        "quality": "查看质检报告",
    },
    "/fine-table": {**EXPORT, "snapshot": "生成快照"},
    "/product-goods": {"edit": "编辑货品资料", **EXPORT},
    "/factory-channel-dashboard": {"detail": "查看渠道明细"},
    "/purchase-orders": {**DOCUMENT, "print": "打印标签", "print_template": "维护打印模板", "requirements": "维护订单要求"},
    "/purchase-order-details": EXPORT,
    "/inventory": DOCUMENT,
    "/inventory-purchase-details": EXPORT,
    "/inventory-sales-details": EXPORT,
    "/suppliers": {**CRUD, **EXPORT, "ledger": "查看应付款账本", "ledger_export": "导出应付款账本", "review": "审批变更"},
    "/supplier-brands": CRUD,
    "/warehouses": {**CRUD, "inventory": "查看库存与流水", "export": "导出库存"},
    "/general-customer-shops": {**CRUD, "delete": "删除与停用", "ledger": "查看应收款账本", "export": "导出应收款账本"},
    "/account-subjects": CRUD,
    "/stock-alerts/overview": {
        "detail": "查看库存决策明细", "edit": "维护库存经营计划", "arrivals": "查看到货明细", "recovery": "确认清退回款",
    },
    "/stock-alerts/seasonal-analysis": {"detail": "查看新品明细"},
    "/stock-alerts/new-product-stocking": EXPORT,
    "/stock-alerts/new-products": {"rules": "维护预警规则"},
    "/stock-alerts/slow-sales": {"rules": "维护预警规则"},
    "/stock-alerts/replenishment": {"rules": "维护补货规则", "allocation": "手动修改补单配码"},
    "/stock-alerts/tasks": {"assign": "分配与调整待办", "edit": "处理待办"},
    "/size-groups": CRUD,
    "/color-barcodes": {**CRUD, **EXPORT},
    "/auxiliary-attributes": {**CRUD, **EXPORT},
    "/product-tags": {"edit": "编辑标签", "rebuild": "重算标签"},
    "/scheduled-tasks": {"runs": "查看执行记录", "history": "查看历史详情", "business": "查看业务状态"},
    "/admin": {"create": "新增账号", "edit": "编辑账号", "unbind": "解绑飞书"},
    "/account-settings": {"feishu": "绑定飞书"},
}

# "allow" is the pre-group page grant: access with role-defined actions.
# Only explicit assignments compete. A missing key is inheritance, never NA.
PRIORITY = {"allow": 0, "ro": 1, "rw": 2, "deny": 3}
READ_ACTIONS = {"detail", "quality", "ledger", "inventory", "arrivals", "runs", "history", "business"}
BRAND_PAGES = {
    "/products", "/product-goods", "/fine-table", "/factory-channel-dashboard",
    "/suppliers", "/color-barcodes", "/auxiliary-attributes", "/stock-alerts/replenishment",
    "/warehouses", "/general-customer-shops",
}


def resolve_access(personal, groups, *, super_admin=False):
    """Expand access levels into the existing API, navigation and workflow decisions."""
    if super_admin:
        return {"page_access": {}, "personal_access": {}, "group_ids": [], "page_levels": {}}
    combined = {}
    allow_lists = set()
    for rules in [*(group["settings"] for group in groups), personal]:
        for key, value in rules.items():
            if ":brand:" in key and value == "allow":
                allow_lists.add(key.partition(":brand:")[0])
            if value in PRIORITY and PRIORITY[value] > PRIORITY.get(combined.get(key), -1):
                combined[key] = value
    effective = dict(combined)
    # Even when NA removes every explicit grant, stay in allow-list mode.
    for page in allow_lists:
        effective[f"{page}:brand_only"] = "allow"
    levels = {}
    for page in PAGE_LABELS:
        level = combined.get(page)
        if level is None and groups and page not in {"/admin", "/account-settings"}:
            # Apply the group baseline only after merging all explicit grants.
            effective[page] = "deny"
        if level not in {"ro", "rw"}:
            continue
        levels[page] = level
        effective[page] = "allow"
        for action in PAGE_FEATURES.get(page, {}):
            key = f"{page}:{action}"
            if level == "ro" and action not in READ_ACTIONS:
                effective[key] = "deny"
            elif page != "/admin":
                effective.setdefault(key, "allow")
    return {
        "page_access": effective,
        "personal_access": personal,
        "group_ids": [group["id"] for group in groups],
        "page_levels": levels,
    }


def brand_visible(user, page: str, brand: str | None) -> bool:
    if not user or user.get("role_code") == "super_admin":
        return True
    prefix = f"{page}:brand:"
    rules = {key[len(prefix):]: value for key, value in (user.get("page_access") or {}).items()
             if key.startswith(prefix)}
    if not rules:
        return True
    # An unfiltered overview would also include hidden or newly created brands.
    code = str(brand or "").strip()
    if not code or code == "all":
        return False
    if user["page_access"].get(f"{page}:brand_only") == "allow" or "allow" in rules.values():
        return rules.get(code) == "allow"
    return rules.get(code) != "deny"
