"use client"

import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { createPortal } from "react-dom"
import { CalendarDays, ChevronLeft, ChevronRight, ClipboardList, Plus } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ApiError, readStockingRequest, submitStockingRequest, type StockingReceipt, type StockingRequestBody } from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { StockingApplicationInfo } from "../stocking-application-info"
import { StockingGoodsImage } from "../stocking-goods-image"
import { categoryOptions, channelOptions } from "../stocking-request-options"

const controlClass = "min-h-11 md:min-h-9"
const detailCellClass = "min-w-0 max-lg:p-0 lg:px-1.5"
const detailLabelClass = "text-muted-foreground mb-1 block text-xs lg:sr-only"
const weekDays = ["一", "二", "三", "四", "五", "六", "日"]
const MAX_LINES = 200
const MAX_QUANTITY = 2_147_483_647

type StockingLine = {
  id: number
  goodsNo: string
  quantity: string
  expectedArrival: string
}

type EditableLineField = Exclude<keyof StockingLine, "id">

function isValidGoodsNo(value: string) {
  return /^[A-Z0-9]{3,64}$/.test(value.trim().toUpperCase())
}

function readArrivalDate(value: string) {
  const text = value.trim().replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith("0000")) return ""
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : ""
}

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
  const calendarDays = Array.from({ length: 42 }, (_, index) => {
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
    if (focusDate) setPendingFocusDate(localDateString(anchorMonth))
    setIsOpen(true)
  }

  function chooseDate(next: Date) {
    changeValue(localDateString(next))
    setIsOpen(false)
    fieldRef.current?.querySelector("input")?.focus()
  }

  useEffect(() => {
    if (!isOpen) return
    updatePosition()
    if (pendingFocusDate) {
      document.querySelector<HTMLButtonElement>(`[data-calendar-date="${pendingFocusDate}"]`)?.focus()
      setPendingFocusDate(null)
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
      setPosition({ top, left })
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

function StockingDetailRow({
  number,
  line,
  onChange,
  onRemove,
}: {
  number: number
  line: StockingLine
  onChange: <K extends EditableLineField>(field: K, value: StockingLine[K]) => void
  onRemove: () => void
}) {
  const goodsNo = line.goodsNo
  const [goodsNoChecked, setGoodsNoChecked] = useState(false)
  const errorId = useId()
  const validGoodsNo = isValidGoodsNo(goodsNo)
  const invalid = goodsNoChecked && Boolean(goodsNo.trim()) && !validGoodsNo

  useEffect(() => {
    setGoodsNoChecked(false)
    if (!validGoodsNo) return
    const timer = window.setTimeout(() => setGoodsNoChecked(true), 420)
    return () => window.clearTimeout(timer)
  }, [goodsNo, validGoodsNo])

  function checkGoodsNo() {
    const normalized = goodsNo.trim().toUpperCase()
    if (normalized !== goodsNo) onChange("goodsNo", normalized)
    setGoodsNoChecked(true)
  }

  return (
    <TableRow role="row" className="hover:bg-transparent max-lg:grid max-lg:gap-3 max-lg:p-4 sm:max-lg:grid-cols-2">
      <TableCell role="cell" className="tabular text-muted-foreground text-xs max-lg:col-span-full max-lg:p-0 max-lg:font-medium lg:[&:not(:last-child)]:border-r">
        <span className="lg:hidden">明细 </span>{number}
      </TableCell>
      <TableCell role="cell" className={`${detailCellClass} lg:[&:not(:last-child)]:border-r`}>
        <span className={detailLabelClass}>图片</span>
        {validGoodsNo && goodsNoChecked ? (
          <StockingGoodsImage
            key={goodsNo.trim().toUpperCase()}
            goodsNo={goodsNo.trim().toUpperCase()}
            loading="eager"
          />
        ) : <span className="text-muted-foreground">—</span>}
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
              onChange("goodsNo", event.target.value)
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
            onChange={(event) => onChange("quantity", event.target.value)}
          />
        </label>
      </TableCell>
      <TableCell role="cell" className={`${detailCellClass} lg:[&:not(:last-child)]:border-r`}>
        <span className={detailLabelClass} aria-hidden="true">期望到货日期</span>
        <ArrivalDateField
          number={number}
          value={line.expectedArrival}
          onChange={(value) => onChange("expectedArrival", value)}
        />
      </TableCell>
      <TableCell role="cell" className="text-center max-lg:col-span-full max-lg:p-0 max-lg:text-right lg:px-1">
        <Button variant="ghost" className={`${controlClass} text-danger-text`} aria-label={`删除明细 ${number}`} onClick={onRemove}>
          删除
        </Button>
      </TableCell>
    </TableRow>
  )
}

export default function NewStockingRequestPage() {
  const { state: session } = useAuthSession()
  const accountId = session.status === "authenticated" ? session.user.open_id : null
  const environment = process.env.BUYER_DRAFT_SCOPE
  const pendingKey = accountId && environment ? `jinbankuai:stocking-pending:v1:${environment}:${accountId}` : null
  const [lines, setLines] = useState<StockingLine[]>([])
  const [confirmation, setConfirmation] = useState<Omit<StockingRequestBody, "request_id"> | null>(null)
  const [pending, setPending] = useState<StockingRequestBody | null>(null)
  const [checkedKey, setCheckedKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [canRetry, setCanRetry] = useState(false)
  const [message, setMessage] = useState("")
  const formRef = useRef<HTMLFormElement>(null)
  const sending = useRef(false)
  const nextLine = useRef(1)
  const canSubmit = session.status === "authenticated" && session.user.allowed_actions?.includes("stocking-requests:submit")
  const locked = busy || pending !== null || !canSubmit
  const ready = !!canSubmit && pendingKey !== null && checkedKey === pendingKey

  useEffect(() => {
    setConfirmation(null)
    if (!pendingKey) return
    setCheckedKey(null)
    setPending(null)
    setCanRetry(false)
    try {
      const raw = sessionStorage.getItem(pendingKey)
      if (raw !== null) {
        const saved = JSON.parse(raw) as StockingRequestBody
        if (!saved || typeof saved.request_id !== "string" || !IDENTITY_UUID.test(saved.request_id) ||
            saved.expected_applicant_open_id !== accountId || !Array.isArray(saved.lines) || !saved.lines.length) {
          throw new Error("Invalid pending stocking request")
        }
        setPending(saved)
        const form = formRef.current
        if (form) {
          const channel = form.elements.namedItem("channel") as HTMLSelectElement
          const category = form.elements.namedItem("category") as HTMLSelectElement
          const description = form.elements.namedItem("description") as HTMLTextAreaElement
          channel.value = saved.channel
          category.value = saved.category
          description.value = saved.description
        }
        setLines(saved.lines.map((line) => ({
          id: nextLine.current++, goodsNo: line.goods_no, quantity: String(line.quantity), expectedArrival: line.expected_arrival_date,
        })))
        setMessage("有一笔申请待核对，请先查询提交结果。")
      }
      setCheckedKey(pendingKey)
    } catch {
      setMessage("无法读取本次会话的待核对记录，请保留当前页面并联系管理员。")
    }
  }, [accountId, pendingKey])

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

  function updateLine<K extends EditableLineField>(id: number, field: K, value: StockingLine[K]) {
    if (sending.current || pending) return
    setLines((current) => current.map((line) => line.id === id ? { ...line, [field]: value } : line))
  }

  function confirmReceipt(result: StockingReceipt, body: StockingRequestBody, key: string) {
    if (result?.request_id !== body.request_id || result.line_count !== body.lines.length ||
        typeof result.submitted_at !== "string" || !result.submitted_at.endsWith("Z") ||
        !Number.isFinite(Date.parse(result.submitted_at))) {
      throw new Error("未能核实申请回执")
    }
    sessionStorage.removeItem(key)
    setPending(null)
    setCanRetry(false)
    formRef.current?.reset()
    setLines([])
    setMessage("")
  }

  async function send(body: StockingRequestBody, key: string, retry = false) {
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
        sessionStorage.removeItem(key)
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
    if (!pending || !pendingKey || !ready || sending.current) return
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
    if (!ready || !accountId || locked || confirmation || sending.current) return
    const form = new FormData(event.currentTarget)
    const channel = String(form.get("channel") ?? "")
    const category = String(form.get("category") ?? "")
    const description = String(form.get("description") ?? "").trim()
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
      if (!isValidGoodsNo(goodsNo) || !Number.isInteger(quantity) || quantity <= 0 || quantity > MAX_QUANTITY || !date) {
        setMessage(`请核对第 ${index + 1} 行的货号、申请数量和期望到货日期。`)
        return
      }
      details.push({ goods_no: goodsNo, quantity, expected_arrival_date: date })
    }
    setMessage("")
    setConfirmation({ expected_applicant_open_id: accountId, channel, category, description, lines: details })
  }

  async function confirmSubmission() {
    if (!confirmation || !pendingKey || !ready || locked || sending.current ||
        confirmation.expected_applicant_open_id !== accountId) return
    try {
      await send({ ...confirmation, request_id: newPickingRequestId() }, pendingKey)
    } finally {
      setConfirmation(null)
    }
  }

  if (session.status === "authenticated" && !canSubmit) {
    return <p className="surface-panel p-5 text-sm">当前账号仅可查看备货申请，无法提交新申请。</p>
  }

  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <h1 className="page-title">运营申请</h1>
      </header>

      <form ref={formRef} className="min-w-0 space-y-5" onSubmit={onSubmit}>
        <fieldset disabled={locked} className="min-w-0 space-y-5">
          <StockingApplicationInfo />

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
                    onChange={(field, value) => updateLine(line.id, field, value)}
                    onRemove={() => setLines((current) => current.filter((item) => item.id !== line.id))}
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
          <p aria-live="polite" className="text-muted-foreground text-sm">共 {pending?.lines.length ?? lines.length} 条明细</p>
          {pending ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className={controlClass} disabled={busy || !ready} onClick={() => void checkReceipt()}>
                {busy ? "正在处理…" : "查询提交结果"}
              </Button>
              {canRetry && pendingKey && (
                <Button className={controlClass} disabled={busy || !ready} onClick={() => void send(pending, pendingKey, true)}>
                  重试原申请
                </Button>
              )}
            </div>
          ) : (
            <Button type="submit" className={controlClass} disabled={busy || !ready}>提交申请</Button>
          )}
        </footer>
      </form>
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
