"use client"

import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import { PurchaseInboundDetailPage } from "@/components/inventory-admin/purchase-inbound-detail-page"

export function SalesDetailPage() {
  const { hasPermission, user } = useAuth()
  return <PurchaseInboundDetailPage mode="sales" canExport={canUseFeature(user, "/inventory-sales-details", "export", hasPermission("inventory.export"))} />
}
