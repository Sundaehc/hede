"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { CheckCircle2, ClipboardList, FileText, Upload, X } from "lucide-react"
import { DemandStatusBadge } from "@/components/jinbankuai/demand-status-badge"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import {
  ApiError, canStartPurchaseReview, isInitialReviewLocked, pendingPurchaseStatus, getReviewPanel, requestTargets, uploadReviewAttachments,
  type PendingStockingRequest, type RequestTarget, type ReviewPanel,
} from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { checkSizeDraft, defaultSizes, sizeDraftKey, type SizeDraft, type SizeDrafts } from "@/lib/jinbankuai/purchase-sizes"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { StockingGoodsImage } from "../stocking-requests/stocking-goods-image"
import { PurchaseFields, ReviewAttachments, fileSize } from "./review-attachments"
import { ReviewSizes, SizePreview } from "./review-sizes"
import styles from "./review-drawer.module.css"

export type UploadDraft = { files: File[]; uploadId: string; uncertain?: boolean }

type Decision = "submit" | "reject"
const NOTE_LIMIT = 2000

type DrawerProps = {
  account: string
  line: PendingStockingRequest
  draft?: UploadDraft
  onDraft: (draft?: UploadDraft) => void
  submitting: boolean
  locked: boolean
  feedback?: ReactNode
  draftSizes?: SizeDrafts
  onDecision: (action: Decision, note: string, targets: RequestTarget[]) => void
  onClose: (sizes: SizeDrafts) => void
}

function RequestSummary({ request, quantity, sizes, disabled, onSizeChange }: {
  request: PendingStockingRequest
  quantity: number
  sizes?: SizeDrafts
  disabled: boolean
  onSizeChange: (key: string, value: SizeDraft) => void
}) {
  const { lines } = request
  return (
    <section aria-labelledby="review-request" className="border-border space-y-3 border-b pb-2 text-sm [overflow-wrap:anywhere]">
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 id="review-request" className="text-base font-semibold">运营备货申请</h3>
          <p className="text-muted-foreground text-xs">{request.applicant_name} · <time className="tabular" dateTime={request.submitted_at}>{showRecordTime(request.submitted_at)}</time></p>
        </div>
        <DemandStatusBadge status={pendingPurchaseStatus(request)} purchase />
      </header>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span>{isInitialReviewLocked(request) ? `原申请 ${request.line_count} 条，剩余 ${lines.length} 条仅供查看` : `本次待审 ${lines.length} 条明细`}</span>
        <strong className="tabular font-semibold">合计 {quantity} 双</strong>
      </div>
      {sizes && <p className="text-muted-foreground text-xs leading-5">提交前请按行填写各尺码双数，合计须等于本行申请量。空白尺码不提交，填 0 会保留。驳回时无需配码。</p>}
      <ol aria-label="本次待审明细" className="border-border divide-border divide-y border-t">
        {lines.map((item, index) => (
          <li key={sizeDraftKey(item)} className="min-w-0 space-y-3 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <StockingGoodsImage goodsNo={item.goods_no} loading={index === 0 ? "eager" : "lazy"} />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="font-mono font-semibold">{item.goods_no}</span>
                  <span className="text-muted-foreground text-xs">第 {item.line_no} 行</span>
                </div>
                <div className="tabular flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                  <span className="text-muted-foreground text-xs">期望到货 <time dateTime={item.expected_arrival_date}>{item.expected_arrival_date}</time></span>
                  <span className="font-medium">{item.quantity} 双</span>
                </div>
              </div>
            </div>
            {sizes && <ReviewSizes line={item} draft={sizes[sizeDraftKey(item)]} disabled={disabled} onChange={onSizeChange} />}
          </li>
        ))}
      </ol>
    </section>
  )
}

function ReviewFields({ fields }: Pick<ReviewPanel, "fields">) {
  return (
    <section aria-labelledby="review-fields" className="space-y-3">
      <h3 id="review-fields" className="text-base font-semibold">审核内容</h3>
      {fields.length ? <PurchaseFields fields={fields} /> : (
        <div className="bg-muted/40 text-muted-foreground flex min-h-24 flex-col items-center justify-center gap-2 rounded-lg px-4 py-5 text-sm">
          <ClipboardList aria-hidden="true" className="size-5" />
          <p>暂无审核项</p>
        </div>
      )}
    </section>
  )
}

export function ReviewDrawer({ account, line, draft, onDraft, draftSizes, submitting, locked, feedback, onDecision, onClose }: DrawerProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const uploading = useRef<AbortController | null>(null)
  const [uploadBusy, setUploadBusy] = useState(false)
  const [sizes, setSizes] = useState<SizeDrafts>(draftSizes ?? {})
  const editSize = useCallback((key: string, value: SizeDraft) => {
    setSizes(previous => ({ ...previous, [key]: value }))
  }, [])
  const [note, setNote] = useState("")
  const [noteError, setNoteError] = useState("")
  const [decision, setDecision] = useState<Decision | null>(null)
  const confirmed = useRef(false)
  const noteField = useRef<HTMLTextAreaElement>(null)
  const [message, setMessage] = useState("")
  const [receipt, setReceipt] = useState<ReviewPanel | null>(null)
  const load = useCallback((signal: AbortSignal) => getReviewPanel(line, AbortSignal.any([signal, AbortSignal.timeout(15000)])), [line])
  const { result, refresh } = useReadResult(load)
  const panel = receipt ?? (result.status === "success" ? result.data : null)
  const acknowledged = draft && panel?.attachments.filter(item => item.upload_id === draft.uploadId)
  const reconciled = draft && acknowledged?.length === draft.files.length && acknowledged.every((item, i) =>
    item.name === draft.files[i].name && item.size === draft.files[i].size)
  const inconsistent = !!acknowledged?.length && !reconciled
  const total = draft?.files.reduce((sum, file) => sum + file.size, 0) ?? 0
  const tooLarge = panel?.max_upload_bytes != null && total > panel.max_upload_bytes
  const hasFiles = !!draft?.files.length && !reconciled
  const busy = uploadBusy || submitting
  const reviewable = canStartPurchaseReview(line)
  const readonlyReview = isInitialReviewLocked(line)
  const canDecide = panel?.can_submit === true && reviewable && !readonlyReview
  const blocked = busy || locked || !canDecide || hasFiles
  const canSize = canDecide && panel?.size_breakdown_required === true
  const checks = useMemo(() => line.lines.map(item =>
    checkSizeDraft(sizes[sizeDraftKey(item)] ?? defaultSizes, item.quantity)), [line, sizes])
  const invalid = checks.findIndex(check => !!check.error)
  const submitBlocked = blocked || !canSize || invalid !== -1
  const submitTargets = useMemo(() => requestTargets(line).map((target, i) =>
    ({ ...target, size_breakdown: checks[i].entries })), [line, checks])
  const uploadLocked = busy || locked || !reviewable || readonlyReview || decision !== null
  const quantity = line.lines.reduce((sum, item) => sum + item.quantity, 0)

  useEffect(() => {
    const node = dialog.current
    if (!node) return
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = document.documentElement
    const overflow = root.style.overflow
    node.showModal()
    root.style.overflow = "hidden"
    return () => {
      uploading.current?.abort()
      node.close()
      root.style.overflow = overflow
      if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
    }
  }, [])

  // Reopening or reloading a panel reconciles a lost reply using the same upload ID.
  useEffect(() => {
    if (!busy && reconciled) onDraft()
  }, [busy, reconciled, onDraft])

  function closeDrawer() {
    if (!busy && !uploading.current && !decision) onClose(sizes)
  }

  function requestDecision(action: Decision) {
    if (blocked || (action === "submit" && submitBlocked) || uploading.current || decision) return
    if ((action === "reject" && !note.trim()) || note.length > NOTE_LIMIT) {
      setNoteError(note.length > NOTE_LIMIT ? `审核意见不能超过 ${NOTE_LIMIT} 字。` : "请填写驳回原因。")
      noteField.current?.focus()
      return
    }
    setNoteError("")
    confirmed.current = false
    setDecision(action)
  }

  function confirmDecision() {
    if (!decision || blocked || uploading.current || confirmed.current || note.length > NOTE_LIMIT ||
        (decision === "submit" ? submitBlocked : !note.trim())) return
    confirmed.current = true
    setDecision(null)
    onDecision(decision, note.trim(), decision === "submit" ? submitTargets : requestTargets(line))
  }

  function selectFiles(files: File[]) {
    if (uploadLocked || uploading.current) return
    setMessage("")
    onDraft(files.length ? { files, uploadId: newPickingRequestId() } : undefined)
  }

  async function upload() {
    if (uploadLocked || !draft || !panel?.can_upload || !hasFiles || inconsistent || tooLarge || uploading.current) return
    const controller = new AbortController()
    uploading.current = controller
    setUploadBusy(true)
    setMessage("")
    try {
      const updated = await uploadReviewAttachments(line, panel, draft.files, draft.uploadId, account,
        AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]))
      if (controller.signal.aborted) return
      setReceipt(updated)
      onDraft()
    } catch (reason) {
      if (controller.signal.aborted) return
      if (reason instanceof ApiError && [400, 401, 403, 404, 409, 413, 415, 422].includes(reason.status)) {
        setMessage(reason.message)
        if ([401, 403, 409].includes(reason.status)) { setReceipt(null); refresh() }
      } else {
        onDraft({ ...draft, uncertain: true })
        setReceipt(null)
        refresh()
      }
    } finally {
      uploading.current = null
      if (!controller.signal.aborted) setUploadBusy(false)
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="purchase-review-title" aria-busy={busy} className={styles.drawer}
      onCancel={event => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        closeDrawer()
      }}
      onClick={event => {
        if (event.target === event.currentTarget && event.clientX < event.currentTarget.getBoundingClientRect().left) closeDrawer()
      }}>
      <div className="flex h-full min-w-0 flex-col">
        <header className="border-border flex min-h-16 shrink-0 items-center justify-between gap-3 border-b px-5 sm:px-6">
          <h2 id="purchase-review-title" className="text-lg font-semibold">采购需求审核</h2>
          <Button variant="ghost" disabled={busy} aria-label="关闭审核抽屉" className="-mr-2 size-11 px-2 md:size-9" onClick={closeDrawer}>
            <X className="size-5" aria-hidden="true" />
          </Button>
        </header>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6 sm:py-6">
          <RequestSummary request={line} quantity={quantity} sizes={canSize ? sizes : undefined}
            disabled={busy || locked || decision !== null} onSizeChange={editSize} />
          {result.status === "loading" && !panel && <p role="status" className="text-muted-foreground text-sm">正在读取审核内容…</p>}
          {result.status === "error" && !panel && <div role="alert" className="space-y-3 text-sm">
            <p className="text-danger-text [overflow-wrap:anywhere]">{result.message}</p>
            <Button variant="outline" onClick={refresh}>重新读取</Button>
          </div>}
          {panel && <>
            <ReviewFields fields={panel.fields} />
            <section aria-labelledby="purchase-attachments" className="border-border space-y-3 border-t pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="purchase-attachments" className="text-base font-semibold">整份申请附件</h3>
                {panel.can_upload && <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => void upload()}
                  disabled={!hasFiles || uploadLocked || tooLarge || inconsistent}>
                  <Upload aria-hidden="true" className="size-4" />{uploadBusy ? "上传中…" : draft?.uncertain ? "重试上传" : "上传附件"}
                </Button>}
              </div>
              {panel.can_upload && <p className="text-muted-foreground text-sm">Excel 与「新增需求」共用模板。附件仅供本次审核查阅，提交前仍须逐行填写配码。</p>}
              {panel.can_upload && <ReviewAttachments line={line} files={draft?.files ?? []} disabled={uploadLocked || inconsistent}
                onChange={selectFiles} />}
              {hasFiles && (!panel.can_upload || inconsistent) && (
                <Button variant="outline" disabled={uploadLocked} onClick={() => selectFiles([])}>移除待上传文件</Button>
              )}
              {panel.temporary && <p className="text-muted-foreground text-xs leading-5">附件仅临时保存在本机，重启预览后清空。{panel.max_upload_bytes && `每次最多 ${fileSize(panel.max_upload_bytes)}。`}</p>}
              {!panel.can_upload && <p className="text-muted-foreground text-sm">当前申请未开放附件上传。</p>}
              {tooLarge && <p role="alert" className="text-danger-text text-sm">所选文件过大，请分批上传。</p>}
              {inconsistent ? <p role="alert" className="text-danger-text text-sm">收到的附件与本次上传不一致，请核对后再操作。</p> :
                draft?.uncertain && !reconciled && <p role="status" className="text-warning-text text-sm">未查到本次附件，可按原编号重试。</p>}
              {hasFiles && message && <p role="alert" className="text-danger-text text-sm [overflow-wrap:anywhere]">{message}</p>}
              {!!panel.attachments.length && <div className="space-y-2 pt-2">
                <p role="status" className="text-success-text flex items-center gap-1.5 text-sm font-medium">
                  <CheckCircle2 className="size-4" aria-hidden="true" />已上传 {panel.attachments.length} 个附件
                </p>
                <ul aria-label="已上传附件" className="divide-border divide-y text-sm">
                  {panel.attachments.map(item => <li key={item.id} className="flex min-w-0 items-center gap-2 py-2">
                    <FileText className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
                    <bdi className="min-w-0 flex-1 [overflow-wrap:anywhere]">{item.name}</bdi>
                    <span className="text-muted-foreground tabular text-xs">{fileSize(item.size)}</span>
                  </li>)}
                </ul>
              </div>}
            </section>
            <div className="border-border space-y-2 border-t pt-5">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor="purchase-review-note" className="text-base font-semibold">审核意见</label>
                <span className="text-muted-foreground tabular text-xs">{note.length} / {NOTE_LIMIT}</span>
              </div>
              <textarea ref={noteField} id="purchase-review-note" value={note} rows={3} maxLength={NOTE_LIMIT}
                disabled={busy || locked || !canDecide} placeholder="提交时选填，驳回时请填写原因"
                aria-invalid={!!noteError} aria-describedby={noteError ? "purchase-note-error" : undefined}
                className="border-input bg-background placeholder:text-muted-foreground focus-visible:ring-ring/50 focus-visible:border-ring aria-invalid:border-danger block w-full resize-y rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-[3px] disabled:opacity-60 md:text-sm"
                onChange={event => { setNote(event.currentTarget.value); setNoteError("") }} />
              {noteError && <p id="purchase-note-error" role="alert" className="text-danger-text text-sm">{noteError}</p>}
            </div>
          </>}
        </div>
        <footer className="border-border shrink-0 space-y-3 border-t px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
          {feedback && <div className="max-h-[28dvh] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">{feedback}</div>}
          {submitting && !feedback && <p role="status" className="text-muted-foreground text-sm">正在处理审核，请稍候…</p>}
          {panel && readonlyReview && <p className="text-muted-foreground text-sm">这份申请已有办理记录，仅供查看，不能再次提交或驳回。</p>}
          {panel && !readonlyReview && !canDecide && <p className="text-muted-foreground text-sm">当前申请未开放提交和驳回。</p>}
          {canDecide && !canSize && <p role="status" className="text-warning-text text-sm">当前服务尚未启用逐行配码，请刷新后再提交。仍可填写原因驳回。</p>}
          {canSize && invalid !== -1 && !locked && <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
            <p className="text-warning-text">第 {line.lines[invalid].line_no} 行{checks[invalid].error}</p>
            <Button variant="ghost" className="h-8 px-2 text-xs" disabled={busy} onClick={() => {
              const group = document.getElementById(`review-sizes-${line.lines[invalid].line_no}`)
              group?.scrollIntoView({ block: "center" })
              const input = group?.querySelector<HTMLInputElement>('input[aria-invalid="true"]') ?? group?.querySelector("input")
              input?.focus({ preventScroll: true })
            }}>定位待配行</Button>
          </div>}
          {panel && hasFiles && !uploadBusy && <p role="status" className="text-warning-text text-sm">请先上传或移除已选文件，再提交或驳回。</p>}
          <div className="grid grid-cols-3 gap-2 sm:flex sm:justify-end">
            <Button variant="outline" className="min-h-11 md:min-h-9" disabled={busy} onClick={closeDrawer}>关闭</Button>
            <Button variant="outline" className="text-danger-text min-h-11 md:min-h-9" disabled={blocked} onClick={() => requestDecision("reject")}>驳回</Button>
            <Button className="min-h-11 md:min-h-9" disabled={submitBlocked} onClick={() => requestDecision("submit")}>提交</Button>
          </div>
        </footer>
      </div>
      {decision && <ConfirmationDialog open title={decision === "submit" ? "确认提交整份申请" : "确认驳回整份申请"}
        busy={busy} onClose={() => setDecision(null)}>
        <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
          <p className="font-medium">{line.applicant_name} · {showRecordTime(line.submitted_at)} 提交的运营备货申请</p>
          <p>本次{decision === "submit" ? "提交" : "驳回"}全部 <strong>{line.lines.length} 条待审明细，合计 {quantity} 双</strong>。
            {decision === "submit" ? "提交后初审将锁定，明细逐条进入「采购确认」。" : "驳回结果将记入审核记录。"}
          </p>
          {decision === "submit" && <SizePreview rows={line.lines.map((item, i) => ({ ...item, ...submitTargets[i] }))} />}
          {note.trim() && <p className="bg-muted max-h-36 overflow-y-auto rounded-lg p-3 whitespace-pre-wrap">{note.trim()}</p>}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button autoFocus variant="outline" className="min-h-11 md:min-h-9" disabled={busy} onClick={() => setDecision(null)}>取消</Button>
            <Button className="min-h-11 md:min-h-9" disabled={decision === "submit" ? submitBlocked : blocked} onClick={confirmDecision}>
              {decision === "submit" ? "确认提交" : "确认驳回"}
            </Button>
          </div>
        </div>
      </ConfirmationDialog>}
    </dialog>
  )
}
