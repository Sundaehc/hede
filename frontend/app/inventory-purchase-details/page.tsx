"use client"

import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import { PurchaseInboundDetailPage } from "@/components/inventory-admin/purchase-inbound-detail-page"

export default function InventoryPurchaseDetailsRoute() {
  const { hasPermission, user } = useAuth()
  return <PurchaseInboundDetailPage canExport={canUseFeature(user, "/inventory-purchase-details", "export", hasPermission("inventory.export"))} />
}
