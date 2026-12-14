import { Badge } from "@/components/jinbankuai/ui/badge"
import { hasCurrentPickingDecision } from "@/lib/jinbankuai/buyer-picking"
import { displayStyleNo } from "@/lib/jinbankuai/style-detail"
import type { BuyerSourceItem, PickingDecision } from "@/lib/jinbankuai/types"
import { PickingCompletionRecord } from "./picking-completion-record"

export function PickingDecisionSummary({
  source,
  known,
  compact = false,
}: {
  source: BuyerSourceItem
  known?: PickingDecision
  compact?: boolean
}) {
  const decision = known ?? source.decision
  if (!decision) return null
  const missing = !source.decision
  const current = !missing && hasCurrentPickingDecision(source)
  return (
    <div className="space-y-1.5 text-xs" aria-label="选款同意记录">
      <Badge variant={current ? "secondary" : "outline"}>
        {missing ? "同意记录待核实" : current ? "已同意选款" : "已有同意记录"}
      </Badge>
      <PickingCompletionRecord decision={decision} />
      {missing ? (
        <p className="text-muted-foreground">
          本次未返回结论，保留先前记录，请刷新核对
        </p>
      ) : (
        !current && (
          <p className="text-muted-foreground">
            记录对应版本 {decision.source_revision}，需重新核对当前资料
          </p>
        )
      )}
      {!compact && (
        <p className="text-muted-foreground">
          {decision.style_no ? `关联款 ${displayStyleNo(decision.style_no)}` : "同意结论已记录，待关联正式款号"}
        </p>
      )}
    </div>
  )
}
