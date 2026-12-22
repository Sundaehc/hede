import {
  Bell,
  ChartColumnIncreasing,
  ChartGantt,
  ClockAlert,
  FolderOpen,
  LayoutGrid,
  ListChecks,
  PackagePlus,
  ScrollText,
  Send,
  ShieldCheck,
  ShoppingBasket,
  Stamp,
  Tag,
  Workflow,
  type LucideIcon,
} from "lucide-react"

export const NAV_ROOT = "进"
export const NAV_SETTINGS = "系统设置"
export const NOTIFICATION_SETTINGS = "/jinbankuai/notification-settings"
export const STOCKING_REQUESTS = "/jinbankuai/stocking-requests"
export const NEW_STOCKING_REQUEST = `${STOCKING_REQUESTS}/new`
export const VIEW_STOCKING_REQUEST = `${STOCKING_REQUESTS}/view`
export const PURCHASE_REQUESTS = "/jinbankuai/purchase-requests"
export const VIEW_PURCHASE_REQUEST = `${PURCHASE_REQUESTS}/view`

export type NavigationItem = { href: string; label: string; icon: LucideIcon; group?: "settings" }

export const NAV_ITEMS: NavigationItem[] = [
  { href: "/jinbankuai/styles", label: "商品进度", icon: ChartGantt },
  { href: "/jinbankuai/tasks", label: "我的待办", icon: ListChecks },
  { href: "/jinbankuai/buyer-submissions", label: "买手提报", icon: Send },
  { href: "/jinbankuai/picking", label: "待选款", icon: LayoutGrid },
  { href: "/jinbankuai/materials", label: "资料收集", icon: FolderOpen },
  { href: "/jinbankuai/review-conclusions", label: "下单审批", icon: Stamp },
  { href: "/jinbankuai/pricing", label: "定价", icon: Tag },
  { href: "/jinbankuai/qc-registration", label: "登记QC", icon: ShieldCheck },
  { href: STOCKING_REQUESTS, label: "运营备货申请", icon: PackagePlus },
  { href: PURCHASE_REQUESTS, label: "采购需求", icon: ShoppingBasket },
  { href: "/jinbankuai/overdue", label: "超期清单", icon: ClockAlert },
  { href: "/jinbankuai/stats", label: "进板块统计", icon: ChartColumnIncreasing },
  { href: "/jinbankuai/flow-settings", label: "流程设置", icon: Workflow, group: "settings" },
  { href: NOTIFICATION_SETTINGS, label: "飞书通知", icon: Bell, group: "settings" },
  { href: "/jinbankuai/operation-logs", label: "操作日志", icon: ScrollText, group: "settings" },
]

export const WORKSPACE_HOME = "/jinbankuai/styles"

export function getNavigationItem(pathname: string) {
  return NAV_ITEMS.find(({ href }) => pathname === href || pathname.startsWith(`${href}/`))
}
