const crud = { create: "新增", edit: "编辑", delete: "删除" }
const document = { ...crud, delete: "删除与恢复", import: "导入", export: "导出" }
const exportAction = { export: "导出" }
const logs = { logs: "查看操作日志" }

export const PAGE_FEATURES: Record<string, Readonly<Record<string, string>>> = {
  "/products": { ...document, price_export: "物价导出", refresh_images: "刷新图片", copywriting: "生成图片提示词", quality: "查看质检报告", ...logs },
  "/fine-table": { ...exportAction, snapshot: "生成快照", ...logs },
  "/product-goods": { edit: "编辑货品资料", ...exportAction, ...logs },
  "/factory-channel-dashboard": { detail: "查看渠道明细" },
  "/purchase-orders": { ...document, print: "打印标签", print_template: "维护打印模板", requirements: "维护订单要求", ...logs },
  "/purchase-order-details": { ...exportAction, ...logs },
  "/inventory": { ...document, ...logs },
  "/inventory-purchase-details": { ...exportAction, ...logs },
  "/inventory-sales-details": { ...exportAction, ...logs },
  "/suppliers": { ...crud, ...exportAction, ledger: "查看应付款账本", ledger_export: "导出应付款账本", review: "审批变更", ...logs },
  "/supplier-brands": { ...crud, ...logs },
  "/warehouses": { ...crud, inventory: "查看库存与流水", export: "导出库存", ...logs },
  "/general-customer-shops": { ...crud, delete: "删除与停用", ledger: "查看应收款账本", export: "导出应收款账本", ...logs },
  "/account-subjects": { ...crud, ...logs },
  "/stock-alerts/overview": { detail: "查看库存决策明细", edit: "维护库存经营计划", arrivals: "查看到货明细", recovery: "确认清退回款" },
  "/stock-alerts/seasonal-analysis": { detail: "查看新品明细" },
  "/stock-alerts/new-product-stocking": exportAction,
  "/stock-alerts/new-products": { rules: "维护预警规则" },
  "/stock-alerts/slow-sales": { rules: "维护预警规则" },
  "/stock-alerts/replenishment": { rules: "维护补货规则" },
  "/stock-alerts/tasks": { assign: "分配与调整待办", edit: "处理待办" },
  "/size-groups": { ...crud, ...logs },
  "/color-barcodes": { ...crud, ...exportAction, ...logs },
  "/auxiliary-attributes": { ...crud, ...exportAction, ...logs },
  "/product-tags": { edit: "编辑标签", rebuild: "重算标签", ...logs },
  "/scheduled-tasks": { runs: "查看执行记录", history: "查看历史详情", business: "查看业务状态" },
  "/admin": { create: "新增账号", edit: "编辑账号", unbind: "解绑飞书", ...logs },
  "/account-settings": { feishu: "绑定飞书" },
}

export const LOG_PAGES: Record<string, string> = {
  product: "/products", fine_table: "/fine-table", product_goods: "/product-goods",
  purchase: "/purchase-orders", purchase_order_detail: "/purchase-order-details", inventory: "/inventory",
  purchase_inbound_detail: "/inventory-purchase-details", sales_detail: "/inventory-sales-details",
  supplier: "/suppliers", supplier_brand: "/supplier-brands", warehouse: "/warehouses",
  general_customer: "/general-customer-shops", account_subject: "/account-subjects",
  size_group: "/size-groups", color_barcode: "/color-barcodes", product_auxiliary_attribute: "/auxiliary-attributes",
  product_tag: "/product-tags", user: "/admin",
}
