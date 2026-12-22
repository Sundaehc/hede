"use client"

import Link from "next/link"
import { memo, useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"
import { createPortal } from "react-dom"
import { CalendarDays, ChevronLeft, ChevronRight, ClipboardList, Plus } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button, buttonClassName } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ApiError, readStockingRequest, submitStockingRequest, type StockingReceipt, type StockingRequestBody } from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { isStockingTime } from "@/lib/jinbankuai/stocking-time"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { STOCKING_REQUESTS, VIEW_STOCKING_REQUEST } from "@/lib/jinbankuai/workspace-pages"
import { StockingApplicationInfo } from "../stocking-application-info"
import { StockingGoodsImage } from "../stocking-goods-image"
import { categoryOptions, channelOptions } from "../stocking-request-options"
import {
  MAX_LINES, MAX_QUANTITY, clearPending, emptyFields, isValidGoodsNo, readArrivalDate,
  readDraft, readPending, saveDraft, type StockingLine,
} from "./stocking-session"

const controlClass = "min-h-11 md:min-h-9"
const detailCellClass = "min-w-0 max-lg:p-0 lg:px-1.5"
const detailLabelClass = "text-muted-foreground mb-1 block text-xs lg:sr-only"
const weekDays = ["一", "二", "三", "四", "五", "六", "日"]
const draftErrors = {
  restore: "无法恢复本页草稿，重新填写后将替换旧草稿。",
  save: "草稿未保存，请保留当前页面并检查浏览器会话存储。",
} as const
const backLinkClass = `${buttonClassName} ${controlClass} border-border bg-card hover:bg-muted border`

type EditableLineField = Exclude<keyof StockingLine, "id">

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
  number,
  value,
  onChange,
}: {
  number: number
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
          aria-label={`明细 ${number} 期望到货日期`}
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
          aria-label={`选择明细 ${number} 的期望到货日期`}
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
            aria-label={`明细 ${number} 期望到货日历`}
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

const StockingDetailRow = memo(function StockingDetailRow({
  number,
  line,
  onChange,
  onRemove,
}: {
  number: number
  line: StockingLine
  onChange: (id: number, field: EditableLineField, value: string) => void
  onRemove: (id: number) => void
}) {
  const goodsNo = line.goodsNo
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
    if (normalized !== goodsNo) onChange(line.id, "goodsNo", normalized)
    setGoodsNoChecked(true)
  }

  return (
    <TableRow role="row" className="hover:bg-transparent max-lg:grid max-lg:gap-3 max-lg:p-4 max-sm:grid-cols-[3.5rem_minmax(0,1fr)] max-sm:items-end sm:max-lg:grid-cols-2 max-sm:[&>td:nth-child(n+4)]:col-span-full">
      <TableCell role="cell" className="tabular text-muted-foreground text-xs max-lg:col-span-full max-lg:p-0 max-lg:font-medium lg:[&:not(:last-child)]:border-r">
        <span className="lg:hidden">明细 </span>{number}
      </TableCell>
      <TableCell role="cell" className={`${detailCellClass} lg:[&:not(:last-child)]:border-r`}>
        <span className="sr-only">图片</span>
        {validGoodsNo && goodsNoChecked ? (
          <StockingGoodsImage
            key={goodsNo.trim().toUpperCase()}
            goodsNo={goodsNo.trim().toUpperCase()}
            loading="eager"
          />
        ) : <span className="text-muted-foreground max-sm:bg-muted/40 max-sm:grid max-sm:size-14 max-sm:place-items-center max-sm:rounded-lg">—</span>}
      </TableCell>
      <TableCell role="cell" className={`${detailCellClass} lg:[&:not(:last-child)]:border-r`}>
        <label className="block min-w-0">
          <span className={detailLabelClass}>货号</span>
          <Input
            aria-label={`明细 ${number} 货号`}
            aria-describedby={invalid ? errorId : undefined}
            aria-invalid={invalid}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="请输入货号"
            value={goodsNo}
            required
            maxLength={64}
            className={`${controlClass} font-mono lg:px-2`}
            onChange={(event) => {
              setGoodsNoChecked(false)
              onChange(line.id, "goodsNo", event.target.value)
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
      </TableCell>
      <TableCell role="cell" className={`${detailCellClass} lg:[&:not(:last-child)]:border-r`}>
        <label className="block min-w-0">
          <span className={detailLabelClass}>申请数量</span>
          <Input
            type="number"
            step={1}
            min={1}
            max={MAX_QUANTITY}
            required
            inputMode="numeric"
            aria-label={`明细 ${number} 申请数量`}
            value={line.quantity}
            className={`${controlClass} tabular text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none lg:px-2`}
            onChange={(event) => onChange(line.id, "quantity", event.target.value)}
          />
        </label>
      </TableCell>
      <TableCell role="cell" className={`${detailCellClass} lg:[&:not(:last-child)]:border-r`}>
        <span className={detailLabelClass} aria-hidden="true">期望到货日期</span>
        <ArrivalDateField
          number={number}
          value={line.expectedArrival}
          onChange={(value) => onChange(line.id, "expectedArrival", value)}
        />
      </TableCell>
      <TableCell role="cell" className="text-center max-lg:col-span-full max-lg:p-0 max-lg:text-right lg:px-1">
        <Button variant="ghost" className={`${controlClass} text-danger-text`} aria-label={`删除明细 ${number}`} onClick={() => onRemove(line.id)}>
          删除
        </Button>
      </TableCell>
    </TableRow>
  )
})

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
  const pendingKey = `jinbankuai:stocking-pending:v1:${scope}`
  const draftKey = `jinbankuai:stocking-draft:v1:${scope}`
  const [initial] = useState(() => {
    let saved: StockingRequestBody | null
    try {
      saved = readPending(pendingKey, accountId)
    } catch {
      return { blocked: true, message: "无法读取本次会话的待核对记录，请保留当前页面并联系管理员。" }
    }
    if (saved) {
      return {
        saved, message: "有一笔申请待核对，请先查询提交结果。",
        fields: { channel: saved.channel, category: saved.category, description: saved.description },
        lines: saved.lines.map((line, i) => ({
          id: i + 1, goodsNo: line.goods_no, quantity: String(line.quantity), expectedArrival: line.expected_arrival_date,
        })),
      }
    }
    try {
      const draft = readDraft(draftKey)
      if (!draft) return {}
      const { lines, ...fields } = draft
      return { fields, lines: lines.map((line, i) => ({ ...line, id: i + 1 })), restored: true }
    } catch {
      return { restoreError: true }
    }
  })
  const [fields, setFields] = useState(initial.fields ?? emptyFields)
  const [lines, setLines] = useState<StockingLine[]>(initial.lines ?? [])
  const [confirmation, setConfirmation] = useState<Omit<StockingRequestBody, "request_id"> | null>(null)
  const [pending, setPending] = useState<StockingRequestBody | null>(initial.saved ?? null)
  const [receipt, setReceipt] = useState<StockingReceipt | null>(null)
  const [restored, setRestored] = useState(Boolean(initial.restored))
  const [draftError, setDraftError] = useState<keyof typeof draftErrors | null>(initial.restoreError ? "restore" : null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [formVersion, setFormVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [canRetry, setCanRetry] = useState(false)
  const [message, setMessage] = useState(initial.message ?? "")
  const sending = useRef(false)
  const nextLine = useRef((initial.lines?.length ?? 0) + 1)
  const receiptHeading = useRef<HTMLHeadingElement>(null)
  const ready = active && !initial.blocked
  const locked = !ready || busy || pending !== null
  const hasDraft = Boolean(fields.channel || fields.category || fields.description || lines.length)

  useEffect(() => {
    if (!ready || pending || receipt || (!hasDraft && draftError === "restore")) return
    // Persist the current edit even when the form unmounts immediately after a change.
    try {
      saveDraft(draftKey, fields, lines)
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
  }, [ready, pending, receipt, draftKey, fields, lines, hasDraft, draftError, restored])

  useEffect(() => {
    if (receipt) receiptHeading.current?.focus()
  }, [receipt])

  function resetForm() {
    setFields(emptyFields)
    setLines([])
    setMessage("")
    setRestored(false)
    setDraftError(null)
    setFormVersion((current) => current + 1)
  }

  function clearDraft() {
    if (locked || sending.current) return
    setConfirmClear(false)
    try {
      sessionStorage.removeItem(draftKey)
      resetForm()
    } catch {
      setMessage("无法清空草稿，请检查浏览器会话存储。")
    }
  }

  function addLine(copyFirst = false) {
    const id = nextLine.current++
    setLines((current) => {
      const first = copyFirst ? current[0] : undefined
      const next: StockingLine = {
        id,
        goodsNo: "",
        quantity: first?.quantity ?? "",
        expectedArrival: first?.expectedArrival ?? "",
      }
      return [...current, next]
    })
  }

  const updateLine = useCallback((id: number, field: EditableLineField, value: string) => {
    if (locked || sending.current) return
    setLines((current) => current.map((line) => line.id === id ? { ...line, [field]: value } : line))
  }, [locked])

  const removeLine = useCallback((id: number) => {
    if (locked || sending.current) return
    setLines((current) => current.filter((line) => line.id !== id))
  }, [locked])

  function confirmReceipt(result: StockingReceipt, body: StockingRequestBody, key: string) {
    if (result?.request_id !== body.request_id || result.line_count !== body.lines.length ||
        !isStockingTime(result.submitted_at)) {
      throw new Error("未能核实申请回执")
    }
    clearPending(key, body, draftKey)
    setPending(null)
    setCanRetry(false)
    resetForm()
    setReceipt(result)
  }

  async function send(body: StockingRequestBody, key: string, retry = false) {
    if (!ready || body.expected_applicant_open_id !== accountId) return
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setMessage("")
    setCanRetry(false)
    try {
      if (!retry) sessionStorage.setItem(key, JSON.stringify(body))
    } catch {
      setMessage("无法保留待核对记录，请允许此页面使用浏览器会话存储后重试。")
      setBusy(false)
      sending.current = false
      return
    }
    setPending(body)
    try {
      confirmReceipt(await submitStockingRequest(body, AbortSignal.timeout(20000)), body, key)
    } catch (error) {
      if (!retry && error instanceof ApiError && [401, 403, 404, 405, 422].includes(error.status)) {
        try {
          clearPending(key, body)
        } catch {
          setMessage("无法清除待核对记录，请检查浏览器会话存储后再核对。")
          return
        }
        setPending(null)
        setMessage([404, 405].includes(error.status) ? "当前后端尚未加载备货申请提交接口。" : error.message)
      } else {
        setMessage("提交结果待核对，请查询原申请。")
      }
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  async function checkReceipt() {
    if (!pending || !ready || sending.current) return
    sending.current = true
    setBusy(true)
    setMessage("")
    setCanRetry(false)
    try {
      confirmReceipt(await readStockingRequest(pending.request_id, AbortSignal.timeout(15000)), pending, pendingKey)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && error.detail === "未找到该备货申请") {
        setMessage("暂未查到提交记录，可用原申请编号再次提交。")
        setCanRetry(true)
      } else {
        setMessage("暂时无法核对原申请，请稍后再查。")
      }
    } finally {
      sending.current = false
      setBusy(false)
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
    if (!lines.length) {
      setMessage("请至少新增一条申请明细。")
      return
    }
    const details: StockingRequestBody["lines"] = []
    for (const [index, line] of lines.entries()) {
      const goodsNo = line.goodsNo.trim().toUpperCase()
      const date = readArrivalDate(line.expectedArrival)
      const quantity = Number(line.quantity)
      if (!isValidGoodsNo(line.goodsNo) || !/^\d+$/.test(line.quantity) ||
          !Number.isInteger(quantity) || quantity <= 0 || quantity > MAX_QUANTITY || !date) {
        setMessage(`请核对第 ${index + 1} 行的货号、申请数量和期望到货日期。`)
        return
      }
      details.push({ goods_no: goodsNo, quantity, expected_arrival_date: date })
    }
    setMessage("")
    setConfirmation({ expected_applicant_open_id: accountId, channel, category, description, lines: details })
  }

  async function confirmSubmission() {
    if (!confirmation || locked || sending.current ||
        confirmation.expected_applicant_open_id !== accountId) return
    try {
      await send({ ...confirmation, request_id: newPickingRequestId() }, pendingKey)
    } finally {
      setConfirmation(null)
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
          <p className="text-sm">
            <time className="tabular" dateTime={receipt.submitted_at}>{showRecordTime(receipt.submitted_at)}</time>
            <span className="mx-2" aria-hidden="true">·</span>共 {receipt.line_count} 条明细
          </p>
          <div className="flex flex-wrap gap-2">
            <Link
              href={{ pathname: VIEW_STOCKING_REQUEST, query: { applicant_open_id: accountId, submitted_at: receipt.submitted_at } }}
              prefetch={false}
              className={`${buttonClassName} ${controlClass} bg-primary text-primary-foreground hover:opacity-90`}
            >查看申请</Link>
            <Link href={STOCKING_REQUESTS} className={backLinkClass}>返回申请清单</Link>
            <Button className={controlClass} variant="ghost" onClick={() => setReceipt(null)}>继续新增</Button>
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
        {restored && !pending && !draftError && <p role="status" className="text-muted-foreground text-sm">已恢复当前标签页的未提交草稿。</p>}
        <fieldset disabled={locked} className="min-w-0 space-y-5">
          <StockingApplicationInfo key={formVersion} value={fields} onChange={setFields} />

          <section className="surface-panel min-w-0 overflow-hidden" aria-labelledby="stocking-details-heading">
            <div className="border-border flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 md:px-5">
              <h2 id="stocking-details-heading" className="text-base font-semibold">申请明细</h2>
              <Button type="button" className={controlClass} disabled={lines.length >= MAX_LINES} onClick={() => addLine()}>
                <Plus className="size-4" aria-hidden="true" />
                新增明细
              </Button>
            </div>
            <Table aria-label="申请明细" role="table" className="max-lg:block lg:table-fixed">
              <colgroup className="max-lg:hidden" aria-hidden="true">
                <col className="w-[7%]" />
                <col className="w-[9%]" />
                <col className="w-[40%]" />
                <col className="w-[13%]" />
                <col className="w-[23%]" />
                <col className="w-[8%]" />
              </colgroup>
              <TableHeader role="rowgroup" className="bg-muted/60 max-lg:sr-only">
                <TableRow role="row" className="hover:bg-transparent">
                  <TableHead role="columnheader" scope="col" className="text-center text-xs lg:[&:not(:last-child)]:border-r">序号</TableHead>
                  <TableHead role="columnheader" scope="col" className="text-center text-xs lg:[&:not(:last-child)]:border-r">图片</TableHead>
                  <TableHead role="columnheader" scope="col" className="text-center text-xs lg:[&:not(:last-child)]:border-r">货号</TableHead>
                  <TableHead role="columnheader" scope="col" className="text-center text-xs lg:[&:not(:last-child)]:border-r">申请数量</TableHead>
                  <TableHead role="columnheader" scope="col" className="text-center text-xs lg:[&:not(:last-child)]:border-r">期望到货日期</TableHead>
                  <TableHead role="columnheader" scope="col" className="w-16 text-center text-xs">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody role="rowgroup" className="max-lg:block">
                {lines.length === 0 && (
                  <TableRow role="row" className="hover:bg-transparent max-lg:block">
                    <TableCell role="cell" colSpan={6} className="max-lg:block">
                      <div className="text-muted-foreground grid place-content-center justify-items-center gap-3 py-6 text-center text-sm">
                        <ClipboardList className="size-8" strokeWidth={1.5} aria-hidden="true" />
                        <p>点击「新增明细」填写货号和申请数量</p>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
                {lines.map((line, index) => (
                  <StockingDetailRow
                    key={line.id}
                    number={index + 1}
                    line={line}
                    onChange={updateLine}
                    onRemove={removeLine}
                  />
                ))}
              </TableBody>
              {lines.length > 0 && (
                <TableFooter className="bg-card max-lg:block">
                  <TableRow role="row" className="hover:bg-transparent max-lg:block">
                    <TableCell role="cell" colSpan={6} className="px-3 py-1.5 max-lg:block md:px-5">
                      <div className="flex justify-center">
                        <Button
                          type="button"
                          disabled={lines.length >= MAX_LINES}
                          variant="ghost"
                          className="text-muted-foreground size-8 min-h-8 w-8 shrink-0 gap-0 rounded-full border border-border px-0 py-0"
                          style={{ minHeight: 32, padding: 0, gap: 0 }}
                          aria-label="复制首行数量和到货日期并新增一行"
                          title="复制首行数量和到货日期并新增一行"
                          onClick={() => addLine(true)}
                        >
                          <Plus className="size-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                </TableFooter>
              )}
            </Table>
          </section>
        </fieldset>

        {message && <p role="status" className="text-danger-text text-sm">{message}</p>}
        <footer className="flex flex-wrap items-center justify-between gap-3">
          <p aria-live="polite" className="text-muted-foreground text-sm">
            共 {pending?.lines.length ?? lines.length} 条明细
            {hasDraft && !pending && ready && !draftError && " · 草稿已保存到当前标签页"}
          </p>
          {pending ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className={controlClass} disabled={busy || !ready} onClick={() => void checkReceipt()}>
                {busy ? "正在处理…" : "查询提交结果"}
              </Button>
              {canRetry && (
                <Button className={controlClass} disabled={busy || !ready} onClick={() => void send(pending, pendingKey, true)}>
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
      {confirmClear && (
        <ConfirmationDialog open title="清空草稿" onClose={() => setConfirmClear(false)}>
          <p className="text-sm">将清空本页的申请信息和全部 {lines.length} 条明细，清空后无法恢复。</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button autoFocus variant="outline" className={controlClass} onClick={() => setConfirmClear(false)}>取消</Button>
            <Button className={controlClass} disabled={locked} onClick={clearDraft}>确认清空</Button>
          </div>
        </ConfirmationDialog>
      )}
      {confirmation && (
        <ConfirmationDialog open title="确认提交备货申请" busy={busy} onClose={() => setConfirmation(null)}>
          <p className="text-sm">
            将提交「{confirmation.channel}」的「{confirmation.category}」申请，共 {confirmation.lines.length} 条明细。
          </p>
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
