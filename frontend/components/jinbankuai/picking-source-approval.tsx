"use client"

import { useState } from "react"
import { PickingDecisionSummary } from "@/components/jinbankuai/picking-decision-summary"
import { Button } from "@/components/ui/button"
import type { BuyerSourceDetail, PickingDecision } from "@/lib/jinbankuai/types"

export function PickingSourceApproval({
  source,
  knownDecision,
  canApprove,
  preview,
  collectRemark,
  unavailableReason,
  onApprove,
}: {
  source: BuyerSourceDetail
  knownDecision?: PickingDecision
  canApprove: boolean
  preview: boolean
  collectRemark: boolean
  unavailableReason: string | null
  onApprove: (remark: string | null) => void
}) {
  const [remark, setRemark] = useState("")
  const [previewDecision, setPreviewDecision] = useState<{ remark: string } | null>(null)
  const blockedReason = unavailableReason ?? (
    source.media.some((image) => image.is_current === true) ? null : "当前版本没有图片，请先核实"
  )
  const disabled = !canApprove || blockedReason !== null || previewDecision !== null
  const savedDecision = knownDecision ?? source.decision

  return (
    <section className="border-border mt-5 border-t pt-4" aria-label="商品组">
      <h3 className="font-semibold">商品组</h3>
      {canApprove && (
        <form className="mt-3 space-y-3" onSubmit={(event) => {
          event.preventDefault()
          if (disabled) return
          if (preview) setPreviewDecision({ remark: remark.trim() })
          else onApprove(collectRemark ? remark.trim() || null : null)
        }}>
          {collectRemark && (
            <label className="block space-y-1.5 text-sm font-medium">
              <span>商品组备注 <span className="text-muted-foreground text-xs font-normal">（选填）</span></span>
              <textarea
                value={remark}
                rows={3}
                maxLength={2000}
                disabled={disabled}
                onChange={(event) => setRemark(event.target.value)}
                className="border-border bg-card focus-visible:ring-ring block w-full resize-y rounded-lg border px-3 py-2 text-base font-normal focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 sm:text-sm"
              />
            </label>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="submit" className="min-h-11 sm:min-h-9" disabled={disabled}>{preview ? "同意" : "核对并同意"}</Button>
            {(blockedReason || preview) && (
              <p className="text-muted-foreground text-xs">{blockedReason ?? "本机预览"}</p>
            )}
          </div>
        </form>
      )}
      <div className="bg-muted/50 border-border mt-3 space-y-3 rounded-lg border p-3">
        {savedDecision && <PickingDecisionSummary source={source} known={knownDecision} />}
        {savedDecision?.remark && (
          <dl className="space-y-1 text-sm">
            <dt className="text-muted-foreground text-xs">商品组备注</dt>
            <dd className="break-words whitespace-pre-wrap">{savedDecision.remark}</dd>
          </dl>
        )}
        {previewDecision && (
          <div className="space-y-1 text-sm" role="status">
            <p className="text-success font-medium">已同意（本机预览）</p>
            {previewDecision.remark && (
              <p className="break-words whitespace-pre-wrap">{previewDecision.remark}</p>
            )}
          </div>
        )}
        {!savedDecision && !previewDecision && (
          <p className="text-muted-foreground text-sm">
            {source.decision === undefined ? "商品组同意记录暂未返回" : "无商品组同意记录"}
          </p>
        )}
      </div>
    </section>
  )
}
