"use client"

import { ZoomableImage } from "@/components/jinbankuai/ui/zoomable-image"

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { ImageIcon, ImageOff } from "lucide-react"
import Link from "next/link"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { OwnerBadge, OwnerBadges } from "@/components/jinbankuai/owner-badges"
import { MaterialsFields, MaterialsVariants, MaterialsWorkbook } from "@/components/jinbankuai/materials-workbook"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { ApiError, getReviewConclusion, getReviewRequestResult, submitReviewConclusion } from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import {
  clearPendingReview,
  matchesReviewResult,
  readPendingReview,
  reviewStatusLabel,
  savePendingReview,
  type PendingReview,
  type ReviewConclusionDetail,
  type ReviewDecision,
  type ReviewDecisionResult,
  type ReviewStatus,
} from "@/lib/jinbankuai/review-conclusions"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { styleImageCandidates, styleImageUrl } from "@/lib/jinbankuai/style-image"
import type { StyleImage } from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { cn } from "@/lib/utils"

const decisionLabel = { pass: "通过", reject: "未通过" }
const statusColor: Record<ReviewStatus, string> = {
  pending: "bg-muted text-foreground",
  passed: "bg-success/10 text-success",
  rejected: "bg-danger/10 text-danger",
}

export function ReviewStatusBadge({ status }: { status: ReviewStatus }) {
  return <span className={`inline-block rounded-md px-2 py-1 text-xs font-medium ${statusColor[status]}`}>{reviewStatusLabel[status]}</span>
}

export function ReviewPhoto({ image, label, compact = false }: {
  image?: StyleImage | null; label: string; compact?: boolean
}) {
  const [failed, setFailed] = useState<string[]>([])
  const candidate = styleImageCandidates(image, compact).find(({ src }) => !failed.includes(src))
  const frame = "aspect-square w-full overflow-hidden rounded-lg"

  if (candidate) {
    const { src, previewUrl } = candidate
    return (
      <div className={cn(frame, "bg-muted")}>
        <ZoomableImage key={src} src={src} previewSrc={previewUrl} alt={label} loading="lazy" className="block size-full object-contain" onError={() => setFailed((values) => [...values, src])} />
      </div>
    )
  }

  const unavailable = failed.length > 0
  const PlaceholderIcon = unavailable ? ImageOff : ImageIcon
  const status = unavailable ? "图片不可用" : "暂无图片"
  return (
    <div
      role="img"
      aria-label={`${label}，${status}`}
      title={status}
      className={cn(
        frame,
        "border-border bg-muted/40 text-muted-foreground flex flex-col items-center justify-center border border-dashed",
        compact ? "gap-1 text-[10px] leading-none" : "gap-1.5 text-xs",
      )}
    >
      <PlaceholderIcon aria-hidden="true" className={compact ? "size-[18px]" : "size-6"} strokeWidth={1.5} />
      <span aria-hidden="true" className="whitespace-nowrap">{compact && unavailable ? "加载失败" : status}</span>
    </div>
  )
}

export function ReviewDetailDialog({ id, onClose, onRecorded }: { id: string; onClose: () => void; onRecorded: () => void }) {
  const session = useAuthSession()
  const user = session.state.status === "authenticated" ? session.state.user : null
  const userId = user?.open_id
  const canReview = user?.allowed_actions?.includes("review-conclusions:approve")
  const load = useCallback((signal: AbortSignal) => getReviewConclusion(id, signal), [id, userId])
  const { result, refresh } = useReadResult(load)
  const detail = result.status === "success" ? result.data : null
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [initial] = useState(() => {
    try {
      return { pending: readPendingReview(id) }
    } catch {
      return null
    }
  })
  const storageReady = initial !== null
  const [pending, setPending] = useState<PendingReview | null>(initial?.pending ?? null)
  const [evidence, setEvidence] = useState("")
  const [correctionRevision, setCorrectionRevision] = useState<number | null>(null)
  const [correctionReason, setCorrectionReason] = useState("")
  const [decision, setDecision] = useState<ReviewDecision | "">("")
  const [confirm, setConfirm] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(
    storageReady ? null : { error: true, text: "无法读取待核对记录。请联系管理员核对上次提交。" },
  )
  const feedbackRef = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (feedback) feedbackRef.current?.focus()
  }, [feedback])

  const correcting = correctionRevision !== null
  const canEdit = correcting ? detail?.can_correct && detail.conclusion.revision === correctionRevision : detail?.can_submit
  const canSubmit = Boolean(canReview && storageReady && !busy && !pending && detail && canEdit &&
    !detail.source_conflict && detail.conclusion.revision != null)

  function startCorrection() {
    if (!detail?.can_correct || detail.conclusion.revision == null) return
    setCorrectionRevision(detail.conclusion.revision)
    setDecision(detail.conclusion.decision ?? "")
    setEvidence(detail.conclusion.evidence ?? "")
    setCorrectionReason("")
    setConfirm(false)
    setFeedback(null)
  }

  function clearForm() {
    setCorrectionRevision(null)
    setCorrectionReason("")
    setDecision("")
    setEvidence("")
    setConfirm(false)
  }

  function propose(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit || !decision || !evidence.trim()) {
      setFeedback({ error: true, text: "请选择审批结果，并填写审批依据。" })
      return
    }
    if (correcting && !correctionReason.trim()) {
      setFeedback({ error: true, text: "请填写更正原因。" })
      return
    }
    setFeedback(null)
    setConfirm(true)
  }

  async function complete(entry: PendingReview, saved: ReviewDecisionResult) {
    if (!matchesReviewResult(saved, id, entry)) throw new Error("回读的结论与本次提交不一致。")
    const latest = await getReviewConclusion(id, AbortSignal.timeout(15000))
    const revision = latest.conclusion.revision
    if (revision == null || revision < saved.revision ||
        (revision === saved.revision && latest.conclusion.status !== saved.status)) {
      throw new Error("结论已记录，款式状态仍待核对。")
    }
    clearPendingReview(id, entry.body.request_id)
    setPending(null)
    clearForm()
    setFeedback({ error: false, text: `${entry.body.correction_reason ? "已更正" : "已记录"}下单审批结果：${decisionLabel[saved.decision]}。` })
    refresh()
    onRecorded()
  }

  async function submit() {
    if (inFlight.current || !confirm || !canSubmit || !user || !decision || detail?.conclusion.revision == null ||
        (correcting && !correctionReason.trim())) return
    inFlight.current = true
    setBusy(true)
    setFeedback(null)
    let entry: PendingReview | null = null
    let accepted = false
    try {
      const account = await session.recheck()
      if (account?.open_id !== user.open_id) throw new Error("登录账号已变更或失效，请重新核对后提交。")
      const latest = await getReviewConclusion(id, AbortSignal.timeout(15000))
      if (!(correcting ? latest.can_correct : latest.can_submit) || latest.source_conflict || latest.conclusion.revision !== detail.conclusion.revision ||
          latest.materials.revision !== detail.materials.revision) {
        refresh()
        onRecorded()
        throw new Error("款式资料或审批状态已更新，请重新核对。")
      }
      const next: PendingReview = {
        accountId: account.open_id,
        body: {
          request_id: newPickingRequestId(),
          decision,
          evidence: evidence.trim(),
          expected_revision: latest.conclusion.revision,
          correction_reason: correcting ? correctionReason.trim() : undefined,
        },
      }
      savePendingReview(id, next)
      entry = next
      setPending(next)
      const saved = await submitReviewConclusion(id, next.body, AbortSignal.timeout(20000))
      accepted = true
      await complete(next, saved)
    } catch (error) {
      const rejected = !accepted && error instanceof ApiError && [400, 401, 403, 404, 405, 409, 422].includes(error.status)
      if (entry && !rejected) {
        setFeedback({ error: true, text: "提交结果待核对。请使用原请求查询结果。" })
      } else {
        if (entry) {
          try {
            clearPendingReview(id, entry.body.request_id)
            setPending(null)
          } catch {
            setFeedback({ error: true, text: "无法清除待核对记录，请联系管理员。" })
            return
          }
        }
        if (error instanceof ApiError && error.status === 409) { refresh(); onRecorded() }
        setFeedback({ error: true, text: error instanceof Error ? error.message : "提交失败，请重新核对款式资料。" })
      }
    } finally {
      inFlight.current = false
      setConfirm(false)
      setBusy(false)
    }
  }

  async function check() {
    if (inFlight.current || !pending || !user || pending.accountId !== user.open_id) return
    inFlight.current = true
    setBusy(true)
    setFeedback(null)
    try {
      const account = await session.recheck()
      if (account?.open_id !== pending.accountId) throw new Error("请使用原提交账号登录后核对。")
      const response = await getReviewRequestResult(pending.body.request_id, AbortSignal.timeout(15000))
      if (response?.request_id !== pending.body.request_id || response.retry_allowed !== false) {
        throw new Error("回读的请求号与原提交不一致。")
      }
      if (response.state !== "recorded" || !response.result) {
        setFeedback({ error: true, text: "暂未查到正式结论，请稍后继续核对原请求。" })
      } else {
        await complete(pending, response.result)
      }
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : "核对失败，请稍后重试。" })
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <ConfirmationDialog open title="下单审批资料" size="wide" stickyHeader busy={busy} onClose={onClose}>
      {feedback && <p ref={feedbackRef} tabIndex={-1} className={`mb-4 text-sm ${feedback.error ? "text-danger" : "text-success"}`} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
      {pending && (
        <div className="bg-muted mb-4 space-y-2 rounded-lg p-3 text-sm">
          <p className="font-medium">待核对下单审批提交</p>
          <p className="text-muted-foreground [overflow-wrap:anywhere]">原请求 {pending.body.request_id}</p>
          {user?.open_id === pending.accountId
            ? <Button variant="outline" disabled={busy} onClick={() => void check()}>{busy ? "处理中…" : "回读提交结果"}</Button>
            : <p>请使用原提交账号登录后核对。</p>}
        </div>
      )}
      {result.status === "loading" && <p className="text-muted-foreground py-6 text-sm" role="status">正在核对本款审批资料…</p>}
      {result.status === "error" && (
        <div className="space-y-3" role="alert">
          <p className="text-danger text-sm">{result.message}</p>
          <Button variant="outline" onClick={refresh}>重试详情</Button>
        </div>
      )}
      {detail && (
        <div className="space-y-6">
          <ReviewMaterials detail={detail} canReadWorkbook={!!user} />
          {!pending && (!user || canReview) && (
            <section aria-labelledby="review-decision-heading" className="border-border border-t pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="review-decision-heading" className="font-semibold">{correcting ? "更正下单审批结果" : "登记下单审批结果"}</h3>
                {user && storageReady && (correcting
                  ? <Button variant="outline" disabled={busy} onClick={clearForm}>放弃更正</Button>
                  : detail.can_correct && <Button variant="outline" disabled={busy} onClick={startCorrection}>更正审批结果</Button>)}
              </div>
              {!canEdit || detail.source_conflict || detail.conclusion.revision == null ? (
                <p className="text-muted-foreground mt-2 text-sm">{correcting ? "审批版本已变化，请重新打开更正。" : detail.unavailable_reason ?? "当前审批记录需要核对。"}</p>
              ) : session.state.status === "error" ? (
                <div className="mt-2 space-y-2">
                  <p className="text-danger text-sm" role="alert">{session.state.message}</p>
                  <Button variant="outline" onClick={session.retry}>重试账号核对</Button>
                </div>
              ) : !user ? (
                <p className="text-muted-foreground mt-2 text-sm">{session.state.status === "loading"
                  ? "正在核对登录账号…"
                  : <>请先<Link href="/login" className="text-primary underline underline-offset-4">登录飞书</Link>，再登记结论。</>}</p>
              ) : confirm && decision ? (
                <div className="bg-muted mt-3 space-y-3 rounded-lg p-4 text-sm">
                  <p>以 {user.name} 提交「{decisionLabel[decision]}」？</p>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{evidence.trim()}</p>
                  {correcting && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">更正原因 {correctionReason.trim()}</p>}
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy} onClick={() => void submit()}>{busy ? "正在提交…" : correcting ? "确认更正" : "确认提交"}</Button>
                    <Button variant="outline" disabled={busy} onClick={() => setConfirm(false)}>返回修改</Button>
                  </div>
                </div>
              ) : (
                <form className="mt-3 space-y-3" onSubmit={propose}>
                  <fieldset className="space-y-3" disabled={!canSubmit}>
                    <legend className="mb-2 text-sm">本次结果</legend>
                    <div className="flex flex-wrap gap-4">
                      {(["pass", "reject"] as const).map((value) => (
                        <label key={value} className="inline-flex min-h-9 items-center gap-2 text-sm">
                          <input type="radio" name="review-result" required checked={decision === value} onChange={() => setDecision(value)} />
                          {decisionLabel[value]}
                        </label>
                      ))}
                    </div>
                    <label className="block text-sm">
                      审批依据
                      <textarea required maxLength={2000} value={evidence} onChange={(event) => setEvidence(event.target.value)}
                        className="border-border bg-background focus-visible:ring-ring mt-1 block min-h-24 w-full resize-y rounded-lg border p-3 text-base focus-visible:ring-2 sm:text-sm" />
                    </label>
                    {correcting && <label className="block text-sm">
                      更正原因
                      <textarea required maxLength={2000} value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)}
                        className="border-border bg-background focus-visible:ring-ring mt-1 block min-h-20 w-full resize-y rounded-lg border p-3 text-base focus-visible:ring-2 sm:text-sm" />
                    </label>}
                    <Button type="submit">{correcting ? "核对并更正" : "核对并提交"}</Button>
                  </fieldset>
                </form>
              )}
            </section>
          )}
        </div>
      )}
    </ConfirmationDialog>
  )
}

const productFields = { material: "材质", cost: "含包装成本", factory: "工厂", factory_no: "工厂货号" } as const

function ReviewMaterials({ detail, canReadWorkbook }: { detail: ReviewConclusionDetail; canReadWorkbook: boolean }) {
  const { conclusion, materials } = detail
  const title = detail.is_pending_style ? "未建档" : detail.style_no ?? "款号待核实"
  const uploaded = Boolean(materials.workbook) || (
    materials.completion_method === "file_import" && materials.data_entry_status === "manual_file_bound"
  )
  const manuallyEntered = materials.completion_method === "manual_entry"
  const sharedFields = Object.entries(productFields).flatMap(([field, label]): [string, string | number][] => {
    const value = materials.imported_fields?.[field]
    const original = field === "factory" ? "资料提交时工厂" : label
    return typeof value === "string" || typeof value === "number" ? [[original, value]] : []
  })
  return (
    <>
      <div className="grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] items-start gap-4 sm:grid-cols-[7rem_minmax(0,1fr)]">
        <ReviewPhoto image={detail.image} label={`${title}鞋款图片`} />
        <div className="min-w-0 space-y-2">
          <h3 className="font-semibold [overflow-wrap:anywhere]">{title}</h3>
          <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">{detail.permanent_style_id}</p>
          <ReviewStatusBadge status={conclusion.status} />
          <p className="text-muted-foreground text-sm">资料通过 {showRecordTime(materials.passed_at)}</p>
        </div>
      </div>
      {detail.source_conflict && <p className="text-danger text-sm" role="alert">来源关联异常，请核对本款永久身份。</p>}
      <section className="border-border space-y-3 border-t pt-4" aria-labelledby="review-product-heading">
        <h3 id="review-product-heading" className="font-semibold">商品档案资料</h3>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {Object.entries(productFields).map(([field, label]) => (
            <div key={field} className="min-w-0">
              <dt className="text-muted-foreground text-xs">{field === "factory" ? "当前工厂" : label}</dt>
              <dd className="mt-1 text-sm [overflow-wrap:anywhere]">{detail.product_data[field as keyof typeof productFields] ?? "—"}</dd>
            </div>
          ))}
        </dl>
      </section>
      {uploaded || manuallyEntered ? (
        <section className="border-border space-y-3 border-t pt-4" aria-labelledby="review-workbook-heading">
          <h3 id="review-workbook-heading" className="font-semibold">{uploaded ? "资料收集上传的工作簿" : "手工填写的商品资料"}</h3>
          {!canReadWorkbook ? <p className="text-muted-foreground text-sm"><Link href="/login" className="underline underline-offset-4">登录飞书</Link>后查看本款收集资料。</p>
            : <>
              <p className="text-muted-foreground text-sm">{materials.actor?.name ?? "—"} · {showRecordTime(materials.passed_at)}</p>
              {sharedFields.length > 0 && <div className="space-y-2"><p className="text-sm font-medium">各色相同的字段</p><MaterialsFields fields={sharedFields} /></div>}
              {materials.workbook ? <MaterialsWorkbook workbook={materials.workbook} variants={materials.variants} />
                : materials.variants?.length ? <MaterialsVariants variants={materials.variants} />
                : <p className="text-muted-foreground text-sm">暂未返回资料详情，请重新打开核对。</p>}
              {!!materials.remark && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">备注：{materials.remark}</p>}
            </>}
        </section>
      ) : (materials.completion_method === "file_import" || materials.completion_method === "feishu_group_file") && (
        <details className="border-border space-y-2 border-t pt-4 text-sm">
          <summary className="cursor-pointer font-medium">{materials.completion_method === "feishu_group_file" ? "飞书群收件记录" : "原导入记录"}</summary>
          <p className="text-muted-foreground">{materials.actor?.name ?? "—"} · {showRecordTime(materials.passed_at)}</p>
          {sharedFields.length > 0 && <MaterialsFields fields={sharedFields} />}
        </details>
      )}
      <details className="border-border border-t pt-4 text-sm">
        <summary className="cursor-pointer font-semibold">原提报</summary>
        {detail.buyer_sources.length === 0 && <p className="text-muted-foreground mt-2">暂无可核对的原提报。</p>}
        {detail.buyer_sources.map((source) => {
          const link = detail.sources.find((item) => item.source_record_uuid === source.source_record_uuid)
          const actor = !link?.submission_conflict ? link?.submission?.actor : null
          const images = source.media.filter((item) => item.is_current)
          return (
            <div key={source.source_record_uuid} className="mt-3 space-y-2">
              {actor?.name ? <OwnerBadge name={actor.name} avatarUrl={styleImageUrl(actor.avatar_url) ?? undefined} /> : <p className="text-muted-foreground">{link?.submission_conflict ? "提报账号待核对" : "暂无提报账号记录"}</p>}
              {link?.submission && !link.submission_conflict && <p className="text-muted-foreground">{showRecordTime(link.submission.submitted_at)}</p>}
              {!source.active && <p className="text-muted-foreground">该提报来源已失效</p>}
              {source.supplier && <p className="text-muted-foreground">提报时工厂 {source.supplier.name}{source.supplier.factory_code ? ` · ${source.supplier.factory_code}` : ""}</p>}
              {source.buyer_text && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{source.buyer_text}</p>}
              {source.remark && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">备注：{source.remark}</p>}
              {images.length > 0 && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {images.map((image, index) => {
                    const src = styleImageUrl(image.url)
                    return src ? (
                      <a href={src} target="_blank" rel="noreferrer" key={`${image.sha256}-${index}`} aria-label={`打开提报原图 ${index + 1}`}>
                        <ReviewPhoto image={{ url: src }} label={`提报原图 ${index + 1}`} />
                      </a>
                    ) : null
                  })}
                </div>
              )}
            </div>
          )
        })}
      </details>
      <section className="border-border space-y-2 border-t pt-4" aria-labelledby="review-history-heading">
        <h3 id="review-history-heading" className="font-semibold">审批记录</h3>
        {conclusion.decided_at && <p className="text-muted-foreground text-sm">实际审批人 {conclusion.actor?.name ?? "—"} · {showRecordTime(conclusion.decided_at)}</p>}
        {conclusion.evidence && (
          <dl className="space-y-1 text-sm">
            <dt className="text-muted-foreground">审批依据</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{conclusion.evidence}</dd>
          </dl>
        )}
        {detail.history.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">查看办理历史（{detail.history.length} 条）</summary>
            <ol className="divide-border mt-2 divide-y">
              {[...detail.history].reverse().map((event) => (
                <li key={event.request_id} className="space-y-1 py-2">
                  <p className="font-medium">{event.node}{event.event_type === "materials_factory_changed" ? " · 更换工厂" : ""}{event.payload.decision ? ` · ${decisionLabel[event.payload.decision]}` : ""}</p>
                  <p className="text-muted-foreground [overflow-wrap:anywhere]">{event.actor?.name ?? "—"} · {showRecordTime(event.occurred_at)}</p>
                  {event.payload.evidence && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{event.payload.evidence}</p>}
                  {event.correction_reason && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">更正原因 {event.correction_reason}</p>}
                </li>
              ))}
            </ol>
          </details>
        )}
      </section>
      {!!conclusion.node_owners?.length && (
        <section className="border-border space-y-2 border-t pt-4" aria-labelledby="review-cc-heading">
          <h3 id="review-cc-heading" className="font-semibold">抄送名单（流程设置）</h3>
          <OwnerBadges owner={null} owners={conclusion.node_owners} align="start" label="抄送人" />
        </section>
      )}
    </>
  )
}
