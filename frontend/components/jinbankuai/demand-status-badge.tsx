import { Badge } from "@/components/jinbankuai/ui/badge"
import type { DemandStatus } from "@/lib/jinbankuai/api"

const badges = {
  pending: ["待审核", "bg-warning/10 text-warning-text"],
  confirming: ["待采购确认", "bg-[var(--workspace-tab-selected-bg)] text-[var(--workspace-tab-selected-ink)]"],
  partial: ["部分审核", "bg-[var(--workspace-tab-selected-bg)] text-[var(--workspace-tab-selected-ink)]"],
  mixed: ["部分通过", "bg-success/10 text-success-text"],
  approved: ["已通过", "bg-success/10 text-success-text"],
  rejected: ["已驳回", "bg-danger/10 text-danger-text"],
} as const

const confirmationLabels: Partial<Record<DemandStatus, string>> = { confirming: "待确认", approved: "同意", rejected: "拒绝" }
const reviewing = ["审核中", badges.confirming[1]] as const
export const purchaseStatusLabels = {
  pending: "待审核", confirming: "审核中", partial: "审核中", mixed: "已驳回", approved: "已审核", rejected: "已驳回",
} as const satisfies Record<DemandStatus, string>
const stockingBadges = {
  pending: reviewing,
  confirming: reviewing,
  partial: reviewing,
  mixed: badges.rejected, // 旧版批次中既有通过也有拒绝。
  rejected: badges.rejected,
  approved: badges.approved,
}

export function DemandStatusBadge({ status, confirmation, stockingSummary, purchase }: {
  status?: DemandStatus | null
  confirmation?: boolean
  stockingSummary?: boolean
  purchase?: boolean
}) {
  if (!status || !badges[status]) return <span className="text-muted-foreground">{purchase ? "状态未返回" : "—"}</span>
  const badgeStatus = purchase && status === "mixed" ? "rejected" : status
  const [label, style] = stockingSummary ? stockingBadges[badgeStatus] : badges[badgeStatus]
  const labels = purchase ? purchaseStatusLabels : confirmation ? confirmationLabels : undefined
  return (
    <Badge variant="outline" className={`gap-1.5 border-transparent py-1 ${style}`}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {labels?.[status] ?? label}
    </Badge>
  )
}
