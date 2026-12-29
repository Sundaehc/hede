import type { DemandDecision, DemandStatus, StockingDetail, StockingProgress, StockingProgressEvent, StockingSummary } from "./api"
import { isStockingTime, sameStockingTime, stockingMicros } from "./stocking-time"
import { IDENTITY_UUID } from "./style-identity"

type DetailLine = StockingDetail["lines"][number]
export type ApprovalStep = StockingProgressEvent & {
  stage: NonNullable<StockingProgressEvent["stage"]>
  result: DemandDecision
}
export type TrackedLine = DetailLine & { steps: ApprovalStep[] }
export type ApprovalPhase = { stage: ApprovalStep["stage"]; status: Exclude<DemandStatus, "mixed">; records: ApprovalStep[] }
export type StockingTrace = StockingProgress & { lines: TrackedLine[]; phases: ApprovalPhase[] }

const hasText = (value: unknown): value is string => typeof value === "string" && !!value.trim()
const optionalText = (value: unknown) => value == null || typeof value === "string"
const validLineNo = (value: number) => Number.isSafeInteger(value) && value >= 1 && value <= 200

export function validProgressEvent(event: StockingProgressEvent) {
  if (!hasText(event?.action) || !hasText(event.actor_name) || !isStockingTime(event.occurred_at) ||
      !optionalText(event.note) || !optionalText(event.demand_no) || !optionalText(event.goods_no)) return false
  if (event.scope === "request") {
    const numbers = event.line_nos
    return event.stage === "submission" && (event.result === "approved" || event.result === "rejected") &&
      event.line_no == null && event.goods_no == null && event.demand_no == null && Array.isArray(numbers) &&
      numbers.length > 0 && numbers.length <= 200 && numbers.every((n, i) => validLineNo(n) && (!i || n > numbers[i - 1]))
  }
  if (event.scope != null || event.line_nos != null || (event.line_no != null && !validLineNo(event.line_no))) return false
  return (event.stage == null && event.result == null) ||
    ((event.stage === "submission" || event.stage === "confirmation" || event.stage === "review") &&
      (event.result === "approved" || event.result === "rejected"))
}

// 新记录按阶段码读取。仅旧响应使用动作名，且同一行有送审记录才能认作采购确认。
function readStep(event: StockingProgressEvent, sent: boolean): ApprovalStep | null {
  let { stage, result } = event
  if (!stage || !result) {
    if (event.action === "提交采购确认") {
      stage = "submission"
      result = "approved"
    } else if (event.action === "审核通过" || event.action === "已驳回") {
      stage = sent ? "confirmation" : "review"
      result = event.action === "审核通过" ? "approved" : "rejected"
    } else return null
  }
  if (sent !== (stage === "confirmation")) return null
  if (event.demand_no != null && (stage === "submission" || result !== "approved" || !hasText(event.demand_no))) return null
  return { ...event, stage, result }
}

function matchesRecord(step: ApprovalStep | undefined, time?: string | null, actor?: string | null, note?: string | null) {
  if (!step) return time == null && actor == null && note == null
  if (!optionalText(note)) return false
  return (time == null || sameStockingTime(time, step.occurred_at)) && (actor == null || actor === step.actor_name) &&
    (note == null || step.note == null || step.note === note)
}

function matchesLine(line: TrackedLine) {
  const { status, steps } = line
  const first = steps[0]
  const forward = first?.stage === "submission" && first.result === "approved" ? first : undefined
  const final = forward ? steps[1] : first
  if (status != null && status !== (final?.result ?? (forward ? "confirming" : "pending"))) return false
  if (!matchesRecord(forward, line.forwarded_at, line.forwarded_by, line.forward_note) ||
      !matchesRecord(final, line.reviewed_at, line.reviewer_name, line.review_note)) return false
  if (line.demand_no != null && (final?.result !== "approved" || !hasText(line.demand_no) ||
      (final.demand_no != null && final.demand_no !== line.demand_no))) return false
  if (line.simulated != null && typeof line.simulated !== "boolean") return false
  if (line.simulated && (process.env.NODE_ENV !== "development" || process.env.NEXT_PUBLIC_JBK_PREVIEW !== "loopback")) return false
  if (line.confirmation_action != null || line.confirmation_note != null) {
    if (final?.stage !== "confirmation" || !optionalText(line.confirmation_note) ||
        (line.confirmation_action !== "submit" && line.confirmation_action !== "reject") ||
        (line.confirmation_action === "reject" && final.result === "approved" && !line.simulated)) return false
  }
  if (line.approved_quantity != null && (final?.result !== "approved" ||
      !Number.isSafeInteger(line.approved_quantity) || line.approved_quantity < 1)) return false
  if (line.approved_arrival_date != null && (final?.result !== "approved" || typeof line.approved_arrival_date !== "string" ||
      !isStockingTime(`${line.approved_arrival_date}T00:00:00Z`))) return false
  return true
}

// 一次审批只有一个展示记录。历史逐行操作按时间保留，不按姓名或货号合并。
function approvalPhases(lines: TrackedLine[], initial: ApprovalStep[], confirmations: ApprovalStep[], batch: DemandStatus) {
  const phases: ApprovalPhase[] = []
  function add(stage: ApprovalPhase["stage"], records: ApprovalStep[], waiting: boolean) {
    if (!records.length && !waiting) return
    const status = !records.length ? (stage === "confirmation" ? "confirming" : "pending")
      : records.some(record => record.result === "rejected") ? "rejected"
      : waiting ? "partial" : "approved"
    phases.push({ stage, status, records })
  }
  // 旧版详情可能没有逐行状态。无办理凭据的行不能计入已通过的阶段。
  const pending = batch === "pending" || lines.some(line => line.status === "pending" || (!line.steps.length && initial.length > 0))
  // 整单已驳回时，其他明细仍可能只有送审记录。
  const confirming = lines.some(line => line.status === "confirming" || (
    line.status == null && (batch === "confirming" || batch === "partial" || batch === "rejected") &&
    line.steps.length === 1 && line.steps[0].stage === "submission" && line.steps[0].result === "approved"
  ))
  const historical = initial.length > 0 && initial.every(record => record.stage === "review")
  add(historical ? "review" : "submission", initial, pending)
  add("confirmation", confirmations, confirming)
  return phases
}

// 两个只读接口可能跨过一次办理。只拼接匹配的记录，批次状态始终取进度接口。
export function assembleStockingTrace(summary: StockingSummary, detail: StockingDetail, progress: StockingProgress): StockingTrace | null {
  const ids = [summary.request_id, detail.request_id, progress.request_id].filter(id => id != null)
  if (ids.some(id => typeof id !== "string" || !IDENTITY_UUID.test(id) || id !== ids[0]) ||
      (detail.status != null && detail.status !== progress.status) || detail.lines.length !== summary.line_count) return null
  const lines: TrackedLine[] = detail.lines.map(line => ({ ...line, steps: [] })).sort((a, b) => a.line_no - b.line_no)
  if (lines.some((line, i) => line.line_no !== i + 1 || !hasText(line.goods_no) || !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1 || typeof line.expected_arrival_date !== "string" || !isStockingTime(`${line.expected_arrival_date}T00:00:00Z`))) return null

  const initial: ApprovalStep[] = []
  const confirmations: ApprovalStep[] = []
  let previous = stockingMicros(progress.submitted_at)
  for (const [index, event] of progress.events.entries()) {
    const time = stockingMicros(event.occurred_at)
    if (time == null || previous == null || time < previous) return null
    previous = time
    if (event.scope === "request") {
      const step = readStep(event, false)
      const numbers = event.line_nos
      if (!step || !numbers?.length || initial.some(record => record.scope === "request")) return null
      let targets = lines.filter(line => !line.steps.length)
      if (numbers.length < targets.length) {
        // 历史拆分申请保留已锁定的待审行。仅在原单、整单状态与实际办理凭据均可核对时跳过这些行。
        const status = lines.some(line => line.status === "rejected") ? "rejected" : "partial"
        if (ids.length !== 3 || detail.status !== status || progress.status !== status) return null
        targets = targets.filter(line => line.status !== "pending")
        if (targets.some(line => !line.status || (step.result === "approved"
          ? !line.forwarded_by || !line.forwarded_at : !line.reviewer_name || !line.reviewed_at))) return null
      }
      if (numbers.length !== targets.length || targets.some((line, i) => line.line_no !== numbers[i])) return null
      for (const line of targets) line.steps.push(step)
      initial.push(step)
      continue
    }
    if (event.line_no == null) {
      if (index !== 0 || event.stage != null || event.action !== "提交申请" ||
          !sameStockingTime(event.occurred_at, progress.submitted_at)) return null
      continue
    }
    const line = lines[event.line_no - 1]
    if (!line || event.goods_no !== line.goods_no) return null
    const sent = line.steps[0]?.stage === "submission" && line.steps[0].result === "approved"
    if (line.steps.length && (!sent || line.steps.length > 1)) return null
    const step = readStep(event, sent)
    if (!step) return null
    line.steps.push(step)
    if (step.stage === "confirmation") confirmations.push(step)
    else initial.push(step)
  }
  if (!lines.every(matchesLine)) return null
  return { ...progress, lines, phases: approvalPhases(lines, initial, confirmations, progress.status) }
}
