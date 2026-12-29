"use client"

import { useCallback, useEffect } from "react"
import { RefreshCw } from "lucide-react"
import { DemandStatusBadge } from "@/components/jinbankuai/demand-status-badge"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import { Button } from "@/components/ui/button"
import { getStockingTrace, type StockingSummary } from "@/lib/jinbankuai/api"
import type { ApprovalPhase, ApprovalStep, StockingTrace } from "@/lib/jinbankuai/stocking-trace"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { styleImageUrl } from "@/lib/jinbankuai/style-image"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

const stages = {
  submission: "待审核采购需求",
  confirmation: "采购确认",
  review: "采购需求审核",
}

function ApprovalRecord({ step, showResult }: { step: ApprovalStep; showResult: boolean }) {
  const avatar = typeof step.actor_avatar_url === "string" ? styleImageUrl(step.actor_avatar_url) : null
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <OwnerBadge name={step.actor_name} avatarUrl={avatar} />
      {showResult && <DemandStatusBadge status={step.result} confirmation={step.stage === "confirmation"} />}
      <time dateTime={step.occurred_at} className="text-muted-foreground tabular ml-auto text-xs">
        {showRecordTime(step.occurred_at)}
      </time>
    </li>
  )
}

function ApprovalStage({ phase }: { phase: ApprovalPhase }) {
  const { stage, status, records } = phase
  const waiting = status === "pending" || status === "confirming"
  const showResults = records.length > 1 || status === "partial"
  return (
    <li aria-current={waiting ? "step" : undefined} className="flex min-w-0 flex-col gap-2 py-4 last:pb-0 sm:flex-row sm:items-start sm:gap-5">
      <div className="flex min-h-7 items-center justify-between gap-2 sm:w-48 sm:shrink-0">
        <strong className="font-medium">{stages[stage]}</strong>
        <DemandStatusBadge status={status} stockingSummary={!waiting} confirmation={waiting && stage === "confirmation"} />
      </div>
      {records.length > 0 && (
        <ol className="min-w-0 flex-1 space-y-2">
          {records.map(step => <ApprovalRecord key={step.line_no ?? "request"} step={step} showResult={showResults} />)}
        </ol>
      )}
    </li>
  )
}

export function ApprovalHistory({ trace, onRefresh }: { trace: StockingTrace; onRefresh: () => void }) {
  return (
    <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">审批追踪</h3>
        <Button variant="ghost" className="min-h-11 gap-1.5 px-2 text-xs md:min-h-9" onClick={onRefresh} aria-label="刷新申请进度">
          <RefreshCw aria-hidden="true" className="size-3.5" />刷新
        </Button>
      </div>
      <ol aria-label="申请进度记录" className="divide-border divide-y">
        {trace.phases.map(phase => <ApprovalStage key={phase.stage} phase={phase} />)}
        {!trace.phases.length && <li className="text-muted-foreground pt-4">暂无审批记录</li>}
      </ol>
    </div>
  )
}

export function StockingApprovalProgress({ request, onStatusChange }: { request: StockingSummary; onStatusChange: () => void }) {
  const load = useCallback((signal: AbortSignal) => getStockingTrace(request,
    AbortSignal.any([signal, AbortSignal.timeout(15000)])), [request])
  const { result, refresh } = useReadResult(load)
  useEffect(() => {
    if (result.status === "success" && request.status !== result.data.status) onStatusChange()
  }, [result, request.status, onStatusChange])
  if (result.status === "loading") return <p role="status" className="text-muted-foreground text-sm">正在读取申请进度…</p>
  if (result.status === "error") {
    return (
      <div className="space-y-3 text-sm">
        <p role="alert" className="text-danger-text">{result.message}</p>
        <Button variant="outline" className="min-h-11 md:min-h-9" onClick={refresh}>重新加载</Button>
      </div>
    )
  }
  return <ApprovalHistory trace={result.data} onRefresh={refresh} />
}
