import {
  Package,
  ClipboardList,
  Truck,
  Warehouse,
  Store,
  BadgeDollarSign,
  TableProperties,
  ShoppingCart,
  UserCog,
  Rows3,
  ChartNoAxesCombined,
  Ruler,
  Palette,
  ListFilter,
  Tags,
  Activity,
  Sparkles,
  TrendingDown,
  Boxes,
  ShoppingBag,
  ArrowLeftRight,
  PackageOpen,
  Layers3,
  SlidersHorizontal,
  Settings2,
  ShieldCheck,
} from "lucide-react"

import { hasProductGoodsDepartmentAccess } from "@/lib/product-goods-access"
import type { AuthUser } from "@/lib/types"
import { NAV_ITEMS as JINBANKUAI_ITEMS } from "@/lib/jinbankuai/workspace-pages"

export const NAV_ITEMS = [
  {
    section: "商品档案",
    shortLabel: "商品",
    icon: Boxes,
    items: [
      {
        href: "/products",
        label: "商品信息档案",
        icon: Package,
        permission: "product.view",
      },
      {
        href: "/fine-table",
        label: "商品精细表",
        icon: TableProperties,
        permission: "fine_table.view",
      },
      {
        href: "/product-goods",
        label: "商品货品表",
        icon: Rows3,
        permission: "product.view",
      },
      {
        href: "/factory-channel-dashboard",
        label: "工厂渠道看板",
        icon: ChartNoAxesCombined,
        permission: "product.view",
      },
    ],
  },
  {
    section: "采购单管理",
    shortLabel: "采购",
    icon: ShoppingBag,
    items: [
      {
        href: "/purchase-orders",
        label: "采购单管理",
        icon: ShoppingCart,
        permission: "purchase.view",
      },
      {
        href: "/purchase-order-details",
        label: "采购明细",
        icon: Rows3,
        permission: "purchase.view",
      },
    ],
  },
  {
    section: "进销存管理",
    shortLabel: "进销存",
    icon: ArrowLeftRight,
    items: [
      {
        href: "/inventory",
        label: "经营历程",
        icon: ClipboardList,
        permission: "inventory.view",
      },
      {
        href: "/inventory-purchase-details",
        label: "商品进货明细",
        icon: Package,
        permission: "inventory.view",
      },
      {
        href: "/inventory-sales-details",
        label: "商品销售明细",
        icon: Store,
        permission: "inventory.view",
      },
      {
        href: "/suppliers",
        label: "供应商管理",
        icon: Truck,
        permission: "inventory.view",
      },
      {
        href: "/supplier-brands",
        label: "品牌管理",
        icon: BadgeDollarSign,
        permission: "inventory.view",
      },
      {
        href: "/warehouses",
        label: "仓库管理",
        icon: Warehouse,
        permission: "inventory.view",
      },
      {
        href: "/general-customer-shops",
        label: "一般客户",
        icon: Store,
        permission: "inventory.view",
      },
      {
        href: "/account-subjects",
        label: "科目管理",
        icon: BadgeDollarSign,
        permission: "inventory.view",
      },
    ],
  },
  {
    section: "进",
    shortLabel: "进",
    icon: PackageOpen,
    items: JINBANKUAI_ITEMS.map(({ href, label, icon }) => ({
      href, label, icon,
      permission: ["/jinbankuai/flow-settings", "/jinbankuai/operation-logs", "/jinbankuai/purchase-requests"].includes(href)
        ? "jinbankuai.manage" : "jinbankuai.view",
    })),
  },
  {
    section: "存",
    shortLabel: "存",
    icon: Layers3,
    items: [
      { href: "/stock-alerts/overview", label: "库存经营总览", icon: Activity, permission: "product.view" },
      { href: "/stock-alerts/seasonal-analysis", label: "季度新品分析", icon: ChartNoAxesCombined, permission: "product.view" },
      { href: "/stock-alerts/new-product-stocking", label: "新品提前备货分析", icon: Package, permission: "product.view" },
      { href: "/stock-alerts/new-products", label: "新品零动销预警", icon: Sparkles, permission: "product.view" },
      { href: "/stock-alerts/slow-sales", label: "低售罄、滞销预警", icon: TrendingDown, permission: "product.view" },
      { href: "/stock-alerts/replenishment", label: "补货建议", icon: Truck, permission: "product.view" },
      { href: "/stock-alerts/tasks", label: "预警待办", icon: ClipboardList, permission: "product.view" },
    ],
  },
  {
    section: "其他管理",
    shortLabel: "其他",
    icon: SlidersHorizontal,
    items: [
      {
        href: "/size-groups",
        label: "尺码组管理",
        icon: Ruler,
        permission: "product.view",
      },
      {
        href: "/color-barcodes",
        label: "颜色管理",
        icon: Palette,
        permission: "product.view",
      },
      {
        href: "/auxiliary-attributes",
        label: "辅助属性管理",
        icon: ListFilter,
        permission: "product.view",
      },
      {
        href: "/product-tags",
        label: "商品标签",
        icon: Tags,
        permission: "product.view",
      },
    ],
  },
  {
    section: "系统管理",
    shortLabel: "系统",
    icon: Settings2,
    items: [
      {
        href: "/admin",
        label: "用户管理",
        icon: UserCog,
        permission: "system.admin",
      },
      {
        href: "/scheduled-tasks",
        label: "定时任务",
        icon: Activity,
        permission: "system.admin",
      },
    ],
  },
]

export function canViewAccessLogs(user: { role_code: string; status?: string } | null) {
  return user?.role_code === "super_admin" && user.status === "active"
}

export function getVisibleNavigation(
  user: (Pick<AuthUser, "role_code" | "department_code" | "page_access"> & { status?: string }) | null,
  hasPermission: (permission: string) => boolean
) {
  const canAccessProductGoods = hasProductGoodsDepartmentAccess(user)
  const canAccessSizeGroups =
    user?.role_code === "super_admin" ||
    ["商品部", "开发部", "财务部"].includes(user?.department_code ?? "")
  const canAccessColorManagement =
    user?.role_code === "super_admin" ||
    ["商品部", "开发部", "财务部"].includes(user?.department_code ?? "")
  const canAccessAuxiliaryAttributes = canAccessColorManagement
  const canAccessProductTags = user?.role_code === "super_admin" || ["开发部", "财务部"].includes(user?.department_code ?? "")
  const canAccessScheduledTasks =
    user?.role_code === "super_admin" || user?.department_code === "开发部"
  const isProductDepartment =
    user?.role_code !== "super_admin" && user?.department_code === "商品部"
  const hasReadOnlyHistoryAccess = hasPermission("inventory.history_readonly")
  return NAV_ITEMS.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      const override = user?.role_code === "super_admin" ? undefined : user?.page_access?.[item.href]
      const defaultView = !!user && item.permission === "jinbankuai.view"
      return override !== "deny" && (item.href !== "/admin" || hasPermission("system.admin")) &&
        (override === "allow" || defaultView || (item.href === "/scheduled-tasks"
          ? canAccessScheduledTasks
          : hasPermission(item.permission))) &&
        (!["/product-goods", "/factory-channel-dashboard"].includes(
          item.href
        ) ||
          canAccessProductGoods) &&
        (item.href !== "/size-groups" || canAccessSizeGroups) &&
        (item.href !== "/color-barcodes" || canAccessColorManagement) &&
        (item.href !== "/auxiliary-attributes" ||
          canAccessAuxiliaryAttributes) &&
        (item.href !== "/product-tags" || canAccessProductTags) &&
        (item.href !== "/scheduled-tasks" || canAccessScheduledTasks) &&
        (override === "allow" || !isProductDepartment ||
          (item.href === "/inventory" && hasReadOnlyHistoryAccess) ||
          ![
            "/inventory",
            "/inventory-purchase-details",
            "/inventory-sales-details",
            "/warehouses",
            "/general-customer-shops",
            "/account-subjects",
          ].includes(item.href))
    }).flatMap((item) => {
      if (item.href === "/stock-alerts/replenishment")
        return [item, { ...item, href: "/stock-alerts/brand-rules", label: "规则管理", icon: SlidersHorizontal }]
      // This page is role-restricted and must not enter the configurable permission catalog.
      if (item.href === "/admin" && canViewAccessLogs(user))
        return [item, { ...item, href: "/access-logs", label: "访问审计日志", icon: ShieldCheck }]
      return [item]
    }),
  })).filter((group) => group.items.length > 0)
}

export function isPageAccessDenied(user: AuthUser, pathname: string) {
  if (pathname === "/access-logs" || pathname.startsWith("/access-logs/")) {
    return !canViewAccessLogs(user) || !user.permissions?.some(p => p === "*" || p === "system.admin")
  }
  if (user.role_code === "super_admin") return false
  // Both screens share one page permission and the existing rules feature.
  if (pathname === "/stock-alerts/brand-rules") {
    const access = user.page_access?.["/stock-alerts/replenishment"]
    return access === "deny" || (!access && !user.permissions?.some(p => p === "*" || p === "product.view"))
  }
  if (pathname === "/account-settings") return user.page_access?.[pathname] === "deny"
  const page = NAV_ITEMS.flatMap((group) => group.items)
    .find((item) => pathname === item.href || pathname.startsWith(item.href + "/"))
  if (!page || (!user.page_access?.[page.href] && !pathname.startsWith("/jinbankuai/"))) return false
  const hasPermission = (permission: string) => user.permissions?.includes("*") || user.permissions?.includes(permission) || false
  const visible = getVisibleNavigation(user, hasPermission).flatMap((group) => group.items)
  if (pathname === "/jinbankuai/stocking-requests/view"
      && visible.some((item) => item.href === "/jinbankuai/purchase-requests")) return false
  return !visible.some((item) => item.href === page.href)
}

export function getDefaultPage(user: AuthUser) {
  const permissions = user.permissions ?? []
  return getVisibleNavigation(user, (permission) => permissions.includes("*") || permissions.includes(permission))[0]?.items[0]?.href
    || "/account-settings"
}
