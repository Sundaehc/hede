export const NAV_ROOT = "进"
export const NAV_SETTINGS = "系统设置"
export const NOTIFICATION_SETTINGS = "/jinbankuai/notification-settings"
export const STOCKING_REQUESTS = "/jinbankuai/stocking-requests"
export const NEW_STOCKING_REQUEST = `${STOCKING_REQUESTS}/new`
export const VIEW_STOCKING_REQUEST = `${STOCKING_REQUESTS}/view`

export type NavigationItem = { href: string; label: string; group?: "settings" }

export const NAV_ITEMS: NavigationItem[] = [
  { href: "/jinbankuai/styles", label: "商品进度" },
  { href: "/jinbankuai/tasks", label: "我的待办" },
  { href: "/jinbankuai/buyer-submissions", label: "买手提报" },
  { href: "/jinbankuai/picking", label: "待选款" },
  { href: "/jinbankuai/materials", label: "资料收集" },
  { href: "/jinbankuai/review-conclusions", label: "下单审批" },
  { href: "/jinbankuai/pricing", label: "定价" },
  { href: "/jinbankuai/qc-registration", label: "登记QC" },
  { href: STOCKING_REQUESTS, label: "运营备货申请" },
  { href: "/jinbankuai/purchase-requests", label: "采购需求" },
  { href: "/jinbankuai/overdue", label: "超期清单" },
  { href: "/jinbankuai/stats", label: "进板块统计" },
  { href: "/jinbankuai/flow-settings", label: "流程设置", group: "settings" },
  { href: NOTIFICATION_SETTINGS, label: "飞书通知", group: "settings" },
  { href: "/jinbankuai/operation-logs", label: "操作日志", group: "settings" },
]

export const WORKSPACE_HOME = "/jinbankuai/styles"

export function getNavigationItem(pathname: string) {
  return NAV_ITEMS.find(({ href }) => pathname === href || pathname.startsWith(`${href}/`))
}
