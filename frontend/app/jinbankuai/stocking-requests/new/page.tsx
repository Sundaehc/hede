"use client"

import Link from "next/link"
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react"
import { createPortal } from "react-dom"
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button, buttonClassName } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { Input } from "@/components/ui/input"
import { ApiError, submitStockingRequest, type StockingReceipt, type StockingRequestBody } from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { isStockingTime } from "@/lib/jinbankuai/stocking-time"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { STOCKING_REQUESTS, VIEW_STOCKING_REQUEST } from "@/lib/jinbankuai/workspace-pages"
import { StockingApplicationInfo } from "../stocking-application-info"
import { StockingGoodsImage } from "../stocking-goods-image"
import { forgetStockingList } from "../stocking-list-state"
import { categoryOptions, channelOptions } from "../stocking-request-options"
import {
  MAX_LINES, MAX_QUANTITY, advanceDraft, clearPending, emptyFields, isValidGoodsNo, lookupPending, prepareStockingLines, readArrivalDate,
  pendingDraft, readDraft, readPending, reusableRequestId, saveDraft, singleGoodsNo, splitDraft, type SavedDraft, type StockingDraft, type StockingLine,
} from "./stocking-session"

const controlClass = "min-h-11 md:min-h-9"
const detailLabelClass = "mb-1.5 block text-sm font-medium"
const weekDays = ["一", "二", "三", "四", "五", "六", "日"]
const draftErrors = {
  restore: "无法恢复本页草稿，重新填写后将替换旧草稿。",
  save: "草稿未保存，请保留当前页面并检查浏览器会话存储。",
} as const
const backLinkClass = `${buttonClassName} ${controlClass} border-border bg-card hover:bg-muted border`

type EditableLineField = "quantity" | "expectedArrival"
const firstBatch: StockingLine = { id: 0, goodsNo: "", quantity: "", expectedArrival: "" }

function localDateString(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function dateFromString(value: string) {
  const normalized = readArrivalDate(value)
  if (!normalized) return null
  const [year, month, day] = normalized.split("-").map(Number)
  return new Date(year, month - 1, day)
}

function monthStart(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function ArrivalDateField({
  batch,
  value,
  onChange,
}: {
  batch: string
  value: string
  onChange: (value: string) => void
}) {
  const [touched, setTouched] = useState(false)
  const [isOpen, setIsOpen] = useState(false)
  const [viewMonth, setViewMonth] = useState(() => monthStart(new Date()))
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const [pendingFocusDate, setPendingFocusDate] = useState<string | null>(null)
  const errorId = useId()
  const dialogId = useId()
  const fieldRef = useRef<HTMLDivElement>(null)
  const date = readArrivalDate(value)
  const invalid = touched && Boolean(value.trim()) && !date
  const selectedDate = dateFromString(date)
  const today = localDateString(new Date())
  const calendarDays = !isOpen ? [] : Array.from({ length: 42 }, (_, index) => {
    const firstWeekday = (viewMonth.getDay() + 6) % 7
    return new Date(viewMonth.getFullYear(), viewMonth.getMonth(), index - firstWeekday + 1)
  })

  function changeValue(next: string) {
    setTouched(false)
    onChange(next)
  }

  function updatePosition() {
    const field = fieldRef.current
    if (!field) return
    const rect = field.getBoundingClientRect()
    const width = Math.min(304, window.innerWidth - 24)
    const estimatedHeight = 360
    const top = rect.bottom + 6 + estimatedHeight <= window.innerHeight - 12
      ? rect.bottom + 6
      : Math.max(12, rect.top - estimatedHeight - 6)
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12)
    setPosition({ top, left })
  }

  function openCalendar(focusDate = false) {
    const anchorMonth = selectedDate ?? new Date()
    setViewMonth(monthStart(anchorMonth))
    updatePosition()
    setPendingFocusDate(focusDate ? localDateString(anchorMonth) : null)
    setIsOpen(true)
  }

  function chooseDate(next: Date) {
    changeValue(localDateString(next))
    setIsOpen(false)
    fieldRef.current?.querySelector("input")?.focus()
  }

  useEffect(() => {
    if (!isOpen) return
    if (pendingFocusDate) {
      document.querySelector<HTMLButtonElement>(`[data-calendar-date="${pendingFocusDate}"]`)?.focus()
    }
    const field = fieldRef.current
    const popup = document.getElementById(dialogId)
    if (field && popup) {
      const fieldRect = field.getBoundingClientRect()
      const popupRect = popup.getBoundingClientRect()
      const below = fieldRect.bottom + 6
      const top = below + popupRect.height <= window.innerHeight - 12
        ? below
        : Math.max(12, fieldRect.top - popupRect.height - 6)
      const left = Math.min(Math.max(12, fieldRect.left), window.innerWidth - popupRect.width - 12)
      popup.style.top = top + "px"
      popup.style.left = left + "px"
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      setIsOpen(false)
      fieldRef.current?.querySelector("input")?.focus()
    }
    const closeOutside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (fieldRef.current?.contains(target) || document.getElementById(dialogId)?.contains(target)) return
      setIsOpen(false)
    }
    document.addEventListener("keydown", closeOnEscape)
    document.addEventListener("pointerdown", closeOutside)
    window.addEventListener("resize", updatePosition)
    window.addEventListener("scroll", updatePosition, true)
    return () => {
      document.removeEventListener("keydown", closeOnEscape)
      document.removeEventListener("pointerdown", closeOutside)
      window.removeEventListener("resize", updatePosition)
      window.removeEventListener("scroll", updatePosition, true)
    }
  }, [dialogId, isOpen, pendingFocusDate])

  return (
    <>
      <div ref={fieldRef} className="relative min-w-0">
        <Input
          aria-label={`${batch}期望到货日期`}
          aria-describedby={invalid ? errorId : undefined}
          aria-invalid={invalid}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-controls={dialogId}
          className={`${controlClass} tabular pr-11 lg:pr-11`}
          inputMode="numeric"
          required
          placeholder="YYYY-MM-DD"
          value={value}
          onClick={() => {
            if (!isOpen) openCalendar()
          }}
          onChange={(event) => changeValue(event.target.value)}
          onBlur={() => {
            setTouched(true)
            if (date || !value.trim()) onChange(date)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || (event.key === "ArrowDown" && !isOpen)) {
              event.preventDefault()
              if (!isOpen) openCalendar(true)
            }
          }}
        />
        <button
          type="button"
          aria-label={`选择${batch}期望到货日期`}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-controls={dialogId}
          title="选择日期"
          className="text-muted-foreground hover:bg-muted focus-visible:ring-ring absolute inset-y-1 right-1 grid w-8 place-items-center rounded-md outline-none focus-visible:ring-2"
          onClick={() => isOpen ? setIsOpen(false) : openCalendar()}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && !isOpen) {
              event.preventDefault()
              openCalendar(true)
            }
          }}
        >
          <CalendarDays aria-hidden="true" className="size-4" />
        </button>
        {isOpen && position && typeof document !== "undefined" && createPortal(
          <div
            id={dialogId}
            role="dialog"
            aria-label={`${batch}期望到货日历`}
            data-arrival-calendar=""
            className="border-border bg-card text-foreground fixed z-[100] max-h-[calc(100dvh-1.5rem)] w-[min(19rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl border p-3 shadow-lg"
            style={{ top: position.top, left: position.left }}
          >
            <div className="flex items-center justify-between gap-2 px-1 pb-3">
              <button
                type="button"
                aria-label="上个月"
                className="hover:bg-muted focus-visible:ring-ring grid size-8 shrink-0 place-items-center rounded-lg outline-none focus-visible:ring-2"
                onClick={() => setViewMonth((month) => new Date(month.getFullYear(), month.getMonth() - 1, 1))}
              >
                <ChevronLeft aria-hidden="true" className="size-4" />
              </button>
              <p aria-live="polite" className="text-sm font-semibold tabular-nums">
                {viewMonth.getFullYear()}年{viewMonth.getMonth() + 1}月
              </p>
              <button
                type="button"
                aria-label="下个月"
                className="hover:bg-muted focus-visible:ring-ring grid size-8 shrink-0 place-items-center rounded-lg outline-none focus-visible:ring-2"
                onClick={() => setViewMonth((month) => new Date(month.getFullYear(), month.getMonth() + 1, 1))}
              >
                <ChevronRight aria-hidden="true" className="size-4" />
              </button>
            </div>
            <div role="group" aria-label="选择日期" className="grid grid-cols-7 gap-1 text-center">
              {weekDays.map((day) => (
                <span key={day} className="text-muted-foreground grid h-6 place-items-center text-xs">{day}</span>
              ))}
              {calendarDays.map((day) => {
                const dayValue = localDateString(day)
                const inMonth = day.getMonth() === viewMonth.getMonth()
                const isSelected = dayValue === date
                return (
                  <button
                    key={dayValue}
                    type="button"
                    data-calendar-date={dayValue}
                    aria-label={day.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" })}
                    aria-current={dayValue === today ? "date" : undefined}
                    aria-pressed={isSelected}
                    className={`grid size-8 place-items-center rounded-lg text-sm tabular-nums transition-colors hover:bg-muted focus-visible:ring-ring outline-none focus-visible:ring-2 ${inMonth ? "" : "text-muted-foreground/55"} ${isSelected ? "bg-primary text-primary-foreground hover:bg-primary" : ""}`}
                    onClick={() => chooseDate(day)}
                    onKeyDown={(event) => {
                      const offset = event.key === "ArrowLeft" ? -1
                        : event.key === "ArrowRight" ? 1
                          : event.key === "ArrowUp" ? -7
                            : event.key === "ArrowDown" ? 7
                              : 0
                      if (!offset) return
                      event.preventDefault()
                      const nextDate = new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset)
                      setPendingFocusDate(localDateString(nextDate))
                      if (nextDate.getMonth() !== viewMonth.getMonth()) setViewMonth(monthStart(nextDate))
                    }}
                  >
                    {day.getDate()}
                  </button>
                )
              })}
            </div>
            <div className="border-border mt-2 flex items-center justify-between border-t pt-2">
              <span className="text-muted-foreground text-xs">{date || "请选择日期"}</span>
              <button
                type="button"
                className="text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => chooseDate(new Date())}
              >
                今天
              </button>
            </div>
          </div>,
          document.body,
        )}
      </div>
      {invalid && <p id={errorId} className="text-danger-text mt-1 text-xs whitespace-normal">请输入有效日期</p>}
    </>
  )
}

function StockingGoodsField({ goodsNo, onChange }: { goodsNo: string; onChange: (value: string) => void }) {
  const [goodsNoChecked, setGoodsNoChecked] = useState(false)
  const errorId = useId()
  const validGoodsNo = isValidGoodsNo(goodsNo)
  const invalid = goodsNoChecked && Boolean(goodsNo.trim()) && !validGoodsNo

  useEffect(() => {
    if (!validGoodsNo) return
    const timer = window.setTimeout(() => setGoodsNoChecked(true), 420)
    return () => window.clearTimeout(timer)
  }, [goodsNo, validGoodsNo])

  function checkGoodsNo() {
    const normalized = validGoodsNo ? goodsNo.trim().toUpperCase() : goodsNo.trim()
    if (normalized !== goodsNo) onChange(normalized)
    setGoodsNoChecked(true)
  }

  return (
    <div className="flex min-w-0 items-start gap-3">
      {validGoodsNo && goodsNoChecked ? (
        <StockingGoodsImage key={goodsNo.trim().toUpperCase()} goodsNo={goodsNo.trim().toUpperCase()} loading="eager" />
      ) : <span aria-hidden="true" className="text-muted-foreground bg-muted/40 mt-1 grid size-14 shrink-0 place-items-center rounded-lg">—</span>}
      <div className="min-w-0 flex-1">
        <label className="block min-w-0">
          <span className={detailLabelClass}>货号</span>
          <Input
            aria-label="货号"
            aria-describedby={invalid ? errorId : undefined}
            aria-invalid={invalid}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="请输入完整货号"
            value={goodsNo}
            required
            maxLength={64}
            className={`${controlClass} font-mono lg:px-2`}
            onChange={(event) => {
              setGoodsNoChecked(false)
              onChange(event.target.value)
            }}
            onBlur={checkGoodsNo}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault()
                checkGoodsNo()
              }
            }}
          />
        </label>
        {invalid && <p id={errorId} className="text-danger-text mt-1 text-xs whitespace-normal">请输入3至64位字母或数字组成的货号</p>}
      </div>
    </div>
  )
}

const ArrivalBatch = memo(function ArrivalBatch({ batch, line, onChange, onRemove }: {
  batch: string
  line: StockingLine
  onChange: (id: number, field: EditableLineField, value: string) => void
  onRemove: (id: number) => void
}) {
  return (
    <li className="grid min-w-0 gap-3 sm:grid-cols-2">
      {batch && <div className="flex items-center justify-between sm:col-span-2">
        <span className="text-sm font-medium">{batch}</span>
        <Button variant="ghost" className={`${controlClass} text-danger-text`} aria-label={`删除${batch}`} onClick={() => onRemove(line.id)}>删除</Button>
      </div>}
      <label className="block min-w-0">
        <span className={detailLabelClass}>申请数量（双）</span>
        <Input
          type="number"
          step={1}
          min={1}
          max={MAX_QUANTITY}
          required
          inputMode="numeric"
          aria-label={`${batch}申请数量`}
          value={line.quantity}
          className={`${controlClass} tabular text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none lg:px-2`}
          onChange={(event) => onChange(line.id, "quantity", event.target.value)}
        />
      </label>
      <div className="min-w-0">
        <span className={detailLabelClass} aria-hidden="true">期望到货日期</span>
        <ArrivalDateField
          batch={batch}
          value={line.expectedArrival}
          onChange={(value) => onChange(line.id, "expectedArrival", value)}
        />
      </div>
    </li>
  )
})

function SubmittedBatches({ lines }: { lines: StockingRequestBody["lines"] }) {
  const sharedGoods = singleGoodsNo(lines)
  return (
    <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
      {sharedGoods && <p>货号 <strong className="font-mono">{lines[0].goods_no}</strong></p>}
      <ul className="divide-border divide-y">
        {lines.map((line, index) => (
          <li key={index} className="tabular flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-1.5">
            {!sharedGoods && <span className="font-mono">{line.goods_no}</span>}
            <span>申请 {line.quantity} 双</span>
            <span>期望到货 {line.expected_arrival_date}</span>
          </li>
        ))}
      </ul>
      {lines.length > 1 && <p className="tabular font-medium">合计 {lines.reduce((sum, line) => sum + line.quantity, 0)} 双</p>}
    </div>
  )
}

export default function NewStockingRequestPage() {
  const { state: session } = useAuthSession()
  const account = session.status === "authenticated" ? session.user.open_id : null
  // 临时网络异常会隐藏工作区，保留原账号的表单直到身份重新核实。
  const [initialAccount] = useState(account)
  const accountId = account ?? initialAccount
  const environment = process.env.BUYER_DRAFT_SCOPE
  if (session.status === "loading" && !accountId) {
    return <p role="status" className="surface-panel p-4 text-sm">正在核对申请人…</p>
  }
  if (!accountId || !environment) {
    return <p role="alert" className="surface-panel p-4 text-sm">无法确认当前账号或环境，请重新加载。</p>
  }
  if (session.status === "authenticated" && session.user.can_create_stocking_request !== true) {
    return <section className="surface-panel space-y-4 p-5 text-sm">
      <h1 className="page-title">运营备货申请</h1>
      <p role="status">当前账号未开放新增备货申请，请由运营人员提交。</p>
      <Link href={STOCKING_REQUESTS} className={backLinkClass}>查看备货申请</Link>
    </section>
  }
  const scope = `${environment}:${accountId}`
  return <StockingForm key={scope} scope={scope} accountId={accountId} active={account !== null} />
}

function StockingForm({ scope, accountId, active }: { scope: string; accountId: string; active: boolean }) {
  const { recheck } = useAuthSession()
  const pendingKey = `jinbankuai:stocking-pending:v1:${scope}`
  const draftKey = `jinbankuai:stocking-draft:v1:${scope}`
  // The form is keyed by account and environment. Restore its whole draft before the first save.
  const [initial] = useState(() => {
    let saved: StockingRequestBody | null
    try {
      saved = readPending(pendingKey, accountId)
    } catch {
      return { blocked: true, message: "无法读取本次会话的待核对记录，请保留当前页面并联系管理员。" }
    }
    let draft: SavedDraft | null = null
    let restoreError = false
    try {
      draft = readDraft(draftKey, accountId)
    } catch {
      restoreError = true
    }
    if (saved) {
      draft = { ...pendingDraft(saved), remaining: singleGoodsNo(saved.lines) ? draft?.remaining : undefined }
    }
    return { saved, draft, restoreError, message: saved ? "有一笔申请待核对，请先查询提交结果。" : "" }
  })
  const [fields, setFields] = useState(initial.draft ? {
    channel: initial.draft.channel, category: initial.draft.category, description: initial.draft.description,
  } : emptyFields)
  const [lines, setLines] = useState<StockingLine[]>(() => initial.draft?.lines.length
    ? initial.draft.lines.map((line, i) => ({ ...line, id: i + 1 })) : [firstBatch])
  const [remaining, setRemaining] = useState<StockingDraft | undefined>(initial.draft?.remaining)
  const [previousRequest, setPreviousRequest] = useState<StockingRequestBody | undefined>(initial.draft?.previousRequest)
  const [confirmation, setConfirmation] = useState<Omit<StockingRequestBody, "request_id"> | null>(null)
  const [pending, setPending] = useState<StockingRequestBody | null>(initial.saved ?? null)
  const [receipt, setReceipt] = useState<(StockingReceipt & Pick<StockingRequestBody, "lines">) | null>(null)
  const [restored, setRestored] = useState(!!initial.draft)
  const [draftError, setDraftError] = useState<keyof typeof draftErrors | null>(initial.restoreError ? "restore" : null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [formVersion, setFormVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [recovery, setRecovery] = useState<"retry" | "edit" | null>(null)
  const [message, setMessage] = useState(initial.message)
  const sending = useRef(false)
  const mounted = useRef(false)
  const activePending = useRef<StockingRequestBody | null>(null)
  const nextLine = useRef((initial.draft?.lines.length ?? 0) + 1)
  const receiptHeading = useRef<HTMLHeadingElement>(null)
  const ready = active && !initial.blocked
  const locked = !ready || busy || pending !== null
  const hasDraft = Boolean(fields.channel || fields.category || fields.description || remaining || previousRequest ||
    lines.some(line => line.goodsNo || line.quantity || line.expectedArrival))
  const legacyPending = pending && !singleGoodsNo(pending.lines)
  const originalId = confirmation && reusableRequestId(confirmation, previousRequest)

  // 旧页面的回包不得清除重新进入页面时已恢复的待核对记录。
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useLayoutEffect(() => {
    activePending.current = ready ? pending : null
  }, [ready, pending])

  const loadDraft = useCallback((draft?: SavedDraft) => {
    setFields(draft ? { channel: draft.channel, category: draft.category, description: draft.description } : emptyFields)
    setLines(draft?.lines.length ? draft.lines.map(line => ({ ...line, id: nextLine.current++ })) : [firstBatch])
    setRemaining(draft?.remaining)
    setPreviousRequest(draft?.previousRequest)
    setRestored(!!draft)
    setDraftError(null)
    setFormVersion(current => current + 1)
  }, [])

  useEffect(() => {
    if (!ready || pending || receipt || (!hasDraft && draftError === "restore")) return
    // Persist the current edit even when the form unmounts immediately after a change.
    try {
      saveDraft(draftKey, fields, lines, remaining, previousRequest)
    } catch {
      queueMicrotask(() => setDraftError("save"))
      return
    }
    if (draftError || (!hasDraft && restored)) {
      queueMicrotask(() => {
        setDraftError(null)
        if (!hasDraft) setRestored(false)
      })
    }
  }, [ready, pending, receipt, draftKey, fields, lines, remaining, previousRequest, hasDraft, draftError, restored])

  useEffect(() => {
    if (receipt) receiptHeading.current?.focus()
  }, [receipt])

  function nextDraft() {
    loadDraft(remaining ? splitDraft(remaining) : undefined)
    setReceipt(null)
    setMessage("")
  }

  function clearDraft() {
    if (locked || sending.current) return
    setConfirmClear(false)
    try {
      advanceDraft(draftKey, remaining)
      nextDraft()
    } catch {
      setMessage("无法清空草稿，请检查浏览器会话存储。")
    }
  }

  function addBatch() {
    if (locked || sending.current) return
    const id = nextLine.current++
    setLines(current => current.length >= MAX_LINES ? current : [...current, { ...firstBatch, id, goodsNo: current[0].goodsNo }])
  }

  function updateGoodsNo(goodsNo: string) {
    if (locked || sending.current) return
    setLines(current => current.map(line => ({ ...line, goodsNo })))
  }

  const updateLine = useCallback((id: number, field: EditableLineField, value: string) => {
    if (locked || sending.current) return
    setLines((current) => current.map((line) => line.id === id ? { ...line, [field]: value } : line))
  }, [locked])

  const removeLine = useCallback((id: number) => {
    if (locked || sending.current) return
    setLines((current) => current.length > 1 ? current.filter((line) => line.id !== id) : current)
  }, [locked])

  function confirmReceipt(result: StockingReceipt, body: StockingRequestBody, key: string) {
    if (result?.request_id !== body.request_id || result.line_count !== body.lines.length ||
        !isStockingTime(result.submitted_at)) {
      throw new Error("未能核实申请回执")
    }
    clearPending(key, body, draftKey, remaining)
    forgetStockingList()
    setPreviousRequest(undefined)
    setPending(null)
    setRecovery(null)
    setReceipt({ ...result, lines: body.lines })
  }

  // 仅处理实际写入的回包，重试前的查询错误不能触发清锁或切换到编辑。
  async function submitPending(body: StockingRequestBody, retry: boolean) {
    try {
      const result = await submitStockingRequest(body, AbortSignal.timeout(20000))
      if (mounted.current) confirmReceipt(result, body, pendingKey)
    } catch (error) {
      if (!mounted.current) return
      if (!retry && error instanceof ApiError && [401, 403, 404, 405, 422].includes(error.status)) {
        try {
          clearPending(pendingKey, body)
        } catch {
          setMessage("无法清除待核对记录，请检查浏览器会话存储后再核对。")
          return
        }
        setPending(null)
        setMessage([404, 405].includes(error.status) ? "当前后端尚未加载备货申请提交接口。" : error.message)
      } else if (retry && error instanceof ApiError && error.status === 422) {
        setMessage(`${error.message}。请结束核对并修改申请。`)
        setRecovery("edit")
      } else {
        setMessage("提交结果待核对，请查询原申请。")
      }
    }
  }

  async function checkReceipt(action: "lookup" | "end" | "retry" = "lookup") {
    if (!pending || !ready || sending.current || (action === "end" && (!confirmEnd || !recovery))) return
    const retry = action === "retry"
    if (retry && (recovery !== "retry" || legacyPending || pending.expected_applicant_open_id !== accountId)) return
    sending.current = true
    setBusy(true)
    setMessage("")
    setRecovery(null)
    try {
      // 本人回读仅返回当前账号的回执。换号时不能把另一个账号的 404 当成未提交。
      const user = await recheck()
      if (!mounted.current) return
      if (user?.open_id !== accountId) {
        setMessage("登录账号已变化，请回到原账号核对申请。")
        return
      }
      if (retry && user.can_create_stocking_request !== true) {
        setMessage("当前账号无权重试备货申请，请先核对提交结果。")
        return
      }
      const result = await lookupPending(pending, AbortSignal.timeout(15000))
      if (!mounted.current) return
      // 查回执期间可能切换会话或恢复另一笔记录，只能重试当前账号的原编号、原内容。
      if (retry && (activePending.current !== pending ||
          reusableRequestId(pending, readPending(pendingKey, accountId) ?? undefined) !== pending.request_id)) {
        setMessage("待核对记录已变化，未重试。请刷新后重新核对。")
        return
      }
      if (result.status === "found") {
        confirmReceipt(result.receipt, pending, pendingKey)
      } else if (retry) {
        await submitPending(pending, true)
      } else if (action === "end") {
        const draft = legacyPending ? splitDraft(pendingDraft(pending)) : { ...pendingDraft(pending), remaining, previousRequest: pending }
        clearPending(pendingKey, pending, draftKey, draft)
        loadDraft(draft)
        setPending(null)
      } else {
        setMessage(legacyPending ? "未查到原申请，结束核对后请按货号分开提交。" : "未查到原申请。可按原编号重试，或结束核对后修改。")
        setRecovery(legacyPending ? "edit" : "retry")
      }
    } catch {
      if (mounted.current) setMessage("暂时无法核对原申请，请稍后再查。")
    } finally {
      sending.current = false
      if (mounted.current) {
        setConfirmEnd(false)
        setBusy(false)
      }
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked || confirmation || confirmClear || sending.current) return
    const { channel, category } = fields
    const description = fields.description.trim()

    if (!channelOptions.includes(channel) || !categoryOptions.includes(category) || !description) {
      setMessage("请填写申请渠道、申请类别和申请说明。")
      return
    }
    const details = prepareStockingLines(lines)
    if (typeof details === "string") {
      setMessage(details)
      return
    }
    setMessage("")
    setConfirmation({ expected_applicant_open_id: accountId, channel, category, description, lines: details })
  }

  async function confirmSubmission() {
    if (!confirmation || locked || sending.current ||
        confirmation.expected_applicant_open_id !== accountId || !singleGoodsNo(confirmation.lines)) return
    sending.current = true
    setBusy(true)
    setMessage("")
    setRecovery(null)
    try {
      const body = { ...confirmation, request_id: originalId ?? newPickingRequestId() }
      if (readPending(pendingKey, accountId)) throw new Error("待核对记录已变更")
      sessionStorage.setItem(pendingKey, JSON.stringify(body))
      setPending(body)
      await submitPending(body, false)
    } catch {
      if (mounted.current) setMessage("未能核实当前待核对记录，尚未提交。请检查浏览器会话存储并刷新页面。")
    } finally {
      sending.current = false
      if (mounted.current) {
        setBusy(false)
        setConfirmation(null)
      }
    }
  }

  if (receipt) {
    return (
      <div className="app-content-wide min-w-0">
        <header className="page-header"><h1 className="page-title">运营申请</h1></header>
        <section className="surface-panel space-y-3 p-4 md:p-5" aria-labelledby="receipt-heading">
          <h2 id="receipt-heading" ref={receiptHeading} tabIndex={-1} className="text-success-text text-base font-semibold">
            备货申请已提交
          </h2>
          <time className="text-muted-foreground tabular block text-sm" dateTime={receipt.submitted_at}>{showRecordTime(receipt.submitted_at)}</time>
          <SubmittedBatches lines={receipt.lines} />
          {remaining && <p className="text-muted-foreground text-sm">其他货号的草稿已保留，请逐份核对后提交。</p>}
          <div className="flex flex-wrap gap-2">
            <Link
              href={{ pathname: VIEW_STOCKING_REQUEST, query: {
                request_id: receipt.request_id, applicant_open_id: accountId, submitted_at: receipt.submitted_at,
              } }}
              prefetch={false}
              className={`${buttonClassName} ${controlClass} bg-primary text-primary-foreground hover:opacity-90`}
            >查看申请</Link>
            <Link href={STOCKING_REQUESTS} className={backLinkClass}>返回申请清单</Link>
            <Button className={controlClass} variant="ghost" onClick={nextDraft}>{remaining ? "继续下一份草稿" : "继续新增"}</Button>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <h1 className="page-title">运营申请</h1>
        <Link href={STOCKING_REQUESTS} className={backLinkClass}>返回申请清单</Link>
      </header>

      <form className="min-w-0 space-y-5" onSubmit={onSubmit}>
        {draftError && <p role="alert" className="text-danger-text text-sm">{draftErrors[draftError]}</p>}
        {restored && !pending && !draftError && <p role="status" className="text-muted-foreground text-sm">
          {remaining ? "旧草稿包含多个货号。本次只提交当前货号，其他货号会保留为草稿。" : "已恢复当前标签页的未提交草稿。"}
        </p>}
        <fieldset disabled={locked} className="min-w-0 space-y-5">
          <StockingApplicationInfo key={formVersion} value={fields} onChange={setFields} />

          <section className="surface-panel min-w-0 overflow-hidden" aria-labelledby="stocking-details-heading">
            <div className="border-border flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3.5 md:px-5">
              <h2 id="stocking-details-heading" className="text-base font-semibold">申请明细</h2>
              {!pending && <p className="text-muted-foreground text-xs">每份申请限一个货号，可分批到货</p>}
            </div>
            {pending ? <div className="p-4 md:p-5"><SubmittedBatches lines={pending.lines} /></div> : (
              <div className="grid min-w-0 gap-4 p-4 md:p-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <StockingGoodsField goodsNo={lines[0].goodsNo} onChange={updateGoodsNo} />
                <div className="min-w-0 space-y-3">
                  <ol aria-label="到货批次" className="divide-border divide-y space-y-2 [&>li:not(:first-child)]:pt-2">
                    {lines.map((line, index) => (
                      <ArrivalBatch key={line.id} batch={lines.length > 1 ? `第 ${index + 1} 批` : ""}
                        line={line} onChange={updateLine} onRemove={removeLine} />
                    ))}
                  </ol>
                  <Button variant="outline" className={controlClass} disabled={lines.length >= MAX_LINES} onClick={addBatch}>
                    <Plus className="size-4" aria-hidden="true" />新增到货批次
                  </Button>
                </div>
              </div>
            )}
          </section>
        </fieldset>

        {message && <p role="status" className="text-danger-text text-sm">{message}</p>}
        <footer className="flex flex-wrap items-center justify-between gap-3">
          <p aria-live="polite" className="text-muted-foreground text-sm">
            {hasDraft && !pending && ready && !draftError && "草稿已保存到当前标签页"}
          </p>
          {pending ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className={controlClass} disabled={busy || !ready} onClick={() => void checkReceipt()}>
                {busy ? "正在处理…" : "查询提交结果"}
              </Button>
              {recovery && <Button variant="outline" className={controlClass} disabled={busy || !ready} onClick={() => setConfirmEnd(true)}>
                结束核对并修改
              </Button>}
              {recovery === "retry" && (
                <Button className={controlClass} disabled={busy || !ready} onClick={() => void checkReceipt("retry")}>
                  重试原申请
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className={controlClass} disabled={locked || !hasDraft} onClick={() => setConfirmClear(true)}>清空草稿</Button>
              <Button type="submit" className={controlClass} disabled={locked}>提交申请</Button>
            </div>
          )}
        </footer>
      </form>
      {confirmEnd && <ConfirmationDialog open title="结束核对并修改申请" busy={busy} onClose={() => setConfirmEnd(false)}>
        <p className="text-sm">将再次查询原申请。仍未查到时保留草稿。原申请可能还在处理中，结束核对不会撤销提交。</p>
        <p className="mt-2 text-sm">{legacyPending ? "拆分货号后将使用新编号。" : "内容不变时沿用原编号，修改后将使用新编号。"}使用新编号前请先核实原申请未提交成功，避免重复申请。</p>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button autoFocus variant="outline" className={controlClass} disabled={busy} onClick={() => setConfirmEnd(false)}>取消</Button>
          <Button className={controlClass} disabled={busy || !ready} onClick={() => void checkReceipt("end")}>
            {busy ? "正在核对…" : "确认结束核对"}
          </Button>
        </div>
      </ConfirmationDialog>}
      {confirmClear && (
        <ConfirmationDialog open title="清空草稿" onClose={() => setConfirmClear(false)}>
          <p className="text-sm">将清空当前货号的申请信息和到货计划，清空后无法恢复。{remaining && "其他货号的草稿将保留。"}</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button autoFocus variant="outline" className={controlClass} onClick={() => setConfirmClear(false)}>取消</Button>
            <Button className={controlClass} disabled={locked} onClick={clearDraft}>确认清空</Button>
          </div>
        </ConfirmationDialog>
      )}
      {confirmation && (
        <ConfirmationDialog open title="确认提交备货申请" busy={busy} onClose={() => setConfirmation(null)}>
          <p className="text-muted-foreground mb-3 text-sm">{confirmation.channel} · {confirmation.category}</p>
          {previousRequest && <p className="mb-3 text-sm">{originalId ? "内容未变，将沿用原申请编号提交。" : "内容已修改，将使用新编号。请先核实原申请未提交成功，避免重复申请。"}</p>}
          <SubmittedBatches lines={confirmation.lines} />
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button autoFocus variant="outline" className={controlClass} disabled={busy} onClick={() => setConfirmation(null)}>取消</Button>
            <Button className={controlClass} disabled={busy || !ready} onClick={() => void confirmSubmission()}>
              {busy ? "正在提交…" : "确认提交"}
            </Button>
          </div>
        </ConfirmationDialog>
      )}
    </div>
  )
}
