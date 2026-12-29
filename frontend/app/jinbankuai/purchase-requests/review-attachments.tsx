"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Download, FileSpreadsheet, FileText, Paperclip, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  ApiError, getPurchaseTemplate, purchaseAttachmentError, PURCHASE_ATTACHMENT_ACCEPT, PURCHASE_EXCEL_ACCEPT,
  PURCHASE_FILE_BYTES, validPurchaseWorkbook, type PendingDemand, type PurchaseField,
} from "@/lib/jinbankuai/api"

type ReviewAttachmentsProps = {
  line: PendingDemand
  files: File[]
  onChange: (files: File[]) => void
  disabled?: boolean
}

function TemplateDownload({ disabled }: { disabled?: boolean }) {
  const active = useRef<AbortController | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => () => active.current?.abort(), [])

  async function download() {
    if (disabled || active.current) return
    const controller = new AbortController()
    active.current = controller
    setLoading(true)
    setError("")
    try {
      const file = await getPurchaseTemplate(AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      if (controller.signal.aborted) return
      const link = document.createElement("a")
      link.href = URL.createObjectURL(file)
      link.download = "采购需求模板.xlsx"
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof ApiError ? reason.message : "模板下载失败，请稍后重试。")
    } finally {
      active.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  return (
    <div className="space-y-1">
      <Button variant="outline" disabled={disabled || loading} onClick={() => void download()} className="min-h-11 md:min-h-9">
        <Download aria-hidden="true" className="size-4" />{loading ? "正在下载…" : "下载 Excel 模板"}
      </Button>
      {error && <p role="alert" className="text-danger-text text-sm">{error}</p>}
    </div>
  )
}

function fileKey(file: File) {
  return JSON.stringify([file.name, file.size, file.lastModified])
}

export function fileSize(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"]
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${Number(value.toFixed(1))} ${units[unit]}`
}

export function PurchaseFields({ fields }: { fields: PurchaseField[] }) {
  return (
    <dl className="grid grid-cols-[minmax(5rem,1fr)_2fr] gap-x-4 gap-y-3 text-sm [overflow-wrap:anywhere]">
      {fields.map(({ label, value }, i) => <div key={i} className="contents">
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="whitespace-pre-wrap select-text">{value ?? "—"}</dd>
      </div>)}
    </dl>
  )
}

// 上传反馈只属于当前版本的整份申请或人工明细。
export function ReviewAttachments(props: ReviewAttachmentsProps) {
  const { line } = props
  const target = "scope" in line ? "request" : `line:${line.line_no}`
  return <AttachmentPicker key={`${line.request_id}:${target}:${line.revision}`} {...props} />
}

export function AttachmentPicker({ line, files, onChange, disabled }: Omit<ReviewAttachmentsProps, "line"> & { line?: PendingDemand }) {
  const input = useRef<HTMLInputElement>(null)
  const chooser = useRef<HTMLButtonElement>(null)
  const feedbackId = useId()
  const [dragging, setDragging] = useState(false)
  const [feedback, setFeedback] = useState("")
  const excel = !line
  const label = !line ? (files.length ? "更换 Excel 文件" : "选择 Excel 文件") : "scope" in line
    ? `为${line.applicant_name}的整份运营备货申请选择附件，可多选`
    : `为 ${line.goods_no} 第 ${line.line_no} 行选择附件，可多选`

  function add(selected: File[]) {
    if (disabled || !selected.length) return
    if (excel) {
      const file = selected[0]
      const error = selected.length !== 1 ? "每次只能上传一份 Excel 文件。" : !file.size ? "文件为空，请重新选择。"
        : file.size > PURCHASE_FILE_BYTES ? "文件不能超过 10 MiB。"
        : !validPurchaseWorkbook(file) ? "请选择 .xlsx 格式的 Excel 文件。" : ""
      setFeedback(error)
      onChange(error ? [] : [file])
      return
    }
    const seen = new Set(files.map(fileKey))
    const added: File[] = []
    let empty = 0
    let duplicates = 0
    for (const file of selected) {
      if (!file.size) { empty++; continue }
      const key = fileKey(file)
      if (seen.has(key)) { duplicates++; continue }
      seen.add(key)
      added.push(file)
    }
    const error = purchaseAttachmentError([...files, ...added])
    if (error) {
      setFeedback(`未添加本次所选附件。${error}`)
      return
    }
    const skipped = [empty && `${empty} 个空文件`, duplicates && `${duplicates} 个重复文件`].filter(Boolean)
    setFeedback(skipped.length ? `已跳过 ${skipped.join("、")}。` : "")
    if (added.length) onChange([...files, ...added])
  }

  return (
    <div className="min-w-0 space-y-2 text-sm">
      <TemplateDownload disabled={disabled} />
      <p className="text-muted-foreground text-xs leading-5">
        {excel ? "每份填写 1–200 行，货号按文本填写以保留前导零。" : "支持 .xlsx、PNG、JPEG 和 PDF。每个文件最多 10 MiB，每批最多 10 个，共 20 MiB。"}
      </p>
      <input ref={input} hidden type="file" multiple={!excel} accept={excel ? PURCHASE_EXCEL_ACCEPT : PURCHASE_ATTACHMENT_ACCEPT} disabled={disabled} aria-label={label}
        onChange={event => {
          const selected = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ""
          add(selected)
        }} />
      <div className="min-w-0"
        onDragOver={event => {
          event.preventDefault()
          const accept = !disabled && event.dataTransfer.types.includes("Files")
          event.dataTransfer.dropEffect = accept ? "copy" : "none"
          setDragging(accept)
        }}
        onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false)
        }}
        onDrop={event => {
          event.preventDefault()
          event.stopPropagation()
          setDragging(false)
          add(Array.from(event.dataTransfer.files))
        }}>
        <Button ref={chooser} variant="ghost" disabled={disabled} onClick={() => input.current?.click()}
          aria-label={label} aria-describedby={feedbackId}
          className={`w-full border border-dashed ${excel ? "min-h-36 flex-col gap-2 py-5" : "min-h-16 flex-wrap gap-y-1 py-3"} ${dragging && !disabled
            ? "border-primary bg-primary/5" : "border-border bg-muted/30"}`}>
          {excel ? <>
            <FileSpreadsheet aria-hidden="true" className="text-success-text size-7" />
            <span>{dragging && !disabled ? "松开选择文件" : label}</span>
            <span className="text-muted-foreground text-xs font-normal">可拖入一份 .xlsx 文件，最多 10 MiB</span>
          </> : <>
            <span className="inline-flex items-center gap-1.5">
              <Paperclip aria-hidden="true" className="size-4" />{dragging && !disabled ? "松开添加附件" : "选择附件"}
            </span>
            <span className="text-muted-foreground text-xs font-normal">可多选或拖入文件</span>
          </>}
        </Button>
      </div>
      <div id={feedbackId} role="status" aria-atomic="true" className="space-y-1 empty:hidden">
        {feedback && <p className={excel ? "text-danger-text text-sm" : "text-warning-text text-xs"}>{feedback}</p>}
        {!!files.length && (excel ? <p className="sr-only">已选择 {files[0].name}</p> : <p className="text-muted-foreground text-xs">待上传 {files.length} 个文件</p>)}
      </div>
      {!!files.length && (
        <ul aria-label="待上传附件" className="divide-border min-w-0 divide-y">
          {files.map((file, index) => (
            <li key={fileKey(file)} className="flex min-w-0 items-center gap-2 py-1">
              <FileText aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="[overflow-wrap:anywhere]"><bdi>{file.name}</bdi></p>
                <p className="text-muted-foreground tabular text-xs">{fileSize(file.size)}</p>
              </div>
              <Button variant="ghost" className="text-muted-foreground hover:text-danger-text min-h-11 w-11 shrink-0"
                aria-label={`移除 ${file.name}`} disabled={disabled} onClick={() => {
                  setFeedback("")
                  onChange(files.filter((_, position) => position !== index))
                  chooser.current?.focus({ preventScroll: true })
                }}>
                <X aria-hidden="true" className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
