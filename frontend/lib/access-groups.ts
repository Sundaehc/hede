import { BRANDS, PRODUCT_ARCHIVE_BRANDS } from "@/lib/brands"
import type { AccessBrand, AccessGroup, AccessLevel, AuthUser, PageAccessSettings } from "@/lib/types"

const priority = { allow: 0, ro: 1, rw: 2, deny: 3 }
export const levelLabels = { allow: "允许", ro: "只读", rw: "读写", deny: "禁止" }
const readable = new Set(["detail", "quality", "ledger", "inventory", "arrivals", "runs", "history", "business"])

export function previewAccess(personal: PageAccessSettings, groups: AccessGroup[]) {
  const values: PageAccessSettings = {}
  const sources: Record<string, string> = {}
  for (const { name, settings } of [...groups, { name: "个人", settings: personal }]) {
    for (const [key, level] of Object.entries(settings)) {
      if (key.includes(":brand:") && level === "allow") values[key.split(":brand:")[0] + ":brand_only"] = "allow"
      if (!values[key] || priority[level] > priority[values[key]]) {
        values[key] = level
        sources[key] = name
      }
    }
  }
  function pageLevel(page: string): AccessLevel | undefined {
    return values[page] ?? (groups.length && !["/admin", "/account-settings"].includes(page) ? "deny" : undefined)
  }
  function featureLevel(page: string, action: string) {
    const level = pageLevel(page)
    if (level === "deny" || (level === "ro" && !readable.has(action))) return "deny"
    return values[`${page}:${action}`] ?? ((level === "ro" || level === "rw") && action !== "logs" && page !== "/admin" ? "allow" : undefined)
  }
  return { values, sources, pageLevel, featureLevel }
}

export function canViewBrand(user: Pick<AuthUser, "page_access" | "role_code"> | null | undefined, page: string, code: string) {
  if (!user?.page_access || user.role_code === "super_admin") return true
  const prefix = page + ":brand:"
  const access = user.page_access
  const keys = Object.keys(access).filter(key => key.startsWith(prefix))
  if (!keys.length) return true
  if (!code || code === "all") return false
  const allowList = access[page + ":brand_only"] === "allow" || keys.some(key => access[key] === "allow")
  return allowList ? access[prefix + code] === "allow" : access[prefix + code] !== "deny"
}

export function pageBrands(page: string, managed: AccessBrand[]): { key: string; label: string }[] {
  const base = BRANDS.filter(item => item.key !== "all")
  const archive = PRODUCT_ARCHIVE_BRANDS.filter(item => item.key !== "all")
  const dynamic = managed.filter(b => !b.page).map(({ code, name, archive }) => ({ key: code, label: name, archive }))
  switch (page) {
    case "/products":
    case "/stock-alerts/replenishment":
      return [...new Map([...archive, ...dynamic.filter(item => item.archive)].map(item => [item.key, item])).values()]
    case "/warehouses":
    case "/color-barcodes":
    case "/general-customer-shops": return managed.filter(row => row.page === page).map(row => ({ key: row.code, label: row.name }))
    case "/suppliers": return dynamic
    case "/auxiliary-attributes": return [{ key: "cbanner_womens", label: "千百度女鞋" }, { key: "other", label: "其他品牌" }]
    case "/product-goods":
    case "/factory-channel-dashboard":
    case "/fine-table": return base
    default: return []
  }
}
