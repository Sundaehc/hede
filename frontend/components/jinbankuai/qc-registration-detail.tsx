"use client"

import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"
import { RefreshCw, UserPlus } from "lucide-react"

import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import {
  ApiError,
  assignQc,
  getQcAssignmentRequest,
  getQcRegistration,
} from "@/lib/jinbankuai/api"
import { show } from "@/lib/jinbankuai/fields"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import {
  forgetPendingQcAssignment,
  matchesQcAssignment,
  QC_PENDING_CHANGED,
  readPendingQcAssignments,
  savePendingQcAssignment,
  type PendingQcAssignment,
} from "@/lib/jinbankuai/qc-pending"
import { qcRegistrationReason } from "@/lib/jinbankuai/qc-registration"
import type { QcAssignmentResult, QcPerson } from "@/lib/jinbankuai/qc-registration-types"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

import { OwnerBadge } from "./owner-badges"
import { QcPersonPicker } from "./qc-person-picker"
import { StylePurchaseOrders } from "./style-purchase-orders"

function usePendingAssignments() {
  const [state, setState] = useState<{
    entries: PendingQcAssignment[]
    error: string | null
    ready: boolean
  }>({
    entries: [],
    error: null,
    ready: false,
  })
  useEffect(() => {
    function read() {
      try {
        setState({
          entries: readPendingQcAssignments(),
          error: null,
          ready: true,
        })
      } catch {
        setState({
          entries: [],
          error: "无法读取待核对的分配记录，请联系管理员。",
          ready: true,
        })
      }
    }
    read()
    window.addEventListener(QC_PENDING_CHANGED, read)
    return () => window.removeEventListener(QC_PENDING_CHANGED, read)
  }, [])
  return state
}

export function QcPendingAssignments({
  onOpen,
}: {
  onOpen: (permanentId: string) => void
}) {
  const { entries, error } = usePendingAssignments()
  if (!entries.length && !error) return null
  return (
    <section
      className="surface-panel space-y-2 p-4 text-sm"
      aria-label="待核对的分配请求"
    >
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {entries.map((entry) => (
        <div
          key={entry.requestId}
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <span className="break-all">
            款号 {entry.styleNo} 的分配结果待核对
          </span>
          <Button variant="outline" onClick={() => onOpen(entry.permanentId)}>
            核对结果
          </Button>
        </div>
      ))}
    </section>
  )
}

export function QcRegistrationDetail({
  reference,
  onClose,
  onAssigned,
}: {
  reference: string
  onClose: () => void
  onAssigned?: () => void
}) {
  const load = useCallback(
    (signal: AbortSignal) => getQcRegistration(reference, { signal }),
    [reference],
  )
  const { result, refresh } = useReadResult(load)
  const { state: session, recheck } = useAuthSession()
  const { entries, error: storageError, ready } = usePendingAssignments()
  const [openAssignment, setOpenAssignment] = useState(false)
  const [person, setPerson] = useState<QcPerson | null>(null)
  const [evidence, setEvidence] = useState("")
  const [correctionRevision, setCorrectionRevision] = useState<number | null>(null)
  const [correctionReason, setCorrectionReason] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [reviewed, setReviewed] = useState<{ total: number } | null>(null)
  const onPurchaseReviewChange = useCallback(
    (value: { total: number } | null) => {
      setReviewed(value)
      if (!value) setConfirmed(false)
    },
    [],
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [assigned, setAssigned] = useState<QcAssignmentResult | null>(null)
  const inFlight = useRef(false)
  const pending = entries.find(
    (entry) => entry.permanentId.toLowerCase() === reference.toLowerCase(),
  )
  const detail = result.status === "success" ? result.data : null
  const allPagesReviewed =
    detail != null && reviewed?.total === detail.purchase_context.detail_count
  const correcting = correctionRevision !== null
  const canEdit = ready && !storageError && !pending
  const canAssign = canEdit && (correcting
    ? detail?.can_correct === true && detail.registration.revision === correctionRevision
    : !assigned && detail?.can_assign === true)

  function clearCorrection() {
    setCorrectionRevision(null)
    setCorrectionReason("")
    setOpenAssignment(false)
    setConfirmed(false)
    setPerson(null)
    setEvidence("")
  }

  function startCorrection() {
    if (!detail?.can_correct || detail.registration.revision == null) return
    setError(null)
    setAssigned(null)
    setCorrectionRevision(detail.registration.revision)
    setPerson(detail.assigned_person)
    const previousEvidence = detail.history.at(-1)?.payload.evidence
    setEvidence(previousEvidence ?? "")
    setOpenAssignment(true)
  }

  function reload() {
    if (correcting) clearCorrection()
    setReviewed(null)
    setConfirmed(false)
    setPerson(null)
    refresh()
  }

  async function recordSuccess(
    record: QcAssignmentResult,
    entry: PendingQcAssignment,
  ) {
    if (!matchesQcAssignment(record, entry))
      throw new Error("回读结果与原分配请求不一致，请联系管理员核对。")
    const latest = await getQcRegistration(entry.permanentId, { signal: AbortSignal.timeout(15000) })
    if (latest.registration.status !== "passed" || latest.registration.revision == null ||
        latest.registration.revision < record.revision || (latest.registration.revision === record.revision &&
          latest.assigned_person?.id !== record.qc.id)) {
      throw new Error("登记记录已保存，当前负责人仍待核对。")
    }
    setAssigned(record)
    forgetPendingQcAssignment(entry.requestId)
    clearCorrection()
    refresh()
    onAssigned?.()
  }

  async function readBack() {
    if (!pending || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const record = await getQcAssignmentRequest(pending.requestId, {
        signal: AbortSignal.timeout(15000),
      })
      await recordSuccess(record, pending)
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 404
          ? "暂未查到分配结果，请稍后按原请求继续核对。"
          : cause instanceof Error
            ? cause.message
            : "无法核对分配结果，请重试。",
      )
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function submit() {
    const note = evidence.trim()
    if (
      !canAssign ||
      !detail ||
      !person ||
      !confirmed ||
      !allPagesReviewed ||
      note.length < 1 ||
      note.length > 2000 ||
      (correcting && !correctionReason.trim()) ||
      inFlight.current ||
      detail.registration.revision == null ||
      !detail.permanent_style_id
    )
      return

    inFlight.current = true
    setBusy(true)
    setError(null)
    let sent: PendingQcAssignment | null = null
    let recorded = false
    try {
      const login = await recheck()
      if (
        !login ||
        session.status !== "authenticated" ||
        login.open_id !== session.user.open_id
      ) {
        setError("登录状态已变更，请确认飞书账号后重新核对。")
        return
      }
      const latest = await getQcRegistration(detail.permanent_style_id, {
        signal: AbortSignal.timeout(15000),
      })
      if (
        !(correcting ? latest.can_correct : latest.can_assign) ||
        latest.registration.revision !== detail.registration.revision ||
        latest.purchase_context.token !== detail.purchase_context.token
      ) {
        setError("采购资料、工厂或登记状态已变化，请按最新资料重新核对。")
        reload()
        onAssigned?.()
        return
      }
      const entry: PendingQcAssignment = {
        permanentId: detail.permanent_style_id,
        styleNo: detail.style_no,
        requestId: newPickingRequestId(),
        qcId: person.id,
        purchaseToken: detail.purchase_context.token,
        revision: detail.registration.revision,
        accountId: login.open_id,
        correctionReason: correcting ? correctionReason.trim() : undefined,
      }
      savePendingQcAssignment(entry)
      sent = entry
      const record = await assignQc(
        entry.permanentId,
        {
          request_id: entry.requestId,
          expected_revision: detail.registration.revision,
          expected_purchase_token: entry.purchaseToken,
          qc_open_id: entry.qcId,
          evidence: note,
          correction_reason: entry.correctionReason,
        },
        { signal: AbortSignal.timeout(20000) },
      )
      recorded = true
      await recordSuccess(record, entry)
    } catch (cause) {
      const definitive =
        !recorded && cause instanceof ApiError &&
        [400, 401, 403, 404, 409, 422].includes(cause.status)
      if (sent && definitive) {
        forgetPendingQcAssignment(sent.requestId)
        if (cause instanceof ApiError && cause.status === 409) {
          reload()
          onAssigned?.()
        }
      }
      const message = cause instanceof Error ? cause.message : "分配请求失败。"
      setError(
        sent && !definitive
          ? "分配结果暂未确认，请按原请求核对结果。"
          : message,
      )
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const assignedPerson = assigned?.qc ?? detail?.assigned_person
  const operator = assigned?.actor ?? detail?.registration.actor
  const recordedAt = assigned?.occurred_at ?? detail?.registration.completed_at
  const statusLabel =
    assigned || detail?.registration.status === "passed"
      ? "已分配"
      : detail?.can_assign
        ? "待分配"
        : "待核对"

  return (
    <ConfirmationDialog
      open
      title="登记 QC · 采购资料"
      size="wide"
      stickyHeader
      busy={busy}
      onClose={onClose}
    >
      <div className="min-w-0 space-y-5">
        {storageError && (
          <p role="alert" className="text-danger text-sm">
            {storageError}
          </p>
        )}
        {error && (
          <p role="alert" className="text-danger text-sm">
            {error}
          </p>
        )}
        {pending && (
          <section
            className="bg-muted/50 space-y-3 rounded-lg p-4 text-sm"
            aria-label="核对原分配请求"
          >
            <p>分配结果待核对</p>
            <p className="text-muted-foreground text-xs break-all">
              请求号 {pending.requestId}
            </p>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void readBack()}
            >
              核对结果
            </Button>
          </section>
        )}
        {assignedPerson && (
          <section
            className="border-success/30 bg-success/5 space-y-2 rounded-lg border p-4 text-sm"
            aria-label="已分配的 QC"
          >
            <p role="status" className="font-medium">
              {assigned
                ? assigned.correction_reason ? "QC 负责人已更正" : "登记 QC 已完成，试穿与签署确认样已开启"
                : "该款已分配 QC"}
            </p>
            <OwnerBadge
              name={assignedPerson.name || assignedPerson.id}
              avatarUrl={assignedPerson.avatar_url}
            />
            <p className="text-muted-foreground text-xs">
              办理人 {show(operator?.name || operator?.id)} ·{" "}
              {showRecordTime(recordedAt)}
            </p>
            {canEdit && !correcting && detail?.can_correct && session.status === "authenticated" &&
              <Button variant="outline" disabled={busy} onClick={startCorrection}>更正 QC 负责人</Button>}
            {correcting && <Button variant="outline" disabled={busy} onClick={clearCorrection}>放弃更正</Button>}
          </section>
        )}
        {result.status === "loading" ? (
          <p
            role="status"
            className="text-muted-foreground py-8 text-center text-sm"
          >
            正在读取款式与采购资料…
          </p>
        ) : result.status === "error" ? (
          <div className="space-y-3 text-sm">
            <p role="alert" className="text-danger">
              {result.message}
            </p>
            <Button variant="outline" disabled={busy} onClick={reload}>
              <RefreshCw aria-hidden="true" className="size-4" />
              重新加载
            </Button>
          </div>
        ) : (
          detail && (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-mono text-lg font-semibold break-all">
                    {detail.style_no}
                  </h3>
                  <p className="text-muted-foreground mt-1 font-mono text-xs break-all">
                    永久身份 {detail.permanent_style_id}
                  </p>
                </div>
              </div>
              <dl className="bg-muted/50 grid gap-4 rounded-lg p-4 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-muted-foreground text-xs">工厂</dt>
                  <dd className="mt-1 font-medium break-words">
                    {show(detail.factory)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground text-xs">工厂货号</dt>
                  <dd className="mt-1 break-words">
                    {show(detail.factory_no)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground text-xs">
                    采购完成时间
                  </dt>
                  <dd className="tabular mt-1">
                    {showRecordTime(detail.procurement.completed_at)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground text-xs">有效采购单</dt>
                  <dd className="tabular mt-1">
                    {detail.purchase_context.valid_order_count} 张
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground text-xs">
                    登记 QC 状态
                  </dt>
                  <dd className="mt-1">{statusLabel}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground text-xs">
                    登记开始时间
                  </dt>
                  <dd className="tabular mt-1">
                    {showRecordTime(detail.registration.entered_at)}
                  </dd>
                </div>
              </dl>
              {!detail.can_assign &&
                detail.registration.status !== "passed" && (
                  <ul
                    className="text-muted-foreground space-y-1 text-sm"
                    aria-label="暂无法分配的原因"
                  >
                    {detail.unavailable_reasons.map((reason) => (
                      <li key={reason}>{qcRegistrationReason(reason)}</li>
                    ))}
                  </ul>
                )}
              <fieldset className="min-w-0 w-full" disabled={busy}>
                <StylePurchaseOrders
                  key={`${reference}:${detail.purchase_context.token}`}
                  styleNo={detail.style_no}
                  onReviewChange={onPurchaseReviewChange}
                />
              </fieldset>
              {detail.history.some((entry) => entry.payload.correction) && <details className="space-y-2 text-sm">
                <summary className="cursor-pointer font-medium">QC 更正记录</summary>
                <ol className="divide-border divide-y">
                  {[...detail.history].reverse().filter((entry) => entry.payload.correction).map((entry) => (
                    <li key={entry.request_id} className="space-y-1 py-2 [overflow-wrap:anywhere]">
                      <p>{show(entry.payload.correction?.before.qc?.name || entry.payload.correction?.before.qc?.id)} → {show(entry.qc?.name || entry.qc?.id)}</p>
                      <p className="text-muted-foreground text-xs">{show(entry.actor?.name || entry.actor?.id)} · {showRecordTime(entry.occurred_at)}</p>
                      <p className="whitespace-pre-wrap">{entry.payload.correction?.reason}</p>
                    </li>
                  ))}
                </ol>
              </details>}
              {canAssign && (
                <section
                  className="border-border space-y-4 border-t pt-4"
                  aria-labelledby="qc-assignment-heading"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3
                        id="qc-assignment-heading"
                        className="text-sm font-semibold"
                      >
                        {correcting ? "更正人员" : "分配人员"}
                      </h3>
                      <p className="text-muted-foreground mt-1 text-xs">
                        {allPagesReviewed
                          ? "核对工厂和采购资料后，为该款选择一位 QC。"
                          : "请先查看该款全部采购明细页。"}
                      </p>
                    </div>
                    {!correcting && <Button
                      disabled={busy || !allPagesReviewed}
                      aria-expanded={openAssignment}
                      aria-controls={
                        openAssignment ? "qc-assignment-panel" : undefined
                      }
                      onClick={() => setOpenAssignment((value) => !value)}
                    >
                      <UserPlus aria-hidden="true" className="size-4" />
                      分配人员
                    </Button>}
                  </div>
                  {openAssignment && (
                    <div id="qc-assignment-panel" className="space-y-4">
                      <QcPersonPicker
                        selected={person}
                        onSelect={setPerson}
                        disabled={busy}
                      />
                      <label className="block space-y-2 text-sm">
                        <span className="font-medium">分配依据</span>
                        <textarea
                          className="border-border bg-card focus-visible:ring-ring min-h-20 w-full rounded-lg border px-3 py-2 focus-visible:ring-2 focus-visible:outline-none"
                          maxLength={2000}
                          value={evidence}
                          disabled={busy}
                          onChange={(event) => setEvidence(event.target.value)}
                        />
                      </label>
                      {correcting && <label className="block space-y-2 text-sm">
                        <span className="font-medium">更正原因</span>
                        <textarea required maxLength={2000} value={correctionReason} disabled={busy}
                          onChange={(event) => setCorrectionReason(event.target.value)}
                          className="border-border bg-card focus-visible:ring-ring min-h-20 w-full rounded-lg border px-3 py-2 focus-visible:ring-2 focus-visible:outline-none" />
                      </label>}
                      <label className="flex min-h-9 items-start gap-2 text-sm">
                        <input
                          className="accent-primary mt-0.5 size-4 shrink-0"
                          type="checkbox"
                          checked={confirmed && allPagesReviewed}
                          disabled={busy || !allPagesReviewed}
                          onChange={(event) =>
                            setConfirmed(event.target.checked)
                          }
                        />
                        已核对本款工厂和全部采购资料
                      </label>
                      <div className="flex flex-wrap items-center gap-3">
                        <Button
                          disabled={
                            busy ||
                            !person ||
                            !evidence.trim() ||
                            (correcting && !correctionReason.trim()) ||
                            !confirmed ||
                            !allPagesReviewed ||
                            session.status !== "authenticated"
                          }
                          onClick={() => void submit()}
                        >
                          {busy ? "正在核对并提交…" : correcting ? "确认更正" : "确认分配"}
                        </Button>
                        {person && (
                          <span className="text-muted-foreground text-sm">
                            所选 QC {person.name || person.id}
                          </span>
                        )}
                        {session.status === "anonymous" && (
                          <Link
                            href="/login"
                            className="text-primary text-sm underline underline-offset-4"
                          >
                            登录飞书后提交
                          </Link>
                        )}
                        {session.status === "error" && (
                          <p role="alert" className="text-danger text-sm">
                            {session.message}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              )}
            </>
          )
        )}
      </div>
    </ConfirmationDialog>
  )
}
