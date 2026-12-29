"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import {
  ApiError, canStartPurchaseReview, getReviewPanel, PURCHASE_FILE_BYTES, uploadReviewAttachments,
  type PendingStockingRequest, type ReviewPanel,
} from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

export type UploadDraft = { files: File[]; uploadId: string }
type FileInfo = Pick<File, "name" | "size">
type Batch = { uploadId: string; files: FileInfo[] }
type Options = {
  account: string
  line: PendingStockingRequest
  draft?: UploadDraft
  onDraft: (draft?: UploadDraft) => void
  disabled: boolean
}

function readBatch(key: string): Batch | null {
  if (!key) throw new Error("缺少会话标识")
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
  const batch = JSON.parse(raw) as Batch
  if (typeof batch?.uploadId !== "string" || !IDENTITY_UUID.test(batch.uploadId) || !Array.isArray(batch.files) ||
      !batch.files.length || batch.files.length > 10 || batch.files.some(file => typeof file?.name !== "string" ||
        !file.name.trim() || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > PURCHASE_FILE_BYTES)) throw new Error("附件记录不完整")
  return batch
}

function sameFiles(expected: FileInfo[], received: FileInfo[]) {
  return expected.length === received.length && expected.every((file, i) =>
    file.name === received[i].name && file.size === received[i].size)
}

function receiptStatus(batch: Batch, panel: ReviewPanel) {
  const files = panel.attachments.filter(file => file.upload_id === batch.uploadId)
  return !files.length ? "missing" : sameFiles(batch.files, files) ? "complete" : "conflict"
}

export function useReviewUpload({ account, line, draft, onDraft, disabled }: Options) {
  const { state, recheck } = useAuthSession()
  const authorized = state.status === "authenticated" && state.user.open_id === account && state.user.purchase_access?.can_read_reviews === true
  const scope = process.env.BUYER_DRAFT_SCOPE
  const key = scope && account ? `jinbankuai:review-attachments:v1:${scope}:${account}:${line.request_id}:${line.revision}` : ""
  const working = useRef<AbortController | null>(null)
  const [action, setAction] = useState<"upload" | "release" | null>(null)
  const [message, setMessage] = useState("")
  const [receipt, setReceipt] = useState<ReviewPanel | null>(null)
  const [checked, setChecked] = useState<{ key: string; panel: ReviewPanel; batch: Batch | null } | null>(null)
  const load = useCallback((signal: AbortSignal) => getReviewPanel(line, AbortSignal.any([signal, AbortSignal.timeout(15000)])), [line])
  const { result, refresh } = useReadResult(load)
  const panel = receipt ?? (result.status === "success" ? result.data : null)
  const ready = authorized && !!panel && checked?.key === key && checked.panel === panel
  const pending = ready ? checked.batch : null
  const conflict = !!pending && !!panel && receiptStatus(pending, panel) === "conflict"
  const mismatch = !!pending && !!draft && (draft.uploadId !== pending.uploadId || !sameFiles(pending.files, draft.files))
  const total = draft?.files.reduce((sum, file) => sum + file.size, 0) ?? 0
  const tooLarge = panel?.max_upload_bytes != null && total > panel.max_upload_bytes
  const busy = action !== null
  const reviewable = ready && canStartPurchaseReview(line) && panel.can_submit !== false
  const canEdit = reviewable && !disabled && !busy
  const canUpload = canEdit && panel.can_upload && !conflict
  const canSend = canUpload && !!draft?.files.length && draft.files.every(file => file.size > 0) && !mismatch && !tooLarge
  const canRelease = canUpload && !!pending

  useEffect(() => () => working.current?.abort(), [])

  // 只采信本次原面板的完整回执，刷新页面不会触发上传。
  useEffect(() => {
    if (!panel || !authorized) return
    let active = true
    queueMicrotask(() => {
      if (!active) return
      try {
        let batch = readBatch(key)
        if (batch && receiptStatus(batch, panel) === "complete") {
          sessionStorage.removeItem(key)
          batch = null
          onDraft()
          setMessage("")
        }
        setChecked({ key, panel, batch })
      } catch {
        setChecked(null)
        setMessage("无法读取或更新附件核对记录，请检查浏览器会话存储后重新核对。")
      }
    })
    return () => { active = false }
  }, [authorized, panel, key, onDraft])

  function reload() {
    if (working.current) return
    setMessage("")
    setReceipt(null)
    refresh()
  }

  function unchanged(expected: Batch | null) {
    try {
      const current = readBatch(key)
      if (current && expected ? current.uploadId === expected.uploadId && sameFiles(current.files, expected.files)
        : current === expected) return true
    } catch { /* 无法确认时保留记录。 */ }
    setChecked(null)
    setMessage("无法确认本机附件记录，请重新核对。")
    return false
  }

  function selectFiles(files: File[]) {
    if (working.current || !canEdit || (files.length && !canUpload)) return
    setMessage("")
    onDraft(files.length ? { files, uploadId: pending?.uploadId ?? newPickingRequestId() } : undefined)
  }

  async function perform(mode: "upload" | "release") {
    if (working.current || !panel || (mode === "release" ? !canRelease : !canSend) || !unchanged(pending)) return
    const controller = new AbortController()
    working.current = controller
    setAction(mode)
    setMessage("")
    let sent: Batch | undefined
    try {
      const user = await recheck()
      if (controller.signal.aborted) return
      if (user?.open_id !== account || user.purchase_access?.can_read_reviews !== true) {
        setChecked(null)
        setMessage("无法确认当前账号的审核权限，请重新登录并核对。")
        return
      }
      // 即使上次未查到，原请求也可能刚刚完成。重试或结束前再读一次。
      const current = await load(controller.signal)
      if (controller.signal.aborted || !unchanged(pending)) return
      if (!current.can_upload || current.can_submit === false || (pending && receiptStatus(pending, current) !== "missing")) {
        setReceipt(current)
        return
      }
      if (mode === "release") {
        sessionStorage.removeItem(key)
        onDraft()
        setReceipt(current)
        return
      }
      if (!draft || (current.max_upload_bytes != null && total > current.max_upload_bytes)) {
        setReceipt(current)
        return
      }
      const batch = pending ?? { uploadId: draft.uploadId, files: draft.files.map(({ name, size }) => ({ name, size })) }
      if (!pending) sessionStorage.setItem(key, JSON.stringify(batch))
      sent = batch
      const updated = await uploadReviewAttachments(line, current, draft.files, batch.uploadId, account,
        AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]))
      if (!controller.signal.aborted && unchanged(batch)) setReceipt(updated)
    } catch (reason) {
      if (controller.signal.aborted) return
      if (!sent) {
        setChecked(null)
        setMessage(reason instanceof ApiError ? reason.message : "未能核对或保留附件记录，未发送附件。请检查网络和会话存储。")
        return
      }
      if (!pending && reason instanceof ApiError && [400, 413, 415, 422].includes(reason.status)) {
        if (!unchanged(sent)) return
        try {
          sessionStorage.removeItem(key)
          setMessage(reason.message)
          return
        } catch { /* 重新读取面板和本机记录。 */ }
      }
      setReceipt(null)
      refresh()
      if (reason instanceof ApiError) setMessage(reason.message)
    } finally {
      working.current = null
      if (!controller.signal.aborted) setAction(null)
    }
  }

  return {
    panel, result, reload, ready, busy, action, working, message, pending, mismatch, conflict, tooLarge,
    canEdit, canUpload, canSend, canRelease, selectFiles, perform,
    canDecide: () => !working.current && reviewable && panel.can_submit === true && !pending && !draft?.files.length && unchanged(null),
  }
}
