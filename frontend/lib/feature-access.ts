import type { AuthUser } from "@/lib/types"
import { PAGE_FEATURES } from "@/lib/feature-catalog"
import { getVisibleNavigation } from "@/lib/navigation"

type AccessUser = Pick<AuthUser, "page_access" | "role_code" | "department_code" | "permissions">

export function canUseFeature(
  user: AccessUser | null | undefined,
  page: string,
  action: string,
  fallback: boolean,
) {
  if (user?.role_code === "super_admin") return fallback
  const access = user?.page_access
  if (access?.[page] === "deny") return false
  const override = access?.[`${page}:${action}`]
  if (!override) return fallback
  return override === "allow" && !!user && (page === "/account-settings" || getVisibleNavigation(user, (permission) => (
    !!user.permissions?.some((item) => item === "*" || item === permission)
  )).some((group) => group.items.some((item) => item.href === page)))
}

export function hasFeatureSettings(user: AccessUser | null | undefined, page: string) {
  return user?.role_code !== "super_admin" && Object.keys(PAGE_FEATURES[page] ?? {}).some((action) => (
    action !== "logs" && Boolean(user?.page_access?.[`${page}:${action}`])
  ))
}

export function canReviewSupplierChanges(user: AccessUser | null | undefined) {
  const canManage = !!user?.permissions?.some((permission) => ["*", "supplier.manage", "inventory.manage"].includes(permission))
  const inProductDepartment = user?.department_code === "商品部" || user?.department_code === "product"
  return canUseFeature(user, "/suppliers", "review", canManage && inProductDepartment)
}
