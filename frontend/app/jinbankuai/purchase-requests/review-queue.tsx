"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import {
  ApiError, canStartPurchaseReview, isDirectConfirmation, getReviewPanel, matchesPurchaseAction, matchesSubmission, readPurchaseRequest, submitPurchaseAction, validSubmissionTargets,
  type AwaitingConfirmation, type PendingStockingRequest, type PurchaseAction, type PurchaseReview, type RequestReceipt, type ReviewedDemand,
} from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { MAX_QUANTITY, readArrivalDate } from "../stocking-requests/new/stocking-session"
import { DemandSummary, demandKey } from "./demand-list"
import { SizePreview } from "./review-sizes"

type ReviewBody = PurchaseReview | PurchaseAction
type Actionable = PendingStockingRequest | AwaitingConfirmation
type ReviewDraft = { qty: string; arrival: string; approvalNote: string; rejectionReason: string }
const draftKey = (line: Actionable) => `${demandKey(line)}:${line.revision}`

function canActOn(line: Actionable, body: PurchaseAction) {
  if (line.request_id !== body.source_request_id || line.revision !== body.expected_revision) return false
  if ("scope" in body || "scope" in line) {
    return "scope" in body && "scope" in line && canStartPurchaseReview(line) && matchesSubmission(line, body)
  }
  return "approved_quantity" in body && line.line_no === body.line_no && line.status === "confirming" && line.can_confirm === true
}

function reviewResultMatches(item: ReviewedDemand, body: PurchaseReview) {
  return item.request_id === body.source_request_id && item.line_no === body.line_no && item.status === body.decision &&
    item.approved_quantity === body.approved_quantity && item.approved_arrival_date === body.approved_arrival_date &&
    typeof item.review_note === "string" && item.review_note.trim() === body.review_note.trim()
}

// Only the confirmed write is persisted. An uncertain response survives navigation and refresh.
function readUnverified(key: string, account: string) {
  const raw = sessionStorage.getItem(key)
  if (!raw) return null
  const body = JSON.parse(raw) as ReviewBody
  const invalid = new Error("审核回执记录不完整")
  if (!body || body.expected_reviewer_open_id !== account || !IDENTITY_UUID.test(body.request_id) ||
      !IDENTITY_UUID.test(body.source_request_id) ||
      !Number.isSafeInteger(body.expected_revision) || body.expected_revision < 1 || typeof body.review_note !== "string" ||
      body.review_note.length > 2000) throw invalid
  if ("scope" in body) {
    if (body.scope !== "request" || !validSubmissionTargets(body, true) || !("action" in body) || "line_no" in body ||
        "approved_quantity" in body || "approved_arrival_date" in body) throw invalid
  } else if ("targets" in body || !Number.isSafeInteger(body.line_no) || body.line_no < 1 || body.line_no > 200) throw invalid
  if ("action" in body) {
    if ("decision" in body || !["submit", "reject"].includes(body.action) || (body.action === "reject" && !body.review_note.trim()) ||
        ("approved_quantity" in body) !== ("approved_arrival_date" in body)) throw invalid
  } else if (body.decision === "rejected") {
    if (body.approved_quantity !== null || body.approved_arrival_date !== null || !body.review_note.trim()) throw invalid
    return body
  } else if (body.decision !== "approved") throw invalid
  if ("approved_quantity" in body && (!Number.isSafeInteger(body.approved_quantity) || Number(body.approved_quantity) < 1 ||
      Number(body.approved_quantity) > MAX_QUANTITY || typeof body.approved_arrival_date !== "string" || !body.approved_arrival_date ||
      readArrivalDate(body.approved_arrival_date) !== body.approved_arrival_date)) throw invalid
  return body
}

function OriginalReview({ body }: { body: ReviewBody }) {
  const stage = "scope" in body ? "运营备货申请" : "action" in body ? "approved_quantity" in body ? "采购确认" : "待审明细" : "历史审核"
  const reject = "action" in body ? body.action === "reject" : body.decision === "rejected"
  return (
    <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
      <p>{stage} · {"scope" in body ? `${body.targets.length} 条待审明细` : `第 ${body.line_no} 行`} · {reject ? "驳回" : "提交"}</p>
      {"approved_quantity" in body && body.approved_quantity != null && <p>{body.approved_quantity} 双 · {body.approved_arrival_date} 到货</p>}
      {"scope" in body && <SizePreview rows={body.targets} />}
      {body.review_note && <p className="max-h-28 overflow-y-auto whitespace-pre-wrap">{body.review_note}</p>}
      <p className="text-muted-foreground text-xs">来源申请 {body.source_request_id}</p>
      <p className="text-muted-foreground text-xs">审核请求 {body.request_id}</p>
    </div>
  )
}

export function useReviewSubmission(account: string, onComplete: (item: ReviewedDemand | AwaitingConfirmation | RequestReceipt) => void,
  onConflict: (body: ReviewBody) => void, selected?: Actionable | Actionable[]) {
  const env = process.env.BUYER_DRAFT_SCOPE
  const key = account && env ? `jinbankuai:review-demand:v1:${env}:${account}` : null
  // Unsent edits stay in this account's mounted workspace, scoped to one exact revision.
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({})
  function discardDraft(body: ReviewBody) {
    if ("scope" in body) return
    setDrafts(current => {
      const next = { ...current }
      delete next[`${body.source_request_id}:${body.line_no}:${body.expected_revision}`]
      return next
    })
  }
  // PurchaseWorkspace remounts for every account. Never restore another account's draft.
  const [{ readyKey, initialPending }] = useState(() => {
    try {
      if (key) return { readyKey: key, initialPending: readUnverified(key, account) }
    } catch { /* Keep writes disabled until the original request can be checked. */ }
    return { readyKey: null, initialPending: null }
  })
  const [pending, setPending] = useState<ReviewBody | null>(initialPending)
  const [action, setAction] = useState<"send" | "check" | "retry" | null>(null)
  const [canRetry, setCanRetry] = useState(false)
  const [confirmRetry, setConfirmRetry] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const candidates = Array.isArray(selected) ? selected : selected ? [selected] : []
  const retryHere = pending && "action" in pending && canRetry ? candidates.find(line => canActOn(line, pending)) : undefined
  const canEndCheck = canRetry && !retryHere && pending && "action" in pending
  const [error, setError] = useState(readyKey ? "" : "无法读取本次会话的审核记录，暂不能提交。请先核对浏览器会话存储。")
  const active = useRef<string | null>(null)
  const writing = useRef(false)

  useEffect(() => {
    active.current = key
    return () => { active.current = null }
  }, [key, account])

  // The original target may already be locked or completed on another client.
  function endCheck() {
    if (!key || key !== active.current || key !== readyKey || !canEndCheck || !confirmEnd || writing.current) return
    setConfirmEnd(false)
    try {
      const saved = readUnverified(key, account)
      if (saved?.request_id !== pending.request_id) {
        setPending(saved)
        setCanRetry(false)
        setError("待核对记录已变化，请重新核对。")
        return
      }
      sessionStorage.removeItem(key)
      setPending(null)
      setCanRetry(false)
      setError("已结束本次核对，未重新提交审核。")
    } catch { setError("未能结束核对，请检查浏览器会话存储。") }
  }

  async function submit(body: ReviewBody, mode: "send" | "check" | "retry") {
    if (!key || writing.current || active.current !== key || readyKey !== key || body.expected_reviewer_open_id !== account ||
        (mode === "send" ? !!pending : body !== pending || (mode === "retry" && (!retryHere || !confirmRetry)))) return
    // A previous one-step decision is only eligible for receipt lookup.
    if (mode !== "check" && (!("action" in body) || !candidates.some(line => canActOn(line, body)))) return
    writing.current = true
    setAction(mode)
    setConfirmRetry(false)
    setConfirmEnd(false)
    setCanRetry(false)
    setError("")
    try {
      if (mode === "send") {
        const existing = readUnverified(key, account)
        if (existing) {
          setPending(existing)
          setAction(null)
          writing.current = false
          return
        }
        sessionStorage.setItem(key, JSON.stringify(body))
      }
    } catch {
      setError("无法保存待核对记录，尚未提交。请检查浏览器会话存储。")
      setAction(null)
      writing.current = false
      return
    }
    setPending(body)
    try {
      if (mode === "retry" && retryHere?.status === "pending") {
        const panel = await getReviewPanel(retryHere, AbortSignal.timeout(15000))
        if (key !== active.current) return
        if (!panel.can_submit) throw new ApiError("当前需求未开放提交和驳回。", 403)
        if ("scope" in body && body.action === "submit" && panel.size_breakdown_required !== true) {
          setCanRetry(true)
          setError("当前服务尚未启用逐行配码，未重发审核。请刷新后重新核对。")
          return
        }
      }
      const result = mode !== "check" && "action" in body
        ? await submitPurchaseAction(body, AbortSignal.timeout(20000))
        : await readPurchaseRequest(body.request_id, AbortSignal.timeout(15000))
      if (key !== active.current) return
      if (result.kind === "create" || result.request_id !== body.request_id || (result.kind === "review"
        ? !("decision" in body) || !reviewResultMatches(result.item, body)
        : !("action" in body) || !matchesPurchaseAction(result, body))) throw new Error("返回的审核结果与确认内容不一致")
      if (readUnverified(key, account)?.request_id === body.request_id) sessionStorage.removeItem(key)
      setPending(null)
      discardDraft(body)
      onComplete("scope" in result ? result : result.item)
    } catch (reason) {
      if (active.current !== key) return
      const failure = reason instanceof ApiError ? reason : null
      const missing = mode === "check" && failure?.status === 404 &&
        (failure.payload as { code?: string } | undefined)?.code === "purchase_request_not_found"
      // 旧逐行审核及整单未配码的提交仅回读，明确未找到时改用新版办理。
      const unsized = missing && "scope" in body && !validSubmissionTargets(body)
      const migrated = missing && "action" in body && !("scope" in body) && !("approved_quantity" in body) &&
        candidates.some(line => "scope" in line && line.request_id === body.source_request_id)
      if (missing && "action" in body && !migrated && !unsized) {
        setCanRetry(true)
        const tab = "approved_quantity" in body ? "采购确认" : "待审核采购需求"
        setError(candidates.some(line => canActOn(line, body))
          ? `未查到原审核记录。请在「${tab}」核对原需求后按原编号重试。`
          : `未查到原审核记录。请在「${tab}」核对原需求。已锁定或办结的需求可结束核对。`)
      } else if (failure && (missing || (mode !== "check" && [400, 401, 403, 404, 405, 409, 422].includes(failure.status)))) {
        try {
          if (readUnverified(key, account)?.request_id === body.request_id) sessionStorage.removeItem(key)
          setPending(null)
          setError(unsized ? "未查到原审核记录，请重新打开申请，逐行配码后提交。"
            : migrated ? "未查到原单行审核记录，请重新核对整份申请的待审明细后办理。"
            : missing ? "未查到旧版审核记录，请在待审核采购需求中核对原明细，按新流程办理。" : failure.message)
          if (failure.status === 409) {
            discardDraft(body)
            onConflict(body)
          }
        } catch { setError("未能清理待核对记录，请保留当前页面并核对。") }
      } else {
        setError(mode === "check" ? "暂时无法核实原审核结果，请稍后再查。" : "提交结果暂未确认，请先查询原审核记录。")
      }
    } finally {
      writing.current = false
      if (active.current === key) setAction(null)
    }
  }

  return {
    locked: !key || readyKey !== key || !!pending || !!action,
    busy: !!action,
    send: (body: PurchaseAction) => submit(body, "send"),
    drafts,
    saveDraft: (line: Actionable, draft: ReviewDraft) => {
      setDrafts(current => ({ ...current, [draftKey(line)]: draft }))
    },
    notice: (error || pending) && (
      <div className="border-warning/25 bg-warning/5 flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm">
        <div role="status" className="mr-auto min-w-0 space-y-2 [overflow-wrap:anywhere]">
          <p>{error || (action ? "正在核对本次审核…" : "有一笔采购审核待核对，请先查询结果。")}</p>
          {pending && !action && <OriginalReview body={pending} />}
        </div>
        {pending && <Button disabled={!!action} variant="outline" onClick={() => void submit(pending, "check")}>查询审核结果</Button>}
        {retryHere && <Button disabled={!!action} onClick={() => setConfirmRetry(true)}>按原编号重试</Button>}
        {canEndCheck && <Button disabled={!!action} variant="outline" onClick={() => setConfirmEnd(true)}>结束核对</Button>}
        {canEndCheck && confirmEnd && <ConfirmationDialog open title="结束这笔审核的核对？" onClose={() => setConfirmEnd(false)}>
          <OriginalReview body={pending} />
          <p className="mt-3">请核对原申请的当前状态。确认后将清除本机这笔待核对记录。</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmEnd(false)}>取消</Button>
            <Button onClick={endCheck}>确认结束核对</Button>
          </div>
        </ConfirmationDialog>}
        {pending && retryHere && confirmRetry && <ConfirmationDialog open title="确认重试原审核" onClose={() => setConfirmRetry(false)}>
          <p className="mb-2 font-semibold">{"scope" in retryHere ? "运营备货申请" : retryHere.goods_no} · {retryHere.applicant_name}</p>
          <OriginalReview body={pending} />
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmRetry(false)}>取消</Button>
            <Button onClick={() => void submit(pending, "retry")}>确认重试</Button>
          </div>
        </ConfirmationDialog>}
        {error && !pending && !!readyKey && <Button variant="ghost" onClick={() => setError("")}>知道了</Button>}
      </div>
    ),
  }
}

type Submission = ReturnType<typeof useReviewSubmission>

export function ConfirmPurchaseDialog({ line, action, account, submission, onClose }: {
  line: AwaitingConfirmation; action: PurchaseAction["action"]; account: string; submission: Submission; onClose: () => void
}) {
  const [error, setError] = useState("")
  const reject = action === "reject"
  const draft = submission.drafts[draftKey(line)] ?? {
    qty: String(line.quantity), arrival: line.expected_arrival_date, approvalNote: "", rejectionReason: "",
  }
  const note = reject ? draft.rejectionReason : draft.approvalNote
  function edit(changes: Partial<ReviewDraft>) {
    submission.saveDraft(line, { ...draft, ...changes })
    setError("")
  }
  function confirm(event: FormEvent) {
    event.preventDefault()
    if (submission.locked || !line.can_confirm) return
    if (reject && !note.trim()) { setError("请填写驳回原因。"); return }
    if (!/^\d+$/.test(draft.qty) || Number(draft.qty) < 1 || Number(draft.qty) > line.quantity || !readArrivalDate(draft.arrival)) {
      setError("请检查拟确认数量和到货日期。")
      return
    }
    void submission.send({ request_id: newPickingRequestId(), expected_reviewer_open_id: account,
      source_request_id: line.request_id, line_no: line.line_no, expected_revision: line.revision,
      action, review_note: note.trim(), approved_quantity: Number(draft.qty), approved_arrival_date: draft.arrival })
  }
  const control = "min-h-11 md:min-h-9"
  return (
    <ConfirmationDialog open title={reject ? "采购确认 · 驳回" : "采购确认 · 提交"} onClose={onClose} busy={submission.busy} stickyHeader>
      <form className="space-y-4 text-sm" onSubmit={confirm}>
        <DemandSummary line={line} />
        <div className="border-border bg-muted/40 grid grid-cols-3 gap-3 rounded-lg border px-4 py-3">
          {([["总库存", line.inventory_quantity], ["近 7 天销量", line.sales_7d], ["近 30 天销量", line.sales_30d]] as const).map(([label, value]) => (
            <dl key={label} className="min-w-0"><dt className="text-muted-foreground text-xs">{label}</dt><dd className="tabular mt-1 font-semibold">{value ?? "—"}</dd></dl>
          ))}
        </div>
        {isDirectConfirmation(line) && <p className="text-muted-foreground">商品组新增，免初审，直接进入采购确认</p>}
        {line.forward_note && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]"><span className="text-muted-foreground mr-3">审核意见</span>{line.forward_note}</p>}
        <fieldset className="border-border grid min-w-0 gap-4 border-t pt-4 sm:grid-cols-2" disabled={submission.locked}>
          <label className="grid min-w-0 gap-1.5">拟确认数量（双）
            <Input required type="number" min={1} max={line.quantity} step={1} inputMode="numeric" value={draft.qty}
              className={`${control} tabular`} onChange={event => edit({ qty: event.target.value })} />
          </label>
          <label className="grid min-w-0 gap-1.5">拟确认到货日期
            <Input required type="date" max="9999-12-31" value={draft.arrival} className={`${control} tabular`}
              onChange={event => edit({ arrival: event.target.value })} />
          </label>
          <label className="grid gap-1.5 sm:col-span-2">{reject ? "驳回原因" : "确认意见（选填）"}
            <textarea maxLength={2000} required={reject} value={note} rows={2}
              onChange={event => edit(reject ? { rejectionReason: event.target.value } : { approvalNote: event.target.value })}
              placeholder={reject ? "填写驳回原因，供申请人核对" : "可补充采购数量或到货安排"}
              className="border-input focus-visible:ring-ring/50 min-h-16 w-full resize-y rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-[3px] md:text-sm" />
          </label>
        </fieldset>
        {line.simulated && <p className="text-muted-foreground text-xs leading-5">本机演示会随机返回「同意」或「拒绝」，实际操作将单独记录。</p>}
        {error && <p role="alert" className="text-danger-text">{error}</p>}
        {submission.notice}
        <div className="flex justify-end gap-2">
          <Button variant="outline" className={control} disabled={submission.busy} onClick={onClose}>取消</Button>
          <Button type="submit" className={control} disabled={submission.locked}>{submission.busy ? "处理中…" : reject ? "确认驳回" : "确认提交"}</Button>
        </div>
      </form>
    </ConfirmationDialog>
  )
}
