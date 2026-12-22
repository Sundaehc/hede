import type { Metadata } from "next"
import { PurchaseDetailPage } from "./purchase-detail"

export const metadata: Metadata = { title: "采购需求-查看" }

export default function ViewPurchaseRequestPage() {
  return <PurchaseDetailPage />
}
