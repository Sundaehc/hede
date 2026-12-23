"use client"

import { useSessionQueryState } from "@/lib/session-query-state"
import { useCrossTabRefresh } from "@/lib/use-cross-tab-refresh"
import dynamic from "next/dynamic"
import Link from "next/link"
import { purchaseDetailPath, usePurchaseDetailTabs } from "@/lib/purchase-detail-tabs"

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react"
import { FileSpreadsheet, ClipboardCheck, LoaderCircle, Check, Copy, Plus, Download, Upload, Trash2, Edit, Search, X, RefreshCw, List, BadgeDollarSign, FileText, History, ChevronLeft, ChevronRight, GripVertical, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EXPORT_CANCELLED_NOTICE, useExportNotice } from "@/hooks/use-export-notice"
import { Input } from "@/components/ui/input"
import { DatePicker } from "@/components/ui/date-picker"
import { Label } from "@/components/ui/label"
import { Select } from "@/components/ui/select"
import { DateRangeControl } from "@/components/ui/date-range-control"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { ConfirmDialog, MessageDialog } from "@/components/confirm-dialog"
import { RecycleBinPagination } from "@/components/recycle-bin-page-jump"
import { AccountSubjectSelect } from "@/components/inventory-admin/account-subject-select"
import { InventoryImportUpload } from "@/components/inventory-admin/inventory-import-upload"
import { InventoryImportError } from "@/components/inventory-admin/inventory-import-error"
import { InventoryDownloadCenter } from "@/components/inventory-admin/inventory-download-center"
import { PurchaseImportConflicts } from "@/components/inventory-admin/purchase-import-conflicts"
import { PurchaseColorFilter } from "@/components/inventory-admin/purchase-color-filter"
import { InventoryImportTaskStatus, type InventoryImportTaskNotice } from "@/components/inventory-admin/inventory-import-task-status"
import { InventoryProductCodeFilter } from "@/components/inventory-admin/product-code-filter"
import { SortableColumnLabel } from "@/components/inventory-admin/sortable-column-label"
import { useAuth } from "@/components/auth/auth-provider"
import { SearchableFilterInput, SearchableMultiFilterInput, type SearchableFilterOption } from "@/components/inventory-admin/searchable-filter-input"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  listInventory,
  autoFillInventoryPurchasePrices,
  listInventorySelectionIds,
  createInventoryRecord,
  updateInventoryRecord,
  createDetail,
  deleteInventoryRecord,
  listInventoryRecycleBin,
  restoreInventoryRecord,
  batchRestoreInventory,
  batchPermanentlyDeleteInventory,
  batchUpdateInventoryCosts,
  listInventoryCostDocumentOptions,
  batchDeleteInventory,
  importPurchaseInventory,
  submitPurchaseImportTask,
  getPurchaseImportTask,
  previewPurchaseInventory,
  previewInventoryTemplate,
  submitInventoryTemplateTask,
  getInventoryTemplateTask,
  resolveMissingImportTask,
  type InventoryImportTask,
  buildInventoryTemplateUrl,
  type InventoryTemplateKind,
  type InventoryTemplatePreview,
  type PurchaseImportPreview,
  listPurchaseOrderRequirements,
  updatePurchaseOrderRequirement,
  getInventoryExportJob,
  cancelInventoryExportJob,
  submitInventoryExportJob,
  type InventoryExportJob,
  buildPurchaseImportTemplateUrl,
  listInventoryAccountSubjects,
  listGeneralCustomerBrands,
  listGeneralCustomerShops,
  listGeneralCustomerUnits,
  listInventoryBrands,
  listSuppliers,
  listWarehouseBrands,
  listWarehouses,
  ApiError,
  type InventoryRecord,
  type PurchaseDetailView,
  type PurchaseColorOption,
  type InventoryCostDocumentOption,
  type InventoryAccountSubject,
  type PurchaseOrderRequirementBrand,
  type SupplierItem,
  type WarehouseBrandItem,
  type WarehouseItem,
} from "@/lib/api"
import type { GeneralCustomerBrandItem, GeneralCustomerShopItem, GeneralCustomerUnitItem } from "@/lib/types"
import { INVENTORY_IMPORT_MAX_FILE_BYTES } from "@/lib/upload-limits.mjs"
import { cn } from "@/lib/utils"
import { canUseFeature, hasFeatureSettings } from "@/lib/feature-access"
import type { ProductImportValidation } from "@/lib/product-import-validation"

const InventoryDetailPanel = dynamic(() => import("@/components/inventory-admin/inventory-detail-panel").then((module) => module.InventoryDetailPanel))
const OperationLogDialog = dynamic(() => import("@/components/operation-log-dialog").then((module) => module.OperationLogDialog))

const PAGE_SIZES = [10, 50, 100]

const ACCOUNTING_DOCUMENT_TYPES = ["应付款减少", "应付款增加", "应收款减少", "应收款增加"]
const PURCHASE_ORDER_DOCUMENT_TYPE = "进货订单"
const INVENTORY_DOCUMENT_TYPES = ["进货单", "进货退货单", "报溢单", "报损单", "批发销售单", "批发销售退货单", "同价调拨单", ...ACCOUNTING_DOCUMENT_TYPES]
const DETAIL_IMPORT_DOCUMENT_TYPES = ["进货单", "进货退货单", "报溢单", "报损单", "批发销售单", "批发销售退货单", "同价调拨单"]
const UNIVERSAL_TEMPLATE_OPTIONS: Array<{ kind: InventoryTemplateKind; label: string }> = [
  { kind: "purchase", label: "进货单" },
  { kind: "purchase_return", label: "进货退货单" },
  { kind: "sale", label: "销售单" },
  { kind: "sale_return", label: "销售退货单" },
  { kind: "stock_loss", label: "报损单" },
  { kind: "stock_gain", label: "报溢单" },
  { kind: "transfer", label: "同价调拨单" },
  { kind: "accounting", label: "应收应付" },
]
const WHOLESALE_DOCUMENT_TYPES = new Set(["批发销售单", "批发销售退货单"])
const TRANSFER_DOCUMENT_TYPES = new Set(["同价调拨单"])
const STOCK_ADJUSTMENT_DOCUMENT_TYPES = new Set(["报溢单", "报损单"])
const PAYABLE_DOCUMENT_TYPES = new Set(["应付款减少", "应付款增加"])
const RECEIVABLE_DOCUMENT_TYPES = new Set(["应收款减少", "应收款增加"])
const ACCOUNTING_DOCUMENT_TYPE_SET = new Set(ACCOUNTING_DOCUMENT_TYPES)
const OUTBOUND_DOCUMENT_TYPES = new Set(["进货退货单", "报损单", "批发销售单"])
const INBOUND_DOCUMENT_TYPES = new Set([PURCHASE_ORDER_DOCUMENT_TYPE, "进货单", "报溢单", "批发销售退货单"])
const COMPLETION_TABS = [
  { value: "completed", label: "已完成单据" },
  { value: "incomplete", label: "未完成单据" },
] as const
const PURCHASE_REQUIREMENT_BRAND_OPTIONS: Array<{ value: PurchaseOrderRequirementBrand; label: string }> = [
  { value: "cbanner_mens", label: "千百度男鞋" },
  { value: "cbanner_womens", label: "千百度女鞋" },
  { value: "yandou", label: "烟斗" },
  { value: "eblan", label: "伊伴" },
  { value: "smiley", label: "笑脸" },
  { value: "ni", label: "NI" },
]
const INVENTORY_BRAND_LABELS: Record<string, string> = {
  cbanner_mens: "千百度男鞋",
  cbanner_womens: "千百度女鞋",
  yandou: "烟斗",
  eblan: "伊伴",
  smiley: "笑脸",
  ni: "NI",
  通用: "通用",
}
type CompletionStatus = (typeof COMPLETION_TABS)[number]["value"]
type PurchaseExportMode = "summary" | "size_rows" | "production_order"
type SearchableOption = {
  value: string
  label: string
  keywords?: string
}

type HierarchicalOption = {
  id: string
  label: string
  value?: string
  keywords?: string
  children?: HierarchicalOption[]
}

function todayInputValue() {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, "0")
  const day = String(now.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

const EMPTY_FORM: Record<string, string> = {
  date: "",
  supplier: "",
  warehouse: "",
  document_type: "",
  delivery_date: "",
  handler: "",
  summary: "",
  additional_note: "",
  detail_subject: "",
  detail_amount: "",
  detail_remark: "",
}

const EMPTY_IMPORT_FORM: Record<string, string> = {
  date: "",
  supplier: "",
  warehouse: "",
  document_type: "",
  delivery_date: "",
  handler: "",
  summary: "",
}

type InventoryEntryDefaults = Pick<Record<string, string>, "date" | "document_type" | "warehouse" | "handler">

const EMPTY_INVENTORY_ENTRY_DEFAULTS: InventoryEntryDefaults = {
  date: "",
  document_type: "",
  warehouse: "",
  handler: "",
}

const EMPTY_COST_FORM: Record<string, string> = {
  date_start: "",
  date_end: "",
  document_type: "",
  product_code: "",
  unit_price: "",
  batch_text: "",
}

type InventoryTableColumnKey =
  | "document_number"
  | "date"
  | "document_type"
  | "supplier"
  | "total_count"
  | "amount"
  | "warehouse"
  | "outbound_warehouse"
  | "handler"
  | "summary"
  | "updated_at"

type InventorySortKey = InventoryTableColumnKey | "delivery_date" | "additional_note"
type SortDirection = "asc" | "desc"
type InventorySortRule = { key: InventorySortKey; direction: SortDirection }

const INVENTORY_TABLE_COLUMN_DEFAULT_WIDTHS: Record<InventorySortKey, number> = {
  document_number: 160,
  date: 128,
  delivery_date: 128,
  document_type: 144,
  supplier: 208,
  total_count: 128,
  amount: 112,
  warehouse: 208,
  outbound_warehouse: 208,
  handler: 112,
  summary: 260,
  additional_note: 260,
  updated_at: 160,
}

const INVENTORY_TABLE_COLUMN_ORDER: InventoryTableColumnKey[] = [
  "document_number",
  "date",
  "document_type",
  "supplier",
  "total_count",
  "amount",
  "outbound_warehouse",
  "warehouse",
  "handler",
  "summary",
  "updated_at",
]

const INVENTORY_TABLE_COLUMN_LABELS: Record<InventoryTableColumnKey, string> = {
  document_number: "单据编号",
  date: "日期",
  document_type: "单据类型",
  supplier: "供应商",
  total_count: "总数",
  amount: "金额",
  warehouse: "仓库",
  outbound_warehouse: "出货仓库",
  handler: "经手人",
  summary: "摘要",
  updated_at: "最后修改时间",
}

const INVENTORY_TABLE_COLUMN_ORDER_STORAGE_KEY = "hede.inventory-records.table-column-order"
const INVENTORY_TABLE_COLUMN_WIDTHS_STORAGE_KEY = "hede.inventory-records.table-column-widths"
const INVENTORY_COLUMN_MIN_WIDTHS: Record<InventorySortKey, number> = {
  document_number: 104,
  date: 104,
  delivery_date: 104,
  document_type: 112,
  supplier: 104,
  total_count: 96,
  amount: 96,
  warehouse: 104,
  outbound_warehouse: 104,
  handler: 96,
  summary: 96,
  additional_note: 112,
  updated_at: 136,
}
const PURCHASE_TABLE_COLUMN_ORDER: InventorySortKey[] = [
  "document_number",
  "date",
  "delivery_date",
  "supplier",
  "total_count",
  "handler",
  "summary",
  "additional_note",
  "updated_at",
]

function getInventoryColumnWidthsStorageKey(userId: number, isPurchasePage: boolean) {
  return `${INVENTORY_TABLE_COLUMN_WIDTHS_STORAGE_KEY}.${userId}.${isPurchasePage ? "purchase-orders" : "inventory"}`
}

function getInventoryColumnOrderStorageKey(userId: number) {
  return `${INVENTORY_TABLE_COLUMN_ORDER_STORAGE_KEY}.${userId}`
}

function inventoryCounterpartyLabel(documentType?: string) {
  if (documentType && WHOLESALE_DOCUMENT_TYPES.has(documentType)) return "收货客户"
  if (documentType && TRANSFER_DOCUMENT_TYPES.has(documentType)) return "供应商/收货客户"
  return documentType ? "供应商" : "供应商/收货客户"
}

function inventoryWarehouseLabel(documentType?: string) {
  if (documentType && TRANSFER_DOCUMENT_TYPES.has(documentType)) return "入货仓库"
  return documentType ? "仓库" : "入货仓库"
}

function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message || `请求失败（${error.status}）`
  if (error instanceof Error) return error.message
  return "发生未知错误"
}

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value)
    return
  }

  const textarea = document.createElement("textarea")
  textarea.value = value
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.opacity = "0"
  document.body.appendChild(textarea)
  textarea.select()
  document.execCommand("copy")
  textarea.remove()
}

function CopyableDocumentNumber({ value, className = "" }: { value: string; className?: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (!value) return
    try {
      await copyText(value)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
    }
  }

  return (
    <button
      type="button"
      className={`group inline-flex max-w-full cursor-pointer items-start gap-1 rounded text-left hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
      onClick={handleCopy}
      title="复制单据编号"
      aria-label={`复制单据编号 ${value}`}
    >
      <span className="min-w-0 whitespace-normal break-all">{value}</span>
      {copied ? (
        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
      )}
    </button>
  )
}

function inventoryBrandLabel(brand: string | null | undefined) {
  const normalizedBrand = String(brand || "").trim() || "通用"
  return INVENTORY_BRAND_LABELS[normalizedBrand] || normalizedBrand
}

function supplierBrandLabel(brand: string) {
  if (brand === "eblan") return "伊伴男鞋"
  if (brand === "eblan_womens") return "伊伴女鞋"
  return inventoryBrandLabel(brand)
}

function formatDeletedAt(value: string | null) {
  if (!value) return "-"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString("zh-CN", { hour12: false })
}

function formatLastModifiedAt(value: string | null) {
  if (!value) return "-"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString("zh-CN", { hour12: false })
}

function ColumnResizeHandle({
  columnKey,
  label,
  onResizeStart,
}: {
  columnKey: InventorySortKey
  label: string
  onResizeStart: (event: React.MouseEvent<HTMLSpanElement>, columnKey: InventorySortKey) => void
}) {
  return (
    <span
      role="separator"
      aria-label={`调整${label}列宽`}
      onMouseDown={(event) => onResizeStart(event, columnKey)}
      className="absolute inset-y-0 right-0 z-30 w-3 cursor-col-resize select-none touch-none bg-transparent after:absolute after:inset-y-1.5 after:right-1 after:w-px after:rounded-full after:bg-border/70 hover:bg-primary/10 hover:after:bg-primary"
    />
  )
}

function remainingRecycleDays(value: string | null) {
  if (!value) return "-"
  const deletedAt = new Date(value).getTime()
  if (Number.isNaN(deletedAt)) return "-"
  const expiresAt = deletedAt + 10 * 24 * 60 * 60 * 1000
  const remaining = Math.ceil((expiresAt - Date.now()) / (24 * 60 * 60 * 1000))
  return `${Math.max(0, remaining)} 天`
}

function buildPageRange(current: number, total: number): (number | "ellipsis")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages: (number | "ellipsis")[] = [1]
  if (current > 3) pages.push("ellipsis")
  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)
  for (let i = start; i <= end; i++) pages.push(i)
  if (current < total - 2) pages.push("ellipsis")
  pages.push(total)
  return pages
}

function inferImportBrand(documentType: string, supplierName: string, suppliers: SupplierItem[]) {
  if (![PURCHASE_ORDER_DOCUMENT_TYPE, ...DETAIL_IMPORT_DOCUMENT_TYPES].includes(documentType)) return "cbanner_mens"
  const normalizedName = supplierName.trim()
  if (/(^|[（(\s])NI($|[）)\s])/i.test(normalizedName)) return "ni"
  if (normalizedName.includes("笑脸")) return "smiley"
  const supplier = suppliers.find((item) => item.name === supplierName)
  if (supplier?.brand) return supplier.brand === "eblan_womens" ? "eblan" : supplier.brand
  return "cbanner_mens"
}

function SearchableSelect({
  value,
  options,
  onChange,
  placeholder = "请选择",
  emptyText = "没有匹配项",
  onTouched,
}: {
  value: string
  options: SearchableOption[]
  onChange: (value: string) => void
  placeholder?: string
  emptyText?: string
  onTouched?: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const selected = options.find((option) => option.value === value)
  const searchTerm = query.trim().toLowerCase()
  const visibleOptions = (searchTerm
    ? options.filter((option) => {
      const haystack = `${option.label} ${option.value} ${option.keywords || ""}`.toLowerCase()
      return haystack.includes(searchTerm)
    })
    : options
  ).slice(0, 80)

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false)
        setQuery("")
      }
    }
    document.addEventListener("mousedown", handlePointerDown)
    return () => document.removeEventListener("mousedown", handlePointerDown)
  }, [])

  const selectValue = (nextValue: string) => {
    onTouched?.()
    onChange(nextValue)
    setOpen(false)
    setQuery("")
  }

  return (
    <div ref={rootRef} className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          value={open ? query : selected?.label || ""}
          onFocus={() => { setOpen(true); setQuery("") }}
          onChange={(event) => { onTouched?.(); setQuery(event.target.value); setOpen(true) }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && visibleOptions[0]) {
              event.preventDefault()
              selectValue(visibleOptions[0].value)
            }
            if (event.key === "Escape") {
              setOpen(false)
              setQuery("")
            }
          }}
          placeholder={placeholder}
          className="flex h-9 w-full cursor-pointer rounded-lg border border-input bg-card py-2 pl-9 pr-9 text-sm shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
        />
        {value && (
          <button
            type="button"
            aria-label="清空"
            onClick={() => selectValue("")}
            className="absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {open && (
        <div className="absolute z-50 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-border bg-popover p-1 text-sm shadow-lg">
          {visibleOptions.length === 0 ? (
            <div className="px-3 py-2 text-muted-foreground">{emptyText}</div>
          ) : (
            visibleOptions.map((option) => (
              <button
                key={`${option.value}-${option.label}`}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectValue(option.value)}
                className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-2 text-left hover:bg-muted ${option.value === value ? "bg-muted text-foreground" : "text-foreground"}`}
              >
                <span className="min-w-0 truncate">{option.label}</span>
                {option.value === value && <span className="text-xs text-primary">已选</span>}
              </button>
            ))
          )}
          {searchTerm && visibleOptions.length === 80 && (
            <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground">结果较多，请继续输入缩小范围</div>
          )}
        </div>
      )}
    </div>
  )
}

function findHierarchicalOption(
  options: HierarchicalOption[],
  value: string,
  path: string[] = [],
): { option: HierarchicalOption; path: string[] } | null {
  for (const option of options) {
    const nextPath = [...path, option.label]
    if (option.value === value) return { option, path: nextPath }
    const found = option.children ? findHierarchicalOption(option.children, value, nextPath) : null
    if (found) return found
  }
  return null
}

function findHierarchicalNode(options: HierarchicalOption[], id: string): HierarchicalOption | null {
  for (const option of options) {
    if (option.id === id) return option
    const found = option.children ? findHierarchicalNode(option.children, id) : null
    if (found) return found
  }
  return null
}

function flattenHierarchicalOptions(
  options: HierarchicalOption[],
  path: string[] = [],
): Array<{ option: HierarchicalOption; path: string[] }> {
  return options.flatMap((option) => {
    const nextPath = [...path, option.label]
    const current = option.value ? [{ option, path: nextPath }] : []
    return [...current, ...(option.children ? flattenHierarchicalOptions(option.children, nextPath) : [])]
  })
}

function HierarchicalSelect({
  value,
  options,
  onChange,
  placeholder = "请选择品牌",
  emptyText = "没有可选项",
  showSelectedPath = true,
  onTouched,
}: {
  value: string
  options: HierarchicalOption[]
  onChange: (value: string) => void
  placeholder?: string
  emptyText?: string
  showSelectedPath?: boolean
  onTouched?: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [pathIds, setPathIds] = useState<string[]>([])
  const selected = value ? findHierarchicalOption(options, value) : null
  const selectedLabel = selected ? (showSelectedPath ? selected.path.join(" / ") : selected.option.label) : value
  const activeNode = pathIds.length > 0 ? findHierarchicalNode(options, pathIds[pathIds.length - 1]) : null
  const activeOptions = activeNode?.children ?? options
  const allSelectableOptions = flattenHierarchicalOptions(options)
  const searchTerm = query.trim().toLowerCase()
  const searchResults = searchTerm
    ? allSelectableOptions.filter(({ option, path }) => (
      `${path.join(" ")} ${option.value || ""} ${option.keywords || ""}`.toLowerCase().includes(searchTerm)
    )).slice(0, 80)
    : []

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false)
        setQuery("")
        setPathIds([])
      }
    }
    document.addEventListener("mousedown", handlePointerDown)
    return () => document.removeEventListener("mousedown", handlePointerDown)
  }, [])

  const selectOption = (option: HierarchicalOption) => {
    if (option.value === undefined) return
    onTouched?.()
    onChange(option.value)
    setOpen(false)
    setQuery("")
    setPathIds([])
  }
  const enterOption = (option: HierarchicalOption) => {
    if (!option.children?.length) return
    setPathIds((current) => [...current, option.id])
  }
  const resetToRoot = () => {
    setPathIds([])
    setQuery("")
  }

  return (
    <div ref={rootRef} className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          value={open ? query : selectedLabel}
          onFocus={() => { setOpen(true); resetToRoot() }}
          onChange={(event) => { onTouched?.(); setQuery(event.target.value); setOpen(true); setPathIds([]) }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && searchResults[0]) {
              event.preventDefault()
              selectOption(searchResults[0].option)
            }
            if (event.key === "Escape") {
              setOpen(false)
              resetToRoot()
            }
          }}
          placeholder={placeholder}
          className="flex h-9 w-full cursor-pointer rounded-lg border border-input bg-card py-2 pl-9 pr-9 text-sm shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
        />
        {value && (
          <button type="button" aria-label="清空" onClick={() => selectOption({ id: "clear", label: "", value: "" })} className="absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {open && (
        <div className="absolute z-50 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-border bg-popover py-1 shadow-lg">
          {searchTerm ? (
            searchResults.length === 0 ? <div className="px-3 py-6 text-center text-sm text-muted-foreground">{emptyText}</div> : searchResults.map(({ option, path }) => (
              <button key={option.id} type="button" onClick={() => selectOption(option)} className="flex w-full cursor-pointer items-start px-3 py-2 text-left text-sm hover:bg-muted">
                <span className="min-w-0 flex-1 whitespace-normal break-words leading-5" title={path.join(" / ")}>{path.join(" / ")}</span>
              </button>
            ))
          ) : (
            <>
              {pathIds.length > 0 && (
                <button type="button" onClick={() => setPathIds((current) => current.slice(0, -1))} className="flex w-full cursor-pointer items-center gap-1 border-b border-border px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted">
                  <ChevronLeft className="h-3.5 w-3.5" /> 返回上一级
                </button>
              )}
              <div className="border-b border-border px-3 py-2 text-xs text-muted-foreground">{activeNode ? `选择 ${activeNode.label} 下的项目` : "选择品牌"}</div>
              {activeOptions.length === 0 ? <div className="px-3 py-6 text-center text-sm text-muted-foreground">{emptyText}</div> : activeOptions.map((option) => {
                const canEnter = Boolean(option.children?.length)
                return (
                  <div key={option.id} className="flex items-center hover:bg-muted">
                    <button type="button" onClick={() => option.value ? selectOption(option) : enterOption(option)} className="flex min-w-0 flex-1 cursor-pointer items-start px-3 py-2 text-left text-sm">
                      <span className="whitespace-normal break-words leading-5" title={option.label}>{option.label}</span>
                    </button>
                    {canEnter && (
                      <button type="button" aria-label={`查看 ${option.label} 下级`} onClick={() => enterOption(option)} className="mr-1 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground">
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                )
              })}
            </>
          )}
        </div>
      )}
    </div>
  )
}

type InventoryPageProps = {
  mode?: "inventory" | "purchase-orders"
  refreshRevision?: number
  detailOverlayOpen?: boolean
}

type InventorySubmittedFilters = {
  date_start?: string
  date_end?: string
  brands?: string[]
  suppliers?: string[]
  warehouses?: string[]
  document_types?: string[]
  document_type?: string
  document_number?: string
  summary?: string
  original_sku?: string
  product_code?: string
  purchase_colors?: string[]
  handler?: string
}

export function InventoryPage({ mode = "inventory", refreshRevision = 0, detailOverlayOpen = false }: InventoryPageProps) {
  const { user } = useAuth()
  const { openDetail, updateDetail } = usePurchaseDetailTabs()
  const isPurchasePage = mode === "purchase-orders"
  const permissions = user?.permissions
  const historyReadOnly = !isPurchasePage && permissions?.includes("inventory.history_readonly") && !permissions.includes("*")
  const pageOverride = user?.page_access?.[isPurchasePage ? "/purchase-orders" : "/inventory"]
  const pageReadOnly = historyReadOnly || (pageOverride === "allow" && !permissions?.includes("*")
    && !permissions?.includes("inventory.manage") && !(isPurchasePage && permissions?.includes("purchase.manage")))
  const permissionPage = isPurchasePage ? "/purchase-orders" : "/inventory"
  const hasActionSettings = hasFeatureSettings(user, permissionPage)
  const hasHistoryManage = Boolean(permissions?.includes("*") || permissions?.includes("inventory.manage"))
  const canManageByRole = hasHistoryManage || (isPurchasePage && !!permissions?.includes("purchase.manage"))
  const canWriteByDefault = !pageReadOnly && (!hasActionSettings || canManageByRole)
  const canCreate = canUseFeature(user, permissionPage, "create", canWriteByDefault)
  const canEdit = canUseFeature(user, permissionPage, "edit", canWriteByDefault)
  const canDelete = canUseFeature(user, permissionPage, "delete", canWriteByDefault)
  const canImport = canUseFeature(user, permissionPage, "import", canWriteByDefault || (isPurchasePage && !!permissions?.includes("purchase.import")))
  const canEditRequirements = canUseFeature(user, permissionPage, "requirements", canManageByRole || !permissions)
  const canAutoFillPrices = !isPurchasePage && canUseFeature(user, "/inventory", "edit", !pageReadOnly && hasHistoryManage)
  const exportByDefault = !!(permissions?.includes("*") || permissions?.includes(isPurchasePage ? "purchase.export" : "inventory.export"))
    || (!hasActionSettings && pageOverride !== "allow")
  const canExportPage = canUseFeature(user, permissionPage, "export", exportByDefault)
  const accountHandler = user?.display_name || user?.username || ""
  const [searchDateStart, setSearchDateStart] = useSessionQueryState("inventory:" + mode + ":searchDateStart", "")
  const [searchDateEnd, setSearchDateEnd] = useSessionQueryState("inventory:" + mode + ":searchDateEnd", "")
  const [searchBrands, setSearchBrands] = useSessionQueryState<string[]>("inventory:" + mode + ":searchBrands", [])
  const [searchSuppliers, setSearchSuppliers] = useSessionQueryState<string[]>("inventory:" + mode + ":searchSuppliers", [])
  const [searchWarehouses, setSearchWarehouses] = useSessionQueryState<string[]>("inventory:" + mode + ":searchWarehouses", [])
  const [searchDocumentTypes, setSearchDocumentTypes] = useSessionQueryState<string[]>("inventory:" + mode + ":searchDocumentTypes", [])
  const [searchDocumentNumber, setSearchDocumentNumber] = useSessionQueryState("inventory:" + mode + ":searchDocumentNumber", "")
  const [searchSummary, setSearchSummary] = useSessionQueryState("inventory:" + mode + ":searchSummary", "")
  const [searchOriginalSku, setSearchOriginalSku] = useSessionQueryState("inventory:" + mode + ":searchOriginalSku", "")
  const [searchProductCode, setSearchProductCode] = useSessionQueryState("inventory:" + mode + ":searchProductCode", "")
  const [searchHandler, setSearchHandler] = useSessionQueryState("inventory:" + mode + ":searchHandler", "")
  const [submittedFilters, setSubmittedFilters] = useSessionQueryState<InventorySubmittedFilters>("inventory:" + mode + ":submittedFilters", {})
  const [purchaseColorOptions, setPurchaseColorOptions] = useState<PurchaseColorOption[]>([])
  const [purchaseDetailView, setPurchaseDetailView] = useSessionQueryState<PurchaseDetailView>("inventory:" + mode + ":purchaseDetailView", "summary")

  const [supplierOptions, setSupplierOptions] = useState<SupplierItem[]>([])
  const [warehouseBrandOptions, setWarehouseBrandOptions] = useState<WarehouseBrandItem[]>([])
  const [inventoryBrandOptions, setInventoryBrandOptions] = useState<SearchableFilterOption[]>([])
  const [warehouseOptions, setWarehouseOptions] = useState<WarehouseItem[]>([])
  const [customerBrandOptions, setCustomerBrandOptions] = useState<GeneralCustomerBrandItem[]>([])
  const [customerShopOptions, setCustomerShopOptions] = useState<GeneralCustomerShopItem[]>([])
  const [customerUnitOptions, setCustomerUnitOptions] = useState<GeneralCustomerUnitItem[]>([])
  const [accountSubjectOptions, setAccountSubjectOptions] = useState<InventoryAccountSubject[]>([])
  const [page, setPage] = useSessionQueryState("inventory:" + mode + ":page", 1)
  const [pageSize, setPageSize] = useSessionQueryState("inventory:" + mode + ":pageSize", PAGE_SIZES[0])
  const [sortRules, setSortRules] = useSessionQueryState<InventorySortRule[]>("inventory:" + mode + ":sortRules", [])
  const [inventoryColumnWidths, setInventoryColumnWidths] = useState<Record<InventorySortKey, number>>(INVENTORY_TABLE_COLUMN_DEFAULT_WIDTHS)
  const [reloadToken, setReloadToken] = useState(0)
  const [inventoryDataRevision, setInventoryDataRevision] = useState(0)
  const [autoPriceNotice, setAutoPriceNotice] = useState("")
  const [referenceRevision, setReferenceRevision] = useState(0)
  const [items, setItems] = useState<InventoryRecord[]>([])
  const [total, setTotal] = useState(0)
  const [inventoryTotals, setInventoryTotals] = useState({
    current_page: { total_count: "0", amount: "0" },
    all: { total_count: "0", amount: "0" },
  })
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set())
  const [isSelectingAll, setIsSelectingAll] = useState(false)
  const [exportJobId, setExportJobId] = useSessionQueryState<string | null>(`inventory:${mode}:exportJob`, null)
  const [exportTitle, setExportTitle] = useSessionQueryState(`inventory:${mode}:exportTitle`, isPurchasePage ? "采购单导出" : "经营历程导出")
  const [exportJob, setExportJob] = useState<InventoryExportJob | null>(null)
  const [exportNotice, setExportNotice] = useExportNotice()
  const [downloadCenterOpen, setDownloadCenterOpen] = useState(false)
  const [exportActionError, setExportActionError] = useState("")
  const [isSubmittingExport, setIsSubmittingExport] = useState(false)
  const [isCancellingExport, setIsCancellingExport] = useState(false)
  const submitExportRef = useRef<{ cancelRequested: boolean } | null>(null)
  const cancellingJobRef = useRef<string | null>(null)
  const exportPollRef = useRef<{ jobId: string; abort: () => void } | null>(null)
  const exportUserId = user?.id
  const currentExportJob = exportJob?.id === exportJobId ? exportJob : null
  const isExporting = isSubmittingExport || isCancellingExport || Boolean(exportJobId && (!currentExportJob || ["queued", "running"].includes(currentExportJob.status)))

  useEffect(() => {
    if (!canExportPage || exportUserId === undefined || !exportJobId) return
    const jobId = exportJobId
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const stop = () => {
      clearTimeout(timer)
      controller.abort()
      if (exportPollRef.current?.abort === stop) exportPollRef.current = null
    }
    exportPollRef.current = { jobId, abort: stop }
    let interval = 1_000
    async function check() {
      try {
        const job = await getInventoryExportJob(jobId, controller.signal)
        if (controller.signal.aborted) return
        setExportJob(job)
        setExportNotice("")
        if (job.status === "cancelled") {
          setExportJobId(null)
          setExportNotice(EXPORT_CANCELLED_NOTICE)
          return
        }
        if (job.status === "ready" || job.status === "failed") return
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          setExportJobId(null)
          setExportNotice(getErrorMessage(error))
          return
        }
        setExportNotice("暂时连不上导出服务，正在重试…")
      }
      interval = Math.min(interval * 2, 10_000)
      timer = setTimeout(check, interval)
    }
    void check()
    return stop
  }, [canExportPage, exportUserId, exportJobId, setExportJobId, setExportNotice])
  const [isAllMatchingSelected, setIsAllMatchingSelected] = useState(false)
  const selectionRequestRef = useRef(0)
  const [batchDeleteIds, setBatchDeleteIds] = useState<number[]>([])
  const batchDeleteInFlightRef = useRef(false)
  const [deleteTarget, setDeleteTarget] = useState<InventoryRecord | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [isBatchDeleting, setIsBatchDeleting] = useState(false)
  const [recycleOpen, setRecycleOpen] = useState(false)
  const [recycleItems, setRecycleItems] = useState<InventoryRecord[]>([])
  const [recycleTotal, setRecycleTotal] = useState(0)
  const [recyclePage, setRecyclePage] = useState(1)
  const [isRecycleLoading, setIsRecycleLoading] = useState(false)
  const [isRestoringId, setIsRestoringId] = useState<number | null>(null)
  const [selectedRecycleIds, setSelectedRecycleIds] = useState<Set<number>>(() => new Set())
  const [isBatchRestoring, setIsBatchRestoring] = useState(false)
  const [recycleBatchDeleteOpen, setRecycleBatchDeleteOpen] = useState(false)
  const [isRecycleBatchDeleting, setIsRecycleBatchDeleting] = useState(false)
  const [messageOpen, setMessageOpen] = useState(false)
  const [messageContent, setMessageContent] = useState({ title: "", description: "" })

  const [formOpen, setFormOpen] = useState(false)
  const [formMode, setFormMode] = useState<"create" | "edit">("create")
  const [formData, setFormData] = useState<Record<string, string>>({ ...EMPTY_FORM })
  const [lastInventoryEntryDefaults, setLastInventoryEntryDefaults] = useState<InventoryEntryDefaults>(EMPTY_INVENTORY_ENTRY_DEFAULTS)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  const [costDialogOpen, setCostDialogOpen] = useState(false)
  const [costFormData, setCostFormData] = useState<Record<string, string>>({ ...EMPTY_COST_FORM })
  const [costDocumentNumbers, setCostDocumentNumbers] = useState<string[]>([])
  const [costDocumentOptions, setCostDocumentOptions] = useState<InventoryCostDocumentOption[]>([])
  const [costDocumentOptionsError, setCostDocumentOptionsError] = useState("")
  const [isCostDocumentOptionsLoading, setIsCostDocumentOptionsLoading] = useState(false)
  const [costError, setCostError] = useState("")
  const [isUpdatingCosts, setIsUpdatingCosts] = useState(false)

  const [detailDocumentId, setDetailDocumentId] = useState<number | null>(null)
  const [inventoryColumnOrder, setInventoryColumnOrder] = useState<InventoryTableColumnKey[]>(INVENTORY_TABLE_COLUMN_ORDER)
  const [draggedInventoryColumn, setDraggedInventoryColumn] = useState<InventoryTableColumnKey | null>(null)
  const [dragOverInventoryColumn, setDragOverInventoryColumn] = useState<InventoryTableColumnKey | null>(null)
  const draggedInventoryColumnRef = useRef<InventoryTableColumnKey | null>(null)
  const [recordCompletionStatus, setRecordCompletionStatus] = useSessionQueryState<CompletionStatus>("inventory:" + mode + ":recordCompletionStatus", "completed")
  const isPurchaseOrderTab = isPurchasePage
  const selectionFilters = useMemo(() => ({
    date_start: submittedFilters.date_start || undefined,
    date_end: submittedFilters.date_end || undefined,
    suppliers: submittedFilters.suppliers,
    brands: submittedFilters.brands,
    warehouses: isPurchaseOrderTab ? undefined : submittedFilters.warehouses,
    document_types: isPurchaseOrderTab ? undefined : submittedFilters.document_types,
    document_type: isPurchaseOrderTab ? PURCHASE_ORDER_DOCUMENT_TYPE : undefined,
    exclude_document_type: isPurchaseOrderTab ? undefined : PURCHASE_ORDER_DOCUMENT_TYPE,
    document_number: submittedFilters.document_number || undefined,
    summary: submittedFilters.summary || undefined,
    original_sku: isPurchaseOrderTab ? undefined : submittedFilters.original_sku || undefined,
    product_code: submittedFilters.product_code || undefined,
    purchase_colors: isPurchaseOrderTab && submittedFilters.product_code ? submittedFilters.purchase_colors : undefined,
    handler: submittedFilters.handler || undefined,
    completion_status: isPurchaseOrderTab ? undefined : recordCompletionStatus,
  }), [isPurchaseOrderTab, recordCompletionStatus, submittedFilters])
  const inventoryColumnOrderStorageKey = user ? getInventoryColumnOrderStorageKey(user.id) : null
  const inventoryColumnWidthsStorageKey = user ? getInventoryColumnWidthsStorageKey(user.id, isPurchasePage) : null

  useEffect(() => {
    setInventoryColumnOrder(INVENTORY_TABLE_COLUMN_ORDER)
    if (isPurchasePage || !inventoryColumnOrderStorageKey) return
    try {
      const storedOrder = window.localStorage.getItem(inventoryColumnOrderStorageKey)
      if (!storedOrder) return
      const parsedOrder: unknown = JSON.parse(storedOrder)
      if (!Array.isArray(parsedOrder)) return
      const normalizedOrder = parsedOrder.filter((value): value is InventoryTableColumnKey => (
        typeof value === "string" && INVENTORY_TABLE_COLUMN_ORDER.includes(value as InventoryTableColumnKey)
      ))
      if (!normalizedOrder.length || new Set(normalizedOrder).size !== normalizedOrder.length) return
      for (const columnKey of INVENTORY_TABLE_COLUMN_ORDER) {
        if (normalizedOrder.includes(columnKey)) continue
        const nextColumn = INVENTORY_TABLE_COLUMN_ORDER.slice(INVENTORY_TABLE_COLUMN_ORDER.indexOf(columnKey) + 1)
          .find((key) => normalizedOrder.includes(key))
        normalizedOrder.splice(nextColumn ? normalizedOrder.indexOf(nextColumn) : normalizedOrder.length, 0, columnKey)
      }
      setInventoryColumnOrder(normalizedOrder)
    } catch {
      // Ignore unavailable or malformed browser storage.
    }
  }, [inventoryColumnOrderStorageKey, isPurchasePage])

  useEffect(() => {
    setInventoryColumnWidths({ ...INVENTORY_TABLE_COLUMN_DEFAULT_WIDTHS })
    if (!inventoryColumnWidthsStorageKey) return
    try {
      const storedWidths = window.localStorage.getItem(inventoryColumnWidthsStorageKey)
      if (!storedWidths) return
      const parsedWidths: unknown = JSON.parse(storedWidths)
      if (!parsedWidths || typeof parsedWidths !== "object" || Array.isArray(parsedWidths)) return
      const normalizedWidths = { ...INVENTORY_TABLE_COLUMN_DEFAULT_WIDTHS }
      for (const key of Object.keys(INVENTORY_TABLE_COLUMN_DEFAULT_WIDTHS) as InventorySortKey[]) {
        const value = Number((parsedWidths as Record<string, unknown>)[key])
        if (Number.isFinite(value)) {
          normalizedWidths[key] = Math.min(640, Math.max(INVENTORY_COLUMN_MIN_WIDTHS[key], value))
        }
      }
      setInventoryColumnWidths(normalizedWidths)
    } catch {
      // Ignore unavailable or malformed browser storage.
    }
  }, [inventoryColumnWidthsStorageKey])

  const handleInventoryColumnDragStart = (event: DragEvent<HTMLElement>, columnKey: InventoryTableColumnKey) => {
    event.dataTransfer.effectAllowed = "move"
    event.dataTransfer.setData("text/plain", columnKey)
    draggedInventoryColumnRef.current = columnKey
    setDraggedInventoryColumn(columnKey)
  }

  const handleInventoryColumnDragOver = (event: DragEvent<HTMLElement>, columnKey: InventoryTableColumnKey) => {
    const sourceColumnKey = draggedInventoryColumnRef.current
    if (!sourceColumnKey || sourceColumnKey === columnKey) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    setDragOverInventoryColumn((current) => current === columnKey ? current : columnKey)
  }

  const handleInventoryColumnDrop = (event: DragEvent<HTMLElement>, targetColumnKey: InventoryTableColumnKey) => {
    event.preventDefault()
    const sourceColumnKey = draggedInventoryColumnRef.current || event.dataTransfer.getData("text/plain") as InventoryTableColumnKey
    if (!sourceColumnKey || sourceColumnKey === targetColumnKey) {
      draggedInventoryColumnRef.current = null
      setDraggedInventoryColumn(null)
      setDragOverInventoryColumn(null)
      return
    }
    setInventoryColumnOrder((currentOrder) => {
      const sourceIndex = currentOrder.indexOf(sourceColumnKey)
      const targetIndex = currentOrder.indexOf(targetColumnKey)
      if (sourceIndex === -1 || targetIndex === -1) return currentOrder
      const nextOrder = [...currentOrder]
      nextOrder.splice(sourceIndex, 1)
      nextOrder.splice(targetIndex - (sourceIndex < targetIndex ? 1 : 0), 0, sourceColumnKey)
      if (inventoryColumnOrderStorageKey) {
        try {
          window.localStorage.setItem(inventoryColumnOrderStorageKey, JSON.stringify(nextOrder))
        } catch {
          // Keep the current session order when browser storage is unavailable.
        }
      }
      return nextOrder
    })
    draggedInventoryColumnRef.current = null
    setDraggedInventoryColumn(null)
    setDragOverInventoryColumn(null)
  }

  const handleInventoryColumnDragEnd = () => {
    draggedInventoryColumnRef.current = null
    setDraggedInventoryColumn(null)
    setDragOverInventoryColumn(null)
  }

  const handleInventoryColumnResizeStart = (event: React.MouseEvent<HTMLSpanElement>, columnKey: InventorySortKey) => {
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidth = inventoryColumnWidths[columnKey] || INVENTORY_TABLE_COLUMN_DEFAULT_WIDTHS[columnKey]
    let latestWidth = startWidth
    const handleMouseMove = (moveEvent: MouseEvent) => {
      const nextWidth = Math.min(
        640,
        Math.max(
          INVENTORY_COLUMN_MIN_WIDTHS[columnKey],
          startWidth + moveEvent.clientX - startX,
        ),
      )
      latestWidth = nextWidth
      setInventoryColumnWidths((current) => current[columnKey] === nextWidth ? current : { ...current, [columnKey]: nextWidth })
    }
    const handleMouseUp = () => {
      document.removeEventListener("mousemove", handleMouseMove)
      document.removeEventListener("mouseup", handleMouseUp)
      setInventoryColumnWidths((current) => {
        const nextWidths = current[columnKey] === latestWidth ? current : { ...current, [columnKey]: latestWidth }
        try {
          if (inventoryColumnWidthsStorageKey) {
            window.localStorage.setItem(inventoryColumnWidthsStorageKey, JSON.stringify(nextWidths))
          }
        } catch {
          // Keep the current session widths when browser storage is unavailable.
        }
        return nextWidths
      })
    }
    document.addEventListener("mousemove", handleMouseMove)
    document.addEventListener("mouseup", handleMouseUp)
  }

  const handleResetInventoryColumnWidths = () => {
    const defaultWidths = { ...INVENTORY_TABLE_COLUMN_DEFAULT_WIDTHS }
    setInventoryColumnWidths(defaultWidths)
    try {
      if (inventoryColumnWidthsStorageKey) {
        window.localStorage.removeItem(inventoryColumnWidthsStorageKey)
      }
    } catch {
      // Keep the default widths in the current session when browser storage is unavailable.
    }
  }

  const [isImporting, setIsImporting] = useState(false)
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [importMode, setImportMode] = useState<"existing" | "template">("existing")
  const [templateBrand, setTemplateBrand] = useState("")
  const [templatePreview, setTemplatePreview] = useState<InventoryTemplatePreview | null>(null)
  const [templateDecisions, setTemplateDecisions] = useState<Record<string, { action: "overwrite" | "new" | "skip"; new_summary?: string }>>({})
  const [purchasePreview, setPurchasePreview] = useState<PurchaseImportPreview | null>(null)
  const [purchaseDecisions, setPurchaseDecisions] = useState<Record<string, { action: "overwrite" | "new" | "skip"; new_summary?: string }>>({})
  const [importFormData, setImportFormData] = useState<Record<string, string>>({ ...EMPTY_IMPORT_FORM })
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importError, setImportErrorMessage] = useState("")
  const [importValidation, setImportValidation] = useState<ProductImportValidation | null>(null)
  const setImportError = useCallback((message: string, validation: ProductImportValidation | null = null) => {
    setImportErrorMessage(message)
    setImportValidation(validation)
  }, [])
  const [importTaskId, setImportTaskId] = useState("")
  const [importTaskNotice, setImportTaskNotice] = useState<InventoryImportTaskNotice | null>(null)
  const [isImportTaskChecking, setIsImportTaskChecking] = useState(false)
  const checkImportTaskRef = useRef<(() => void) | null>(null)
  const resolveImportTaskRef = useRef<(() => void) | null>(null)
  const importTaskStorageKey = (isPurchasePage ? "purchase-import-task:" : "inventory-import-task:") + (user?.id ?? "anonymous")
  useEffect(() => {
    setPurchasePreview(null)
    setPurchaseDecisions({})
  }, [importFormData])
  const [requirementsDialogOpen, setRequirementsDialogOpen] = useState(false)
  const [requirementDrafts, setRequirementDrafts] = useState<Record<string, string>>({})
  const [selectedRequirementBrand, setSelectedRequirementBrand] = useState<PurchaseOrderRequirementBrand>("cbanner_mens")
  const [requirementsError, setRequirementsError] = useState("")
  const [isRequirementsLoading, setIsRequirementsLoading] = useState(false)
  const [isSavingRequirement, setIsSavingRequirement] = useState(false)
  const [operationLogOpen, setOperationLogOpen] = useState(false)

  useEffect(() => {
    if (!costDialogOpen || !costFormData.date_start || !costFormData.date_end) return
    let cancelled = false
    async function loadCostDocumentOptions() {
      setIsCostDocumentOptionsLoading(true)
      setCostDocumentOptionsError("")
      try {
        const response = await listInventoryCostDocumentOptions({
          date_start: costFormData.date_start,
          date_end: costFormData.date_end,
          document_type: costFormData.document_type || undefined,
        })
        if (cancelled) return
        setCostDocumentOptions(response.items)
        const availableNumbers = new Set(response.items.map((item) => item.document_number))
        setCostDocumentNumbers((current) => current.filter((number) => availableNumbers.has(number)))
      } catch (e) {
        if (cancelled) return
        setCostDocumentOptions([])
        setCostDocumentNumbers([])
        setCostDocumentOptionsError(getErrorMessage(e))
      } finally {
        if (!cancelled) setIsCostDocumentOptionsLoading(false)
      }
    }
    void loadCostDocumentOptions()
    return () => { cancelled = true }
  }, [costDialogOpen, costFormData.date_end, costFormData.date_start, costFormData.document_type])

  const costDocumentNumberOptions = useMemo(() => costDocumentOptions.map((item) => ({
    value: item.document_number,
    label: `${item.document_number} · ${item.document_type || "未知类型"} · ${item.date || "无日期"}`,
    keywords: [item.supplier, item.warehouse].filter(Boolean).join(" "),
  })), [costDocumentOptions])

  useCrossTabRefresh(["inventory"], () => setInventoryDataRevision((value) => value + 1),
    formOpen || importDialogOpen || costDialogOpen || detailDocumentId !== null || detailOverlayOpen
    || isSaving || isDeleting || isBatchDeleting || deleteTarget !== null || batchDeleteOpen)
  useCrossTabRefresh(["reference-data"], () => setReferenceRevision((value) => value + 1),
    formOpen || importDialogOpen || costDialogOpen)

  useEffect(() => {
    if (!canAutoFillPrices || recordCompletionStatus !== "incomplete") {
      setAutoPriceNotice("")
      return
    }
    let active = true
    void autoFillInventoryPurchasePrices().then((result) => {
      if (!active) return
      if (result.updated_details > 0) {
        setInventoryDataRevision((value) => value + 1)
        setAutoPriceNotice(`已为 ${result.updated_documents} 张单据补齐 ${result.updated_details} 条明细单价。`
          + (result.skipped_documents ? `另有 ${result.skipped_documents} 张单据的金额超出范围。` : ""))
      } else if (result.skipped_documents > 0) {
        setAutoPriceNotice(`有 ${result.skipped_documents} 张单据的金额超出范围，暂未补价。`)
      } else {
        setAutoPriceNotice("")
      }
    }).catch(() => {
      if (active) setAutoPriceNotice("自动补价暂未完成，刷新列表可重试。")
    })
    return () => { active = false }
  }, [canAutoFillPrices, recordCompletionStatus, reloadToken, refreshRevision])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    async function load() {
      setIsLoading(true)
      setError(null)
      try {
        const response = await listInventory({
          ...selectionFilters,
          signal: controller.signal,
          purchaseDetailMode: isPurchaseOrderTab && submittedFilters.product_code
            ? purchaseDetailView
            : undefined,
          sortRules: sortRules.length > 0 ? sortRules : undefined,
          page,
          pageSize,
        })
        if (cancelled) return
        if (selectionFilters.completion_status === "incomplete" && page > Math.max(1, Math.ceil(response.total / pageSize))) {
          setPage(Math.max(1, Math.ceil(response.total / pageSize)))
        }
        setItems(response.items)
        setPurchaseColorOptions(response.purchase_color_options ?? [])
        setTotal(response.total)
        setInventoryTotals(response.totals ?? {
          current_page: { total_count: "0", amount: "0" },
          all: { total_count: "0", amount: "0" },
        })
      } catch (e) {
        if (cancelled) return
        setItems([])
        setPurchaseColorOptions([])
        setTotal(0)
        setInventoryTotals({
          current_page: { total_count: "0", amount: "0" },
          all: { total_count: "0", amount: "0" },
        })
        setError(getErrorMessage(e))
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }
    void load()
    return () => { cancelled = true; controller.abort() }
  }, [inventoryDataRevision, isPurchaseOrderTab, page, pageSize, purchaseDetailView, reloadToken, refreshRevision, selectionFilters, setPage, sortRules, submittedFilters.product_code])

  useEffect(() => {
    let cancelled = false
    // Start the list first; publish each option source without waiting for
    // slower sources so every filter does not share one loading bottleneck.
    async function loadOption<T>(load: () => Promise<{ items: T[] }>, apply: (items: T[]) => void) {
      try {
        const response = await load()
        if (!cancelled) apply(response.items)
      } catch { /* keep other option sources available */ }
    }
    void Promise.all([
      loadOption(listSuppliers, setSupplierOptions),
      loadOption(listWarehouseBrands, setWarehouseBrandOptions),
      loadOption(listWarehouses, setWarehouseOptions),
      loadOption(listGeneralCustomerBrands, setCustomerBrandOptions),
      loadOption(listGeneralCustomerShops, setCustomerShopOptions),
      loadOption(listGeneralCustomerUnits, setCustomerUnitOptions),
      loadOption(listInventoryAccountSubjects, setAccountSubjectOptions),
      loadOption(listInventoryBrands, setInventoryBrandOptions),
    ])
    return () => { cancelled = true }
  }, [referenceRevision])

  useEffect(() => {
    selectionRequestRef.current += 1
    setSelectedIds(new Set())
    setIsAllMatchingSelected(false)
    setIsSelectingAll(false)
    setBatchDeleteOpen(false)
    return () => { selectionRequestRef.current += 1 }
  }, [selectionFilters])

  const showMessage = useCallback((title: string, description: string) => {
    setMessageContent({ title, description })
    setMessageOpen(true)
  }, [])

  const clearSearch = useCallback(() => {
    setSearchDateStart("")
    setSearchDateEnd("")
    setSearchBrands([])
    setSearchSuppliers([])
    setSearchWarehouses([])
    setSearchDocumentTypes([])
    setSearchDocumentNumber("")
    setSearchSummary("")
    setSearchOriginalSku("")
    setSearchProductCode("")
    setSearchHandler("")
    setPage(1)
    setSubmittedFilters(isPurchaseOrderTab ? { document_type: PURCHASE_ORDER_DOCUMENT_TYPE } : {})
  }, [isPurchaseOrderTab, setPage, setSearchBrands, setSearchDateEnd, setSearchDateStart,
    setSearchDocumentNumber, setSearchDocumentTypes, setSearchHandler, setSearchOriginalSku,
    setSearchProductCode, setSearchSummary, setSearchSuppliers, setSearchWarehouses, setSubmittedFilters])

  const refreshAfterImport = useCallback(() => {
    clearSearch()
    setSortRules([])
    setSelectedIds(new Set())
    setIsAllMatchingSelected(false)
    setReloadToken((token) => token + 1)
  }, [clearSearch, setSortRules])

  const applyImportTaskResult = useCallback(
    (task: InventoryImportTask) => {
      if (task.status === "queued" || task.status === "running") {
        setIsImporting(true)
        setImportTaskNotice({ phase: task.status, filename: task.filename })
        return false
      }
      if (
        task.status !== "failed" &&
        (task.status !== "succeeded" || (!task.result && !task.preview))
      ) {
        throw new Error("导入结果尚未确认")
      }
      try {
        window.sessionStorage.removeItem(importTaskStorageKey)
      } catch {}
      setImportTaskId("")
      setImportTaskNotice(null)
      setIsImporting(false)
      if (task.status === "succeeded" && task.preview) {
        setPurchasePreview(task.preview)
        setPurchaseDecisions({})
        setImportError("")
        setImportDialogOpen(true)
        return true
      }
      setTemplatePreview(null)
      setPurchasePreview(null)
      setPurchaseDecisions({})
      if (task.status === "succeeded" && task.result) {
        refreshAfterImport()
        showMessage("导入完成", task.result.message)
        setImportDialogOpen(false)
        setImportFile(null)
        setImportError("")
      } else {
        setReloadToken((token) => token + 1)
        setImportError((task.error || "本批次导入失败") + (task.validation ? "" : " 请重新预检查后再导入；当前不支持从中断位置继续。"), task.validation)
        setImportDialogOpen(true)
      }
      return true
    },
    [importTaskStorageKey, refreshAfterImport, showMessage, setImportDialogOpen, setImportError]
  )

  useEffect(() => {
    const restore = setTimeout(() => {
      let pending = ""
      try {
        pending = window.sessionStorage.getItem(importTaskStorageKey) || ""
      } catch {}
      if (/^[a-f0-9]{32}$/.test(pending)) {
        setImportTaskId(pending)
        setImportMode(isPurchasePage ? "existing" : "template")
        setIsImporting(true)
        setImportTaskNotice({ phase: "restoring" })
        setImportDialogOpen(true)
      }
    }, 0)
    return () => clearTimeout(restore)
  }, [importTaskStorageKey, isPurchasePage, setImportDialogOpen])

  useEffect(() => {
    if (!importTaskId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = Date.now()
    let refreshedAfterDisconnect = false
    let checking = false
    const poll = async (resolveMissing = false) => {
      if (checking || controller.signal.aborted) return
      checking = true
      setIsImportTaskChecking(true)
      try {
        if (resolveMissing) {
          const resolution = await resolveMissingImportTask(importTaskId, isPurchasePage ? "purchase" : "inventory", controller.signal)
          if (controller.signal.aborted) return
          if (resolution.task.task_id !== importTaskId) throw new Error("服务器返回的批次编号不一致，请联系管理员核对。")
          if (resolution.closed && resolution.task.status === "failed") {
            try { window.sessionStorage.removeItem(importTaskStorageKey) } catch {}
            setImportTaskId("")
            setImportTaskNotice(null)
            setIsImporting(false)
            setTemplatePreview(null)
            setTemplateDecisions({})
            setPurchasePreview(null)
            setPurchaseDecisions({})
            setImportError("服务器确认未接收此批次，旧批次已关闭。请选择或核对 Excel 文件后重新预检查。")
            setImportDialogOpen(true)
            return
          }
          if (applyImportTaskResult(resolution.task)) return
        } else {
          const task = await (isPurchasePage ? getPurchaseImportTask : getInventoryTemplateTask)(
            importTaskId,
            controller.signal
          )
          if (controller.signal.aborted || applyImportTaskResult(task)) return
        }
      } catch (error) {
        if (controller.signal.aborted) return
        if (resolveMissing) {
          showMessage("暂时无法恢复导入", getErrorMessage(error) + " 旧批次仍保留，请稍后核验或联系管理员。")
        } else {
          setImportTaskNotice((notice) => ({
            ...notice,
            phase: error instanceof ApiError && error.status === 404 ? "not-found" : "disconnected",
          }))
        }
        if (!refreshedAfterDisconnect && Date.now() - started >= 120_000) {
          refreshedAfterDisconnect = true
          setIsImporting(false)
          setReloadToken((token) => token + 1)
        }
      } finally {
        checking = false
        if (!controller.signal.aborted) setIsImportTaskChecking(false)
      }
      timer = setTimeout(() => void poll(), 3000)
    }
    const check = () => {
      if (checking || controller.signal.aborted) return
      if (timer) clearTimeout(timer)
      void poll()
    }
    const resolveMissing = () => {
      if (checking || controller.signal.aborted) return
      if (timer) clearTimeout(timer)
      void poll(true)
    }
    checkImportTaskRef.current = check
    resolveImportTaskRef.current = resolveMissing
    window.addEventListener("online", check)
    timer = setTimeout(poll, 0)
    return () => {
      controller.abort()
      if (timer) clearTimeout(timer)
      window.removeEventListener("online", check)
      if (checkImportTaskRef.current === check) checkImportTaskRef.current = null
      if (resolveImportTaskRef.current === resolveMissing) resolveImportTaskRef.current = null
    }
  }, [importTaskId, importTaskStorageKey, isPurchasePage, applyImportTaskResult, setImportDialogOpen, setImportError, showMessage])

  const handleTableSort = (columnKey: InventorySortKey, append: boolean) => {
    setPage(1)
    setSortRules((currentRules) => {
      const currentRule = currentRules.find((rule) => rule.key === columnKey)
      if (!append) {
        if (!currentRule || currentRules.length !== 1) {
          return [{ key: columnKey, direction: "desc" }]
        }
        return currentRule.direction === "desc"
          ? [{ key: columnKey, direction: "asc" }]
          : []
      }
      if (!currentRule) return [...currentRules, { key: columnKey, direction: "desc" }]
      if (currentRule.direction === "desc") {
        return currentRules.map((rule) => rule.key === columnKey ? { ...rule, direction: "asc" } : rule)
      }
      return currentRules.filter((rule) => rule.key !== columnKey)
    })
  }

  const getSortRule = (columnKey: InventorySortKey) => {
    const index = sortRules.findIndex((rule) => rule.key === columnKey)
    return index === -1 ? undefined : { ...sortRules[index], index: index + 1, total: sortRules.length }
  }

  const getColumnAriaSort = (columnKey: InventorySortKey) => {
    const primaryRule = sortRules[0]
    if (primaryRule?.key !== columnKey) return undefined
    return primaryRule.direction === "asc" ? "ascending" : "descending"
  }

  const openRequirementDialog = async () => {
    setRequirementsDialogOpen(true)
    setRequirementsError("")
    setRequirementDrafts({})
    setIsRequirementsLoading(true)
    try {
      const response = await listPurchaseOrderRequirements()
      const drafts: Record<string, string> = {}
      for (const item of response.items) {
        drafts[item.brand] = item.content ?? ""
      }
      for (const option of PURCHASE_REQUIREMENT_BRAND_OPTIONS) {
        if (drafts[option.value] === undefined) drafts[option.value] = ""
      }
      setRequirementDrafts(drafts)
      if (!response.items.some((item) => item.brand === selectedRequirementBrand)) {
        setSelectedRequirementBrand("cbanner_mens")
      }
    } catch (e) {
      setRequirementDrafts({})
      setRequirementsError(getErrorMessage(e))
    } finally {
      setIsRequirementsLoading(false)
    }
  }

  const handleRequirementBrandChange = (value: string) => {
    const option = PURCHASE_REQUIREMENT_BRAND_OPTIONS.find((item) => item.value === value)
    if (option) setSelectedRequirementBrand(option.value)
  }

  const handleSavePurchaseRequirement = async () => {
    setRequirementsError("")
    setIsSavingRequirement(true)
    try {
      const result = await updatePurchaseOrderRequirement(
        selectedRequirementBrand,
        requirementDrafts[selectedRequirementBrand] ?? "",
      )
      setRequirementDrafts((prev) => ({ ...prev, [result.item.brand]: result.item.content ?? "" }))
      showMessage("保存成功", "订单要求已更新")
    } catch (e) {
      setRequirementsError(getErrorMessage(e))
    } finally {
      setIsSavingRequirement(false)
    }
  }

  const loadRecycleBin = useCallback(async () => {
    setIsRecycleLoading(true)
    try {
      const response = await listInventoryRecycleBin({
        page: recyclePage,
        pageSize: 10,
        document_type: isPurchasePage ? PURCHASE_ORDER_DOCUMENT_TYPE : undefined,
        exclude_document_type: isPurchasePage ? undefined : PURCHASE_ORDER_DOCUMENT_TYPE,
      })
      setRecycleItems(response.items)
      setRecycleTotal(response.total)
    } catch (e) {
      setRecycleItems([])
      setRecycleTotal(0)
      showMessage("回收站加载失败", getErrorMessage(e))
    } finally {
      setIsRecycleLoading(false)
    }
  }, [isPurchasePage, recyclePage, showMessage])

  useEffect(() => {
    if (recycleOpen) void loadRecycleBin()
  }, [loadRecycleBin, recycleOpen])

  useEffect(() => {
    setSelectedRecycleIds(new Set())
  }, [recyclePage, recycleOpen])

  useEffect(() => {
    setRecyclePage(1)
    setSelectedRecycleIds(new Set())
    setRecycleItems([])
    setRecycleTotal(0)
  }, [isPurchasePage])

  const openCreate = () => {
    setFormMode("create")
    setFormData({
      ...EMPTY_FORM,
      date: isPurchasePage ? todayInputValue() : (lastInventoryEntryDefaults.date || todayInputValue()),
      document_type: isPurchasePage ? PURCHASE_ORDER_DOCUMENT_TYPE : lastInventoryEntryDefaults.document_type,
      warehouse: isPurchasePage ? "" : lastInventoryEntryDefaults.warehouse,
      handler: isPurchasePage ? "" : (accountHandler || lastInventoryEntryDefaults.handler),
    })
    setEditingId(null)
    void listInventoryAccountSubjects()
      .then((response) => setAccountSubjectOptions(response.items))
      .catch(() => undefined)
    setFormOpen(true)
  }

  const openImportDialog = () => {
    if (importTaskId) {
      setImportDialogOpen(true)
      return
    }
    setImportError("")
    setImportFile(null)
    setImportMode("existing")
    setTemplatePreview(null)
    setTemplateDecisions({})
    setPurchasePreview(null)
    setPurchaseDecisions({})
    setImportFormData((prev) => ({
      ...EMPTY_IMPORT_FORM,
      date: isPurchasePage ? todayInputValue() : (lastInventoryEntryDefaults.date || todayInputValue()),
      document_type: isPurchasePage ? PURCHASE_ORDER_DOCUMENT_TYPE : lastInventoryEntryDefaults.document_type,
      warehouse: isPurchasePage ? "" : lastInventoryEntryDefaults.warehouse,
      handler: isPurchasePage ? "" : (accountHandler || prev.handler || lastInventoryEntryDefaults.handler),
    }))
    setImportDialogOpen(true)
  }

  const handleImportFileSelection = (file: File | null) => {
    if (isImporting || importTaskId) return
    setImportError("")
    setTemplatePreview(null)
    setTemplateDecisions({})
    setPurchasePreview(null)
    setPurchaseDecisions({})
    if (!file) {
      setImportFile(null)
      return
    }
    const extension = file.name.includes(".") ? "." + file.name.split(".").pop()?.toLowerCase() : ""
    if (![".xlsx", ".xls", ".xlsm"].includes(extension)) {
      setImportFile(null)
      setImportError("仅支持 .xlsx、.xls 或 .xlsm 格式的 Excel 文件")
      return
    }
    if (file.size > INVENTORY_IMPORT_MAX_FILE_BYTES) {
      setImportFile(null)
      setImportError("导入文件不能超过 100MB，请拆分 Excel 后重试")
      return
    }
    setImportFile(file)
  }

  const changeImportMode = (mode: "existing" | "template") => {
    if (isImporting || importTaskId || mode === importMode) return
    setImportMode(mode)
    setImportError("")
    setTemplatePreview(null)
    setTemplateDecisions({})
    setPurchasePreview(null)
    setPurchaseDecisions({})
    setImportFile(null)
  }

  const openEdit = (item: InventoryRecord) => {
    setFormMode("edit")
    setEditingId(item.id)
    setFormData({
      date: item.date || "",
      supplier: item.supplier || "",
      warehouse: item.warehouse || "",
      document_type: item.document_type || "",
      delivery_date: typeof item.extra_fields?.delivery_date === "string" ? item.extra_fields.delivery_date : "",
      handler: item.document_type === PURCHASE_ORDER_DOCUMENT_TYPE ? (item.handler || "") : (accountHandler || item.handler || ""),
      summary: item.summary || "",
      additional_note: item.additional_note || "",
    })
    setFormOpen(true)
  }

  const handleSave = async () => {
    const shouldCreateAccountingDetail = formMode === "create" && ACCOUNTING_DOCUMENT_TYPE_SET.has(formData.document_type || "")
    if (shouldCreateAccountingDetail && (!formData.detail_subject?.trim() || !formData.detail_amount?.trim())) {
      showMessage("保存失败", "请填写费用项目名/科目和金额")
      return
    }
    setIsSaving(true)
    try {
      const { detail_subject, detail_amount, detail_remark, delivery_date, ...recordFormData } = formData
      if (formData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE && !delivery_date) {
        showMessage("保存失败", "请选择交货日期")
        setIsSaving(false)
        return
      }
      const payload = {
        ...recordFormData,
        extra_fields: formData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE && delivery_date ? { delivery_date } : undefined,
        warehouse: ACCOUNTING_DOCUMENT_TYPE_SET.has(formData.document_type || "") ? "" : formData.warehouse,
      }
      if (formMode === "create") {
        const result = await createInventoryRecord(payload)
        if (shouldCreateAccountingDetail) {
          await createDetail(result.item.id, {
            product_code: "",
            product_name: detail_subject,
            amount: detail_amount,
            remark: detail_remark,
          })
        }
        if (result.appended) {
          showMessage("已追加到现有单据", result.message)
        }
      } else if (editingId !== null) {
        const { item: updated } = await updateInventoryRecord(editingId, payload)
        if (isPurchasePage) {
          updateDetail(updated.id, updated.document_number, updated.summary)
          // Keep the visible purchase rows in place until the user requests a
          // new list. Requerying here would move edits under summary/time sorts.
          setItems((current) => current.map((item) => {
            if (item.id !== updated.id) return item
            if (!item.purchase_detail_mode) return { ...item, ...updated }
            // Product/size rows share the header, but their amounts and other
            // detail values must not be replaced with document-level totals.
            return {
              ...item,
              document_number: updated.document_number,
              date: updated.date,
              supplier: updated.supplier,
              warehouse: updated.warehouse,
              document_type: updated.document_type,
              handler: updated.handler,
              summary: updated.summary,
              additional_note: updated.additional_note,
              extra_fields: updated.extra_fields,
              updated_at: updated.updated_at,
            }
          }))
        }
      }
      if (!isPurchasePage && formMode === "create") {
        setLastInventoryEntryDefaults({
          date: formData.date || todayInputValue(),
          document_type: formData.document_type || "",
          warehouse: formData.warehouse || "",
          handler: formData.handler || "",
        })
      }
      setFormOpen(false)
      if (!isPurchasePage || formMode === "create") setReloadToken((t) => t + 1)
    } catch (e) {
      showMessage("保存失败", getErrorMessage(e))
    } finally {
      setIsSaving(false)
    }
  }

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return
    setIsDeleting(true)
    try {
      const result = await deleteInventoryRecord(deleteTarget.id)
      setSelectedIds((prev) => { const next = new Set(prev); next.delete(deleteTarget.id); return next })
      setReloadToken((t) => t + 1)
      showMessage("已移入回收站", result.message)
    } catch (e) {
      showMessage("删除失败", getErrorMessage(e))
    } finally {
      setIsDeleting(false)
      setDeleteTarget(null)
    }
  }

  const handleBatchDeleteConfirm = async () => {
    if (batchDeleteInFlightRef.current || batchDeleteIds.length === 0) return
    batchDeleteInFlightRef.current = true
    setIsBatchDeleting(true)
    try {
      const result = await batchDeleteInventory(batchDeleteIds)
      setSelectedIds(new Set())
      setIsAllMatchingSelected(false)
      setPage(1)
      setReloadToken((t) => t + 1)
      showMessage("已移入回收站", result.message)
    } catch (e) {
      showMessage("批量删除失败", getErrorMessage(e))
    } finally {
      batchDeleteInFlightRef.current = false
      setIsBatchDeleting(false)
      setBatchDeleteOpen(false)
    }
  }

  const handleRestoreRecord = async (recordId: number) => {
    setIsRestoringId(recordId)
    try {
      const result = await restoreInventoryRecord(recordId)
      setSelectedRecycleIds((prev) => {
        const next = new Set(prev)
        next.delete(recordId)
        return next
      })
      showMessage("恢复成功", result.message)
      await loadRecycleBin()
      setReloadToken((t) => t + 1)
    } catch (e) {
      showMessage("恢复失败", getErrorMessage(e))
    } finally {
      setIsRestoringId(null)
    }
  }

  const handleToggleRecycleSelect = (id: number) => {
    setSelectedRecycleIds((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  const handleToggleRecycleSelectAll = () => {
    setSelectedRecycleIds((prev) => {
      const allSelected = recycleItems.length > 0 && recycleItems.every((item) => prev.has(item.id))
      const next = new Set(prev)
      for (const item of recycleItems) allSelected ? next.delete(item.id) : next.add(item.id)
      return next
    })
  }

  const handleBatchRestore = async () => {
    const ids = Array.from(selectedRecycleIds)
    if (ids.length === 0) return
    setIsBatchRestoring(true)
    try {
      const result = await batchRestoreInventory(ids)
      setSelectedRecycleIds(new Set())
      showMessage("批量恢复完成", result.message)
      await loadRecycleBin()
      setReloadToken((t) => t + 1)
    } catch (e) {
      showMessage("批量恢复失败", getErrorMessage(e))
    } finally {
      setIsBatchRestoring(false)
    }
  }

  const handleRecycleBatchDeleteConfirm = async () => {
    const ids = Array.from(selectedRecycleIds)
    if (ids.length === 0) {
      setRecycleBatchDeleteOpen(false)
      return
    }
    setIsRecycleBatchDeleting(true)
    try {
      const result = await batchPermanentlyDeleteInventory(ids)
      setSelectedRecycleIds(new Set())
      showMessage("批量删除完成", result.message)
      await loadRecycleBin()
      setReloadToken((t) => t + 1)
    } catch (e) {
      showMessage("批量删除失败", getErrorMessage(e))
    } finally {
      setIsRecycleBatchDeleting(false)
      setRecycleBatchDeleteOpen(false)
    }
  }

  const handleToggleSelect = (id: number) => {
    setIsAllMatchingSelected(false)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  const handleToggleSelectAll = () => {
    setIsAllMatchingSelected(false)
    setSelectedIds((prev) => {
      const allSelected = items.every((item) => prev.has(item.id))
      const next = new Set(prev)
      for (const item of items) allSelected ? next.delete(item.id) : next.add(item.id)
      return next
    })
  }

  const handleSelectAllMatching = async () => {
    const requestId = ++selectionRequestRef.current
    setIsSelectingAll(true)
    try {
      const result = await listInventorySelectionIds(selectionFilters)
      if (requestId !== selectionRequestRef.current) return
      setSelectedIds(new Set(result.ids))
      setIsAllMatchingSelected(true)
    } catch (error) {
      if (requestId === selectionRequestRef.current) showMessage("全选失败", getErrorMessage(error))
    } finally {
      if (requestId === selectionRequestRef.current) setIsSelectingAll(false)
    }
  }

  const clearSelection = () => {
    selectionRequestRef.current += 1
    setSelectedIds(new Set())
    setIsAllMatchingSelected(false)
    setIsSelectingAll(false)
  }

  const handleImport = async () => {
    if (importTaskId || isImporting) return
    setImportError("")
    if (!importFile) {
      setImportError("请选择 Excel 文件")
      return
    }
    if (!importFormData.document_type) {
      setImportError("请选择单据类型")
      return
    }
    const isWholesaleImport = WHOLESALE_DOCUMENT_TYPES.has(importFormData.document_type)
    const isTransferImport = TRANSFER_DOCUMENT_TYPES.has(importFormData.document_type)
    const isStockAdjustmentImport = STOCK_ADJUSTMENT_DOCUMENT_TYPES.has(importFormData.document_type)
    const canReadDocumentFieldsFromExcel = isPurchaseOrderTab && importFormData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE
    if (!canReadDocumentFieldsFromExcel && ((!isStockAdjustmentImport && !importFormData.supplier) || !importFormData.warehouse || !importFormData.handler || !importFormData.summary)) {
      const requiredFields = isTransferImport ? "出货仓库、入货仓库" : isWholesaleImport ? "收货客户、发货仓库" : "供货单位、收货仓库"
      setImportError(`请填写${isStockAdjustmentImport ? "仓库" : requiredFields}、经手人和摘要`)
      return
    }
    if (!canReadDocumentFieldsFromExcel && importFormData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE && !importFormData.delivery_date) {
      setImportError("请选择交货日期")
      return
    }
    const payload = {
      file: importFile,
      date: importFormData.date,
      delivery_date: importFormData.delivery_date,
      supplier: importFormData.supplier,
      warehouse: importFormData.warehouse,
      document_type: importFormData.document_type,
      handler: importFormData.handler,
      summary: importFormData.summary,
      brand: isPurchasePage ? undefined : inferImportBrand(importFormData.document_type, importFormData.supplier, supplierOptions),
    }
    if (purchasePreview) {
      for (const conflict of purchasePreview.conflicts) {
        const decision = purchaseDecisions[conflict.key]
        if (!decision?.action) {
          setImportError(`请为 ${conflict.date} 的单据（摘要：${conflict.summary}）选择覆盖、新增或取消该单据`)
          return
        }
        if (decision.action === "overwrite" && !conflict.can_merge) {
          setImportError(`摘要 ${conflict.summary} 没有相同日期、类型、往来单位及仓库的单据，不能覆盖`)
          return
        }
        if (decision.action === "new" && (!decision.new_summary?.trim() || decision.new_summary.trim() === conflict.summary)) {
          setImportError(`摘要 ${conflict.summary} 新建时必须填写不同的摘要`)
          return
        }
      }
    }
    setIsImporting(true)
    if (isPurchasePage) {
      const taskId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, "0")).join("")
      setImportTaskNotice({ phase: "submitting", filename: importFile.name })
      try { window.sessionStorage.setItem(importTaskStorageKey, taskId) } catch {}
      try {
        const task = await submitPurchaseImportTask({
          ...payload, taskId, preview: !purchasePreview, decisions: purchaseDecisions,
        })
        setImportTaskId(taskId)
        applyImportTaskResult(task)
      } catch (error) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408) {
          try { window.sessionStorage.removeItem(importTaskStorageKey) } catch {}
          setImportError(error.status === 404 ? "后台导入接口尚未更新，请联系管理员更新并重启后端后再试；本次未导入。" : getErrorMessage(error), error.validation)
          setIsImporting(false)
          setImportTaskNotice(null)
          if (error.status === 409) setPurchasePreview(null)
        } else {
          setImportTaskId(taskId)
          setImportTaskNotice({ phase: "disconnected", filename: importFile.name })
        }
      }
      return
    }
    try {
      if (!purchasePreview) {
        const preview = await previewPurchaseInventory(payload)
        if (preview.conflicts.length > 0) {
          setPurchasePreview(preview)
          setPurchaseDecisions({})
          return
        }
      }
      const result = await importPurchaseInventory({ ...payload, decisions: purchaseDecisions })
      showMessage("导入完成", result.message)
      if (!isPurchasePage) {
        setLastInventoryEntryDefaults({
          date: importFormData.date || todayInputValue(),
          document_type: importFormData.document_type || "",
          warehouse: importFormData.warehouse || "",
          handler: importFormData.handler || "",
        })
      }
      setImportDialogOpen(false)
      setImportFile(null)
      setPurchasePreview(null)
      setPurchaseDecisions({})
      refreshAfterImport()
    } catch (err) {
      setImportError(getErrorMessage(err), err instanceof ApiError ? err.validation : null)
      if (err instanceof ApiError && err.status === 409) setPurchasePreview(null)
    } finally {
      setIsImporting(false)
    }
  }

  const handleTemplateImport = async () => {
    if (importTaskId || isImporting) return
    setImportError("")
    if (!importFile) {
      setImportError("请选择 Excel 文件")
      return
    }
    if (!templatePreview) {
      setIsImporting(true)
      try {
        const preview = await previewInventoryTemplate(importFile)
        setTemplatePreview(preview)
        setTemplateDecisions({})
      } catch (error) {
        setImportError(getErrorMessage(error), error instanceof ApiError ? error.validation : null)
      } finally {
        setIsImporting(false)
      }
      return
    }
    if (templatePreview.kind !== "accounting" && templatePreview.unresolved_brand_keys.some((key) => templateDecisions[key]?.action !== "skip") && !templateBrand) {
      setImportError("请选择品牌，以便匹配商品档案和尺码")
      return
    }
    for (const conflict of templatePreview.conflicts) {
      const decision = templateDecisions[conflict.key]
      if (!decision) {
        setImportError(`请为 ${conflict.date} 的单据（摘要：${conflict.summary}）选择覆盖、新增或取消该单据`)
        return
      }
      if (decision.action === "overwrite" && !conflict.can_merge) {
        setImportError(`摘要 ${conflict.summary} 没有相同日期、类型、往来单位及仓库的单据，不能覆盖`)
        return
      }
      if (decision.action === "new" && (!decision.new_summary?.trim() || decision.new_summary.trim() === conflict.summary)) {
        setImportError(`摘要 ${conflict.summary} 新建时必须填写不同的摘要`)
        return
      }
    }
    setIsImporting(true)
    const taskId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, "0")).join("")
    setImportTaskNotice({ phase: "submitting", filename: importFile.name })
    try {
      window.sessionStorage.setItem(importTaskStorageKey, taskId)
    } catch {}
    try {
      const task = await submitInventoryTemplateTask({ taskId, file: importFile, brand: templateBrand, decisions: templateDecisions })
      setImportTaskId(taskId)
      applyImportTaskResult(task)
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408) {
        try { window.sessionStorage.removeItem(importTaskStorageKey) } catch {}
        setImportError(error.status === 404 ? "后台导入接口尚未更新，请联系管理员更新并重启后端后再试；本次未导入。" : getErrorMessage(error), error.validation)
        setIsImporting(false)
        setImportTaskNotice(null)
      } else {
        setImportTaskId(taskId)
        setImportTaskNotice({ phase: "disconnected", filename: importFile.name })
      }
    }
  }

  const cancelExportJob = async (jobId: string) => {
    if (cancellingJobRef.current) return
    cancellingJobRef.current = jobId
    setExportActionError("")
    setIsCancellingExport(true)
    try {
      const job = await cancelInventoryExportJob(jobId)
      if (exportPollRef.current?.jobId === jobId) exportPollRef.current.abort()
      setExportJob(job)
      setExportJobId((current) => current === jobId ? null : current)
      setExportNotice(job.status === "cancelled" ? EXPORT_CANCELLED_NOTICE : job.error || "导出已结束")
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        if (exportPollRef.current?.jobId === jobId) exportPollRef.current.abort()
        setExportJobId((current) => current === jobId ? null : current)
        setExportNotice("导出任务已过期")
      } else {
        setExportActionError(`取消失败：${getErrorMessage(error)}`)
      }
    } finally {
      cancellingJobRef.current = null
      setIsCancellingExport(false)
    }
  }

  const handleCancelExport = () => {
    if (submitExportRef.current) {
      submitExportRef.current.cancelRequested = true
      setIsCancellingExport(true)
    } else if (exportJobId) {
      void cancelExportJob(exportJobId)
    }
  }

  const handleExport = async (purchaseExportMode?: PurchaseExportMode) => {
    if (isExporting || isSelectingAll || submitExportRef.current) return
    const params = {
      ...selectionFilters,
      purchase_export_mode: isPurchaseOrderTab ? purchaseExportMode ?? "summary" : undefined,
    }
    if (selectedIds.size > 100_000 || (!selectedIds.size && !isPurchaseDetailSearch && total > 100_000)) {
      showMessage("导出范围过大", "单次最多导出 100,000 张单据，请缩小日期或其他筛选范围后重试。")
      return
    }
    const submission = { cancelRequested: false }
    submitExportRef.current = submission
    try {
      const selectedExportIds = Array.from(selectedIds)
      setExportTitle(isPurchaseOrderTab
        ? params.purchase_export_mode === "production_order" ? "生产采购单导出"
          : params.purchase_export_mode === "size_rows" ? "采购单尺码明细导出" : "采购单汇总导出"
        : "经营历程导出")
      setExportJobId(null)
      setExportNotice("")
      setExportActionError("")
      setIsSubmittingExport(true)
      setDownloadCenterOpen(true)
      const job = await submitInventoryExportJob({
        ...params, ids: selectedExportIds.length > 0 ? selectedExportIds : undefined,
      })
      setExportJob(job)
      setExportJobId(job.id)
      if (submission.cancelRequested) await cancelExportJob(job.id)
    } catch (err) {
      setExportActionError(`导出失败：${getErrorMessage(err)}`)
    } finally {
      setIsSubmittingExport(false)
      submitExportRef.current = null
      if (submission.cancelRequested) setIsCancellingExport(false)
    }
  }

  const exportDisabled = !canExportPage || total === 0 || isLoading || isSelectingAll || isExporting

  const handleDownloadPurchaseTemplate = () => {
    const a = document.createElement("a")
    a.href = buildPurchaseImportTemplateUrl()
    a.rel = "noopener"
    a.click()
  }

  const search = () => {
    setPage(1)
    if (isPurchasePage) setReloadToken((current) => current + 1)
    setSubmittedFilters((current) => ({
      date_start: searchDateStart,
      date_end: searchDateEnd,
      brands: searchBrands,
      suppliers: searchSuppliers,
      warehouses: isPurchaseOrderTab ? [] : searchWarehouses,
      document_types: isPurchaseOrderTab ? [] : searchDocumentTypes,
      document_type: isPurchaseOrderTab ? PURCHASE_ORDER_DOCUMENT_TYPE : "",
      document_number: searchDocumentNumber.trim(),
      summary: searchSummary,
      original_sku: isPurchaseOrderTab ? "" : searchOriginalSku,
      product_code: isPurchaseOrderTab ? searchOriginalSku : searchProductCode,
      purchase_colors: isPurchaseOrderTab && searchOriginalSku === current.product_code ? current.purchase_colors : undefined,
      handler: searchHandler,
    }))
  }

  const openCostDialog = () => {
    setCostError("")
    setCostDocumentOptionsError("")
    setCostDocumentNumbers([])
    setCostDocumentOptions([])
    setCostFormData({ ...EMPTY_COST_FORM })
    setCostDialogOpen(true)
  }

  const parseCostUpdates = () => {
    const updates: Record<string, string> = {}
    const singleCode = costFormData.product_code.trim()
    const singlePrice = costFormData.unit_price.trim()
    if (singleCode || singlePrice) {
      if (!singleCode || !singlePrice) throw new Error("单个修改需要同时填写货号和新单价")
      updates[singleCode] = singlePrice
    }
    for (const line of costFormData.batch_text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parts = trimmed.split(/[\s,，\t]+/).filter(Boolean)
      if (parts.length < 2) throw new Error(`无法识别：${trimmed}`)
      updates[parts[0]] = parts[1]
    }
    return updates
  }

  const handleBatchUpdateCosts = async () => {
    setCostError("")
    let updates: Record<string, string>
    try {
      updates = parseCostUpdates()
    } catch (error) {
      setCostError(getErrorMessage(error))
      return
    }
    if (!costFormData.date_start || !costFormData.date_end) {
      setCostError("请选择开始日期和结束日期")
      return
    }
    if (Object.keys(updates).length === 0) {
      setCostError("请填写至少一个货号和新单价")
      return
    }
    setIsUpdatingCosts(true)
    try {
      const result = await batchUpdateInventoryCosts({
        date_start: costFormData.date_start,
        date_end: costFormData.date_end,
        document_type: costFormData.document_type || undefined,
        document_numbers: costDocumentNumbers.length ? costDocumentNumbers : undefined,
        updates,
      })
      setCostDialogOpen(false)
      setReloadToken((t) => t + 1)
      showMessage("批量改价完成", result.message)
    } catch (error) {
      setCostError(getErrorMessage(error))
    } finally {
      setIsUpdatingCosts(false)
    }
  }

  const handleCompletionTabChange = (value: string) => {
    setRecordCompletionStatus(value as CompletionStatus)
    setPage(1)
    setSelectedIds(new Set())
  }

  const activeFilterCount = Object.entries(submittedFilters).filter(
    ([key, value]) => Boolean(value && (!Array.isArray(value) || value.length > 0))
      && !(key === "date_end" && submittedFilters.date_start)
      && !(isPurchaseOrderTab && key === "document_type" && value === PURCHASE_ORDER_DOCUMENT_TYPE),
  ).length
  const hasFilters = activeFilterCount > 0
  const hasDraftFilters = Boolean(
    searchDateStart || searchDateEnd || searchBrands.length || searchSuppliers.length
    || searchWarehouses.length || searchDocumentTypes.length || searchDocumentNumber.trim()
    || searchSummary.trim() || searchOriginalSku.trim() || searchProductCode.trim() || searchHandler.trim(),
  )
  const isPurchaseDetailSearch = Boolean(isPurchaseOrderTab && submittedFilters.product_code)
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const recycleTotalPages = Math.max(1, Math.ceil(recycleTotal / 10))
  const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id))
  const someSelected = items.some((item) => selectedIds.has(item.id))
  const allRecycleSelected = recycleItems.length > 0 && recycleItems.every((item) => selectedRecycleIds.has(item.id))
  const recycleActionBusy = isBatchRestoring || isRecycleBatchDeleting
  const tableColumnKeys: InventorySortKey[] = isPurchaseOrderTab ? PURCHASE_TABLE_COLUMN_ORDER : inventoryColumnOrder
  const tableColumnCount = isPurchaseDetailSearch ? (purchaseDetailView === "size_rows" ? 14 : 13) : tableColumnKeys.length + 2
  const inventoryTotalLabelColumn = inventoryColumnOrder.find((columnKey) => columnKey !== "total_count" && columnKey !== "amount")
  const tableMinWidth = isPurchaseDetailSearch
    ? purchaseDetailView === "size_rows" ? 1630 : 1540
    : 160 + tableColumnKeys.reduce(
      (totalWidth, columnKey) => totalWidth + Math.max(INVENTORY_COLUMN_MIN_WIDTHS[columnKey], inventoryColumnWidths[columnKey]),
      0,
    )
  const detailRecord = detailDocumentId === null ? null : items.find((item) => item.id === detailDocumentId) ?? null
  const completionLabel = isPurchaseOrderTab ? "采购单" : COMPLETION_TABS.find((item) => item.value === recordCompletionStatus)?.label ?? "单据"
  const inventoryCounterpartyColumnLabel = isPurchaseOrderTab
    ? "供应商"
    : inventoryCounterpartyLabel(Array.isArray(submittedFilters.document_types) && submittedFilters.document_types.length === 1 ? submittedFilters.document_types[0] : undefined)
  const inventoryWarehouseColumnLabel = isPurchaseOrderTab
    ? "仓库"
    : inventoryWarehouseLabel(Array.isArray(submittedFilters.document_types) && submittedFilters.document_types.length === 1 ? submittedFilters.document_types[0] : undefined)
  const pageRange = buildPageRange(page, totalPages)
  const isFormWholesale = WHOLESALE_DOCUMENT_TYPES.has(formData.document_type || "")
  const isFormTransfer = TRANSFER_DOCUMENT_TYPES.has(formData.document_type || "")
  const isFormStockAdjustment = STOCK_ADJUSTMENT_DOCUMENT_TYPES.has(formData.document_type || "")
  const isFormPayable = PAYABLE_DOCUMENT_TYPES.has(formData.document_type || "")
  const isFormReceivable = RECEIVABLE_DOCUMENT_TYPES.has(formData.document_type || "")
  const isFormAccounting = ACCOUNTING_DOCUMENT_TYPE_SET.has(formData.document_type || "")
  const shouldShowAccountingInlineDetail = formMode === "create" && isFormAccounting
  const isImportWholesale = WHOLESALE_DOCUMENT_TYPES.has(importFormData.document_type)
  const isImportTransfer = TRANSFER_DOCUMENT_TYPES.has(importFormData.document_type)
  const isImportStockAdjustment = STOCK_ADJUSTMENT_DOCUMENT_TYPES.has(importFormData.document_type)
  const isImportPurchaseOrder = isPurchaseOrderTab && importFormData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE
  const supplierSelectOptions = supplierOptions.map((supplier) => ({
    value: supplier.name,
    label: supplier.name,
    trailingLabel: isPurchaseOrderTab ? supplier.factory_code?.trim() || undefined : undefined,
    keywords: [supplier.factory_code, supplier.contact, supplier.address].filter(Boolean).join(" "),
  }))
  const warehouseSelectOptions = warehouseOptions.map((warehouse) => ({
    value: warehouse.name,
    label: warehouse.name,
  }))
  const customerShopSelectOptions = customerShopOptions.map((shop) => ({
    value: shop.shop_name,
    label: `${shop.customer_name} / ${shop.shop_name}`,
    keywords: shop.customer_name,
  }))
  const customerUnitSelectOptions = customerUnitOptions.map((unit) => ({
    value: unit.unit_name,
    label: `${unit.customer_name} / ${unit.shop_name} / ${unit.unit_name}`,
    keywords: `${unit.customer_name} ${unit.shop_name}`,
  }))
  const customerCounterpartySelectOptions = [...customerShopSelectOptions, ...customerUnitSelectOptions]
  const supplierHierarchicalOptions = useMemo<HierarchicalOption[]>(() => {
    const brandLabels = new Map(inventoryBrandOptions.map((option) => [option.value, option.label]))
    const labelForBrand = (brand: string) => brandLabels.get(brand) || supplierBrandLabel(brand)
    const suppliersByBrand = new Map<string, SupplierItem[]>()
    for (const supplier of supplierOptions) {
      const brand = String(supplier.brand || "").trim() || "通用"
      const group = suppliersByBrand.get(brand) ?? []
      group.push(supplier)
      suppliersByBrand.set(brand, group)
    }
    return Array.from(suppliersByBrand.entries()).sort(([left], [right]) => labelForBrand(left).localeCompare(labelForBrand(right), "zh-CN")).map(([brand, suppliers]) => ({
      id: `supplier-brand:${brand}`,
      label: labelForBrand(brand),
      children: suppliers.sort((left, right) => left.name.localeCompare(right.name, "zh-CN")).map((supplier) => ({
        id: `supplier:${supplier.id}`,
        label: supplier.name,
        value: supplier.name,
        keywords: [supplier.factory_code, supplier.contact, supplier.address].filter(Boolean).join(" "),
      })),
    }))
  }, [inventoryBrandOptions, supplierOptions])
  const templateBrandOptions = useMemo(() => {
    const options = new Map(Object.entries(INVENTORY_BRAND_LABELS)
      .filter(([code]) => code !== "通用")
      .map(([value, label]) => [value, { value, label }]))
    for (const option of inventoryBrandOptions) options.set(option.value, option)
    return Array.from(options.values())
  }, [inventoryBrandOptions])
  const warehouseHierarchicalOptions = useMemo<HierarchicalOption[]>(() => {
    const warehousesByBrand = new Map<string, WarehouseItem[]>()
    for (const warehouse of warehouseOptions) {
      const brand = String(warehouse.brand || "").trim() || "通用"
      const group = warehousesByBrand.get(brand) ?? []
      group.push(warehouse)
      warehousesByBrand.set(brand, group)
    }
    const orderedBrands = [
      ...warehouseBrandOptions.map((brand) => brand.name).filter((brand) => warehousesByBrand.has(brand)),
      ...Array.from(warehousesByBrand.keys()).filter((brand) => !warehouseBrandOptions.some((item) => item.name === brand)),
    ]
    return orderedBrands.map((brand) => ({
      id: `warehouse-brand:${brand}`,
      label: inventoryBrandLabel(brand),
      children: (warehousesByBrand.get(brand) ?? []).map((warehouse) => ({
        id: `warehouse:${warehouse.id}`,
        label: warehouse.name,
        value: warehouse.name,
        keywords: [warehouse.address, warehouse.notes].filter(Boolean).join(" "),
      })),
    }))
  }, [warehouseBrandOptions, warehouseOptions])
  const customerHierarchicalOptions = useMemo<HierarchicalOption[]>(() => {
    const shopsByCustomer = new Map<string, GeneralCustomerShopItem[]>()
    for (const shop of customerShopOptions) {
      if (shop.is_active === false) continue
      const group = shopsByCustomer.get(shop.customer_name) ?? []
      group.push(shop)
      shopsByCustomer.set(shop.customer_name, group)
    }
    const orderedCustomerNames = [
      ...customerBrandOptions.map((brand) => brand.name).filter((name) => shopsByCustomer.has(name)),
      ...Array.from(shopsByCustomer.keys()).filter((name) => !customerBrandOptions.some((brand) => brand.name === name)),
    ]
    return orderedCustomerNames.map((customerName) => ({
      id: `customer-brand:${customerName}`,
      label: customerName,
      children: (shopsByCustomer.get(customerName) ?? []).map((shop) => ({
        id: `customer-shop:${shop.id}`,
        label: shop.shop_name,
        value: shop.shop_name,
        children: customerUnitOptions.filter((unit) => unit.shop_id === shop.id).map((unit) => ({
          id: `customer-unit:${unit.id}`,
          label: unit.unit_name,
          value: unit.unit_name,
        })),
      })),
    }))
  }, [customerBrandOptions, customerShopOptions, customerUnitOptions])
  const counterpartyFilterOptions: SearchableFilterOption[] = (() => {
    const uniqueOptions = new Map<string, SearchableFilterOption>()
    for (const option of supplierSelectOptions) {
      uniqueOptions.set(option.value, option)
    }
    for (const option of customerCounterpartySelectOptions) {
      uniqueOptions.set(option.value, option)
    }
    return Array.from(uniqueOptions.values())
  })()
  const counterpartySearchOptions = isPurchaseOrderTab ? supplierSelectOptions : counterpartyFilterOptions
  const formCounterpartyHierarchicalOptions = isFormTransfer ? warehouseHierarchicalOptions : (isFormWholesale || isFormReceivable) ? customerHierarchicalOptions : supplierHierarchicalOptions
  const importCounterpartyHierarchicalOptions = isImportTransfer ? warehouseHierarchicalOptions : isImportWholesale ? customerHierarchicalOptions : supplierHierarchicalOptions
  const documentTypeOptions = INVENTORY_DOCUMENT_TYPES
  const documentTypeSelectOptions = documentTypeOptions.map((documentType) => ({
    value: documentType,
    label: documentType,
  }))
  const detailImportDocumentTypeOptions = DETAIL_IMPORT_DOCUMENT_TYPES
  const currentRequirementContent = requirementDrafts[selectedRequirementBrand] ?? ""

  return (
    <div className="app-page">
      <div className="flex w-full min-w-0 flex-col gap-5">
        <div className="page-header">
          <div>
            <h1 className="page-title">{isPurchasePage ? "采购单管理" : "进销存管理"}</h1>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {canImport && <Button variant="outline" size="sm" onClick={openImportDialog} disabled={isImporting && !importTaskId} className="cursor-pointer">
              <Upload className="h-4 w-4" />
              <span className="ml-2 hidden sm:inline">{importTaskId ? "查看导入进度" : isImporting ? "导入中..." : isPurchaseOrderTab ? "导入采购单" : "导入Excel"}</span>
            </Button>}
            {isPurchaseOrderTab ? (
              <>
                <Button variant="outline" size="sm" onClick={() => handleExport("summary")} disabled={exportDisabled} className="cursor-pointer">
                  <Download className="h-4 w-4" />
                  <span className="ml-2 hidden sm:inline">汇总导出</span>
                </Button>
                <Button variant="outline" size="sm" onClick={() => handleExport("size_rows")} disabled={exportDisabled} className="cursor-pointer">
                  <Download className="h-4 w-4" />
                  <span className="ml-2 hidden sm:inline">尺码明细导出</span>
                </Button>
                <Button variant="outline" size="sm" onClick={() => handleExport("production_order")} disabled={exportDisabled} className="cursor-pointer">
                  <Download className="h-4 w-4" />
                  <span className="ml-2 hidden sm:inline">生产采购单导出</span>
                </Button>
                <Button variant="outline" size="sm" onClick={openRequirementDialog} disabled={isRequirementsLoading} className="cursor-pointer">
                  <FileText className="h-4 w-4" />
                  <span className="ml-2 hidden sm:inline">订单要求</span>
                </Button>
              </>
            ) : canExportPage ? (
              <Button variant="outline" size="sm" onClick={() => handleExport()} disabled={exportDisabled} className="cursor-pointer">
                <Download className="h-4 w-4" />
                <span className="ml-2 hidden sm:inline">导出Excel</span>
              </Button>
            ) : null}
            {canExportPage && <InventoryDownloadCenter
              open={downloadCenterOpen}
              onOpenChange={setDownloadCenterOpen}
              job={currentExportJob}
              title={exportTitle}
              busy={isExporting}
              submitting={isSubmittingExport}
              cancelling={isCancellingExport}
              notice={exportNotice}
              error={exportActionError}
              onCancel={handleCancelExport}
            />}
            <Button
              variant="outline"
              size="sm"
              onClick={handleResetInventoryColumnWidths}
              title="恢复默认列宽"
              aria-label="恢复默认列宽"
              className="cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
              <span className="ml-2 hidden sm:inline">恢复默认列宽</span>
            </Button>
            {!isPurchasePage && canEdit && (
              <Button variant="outline" size="sm" onClick={openCostDialog} disabled={isUpdatingCosts} className="cursor-pointer">
                <BadgeDollarSign className="h-4 w-4" />
                <span className="ml-2 hidden sm:inline">批量改成本价</span>
              </Button>
            )}
            {canDelete && <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setRecyclePage(1)
                setSelectedRecycleIds(new Set())
                setRecycleItems([])
                setRecycleTotal(0)
                setRecycleOpen(true)
              }}
              className="cursor-pointer"
            >
              <Trash2 className="h-4 w-4" />
              <span className="ml-2 hidden sm:inline">回收站</span>
            </Button>}
            {canUseFeature(user, permissionPage, "logs", true) && <Button variant="outline" size="sm" onClick={() => setOperationLogOpen(true)} className="cursor-pointer">
              <History className="h-4 w-4" />
              <span className="ml-2 hidden sm:inline">操作日志</span>
            </Button>}
            {canCreate && <Button size="sm" onClick={openCreate} className="cursor-pointer">
              <Plus className="h-4 w-4" />
              <span className="ml-2 hidden sm:inline">{isPurchaseOrderTab ? "新增采购单" : "新增经营历程"}</span>
            </Button>}
          </div>
        </div>

        {canImport && !importDialogOpen && importTaskId && importTaskNotice && (
          <InventoryImportTaskStatus
            notice={importTaskNotice}
            taskId={importTaskId}
            isChecking={isImportTaskChecking}
            onCheck={() => checkImportTaskRef.current?.()}
            onViewDetails={() => setImportDialogOpen(true)}
            onResolveMissing={() => resolveImportTaskRef.current?.()}
          />
        )}

        <Tabs defaultValue="records">
          <>
            {!isPurchaseOrderTab && (
              <div className="surface-panel p-1.5">
                <Tabs defaultValue="completed" value={recordCompletionStatus} onValueChange={handleCompletionTabChange}>
                  <TabsList className="rounded-xl bg-muted/60 p-1">
                    {COMPLETION_TABS.map((item) => (
                      <TabsTrigger key={item.value} value={item.value} className="cursor-pointer">
                        {item.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </div>
            )}
            <form
              aria-label={isPurchaseOrderTab ? "采购单筛选" : "经营历程筛选"}
              className={cn("surface-panel relative z-30", isPurchaseOrderTab && "@container/purchase-filters")}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter"
                  || event.defaultPrevented
                  || event.nativeEvent.isComposing
                  || !(event.target instanceof HTMLInputElement)
                ) return
                event.preventDefault()
                search()
              }}
              onSubmit={(event) => {
                event.preventDefault()
                search()
              }}
            >
              <div className={cn(
                "flex rounded-t-2xl border-b border-border/70 bg-muted/20 px-4 sm:px-5",
                isPurchaseOrderTab
                  ? "flex-wrap items-end justify-between gap-2 py-2"
                  : "flex-col gap-4 py-4 lg:flex-row lg:items-end lg:justify-between",
              )}>
                <DateRangeControl
                  start={searchDateStart}
                  end={searchDateEnd}
                  onStartChange={setSearchDateStart}
                  onEndChange={setSearchDateEnd}
                  size={isPurchaseOrderTab ? "sm" : "default"}
                />
                <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
                  {hasFilters ? (
                    <span className="mr-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground" role="status">
                      已应用 {activeFilterCount} 项筛选
                    </span>
                  ) : null}
                  <Button type="submit" disabled={isLoading} className={cn("cursor-pointer gap-1.5 px-4", isPurchaseOrderTab ? "h-8" : "h-9")}>
                    <Search className="size-4" aria-hidden="true" />
                    搜索
                  </Button>
                  <Button type="button" variant="outline" onClick={clearSearch} disabled={!hasFilters && !hasDraftFilters} className={cn("cursor-pointer gap-1.5 px-3", isPurchaseOrderTab ? "h-8" : "h-9")}>
                    <RotateCcw className="size-4" aria-hidden="true" />
                    清空
                  </Button>
                  <Button type="button" variant="outline" size="icon" aria-label="刷新列表" title="刷新列表" onClick={() => setReloadToken((current) => current + 1)} disabled={isLoading} className={cn("cursor-pointer", isPurchaseOrderTab ? "size-8" : "size-9")}>
                    <RefreshCw className={isLoading ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />
                  </Button>
                </div>
              </div>
              <div className={cn(
                "grid px-4 sm:px-5",
                isPurchaseOrderTab
                  ? "gap-x-3 gap-y-2 py-2 @min-[22rem]/purchase-filters:grid-cols-2 @min-[40rem]/purchase-filters:grid-cols-3 @min-[58rem]/purchase-filters:grid-cols-4 @min-[68rem]/purchase-filters:grid-cols-5 @min-[80rem]/purchase-filters:grid-cols-6"
                  : "gap-x-4 gap-y-3 py-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5",
              )}>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="inventory-brand-filter" className="text-xs text-muted-foreground">品牌</Label>
                  <SearchableMultiFilterInput
                    id="inventory-brand-filter"
                    values={searchBrands}
                    options={inventoryBrandOptions}
                    onChange={setSearchBrands}
                    onSubmit={search}
                    placeholder="选择品牌"
                  />
                </div>
                {!isPurchaseOrderTab && (
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="inventory-document-type-filter" className="text-xs text-muted-foreground">单据类型</Label>
                    <SearchableMultiFilterInput
                      id="inventory-document-type-filter"
                      values={searchDocumentTypes}
                      options={documentTypeSelectOptions}
                      onChange={setSearchDocumentTypes}
                      onSubmit={search}
                      placeholder="选择单据类型"
                    />
                  </div>
                )}
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="inventory-document-number-filter" className="text-xs text-muted-foreground">单据编号</Label>
                  <Input id="inventory-document-number-filter" value={searchDocumentNumber} onChange={(event) => setSearchDocumentNumber(event.target.value)} placeholder="输入单据编号" className="h-9" />
                </div>
                {!isPurchaseOrderTab && (
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="inventory-warehouse-filter" className="text-xs text-muted-foreground">仓库</Label>
                    <SearchableMultiFilterInput
                      id="inventory-warehouse-filter"
                      values={searchWarehouses}
                      options={warehouseSelectOptions}
                      onChange={setSearchWarehouses}
                      onSubmit={search}
                      placeholder="选择仓库"
                    />
                  </div>
                )}
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="inventory-counterparty-filter" className="text-xs text-muted-foreground">客户/供应商</Label>
                  <SearchableMultiFilterInput
                    id="inventory-counterparty-filter"
                    values={searchSuppliers}
                    options={counterpartySearchOptions}
                    onChange={setSearchSuppliers}
                    onSubmit={search}
                    placeholder={isPurchaseOrderTab ? "供应商名称或工厂货号" : "选择客户/供应商"}
                  />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="inventory-handler-filter" className="text-xs text-muted-foreground">经手人</Label>
                  <textarea
                    id="inventory-handler-filter"
                    value={searchHandler}
                    onChange={(event) => setSearchHandler(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        search()
                      }
                    }}
                    rows={Math.min(3, searchHandler.split("\n").length)}
                    placeholder="姓名，多个用逗号分隔"
                    aria-describedby="inventory-handler-filter-help"
                    title="多个经手人可用逗号、分号或换行分隔，匹配任意一人"
                    className="block max-h-24 min-h-9 w-full min-w-0 resize-none rounded-lg border border-input bg-card px-3 py-1.5 text-sm leading-5 shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
                  />
                  <span id="inventory-handler-filter-help" className="sr-only">多个经手人可用逗号、分号或换行分隔，匹配任意一人；回车搜索，按住上档键再回车换行</span>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="inventory-original-sku-filter" className="text-xs text-muted-foreground">{isPurchaseOrderTab ? "货号" : "原始货号"}</Label>
                  <Input id="inventory-original-sku-filter" value={searchOriginalSku} onChange={(event) => setSearchOriginalSku(event.target.value)} placeholder={isPurchaseOrderTab ? "货号" : "原始货号"} className="h-9" />
                </div>
                {!isPurchaseOrderTab && (
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="inventory-product-code-filter" className="text-xs text-muted-foreground">商品编码</Label>
                    <InventoryProductCodeFilter
                      id="inventory-product-code-filter"
                      value={searchProductCode}
                      onChange={setSearchProductCode}
                      onSubmit={search}
                    />
                  </div>
                )}
                <div className={isPurchaseOrderTab ? "min-w-0 space-y-1.5" : "min-w-0 space-y-1.5 sm:col-span-2 lg:col-span-1 xl:col-span-2"}>
                  <Label htmlFor="inventory-summary-filter" className="text-xs text-muted-foreground">备注</Label>
                  <Input id="inventory-summary-filter" value={searchSummary} onChange={(event) => setSearchSummary(event.target.value)} placeholder="摘要/备注" className="h-9" />
                </div>
              </div>
            </form>

            {/* Selection & Summary Bar */}
            <div className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="checkbox"
                  aria-label="全选当前页单据"
                  checked={allSelected}
                  ref={(el) => { if (el) el.indeterminate = !allSelected && someSelected }}
                  onChange={handleToggleSelectAll}
                  disabled={isLoading || isSelectingAll || isBatchDeleting || items.length === 0}
                  className="h-4 w-4 cursor-pointer rounded border border-input accent-primary"
                />
                <span>
                  共 {total} 条{hasFilters ? " (已筛选)" : ""}
                  {selectedIds.size > 0 && <span className="ml-2 font-medium text-foreground">已选 {selectedIds.size} 张单据{isAllMatchingSelected ? "（全部筛选结果）" : ""}</span>}
                </span>
                <Button type="button" variant="outline" size="sm" onClick={() => void handleSelectAllMatching()} disabled={isLoading || isSelectingAll || isBatchDeleting || total === 0 || isAllMatchingSelected} className="h-7 cursor-pointer px-2 text-xs">
                  {isSelectingAll ? "正在全选..." : "全选筛选结果"}
                </Button>
                {selectedIds.size > 0 && (
                  <Button type="button" variant="ghost" size="sm" onClick={clearSelection} disabled={isBatchDeleting} className="h-7 cursor-pointer px-2 text-xs">取消选择</Button>
                )}
                {isPurchaseDetailSearch && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center rounded-lg border border-border bg-muted/55 p-0.5" aria-label="采购单货号搜索展示方式">
                      <button
                        type="button"
                        onClick={() => {
                          setPurchaseDetailView("summary")
                          setPage(1)
                          clearSelection()
                        }}
                        className={`h-7 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors ${purchaseDetailView === "summary" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        明细汇总
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPurchaseDetailView("size_rows")
                          setPage(1)
                          clearSelection()
                        }}
                        className={`h-7 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors ${purchaseDetailView === "size_rows" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        按尺码
                      </button>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleExport(purchaseDetailView)}
                      disabled={exportDisabled}
                      className="h-8 cursor-pointer gap-1.5 px-2.5 text-xs"
                      title={`导出当前${purchaseDetailView === "summary" ? "明细汇总" : "尺码明细"}`}
                    >
                      <Download className="size-3.5" />
                      导出
                    </Button>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2">
                {canDelete && selectedIds.size > 0 && (
                  <Button variant="outline" size="sm" disabled={isLoading || isSelectingAll || isBatchDeleting} className="text-destructive hover:text-destructive cursor-pointer" onClick={() => { setBatchDeleteIds(Array.from(selectedIds)); setBatchDeleteOpen(true) }}>
                    <Trash2 className="h-4 w-4" />
                    <span className="ml-1.5">批量删除 ({selectedIds.size})</span>
                  </Button>
                )}
                <span className="shrink-0">每页</span>
                <Select value={String(pageSize)} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1) }} className="w-24 shrink-0 tabular-nums">
                  {PAGE_SIZES.map((s) => (<option key={s} value={String(s)}>{s} 条</option>))}
                </Select>
              </div>
            </div>

            {/* Error */}
            {error && !isLoading && (
              <Alert className="border-destructive/30">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {recordCompletionStatus === "incomplete" && autoPriceNotice && (
              <p role="status" className="px-1 text-xs text-muted-foreground">{autoPriceNotice}</p>
            )}

            {/* Table */}
            <div
              data-scroll-restoration-key="inventory-table"
              className={cn(
                "table-panel relative overflow-x-auto",
                isPurchasePage && "max-h-[max(26rem,calc(100dvh-22rem))] overflow-auto [overflow-anchor:none] [scrollbar-gutter:stable]",
              )}
            >
              {isLoading && items.length > 0 && (
                <div className="pointer-events-none absolute right-3 top-3 z-30 inline-flex items-center gap-1.5 rounded-full border border-border bg-card/95 px-2.5 py-1 text-xs text-muted-foreground shadow-sm">
                  <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
                  更新中
                </div>
              )}
              <table className="w-full table-fixed text-sm" style={{ minWidth: tableMinWidth }}>
                <colgroup>
                  <col className="w-12" />
                  {isPurchaseDetailSearch ? (
                    <>
                      <col className="w-40" />
                      <col className="w-28" />
                      <col className="w-28" />
                      <col className="w-52" />
                      <col className="w-40" />
                      <col className="w-52" />
                      <col className="w-32" />
                      {purchaseDetailView === "size_rows" && <col className="w-24" />}
                      <col className="w-24" />
                      <col className="w-24" />
                      <col className="w-28" />
                      <col className="w-40" />
                    </>
                  ) : isPurchaseOrderTab ? (
                    <>
                      {PURCHASE_TABLE_COLUMN_ORDER.map((columnKey) => <col key={columnKey} style={{ width: inventoryColumnWidths[columnKey] }} />)}
                    </>
                  ) : (
                    inventoryColumnOrder.map((columnKey) => <col key={columnKey} style={{ width: inventoryColumnWidths[columnKey] }} />)
                  )}
                  <col className="w-28" />
                </colgroup>
                <thead className={cn(isPurchasePage && "sticky top-0 z-20 bg-muted")}>
                  <tr className="table-head-row">
                    <th className="px-4 py-3"></th>
                    {isPurchaseDetailSearch ? (
                      <>
                        <th aria-sort={getColumnAriaSort("document_number")} className="px-4 py-3 font-medium"><SortableColumnLabel label="单据编号" sortRule={getSortRule("document_number")} onClick={(event) => handleTableSort("document_number", event.shiftKey)} /></th>
                        <th aria-sort={getColumnAriaSort("date")} className="px-4 py-3 font-medium"><SortableColumnLabel label="订货日期" sortRule={getSortRule("date")} onClick={(event) => handleTableSort("date", event.shiftKey)} /></th>
                        <th className="px-4 py-3 font-medium">交货日期</th>
                        <th aria-sort={getColumnAriaSort("supplier")} className="px-4 py-3 font-medium"><SortableColumnLabel label="供应商" sortRule={getSortRule("supplier")} onClick={(event) => handleTableSort("supplier", event.shiftKey)} /></th>
                        <th className="px-4 py-3 font-medium">货号</th>
                        <th className="px-4 py-3 font-medium">商品名称</th>
                        <th className="px-4 py-3 font-medium">
                          <div className="flex items-center gap-1">
                            颜色
                            <PurchaseColorFilter
                              key={submittedFilters.product_code}
                              options={purchaseColorOptions}
                              values={submittedFilters.purchase_colors ?? []}
                              disabled={isLoading || (!purchaseColorOptions.length && !submittedFilters.purchase_colors?.length)}
                              onApply={(values) => {
                                setPage(1)
                                setSubmittedFilters((current) => ({ ...current, purchase_colors: values.length ? values : undefined }))
                              }}
                            />
                          </div>
                        </th>
                        {purchaseDetailView === "size_rows" && <th className="px-4 py-3 text-center font-medium">尺码</th>}
                        <th className="px-4 py-3 text-right font-medium">数量</th>
                        <th className="px-4 py-3 text-right font-medium">单价</th>
                        <th className="px-4 py-3 text-right font-medium">金额</th>
                        <th aria-sort={getColumnAriaSort("updated_at")} className="px-4 py-3 font-medium"><SortableColumnLabel label="最后修改时间" sortRule={getSortRule("updated_at")} onClick={(event) => handleTableSort("updated_at", event.shiftKey)} /></th>
                      </>
                    ) : isPurchaseOrderTab ? (
                      <>
                        <th aria-sort={getColumnAriaSort("document_number")} className="relative px-4 py-3 pr-7 font-medium"><SortableColumnLabel label="单据编号" sortRule={getSortRule("document_number")} onClick={(event) => handleTableSort("document_number", event.shiftKey)} /><ColumnResizeHandle columnKey="document_number" label="单据编号" onResizeStart={handleInventoryColumnResizeStart} /></th>
                        <th aria-sort={getColumnAriaSort("date")} className="relative px-4 py-3 pr-7 font-medium"><SortableColumnLabel label="订货日期" sortRule={getSortRule("date")} onClick={(event) => handleTableSort("date", event.shiftKey)} /><ColumnResizeHandle columnKey="date" label="订货日期" onResizeStart={handleInventoryColumnResizeStart} /></th>
                        <th aria-sort={getColumnAriaSort("delivery_date")} className="relative px-4 py-3 pr-7 font-medium"><SortableColumnLabel label="交货日期" sortRule={getSortRule("delivery_date")} onClick={(event) => handleTableSort("delivery_date", event.shiftKey)} /><ColumnResizeHandle columnKey="delivery_date" label="交货日期" onResizeStart={handleInventoryColumnResizeStart} /></th>
                        <th aria-sort={getColumnAriaSort("supplier")} className="relative px-4 py-3 pr-7 font-medium"><SortableColumnLabel label="供应商" sortRule={getSortRule("supplier")} onClick={(event) => handleTableSort("supplier", event.shiftKey)} /><ColumnResizeHandle columnKey="supplier" label="供应商" onResizeStart={handleInventoryColumnResizeStart} /></th>
                        <th aria-sort={getColumnAriaSort("total_count")} className="relative px-4 py-3 pr-7 text-right font-medium"><SortableColumnLabel label="采购数量" sortRule={getSortRule("total_count")} onClick={(event) => handleTableSort("total_count", event.shiftKey)} /><ColumnResizeHandle columnKey="total_count" label="采购数量" onResizeStart={handleInventoryColumnResizeStart} /></th>
                        <th aria-sort={getColumnAriaSort("handler")} className="relative px-4 py-3 pr-7 font-medium"><SortableColumnLabel label="经手人" sortRule={getSortRule("handler")} onClick={(event) => handleTableSort("handler", event.shiftKey)} /><ColumnResizeHandle columnKey="handler" label="经手人" onResizeStart={handleInventoryColumnResizeStart} /></th>
                        <th aria-sort={getColumnAriaSort("summary")} className="relative px-4 py-3 pr-7 font-medium"><SortableColumnLabel label="摘要" sortRule={getSortRule("summary")} onClick={(event) => handleTableSort("summary", event.shiftKey)} /><ColumnResizeHandle columnKey="summary" label="摘要" onResizeStart={handleInventoryColumnResizeStart} /></th>
                        <th aria-sort={getColumnAriaSort("additional_note")} className="relative px-4 py-3 pr-7 font-medium"><SortableColumnLabel label="附加说明" sortRule={getSortRule("additional_note")} onClick={(event) => handleTableSort("additional_note", event.shiftKey)} /><ColumnResizeHandle columnKey="additional_note" label="附加说明" onResizeStart={handleInventoryColumnResizeStart} /></th>
                        <th aria-sort={getColumnAriaSort("updated_at")} className="relative px-4 py-3 pr-7 font-medium"><SortableColumnLabel label="最后修改时间" sortRule={getSortRule("updated_at")} onClick={(event) => handleTableSort("updated_at", event.shiftKey)} /><ColumnResizeHandle columnKey="updated_at" label="最后修改时间" onResizeStart={handleInventoryColumnResizeStart} /></th>
                      </>
                    ) : inventoryColumnOrder.map((columnKey) => (
                      <th
                        key={columnKey}
                        aria-sort={getColumnAriaSort(columnKey)}
                        onDragOver={(event) => handleInventoryColumnDragOver(event, columnKey)}
                        onDrop={(event) => handleInventoryColumnDrop(event, columnKey)}
                        className={`relative select-none px-4 py-3 pr-7 font-medium transition-colors ${dragOverInventoryColumn === columnKey ? "bg-primary/15 text-primary" : ""
                          } ${draggedInventoryColumn === columnKey ? "opacity-50" : ""}`}
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <button
                            type="button"
                            draggable
                            onDragStart={(event) => handleInventoryColumnDragStart(event, columnKey)}
                            onDragEnd={handleInventoryColumnDragEnd}
                            className="-ml-1 flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground active:cursor-grabbing"
                            aria-label={`拖拽排序${INVENTORY_TABLE_COLUMN_LABELS[columnKey]}`}
                            title="拖拽调整列顺序"
                          >
                            <GripVertical className="size-3.5" />
                          </button>
                          <SortableColumnLabel
                            label={columnKey === "supplier"
                              ? inventoryCounterpartyColumnLabel
                              : columnKey === "warehouse"
                                ? inventoryWarehouseColumnLabel
                                : INVENTORY_TABLE_COLUMN_LABELS[columnKey]}
                            sortRule={getSortRule(columnKey)}
                            onClick={(event) => handleTableSort(columnKey, event.shiftKey)}
                          />
                        </div>
                        <ColumnResizeHandle columnKey={columnKey} label={INVENTORY_TABLE_COLUMN_LABELS[columnKey]} onResizeStart={handleInventoryColumnResizeStart} />
                      </th>
                    ))}
                    <th className="sticky right-0 z-20 w-28 border-l border-border bg-muted px-4 py-3 text-center font-medium shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)]">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {isLoading && items.length === 0 && (
                    <tr>
                      <td colSpan={tableColumnCount} className="px-4 py-12 text-center text-muted-foreground">加载中...</td>
                    </tr>
                  )}
                  {!isLoading && !error && items.length === 0 && (
                    <tr>
                      <td colSpan={tableColumnCount} className="px-4 py-12 text-center text-muted-foreground">
                        {hasFilters ? `没有符合条件的${completionLabel}` : `暂无${completionLabel}`}
                      </td>
                    </tr>
                  )}
                  {!error && items.map((item) => {
                    const isAccountingRow = ACCOUNTING_DOCUMENT_TYPE_SET.has(item.document_type || "")
                    const isTransferRow = TRANSFER_DOCUMENT_TYPES.has(item.document_type || "")
                    const counterparty = isTransferRow ? "" : item.supplier || ""
                    const outboundWarehouse = isTransferRow ? item.supplier || "" : ""
                    return (
                      <tr key={item.row_key || item.id} className={cn("group", isPurchaseOrderTab ? "striped-table-row" : "table-row")}>
                        <td className="px-4 py-3 align-middle">
                          <input
                            type="checkbox"
                            aria-label={`选择单据 ${item.document_number || item.id}`}
                            checked={selectedIds.has(item.id)}
                            onChange={() => handleToggleSelect(item.id)}
                            disabled={isLoading || isSelectingAll || isBatchDeleting}
                            className="h-4 w-4 cursor-pointer rounded border border-input accent-primary"
                          />
                        </td>
                        {isPurchaseDetailSearch ? (
                          <>
                            <td className="px-4 py-3 align-middle font-mono text-xs leading-4 tabular-nums">
                              <CopyableDocumentNumber value={String(item.document_number || item.id)} className="whitespace-nowrap" />
                            </td>
                            <td className="px-4 py-3 align-middle whitespace-nowrap tabular-nums">{item.date || "-"}</td>
                            <td className="px-4 py-3 align-middle whitespace-nowrap tabular-nums">
                              {typeof item.extra_fields?.delivery_date === "string" ? item.extra_fields.delivery_date : "-"}
                            </td>
                            <td className="px-4 py-3 align-middle">
                              <span className="block truncate" title={item.supplier || ""}>{item.supplier || "-"}</span>
                            </td>
                            <td className="px-4 py-3 align-middle font-mono text-xs">
                              <span className="block break-all" title={item.product_code || ""}>{item.product_code || "-"}</span>
                            </td>
                            <td className="px-4 py-3 align-middle">
                              <span className="block whitespace-normal break-words leading-5" title={item.product_name || ""}>{item.product_name || "-"}</span>
                            </td>
                            <td className="px-4 py-3 align-middle">
                              <span className="block truncate" title={[item.color_barcode, item.color_name].filter(Boolean).join(" / ")}>
                                {[item.color_barcode, item.color_name].filter(Boolean).join(" / ") || "-"}
                              </span>
                            </td>
                            {purchaseDetailView === "size_rows" && (
                              <td className="px-4 py-3 text-center align-middle font-mono tabular-nums">{item.size_name || "-"}</td>
                            )}
                            <td className="px-4 py-3 text-right align-middle font-mono font-medium tabular-nums">{item.quantity ?? "-"}</td>
                            <td className="px-4 py-3 text-right align-middle font-mono tabular-nums">{item.unit_price ?? "-"}</td>
                            <td className="px-4 py-3 text-right align-middle font-mono tabular-nums">{item.amount ?? "-"}</td>
                            <td className="px-4 py-3 align-middle whitespace-nowrap text-xs tabular-nums text-muted-foreground" title={item.updated_at || ""}>
                              {formatLastModifiedAt(item.updated_at)}
                            </td>
                          </>
                        ) : isPurchaseOrderTab ? (
                          <>
                            <td className="px-4 py-3 align-middle font-mono text-xs leading-4 tabular-nums">
                              <CopyableDocumentNumber value={String(item.document_number || item.id)} className="whitespace-nowrap" />
                            </td>
                            <td className="px-4 py-3 align-middle whitespace-nowrap tabular-nums">{item.date || "-"}</td>
                            <td className="px-4 py-3 align-middle whitespace-nowrap tabular-nums">
                              {typeof item.extra_fields?.delivery_date === "string" ? item.extra_fields.delivery_date : "-"}
                            </td>
                            <td className="px-4 py-3 align-middle">
                              <span className="block truncate" title={item.supplier || ""}>{item.supplier || "-"}</span>
                            </td>
                            <td className="px-4 py-3 align-middle text-right font-mono tabular-nums">{item.total_count ?? "-"}</td>
                            <td className="px-4 py-3 align-middle">
                              <span className="block truncate" title={item.handler || ""}>{item.handler || "-"}</span>
                            </td>
                            <td className="px-4 py-3 align-middle">
                              <span className="block whitespace-normal break-words leading-5" title={item.summary || ""}>{item.summary || "-"}</span>
                            </td>
                            <td className="px-4 py-3 align-middle">
                              <span className="block whitespace-normal break-words leading-5" title={item.additional_note || ""}>{item.additional_note || "-"}</span>
                            </td>
                            <td className="px-4 py-3 align-middle whitespace-nowrap text-xs tabular-nums text-muted-foreground" title={item.updated_at || ""}>
                              {formatLastModifiedAt(item.updated_at)}
                            </td>
                          </>
                        ) : inventoryColumnOrder.map((columnKey) => {
                          switch (columnKey) {
                            case "document_number":
                              return (
                                <td key={columnKey} className="px-4 py-3 align-middle font-mono text-xs leading-4 tabular-nums">
                                  <CopyableDocumentNumber value={String(item.document_number || item.id)} className="max-w-full" />
                                </td>
                              )
                            case "date":
                              return <td key={columnKey} className="px-4 py-3 align-middle whitespace-nowrap tabular-nums">{item.date || "-"}</td>
                            case "document_type":
                              return (
                                <td key={columnKey} className="px-4 py-3 align-middle whitespace-nowrap">
                                  {item.document_type ? (
                                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${OUTBOUND_DOCUMENT_TYPES.has(item.document_type) ? "bg-red-100 text-red-700"
                                      : INBOUND_DOCUMENT_TYPES.has(item.document_type) ? "bg-green-100 text-green-700"
                                        : "bg-blue-100 text-blue-700"
                                      }`}>
                                      {item.document_type}
                                    </span>
                                  ) : "-"}
                                </td>
                              )
                            case "supplier":
                              return (
                                <td key={columnKey} className="px-4 py-3 align-middle">
                                  <span className="block truncate" title={counterparty}>{counterparty || "-"}</span>
                                </td>
                              )
                            case "total_count":
                              return <td key={columnKey} className="px-4 py-3 align-middle text-right font-mono tabular-nums">{isAccountingRow ? "" : item.total_count || "-"}</td>
                            case "amount":
                              return <td key={columnKey} className="px-4 py-3 align-middle text-right font-mono tabular-nums">{item.amount ?? "-"}</td>
                            case "warehouse":
                              return (
                                <td key={columnKey} className="px-4 py-3 align-middle">
                                  <span className="block whitespace-normal break-words leading-5" title={item.warehouse || ""}>{isAccountingRow ? "" : item.warehouse || "-"}</span>
                                </td>
                              )
                            case "outbound_warehouse":
                              return (
                                <td key={columnKey} className="px-4 py-3 align-middle">
                                  <span className="block whitespace-normal break-words leading-5" title={outboundWarehouse}>{outboundWarehouse || "-"}</span>
                                </td>
                              )
                            case "handler":
                              return (
                                <td key={columnKey} className="px-4 py-3 align-middle">
                                  <span className="block truncate" title={item.handler || ""}>{item.handler || "-"}</span>
                                </td>
                              )
                            case "summary":
                              return (
                                <td key={columnKey} className="px-4 py-3 align-middle">
                                  <span className="block whitespace-normal break-words leading-5" title={item.summary || ""}>{item.summary || "-"}</span>
                                </td>
                              )
                            case "updated_at":
                              return (
                                <td key={columnKey} className="px-4 py-3 align-middle whitespace-nowrap text-xs tabular-nums text-muted-foreground" title={item.updated_at || ""}>
                                  {formatLastModifiedAt(item.updated_at)}
                                </td>
                              )
                          }
                        })}
                        <td className={cn(
                          "sticky right-0 z-10 w-28 border-l border-border px-4 py-3 align-middle shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)] transition-colors",
                          isPurchaseOrderTab ? "bg-(--striped-row-bg)" : "bg-card group-hover:bg-muted",
                        )}>
                          <div className="flex items-center justify-center gap-1">
                            {isPurchasePage ? <Button asChild variant="ghost" size="icon-sm" title="明细">
                              <Link href={purchaseDetailPath(item.id)} scroll={false} prefetch={false} aria-label={`查看采购单 ${item.document_number || item.id} 明细`} onClick={() => openDetail(item.id, item.document_number, item.summary)}>
                                <List className="h-4 w-4" />
                              </Link>
                            </Button> : <Button variant="ghost" size="icon-sm" onClick={() => setDetailDocumentId(item.id)} className="cursor-pointer" title="明细">
                              <List className="h-4 w-4" />
                            </Button>}
                            {canEdit && <Button variant="ghost" size="icon-sm" onClick={() => openEdit(item)} disabled={isPurchasePage && isLoading} className="cursor-pointer" title="编辑">
                              <Edit className="h-4 w-4" />
                            </Button>}
                            {canDelete && <Button variant="ghost" size="icon-sm" onClick={() => setDeleteTarget(item)} className="cursor-pointer" title="删除">
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
                {isPurchaseOrderTab && !isPurchaseDetailSearch && !error && (
                  <tfoot className="border-t-2 border-border bg-muted/60 font-medium">
                    {[
                      { label: "当前页合计", quantity: inventoryTotals.current_page.total_count },
                      { label: "全部合计", quantity: inventoryTotals.all.total_count },
                    ].map(({ label, quantity }) => (
                      <tr key={label}>
                        <td className="px-4 py-3" />
                        {tableColumnKeys.map((columnKey) => columnKey === "document_number" ? (
                          <th key={columnKey} scope="row" className="whitespace-nowrap px-4 py-3 text-left font-medium">{label}</th>
                        ) : (
                          <td key={columnKey} className="whitespace-nowrap px-4 py-3 text-right font-mono tabular-nums">
                            {columnKey === "total_count" && (isLoading ? "—" : quantity)}
                          </td>
                        ))}
                        <td className="sticky right-0 border-l border-border bg-muted/60 px-4 py-3" />
                      </tr>
                    ))}
                  </tfoot>
                )}
                {!isPurchaseOrderTab && !isPurchaseDetailSearch && (
                  <tfoot className="border-t-2 border-border bg-muted/60 font-medium">
                    <tr>
                      <td className="px-4 py-3" />
                      {inventoryColumnOrder.map((columnKey) => (
                        <td key={`current-total-${columnKey}`} className={`whitespace-nowrap px-4 py-3 ${columnKey === inventoryTotalLabelColumn ? "text-left" : "text-right font-mono tabular-nums"}`}>
                          {columnKey === "total_count"
                            ? inventoryTotals.current_page.total_count
                            : columnKey === "amount"
                              ? inventoryTotals.current_page.amount
                              : columnKey === inventoryTotalLabelColumn ? "当前页合计" : ""}
                        </td>
                      ))}
                      <td className="sticky right-0 border-l border-border bg-muted/60 px-4 py-3" />
                    </tr>
                    <tr>
                      <td className="px-4 py-3" />
                      {inventoryColumnOrder.map((columnKey) => (
                        <td key={`all-total-${columnKey}`} className={`whitespace-nowrap px-4 py-3 ${columnKey === inventoryTotalLabelColumn ? "text-left" : "text-right font-mono tabular-nums"}`}>
                          {columnKey === "total_count"
                            ? inventoryTotals.all.total_count
                            : columnKey === "amount"
                              ? inventoryTotals.all.amount
                              : columnKey === inventoryTotalLabelColumn ? "全部合计" : ""}
                        </td>
                      ))}
                      <td className="sticky right-0 border-l border-border bg-muted/60 px-4 py-3" />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-3">
                <Pagination className="mx-0 w-auto">
                  <PaginationContent>
                    <PaginationItem>
                      <PaginationPrevious
                        text="上一页"
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className={page <= 1 ? "pointer-events-none opacity-50" : "cursor-pointer"}
                      />
                    </PaginationItem>
                    {pageRange.map((p, i) =>
                      p === "ellipsis" ? (
                        <PaginationItem key={`ellipsis-${i}`}>
                          <PaginationEllipsis />
                        </PaginationItem>
                      ) : (
                        <PaginationItem key={p}>
                          <PaginationLink
                            isActive={p === page}
                            onClick={() => p !== page && setPage(p)}
                            className={p === page ? "cursor-default" : "cursor-pointer"}
                          >
                            {p}
                          </PaginationLink>
                        </PaginationItem>
                      )
                    )}
                    <PaginationItem>
                      <PaginationNext
                        text="下一页"
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className={page >= totalPages ? "pointer-events-none opacity-50" : "cursor-pointer"}
                      />
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>
                <div className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground whitespace-nowrap">
                  <span>跳至</span>
                  <input
                    type="number"
                    min={1}
                    max={totalPages}
                    className="h-8 w-16 rounded-md border border-input bg-card px-2 text-center text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        const target = parseInt((e.target as HTMLInputElement).value, 10)
                        if (target >= 1 && target <= totalPages) setPage(target)
                      }
                    }}
                  />
                  <span>页</span>
                </div>
              </div>
            )}

            {/* Total summary footer */}
            <div className="text-center text-xs text-muted-foreground">
              {completionLabel}共 {total} 条 · 第 {total === 0 ? 0 : (page - 1) * pageSize + 1}-{Math.min(page * pageSize, total)} 条
            </div>
          </>
        </Tabs>
      </div>

      {/* Form Dialog */}
      <Dialog open={formOpen && (editingId === null ? canCreate : canEdit)} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{formMode === "create" ? (isPurchaseOrderTab ? "新增采购单" : "新增经营历程") : (formData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE ? "编辑采购单" : "编辑经营历程")}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4 py-2">
            {/* Date */}
            <div className="space-y-1.5">
              <Label htmlFor="form-date">{formData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE ? "订货日期" : "日期"}</Label>
              <DatePicker
                id="form-date"
                value={formData.date || ""}
                onValueChange={(nextDate) => setFormData((prev) => ({ ...prev, date: nextDate }))}
                className="flex h-9 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
              />
            </div>
            {!isPurchaseOrderTab && (
              <div className="space-y-1.5">
                <Label htmlFor="form-doc-type">单据类型</Label>
                <Select
                  value={formData.document_type || ""}
                  onChange={(e) => setFormData((prev) => ({
                    ...prev,
                    document_type: e.target.value,
                    supplier: "",
                    detail_subject: "",
                    detail_amount: "",
                    detail_remark: "",
                    delivery_date: e.target.value === PURCHASE_ORDER_DOCUMENT_TYPE ? prev.delivery_date : "",
                  }))}
                >
                  <option value="">请选择</option>
                  {documentTypeOptions.map((dt) => (<option key={dt} value={dt}>{dt}</option>))}
                </Select>
              </div>
            )}
            {formData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE && (
              <div className="space-y-1.5">
                <Label htmlFor="form-delivery-date">交货日期</Label>
                <DatePicker
                  id="form-delivery-date"
                  value={formData.delivery_date || ""}
                  min={formData.date || undefined}
                  onValueChange={(nextDate) => setFormData((prev) => ({ ...prev, delivery_date: nextDate }))}
                  className="flex h-9 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="form-handler">经手人</Label>
              <Input id="form-handler" value={formData.handler || ""} onChange={(e) => setFormData((prev) => ({ ...prev, handler: e.target.value }))} placeholder="经手人" readOnly={formData.document_type !== PURCHASE_ORDER_DOCUMENT_TYPE && Boolean(accountHandler)} />
            </div>
            {!isFormStockAdjustment && (
              <div className="space-y-1.5">
                <Label htmlFor="form-supplier">{isFormAccounting ? "单位全名" : isFormTransfer ? "出货仓库" : isFormWholesale ? "收货客户" : "供应商"}</Label>
                <HierarchicalSelect
                  value={formData.supplier || ""}
                  options={formCounterpartyHierarchicalOptions}
                  showSelectedPath={isPurchaseOrderTab || formMode !== "edit"}
                  onChange={(nextValue) => setFormData((prev) => ({ ...prev, supplier: nextValue }))}
                  placeholder={isFormAccounting ? (isFormPayable ? "选择品牌后选供应商" : "选择品牌后选一般客户") : isFormTransfer ? "选择品牌后选出货仓库" : isFormWholesale ? "选择品牌后选收货客户" : "选择品牌后选供应商"}
                />
              </div>
            )}
            {/* Warehouse */}
            {!isFormAccounting && (
              <div className="space-y-1.5">
                <Label htmlFor="form-warehouse">{isFormStockAdjustment ? "仓库" : isFormTransfer ? "入货仓库" : isFormWholesale ? "发货仓库" : "仓库"}</Label>
                <HierarchicalSelect
                  value={formData.warehouse || ""}
                  options={warehouseHierarchicalOptions}
                  showSelectedPath={isPurchaseOrderTab || formMode !== "edit"}
                  onChange={(nextValue) => setFormData((prev) => ({ ...prev, warehouse: nextValue }))}
                  placeholder={isFormStockAdjustment ? "选择品牌后选仓库" : isFormTransfer ? "选择品牌后选入货仓库" : isFormWholesale ? "选择品牌后选发货仓库" : "选择品牌后选仓库"}
                />
              </div>
            )}
            {/* Summary - full width */}
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="form-summary">摘要</Label>
              <Input
                id="form-summary"
                value={formData.summary || ""}
                onChange={(e) => setFormData((prev) => ({ ...prev, summary: e.target.value }))}
                placeholder="摘要"
              />
            </div>
            {formData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE && (
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="form-additional-note">附加说明</Label>
                <textarea
                  id="form-additional-note"
                  value={formData.additional_note || ""}
                  onChange={(e) => setFormData((prev) => ({ ...prev, additional_note: e.target.value }))}
                  placeholder="附加说明"
                  rows={3}
                  className="flex min-h-20 w-full resize-y rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
                />
              </div>
            )}
            {shouldShowAccountingInlineDetail && (
              <div className="col-span-2 rounded-lg border border-border bg-muted/20 p-3">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <p className="text-sm font-medium">单据明细</p>
                  <span className="text-xs text-muted-foreground">保存单据时自动生成</span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="form-detail-subject">费用项目名 / 科目</Label>
                    <AccountSubjectSelect
                      id="form-detail-subject"
                      value={formData.detail_subject || ""}
                      subjects={accountSubjectOptions}
                      onValueChange={(nextValue) => setFormData((prev) => ({ ...prev, detail_subject: nextValue }))}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="form-detail-amount">{formData.document_type?.includes("减少") ? "减少金额" : "增加金额"}</Label>
                    <Input
                      id="form-detail-amount"
                      type="number"
                      step="0.01"
                      value={formData.detail_amount || ""}
                      onChange={(e) => setFormData((prev) => ({ ...prev, detail_amount: e.target.value }))}
                      placeholder="0.00"
                    />
                  </div>
                  <div className="col-span-2 space-y-1.5">
                    <Label htmlFor="form-detail-remark">明细备注</Label>
                    <Input
                      id="form-detail-remark"
                      value={formData.detail_remark || ""}
                      onChange={(e) => setFormData((prev) => ({ ...prev, detail_remark: e.target.value }))}
                      placeholder="可选"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={isSaving} className="cursor-pointer">取消</Button>
            <Button onClick={handleSave} disabled={isSaving} className="cursor-pointer">{isSaving ? "保存中..." : "保存"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={canImport && importDialogOpen}
        onOpenChange={(open) => {
          if (!isImporting || importTaskId) setImportDialogOpen(open)
        }}
      >
        <DialogContent className={cn("flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0", importValidation ? "max-w-4xl" : "max-w-2xl")}>
          <DialogHeader className="shrink-0 gap-1.5 border-b border-border/70 px-5 py-5 sm:px-6">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1.5">
                <DialogTitle className="text-lg">{isPurchaseOrderTab ? "导入采购单" : "导入单据明细"}</DialogTitle>
                <DialogDescription className="text-xs leading-5">{isPurchaseOrderTab ? "上传采购单 Excel，后台预检查完成后，核对结果并确认导入。" : "选择导入方式并上传 Excel，系统将检查单据与重复记录。"}</DialogDescription>
              </div>
              <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-muted/40 text-muted-foreground"><FileSpreadsheet className="size-5" aria-hidden="true" /></span>
            </div>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6" aria-busy={isImporting && !importTaskNotice}>
          {importTaskNotice && (
            <InventoryImportTaskStatus
              notice={importTaskNotice}
              taskId={importTaskId}
              isChecking={isImportTaskChecking}
              onCheck={() => checkImportTaskRef.current?.()}
              onResolveMissing={() => resolveImportTaskRef.current?.()}
            />
          )}
          {importError && (
            <InventoryImportError key={importError} message={importError} validation={importValidation} brands={inventoryBrandOptions} />
          )}
          {!isPurchaseOrderTab && (
            <div role="group" aria-label="导入方式" className="grid grid-cols-2 gap-1 rounded-xl border border-border/60 bg-muted/50 p-1">
              {([{ value: "existing", label: "普通导入", description: "填写单据信息，上传商品明细", icon: Upload }, { value: "template", label: "按模板导入", description: "按标准模板，批量识别单据", icon: FileSpreadsheet }] as const).map((option) => (
                <button key={option.value} type="button" aria-label={option.label} aria-pressed={importMode === option.value} onClick={() => changeImportMode(option.value)} disabled={isImporting || Boolean(importTaskId)} className={cn("min-w-0 cursor-pointer rounded-lg px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50", importMode === option.value ? "bg-background text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:bg-background/50 hover:text-foreground")}>
                  <span className="flex items-center gap-2"><option.icon className="size-4 shrink-0" aria-hidden="true" /><span className="text-sm font-semibold">{option.label}</span>{importMode === option.value && <Check className="ml-auto size-3.5" aria-hidden="true" />}</span>
                  <span className="mt-1 hidden text-[11px] leading-4 text-muted-foreground sm:block">{option.description}</span>
                </button>
              ))}
            </div>
          )}
          {importMode === "template" && !isPurchaseOrderTab ? (
            <div className="space-y-5">
              <section aria-label="下载导入模板" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">下载模板</h3>
                  <span className="text-[11px] text-muted-foreground">下载模板 → 填写并上传 → 预检查</span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {UNIVERSAL_TEMPLATE_OPTIONS.map((option) => (
                    <button key={option.kind} type="button" disabled={isImporting || Boolean(importTaskId)} aria-label={"下载" + option.label + "模板"} onClick={() => {
                      const link = document.createElement("a")
                      link.href = buildInventoryTemplateUrl(option.kind)
                      link.rel = "noopener"
                      link.click()
                    }} className="group flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border/80 bg-card px-3 py-3 text-left shadow-xs outline-none transition-colors hover:border-foreground/25 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50">
                      <FileSpreadsheet className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">{option.label}</span>
                      <Download className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </section>
              <div className="space-y-2 rounded-xl border border-border/70 bg-muted/20 p-3.5">
                <div className="flex items-center gap-2"><Label htmlFor="inventory-template-brand" className="text-sm font-medium">备用品牌</Label><span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">选填</span></div>
                <Select id="inventory-template-brand" aria-describedby="inventory-template-brand-hint" value={templateBrand} disabled={isImporting || Boolean(importTaskId)} onChange={(event) => { setTemplateBrand(event.target.value); setImportError("") }} className="bg-background">
                  <option value="">不设置（优先自动识别）</option>
                  {templateBrandOptions.map(({ value, label }) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </Select>
                <p id="inventory-template-brand-hint" className="text-xs leading-5 text-muted-foreground">优先从往来单位或仓库识别品牌，仅在无法识别时使用此设置。</p>
              </div>
              <InventoryImportUpload key="template" file={importFile} disabled={isImporting || Boolean(importTaskId)} onFileChange={handleImportFileSelection} />
              {templatePreview && (
                <div className="space-y-3 rounded-lg border p-3">
                  <p className="text-sm">共 {templatePreview.total} 张单据；日期、摘要、类型、往来单位及仓库均相同的 {templatePreview.conflicts.length} 张需确认。</p>
                  {templatePreview.kind !== "accounting" && (
                    <p className="text-xs text-muted-foreground">
                      已自动识别品牌 {Object.keys(templatePreview.brand_by_key).length} 张；无法识别 {templatePreview.unresolved_brand_keys.length} 张。
                    </p>
                  )}
                  {templatePreview.conflicts.map((conflict) => {
                    const decision = templateDecisions[conflict.key]
                    return (
                      <div key={conflict.key} className="space-y-2 border-t pt-3 text-sm">
                        <p>{conflict.date} · {conflict.document_type}</p>
                        <p className="text-muted-foreground">摘要：{conflict.summary}；{conflict.existing_number ? `已有单据：${conflict.existing_number}` : "与本次导入的其他单据匹配字段相同"}</p>
                        <Select disabled={isImporting || Boolean(importTaskId)} value={decision?.action ?? ""} onChange={(event) => {
                          const action = event.target.value as "overwrite" | "new" | "skip"
                          setTemplateDecisions((previous) => ({ ...previous, [conflict.key]: { action, new_summary: previous[conflict.key]?.new_summary ?? "" } }))
                          setImportError("")
                        }}>
                          <option value="">请选择处理方式</option>
                          {conflict.can_merge && <option value="overwrite">覆盖已有单据（替换原明细，保留编号）</option>}
                          <option value="new">另增一张单据（修改摘要）</option>
                          <option value="skip">取消该单据（其他单据继续导入）</option>
                        </Select>
                        {decision?.action === "new" && (
                          <Input disabled={isImporting || Boolean(importTaskId)} value={decision.new_summary ?? ""} placeholder="请输入不同于原摘要的新摘要" onChange={(event) => setTemplateDecisions((previous) => ({ ...previous, [conflict.key]: { action: "new", new_summary: event.target.value } }))} />
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 py-2">
              {!isImportPurchaseOrder && (
                <>
                  <div className="space-y-1.5">
                    <Label>{importFormData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE ? "订货日期" : "单据日期"}</Label>
                    <DatePicker
                      aria-label="导入单据日期"
                      value={importFormData.date}
                      onValueChange={(nextDate) => { setImportError(""); setImportFormData((prev) => ({ ...prev, date: nextDate })) }}
                      className="flex h-9 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
                    />
                  </div>
                  {!isPurchaseOrderTab && (
                    <div className="space-y-1.5">
                      <Label>单据类型</Label>
                      <Select
                        value={importFormData.document_type}
                        onChange={(e) => { setImportError(""); setImportFormData((prev) => ({ ...prev, document_type: e.target.value, supplier: "" })) }}
                      >
                        <option value="">请选择</option>
                        {detailImportDocumentTypeOptions.map((dt) => (<option key={dt} value={dt}>{dt}</option>))}
                      </Select>
                    </div>
                  )}
                  {importFormData.document_type === PURCHASE_ORDER_DOCUMENT_TYPE && (
                    <div className="space-y-1.5">
                      <Label>交货日期</Label>
                      <DatePicker
                        aria-label="导入交货日期"
                        value={importFormData.delivery_date}
                        min={importFormData.date || undefined}
                        onValueChange={(nextDate) => { setImportError(""); setImportFormData((prev) => ({ ...prev, delivery_date: nextDate })) }}
                        className="flex h-9 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-ring/35"
                      />
                    </div>
                  )}
                  {!isImportStockAdjustment && (
                    <div className="space-y-1.5">
                      <Label>{isImportTransfer ? "出货仓库" : isImportWholesale ? "收货客户" : "供货单位"}</Label>
                      <HierarchicalSelect
                        value={importFormData.supplier}
                        options={importCounterpartyHierarchicalOptions}
                        showSelectedPath={false}
                        onChange={(nextValue) => setImportFormData((prev) => ({ ...prev, supplier: nextValue }))}
                        onTouched={() => setImportError("")}
                        placeholder={isImportTransfer ? "选择品牌后选出货仓库" : isImportWholesale ? "选择品牌后选收货客户" : "选择品牌后选供货单位"}
                      />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label>{isImportStockAdjustment ? "仓库" : isImportTransfer ? "入货仓库" : isImportWholesale ? "发货仓库" : isImportPurchaseOrder ? "收货仓库（选填）" : "收货仓库"}</Label>
                    <HierarchicalSelect
                      value={importFormData.warehouse}
                      options={warehouseHierarchicalOptions}
                      showSelectedPath={false}
                      onChange={(nextValue) => setImportFormData((prev) => ({ ...prev, warehouse: nextValue }))}
                      onTouched={() => setImportError("")}
                      placeholder={isImportStockAdjustment ? "选择品牌后选仓库" : isImportTransfer ? "选择品牌后选入货仓库" : isImportWholesale ? "选择品牌后选发货仓库" : "选择品牌后选收货仓库"}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>经手人</Label>
                    <Input value={importFormData.handler} onChange={(e) => { setImportError(""); setImportFormData((prev) => ({ ...prev, handler: e.target.value })) }} placeholder="经手人" />
                  </div>
                  <div className="col-span-2 space-y-1.5">
                    <Label>摘要</Label>
                    <Input value={importFormData.summary} onChange={(e) => { setImportError(""); setImportFormData((prev) => ({ ...prev, summary: e.target.value })) }} placeholder="摘要" />
                  </div>
                </>
              )}
              <div className="col-span-2 space-y-3">
                {isPurchaseOrderTab && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/20 px-3 py-2.5">
                    <span className="text-xs text-muted-foreground">首次导入？先下载采购单模板</span>
                    <Button type="button" variant="outline" size="sm" onClick={handleDownloadPurchaseTemplate} disabled={isImporting || Boolean(importTaskId)} className="h-8 shrink-0 text-xs"><Download className="size-3.5" aria-hidden="true" /><span className="ml-1.5">模版下载</span></Button>
                  </div>
                )}
                <InventoryImportUpload file={importFile} disabled={isImporting || Boolean(importTaskId)} onFileChange={handleImportFileSelection} />
                {purchasePreview && (
                  <div className="col-span-2 space-y-3 rounded-lg border p-3">
                    <p className="text-sm">共 {purchasePreview.total} 张单据；日期、摘要、类型、往来单位及仓库均相同的 {purchasePreview.conflicts.length} 张需确认。{purchasePreview.conflicts.length === 0 ? "预检查通过，请确认导入。" : ""}</p>
                    {purchasePreview.conflicts.length > 0 && (
                      <PurchaseImportConflicts
                        conflicts={purchasePreview.conflicts}
                        decisions={purchaseDecisions}
                        disabled={isImporting || Boolean(importTaskId)}
                        onDecisionsChange={(update) => {
                          setPurchaseDecisions(update)
                          setImportError("")
                        }}
                      />
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
          </div>
          <DialogFooter className="shrink-0 flex-wrap justify-between gap-3 border-t border-border/70 bg-muted/20 px-5 py-4 sm:px-6">
            {importTaskNotice ? (
              <p className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">{importTaskId ? "关闭弹窗不影响结果核验，请勿重复提交。" : "文件提交中，请等待接收确认。"}</p>
            ) : (
              <p role="status" aria-live="polite" className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">{isImporting ? "正在处理，请查看任务状态" : !importFile ? "选择 Excel 文件后开始检查" : isPurchasePage ? purchasePreview ? "预检查完成，请核对结果后确认导入" : "后台预检查，确认后再写入数据" : importMode === "template" && !isPurchaseOrderTab ? templatePreview ? "预检查完成，请核对结果后确认导入" : "先预检查，确认后再写入数据" : purchasePreview ? "请处理重复单据后确认导入" : "预检查通过后将自动导入"}</p>
            )}
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" onClick={() => setImportDialogOpen(false)} disabled={isImporting && !importTaskId} className="h-9 px-4">关闭</Button>
              <Button type="button" onClick={() => void (importMode === "template" && !isPurchaseOrderTab ? handleTemplateImport() : handleImport())} disabled={isImporting || Boolean(importTaskId) || !importFile} className="h-9 min-w-24 gap-1.5 px-4">
                {isImporting ? <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ClipboardCheck className="size-4" aria-hidden="true" />}
                {importTaskId ? "等待结果" : isImporting ? "处理中..." : importMode === "template" && !isPurchaseOrderTab ? templatePreview ? "确认导入" : "预检查" : purchasePreview ? "确认导入" : "预检查"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={requirementsDialogOpen}
        onOpenChange={(open) => {
          setRequirementsDialogOpen(open)
          if (!open) setRequirementsError("")
        }}
      >
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>订单要求</DialogTitle>
          </DialogHeader>
          {requirementsError && (
            <Alert className="border-destructive/30 bg-destructive/5 text-destructive">
              <AlertDescription>{requirementsError}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-4 py-2 md:grid-cols-[12rem_1fr]">
            <div className="space-y-1.5">
              <Label>品牌</Label>
              <Select
                value={selectedRequirementBrand}
                onChange={(event) => {
                  setRequirementsError("")
                  handleRequirementBrandChange(event.target.value)
                }}
                disabled={isRequirementsLoading || isSavingRequirement || !canEditRequirements}
              >
                {PURCHASE_REQUIREMENT_BRAND_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>内容</Label>
              <textarea
                value={isRequirementsLoading ? "加载中..." : currentRequirementContent}
                onChange={(event) => {
                  setRequirementsError("")
                  setRequirementDrafts((prev) => ({
                    ...prev,
                    [selectedRequirementBrand]: event.target.value,
                  }))
                }}
                disabled={isRequirementsLoading || isSavingRequirement}
                className="min-h-[28rem] w-full resize-y rounded-lg border border-input bg-card px-3 py-2 text-sm leading-6 shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-70"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRequirementsDialogOpen(false)} disabled={isSavingRequirement} className="cursor-pointer">取消</Button>
            {canEditRequirements && <Button onClick={handleSavePurchaseRequirement} disabled={isRequirementsLoading || isSavingRequirement} className="cursor-pointer">
              {isSavingRequirement ? "保存中..." : "保存"}
            </Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {!isPurchasePage && (
        <Dialog open={canEdit && costDialogOpen} onOpenChange={setCostDialogOpen}>
          <DialogContent className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>批量改成本价</DialogTitle>
            </DialogHeader>
            {costError && (
              <Alert className="border-destructive/30 bg-destructive/5 text-destructive">
                <AlertDescription>{costError}</AlertDescription>
              </Alert>
            )}
            <div className="grid grid-cols-1 gap-4 py-2 sm:grid-cols-2">
              <DateRangeControl
                className="sm:col-span-2"
                start={costFormData.date_start}
                end={costFormData.date_end}
                onStartChange={(value) => {
                    setCostError("")
                    setCostDocumentNumbers([])
                    setCostDocumentOptions([])
                    setCostDocumentOptionsError("")
                    setIsCostDocumentOptionsLoading(false)
                    setCostFormData((prev) => ({ ...prev, date_start: value }))
                }}
                onEndChange={(value) => {
                    setCostError("")
                    setCostDocumentNumbers([])
                    setCostDocumentOptions([])
                    setCostDocumentOptionsError("")
                    setIsCostDocumentOptionsLoading(false)
                    setCostFormData((prev) => ({ ...prev, date_end: value }))
                }}
              />
              <div className="space-y-1.5">
                <Label>单据类型</Label>
                <Select
                  value={costFormData.document_type}
                  onChange={(e) => {
                    setCostError("")
                    setCostDocumentNumbers([])
                    setCostDocumentOptions([])
                    setCostDocumentOptionsError("")
                    setIsCostDocumentOptionsLoading(false)
                    setCostFormData((prev) => ({ ...prev, document_type: e.target.value }))
                  }}
                >
                  <option value="">筛选单据类型</option>
                  <option value="进货单">进货单</option>
                  <option value="进货退货单">进货退货单</option>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="flex items-center gap-2">
                  单据编号（可多选）
                  {isCostDocumentOptionsLoading ? <RefreshCw className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
                </Label>
                <SearchableMultiFilterInput
                  values={costDocumentNumbers}
                  options={costDocumentNumberOptions}
                  onChange={(values) => { setCostError(""); setCostDocumentNumbers(values) }}
                  placeholder={isCostDocumentOptionsLoading ? "正在加载单据编号..." : "输入单据编号搜索"}
                  emptyText={costFormData.date_start && costFormData.date_end ? "所选条件下没有匹配单据" : "请先选择开始和结束日期"}
                />
                {costDocumentOptionsError ? <p className="text-xs text-destructive">单据编号加载失败：{costDocumentOptionsError}</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label>货号</Label>
                <Input
                  value={costFormData.product_code}
                  onChange={(e) => { setCostError(""); setCostFormData((prev) => ({ ...prev, product_code: e.target.value })) }}
                  placeholder="例如 C2221633DO"
                />
              </div>
              <div className="space-y-1.5">
                <Label>新单价</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={costFormData.unit_price}
                  onChange={(e) => { setCostError(""); setCostFormData((prev) => ({ ...prev, unit_price: e.target.value })) }}
                  placeholder="例如 129.00"
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label>批量货号和新单价</Label>
                <textarea
                  value={costFormData.batch_text}
                  onChange={(e) => { setCostError(""); setCostFormData((prev) => ({ ...prev, batch_text: e.target.value })) }}
                  placeholder={"每行一个：货号,新单价\nC2221633DO,129\nC2221633DJ,135"}
                  className="min-h-28 w-full resize-y rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
                />
              </div>
              <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground sm:col-span-2">
                只会更新日期、单据类型、单据编号和货号共同命中的明细；未指定单据编号时处理该范围内全部匹配单据。金额按数量 × 新单价重算，单据总金额会自动重算。
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCostDialogOpen(false)} disabled={isUpdatingCosts} className="cursor-pointer">取消</Button>
              <Button onClick={handleBatchUpdateCosts} disabled={isUpdatingCosts || isCostDocumentOptionsLoading} className="cursor-pointer">{isUpdatingCosts ? "更新中..." : "确认更新"}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={canDelete && recycleOpen} onOpenChange={setRecycleOpen}>
        <DialogContent className="max-w-[min(95vw,1280px)]">
          <DialogHeader>
            <div className="flex items-center justify-between gap-3">
              <DialogTitle>{isPurchasePage ? "采购单回收站" : "进销存回收站"}</DialogTitle>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setRecycleOpen(false)}
                className="h-8 w-8 cursor-pointer"
                aria-label={isPurchasePage ? "关闭采购单回收站" : "关闭进销存回收站"}
                title="关闭"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              删除的{isPurchasePage ? "采购单" : "进销存单据"}会在这里保留 10 天，超过 10 天后自动彻底删除。
            </div>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="min-w-[1120px] w-full table-fixed text-sm">
                <colgroup>
                  <col className="w-12" />
                  <col className="w-36" />
                  <col className="w-28" />
                  <col className="w-32" />
                  <col className="w-52" />
                  <col className="w-64" />
                  <col className="w-40" />
                  <col className="w-20" />
                  <col className="w-28" />
                </colgroup>
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-muted-foreground">
                    <th className="w-10 px-3 py-2 font-medium">
                      <input
                        type="checkbox"
                        checked={allRecycleSelected}
                        disabled={recycleItems.length === 0 || isRecycleLoading || recycleActionBusy}
                        onChange={handleToggleRecycleSelectAll}
                        className="h-4 w-4 cursor-pointer rounded border border-input accent-primary"
                        aria-label={`选择当前页全部${isPurchasePage ? "采购单" : "进销存"}回收站单据`}
                      />
                    </th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">单据编号</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">日期</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">单据类型</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">单位全名</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">摘要</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">删除时间</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">剩余</th>
                    <th className="sticky right-0 z-20 w-28 border-l border-border bg-muted px-3 py-2 text-right font-medium whitespace-nowrap shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)]">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {isRecycleLoading && (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-muted-foreground">加载中...</td>
                    </tr>
                  )}
                  {!isRecycleLoading && recycleItems.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-muted-foreground">
                        {isPurchasePage ? "采购单回收站暂无单据" : "进销存回收站暂无单据"}
                      </td>
                    </tr>
                  )}
                  {!isRecycleLoading && recycleItems.map((item) => (
                    <tr key={item.id} className="group hover:bg-muted/30">
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={selectedRecycleIds.has(item.id)}
                          disabled={recycleActionBusy || isRestoringId === item.id}
                          onChange={() => handleToggleRecycleSelect(item.id)}
                          className="h-4 w-4 cursor-pointer rounded border border-input accent-primary"
                          aria-label={`选择回收站单据 ${item.document_number || item.id}`}
                        />
                      </td>
                      <td className="px-3 py-2 font-mono text-xs whitespace-nowrap truncate">
                        <CopyableDocumentNumber value={String(item.document_number || item.id)} />
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{item.date || "-"}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{item.document_type || "-"}</td>
                      <td className="px-3 py-2 truncate whitespace-nowrap" title={item.supplier || ""}>{item.supplier || "-"}</td>
                      <td className="px-3 py-2 truncate whitespace-nowrap" title={item.summary || ""}>{item.summary || "-"}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs">{formatDeletedAt(item.deleted_at)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{remainingRecycleDays(item.deleted_at)}</td>
                      <td className="sticky right-0 z-10 w-28 border-l border-border bg-card px-3 py-2 text-right shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)] transition-colors group-hover:bg-muted">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleRestoreRecord(item.id)}
                          disabled={isRestoringId === item.id || recycleActionBusy}
                          className="cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span className="ml-1.5">{isRestoringId === item.id ? "恢复中..." : "恢复"}</span>
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
              <span>
                共 {recycleTotal} 条
                {selectedRecycleIds.size > 0 && <span className="ml-2 font-medium text-foreground">已选 {selectedRecycleIds.size} 项</span>}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {selectedRecycleIds.size > 0 && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleBatchRestore}
                      disabled={recycleActionBusy || isRecycleLoading}
                      className="cursor-pointer"
                    >
                      <RefreshCw className={`h-4 w-4 ${isBatchRestoring ? "animate-spin" : ""}`} />
                      <span className="ml-1.5">{isBatchRestoring ? "恢复中..." : `批量恢复 (${selectedRecycleIds.size})`}</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => setRecycleBatchDeleteOpen(true)}
                      disabled={recycleActionBusy || isRecycleLoading}
                      className="cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                      <span className="ml-1.5">{isRecycleBatchDeleting ? "删除中..." : `批量彻底删除 (${selectedRecycleIds.size})`}</span>
                    </Button>
                  </>
                )}
                <RecycleBinPagination
                  key={String(recycleOpen) + ":" + mode}
                  page={recyclePage}
                  totalPages={recycleTotalPages}
                  onPageChange={setRecyclePage}
                  disabled={isRecycleLoading || recycleActionBusy || recycleTotal === 0}
                />
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={canDelete && deleteTarget !== null}
        title="确认删除"
        description={`确定把单据编号 ${deleteTarget?.document_number || deleteTarget?.id} 移入回收站？10 天内可以恢复。`}
        confirmLabel={isDeleting ? "处理中..." : "移入回收站"}
        variant="destructive"
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={canDelete && batchDeleteOpen}
        title="确认批量删除"
        description={`确定把跨页选中的 ${batchDeleteIds.length} 张单据移入回收站？包含其他页面已选择的单据，不仅是当前页。只处理本次已选中的单据，10 天内可以恢复。`}
        confirmLabel={isBatchDeleting ? "处理中..." : "移入回收站"}
        variant="destructive"
        onConfirm={handleBatchDeleteConfirm}
        onCancel={() => setBatchDeleteOpen(false)}
      />

      <ConfirmDialog
        open={canDelete && recycleBatchDeleteOpen}
        title="确认彻底删除"
        description={`确定彻底删除回收站中选中的 ${selectedRecycleIds.size} 条单据？删除后无法恢复。`}
        confirmLabel={isRecycleBatchDeleting ? "删除中..." : "彻底删除"}
        variant="destructive"
        onConfirm={handleRecycleBatchDeleteConfirm}
        onCancel={() => setRecycleBatchDeleteOpen(false)}
      />

      <MessageDialog
        open={messageOpen}
        title={messageContent.title}
        description={messageContent.description}
        onClose={() => setMessageOpen(false)}
      />

      {operationLogOpen && <OperationLogDialog
        module={isPurchasePage ? "purchase" : "inventory"}
        title={isPurchasePage ? "采购单管理操作日志" : "经营历程操作日志"}
        open={operationLogOpen}
        onOpenChange={setOperationLogOpen}
        warehouseOptions={warehouseSelectOptions}
      />}

      {detailDocumentId !== null && <InventoryDetailPanel
        canCreate={canCreate}
        canEdit={canEdit}
        canDelete={canDelete}
        canImport={canImport}
        record={detailRecord}
        suppliers={supplierOptions}
        onClose={() => setDetailDocumentId(null)}
        onTotalChanged={() => setReloadToken((t) => t + 1)}
      />}
    </div>
  )
}
