"use client"

import { useEffect, useRef, useState } from "react"
import { CheckCircle2, Upload } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import {
  ApiError, lookupPurchaseReceipt, matchesPurchaseWorkbook, uploadPurchaseWorkbook, validPurchaseWorkbook, validPurchaseWorkbookRecord,
  type PurchaseCreateReceipt, type PurchaseUpload, type StockingRequestBody,
} from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { readPending } from "../stocking-requests/new/stocking-session"
import { AttachmentPicker, fileSize, PurchaseFields } from "./review-attachments"
import { SizePreview } from "./review-sizes"

type DialogProps = {
  open: boolean
  canReadConfirmations: boolean
  onClose: () => void
  onCreated: (receipt: PurchaseCreateReceipt) => void
}
type Pending = PurchaseUpload | StockingRequestBody
type Action = "upload" | "check" | "retry" | "release"
const controlClass = "min-h-11 md:min-h-9"

// 只保留核对所需的文件信息。升级前未收到回执的手填请求仍可查询。
function readUnverified(key: string, owner: string): Pending | null {
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
  const saved = JSON.parse(raw) as Pending
  if (!("file" in saved)) return readPending(key, owner)
  if (saved.expected_applicant_open_id !== owner || !IDENTITY_UUID.test(saved.request_id) || !validPurchaseWorkbookRecord(saved.file) ||
      (saved.size_breakdown_required !== undefined && saved.size_breakdown_required !== true)) {
    throw new Error("待核对的上传记录不完整")
  }
  return saved
}

export function NewDemandDialog({ open, canReadConfirmations, onClose, onCreated }: DialogProps) {
  const { state } = useAuthSession()
  const account = state.status === "authenticated" ? state.user.open_id : null
  const [initialAccount] = useState(account)
  const owner = account ?? initialAccount
  if (!open || !owner) return null
  return <WorkbookDialog key={owner} owner={owner} enabled={account === owner} canReadConfirmations={canReadConfirmations} onClose={onClose} onCreated={onCreated} />
}

function WorkbookDialog({ owner, enabled, canReadConfirmations, onClose, onCreated }: Omit<DialogProps, "open"> & { owner: string; enabled: boolean }) {
  const { recheck } = useAuthSession()
  const scope = process.env.BUYER_DRAFT_SCOPE
  const key = scope ? `jinbankuai:purchase-create-pending:v1:${scope}:${owner}` : null
  const [file, setFile] = useState<File | null>(null)
  const [{ initialPending, ready }] = useState(() => {
    try {
      if (key) return { initialPending: readUnverified(key, owner), ready: true }
    } catch { /* Unreadable state must block duplicate uploads. */ }
    return { initialPending: null, ready: false }
  })
  const [pending, setPending] = useState<Pending | null>(initialPending)
  const [receipt, setReceipt] = useState<PurchaseCreateReceipt | null>(null)
  const [missing, setMissing] = useState(false)
  const [confirmRelease, setConfirmRelease] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [message, setMessage] = useState(ready ? "" : "无法读取待核对记录，请检查浏览器会话存储后重试。")
  const active = useRef(false)
  const sending = useRef(false)
  const original = pending && "file" in pending ? pending.file : null
  const retryAllowed = missing && !!pending && "file" in pending && pending.size_breakdown_required === true && validPurchaseWorkbook(pending.file)
  const mismatch = !!(original && file && (file.name !== original.name || file.size !== original.size))
  const busy = action !== null
  const uploading = action === "upload" || action === "retry"

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [key, owner])

  function clearRecord(record: Pending) {
    if (!key || sessionStorage.getItem(key) !== JSON.stringify(record)) throw new Error("待核对记录已变更")
    sessionStorage.removeItem(key)
    setPending(null)
  }

  async function submit(mode: Action) {
    if (!key || !enabled || !ready || receipt || sending.current) return
    if (mode === "upload" ? pending || !file : !pending) return
    if (mode === "retry" && (!retryAllowed || !original || !file || mismatch)) return
    if (mode === "release" && (!missing || !confirmRelease)) return
    const checking = mode === "check" || mode === "release"
    let record: Pending
    try {
      const saved = readUnverified(key, owner)
      if (JSON.stringify(saved) !== JSON.stringify(pending)) {
        setPending(saved)
        setMissing(false)
        setConfirmRelease(false)
        setFile(null)
        setMessage("待核对记录已变更，请重新确认。")
        return
      }
      if (saved) record = saved
      else {
        if (!file || mode !== "upload") return
        record = { request_id: newPickingRequestId(), expected_applicant_open_id: owner,
          size_breakdown_required: true, file: { name: file.name, size: file.size } }
        sessionStorage.setItem(key, JSON.stringify(record))
      }
    } catch {
      setMessage("无法保留待核对记录，尚未上传。请允许浏览器使用会话存储后重试。")
      return
    }
    sending.current = true
    setAction(mode)
    setMissing(false)
    setConfirmRelease(false)
    setMessage("")
    setPending(record)
    try {
      const user = mode === "upload" ? null : await recheck()
      if (mode !== "upload" && user?.open_id !== owner) {
        if (active.current) setMessage("无法确认原账号，请使用提交时的飞书账号继续核对。")
        return
      }
      if (!active.current) return
      // 文件重新选择期间原上传可能已经完成。重试或结束前优先采用本人迟到的回执。
      let result = mode === "upload" ? null : await lookupPurchaseReceipt(record.request_id)
      if (!active.current) return
      if (sessionStorage.getItem(key) !== JSON.stringify(record)) {
        setMessage("待核对记录已变化，请重新打开新增需求核对。")
        return
      }
      if (!result && mode === "check") {
        setMissing(true)
        return
      }
      if (!result && mode === "release") {
        clearRecord(record)
        setFile(null)
        return
      }
      if (!result) {
        if (mode === "retry" && user?.purchase_access?.can_create !== true) {
          setMessage("当前账号已无法新增采购需求，未重新上传。")
          return
        }
        if (!("file" in record) || !file) return
        result = await uploadPurchaseWorkbook(record, file, AbortSignal.timeout(60000))
      }
      if (!active.current) return
      if (result.kind !== "create" || ("file" in record ? !matchesPurchaseWorkbook(result, record)
        : result.status !== undefined || result.line_count !== record.lines.length)) throw new Error("回执不匹配")
      clearRecord(record)
      setFile(null)
      if (result.status === "uploaded" || result.fields?.length || result.line_details?.length) setReceipt(result)
      else onCreated(result)
    } catch (reason) {
      if (!active.current) return
      const error = reason instanceof ApiError ? reason : null
      if (mode === "upload" && error && [400, 401, 403, 405, 413, 415, 422].includes(error.status)) {
        try {
          clearRecord(record)
          setMessage(error.message || "上传失败，请重新选择文件。")
        } catch {
          setMessage("无法更新待核对记录，请保留当前页面并联系管理员。")
        }
      } else {
        setMessage(checking ? "暂时无法核对原需求，请稍后再查。" : "上传结果尚未确认，请先查询结果，避免重复新增。")
      }
    } finally {
      sending.current = false
      if (active.current) setAction(null)
    }
  }

  const finish = () => receipt?.status === "created" ? onCreated(receipt) : onClose()
  return (
    <ConfirmationDialog open={enabled} busy={busy} onClose={finish} bodyClassName="p-0"
      title={receipt ? "上传结果" : pending && !uploading ? "核对采购需求提交结果" : "新增采购需求"}>
      <div className="min-w-0 space-y-4 p-5 text-sm [overflow-wrap:anywhere]">
        {receipt ? <>
          <p role="status" className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="text-success-text size-5 shrink-0" aria-hidden="true" />
            {receipt.status === "uploaded" ? "Excel 已上传，尚未生成采购需求。"
              : `已新增 ${receipt.line_count} 条采购需求，免初审，已进入采购确认。`}
          </p>
          {receipt.file && <p className="text-muted-foreground"><bdi>{receipt.file.name}</bdi> · {fileSize(receipt.file.size)}</p>}
          {!!receipt.fields?.length && <PurchaseFields fields={receipt.fields} />}
          {receipt.line_details && <SizePreview rows={receipt.line_details} />}
        </> : <>
          {pending && !uploading ? <div className="space-y-1">
            {original && <p><bdi>{original.name}</bdi> · {fileSize(original.size)}</p>}
            <p className="text-muted-foreground text-xs">请求编号 {pending.request_id}</p>
          </div> : <div className="space-y-2">
            <p>请下载新版 Excel 模板。商品新增成功后免初审，直接进入采购确认。</p>
            <p className="text-muted-foreground text-sm">前六列不变，G 列起默认「尺码34」至「尺码40」，可调整或连续增加尺码列，如「尺码35.5」，最多 32 列。每行逐码填写双数，合计须等于本行数量。空白尺码不提交，填 0 会保留。</p>
          </div>}
          {missing && <p role="status">{confirmRelease
            ? "将再次查询原编号。仍未查到时，只清除本页的待核对记录。原上传可能还在处理中，结束核对不会撤销提交。重新上传前请先核对采购确认清单，避免重复新增。"
            : retryAllowed ? "暂未查到上传记录。可用原文件按原编号重试，或在原文件丢失时结束核对。"
              : "暂未查到原需求。结束核对后，可使用新版 Excel 模板重新新增。"}</p>}
          {!confirmRelease && (!pending || retryAllowed || uploading) && <AttachmentPicker files={file ? [file] : []} disabled={!ready || busy}
            onChange={files => { setFile(files[0] ?? null); setMessage("") }} />}
          {!confirmRelease && retryAllowed && mismatch && <p role="alert" className="text-danger-text">文件名或大小与原文件不一致，请重新选择。</p>}
          {message && <p role="alert" className="text-danger-text whitespace-pre-wrap">{message}</p>}
        </>}
      </div>
      <footer className="border-border flex flex-wrap justify-end gap-2 border-t px-5 py-4">
        {receipt ? <Button className={controlClass} onClick={finish}>{receipt.status === "created" && canReadConfirmations ? "查看采购确认" : "完成"}</Button> : confirmRelease ? <>
          <Button className={controlClass} variant="outline" disabled={busy} onClick={() => setConfirmRelease(false)}>返回核对</Button>
          <Button className={controlClass} disabled={busy} onClick={() => void submit("release")}>确认结束核对</Button>
        </> : <>
          <Button className={controlClass} variant="outline" disabled={busy} onClick={onClose}>{pending && !uploading ? "关闭" : "取消"}</Button>
          {missing && <Button className={controlClass} variant="outline" disabled={busy} onClick={() => setConfirmRelease(true)}>结束核对</Button>}
          {pending && !uploading && <Button className={controlClass} variant={retryAllowed ? "outline" : "default"}
            disabled={busy || !ready} onClick={() => void submit("check")}>{busy ? "正在查询…" : "查询提交结果"}</Button>}
          {(!pending || retryAllowed || uploading) && <Button className={controlClass}
            disabled={!ready || !file || mismatch || busy} onClick={() => void submit(retryAllowed ? "retry" : "upload")}>
            <Upload aria-hidden="true" className="size-4" />{busy ? "上传中…" : retryAllowed ? "按原编号重试" : "上传 Excel"}
          </Button>}
        </>}
      </footer>
    </ConfirmationDialog>
  )
}
