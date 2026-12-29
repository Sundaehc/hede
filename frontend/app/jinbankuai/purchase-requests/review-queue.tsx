"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import {
  ApiError, canStartPurchaseReview, getPurchaseConfirmationDetail, getReviewPanel, matchesPurchaseAction, matchesSubmission,
  lookupPurchaseReceipt, purchaseConfirmationBlockReason, submitPurchaseAction, validSubmissionTargets,
  type AwaitingConfirmation, type PendingStockingRequest, type PurchaseAction, type PurchaseReview, type RequestReceipt, type ReviewedDemand,
} from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { MAX_QUANTITY, readArrivalDate } from "../stocking-requests/new/stocking-session"
import { ConfirmationProductDetails, useConfirmationProductDetails } from "./confirmation-product-details"
import { DemandSummary, demandKey } from "./demand-list"
import { SizePreview } from "./review-sizes"
import { useDemandApplicant } from "./use-purchase-avatars"

type ReviewBody = PurchaseReview | PurchaseAction
type Actionable = PendingStockingRequest | AwaitingConfirmation
type ReviewMode = "send" | "check" | "retry" | "end"
type ReviewDraft = { qty: string; arrival: string; approvalNote: string; rejectionReason: string }
const draftKey = (line: Actionable) => `${demandKey(line)}:${line.revision}`

function canActOn(line: Actionable, body: PurchaseAction) {
  if (line.request_id !== body.source_request_id || line.revision !== body.expected_revision) return false
  if ("scope" in body || "scope" in line) {
    return "scope" in body && "scope" in line && canStartPurchaseReview(line) && matchesSubmission(line, body)
  }
  return "approved_quantity" in body && body.approved_quantity > 0 && body.approved_quantity <= line.quantity &&
    line.line_no === body.line_no && line.status === "confirming" && line.can_confirm === true
}

function reviewResultMatches(item: ReviewedDemand, body: PurchaseReview) {
  return item.request_id === body.source_request_id && item.line_no === body.line_no && item.status === body.decision &&
    item.approved_quantity === body.approved_quantity && item.approved_arrival_date === body.approved_arrival_date &&
    typeof item.review_note === "string" && item.review_note.trim() === body.review_note.trim()
}

async function checkRetryTarget(line: Actionable, body: PurchaseAction) {
  const signal = AbortSignal.timeout(15000)
  if ("can_confirm" in line) {
    const detail = await getPurchaseConfirmationDetail(line, signal)
    return purchaseConfirmationBlockReason(line, detail)
  }
  const panel = await getReviewPanel(line, signal)
  if (panel.can_submit !== true) return "当前需求未开放提交和驳回。"
  if (body.action === "submit" && panel.size_breakdown_required !== true) return "当前服务尚未启用逐行配码。"
  return null
}

// Only the confirmed write is persisted. An uncertain response survives navigation and refresh.
function readUnverified(key: string, account: string) {
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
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

function RetryApplicant({ line }: { line: Actionable }) {
  const avatar = useDemandApplicant(line)
  return <OwnerBadge name={line.applicant_name} avatarUrl={avatar} />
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
  const { recheck } = useAuthSession()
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
  const [action, setAction] = useState<ReviewMode | null>(null)
  const [missing, setMissing] = useState(false)
  const [confirmRetry, setConfirmRetry] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  // 详情已撤权或版本变化时，旧分页中的同一对象不再提供重试，刷新列表后重新判定。
  const [unavailable, setUnavailable] = useState<Actionable | null>(null)
  const candidates = Array.isArray(selected) ? selected : selected ? [selected] : []
  const retryHere = pending && "action" in pending && missing ? candidates.find(line => line !== unavailable && canActOn(line, pending)) : undefined
  const canEndCheck = missing && !retryHere && pending !== null
  const [error, setError] = useState(readyKey ? "" : "无法读取本次会话的审核记录，暂不能提交。请先核对浏览器会话存储。")
  const active = useRef<string | null>(null)
  const writing = useRef(false)

  useEffect(() => {
    active.current = key
    return () => { active.current = null }
  }, [key, account])

  async function submit(body: ReviewBody, mode: ReviewMode) {
    if (!key || writing.current || active.current !== key || readyKey !== key || body.expected_reviewer_open_id !== account ||
        (mode === "send" ? !!pending : body !== pending)) return
    if (mode === "end" && (!canEndCheck || !confirmEnd)) return
    if (mode === "retry" && (!retryHere || !confirmRetry)) return
    if (mode === "send" && (!("action" in body) || !candidates.some(line => canActOn(line, body)))) return
    const serialized = JSON.stringify(body)
    const stillCurrent = () => {
      if (active.current !== key) return false
      if (sessionStorage.getItem(key) === serialized) return true
      setPending(readUnverified(key, account))
      setMissing(false)
      setError("待核对记录已变化，请重新核对。")
      return false
    }
    setConfirmRetry(false)
    setConfirmEnd(false)
    setMissing(false)
    setError("")
    try {
      if (mode === "send") {
        const existing = readUnverified(key, account)
        if (existing) {
          setPending(existing)
          return
        }
        sessionStorage.setItem(key, serialized)
      } else if (!stillCurrent()) return
    } catch {
      setError("无法保存待核对记录，尚未提交。请检查浏览器会话存储。")
      return
    }
    writing.current = true
    setAction(mode)
    setPending(body)
    try {
      // 第一次回读可能早于写入事务提交。结束或重试时再查本人回执，优先使用迟到的结果。
      const user = mode === "send" ? null : await recheck()
      if (mode !== "send" && user?.open_id !== account) {
        if (active.current === key) setError("无法确认原审核账号，请使用办理时的飞书账号继续核对。")
        return
      }
      if (mode !== "send" && !stillCurrent()) return
      let result = mode === "send" ? null : await lookupPurchaseReceipt(body.request_id)
      if (mode !== "send" && !stillCurrent()) return
      if (!result && mode === "check") {
        setMissing(true)
        const legacy = !("action" in body) || ("scope" in body ? !validSubmissionTargets(body) : !("approved_quantity" in body))
        const tab = "approved_quantity" in body ? "采购确认" : "待审核采购需求"
        setError(legacy ? "暂未查到旧版审核记录，请核对原申请。旧版操作不能重发。"
          : `暂未查到审核记录。请在「${tab}」核对原需求，仍可办理时可按原编号重试。`)
        return
      }
      if (!result && mode === "end") {
        sessionStorage.removeItem(key)
        setPending(null)
        setError("仍未查到回执，已结束本机核对。请刷新列表确认办理状态。")
        return
      }
      if (!result && "action" in body) {
        if (mode === "retry") {
          if (!retryHere) return
          const access = user?.purchase_access
          if (("scope" in body ? access?.can_read_reviews : access?.can_read_confirmations) !== true) {
            setUnavailable(retryHere)
            setError("当前账号的办理权限已变化，未重发审核。请刷新列表后核对原结果。")
            return
          }
          const reason = await checkRetryTarget(retryHere, body)
          if (!stillCurrent()) return
          if (reason) {
            setUnavailable(retryHere)
            setError(`${reason}未重发审核，请刷新列表后核对原结果。`)
            return
          }
        }
        result = await submitPurchaseAction(body, AbortSignal.timeout(20000))
        if (!stillCurrent()) return
      }
      if (!result) return
      if (result.kind === "create" || result.request_id !== body.request_id || (result.kind === "review"
        ? !("decision" in body) || !reviewResultMatches(result.item, body)
        : !("action" in body) || !matchesPurchaseAction(result, body))) throw new Error("返回的审核结果与确认内容不一致")
      sessionStorage.removeItem(key)
      setPending(null)
      discardDraft(body)
      onComplete("scope" in result ? result : result.item)
    } catch (reason) {
      if (active.current !== key) return
      const failure = reason instanceof ApiError ? reason : null
      // 面板、商品资料或重试失败都不能证明首次操作失败，保留原记录继续核对。
      if (mode === "send" && failure && [400, 401, 403, 405, 409, 422].includes(failure.status)) {
        try {
          if (!stillCurrent()) return
          sessionStorage.removeItem(key)
          setPending(null)
          setError(failure.message)
          if (failure.status === 409) {
            discardDraft(body)
            onConflict(body)
          }
        } catch { setError("未能清理待核对记录，请保留当前页面并核对。") }
      } else if (mode === "retry" && failure) {
        if (retryHere && [403, 409].includes(failure.status)) setUnavailable(retryHere)
        setError(`${failure.message} 请刷新列表后核对原结果。`)
      } else {
        setError(mode === "check" || mode === "end" ? "暂时无法核实原审核结果，请稍后再查。" : "提交结果暂未确认，请先查询原审核记录。")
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
          <p className="mt-3">将再查一次原审核结果。仍未查到时只清除本机记录，原审核可能还在处理中，结束核对不会撤销审核。</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmEnd(false)}>取消</Button>
            <Button onClick={() => void submit(pending, "end")}>确认结束核对</Button>
          </div>
        </ConfirmationDialog>}
        {pending && retryHere && confirmRetry && <ConfirmationDialog open title="确认重试原审核" onClose={() => setConfirmRetry(false)}>
          <div className="mb-2 flex flex-wrap items-center gap-2 font-semibold">
            {"scope" in retryHere ? "运营备货申请" : retryHere.goods_no}
            <RetryApplicant line={retryHere} />
          </div>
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

export function ConfirmPurchaseDialog({ line, showLine, submitterAvatar, action, account, submission, onClose }: {
  line: AwaitingConfirmation; action: PurchaseAction["action"]; account: string; submission: Submission; onClose: () => void
  showLine?: boolean; submitterAvatar?: string | null
}) {
  const [error, setError] = useState("")
  const details = useConfirmationProductDetails(line)
  const reason = details.result.status === "success" ? purchaseConfirmationBlockReason(line, details.result.data) : null
  const blocked = submission.locked || details.result.status !== "success" || !!reason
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
    if (blocked) return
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
        <DemandSummary line={line} showLine={showLine} submitterAvatar={submitterAvatar} />
        <ConfirmationProductDetails {...details} />
        {reason && <p role="alert" className="text-danger-text">{reason}</p>}
        <fieldset className="border-border grid min-w-0 gap-4 border-t pt-4 sm:grid-cols-2" disabled={blocked}>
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
          <Button type="submit" className={control} disabled={blocked}>{submission.busy ? "处理中…" : reject ? "确认驳回" : "确认提交"}</Button>
        </div>
      </form>
    </ConfirmationDialog>
  )
}
