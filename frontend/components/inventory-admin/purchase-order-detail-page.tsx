"use client"

import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import { PurchaseInboundDetailPage } from "@/components/inventory-admin/purchase-inbound-detail-page"

export function PurchaseOrderDetailPage() {
  const { hasPermission, user } = useAuth()
  if (!hasPermission("purchase.view") && user?.page_access?.["/purchase-order-details"] !== "allow") {
    return <div className="p-6 text-sm text-muted-foreground">无权查看采购明细</div>
  }
  return <PurchaseInboundDetailPage mode="orders" canExport={canUseFeature(user, "/purchase-order-details", "export", hasPermission("purchase.export"))} />
}
