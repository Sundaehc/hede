"use client"

import { useSessionQueryState } from "@/lib/session-query-state"

import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react"
import {
  AlertTriangle,
  ArrowDownAZ,
  ArrowUpAZ,
  BarChart3, 
  Boxes,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  Filter,
  History,
  ImageIcon,
  Layers3,
  MoreHorizontal,
  RefreshCw,
  Search,
  SlidersHorizontal,
  TrendingUp,
  X,
  type LucideIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { CancelExportButton } from "@/components/ui/cancel-export-button"
import { useCancelableExport } from "@/hooks/use-cancelable-export"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import { SortableColumnLabel } from "@/components/inventory-admin/sortable-column-label"
import { OperationLogDialog } from "@/components/operation-log-dialog"
import { Input } from "@/components/ui/input"
import { DatePicker } from "@/components/ui/date-picker"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { canViewBrand } from "@/lib/access-groups"
import { BRANDS, type BrandKey } from "@/lib/brands"
import { ApiError, downloadBlob, getFineTableSnapshotByDate, listFineTable, listFineTableFilterOptions, logFineTableExport, requestPageExportAccess, type FineTableFilter, type FineTableFilterField, type FineTableFilterOption, type FineTableFilterOptionsResponse, type FineTableSort } from "@/lib/api"
import type { FineTableItem, FineTableResponse, FineTableSnapshotResponse, ProductListItem } from "@/lib/types"
import { cn } from "@/lib/utils"

const PAGE_SIZE = 50
const EXPORT_PAGE_SIZE = 200
const EXPORT_CONCURRENCY = 3
const FINE_TABLE_PAGE_CACHE_LIMIT = 80
const FINE_TABLE_CLIENT_CACHE_TTL_MS = 5 * 60 * 1000
const DAILY_SALES_DISPLAY_DAYS = 5
const DEFAULT_FINE_TABLE_SORT: FineTableSort = { field: "vip_3d_sales", direction: "desc" }
type ViewKey = "all" | "missingImage" | "stockRisk"
type ColumnMode = "full" | "custom"
type ColumnGroup = "基础" | "价格" | "销售" | "库存" | "每日" | "尺码"
type PageToken = number | "start-ellipsis" | "end-ellipsis"
type FineTableBrandKey = Exclude<BrandKey, "all">
type TableColumn = {
  key: string
  label: string
  group: ColumnGroup
  dailyDateLabel?: string
  dailyMetricLabel?: "销售" | "UV"
  align?: "left" | "right" | "center"
  className?: string
  filterField?: FineTableFilterField
  defaultVisible?: boolean
  render: (row: FineTableItem) => ReactNode
  exportValue?: (row: FineTableItem) => string | number | null | undefined
}
type FineTablePageCacheEntry = {
  items: FineTableItem[]
  total: number
  latestOrderDate: string | null
  snapshotLabel: string | null
  cachedAt: number
}
type FineTableColumnFilterCacheEntry = {
  data: FineTableFilterOptionsResponse
  cachedAt: number
}
type FineTablePageContext = {
  brand: FineTableBrandKey
  historyDate: string
  query: string
  skuPrefix: string
  filters: FineTableFilter[]
  reloadToken: number
  sort: FineTableSort
}
type ActiveFineTableColumnFilter = { field: FineTableFilterField; label: string; top: number; left: number }
type ColumnFilterSortOrder = "asc" | "desc"
type FineTableDateFilterDay = { day: number; options: FineTableFilterOption[]; count: number }
type FineTableDateFilterMonth = { month: number; days: FineTableDateFilterDay[]; count: number }
type FineTableDateFilterYear = { year: number; months: FineTableDateFilterMonth[]; count: number }

function parseFineTableFilterDate(value: string): { year: number; month: number; day: number } | null {
  const match = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year, month, day }
}

function compareFineTableFilterValues(left: string, right: string, direction: ColumnFilterSortOrder) {
  if (!left && !right) return 0
  if (!left) return 1
  if (!right) return -1
  const result = left.localeCompare(right, "zh-CN", { numeric: true, sensitivity: "base" })
  return direction === "asc" ? result : -result
}

function FilterCheckbox({
  checked,
  indeterminate = false,
  onChange,
  ariaLabel,
}: {
  checked: boolean
  indeterminate?: boolean
  onChange: () => void
  ariaLabel: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate
  }, [indeterminate])

  return <input ref={inputRef} type="checkbox" checked={checked} onChange={onChange} aria-label={ariaLabel} />
}

function FineTableHeaderFilterButton({
  field,
  label,
  active,
  onOpen,
}: {
  field: FineTableFilterField
  label: string
  active: boolean
  onOpen: (field: FineTableFilterField, label: string, target: HTMLElement) => void
}) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border transition-colors",
        active
          ? "border-primary bg-primary text-primary-foreground shadow-sm hover:bg-primary/90"
          : "border-transparent text-muted-foreground/70 hover:border-border hover:bg-muted hover:text-foreground",
      )}
      onClick={(event) => onOpen(field, label, event.currentTarget)}
      aria-label={active ? `${label}已筛选` : `筛选${label}`}
      aria-pressed={active}
      title={active ? `${label}：已应用筛选` : `筛选${label}`}
    >
      <Filter className={cn("h-3 w-3", active && "fill-current")} />
    </button>
  )
}

const viewTabs: { value: ViewKey; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "missingImage", label: "暂无图片" },
  { value: "stockRisk", label: "缺货风险" },
]

const FINE_TABLE_BRANDS = BRANDS.filter((item) => item.key !== "all") as Array<{ key: FineTableBrandKey; label: string }>
const DEFAULT_FINE_TABLE_BRAND: FineTableBrandKey = "cbanner_mens"
const fineTablePageCache = new Map<string, FineTablePageCacheEntry>()
const fineTableColumnFilterCache = new Map<string, FineTableColumnFilterCacheEntry>()

const SIZE_STOCK_LABELS = [
  "34/220",
  "35/225",
  "36/230",
  "37/235",
  "38/240",
  "39/245",
  "40/250",
  "41/255",
  "42/260",
  "43/265",
  "44/270",
  "45/275",
  "46/280",
  "47/285",
]

const DEFAULT_COLUMN_KEYS = [
  "status",
  "group_name",
  "product_level",
  "year",
  "season_category",
  "factory_code",
  "factory_name",
  "product_name",
  "main_style",
  "goods_tag",
  "cost",
  "final_price",
  "activity_profit",
  "margin_rate",
  "vip_daily_average_sales",
  "vip_projected_15d_sales",
  "other_daily_average_sales",
  "other_projected_15d_sales",
  "original_other_3d_sales",
  "original_other_7d_sales",
  "original_other_15d_sales",
  "original_other_30d_sales",
  "vip_3d_exposure",
  "vip_7d_exposure",
  "vip_30d_exposure",
  "stock_qty",
  "original_stock_qty",
  "projected_5d_stock_no_inbound",
  "inbound_qty",
  "original_defect_stock",
  "original_inbound_qty",
  "original_order_in_transit_stock",
  "original_defect_in_transit_stock",
  "order_in_transit_stock",
  "defect_in_transit_stock",
  "vip_projected_15d_stock",
  "other_projected_15d_stock",
  "risk",
]

function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message || `请求失败（${error.status}）`
  if (error instanceof Error) return error.message
  return "加载精细表数据失败"
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("zh-CN").format(value)
}

function nullableDecimal2(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "-" : value.toFixed(2)
}

function nullableInteger(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "-" : Math.round(value).toString()
}

function formatPercent(value: number) {
  return `${(value * 100).toFixed(1)}%`
}

function nullableCurrency(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "-" : `¥${Math.round(value)}`
}

function nullableCost(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "-" : `¥${value.toFixed(1)}`
}

function nullablePercent(value: number | null | undefined) {
  return value == null ? "-" : formatPercent(value)
}

function tableAlignClass(align: TableColumn["align"] = "left") {
  if (align === "right") return "text-right tabular-nums"
  if (align === "center") return "text-center tabular-nums"
  return "text-left"
}

function tableHeaderContentAlignClass(align: TableColumn["align"] = "left") {
  if (align === "right") return "justify-end"
  if (align === "center") return "justify-center"
  return "justify-start"
}

function excelText(value: string | number | null | undefined) {
  if (value == null || value === "") return ""
  return String(value)
}

async function downloadFineTableExcel(
  filename: string,
  rows: (string | number | null | undefined)[][],
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const worker = new Worker(new URL("../../lib/fine-table-export.worker.ts", import.meta.url), { type: "module" })
  let abort = () => {}
  let buffer: ArrayBuffer
  try {
    buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener("abort", abort, { once: true })
      worker.onmessage = (event: MessageEvent<{ buffer: ArrayBuffer } | { error: string }>) => {
        if ("buffer" in event.data) resolve(event.data.buffer)
        else reject(new Error(event.data.error))
      }
      worker.onerror = () => reject(new Error("生成精细表 Excel 失败，请重试"))
      worker.postMessage(rows)
    })
  } finally {
    signal.removeEventListener("abort", abort)
    worker.terminate()
  }
  signal.throwIfAborted()
  downloadBlob(new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }), filename)
}

function parsePercentValue(value: string | null | undefined) {
  if (!value) return null
  const normalized = value.trim().replace("%", "")
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed / 100 : null
}

function exposureValue(uv: number, ctr: string | null | undefined) {
  const ctrValue = parsePercentValue(ctr)
  if (ctrValue == null || ctrValue === 0) return null
  return uv / ctrValue
}

function otherDailyAverage(row: FineTableItem) {
  return row.other_30d_sales / 30
}

function vipProjected15dSales(row: FineTableItem) {
  return row.vip_daily_average_sales * 15
}

function otherProjected15dSales(row: FineTableItem) {
  return otherDailyAverage(row) * 15
}

function projected5dStockNoInbound(row: FineTableItem) {
  return row.stock_qty - (row.vip_daily_average_sales * 5 + otherDailyAverage(row) * 5)
}

function vipProjected15dStock(row: FineTableItem) {
  return row.stock_qty + row.inbound_qty - vipProjected15dSales(row)
}

function otherProjected15dStock(row: FineTableItem) {
  return vipProjected15dStock(row) - otherProjected15dSales(row)
}

function orderInTransitStock(row: FineTableItem) {
  return row.inbound_qty - row.defect_in_transit_stock
}

function visibleDailySales(row: FineTableItem) {
  return row.daily_sales.slice(-DAILY_SALES_DISPLAY_DAYS)
}

function dailySalesForLabel(row: FineTableItem, label: string) {
  return visibleDailySales(row).find((item) => item.date.slice(5) === label)
}

function dateFromInputValue(value: string | null | undefined) {
  if (!value) return null
  const [year, month, day] = value.split("-").map(Number)
  if (!year || !month || !day) return null
  const date = new Date(year, month - 1, day)
  return Number.isNaN(date.getTime()) ? null : date
}

function recentDailyLabels(baseDateValue: string | null | undefined) {
  const baseDate = dateFromInputValue(baseDateValue) ?? new Date()
  return Array.from({ length: DAILY_SALES_DISPLAY_DAYS }, (_, index) => {
    const date = new Date(baseDate)
    date.setDate(baseDate.getDate() - (DAILY_SALES_DISPLAY_DAYS - 1 - index))
    return formatDateInputValue(date).slice(5)
  })
}

function getPageTokens(currentPage: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1)
  }

  const start = Math.max(2, currentPage - 1)
  const end = Math.min(totalPages - 1, currentPage + 1)
  const tokens: PageToken[] = [1]

  if (start > 2) {
    tokens.push("start-ellipsis")
  } else {
    for (let page = 2; page < start; page += 1) tokens.push(page)
  }

  for (let page = start; page <= end; page += 1) {
    tokens.push(page)
  }

  if (end < totalPages - 1) {
    tokens.push("end-ellipsis")
  } else {
    for (let page = end + 1; page < totalPages; page += 1) tokens.push(page)
  }

  tokens.push(totalPages)
  return tokens
}

function FineTablePagination({
  page,
  pageSize,
  total,
  totalPages,
  isLoading,
  onPageChange,
}: {
  page: number
  pageSize: number
  total: number
  totalPages: number
  isLoading: boolean
  onPageChange: (page: number) => void
}) {
  const [jumpValue, setJumpValue] = useState("")
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1
  const end = total === 0 ? 0 : Math.min(page * pageSize, total)

  function goToPage(nextPage: number) {
    const normalized = Math.min(totalPages, Math.max(1, nextPage))
    if (normalized !== page) {
      onPageChange(normalized)
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
      <p className="text-sm text-muted-foreground">
        共 {formatNumber(total)} 条 · 第 {formatNumber(start)}-{formatNumber(end)} 条 · 第 {page} / {totalPages} 页
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" disabled={page <= 1 || isLoading} onClick={() => goToPage(1)} aria-label="第一页">
            <ChevronsLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon" disabled={page <= 1 || isLoading} onClick={() => goToPage(page - 1)} aria-label="上一页">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          {getPageTokens(page, totalPages).map((token) => (
            typeof token === "number" ? (
              <Button
                key={token}
                variant={token === page ? "default" : "outline"}
                size="icon"
                disabled={isLoading}
                onClick={() => goToPage(token)}
                aria-label={`第 ${token} 页`}
              >
                {token}
              </Button>
            ) : (
              <span key={token} className="flex h-9 w-9 items-center justify-center text-muted-foreground">
                <MoreHorizontal className="h-4 w-4" />
              </span>
            )
          ))}
          <Button variant="outline" size="icon" disabled={page >= totalPages || isLoading} onClick={() => goToPage(page + 1)} aria-label="下一页">
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon" disabled={page >= totalPages || isLoading} onClick={() => goToPage(totalPages)} aria-label="最后一页">
            <ChevronsRight className="h-4 w-4" />
          </Button>
        </div>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const nextPage = Number(jumpValue)
            if (Number.isInteger(nextPage)) {
              goToPage(nextPage)
              setJumpValue("")
            }
          }}
        >
          <span className="text-sm text-muted-foreground">跳至</span>
          <Input
            value={jumpValue}
            onChange={(event) => setJumpValue(event.target.value.replace(/[^\d]/g, ""))}
            className="h-9 w-20 text-center"
            inputMode="numeric"
            placeholder={String(page)}
            aria-label="跳转页码"
            disabled={isLoading}
          />
          <Button type="submit" variant="outline" size="sm" disabled={isLoading || !jumpValue}>
            跳转
          </Button>
        </form>
      </div>
    </div>
  )
}

function statusLabel(row: FineTableItem) {
  if (row.goods_status) return row.goods_status
  if (row.status_key === "online") return "商品上线"
  if (row.status_key === "partial") return "部分上线"
  if (row.status_key === "offline") return "已下线"
  return "未知"
}

function riskLabel(row: FineTableItem) {
  if (Math.min(vipProjected15dStock(row), otherProjected15dStock(row)) < 0) return "15天后缺口"
  if (row.stock_qty < row.vip_7d_sales + row.other_7d_sales) return "低库存"
  return "正常"
}

function hasStockRisk(row: FineTableItem) {
  return riskLabel(row) !== "正常"
}

function tableColumnExportValue(row: FineTableItem, column: TableColumn) {
  if (column.exportValue) return column.exportValue(row)
  if (column.key.startsWith("daily_sales_")) {
    const dailySales = column.dailyDateLabel ? dailySalesForLabel(row, column.dailyDateLabel) : undefined
    if (column.dailyMetricLabel === "UV") return dailySales?.uv ?? 0
    return dailySales?.quantity ?? 0
  }
  if (column.key.startsWith("size_")) {
    const size = column.key.replace("size_", "")
    return row.size_stock[size] ?? 0
  }

  switch (column.key) {
    case "status":
      return statusLabel(row)
    case "category_l3":
      return row.category_l3 || row.product_model || ""
    case "cost":
      return row.latest_purchase_price
    case "activity_profit":
      return row.activity_profit == null ? "" : Math.round(row.activity_profit)
    case "margin_rate":
      return nullableDecimal2(row.margin_rate)
    case "vip_daily_average_sales":
      return nullableInteger(row.vip_daily_average_sales)
    case "vip_projected_15d_sales":
      return nullableInteger(vipProjected15dSales(row))
    case "other_daily_average_sales":
      return nullableInteger(otherDailyAverage(row))
    case "other_projected_15d_sales":
      return nullableInteger(otherProjected15dSales(row))
    case "vip_3d_exposure":
      return nullableInteger(exposureValue(row.vip_3d_uv, row.vip_3d_ctr))
    case "vip_7d_exposure":
      return nullableInteger(exposureValue(row.vip_7d_uv, row.vip_7d_ctr))
    case "vip_30d_exposure":
      return nullableInteger(exposureValue(row.vip_30d_uv, row.vip_30d_ctr))
    case "vip_3d_sales_change_rate":
      return nullablePercent(row.vip_3d_sales_change_rate)
    case "vip_3d_uv_change_rate":
      return nullablePercent(row.vip_3d_uv_change_rate)
    case "vip_3d_ctr_change_rate":
      return nullablePercent(row.vip_3d_ctr_change_rate)
    case "vip_3d_conversion_change_rate":
      return nullablePercent(row.vip_3d_conversion_change_rate)
    case "vip_7d_sales_change_rate":
      return nullablePercent(row.vip_7d_sales_change_rate)
    case "vip_7d_uv_change_rate":
      return nullablePercent(row.vip_7d_uv_change_rate)
    case "vip_7d_ctr_change_rate":
      return nullablePercent(row.vip_7d_ctr_change_rate)
    case "vip_7d_conversion_change_rate":
      return nullablePercent(row.vip_7d_conversion_change_rate)
    case "projected_5d_stock_no_inbound":
      return nullableInteger(projected5dStockNoInbound(row))
    case "vip_projected_15d_stock":
      return nullableInteger(vipProjected15dStock(row))
    case "other_projected_15d_stock":
      return nullableInteger(otherProjected15dStock(row))
    case "order_in_transit_stock":
      return orderInTransitStock(row)
    case "risk":
      return riskLabel(row)
    default: {
      const value = (row as Record<string, unknown>)[column.key]
      if (value == null) return ""
      if (typeof value === "string" || typeof value === "number") return value
      if (typeof value === "boolean") return value ? "是" : "否"
      return ""
    }
  }
}

function buildFineTableExcelRows(rows: FineTableItem[], visibleColumns: TableColumn[]) {
  return [
    ["货号", "原始货号", ...visibleColumns.map((column) => column.dailyMetricLabel ? `${column.label}${column.dailyMetricLabel}` : column.label)],
    ...rows.map((row) => [
      row.sku || "",
      row.original_sku || "",
      ...visibleColumns.map((column) => tableColumnExportValue(row, column)),
    ]),
  ]
}

function timestampForFilename(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0")
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "_",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("")
}

function StatusBadge({ row }: { row: FineTableItem }) {
  const status = row.status_key
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center rounded-md px-2 text-xs font-medium",
        status === "online" && "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
        status === "partial" && "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
        (status === "offline" || status === "unknown") && "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
      )}
    >
      {statusLabel(row)}
    </span>
  )
}

function RiskBadge({ row }: { row: FineTableItem }) {
  if (Math.min(vipProjected15dStock(row), otherProjected15dStock(row)) < 0) {
    return <span className="inline-flex rounded-md bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">15天后缺口</span>
  }
  if (row.stock_qty < row.vip_7d_sales + row.other_7d_sales) {
    return <span className="inline-flex rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">低库存</span>
  }
  return <span className="inline-flex rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">正常</span>
}

function ChangeRateText({ value }: { value: number | null | undefined }) {
  if (value == null) return "-"
  return (
    <span className={cn(value > 0 ? "text-emerald-600" : value < 0 ? "text-rose-600" : "text-muted-foreground")}>
      {value > 0 ? "+" : ""}{formatPercent(value)}
    </span>
  )
}

function createTableColumns(dailyLabels: string[]): TableColumn[] {
  const dailyColumns: TableColumn[] = dailyLabels.flatMap((label, index) => [
    {
      key: `daily_sales_${index}_quantity`,
      label,
      dailyDateLabel: label,
      dailyMetricLabel: "销售" as const,
      group: "每日" as const,
      align: "center" as const,
      className: "min-w-16",
      render: (row: FineTableItem) => formatNumber(dailySalesForLabel(row, label)?.quantity ?? 0),
    },
    {
      key: `daily_sales_${index}_uv`,
      label,
      dailyDateLabel: label,
      dailyMetricLabel: "UV" as const,
      group: "每日" as const,
      align: "center" as const,
      className: "min-w-16",
      render: (row: FineTableItem) => formatNumber(dailySalesForLabel(row, label)?.uv ?? 0),
    },
  ])

  const sizeColumns: TableColumn[] = SIZE_STOCK_LABELS.map((label) => ({
    key: `size_${label}`,
    label,
    group: "尺码",
    align: "right",
    render: (row) => formatNumber(row.size_stock[label] ?? 0),
  }))

  const columns: TableColumn[] = [
    {
      key: "status",
      label: "上下线状态",
      group: "基础",
      defaultVisible: true,
      render: (row) => <StatusBadge row={row} />,
    },
    { key: "group_name", label: "组别", group: "基础", className: "min-w-28", defaultVisible: true, render: (row) => row.group_name || "-" },
    { key: "product_level", label: "商品等级", group: "基础", className: "min-w-28", defaultVisible: true, render: (row) => row.product_level || "-" },
    { key: "year", label: "年份", group: "基础", className: "min-w-24", defaultVisible: true, render: (row) => row.year || "-" },
    { key: "season_category", label: "季节", group: "基础", className: "min-w-24", defaultVisible: true, render: (row) => row.season_category || "-" },
    { key: "platform", label: "所属平台", group: "基础", className: "min-w-28", defaultVisible: true, render: (row) => row.platform || "-" },
    { key: "factory_code", label: "工厂代码", group: "基础", className: "min-w-28", defaultVisible: true, render: (row) => row.factory_code || "-" },
    { key: "factory_name", label: "工厂名称", group: "基础", className: "min-w-36", defaultVisible: true, render: (row) => row.factory_name || "-" },
    { key: "product_name", label: "品名", group: "基础", className: "min-w-28", defaultVisible: true, render: (row) => row.product_name || "-" },
    { key: "main_style", label: "主款式", group: "基础", className: "min-w-28", defaultVisible: true, render: (row) => row.main_style || "-" },
    { key: "style_code", label: "款号", group: "基础", render: (row) => row.style_code || "-" },
    { key: "goods_id", label: "商品ID", group: "基础", className: "min-w-40", render: (row) => row.goods_id || "-", exportValue: (row) => excelText(row.goods_id) },
    { key: "p_spu", label: "P-SPU", group: "基础", className: "min-w-44", render: (row) => row.p_spu || "-" },
    { key: "category_l3", label: "三级分类", group: "基础", render: (row) => row.category_l3 || row.product_model || "-" },
    { key: "factory_sku", label: "工厂货号", group: "基础", render: (row) => row.factory_sku || "-" },
    { key: "execution_standard", label: "执行标", group: "基础", className: "min-w-36", render: (row) => row.execution_standard || "-" },
    { key: "upper_material", label: "鞋面材质", group: "基础", render: (row) => row.upper_material || "-" },
    { key: "lining_material", label: "内里材质", group: "基础", render: (row) => row.lining_material || "-" },
    { key: "outsole_material", label: "大底材质", group: "基础", render: (row) => row.outsole_material || "-" },
    { key: "insole_material", label: "鞋垫材质", group: "基础", render: (row) => row.insole_material || "-" },
    { key: "first_order_time", label: "首单日期", group: "基础", render: (row) => row.first_order_time || "-" },
    { key: "sales_tag", label: "畅销度", group: "基础", className: "min-w-36", render: (row) => row.sales_tag || "-" },
    {
      key: "goods_tag",
      label: "小灯塔",
      group: "基础",
      className: "min-w-24",
      defaultVisible: true,
      render: (row) => row.goods_tag ? (
        <span className="inline-flex h-6 items-center rounded-md bg-amber-50 px-2 text-xs font-medium text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
          {row.goods_tag}
        </span>
      ) : "-",
    },

    { key: "cost", label: "成本", group: "价格", align: "right", defaultVisible: true, render: (row) => nullableCost(row.latest_purchase_price) },
    { key: "final_price", label: "到手价", group: "价格", align: "right", defaultVisible: true, render: (row) => nullableCurrency(row.final_price) },
    { key: "vip_price", label: "唯品价", group: "价格", align: "right", render: (row) => nullableCurrency(row.vip_price) },
    { key: "market_price", label: "市场价", group: "价格", align: "right", render: (row) => nullableCurrency(row.market_price) },
    { key: "price_band", label: "价格段", group: "价格", render: (row) => row.price_band || "-" },
    { key: "activity_profit", label: "活动毛利", group: "价格", align: "right", defaultVisible: true, render: (row) => nullableInteger(row.activity_profit) },
    {
      key: "margin_rate",
      label: "活动毛利率",
      group: "价格",
      align: "right",
      defaultVisible: true,
      render: (row) => (
        <span className={cn((row.margin_rate ?? 1) < 0.1 ? "text-rose-600" : "text-emerald-600")}>
          {nullableDecimal2(row.margin_rate)}
        </span>
      ),
    },
    { key: "vip_1d_sales", label: "唯品1天", group: "销售", align: "right", render: (row) => formatNumber(row.vip_1d_sales) },
    { key: "vip_3d_sales", label: "唯品3天", group: "销售", align: "right", render: (row) => formatNumber(row.vip_3d_sales) },
    { key: "vip_7d_sales", label: "唯品7天", group: "销售", align: "right", render: (row) => formatNumber(row.vip_7d_sales) },
    { key: "vip_15d_sales", label: "唯品15天", group: "销售", align: "right", render: (row) => formatNumber(row.vip_15d_sales) },
    { key: "vip_30d_sales", label: "唯品30天", group: "销售", align: "right", render: (row) => formatNumber(row.vip_30d_sales) },
    { key: "vip_daily_average_sales", label: "唯品日均", group: "销售", align: "right", defaultVisible: true, render: (row) => nullableInteger(row.vip_daily_average_sales) },
    { key: "vip_projected_15d_sales", label: "唯品15天预计", group: "销售", align: "right", defaultVisible: true, render: (row) => nullableInteger(vipProjected15dSales(row)) },
    { key: "other_3d_sales", label: "其他3天", group: "销售", align: "right", render: (row) => formatNumber(row.other_3d_sales) },
    { key: "other_15d_sales", label: "其他15天", group: "销售", align: "right", render: (row) => formatNumber(row.other_15d_sales) },
    { key: "other_30d_sales", label: "其他30天", group: "销售", align: "right", render: (row) => formatNumber(row.other_30d_sales) },
    { key: "other_daily_average_sales", label: "其他日均", group: "销售", align: "right", defaultVisible: true, render: (row) => nullableInteger(otherDailyAverage(row)) },
    { key: "other_projected_15d_sales", label: "其他15天预计", group: "销售", align: "right", defaultVisible: true, render: (row) => nullableInteger(otherProjected15dSales(row)) },
    { key: "original_other_3d_sales", label: "其他原始3天", group: "销售", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_other_3d_sales) },
    { key: "original_other_7d_sales", label: "其他原始7天", group: "销售", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_other_7d_sales) },
    { key: "original_all_7d_sales", label: "所有平台7天原始汇总", group: "销售", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_all_7d_sales) },
    { key: "original_other_15d_sales", label: "其他原始15天", group: "销售", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_other_15d_sales) },
    { key: "original_other_30d_sales", label: "其他原始30天", group: "销售", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_other_30d_sales) },
    { key: "vip_3d_uv", label: "3天UV", group: "销售", align: "right", render: (row) => formatNumber(row.vip_3d_uv) },
    { key: "vip_7d_uv", label: "7天UV", group: "销售", align: "right", render: (row) => formatNumber(row.vip_7d_uv) },
    { key: "vip_30d_uv", label: "30天UV", group: "销售", align: "right", render: (row) => formatNumber(row.vip_30d_uv) },
    { key: "vip_3d_ctr", label: "3天CTR", group: "销售", align: "right", render: (row) => row.vip_3d_ctr || "-" },
    { key: "vip_7d_ctr", label: "7天CTR", group: "销售", align: "right", render: (row) => row.vip_7d_ctr || "-" },
    { key: "vip_30d_ctr", label: "30天CTR", group: "销售", align: "right", render: (row) => row.vip_30d_ctr || "-" },
    { key: "vip_3d_exposure", label: "3天曝光", group: "销售", align: "right", render: (row) => nullableInteger(exposureValue(row.vip_3d_uv, row.vip_3d_ctr)) },
    { key: "vip_7d_exposure", label: "7天曝光", group: "销售", align: "right", render: (row) => nullableInteger(exposureValue(row.vip_7d_uv, row.vip_7d_ctr)) },
    { key: "vip_30d_exposure", label: "30天曝光", group: "销售", align: "right", render: (row) => nullableInteger(exposureValue(row.vip_30d_uv, row.vip_30d_ctr)) },
    { key: "vip_3d_conversion", label: "3天转化", group: "销售", align: "right", render: (row) => row.vip_3d_conversion || "-" },
    { key: "vip_7d_conversion", label: "7天转化", group: "销售", align: "right", render: (row) => row.vip_7d_conversion || "-" },
    { key: "vip_30d_conversion", label: "30天转化", group: "销售", align: "right", render: (row) => row.vip_30d_conversion || "-" },
    { key: "vip_3d_sales_change_rate", label: "3天销售环比", group: "销售", align: "right", render: (row) => <ChangeRateText value={row.vip_3d_sales_change_rate} /> },
    { key: "vip_3d_uv_change_rate", label: "3天UV环比", group: "销售", align: "right", render: (row) => <ChangeRateText value={row.vip_3d_uv_change_rate} /> },
    { key: "vip_3d_ctr_change_rate", label: "3天CTR环比", group: "销售", align: "right", render: (row) => <ChangeRateText value={row.vip_3d_ctr_change_rate} /> },
    { key: "vip_3d_conversion_change_rate", label: "3天转化环比", group: "销售", align: "right", render: (row) => <ChangeRateText value={row.vip_3d_conversion_change_rate} /> },
    { key: "vip_7d_sales_change_rate", label: "7天销售环比", group: "销售", align: "right", render: (row) => <ChangeRateText value={row.vip_7d_sales_change_rate} /> },
    { key: "vip_7d_uv_change_rate", label: "7天UV环比", group: "销售", align: "right", render: (row) => <ChangeRateText value={row.vip_7d_uv_change_rate} /> },
    { key: "vip_7d_ctr_change_rate", label: "7天CTR环比", group: "销售", align: "right", render: (row) => <ChangeRateText value={row.vip_7d_ctr_change_rate} /> },
    { key: "vip_7d_conversion_change_rate", label: "7天转化环比", group: "销售", align: "right", render: (row) => <ChangeRateText value={row.vip_7d_conversion_change_rate} /> },
    { key: "vip_30d_reject_count", label: "30天拒退", group: "销售", align: "right", render: (row) => row.vip_30d_reject_count == null ? "-" : formatNumber(row.vip_30d_reject_count) },
    { key: "vip_30d_reject_rate", label: "30天拒退率", group: "销售", align: "right", render: (row) => row.vip_30d_reject_rate || "-" },

    { key: "stock_qty", label: "聚水潭库存", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.stock_qty) },
    { key: "original_stock_qty", label: "原始货号库存", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_stock_qty ?? 0) },
    {
      key: "projected_5d_stock_no_inbound",
      label: "现有5天后预计库存(不加未到)",
      group: "库存",
      align: "right",
      defaultVisible: true,
      render: (row) => {
        const value = projected5dStockNoInbound(row)
        return (
          <span className={cn(value < 0 && "text-rose-600")}>
            {nullableInteger(value)}
          </span>
        )
      },
    },
    { key: "inbound_qty", label: "采购在途数", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.inbound_qty) },
    { key: "defect_stock", label: "次品库存", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.defect_stock) },
    { key: "original_defect_stock", label: "原始货号次品仓汇总", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_defect_stock ?? 0) },
    { key: "original_inbound_qty", label: "原始货号采购在途数量汇总", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_inbound_qty ?? 0) },
    { key: "original_order_in_transit_stock", label: "原始货号已下订单未到数量汇总", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_order_in_transit_stock ?? 0) },
    { key: "original_defect_in_transit_stock", label: "原始货号打次未到数量汇总", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.original_defect_in_transit_stock ?? 0) },
    { key: "off_shelf_stock", label: "下架仓商品数量", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.off_shelf_stock) },
    { key: "order_occupy_stock", label: "订单占有", group: "库存", align: "right", render: (row) => formatNumber(row.order_occupy_stock) },
    { key: "order_in_transit_stock", label: "已下订单未到数量", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(orderInTransitStock(row)) },
    { key: "defect_in_transit_stock", label: "打次未到数量", group: "库存", align: "right", defaultVisible: true, render: (row) => formatNumber(row.defect_in_transit_stock) },
    {
      key: "vip_projected_15d_stock",
      label: "15天后库存减唯品会",
      group: "库存",
      align: "right",
      defaultVisible: true,
      render: (row) => {
        const value = vipProjected15dStock(row)
        return (
          <span className={cn(value < 0 && "text-rose-600")}>
            {nullableInteger(value)}
          </span>
        )
      },
    },
    {
      key: "other_projected_15d_stock",
      label: "15天后库存减其他平台",
      group: "库存",
      align: "right",
      defaultVisible: true,
      render: (row) => {
        const value = otherProjected15dStock(row)
        return (
          <span className={cn(value < 0 && "text-rose-600")}>
            {nullableInteger(value)}
          </span>
        )
      },
    },
    { key: "risk", label: "风险", group: "库存", defaultVisible: true, render: (row) => <RiskBadge row={row} /> },
    ...dailyColumns,
    ...sizeColumns,
  ]
  for (const column of columns) {
    column.filterField = column.key as FineTableFilterField
  }
  return columns
}

function ProductThumb({ item, className }: { item: ProductListItem; className?: string }) {
  const src = item.image_url ? `/api${item.image_url}` : null
  return (
    <div className={cn("flex h-13 w-13 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40", className)}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={item.sku || item.original_sku || "商品图片"}
          width={52}
          height={52}
          loading="lazy"
          decoding="async"
          className="h-full w-full object-contain"
        />
      ) : (
        <ImageIcon className="h-6 w-6 text-muted-foreground" />
      )}
    </div>
  )
}

function DetailFieldCard({ label, value, wide = false }: { label: string; value: ReactNode; wide?: boolean }) {
  return (
    <div className={cn("rounded-lg border border-border bg-card px-3 py-2.5", wide && "sm:col-span-2")}>
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <div className="mt-1 break-words text-sm font-medium leading-5">{value || "-"}</div>
    </div>
  )
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="h-4 w-1 rounded-full bg-foreground/80" />
        <h3 className="text-sm font-semibold">{title}</h3>
      </div>
      {children}
    </section>
  )
}

function HeaderMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-background/65 px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-sm font-semibold tabular-nums">{value}</p>
    </div>
  )
}

function StatCard({
  icon: Icon,
  label,
  value,
  tone = "neutral",
}: {
  icon: LucideIcon
  label: string
  value: string
  tone?: "neutral" | "risk" | "good" | "warn"
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      <div
        className={cn(
          "h-1 w-full",
          tone === "neutral" && "bg-slate-200 dark:bg-slate-700",
          tone === "risk" && "bg-rose-400",
          tone === "good" && "bg-emerald-400",
          tone === "warn" && "bg-amber-400",
        )}
      />
      <div className="flex items-start justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="mt-1 truncate text-[1.6rem] font-semibold leading-none tracking-normal">{value}</p>
        </div>
        <div
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
            tone === "neutral" && "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
            tone === "risk" && "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
            tone === "good" && "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
            tone === "warn" && "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
          )}
        >
          <Icon className="h-4 w-4" />
        </div>
      </div>
    </div>
  )
}

function TrendBars({ values }: { values: number[] }) {
  const max = Math.max(...values, 1)
  return (
    <div className="flex h-10 items-end gap-0.5">
      {values.map((value, index) => (
        <span
          key={`${value}-${index}`}
          className="w-1.5 rounded-t-sm bg-slate-400/70 dark:bg-slate-500"
          style={{ height: `${Math.max(10, (value / max) * 100)}%` }}
        />
      ))}
    </div>
  )
}

function DetailDrawer({ row, onClose }: { row: FineTableItem | null; onClose: () => void }) {
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!row) return

    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    drawerRef.current?.focus()

    return () => {
      previouslyFocusedRef.current?.focus()
    }
  }, [row])

  if (!row) return null
  const dailyValues = visibleDailySales(row).map((item) => item.quantity)
  const dailyTotal = dailyValues.reduce((sum, value) => sum + value, 0)
  const marketReference = row.latest_purchase_price == null ? null : Math.round((row.latest_purchase_price + 10) * 1.13 * 11)
  const maxShopQuantity = Math.max(...row.shop_30d_sales.map((item) => item.quantity), 1)

  return (
    <div
      ref={drawerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="fine-table-detail-title"
      tabIndex={-1}
      className="fixed inset-y-0 right-0 z-[90] w-full max-w-2xl border-l border-border bg-background/95 shadow-2xl outline-none backdrop-blur"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          onClose()
          return
        }

        if (event.key !== "Tab") return

        const focusable = Array.from(
          drawerRef.current?.querySelectorAll<HTMLElement>(
            "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
          ) ?? [],
        )
        if (focusable.length === 0) return

        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }}
    >
      <div className="flex h-full flex-col">
        <div className="border-b border-border bg-card/90 px-5 py-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 gap-4">
              <ProductThumb item={row} className="h-20 w-20 rounded-xl bg-background" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id="fine-table-detail-title" className="truncate text-xl font-semibold">{row.sku || row.original_sku || "未命名商品"}</h2>
                  <StatusBadge row={row} />
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{row.product_name || row.original_sku || row.sku || "-"}</p>
                <div className="mt-3 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                  <span className="rounded-full border border-border bg-muted/40 px-2.5 py-1">{row.original_sku || "无原始货号"}</span>
                  <span className="rounded-full border border-border bg-muted/40 px-2.5 py-1">{row.group_name || "未分组"}</span>
                  {row.main_style ? <span className="rounded-full border border-border bg-muted/40 px-2.5 py-1">{row.main_style}</span> : null}
                </div>
              </div>
            </div>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情">
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <HeaderMetric label="聚水潭库存" value={formatNumber(row.stock_qty)} />
            <HeaderMetric label="唯品3天" value={formatNumber(row.vip_3d_sales)} />
            <HeaderMetric label="其他3天" value={formatNumber(row.other_3d_sales)} />
            <HeaderMetric label="风险" value={riskLabel(row)} />
          </div>
        </div>

        <Tabs defaultValue="base" className="min-h-0 flex-1">
          <div className="sticky top-0 z-10 border-b border-border bg-background/95 px-5 py-3 backdrop-blur">
            <TabsList className="grid h-10 w-full grid-cols-4 rounded-xl bg-muted/50 p-1">
              <TabsTrigger className="rounded-lg text-xs" value="base">基础</TabsTrigger>
              <TabsTrigger className="rounded-lg text-xs" value="price">价格</TabsTrigger>
              <TabsTrigger className="rounded-lg text-xs" value="sales">销售</TabsTrigger>
              <TabsTrigger className="rounded-lg text-xs" value="stock">库存</TabsTrigger>
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
            <TabsContent value="base" className="space-y-4">
              <DetailSection title="商品识别">
                <div className="grid gap-2 sm:grid-cols-2">
                  <DetailFieldCard label="品名" value={row.product_name} wide />
                  <DetailFieldCard label="商品ID" value={row.goods_id} />
                  <DetailFieldCard label="P-SPU" value={row.p_spu} />
                  <DetailFieldCard label="款号" value={row.style_code} />
                  <DetailFieldCard label="工厂代码" value={row.factory_code} />
                  <DetailFieldCard label="工厂名称" value={row.factory_name} />
                  <DetailFieldCard label="工厂货号" value={row.factory_sku} />
                  <DetailFieldCard label="组别" value={row.group_name} />
                  <DetailFieldCard label="商品等级" value={row.product_level} />
                  <DetailFieldCard label="年份" value={row.year} />
                  <DetailFieldCard label="季节" value={row.season_category} />
                  <DetailFieldCard label="所属平台" value={row.platform} />
                  <DetailFieldCard label="主款式" value={row.main_style} />
                </div>
              </DetailSection>
              <DetailSection title="分类与材质">
                <div className="grid gap-2 sm:grid-cols-2">
                  <DetailFieldCard label="三级分类" value={row.category_l3 || row.product_model} />
                  <DetailFieldCard label="首单日期" value={row.first_order_time} />
                  <DetailFieldCard label="执行标准" value={row.execution_standard} />
                  <DetailFieldCard label="鞋面材质" value={row.upper_material} />
                  <DetailFieldCard label="内里材质" value={row.lining_material} />
                  <DetailFieldCard label="大底材质" value={row.outsole_material} />
                  <DetailFieldCard label="鞋垫材质" value={row.insole_material} />
                </div>
              </DetailSection>
            </TabsContent>

            <TabsContent value="price" className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <StatCard icon={SlidersHorizontal} label="今日到手价" value={nullableCurrency(row.final_price)} tone="good" />
                <StatCard icon={Layers3} label="价格段" value={row.price_band || "-"} />
                <StatCard icon={BarChart3} label="活动毛利" value={nullableInteger(row.activity_profit)} tone={(row.margin_rate ?? 1) < 0.12 ? "warn" : "good"} />
                <StatCard icon={BarChart3} label="毛利率" value={nullableDecimal2(row.margin_rate)} tone={(row.margin_rate ?? 1) < 0.12 ? "warn" : "good"} />
              </div>
              <DetailSection title="价格结构">
              <div className="overflow-hidden rounded-xl border border-border bg-card">
                {[
                  ["成本", nullableCost(row.latest_purchase_price)],
                  ["唯品价", nullableCurrency(row.vip_price)],
                  ["市场价", nullableCurrency(row.market_price)],
                  ["市场价参考", nullableCurrency(marketReference)],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between border-b border-border px-4 py-3 last:border-b-0">
                    <span className="text-sm text-muted-foreground">{label}</span>
                    <span className="font-medium">{value}</span>
                  </div>
                ))}
              </div>
              </DetailSection>
            </TabsContent>

            <TabsContent value="sales" className="space-y-4">
              <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between">
                  <p className="text-sm font-medium">近15天销售</p>
                  <span className="text-xs text-muted-foreground">合计 {formatNumber(dailyTotal)}</span>
                </div>
                <TrendBars values={dailyValues} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <StatCard icon={TrendingUp} label="唯品3天" value={formatNumber(row.vip_3d_sales)} />
                <StatCard icon={TrendingUp} label="唯品30天" value={formatNumber(row.vip_30d_sales)} />
                <StatCard icon={TrendingUp} label="唯品15天预计" value={nullableInteger(vipProjected15dSales(row))} />
                <StatCard icon={Boxes} label="其他3天" value={formatNumber(row.other_3d_sales)} />
                <StatCard icon={Boxes} label="其他30天" value={formatNumber(row.other_30d_sales)} />
                <StatCard icon={Boxes} label="其他日均" value={nullableInteger(otherDailyAverage(row))} />
                <StatCard icon={Boxes} label="其他15天预计" value={nullableInteger(otherProjected15dSales(row))} />
                <StatCard icon={TrendingUp} label="3天曝光" value={nullableInteger(exposureValue(row.vip_3d_uv, row.vip_3d_ctr))} />
                <StatCard icon={TrendingUp} label="7天曝光" value={nullableInteger(exposureValue(row.vip_7d_uv, row.vip_7d_ctr))} />
                <StatCard icon={TrendingUp} label="30天曝光" value={nullableInteger(exposureValue(row.vip_30d_uv, row.vip_30d_ctr))} />
                <StatCard icon={Boxes} label="其他原始3天" value={formatNumber(row.original_other_3d_sales)} />
                <StatCard icon={Boxes} label="其他原始7天" value={formatNumber(row.original_other_7d_sales)} />
                <StatCard icon={Boxes} label="其他原始15天" value={formatNumber(row.original_other_15d_sales)} />
                <StatCard icon={Boxes} label="其他原始30天" value={formatNumber(row.original_other_30d_sales)} />
              </div>
              <div className="overflow-hidden rounded-xl border border-border bg-card">
                <div className="border-b border-border px-4 py-3 text-sm font-medium">其他平台30天店铺拆分</div>
                {row.shop_30d_sales.length > 0 ? row.shop_30d_sales.map((item) => (
                  <div key={item.shop_name} className="border-b border-border px-4 py-2.5 last:border-b-0">
                    <div className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate text-sm text-muted-foreground">{item.shop_name || "未命名店铺"}</span>
                      <span className="text-sm font-medium tabular-nums">{formatNumber(item.quantity)}</span>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-foreground/75" style={{ width: `${Math.max(4, (item.quantity / maxShopQuantity) * 100)}%` }} />
                    </div>
                  </div>
                )) : (
                  <div className="px-4 py-6 text-center text-sm text-muted-foreground">暂无店铺销售</div>
                )}
              </div>
            </TabsContent>

            <TabsContent value="stock" className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <StatCard icon={Boxes} label="聚水潭库存" value={formatNumber(row.stock_qty)} tone={row.stock_qty < row.vip_7d_sales ? "warn" : "neutral"} />
                <StatCard icon={Boxes} label="原始货号库存" value={formatNumber(row.original_stock_qty ?? 0)} />
                <StatCard icon={AlertTriangle} label="现有5天后预计库存(不加未到)" value={nullableInteger(projected5dStockNoInbound(row))} tone={projected5dStockNoInbound(row) < 0 ? "risk" : "good"} />
                <StatCard icon={AlertTriangle} label="15天后库存减唯品会" value={nullableInteger(vipProjected15dStock(row))} tone={vipProjected15dStock(row) < 0 ? "risk" : "good"} />
                <StatCard icon={AlertTriangle} label="15天后库存减其他平台" value={nullableInteger(otherProjected15dStock(row))} tone={otherProjected15dStock(row) < 0 ? "risk" : "good"} />
                <StatCard icon={Layers3} label="采购在途数" value={formatNumber(row.inbound_qty)} />
                <StatCard icon={Boxes} label="次品库存" value={formatNumber(row.defect_stock)} />
                <StatCard icon={Boxes} label="原始货号次品仓汇总" value={formatNumber(row.original_defect_stock ?? 0)} />
                <StatCard icon={Layers3} label="原始货号采购在途数量汇总" value={formatNumber(row.original_inbound_qty ?? 0)} />
                <StatCard icon={Layers3} label="原始货号已下订单未到数量汇总" value={formatNumber(row.original_order_in_transit_stock ?? 0)} />
                <StatCard icon={Boxes} label="原始货号打次未到数量汇总" value={formatNumber(row.original_defect_in_transit_stock ?? 0)} />
                <StatCard icon={Boxes} label="下架仓商品数量" value={formatNumber(row.off_shelf_stock)} />
                <StatCard icon={Layers3} label="已下订单未到数量" value={formatNumber(orderInTransitStock(row))} />
                <StatCard icon={Boxes} label="打次未到数量" value={formatNumber(row.defect_in_transit_stock)} />
              </div>
              <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                <p className="mb-3 text-sm font-medium">尺码库存</p>
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-5">
                  {Object.entries(row.size_stock).map(([size, qty]) => (
                    <div key={size} className="rounded-lg border border-border bg-muted/45 px-3 py-2">
                      <p className="text-xs text-muted-foreground">{size}</p>
                      <p className="text-sm font-semibold tabular-nums">{formatNumber(qty)}</p>
                    </div>
                  ))}
                </div>
              </div>
            </TabsContent>
          </div>
        </Tabs>
      </div>
    </div>
  )
}

function isFineTableSortable(column: TableColumn) {
  return Boolean(column.align) && ["销售", "库存", "每日", "尺码"].includes(column.group)
}

const FineTableGrid = memo(function FineTableGrid({
  activeFilters,
  error,
  filtersEnabled,
  filteredRows,
  isLoading,
  onOpenColumnFilter,
  onPageChange,
  onPreviewImage,
  onSelectRow,
  onSort,
  page,
  sort,
  total,
  totalPages,
  visibleColumns,
}: {
  activeFilters: FineTableFilter[]
  error: string | null
  filtersEnabled: boolean
  filteredRows: FineTableItem[]
  isLoading: boolean
  onOpenColumnFilter: (field: FineTableFilterField, label: string, target: HTMLElement) => void
  onPageChange: (page: number) => void
  onPreviewImage: (row: FineTableItem) => void
  onSelectRow: (row: FineTableItem) => void
  onSort: (field: string) => void
  page: number
  sort: FineTableSort
  total: number
  totalPages: number
  visibleColumns: TableColumn[]
}) {
  const hasDailyColumns = visibleColumns.some((column) => column.dailyMetricLabel)
  const activeFilterFields = new Set(activeFilters.map((filter) => filter.field))
  const tableMinWidth = Math.max(
    1500,
    500 + visibleColumns.reduce((sum, column) => sum + (column.dailyMetricLabel ? 68 : 120), 0),
  )
  function sortDirection(column: TableColumn) {
    if (sort.field !== column.key) return undefined
    return sort.direction === "asc" ? "ascending" : "descending"
  }

  function renderColumnLabel(column: TableColumn) {
    const label = column.dailyMetricLabel ?? column.label
    if (isFineTableSortable(column)) {
      return (
        <SortableColumnLabel
          label={label}
          accessibleLabel={column.dailyDateLabel ? `${column.dailyDateLabel} ${label}` : label}
          sortRule={sort.field === column.key ? { direction: sort.direction, index: 1, total: 1 } : undefined}
          onClick={() => onSort(column.key)}
          mode="toggle"
        />
      )
    }
    return <span className={cn("block whitespace-nowrap", column.filterField && activeFilterFields.has(column.filterField) && "font-semibold text-foreground")}>{label}</span>
  }

  const headerCells: ReactNode[] = []
  for (let index = 0; index < visibleColumns.length; index += 1) {
    const column = visibleColumns[index]
    if (column.dailyMetricLabel) {
      const dateLabel = column.dailyDateLabel ?? column.label
      let span = 1
      while (
        index + span < visibleColumns.length
        && visibleColumns[index + span].dailyMetricLabel
        && (visibleColumns[index + span].dailyDateLabel ?? visibleColumns[index + span].label) === dateLabel
      ) {
        span += 1
      }
      headerCells.push(
        <th key={`daily-${dateLabel}-${index}`} colSpan={span} className="border-b border-border px-3 py-2 text-center font-medium">
          <span className="block whitespace-nowrap">{dateLabel}</span>
        </th>,
      )
      index += span - 1
      continue
    }

    headerCells.push(
      <th
        key={column.key}
        rowSpan={hasDailyColumns ? 2 : 1}
        aria-sort={sortDirection(column)}
        className={cn(
          "border-b border-border px-3 py-2.5 font-medium",
          tableAlignClass(column.align),
          column.className,
        )}
      >
        <div className={cn("flex items-center gap-1", tableHeaderContentAlignClass(column.align))}>
          {renderColumnLabel(column)}
          {filtersEnabled && column.filterField && (
            <FineTableHeaderFilterButton
              field={column.filterField}
              label={column.label}
              active={activeFilterFields.has(column.filterField)}
              onOpen={onOpenColumnFilter}
            />
          )}
        </div>
      </th>,
    )
  }

  return (
    <div className="table-panel">
      <div data-scroll-restoration-key="fine-table" className="max-h-[72svh] min-h-[360px] overflow-auto">
        <table
          className="w-full border-separate border-spacing-0 text-[13px]"
          style={{ minWidth: tableMinWidth }}
        >
          <thead className="sticky top-0 z-[60] bg-card">
            <tr className="text-xs text-muted-foreground">
              <th rowSpan={hasDailyColumns ? 2 : 1} className="sticky left-0 z-[70] w-20 min-w-[5rem] max-w-[5rem] border-b border-border bg-card px-3 py-2.5 text-center font-medium"><div className="flex items-center justify-center gap-1"><span className={cn(activeFilterFields.has("image") && "font-semibold text-foreground")}>图片</span>{filtersEnabled && <FineTableHeaderFilterButton field="image" label="图片" active={activeFilterFields.has("image")} onOpen={onOpenColumnFilter} />}</div></th>
              <th rowSpan={hasDailyColumns ? 2 : 1} className="sticky left-20 z-[70] w-40 min-w-[10rem] max-w-[10rem] border-b border-border bg-card px-3 py-2.5 text-left font-medium"><div className="flex items-center justify-between gap-1"><span className={cn(activeFilterFields.has("sku") && "font-semibold text-foreground")}>货号</span>{filtersEnabled && <FineTableHeaderFilterButton field="sku" label="货号" active={activeFilterFields.has("sku")} onOpen={onOpenColumnFilter} />}</div></th>
              <th rowSpan={hasDailyColumns ? 2 : 1} className="sticky left-60 z-[70] w-40 min-w-[10rem] max-w-[10rem] border-b border-border bg-card px-3 py-2.5 text-left font-medium"><div className="flex items-center justify-between gap-1"><span className={cn(activeFilterFields.has("original_sku") && "font-semibold text-foreground")}>原始货号</span>{filtersEnabled && <FineTableHeaderFilterButton field="original_sku" label="原始货号" active={activeFilterFields.has("original_sku")} onOpen={onOpenColumnFilter} />}</div></th>
              {headerCells}
              <th rowSpan={hasDailyColumns ? 2 : 1} className="sticky right-0 z-[70] w-20 border-b border-border bg-card px-3 py-3 text-center font-medium">详情</th>
            </tr>
            {hasDailyColumns && (
              <tr className="text-xs text-muted-foreground">
                {visibleColumns.filter((column) => column.dailyMetricLabel).map((column) => (
                  <th
                    key={column.key}
                    aria-sort={sortDirection(column)}
                    className={cn(
                      "border-b border-border px-3 py-2 text-center font-medium",
                      column.className,
                    )}
                  >
                    <div className="flex items-center justify-center gap-1">
                      {renderColumnLabel(column)}
                      {filtersEnabled && column.filterField && (
                        <FineTableHeaderFilterButton
                          field={column.filterField}
                          label={`${column.dailyDateLabel ?? column.label}${column.dailyMetricLabel}`}
                          active={activeFilterFields.has(column.filterField)}
                          onOpen={onOpenColumnFilter}
                        />
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {isLoading && (
              <tr>
                <td colSpan={visibleColumns.length + 4} className="px-4 py-16 text-center text-muted-foreground">正在加载精细表数据...</td>
              </tr>
            )}
            {!isLoading && error && (
              <tr>
                <td colSpan={visibleColumns.length + 4} className="px-4 py-16 text-center text-destructive">{error}</td>
              </tr>
            )}
            {!isLoading && !error && filteredRows.length === 0 && (
              <tr>
                <td colSpan={visibleColumns.length + 4} className="px-4 py-16 text-center text-muted-foreground">暂无匹配商品</td>
              </tr>
            )}
            {!isLoading && !error && filteredRows.map((row) => (
              <tr key={`${row.brand}-${row.id}`} className="striped-table-row">
                <td className="sticky left-0 z-20 w-20 min-w-[5rem] max-w-[5rem] border-b border-border bg-(--striped-row-bg) px-3 py-2 text-center transition-colors">
                  <button
                    type="button"
                    className={cn(
                      "inline-flex rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                      row.image_url && "cursor-zoom-in",
                    )}
                    onClick={() => {
                      if (!row.image_url) return
                      onPreviewImage(row)
                    }}
                    disabled={!row.image_url}
                    aria-label={row.image_url ? "查看原图" : "暂无图片"}
                  >
                    <ProductThumb item={row} />
                  </button>
                </td>
                <td className="sticky left-20 z-20 w-40 min-w-[10rem] max-w-[10rem] border-b border-border bg-(--striped-row-bg) px-3 py-2 text-left transition-colors">
                  <p className="truncate font-medium">{row.sku || "-"}</p>
                </td>
                <td className="sticky left-60 z-20 w-40 min-w-[10rem] max-w-[10rem] border-b border-border bg-(--striped-row-bg) px-3 py-2 text-left transition-colors">
                  <p className="truncate text-sm">{row.original_sku || "-"}</p>
                </td>
                {visibleColumns.map((column) => (
                  <td
                    key={column.key}
                    className={cn(
                      "border-b border-border px-3 py-2 align-middle",
                      tableAlignClass(column.align),
                      column.className,
                    )}
                  >
                    {column.render(row)}
                  </td>
                ))}
                <td className="sticky right-0 z-20 w-20 min-w-[5rem] max-w-[5rem] border-b border-border bg-(--striped-row-bg) px-3 py-2 text-center transition-colors">
                  <Button variant="ghost" size="icon" onClick={() => onSelectRow(row)} aria-label="查看详情">
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <FineTablePagination
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        totalPages={totalPages}
        isLoading={isLoading}
        onPageChange={onPageChange}
      />
    </div>
  )
})

function formatDateInputValue(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function getMaxHistoryDate() {
  const date = new Date()
  date.setDate(date.getDate() - 1)
  return formatDateInputValue(date)
}

function fineTablePageCacheKey(context: FineTablePageContext, page: number) {
  return JSON.stringify([context.brand, context.historyDate, context.query, context.skuPrefix, context.filters, context.reloadToken, context.sort.field, context.sort.direction, page])
}

function fineTableResponseToCacheEntry(response: FineTableResponse | FineTableSnapshotResponse): FineTablePageCacheEntry {
  if ("snapshot" in response) {
    return {
      items: response.items,
      total: response.total,
      latestOrderDate: response.snapshot.latest_order_date,
      snapshotLabel: response.snapshot.snapshot_date,
      cachedAt: Date.now(),
    }
  }

  return {
    items: response.items,
    total: response.total,
    latestOrderDate: response.latest_order_date,
    snapshotLabel: null,
    cachedAt: Date.now(),
  }
}

async function loadFineTablePage(context: FineTablePageContext, page: number) {
  const response = context.historyDate
    ? await getFineTableSnapshotByDate({
      brand: context.brand,
      snapshotDate: context.historyDate,
      page,
      pageSize: PAGE_SIZE,
      query: context.query || undefined,
      skuPrefix: context.skuPrefix || undefined,
      filters: context.filters.length ? context.filters : undefined,
      sort: context.sort,
    })
    : await listFineTable({
      brand: context.brand,
      page,
      pageSize: PAGE_SIZE,
      query: context.query || undefined,
      skuPrefix: context.skuPrefix || undefined,
      filters: context.filters.length ? context.filters : undefined,
      sort: context.sort,
      cacheBust: context.reloadToken || undefined,
    })

  return fineTableResponseToCacheEntry(response)
}

function rememberFineTablePage(
  cache: Map<string, FineTablePageCacheEntry>,
  key: string,
  entry: FineTablePageCacheEntry,
) {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, { ...entry, cachedAt: Date.now() })

  while (cache.size > FINE_TABLE_PAGE_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value
    if (!oldestKey) break
    cache.delete(oldestKey)
  }
}

function getCachedFineTablePage(cache: Map<string, FineTablePageCacheEntry>, key: string) {
  const entry = cache.get(key)
  if (!entry) return null

  if (Date.now() - entry.cachedAt > FINE_TABLE_CLIENT_CACHE_TTL_MS) {
    cache.delete(key)
    return null
  }

  cache.delete(key)
  cache.set(key, entry)
  return entry
}

export function FineTablePage() {
  const { hasPermission, user } = useAuth()
  const [preferredBrand, setBrand] = useSessionQueryState<FineTableBrandKey>("fine-table:brand", DEFAULT_FINE_TABLE_BRAND)
  const visibleBrands = FINE_TABLE_BRANDS.filter(item => canViewBrand(user, "/fine-table", item.key))
  const brand = visibleBrands.find(item => item.key === preferredBrand)?.key ?? visibleBrands[0]?.key ?? preferredBrand
  const hasVisibleBrand = visibleBrands.length > 0
  const [appliedRouteContext, setAppliedRouteContext] = useSessionQueryState("fine-table:routeContext", "")
  const routeContextInitializedRef = useRef(false)
  const [page, setPage] = useSessionQueryState("fine-table:page", 1)
  const [queryInput, setQueryInput] = useSessionQueryState("fine-table:queryInput", "")
  const [query, setQuery] = useSessionQueryState("fine-table:query", "")
  const [skuPrefixInput, setSkuPrefixInput] = useSessionQueryState("fine-table:skuPrefixInput", "")
  const [skuPrefix, setSkuPrefix] = useSessionQueryState("fine-table:skuPrefix", "")
  const [filters, setFilters] = useSessionQueryState<FineTableFilter[]>("fine-table:filters", [])
  const [view, setView] = useSessionQueryState<ViewKey>("fine-table:view", "all")
  const [historyDate, setHistoryDate] = useSessionQueryState("fine-table:historyDate", "")
  const [sort, setSort] = useSessionQueryState<FineTableSort>("fine-table:sort", DEFAULT_FINE_TABLE_SORT)
  const [reloadToken, setReloadToken] = useState(0)
  const initialCacheEntry = getCachedFineTablePage(fineTablePageCache, fineTablePageCacheKey({
    brand,
    historyDate,
    query,
    skuPrefix,
    filters,
    reloadToken,
    sort,
  }, page))
  const [items, setItems] = useState<FineTableItem[]>(() => initialCacheEntry?.items ?? [])
  const [total, setTotal] = useState(() => initialCacheEntry?.total ?? 0)
  const [activeColumnFilter, setActiveColumnFilter] = useState<ActiveFineTableColumnFilter | null>(null)
  const [columnFilterData, setColumnFilterData] = useState<FineTableFilterOptionsResponse | null>(null)
  const [columnFilterSearch, setColumnFilterSearch] = useState("")
  const [columnFilterSortOrder, setColumnFilterSortOrder] = useState<ColumnFilterSortOrder>("desc")
  const [draftColumnValues, setDraftColumnValues] = useState<string[] | null>(null)
  const [expandedDateFilterYears, setExpandedDateFilterYears] = useState<number[]>([])
  const [expandedDateFilterMonths, setExpandedDateFilterMonths] = useState<string[]>([])
  const [columnFilterLoading, setColumnFilterLoading] = useState(false)
  const [columnFilterError, setColumnFilterError] = useState("")
  const [selectedRow, setSelectedRow] = useState<FineTableItem | null>(null)
  const [isLoading, setIsLoading] = useState(() => !initialCacheEntry)
  const [error, setError] = useState<string | null>(null)
  const [latestOrderDate, setLatestOrderDate] = useState<string | null>(() => initialCacheEntry?.latestOrderDate ?? null)
  const [columnMode, setColumnMode] = useState<ColumnMode>("full")
  const [customColumnPickerOpen, setCustomColumnPickerOpen] = useState(false)
  const [customColumnKeys, setCustomColumnKeys] = useState<string[]>(DEFAULT_COLUMN_KEYS)
  const [draftCustomColumnKeys, setDraftCustomColumnKeys] = useState<string[]>(DEFAULT_COLUMN_KEYS)
  const [columnSearch, setColumnSearch] = useState("")
  const [showSelectedColumnsOnly, setShowSelectedColumnsOnly] = useState(false)
  const [collapsedColumnGroups, setCollapsedColumnGroups] = useState<ColumnGroup[]>([])
  const { isExporting, run: runExport, cancel: cancelExport, cancelled: exportCancelled } = useCancelableExport()
  const [exportProgress, setExportProgress] = useState<{ loaded: number; total: number } | null>(null)
  const [operationLogOpen, setOperationLogOpen] = useState(false)
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null)
  const [snapshotLabel, setSnapshotLabel] = useState<string | null>(() => (initialCacheEntry?.snapshotLabel ?? historyDate) || null)
  const [, startPageTransition] = useTransition()
  const loadRequestIdRef = useRef(0)
  const columnFilterRequestIdRef = useRef(0)
  const pageCacheRef = useRef(fineTablePageCache)

  const maxHistoryDate = getMaxHistoryDate()
  const canExportFineTable = canUseFeature(user, "/fine-table", "export", hasPermission("fine_table.export"))

  useEffect(() => {
    if (routeContextInitializedRef.current) return
    routeContextInitializedRef.current = true
    const params = new URLSearchParams(window.location.search)
    if (window.location.search && appliedRouteContext === window.location.search) {
      return
    }
    setAppliedRouteContext(window.location.search)
    const nextBrand = params.get("brand")
    const nextQuery = params.get("query") || ""
    const matchedBrand = FINE_TABLE_BRANDS.find(
      (item) => item.key === nextBrand
    )
    if (!matchedBrand && !nextQuery) return
    if (matchedBrand) setBrand(matchedBrand.key)
    if (nextQuery) {
      setQueryInput(nextQuery)
      setQuery(nextQuery)
    }
    setPage(1)
  }, [appliedRouteContext, setAppliedRouteContext, setBrand, setPage, setQuery, setQueryInput])

  function applyPageEntry(entry: FineTablePageCacheEntry) {
    setItems(entry.items)
    setTotal(entry.total)
    setLatestOrderDate(entry.latestOrderDate)
    setSnapshotLabel(entry.snapshotLabel)
  }

  useEffect(() => {
    let cancelled = false
    if (!hasVisibleBrand) return
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    const isCurrentRequest = () => !cancelled && loadRequestIdRef.current === requestId
    const context: FineTablePageContext = { brand, historyDate, query, skuPrefix, filters, reloadToken, sort }
    const cacheKey = fineTablePageCacheKey(context, page)

    const cachedEntry = getCachedFineTablePage(pageCacheRef.current, cacheKey)
    if (cachedEntry) {
      applyPageEntry(cachedEntry)
      setError(null)
      setIsLoading(false)
      return () => {
        cancelled = true
      }
    }

    async function loadData() {
      setIsLoading(true)
      setError(null)
      try {
        const entry = await loadFineTablePage(context, page)
        if (!isCurrentRequest()) return
        rememberFineTablePage(pageCacheRef.current, cacheKey, entry)
        applyPageEntry(entry)
      } catch (loadError) {
        if (!isCurrentRequest()) return
        setItems([])
        setTotal(0)
        setLatestOrderDate(null)
        setSnapshotLabel(historyDate || null)
        setError(getErrorMessage(loadError))
      } finally {
        if (isCurrentRequest()) setIsLoading(false)
      }
    }
    void loadData()
    return () => {
      cancelled = true
    }
  }, [brand, filters, historyDate, page, query, skuPrefix, reloadToken, sort])

  useEffect(() => {
    if (!activeColumnFilter) return
    const requestId = ++columnFilterRequestIdRef.current
    setColumnFilterError("")
    const optionCacheKey = JSON.stringify([
      brand,
      historyDate,
      activeColumnFilter.field,
      filters,
      query,
      skuPrefix,
      reloadToken,
    ])
    const applyFilterOptions = (response: FineTableFilterOptionsResponse) => {
      setColumnFilterData(response)
      setDraftColumnValues((current) => {
        if (current !== null) return current
        const fieldFilters = filters.filter((item) => item.field === response.field)
        const includeFilter = fieldFilters.find((item) => item.operator === "in")
        if (includeFilter) return includeFilter.values
        const excludeFilter = fieldFilters.find((item) => item.operator === "not_in")
        if (excludeFilter) {
          const excluded = new Set(excludeFilter.values)
          return response.options.filter((item) => !excluded.has(item.value)).map((item) => item.value)
        }
        return response.options.map((item) => item.value)
      })
    }
    const cached = fineTableColumnFilterCache.get(optionCacheKey)
    if (cached && Date.now() - cached.cachedAt <= FINE_TABLE_CLIENT_CACHE_TTL_MS) {
      applyFilterOptions(cached.data)
      setColumnFilterLoading(false)
      return
    }

    setColumnFilterLoading(true)
    void listFineTableFilterOptions({
      brand,
      field: activeColumnFilter.field,
      filters,
      query: query || undefined,
      skuPrefix: skuPrefix || undefined,
      snapshotDate: historyDate || undefined,
    }).then((response) => {
      if (requestId !== columnFilterRequestIdRef.current) return
      fineTableColumnFilterCache.set(optionCacheKey, { data: response, cachedAt: Date.now() })
      while (fineTableColumnFilterCache.size > FINE_TABLE_PAGE_CACHE_LIMIT) {
        const oldestKey = fineTableColumnFilterCache.keys().next().value
        if (!oldestKey) break
        fineTableColumnFilterCache.delete(oldestKey)
      }
      applyFilterOptions(response)
    }).catch((loadError: unknown) => {
      if (requestId === columnFilterRequestIdRef.current) setColumnFilterError(getErrorMessage(loadError))
    }).finally(() => {
      if (requestId === columnFilterRequestIdRef.current) setColumnFilterLoading(false)
    })
  }, [activeColumnFilter, brand, filters, historyDate, query, reloadToken, skuPrefix])

  const deferredView = useDeferredValue(view)
  const filteredRows = useMemo(() => {
    return items.filter((row) => {
      if (deferredView === "missingImage") return !row.image_url
      if (deferredView === "stockRisk") return hasStockRisk(row)
      return true
    })
  }, [deferredView, items])

  const stats = useMemo(() => {
    const risk = items.filter(hasStockRisk).length
    const missing = items.filter((row) => !row.image_url).length
    const sales7 = items.reduce((sum, row) => sum + row.vip_7d_sales + row.other_7d_sales, 0)
    return { risk, missing, sales7 }
  }, [items])

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const dailyLabels = useMemo(() => {
    return recentDailyLabels(historyDate || snapshotLabel || latestOrderDate)
  }, [historyDate, latestOrderDate, snapshotLabel])
  const tableColumns = useMemo(() => createTableColumns(dailyLabels), [dailyLabels])
  const sortedColumn = tableColumns.find((column) => column.key === sort.field)
  const sortLabel = sortedColumn?.dailyMetricLabel
    ? `${sortedColumn.dailyDateLabel} ${sortedColumn.dailyMetricLabel}`
    : sortedColumn?.label
  const visibleColumns = useMemo(() => {
    if (columnMode === "custom") {
      const selected = new Set(customColumnKeys)
      return tableColumns.filter((column) => selected.has(column.key))
    }
    return tableColumns
  }, [columnMode, customColumnKeys, tableColumns])
  const deferredVisibleColumns = useDeferredValue(visibleColumns)
  const isColumnViewSettling = deferredVisibleColumns !== visibleColumns
  const matchingColumnFilterOptions = useMemo(() => {
    const keyword = columnFilterSearch.trim().toLocaleLowerCase()
    if (!keyword) return columnFilterData?.options ?? []
    return (columnFilterData?.options ?? []).filter((item) => item.value.toLocaleLowerCase().includes(keyword))
  }, [columnFilterData, columnFilterSearch])
  const sortedColumnFilterOptions = useMemo(() => (
    [...matchingColumnFilterOptions].sort((left, right) => (
      compareFineTableFilterValues(left.value, right.value, columnFilterSortOrder)
    ))
  ), [columnFilterSortOrder, matchingColumnFilterOptions])
  const isDateColumnFilter = activeColumnFilter?.field === "first_order_time"
  const visibleColumnFilterOptions = useMemo(
    () => isDateColumnFilter ? sortedColumnFilterOptions : sortedColumnFilterOptions.slice(0, 300),
    [isDateColumnFilter, sortedColumnFilterOptions],
  )
  const hasHiddenColumnFilterOptions = matchingColumnFilterOptions.length > visibleColumnFilterOptions.length
  const selectedColumnValues = useMemo(() => {
    const values = new Set(draftColumnValues ?? columnFilterData?.options.map((item) => item.value) ?? [])
    if (!columnFilterSearch.trim()) return values
    return new Set(matchingColumnFilterOptions.filter((item) => values.has(item.value)).map((item) => item.value))
  }, [columnFilterData, columnFilterSearch, draftColumnValues, matchingColumnFilterOptions])
  const allMatchingColumnOptionsSelected = matchingColumnFilterOptions.length > 0
    && matchingColumnFilterOptions.every((item) => selectedColumnValues.has(item.value))
  const dateColumnFilterTree = useMemo(() => {
    if (!isDateColumnFilter) return { years: [] as FineTableDateFilterYear[], otherOptions: [] as FineTableFilterOption[] }
    const years = new Map<number, Map<number, Map<number, FineTableFilterOption[]>>>()
    const otherOptions: FineTableFilterOption[] = []
    for (const option of visibleColumnFilterOptions) {
      const date = parseFineTableFilterDate(option.value)
      if (!date) {
        otherOptions.push(option)
        continue
      }
      const months = years.get(date.year) ?? new Map<number, Map<number, FineTableFilterOption[]>>()
      const days = months.get(date.month) ?? new Map<number, FineTableFilterOption[]>()
      const options = days.get(date.day) ?? []
      options.push(option)
      days.set(date.day, options)
      months.set(date.month, days)
      years.set(date.year, months)
    }
    const sortedYears = [...years.entries()].map(([year, months]) => {
      const sortedMonths = [...months.entries()].map(([month, days]) => {
        const sortedDays = [...days.entries()].map(([day, options]) => ({
          day,
          options,
          count: options.reduce((total, option) => total + option.count, 0),
        })).sort((left, right) => columnFilterSortOrder === "asc" ? left.day - right.day : right.day - left.day)
        return {
          month,
          days: sortedDays,
          count: sortedDays.reduce((total, day) => total + day.count, 0),
        }
      }).sort((left, right) => columnFilterSortOrder === "asc" ? left.month - right.month : right.month - left.month)
      return {
        year,
        months: sortedMonths,
        count: sortedMonths.reduce((total, month) => total + month.count, 0),
      }
    }).sort((left, right) => columnFilterSortOrder === "asc" ? left.year - right.year : right.year - left.year)
    return { years: sortedYears, otherOptions }
  }, [columnFilterSortOrder, isDateColumnFilter, visibleColumnFilterOptions])
  const draftCustomColumnKeySet = useMemo(() => new Set(draftCustomColumnKeys), [draftCustomColumnKeys])
  const collapsedColumnGroupSet = useMemo(() => new Set(collapsedColumnGroups), [collapsedColumnGroups])
  const groupedColumns = useMemo(() => {
    return tableColumns.reduce<Record<ColumnGroup, TableColumn[]>>((acc, column) => {
      acc[column.group] = [...(acc[column.group] ?? []), column]
      return acc
    }, {} as Record<ColumnGroup, TableColumn[]>)
  }, [tableColumns])
  const columnSearchTerm = columnSearch.trim().toLowerCase()
  const visibleGroupedColumns = useMemo(() => {
    return (Object.keys(groupedColumns) as ColumnGroup[]).reduce<Record<ColumnGroup, TableColumn[]>>((acc, group) => {
      const columns = groupedColumns[group] ?? []
      acc[group] = columns.filter((column) => {
        if (showSelectedColumnsOnly && !draftCustomColumnKeySet.has(column.key)) return false
        if (!columnSearchTerm) return true
        return column.label.toLowerCase().includes(columnSearchTerm) || column.key.toLowerCase().includes(columnSearchTerm)
      })
      return acc
    }, {} as Record<ColumnGroup, TableColumn[]>)
  }, [columnSearchTerm, draftCustomColumnKeySet, groupedColumns, showSelectedColumnsOnly])
  const currentBrandLabel = useMemo(() => {
    return FINE_TABLE_BRANDS.find((item) => item.key === brand)?.label ?? "商品"
  }, [brand])

  function openFineTableColumnFilter(field: FineTableFilterField, label: string, target: HTMLElement) {
    const rect = target.getBoundingClientRect()
    setActiveColumnFilter({
      field,
      label,
      top: Math.min(rect.bottom + 6, Math.max(12, window.innerHeight - 560)),
      left: Math.max(12, Math.min(rect.left, window.innerWidth - 388)),
    })
    setColumnFilterData(null)
    setColumnFilterSearch("")
    setColumnFilterSortOrder("desc")
    setDraftColumnValues(null)
    setExpandedDateFilterYears([])
    setExpandedDateFilterMonths([])
    setColumnFilterError("")
  }

  function closeFineTableColumnFilter() {
    setActiveColumnFilter(null)
    setColumnFilterData(null)
    setColumnFilterError("")
  }

  function toggleFineTableColumnFilterValues(targetValues: string[]) {
    if (targetValues.length === 0) return
    setDraftColumnValues((current) => {
      const values = new Set(current ?? columnFilterData?.options.map((item) => item.value) ?? [])
      const shouldSelect = targetValues.some((value) => !values.has(value))
      targetValues.forEach((value) => {
        if (shouldSelect) values.add(value)
        else values.delete(value)
      })
      return [...values]
    })
  }

  function toggleFineTableColumnFilterValue(value: string) {
    toggleFineTableColumnFilterValues([value])
  }

  function getFineTableColumnFilterSelectionState(values: string[]) {
    const selectedCount = values.filter((value) => selectedColumnValues.has(value)).length
    return {
      checked: values.length > 0 && selectedCount === values.length,
      indeterminate: selectedCount > 0 && selectedCount < values.length,
    }
  }

  function toggleDateFilterYear(year: number) {
    setExpandedDateFilterYears((current) => current.includes(year) ? current.filter((item) => item !== year) : [...current, year])
  }

  function toggleDateFilterMonth(key: string) {
    setExpandedDateFilterMonths((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])
  }

  function toggleAllMatchingFineTableColumnFilterOptions() {
    setDraftColumnValues((current) => {
      const values = new Set(current ?? columnFilterData?.options.map((item) => item.value) ?? [])
      if (allMatchingColumnOptionsSelected) matchingColumnFilterOptions.forEach((item) => values.delete(item.value))
      else matchingColumnFilterOptions.forEach((item) => values.add(item.value))
      return [...values]
    })
  }

  function clearActiveFineTableColumnFilter() {
    if (!activeColumnFilter) return
    setFilters((current) => current.filter((item) => item.field !== activeColumnFilter.field))
    setPage(1)
    closeFineTableColumnFilter()
  }

  function applyFineTableColumnFilter() {
    if (!activeColumnFilter || !columnFilterData || columnFilterLoading) return
    const allValues = columnFilterData.options.map((item) => item.value)
    const selectedValues = allValues.filter((value) => selectedColumnValues.has(value))
    const selectedValueSet = new Set(selectedValues)
    const excludedValues = allValues.filter((value) => !selectedValueSet.has(value))
    const hasSearch = Boolean(columnFilterSearch.trim())
    const useIncludeFilter = hasSearch || selectedValues.length <= excludedValues.length
    const filterValues = useIncludeFilter ? selectedValues : excludedValues
    if ((hasSearch || selectedValues.length !== allValues.length) && filterValues.length > 5_000) {
      setColumnFilterError("请先搜索缩小范围，再进行大批量筛选")
      return
    }
    setFilters((current) => {
      const otherFilters = current.filter((item) => item.field !== activeColumnFilter.field)
      if (!hasSearch && selectedValues.length === allValues.length) return otherFilters
      return [...otherFilters, { field: activeColumnFilter.field, operator: useIncludeFilter ? "in" : "not_in", values: filterValues }]
    })
    setPage(1)
    closeFineTableColumnFilter()
  }

  function openCustomColumnPicker() {
    setDraftCustomColumnKeys(customColumnKeys)
    setColumnSearch("")
    setShowSelectedColumnsOnly(false)
    setCustomColumnPickerOpen(true)
  }

  function toggleDraftCustomColumn(key: string) {
    setDraftCustomColumnKeys((current) => (
      current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key]
    ))
  }

  function setDraftCustomColumnGroup(group: ColumnGroup, selected: boolean) {
    const groupKeys = groupedColumns[group]?.map((column) => column.key) ?? []
    const groupKeySet = new Set(groupKeys)
    setDraftCustomColumnKeys((current) => {
      if (selected) {
        return Array.from(new Set([...current, ...groupKeys]))
      }
      return current.filter((key) => !groupKeySet.has(key))
    })
  }

  function selectAllDraftCustomColumns() {
    setDraftCustomColumnKeys(tableColumns.map((column) => column.key))
  }

  function resetDraftCustomColumns() {
    setDraftCustomColumnKeys(DEFAULT_COLUMN_KEYS)
  }

  function clearDraftCustomColumns() {
    setDraftCustomColumnKeys([])
  }

  function applyCustomColumns() {
    setCustomColumnKeys(draftCustomColumnKeys)
    setCustomColumnPickerOpen(false)
  }

  function toggleColumnGroupCollapsed(group: ColumnGroup) {
    setCollapsedColumnGroups((current) => (
      current.includes(group)
        ? current.filter((item) => item !== group)
        : [...current, group]
    ))
  }

  function showCachedPageOrLoading(context: FineTablePageContext, pageToLoad: number, snapshotLabelFallback: string | null) {
    const cachedEntry = getCachedFineTablePage(pageCacheRef.current, fineTablePageCacheKey(context, pageToLoad))
    if (cachedEntry) {
      applyPageEntry(cachedEntry)
      setError(null)
      setIsLoading(false)
      return true
    }

    setItems([])
    setTotal(0)
    setLatestOrderDate(null)
    setSnapshotLabel(snapshotLabelFallback)
    setError(null)
    setIsLoading(true)
    return false
  }

  function handleBrandChange(nextBrand: FineTableBrandKey) {
    if (nextBrand === brand) return
    loadRequestIdRef.current += 1
    const nextContext = { brand: nextBrand, historyDate, query, skuPrefix, filters: [], reloadToken, sort }
    setBrand(nextBrand)
    setFilters([])
    setPage(1)
    setSelectedRow(null)
    setPreviewImage(null)
    showCachedPageOrLoading(nextContext, 1, historyDate || null)
  }

  function clearHistoryDate() {
    if (!historyDate) return
    const nextContext = { brand, historyDate: "", query, skuPrefix, filters, reloadToken, sort }
    setHistoryDate("")
    setPage(1)
    showCachedPageOrLoading(nextContext, 1, null)
  }



  function handleHistoryDateChange(nextDate: string) {
    if (nextDate && nextDate > maxHistoryDate) {
      setHistoryDate("")
      setSnapshotLabel(null)
      setPage(1)
      setItems([])
      setTotal(0)
      setError("历史日期只能选择今天以前")
      return
    }
    const nextContext = { brand, historyDate: nextDate, query, skuPrefix, filters: [], reloadToken, sort }
    setHistoryDate(nextDate)
    setFilters([])
    setPage(1)
    showCachedPageOrLoading(nextContext, 1, nextDate || null)
  }

  function handleSort(field: string) {
    const nextSort: FineTableSort = {
      field,
      direction: sort.field === field && sort.direction === "desc" ? "asc" : "desc",
    }
    loadRequestIdRef.current += 1
    setSort(nextSort)
    setPage(1)
    setError(null)
    setIsLoading(true)
  }

  function handlePageChange(nextPage: number) {
    startPageTransition(() => setPage(nextPage))
  }

  async function handleExport() {
    if (!canExportFineTable) {
      window.alert("权限不足")
      return
    }
    await runExport(async (signal) => {
      setExportProgress({ loaded: 0, total })
      const loadExportPage = (pageToLoad: number) => (
        historyDate
          ? getFineTableSnapshotByDate({
            brand,
            snapshotDate: historyDate,
            page: pageToLoad,
            pageSize: EXPORT_PAGE_SIZE,
            purpose: "export",
            query: query || undefined,
            skuPrefix: skuPrefix || undefined,
            filters: filters.length ? filters : undefined,
            sort,
          }, signal)
          : listFineTable({
            brand,
            page: pageToLoad,
            pageSize: EXPORT_PAGE_SIZE,
            purpose: "export",
            query: query || undefined,
            skuPrefix: skuPrefix || undefined,
            filters: filters.length ? filters : undefined,
            sort,
            cacheBust: reloadToken || undefined,
          }, signal)
      )
      const firstResponse = await loadExportPage(1)
      signal.throwIfAborted()
      const expectedTotal = firstResponse.total
      const pageCount = Math.max(1, Math.ceil(expectedTotal / EXPORT_PAGE_SIZE))
      const rowsByPage = new Map<number, FineTableItem[]>([[1, firstResponse.items]])
      setExportProgress({ loaded: firstResponse.items.length, total: expectedTotal })

      const remainingPages = Array.from({ length: pageCount - 1 }, (_, index) => index + 2)
      let nextPageIndex = 0
      let loadedCount = firstResponse.items.length

      async function exportWorker() {
        while (nextPageIndex < remainingPages.length) {
          const pageToLoad = remainingPages[nextPageIndex]
          nextPageIndex += 1
          const response = await loadExportPage(pageToLoad)
          signal.throwIfAborted()
          rowsByPage.set(pageToLoad, response.items)
          loadedCount += response.items.length
          setExportProgress({ loaded: loadedCount, total: expectedTotal })
        }
      }

      await Promise.all(
        Array.from({ length: Math.min(EXPORT_CONCURRENCY, remainingPages.length) }, () => exportWorker()),
      )
      signal.throwIfAborted()

      const allRows = Array.from({ length: pageCount }, (_, index) => rowsByPage.get(index + 1) ?? []).flat()

      const rowsForExport = allRows.filter((row) => {
        if (view === "missingImage") return !row.image_url
        if (view === "stockRisk") return hasStockRisk(row)
        return true
      })
      const excelRows = buildFineTableExcelRows(rowsForExport, visibleColumns)
      const brandLabel = FINE_TABLE_BRANDS.find((item) => item.key === brand)?.label ?? "商品"
      const filename = `${brandLabel}_商品精细表_${timestampForFilename(new Date())}.xlsx`
      await requestPageExportAccess("fine-table", signal)
      signal.throwIfAborted()
      await downloadFineTableExcel(filename, excelRows, signal)
      void logFineTableExport({
        brand,
        brand_label: brandLabel,
        exported_rows: rowsForExport.length,
        total_rows: expectedTotal,
        view,
        query: query || undefined,
        sku_prefix: skuPrefix || undefined,
        history_date: historyDate || undefined,
        column_mode: columnMode,
        column_count: visibleColumns.length,
        filename,
      }).catch(() => { /* The file has already been downloaded. */ })
    }, (exportError) => {
      window.alert(getErrorMessage(exportError))
    })
  }

  if (!hasVisibleBrand) return <div className="app-content"><p role="status" className="surface-panel p-8 text-sm text-muted-foreground">此页面没有可见品牌，请联系管理员。</p></div>

  return (
    <div className="app-page">
      <div className="app-content-wide">
        <div className="page-header">
          <div className="flex w-full flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="page-title">商品精细表</h1>
              <p className="page-subtitle">
                {currentBrandLabel}{latestOrderDate ? ` · 订单截止 ${latestOrderDate}` : ""}
              </p>
              {snapshotLabel && (
                <p className="mt-1 text-xs text-muted-foreground">历史快照 {snapshotLabel}</p>
              )}
              <Tabs
                value={brand}
                defaultValue={DEFAULT_FINE_TABLE_BRAND}
                onValueChange={(value) => {
                  handleBrandChange(value as FineTableBrandKey)
                }}
                className="mt-3"
              >
                <TabsList className="h-auto w-full flex-wrap justify-start gap-1 bg-transparent p-0">
                  {visibleBrands.map((item) => (
                    <TabsTrigger
                      key={item.key}
                      value={item.key}
                      className="cursor-pointer rounded-lg border border-transparent bg-muted/45 px-3 py-1.5 text-xs font-medium text-muted-foreground transition-all duration-150 hover:bg-muted hover:text-foreground data-[state=active]:border-border data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm"
                    >
                      {item.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="inline-flex h-7 items-center rounded-full border border-border bg-muted/40 px-3">当前 {formatNumber(total)} 条</span>
                <span className="inline-flex h-7 items-center rounded-full border border-border bg-muted/40 px-3">显示 {formatNumber(visibleColumns.length)} 列</span>
                {sortLabel && <span className="inline-flex h-7 items-center rounded-full border border-border bg-muted/40 px-3">{sortLabel} · {sort.direction === "asc" ? "升序" : "降序"}</span>}
                <span className="inline-flex h-7 items-center rounded-full border border-border bg-muted/40 px-3">视图 {columnMode === "full" ? "完整" : "自定义"}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div
                className={cn(
                  "inline-flex h-8 items-center gap-0.5 rounded-lg border p-0.5 shadow-sm transition-colors",
                  historyDate ? "border-primary/30 bg-primary/5" : "border-border bg-card",
                )}
                role="group"
                aria-label="数据日期"
              >
                <button
                  type="button"
                  aria-pressed={!historyDate}
                  onClick={clearHistoryDate}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors",
                    !historyDate
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-background hover:text-foreground",
                  )}
                >
                  <Check className="h-3.5 w-3.5" />
                  当前
                </button>
                <DatePicker
                  value={historyDate}
                  max={maxHistoryDate}
                  aria-label="选择历史快照日期"
                  onValueChange={handleHistoryDateChange}
                  trigger={
                    <button
                      type="button"
                      aria-pressed={!!historyDate}
                      className={cn(
                        "inline-flex h-7 min-w-[9.5rem] cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors",
                        historyDate
                          ? "border-primary/35 bg-background text-foreground shadow-sm"
                          : "border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                      )}
                    >
                      <History className={cn("h-3.5 w-3.5", historyDate && "text-primary")} />
                      <span>历史</span>
                      <span className={cn("tabular-nums", historyDate ? "text-foreground" : "text-muted-foreground")}>
                        {historyDate || "选择日期"}
                      </span>
                      <CalendarDays className="ml-auto h-3.5 w-3.5 text-muted-foreground" />
                    </button>
                  }
                />
              </div>
              <Button variant="outline" className="h-8 px-3 text-xs font-semibold" onClick={() => setReloadToken((current) => Math.max(Date.now(), current + 1))}>
                <RefreshCw className="h-4 w-4" />
                刷新
              </Button>
              {canUseFeature(user, "/fine-table", "logs", true) && <Button variant="outline" className="h-8 px-3 text-xs font-semibold" onClick={() => setOperationLogOpen(true)}>
                <History className="h-4 w-4" />
                操作日志
              </Button>}
              {canExportFineTable ? (
                <Button variant="outline" className="h-8 px-3 text-xs font-semibold" onClick={handleExport} disabled={isExporting || isLoading}>
                  <Download className="h-4 w-4" />
                  {isExporting && exportProgress
                    ? `导出 ${formatNumber(Math.min(exportProgress.loaded, exportProgress.total))}/${formatNumber(exportProgress.total)}`
                    : "导出"}
                </Button>
              ) : null}
              {isExporting ? <CancelExportButton className="h-8" onCancel={cancelExport} /> : null}
              {exportCancelled ? <span role="status" className="text-xs text-muted-foreground">已取消导出</span> : null}
            </div>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-4">
          <StatCard icon={Boxes} label="当前页商品" value={formatNumber(items.length)} />
          <StatCard icon={AlertTriangle} label="当前页缺货风险" value={formatNumber(stats.risk)} tone="risk" />
          <StatCard icon={TrendingUp} label="当前页7天销量" value={formatNumber(stats.sales7)} tone="good" />
          <StatCard icon={ImageIcon} label="当前页暂无图片" value={formatNumber(stats.missing)} tone={stats.missing > 0 ? "warn" : "neutral"} />
        </div>

        <div className="surface-panel p-3">
          <div className="flex flex-col gap-3">
            <form
              className="grid gap-3 xl:grid-cols-[minmax(24rem,1fr)_minmax(18rem,0.42fr)_auto]"
              onSubmit={(event) => {
                event.preventDefault()
                setPage(1)
                setQuery(queryInput.trim())
                setSkuPrefix(skuPrefixInput.trim())
              }}
            >
              <div className="group min-w-0 rounded-lg border border-border bg-card/70 p-2.5 shadow-xs transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
                <div className="mb-2 flex items-center gap-2">
                  <label htmlFor="fine-table-query" className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <Search className="h-3.5 w-3.5 text-muted-foreground" />
                    包含搜索
                  </label>
                </div>
                <textarea
                  id="fine-table-query"
                  value={queryInput}
                  onChange={(event) => setQueryInput(event.target.value)}
                  aria-label="搜索货号、原始货号"
                  placeholder="搜索货号、原始货号；多个可用逗号分隔，Shift+Enter 换行"
                  rows={2}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault()
                      setPage(1)
                      setQuery(queryInput.trim())
                      setSkuPrefix(skuPrefixInput.trim())
                    }
                  }}
                  className="flex min-h-16 w-full resize-none rounded-md border-0 bg-transparent px-0 py-0 text-sm leading-5 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
              <div className="group min-w-0 rounded-lg border border-border bg-card/70 p-2.5 shadow-xs transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
                <div className="mb-2 flex items-center gap-2">
                  <label htmlFor="fine-table-sku-prefix" className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <Search className="h-3.5 w-3.5 text-muted-foreground" />
                    货号前缀
                  </label>
                </div>
                <input
                  id="fine-table-sku-prefix"
                  value={skuPrefixInput}
                  onChange={(event) => setSkuPrefixInput(event.target.value)}
                  aria-label="货号前缀筛选"
                  placeholder="货号/原始货号开头"
                  className="h-8 w-full rounded-md border-0 bg-transparent px-0 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
              <div className="flex items-start gap-2 xl:items-end">
                <Button type="submit" size="sm" className="h-10 px-5">
                  查询
                </Button>
                {(queryInput || skuPrefixInput) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-10 px-3"
                    onClick={() => {
                      setQueryInput("")
                      setQuery("")
                      setSkuPrefixInput("")
                      setSkuPrefix("")
                      setPage(1)
                    }}
                  >
                    清空
                  </Button>
                )}
              </div>
            </form>

          </div>
        </div>

        <div className="surface-panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2" role="group" aria-label="列视图">
              <span className="text-sm font-medium">列视图</span>
              {[
                ["full", "完整视图"],
                ["custom", "自定义"],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={columnMode === value}
                  onClick={() => {
                    setColumnMode(value as ColumnMode)
                    if (value === "custom") {
                      openCustomColumnPicker()
                    } else {
                      setCustomColumnPickerOpen(false)
                    }
                  }}
                  className={cn(
                    "h-9 cursor-pointer rounded-full px-4 text-sm font-medium transition-colors",
                    columnMode === value ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <p className="text-sm text-muted-foreground">
                显示 {visibleColumns.length} 列{isColumnViewSettling ? " · 更新中" : ""}
              </p>
              {columnMode === "custom" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={openCustomColumnPicker}
                >
                  <SlidersHorizontal className="h-4 w-4" />
                  配置列
                </Button>
              )}
            </div>
          </div>
        </div>

        <Tabs value={view} defaultValue="all" onValueChange={(value) => setView(value as ViewKey)}>
          <div className="flex items-center justify-between gap-3">
            <TabsList className="rounded-xl bg-muted/50 p-1">
              {viewTabs.map((tab) => (
                <TabsTrigger key={tab.value} className="cursor-pointer rounded-lg px-4 text-sm" value={tab.value}>{tab.label}</TabsTrigger>
              ))}
            </TabsList>
            <p className="text-sm text-muted-foreground">
              {formatNumber(filteredRows.length)} / {formatNumber(total)} 条
            </p>
          </div>

          <TabsContent value={view} className="mt-0">
            <FineTableGrid
              activeFilters={filters}
              error={error}
              filtersEnabled
              filteredRows={filteredRows}
              isLoading={isLoading}
              onOpenColumnFilter={openFineTableColumnFilter}
              onPageChange={handlePageChange}
              onPreviewImage={(row) => {
                if (!row.image_url) return
                setPreviewImage({
                  src: `/api${row.image_url}`,
                  alt: row.sku || row.original_sku || "商品图片",
                })
              }}
              onSelectRow={setSelectedRow}
              onSort={handleSort}
              page={page}
              sort={sort}
              total={total}
              totalPages={totalPages}
              visibleColumns={deferredVisibleColumns}
            />
          </TabsContent>
        </Tabs>
      </div>
      {activeColumnFilter && (
        <div
          role="dialog"
          aria-label={`${activeColumnFilter.label}筛选`}
          className="fixed z-[100] flex w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-lg border border-border bg-card shadow-xl"
          style={{ top: activeColumnFilter.top, left: activeColumnFilter.left }}
        >
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <div>
              <p className="text-sm font-medium">{activeColumnFilter.label}</p>
              <p className="text-[11px] text-muted-foreground">{columnFilterData ? `${columnFilterData.total.toLocaleString("zh-CN")} 个筛选项` : "正在读取筛选项"}</p>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 cursor-pointer"
                onClick={() => setColumnFilterSortOrder((current) => current === "desc" ? "asc" : "desc")}
                aria-label={columnFilterSortOrder === "desc" ? "当前降序，切换为升序" : "当前升序，切换为降序"}
                title={columnFilterSortOrder === "desc" ? "当前降序，点击切换为升序" : "当前升序，点击切换为降序"}
              >
                {columnFilterSortOrder === "desc" ? <ArrowDownAZ className="h-4 w-4" /> : <ArrowUpAZ className="h-4 w-4" />}
              </Button>
              <Button variant="ghost" size="icon" className="h-7 w-7 cursor-pointer" onClick={closeFineTableColumnFilter} aria-label="关闭字段筛选" title="关闭">
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="border-b border-border px-3 py-2">
            <div className="relative">
              <Search className="absolute top-2.5 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input value={columnFilterSearch} onChange={(event) => setColumnFilterSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && !columnFilterLoading) { event.preventDefault(); applyFineTableColumnFilter() } }} aria-label={`搜索${activeColumnFilter.label}筛选项`} className="h-8 pl-8 text-xs" placeholder="搜索筛选项" autoFocus />
            </div>
          </div>
          <div className="flex items-center justify-between border-b border-border bg-muted/20 px-3 py-2 text-xs">
            <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={allMatchingColumnOptionsSelected} onChange={toggleAllMatchingFineTableColumnFilterOptions} disabled={!matchingColumnFilterOptions.length || columnFilterLoading} /><span>全选/反选</span></label>
            <span className="text-muted-foreground">已选 {selectedColumnValues.size} / {columnFilterData?.options.length ?? 0}</span>
          </div>
          <div className="min-h-[15rem] max-h-[21rem] overflow-y-auto px-3 py-2">
            {!columnFilterLoading && columnFilterData?.truncated && <p className="mb-2 rounded border border-border bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">筛选项较多，仅加载前 10000 项；可先通过页面搜索或其他列筛选缩小范围。</p>}
            {columnFilterLoading && <p className="px-1 py-8 text-center text-sm text-muted-foreground">正在加载筛选项...</p>}
            {!columnFilterLoading && columnFilterError && <p className="px-1 py-8 text-center text-sm text-destructive">{columnFilterError}</p>}
            {!columnFilterLoading && !columnFilterError && hasHiddenColumnFilterOptions && <p className="mb-2 rounded border border-border bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">当前展示前 300 项，可搜索后全选或反选全部匹配项。</p>}
            {!columnFilterLoading && !columnFilterError && !visibleColumnFilterOptions.length && <p className="px-1 py-8 text-center text-sm text-muted-foreground">没有匹配的筛选项</p>}
            {!columnFilterLoading && !columnFilterError && isDateColumnFilter && dateColumnFilterTree.years.map((year) => {
              const yearValues = year.months.flatMap((month) => month.days.flatMap((day) => day.options.map((option) => option.value)))
              const yearSelection = getFineTableColumnFilterSelectionState(yearValues)
              const yearExpanded = expandedDateFilterYears.includes(year.year)
              return (
                <div key={year.year} className="border-b border-border/60 last:border-b-0">
                  <div className="flex h-8 items-center gap-1 px-1 text-xs hover:bg-muted/70">
                    <button type="button" className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-muted" onClick={() => toggleDateFilterYear(year.year)} aria-label={`${year.year}年${yearExpanded ? "收起" : "展开"}`}>
                      <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", yearExpanded && "rotate-90")} />
                    </button>
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <FilterCheckbox checked={yearSelection.checked} indeterminate={yearSelection.indeterminate} onChange={() => toggleFineTableColumnFilterValues(yearValues)} ariaLabel={`选择${year.year}年`} />
                      <span className="font-medium">{year.year}年</span>
                    </label>
                    <span className="shrink-0 text-muted-foreground">{year.count.toLocaleString("zh-CN")}</span>
                  </div>
                  {yearExpanded && year.months.map((month) => {
                    const monthKey = `${year.year}-${month.month}`
                    const monthValues = month.days.flatMap((day) => day.options.map((option) => option.value))
                    const monthSelection = getFineTableColumnFilterSelectionState(monthValues)
                    const monthExpanded = expandedDateFilterMonths.includes(monthKey)
                    return (
                      <div key={monthKey} className="ml-5">
                        <div className="flex h-8 items-center gap-1 px-1 text-xs hover:bg-muted/70">
                          <button type="button" className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-muted" onClick={() => toggleDateFilterMonth(monthKey)} aria-label={`${month.month}月${monthExpanded ? "收起" : "展开"}`}>
                            <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", monthExpanded && "rotate-90")} />
                          </button>
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                            <FilterCheckbox checked={monthSelection.checked} indeterminate={monthSelection.indeterminate} onChange={() => toggleFineTableColumnFilterValues(monthValues)} ariaLabel={`选择${year.year}年${month.month}月`} />
                            <span>{month.month}月</span>
                          </label>
                          <span className="shrink-0 text-muted-foreground">{month.count.toLocaleString("zh-CN")}</span>
                        </div>
                        {monthExpanded && month.days.map((day) => {
                          const dayValues = day.options.map((option) => option.value)
                          const daySelection = getFineTableColumnFilterSelectionState(dayValues)
                          return (
                            <label key={`${monthKey}-${day.day}`} className="ml-7 flex h-7 cursor-pointer items-center justify-between gap-2 px-1 text-xs hover:bg-muted/70">
                              <span className="flex min-w-0 items-center gap-2">
                                <FilterCheckbox checked={daySelection.checked} indeterminate={daySelection.indeterminate} onChange={() => toggleFineTableColumnFilterValues(dayValues)} ariaLabel={`选择${year.year}年${month.month}月${day.day}日`} />
                                <span>{day.day}日</span>
                              </span>
                              <span className="shrink-0 text-muted-foreground">{day.count.toLocaleString("zh-CN")}</span>
                            </label>
                          )
                        })}
                      </div>
                    )
                  })}
                </div>
              )
            })}
            {!columnFilterLoading && !columnFilterError && isDateColumnFilter && dateColumnFilterTree.otherOptions.length > 0 && (
              <div className="mt-2 border-t border-border pt-2">
                <p className="px-1 pb-1 text-[11px] text-muted-foreground">其他</p>
                {dateColumnFilterTree.otherOptions.map((item) => <label key={item.value || "__empty"} className="flex h-7 cursor-pointer items-center justify-between gap-2 px-1 text-xs hover:bg-muted/70"><span className="flex min-w-0 items-center gap-2"><FilterCheckbox checked={selectedColumnValues.has(item.value)} onChange={() => toggleFineTableColumnFilterValue(item.value)} ariaLabel={`选择${item.value || "空白"}`} /><span className="truncate">{item.value || "(空白)"}</span></span><span className="shrink-0 text-muted-foreground">{item.count.toLocaleString("zh-CN")}</span></label>)}
              </div>
            )}
            {!columnFilterLoading && !columnFilterError && !isDateColumnFilter && visibleColumnFilterOptions.map((item) => <label key={item.value || "__empty"} className="flex h-7 cursor-pointer items-center justify-between gap-2 px-1 text-xs hover:bg-muted/70"><span className="flex min-w-0 items-center gap-2"><FilterCheckbox checked={selectedColumnValues.has(item.value)} onChange={() => toggleFineTableColumnFilterValue(item.value)} ariaLabel={`选择${item.value || "空白"}`} /><span className="truncate">{item.value || "(空白)"}</span></span><span className="shrink-0 text-muted-foreground">{item.count.toLocaleString("zh-CN")}</span></label>)}
          </div>
          <div className="flex items-center justify-between border-t border-border px-3 py-2"><Button variant="ghost" size="sm" onClick={clearActiveFineTableColumnFilter}>清除此列</Button><div className="flex gap-2"><Button variant="outline" size="sm" onClick={closeFineTableColumnFilter}>取消</Button><Button size="sm" onClick={applyFineTableColumnFilter} disabled={columnFilterLoading || !columnFilterData}>确定</Button></div></div>
        </div>
      )}
      <Dialog open={customColumnPickerOpen} onOpenChange={(open) => !open && setCustomColumnPickerOpen(false)}>
        <DialogContent className="flex max-h-[88svh] max-w-[min(96vw,1120px)] flex-col overflow-hidden p-0">
          <DialogHeader className="border-b border-border px-4 py-3 sm:px-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <DialogTitle className="text-base font-semibold">自定义列</DialogTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  已选择 <span className="font-semibold text-foreground">{draftCustomColumnKeys.length}</span> / {tableColumns.length} 列
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="button" variant="outline" size="sm" className="h-8" onClick={selectAllDraftCustomColumns}>
                  全选
                </Button>
                <Button type="button" variant="outline" size="sm" className="h-8" onClick={resetDraftCustomColumns}>
                  默认
                </Button>
                <Button type="button" variant="outline" size="sm" className="h-8" onClick={clearDraftCustomColumns}>
                  清空
                </Button>
              </div>
            </div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${tableColumns.length === 0 ? 0 : (draftCustomColumnKeys.length / tableColumns.length) * 100}%` }}
              />
            </div>
          </DialogHeader>

          <div className="border-b border-border bg-muted/20 px-4 py-3 sm:px-5">
            <div className="flex flex-col gap-2 md:flex-row md:items-center">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={columnSearch}
                  onChange={(event) => setColumnSearch(event.target.value)}
                  placeholder="搜索列名"
                  aria-label="搜索列名"
                  className="h-9 pl-9"
                />
              </div>
              <button
                type="button"
                aria-pressed={showSelectedColumnsOnly}
                onClick={() => setShowSelectedColumnsOnly((current) => !current)}
                className={cn(
                  "inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-md border px-3 text-sm font-medium transition-colors",
                  showSelectedColumnsOnly
                    ? "border-primary/30 bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                只看已选
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5">
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {(Object.keys(groupedColumns) as ColumnGroup[]).map((group) => {
                const columns = groupedColumns[group] ?? []
                const visibleGroupColumns = visibleGroupedColumns[group] ?? []
                const selectedCount = columns.filter((column) => draftCustomColumnKeySet.has(column.key)).length
                const allSelected = selectedCount === columns.length
                const partiallySelected = selectedCount > 0 && !allSelected
                const selectedPercent = columns.length === 0 ? 0 : (selectedCount / columns.length) * 100
                const isCollapsed = collapsedColumnGroupSet.has(group) && !columnSearchTerm
                if (visibleGroupColumns.length === 0) return null

                return (
                  <section
                    key={group}
                    className={cn(
                      "min-h-0 rounded-lg border bg-background transition-colors",
                      selectedCount > 0 ? "border-primary/25" : "border-border",
                    )}
                  >
                    <div className="border-b border-border/70 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          className="min-w-0 flex-1 text-left"
                          onClick={() => toggleColumnGroupCollapsed(group)}
                          aria-expanded={!isCollapsed}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", isCollapsed && "-rotate-90")} />
                            <span className="truncate text-sm font-medium text-foreground">{group}</span>
                            <span
                              className={cn(
                                "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                                allSelected
                                  ? "bg-primary text-primary-foreground"
                                  : partiallySelected
                                    ? "bg-primary/10 text-primary"
                                    : "bg-muted text-muted-foreground",
                              )}
                            >
                              {selectedCount}/{columns.length}
                            </span>
                          </div>
                          <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-primary/70 transition-all" style={{ width: `${selectedPercent}%` }} />
                          </div>
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            className="h-7 rounded-md px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                            onClick={() => setDraftCustomColumnGroup(group, true)}
                            aria-label={`${group} 全选`}
                          >
                            全选
                          </button>
                          <button
                            type="button"
                            className="h-7 rounded-md px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                            onClick={() => setDraftCustomColumnGroup(group, false)}
                            aria-label={`${group} 清空`}
                          >
                            清空
                          </button>
                        </div>
                      </div>
                    </div>
                    {!isCollapsed && (
                      <div className="grid max-h-64 gap-1 overflow-y-auto p-2 sm:grid-cols-2">
                        {visibleGroupColumns.map((column) => {
                          const checked = draftCustomColumnKeySet.has(column.key)
                          return (
                            <label
                              key={column.key}
                              className={cn(
                                "group flex h-8 cursor-pointer items-center gap-2 rounded-md border px-2 text-xs transition-colors",
                                checked
                                  ? "border-primary/30 bg-primary/10 text-foreground"
                                  : "border-transparent bg-background text-muted-foreground hover:border-border hover:bg-muted/40 hover:text-foreground",
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleDraftCustomColumn(column.key)}
                                className="peer sr-only"
                              />
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                                  checked
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-border bg-background group-hover:border-primary/50",
                                )}
                              >
                                {checked && <Check className="h-3 w-3" />}
                              </span>
                              <span className="min-w-0 truncate">{column.label}</span>
                            </label>
                          )
                        })}
                      </div>
                    )}
                  </section>
                )
              })}
            </div>
            {Object.values(visibleGroupedColumns).every((columns) => columns.length === 0) && (
              <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
                没有匹配的列
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background px-4 py-3 sm:px-5">
            <p className="text-xs text-muted-foreground">
              当前表格仍显示 {formatNumber(customColumnKeys.length)} 列，完成后更新为 {formatNumber(draftCustomColumnKeys.length)} 列
            </p>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setCustomColumnPickerOpen(false)}>
                取消
              </Button>
              <Button type="button" size="sm" onClick={applyCustomColumns}>
                完成
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <OperationLogDialog
        module="fine_table"
        title="商品精细表操作日志"
        open={operationLogOpen}
        onOpenChange={setOperationLogOpen}
      />
      {selectedRow && <div aria-hidden="true" className="fixed inset-0 z-[80] bg-black/20" onClick={() => setSelectedRow(null)} />}
      <DetailDrawer row={selectedRow} onClose={() => setSelectedRow(null)} />
      <Dialog open={previewImage !== null} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent className="max-h-[92svh] max-w-[min(94vw,1120px)] overflow-hidden bg-background p-0 shadow-2xl">
          <DialogHeader className="flex flex-row items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-5">
            <DialogTitle className="text-base font-semibold">原图预览</DialogTitle>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={() => setPreviewImage(null)}
              aria-label="关闭原图预览"
            >
              <X className="h-4 w-4" />
            </Button>
          </DialogHeader>
          {previewImage ? (
            <div className="flex h-[min(78svh,760px)] items-center justify-center bg-muted/20 p-4 sm:p-6">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewImage.src}
                alt={previewImage.alt}
                className="max-h-full w-auto max-w-full rounded-md object-contain shadow-sm"
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
