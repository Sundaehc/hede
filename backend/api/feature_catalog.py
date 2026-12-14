"""Actions that can be configured independently on each business page."""

from jinbankuai.access_catalog import PAGE_FEATURES as JINBANKUAI_FEATURES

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
    "/stock-alerts/replenishment": {"rules": "维护补货规则"},
    "/stock-alerts/tasks": {"assign": "分配与调整待办", "edit": "处理待办"},
    "/size-groups": CRUD,
    "/color-barcodes": {**CRUD, **EXPORT},
    "/auxiliary-attributes": {**CRUD, **EXPORT},
    "/product-tags": {"edit": "编辑标签", "rebuild": "重算标签"},
    "/scheduled-tasks": {"runs": "查看执行记录", "history": "查看历史详情", "business": "查看业务状态"},
    "/admin": {"create": "新增账号", "edit": "编辑账号", "unbind": "解绑飞书"},
    "/account-settings": {"feishu": "绑定飞书"},
}
