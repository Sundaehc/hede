"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react"
import { useCrossTabRefresh } from "@/lib/use-cross-tab-refresh"
import { AlertCircle, Check, Copy, Plus, Trash2, Edit, X, Upload, Search, Printer, Settings2, ChevronLeft, ChevronRight, Filter, LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EU_TO_MILLIMETER_SIZE, MILLIMETER_TO_EU_SIZE } from "@/lib/purchase-size"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { AccountSubjectSelect } from "@/components/inventory-admin/account-subject-select"
import { ArchiveUnitPriceMenu } from "@/components/inventory-admin/archive-unit-price-menu"
import { SizeGroupSelect } from "@/components/inventory-admin/size-group-select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ConfirmDialog, MessageDialog } from "@/components/confirm-dialog"
import {
  DEFAULT_PURCHASE_PRINT_TEMPLATE,
  PurchasePrintTemplateEditor,
} from "@/components/inventory-admin/purchase-print-template-editor"
import { cancelLabelsWithLocalAgent, LocalLabelPrintError, printLabelsWithLocalAgent } from "@/lib/local-label-print"
import { getPurchasePrintToday } from "@/lib/purchase-print-date"
import { copyTextareaText } from "@/lib/copy-textarea"
import { useAccountPreferenceState } from "@/lib/session-query-state"
import { DEFAULT_PURCHASE_DETAIL_COLUMN_ORDER, DEFAULT_PURCHASE_DETAIL_COLUMN_WIDTHS, PURCHASE_DETAIL_COLUMNS, normalizePurchaseDetailColumnOrder, normalizePurchaseDetailColumnWidths, purchaseDetailColumnWidthLimits, type PurchaseDetailColumnKey } from "@/lib/purchase-detail-columns"
import { PurchaseDetailColumnSettings } from "./purchase-detail-column-settings"
import { PurchaseDetailColumnResizeHandle } from "./purchase-detail-column-resize-handle"
import {
  getPurchasePrintTemplate,
  listPurchasePrintTemplates,
  createPurchasePrintTemplate,
  updatePurchasePrintTemplate,
  setDefaultPurchasePrintTemplate,
  deletePurchasePrintTemplate,
  listDetails,
  listInventoryDetailUnitPriceOptions,
  listInventoryPrintLabels,
  lookupInventoryDetail,
  listInventoryDetailCandidates,
  listSizeGroupOptions,
  createDetail,
  updateDetail,
  updateInventoryRecord,
  deleteDetail,
  batchDeleteDetails,
  replaceDetailsFromExcel,
  savePurchasePrintTemplate,
  listInventoryAccountSubjects,
  ApiError,
  type InventoryRecord,
  type InventoryDetail,
  type InventoryDetailUnitPriceOption,
  type InventoryDetailCandidate,
  type InventoryPrintLabel,
  type PurchasePrintTemplateConfig,
  type PurchasePrintTemplate,
  type SupplierItem,
  type InventoryAccountSubject,
} from "@/lib/api"
import type { SizeGroup } from "@/lib/types"
import type { ProductImportValidation } from "@/lib/product-import-validation"
import { InventoryImportError } from "@/components/inventory-admin/inventory-import-error"

function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message || `请求失败（${error.status}）`
  if (error instanceof Error) return error.message
  return "发生未知错误"
}

const EMPTY_DETAIL: Record<string, string> = {
  product_identity_id: "",
  product_code: "",
  product_name: "",
  color_spec: "",
  color_barcode: "",
  color_name: "",
  image_code: "",
  factory_code: "",
  style_code: "",
  inner_color_code: "",
  upper_material: "",
  lining_material: "",
  outsole_material: "",
  insole_material: "",
  shoe_box_spec: "",
  execution_standard: "",
  quantity: "",
  unit_price: "",
  amount: "",
  remark: "",
}

const PURCHASE_ORDER_DOCUMENT_TYPE = "进货订单"
const PURCHASE_DETAIL_EXTRA_FIELDS = [
  { key: "image_code", label: "图片" },
  { key: "factory_code", label: "工厂货号" },
  { key: "style_code", label: "款号（鞋内丝印）" },
  { key: "inner_color_code", label: "色号（鞋内丝印）" },
  { key: "upper_material", label: "鞋面材质" },
  { key: "lining_material", label: "内里材质" },
  { key: "outsole_material", label: "大底材质" },
  { key: "insole_material", label: "鞋垫材质" },
  { key: "shoe_box_spec", label: "鞋盒规格" },
  { key: "execution_standard", label: "执行标准" },
] as const
type PurchaseDetailExtraKey = (typeof PURCHASE_DETAIL_EXTRA_FIELDS)[number]["key"]

const EU_SIZE_COLUMNS = ["35", "36", "37", "38", "39", "40", "41", "42", "43", "44"]
const MILLIMETER_SIZE_COLUMNS = ["220", "225", "230", "235", "240", "245", "250", "255", "260", "265", "270", "275", "280", "285"]
const EU_SIZE_BRANDS = new Set(["smiley", "ni", "nike"])
const MILLIMETER_SIZE_BRANDS = new Set(["cbanner_mens", "cbanner_womens", "yandou", "eblan"])
const ACCOUNTING_DOCUMENT_TYPES = new Set(["应付款减少", "应付款增加", "应收款减少", "应收款增加"])
const DETAIL_PAGE_SIZE = 100
const BLANK_UNIT_PRICE_FILTER_VALUE = "__blank__"

type Props = {
  record: InventoryRecord | null
  suppliers: SupplierItem[]
  onClose: () => void
  onTotalChanged: () => void
  onDocumentUpdated?: (record: InventoryRecord) => void
  presentation?: "drawer" | "page"
  readOnly?: boolean
  canCreate?: boolean
  canEdit?: boolean
  canDelete?: boolean
  canImport?: boolean
  canPrint?: boolean
  canEditPrintTemplate?: boolean
}

function PurchaseDocumentNote({ record, onUpdated }: {
  record: InventoryRecord
  onUpdated?: (record: InventoryRecord) => void
}) {
  const formId = useId()
  const [editing, setEditing] = useState<Pick<InventoryRecord, "summary" | "additional_note"> | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const note = record.additional_note?.trim()

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing || !onUpdated || saving) return
    const form = new FormData(event.currentTarget)
    const payload: Record<string, string> = {}
    for (const key of ["summary", "additional_note"] as const) {
      const value = String(form.get(key) ?? "").trim()
      if (value !== (editing[key] ?? "").replace(/\r\n?/g, "\n").trim()) payload[key] = value
    }
    if (!Object.keys(payload).length) {
      setEditing(null)
      return
    }
    setSaving(true)
    setError("")
    try {
      const { item } = await updateInventoryRecord(record.id, payload)
      onUpdated(item)
      setEditing(null)
    } catch (error) {
      setError(getErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-start gap-x-3 gap-y-1 text-sm">
      <dl className="flex min-w-0 items-start gap-2 leading-6">
        <dt className="shrink-0 font-medium">附加说明</dt>
        <dd className="max-h-24 min-w-0 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
          {note ? <span className="text-base font-semibold text-foreground">{note}</span> : "无"}
        </dd>
      </dl>
      {onUpdated && (
        <Button type="button" size="sm" variant="outline" className="h-6 gap-1.5 px-2 text-xs" onClick={() => {
          setError("")
          setEditing({ summary: record.summary, additional_note: record.additional_note })
        }}>
          <Edit className="size-3" />
          编辑单据信息
        </Button>
      )}
      {editing && onUpdated && (
        <Dialog open onOpenChange={(open) => { if (!open && !saving) setEditing(null) }}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>编辑单据信息</DialogTitle>
              <DialogDescription>单据 {record.document_number || record.id}</DialogDescription>
            </DialogHeader>
            <form onSubmit={save} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-summary`}>摘要</Label>
                <Input id={`${formId}-summary`} name="summary" defaultValue={editing.summary ?? ""} disabled={saving} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-note`}>附加说明</Label>
                <textarea
                  id={`${formId}-note`}
                  name="additional_note"
                  defaultValue={editing.additional_note ?? ""}
                  disabled={saving}
                  rows={4}
                  className="flex min-h-20 w-full resize-y rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
                />
              </div>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={saving} onClick={() => setEditing(null)}>取消</Button>
                <Button type="submit" disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

function formatComputedNumber(value: number): string {
  if (!Number.isFinite(value)) return ""
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "")
}

function expandPrintLabels(items: InventoryPrintLabel[]): InventoryPrintLabel[] {
  return items.flatMap((item) =>
    Array.from({ length: Math.max(0, Math.trunc(item.copies)) }, () => ({
      ...item,
    })),
  )
}

function sumSizeQuantities(values: Record<string, string>, sizeColumns: string[]): string {
  const total = sizeColumns.reduce((sum, size) => {
    const value = Number.parseFloat(values[size] || "0")
    return Number.isFinite(value) ? sum + value : sum
  }, 0)
  return total > 0 ? formatComputedNumber(total) : ""
}

function computeAmount(quantity: string, unitPrice: string): string {
  const qty = Number.parseFloat(quantity || "0")
  const price = Number.parseFloat(unitPrice || "0")
  if (!Number.isFinite(qty) || !Number.isFinite(price) || !quantity || !unitPrice) return ""
  return (qty * price).toFixed(2)
}

function unitPriceOptionKey(option: InventoryDetailUnitPriceOption): string {
  return option.value ?? BLANK_UNIT_PRICE_FILTER_VALUE
}

function unitPriceOptionLabel(option: InventoryDetailUnitPriceOption): string {
  return option.value ?? "（空白）"
}

function isNiSupplierName(name: string | null | undefined) {
  const value = (name || "").trim()
  return /(^|[（(\s])NI($|[）)\s])/i.test(value)
}

function isSmileySupplierName(name: string | null | undefined) {
  const value = (name || "").trim()
  return value.includes("笑脸")
}

function inferInventorySizeBrand(record: InventoryRecord | null, suppliers: SupplierItem[]) {
  const supplierName = (record?.supplier || "").trim()
  const supplier = suppliers.find((item) => item.name === supplierName)
  const brand = supplier?.brand || ""
  if (isNiSupplierName(supplierName) || isNiSupplierName(supplier?.name)) return "ni"
  if (isSmileySupplierName(supplierName) || isSmileySupplierName(supplier?.name)) return "smiley"
  if (brand === "ni") return brand
  if (brand && MILLIMETER_SIZE_BRANDS.has(brand)) return brand
  if (brand === "smiley") return brand
  const warehouseContext = `${record?.warehouse || ""}`.toLowerCase()
  if (warehouseContext.includes("ni")) return "ni"
  if (warehouseContext.includes("笑脸") || warehouseContext.includes("smiley")) return "smiley"
  if (warehouseContext.includes("伊伴")) return "eblan"
  if (warehouseContext.includes("烟斗")) return "yandou"
  if (warehouseContext.includes("女鞋")) return "cbanner_womens"
  if (warehouseContext.includes("男鞋")) return "cbanner_mens"
  return "cbanner_mens"
}

function getSizeColumns(brand: string) {
  return EU_SIZE_BRANDS.has(brand.toLowerCase()) ? EU_SIZE_COLUMNS : MILLIMETER_SIZE_COLUMNS
}

function getSizeQuantity(values: Record<string, string> | null | undefined, size: string, brand: string) {
  if (!values) return ""
  if (values[size]) return values[size]
  if (!EU_SIZE_BRANDS.has(brand.toLowerCase())) {
    const euSize = MILLIMETER_TO_EU_SIZE[size]
    return euSize ? values[euSize] || "" : ""
  }
  const millimeterSize = EU_TO_MILLIMETER_SIZE[size]
  return millimeterSize ? values[millimeterSize] || "" : ""
}

function normalizeSizeQuantitiesForBrand(values: Record<string, string> | null | undefined, brand: string) {
  const next: Record<string, string> = {}
  for (const size of getSizeColumns(brand)) {
    const value = getSizeQuantity(values, size, brand)
    if (value) next[size] = value
  }
  return next
}

function sortPurchaseSizeLabels(values: Iterable<string>) {
  return Array.from(new Set(Array.from(values).map((value) => value.trim()).filter(Boolean))).sort((left, right) => {
    const leftNumber = Number(left)
    const rightNumber = Number(right)
    if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) return leftNumber - rightNumber
    if (Number.isFinite(leftNumber)) return -1
    if (Number.isFinite(rightNumber)) return 1
    return left.localeCompare(right, "zh-CN")
  })
}

function parsePurchaseSizeLabels(value: string | null | undefined) {
  if (!value) return []
  return sortPurchaseSizeLabels(value.split("|").flatMap((item) => item.split(/[，,、/／\s]+/)))
}

function getPurchaseSizeQuantity(values: Record<string, string> | null | undefined, size: string) {
  if (!values) return ""
  if (values[size]) return values[size]
  const millimeterSize = EU_TO_MILLIMETER_SIZE[size]
  if (millimeterSize && values[millimeterSize]) return values[millimeterSize]
  const euSize = MILLIMETER_TO_EU_SIZE[size]
  return euSize ? values[euSize] || "" : ""
}

function normalizeSizeQuantitiesForColumns(values: Record<string, string> | null | undefined, sizeColumns: string[]) {
  const next: Record<string, string> = {}
  for (const size of sizeColumns) {
    const value = getPurchaseSizeQuantity(values, size)
    if (value) next[size] = value
  }
  return next
}

function getPurchaseDetailSizeColumns(item: InventoryDetail) {
  const savedLabels = parsePurchaseSizeLabels(item.extra_fields?.size_labels)
  if (savedLabels.length) return savedLabels
  const quantityLabels = Object.keys(item.size_quantities || {})
  return sortPurchaseSizeLabels(quantityLabels)
}

function getPurchaseDetailExtra(item: InventoryDetail, key: PurchaseDetailExtraKey) {
  return item.extra_fields?.[key] || ""
}

function buildPurchaseExtraFields(formData: Record<string, string>, sizeRange: string, sizeLabels: string[]) {
  const fields = PURCHASE_DETAIL_EXTRA_FIELDS.reduce<Record<string, string>>((values, field) => {
    values[field.key] = formData[field.key] || ""
    return values
  }, {})
  fields.style_code = fields.image_code || fields.style_code || ""
  if (sizeRange) fields.size_range = sizeRange
  if (sizeLabels.length) fields.size_labels = sizeLabels.join("|")
  return fields
}

function emptyPurchaseExtraFields() {
  return PURCHASE_DETAIL_EXTRA_FIELDS.reduce<Record<string, string>>((fields, field) => {
    fields[field.key] = ""
    return fields
  }, {})
}

function candidateSubtitle(candidate: InventoryDetailCandidate) {
  return [
    candidate.original_sku && candidate.original_sku !== candidate.product_code ? `原始货号 ${candidate.original_sku}` : "",
    candidate.color_name,
    candidate.factory_code ? `工厂货号 ${candidate.factory_code}` : "",
  ].filter(Boolean).join(" · ")
}

function purchaseColumnValue(item: InventoryDetail, key: PurchaseDetailColumnKey) {
  switch (key) {
    case "product_code": return item.product_code || "-"
    case "archive_product_name": return item.archive_product_name || "-"
    case "remark": return item.remark || "-"
    case "image_code": return getPurchaseDetailExtra(item, "image_code") || item.product_code || "-"
    case "style_code": return getPurchaseDetailExtra(item, "image_code") || getPurchaseDetailExtra(item, "style_code") || "-"
    case "color_name": return item.color_name || item.color_spec || "-"
    case "quantity": return item.quantity || "-"
    case "unit_price": return item.unit_price || "-"
    case "amount": return item.amount || "-"
    case "sizes": return ""
    case "inner_color_code": return getPurchaseDetailExtra(item, key) || ""
    default: return getPurchaseDetailExtra(item, key) || "-"
  }
}

function CopyablePurchaseCode({ code }: { code: string }) {
  const [copyState, setCopyState] = useState<"copied" | "failed" | null>(null)

  useEffect(() => {
    if (!copyState) return
    const timeout = window.setTimeout(() => setCopyState(null), 2000)
    return () => window.clearTimeout(timeout)
  }, [copyState])

  const Icon = copyState === "copied" ? Check : copyState === "failed" ? AlertCircle : Copy
  const feedback = copyState === "copied" ? "已复制货号" : copyState === "failed" ? "复制失败，请重试" : ""

  return (
    <>
      <button
        type="button"
        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded px-0.5 text-left hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        aria-label={`复制货号 ${code}`}
        title={feedback || `复制货号 ${code}`}
        onClick={async (event) => {
          event.stopPropagation()
          const button = event.currentTarget
          const previousFocus = document.activeElement
          const textarea = document.createElement("textarea")
          textarea.value = code
          textarea.readOnly = true
          textarea.tabIndex = -1
          textarea.className = "pointer-events-none fixed top-0 left-0 size-px opacity-0"
          document.body.appendChild(textarea)
          try {
            setCopyState(await copyTextareaText(textarea) ? "copied" : "failed")
          } finally {
            const restoreFocus = document.activeElement === textarea
            textarea.remove()
            if (restoreFocus) {
              const target = previousFocus instanceof HTMLElement && previousFocus.isConnected
                ? previousFocus
                : button
              target.focus({ preventScroll: true })
            }
          }
        }}
      >
        <span className="min-w-0 truncate">{code}</span>
        <Icon
          aria-hidden="true"
          className={`size-3.5 shrink-0 ${copyState === "copied" ? "text-emerald-600 dark:text-emerald-400" : copyState === "failed" ? "text-destructive" : "text-muted-foreground"}`}
        />
      </button>
      <span role="status" className="sr-only">{feedback}</span>
    </>
  )
}

function PurchaseDetailSearch({ value, onSearch }: { value: string; onSearch: (code: string) => void }) {
  const [input, setInput] = useState(value)
  const inputRef = useRef<HTMLInputElement>(null)
  const query = input.trim()

  useEffect(() => {
    if (query === value) return
    const timer = window.setTimeout(() => onSearch(query), 250)
    return () => window.clearTimeout(timer)
  }, [query, value, onSearch])

  function clear() {
    setInput("")
    onSearch("")
    inputRef.current?.focus()
  }

  return (
    <div className="relative w-48 max-w-full">
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        type="search"
        aria-label="按货号搜索"
        placeholder="按货号搜索"
        autoComplete="off"
        value={input}
        className="h-8 px-8 text-sm text-foreground [&::-webkit-search-cancel-button]:hidden"
        onChange={(event) => {
          setInput(event.target.value)
          if (!event.target.value.trim()) onSearch("")
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === "Enter") onSearch(query)
          if (event.key === "Escape" && input) {
            event.preventDefault()
            event.stopPropagation()
            clear()
          }
        }}
      />
      {input && (
        <Button
          type="button" variant="ghost" size="icon"
          className="absolute top-1 right-1 size-6 text-muted-foreground"
          aria-label="清空货号搜索" onClick={clear}
        >
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  )
}

export function InventoryDetailPanel({
  record, suppliers, onClose, onTotalChanged, onDocumentUpdated, presentation = "drawer", readOnly = false,
  canCreate = !readOnly, canEdit = !readOnly, canDelete = !readOnly, canImport = !readOnly,
  canPrint = true, canEditPrintTemplate = true,
}: Props) {
  const documentId = record?.id ?? null
  const documentType = record?.document_type || ""
  const isAccountingDocument = ACCOUNTING_DOCUMENT_TYPES.has(documentType)
  const isPurchaseOrder = documentType === PURCHASE_ORDER_DOCUMENT_TYPE
  const accountingAmountLabel = documentType.includes("减少") ? "减少金额" : "增加金额"
  const inventorySizeBrand = useMemo(() => inferInventorySizeBrand(record, suppliers), [record, suppliers])
  const sizeColumns = useMemo(() => getSizeColumns(inventorySizeBrand), [inventorySizeBrand])
  const [items, setItems] = useState<InventoryDetail[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [detailPage, setDetailPage] = useState(1)
  const [codeFilter, setCodeFilter] = useState<{ documentId: number; code: string } | null>(null)
  const detailCode = isPurchaseOrder && codeFilter?.documentId === documentId ? codeFilter.code : ""
  const tableScrollRef = useRef<HTMLDivElement>(null)
  const [detailCount, setDetailCount] = useState<number | "error" | null>(null)
  const detailTotal = typeof detailCount === "number" ? detailCount : 0
  const [unitPriceValues, setUnitPriceValues] = useState<string[] | null>(null)
  const [unitPriceFilterOpen, setUnitPriceFilterOpen] = useState(false)
  const [unitPriceFilterError, setUnitPriceFilterError] = useState("")
  const [unitPriceOptionSearch, setUnitPriceOptionSearch] = useState("")
  const [unitPriceOptions, setUnitPriceOptions] = useState<InventoryDetailUnitPriceOption[]>([])
  const [unitPriceOptionsLoading, setUnitPriceOptionsLoading] = useState(false)
  const [unitPriceOptionsLoaded, setUnitPriceOptionsLoaded] = useState(false)
  const [unitPriceOptionsTruncated, setUnitPriceOptionsTruncated] = useState(false)
  const [unitPriceDraftValues, setUnitPriceDraftValues] = useState<string[]>([])
  const detailRequestIdRef = useRef(0)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [storedColumnOrder, setColumnOrder] = useAccountPreferenceState<PurchaseDetailColumnKey[]>("purchase-order:detail-columns:v1", DEFAULT_PURCHASE_DETAIL_COLUMN_ORDER)
  const columnOrder = useMemo(() => normalizePurchaseDetailColumnOrder(storedColumnOrder), [storedColumnOrder])
  const [storedColumnWidths, setColumnWidths] = useAccountPreferenceState("purchase-order:detail-column-widths:v1", DEFAULT_PURCHASE_DETAIL_COLUMN_WIDTHS)
  const savedColumnWidths = useMemo(() => normalizePurchaseDetailColumnWidths(storedColumnWidths), [storedColumnWidths])
  const [resizingColumn, setResizingColumn] = useState<{ documentId: number | null; key: PurchaseDetailColumnKey; width: number } | null>(null)
  const columnWidths = resizingColumn?.documentId === documentId
    ? { ...savedColumnWidths, [resizingColumn.key]: resizingColumn.width } : savedColumnWidths
  const commitColumnWidth = (key: PurchaseDetailColumnKey, width: number) => {
    setColumnWidths((current) => ({ ...normalizePurchaseDetailColumnWidths(current), [key]: width }))
    setResizingColumn(null)
  }
  const [columnSettingsOpen, setColumnSettingsOpen] = useState(false)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const [replaceFile, setReplaceFile] = useState<File | null>(null)
  const [isReplacing, setIsReplacing] = useState(false)
  const [importRevision, setImportRevision] = useState(0)
  const [replaceValidation, setReplaceValidation] = useState<ProductImportValidation | null>(null)

  const [formOpen, setFormOpen] = useState(false)
  const [formError, setFormError] = useState("")
  const [formMode, setFormMode] = useState<"create" | "edit">("create")
  const [formData, setFormData] = useState<Record<string, string>>({ ...EMPTY_DETAIL })
  const [sizeQuantities, setSizeQuantities] = useState<Record<string, string>>({})
  const [purchaseSizeRange, setPurchaseSizeRange] = useState("")
  const [purchaseSizeColumns, setPurchaseSizeColumns] = useState<string[]>([])
  const purchaseSizeInputRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const purchaseQuantityInputRef = useRef<HTMLInputElement>(null)
  const [isLookupLoading, setIsLookupLoading] = useState(false)
  const [lookupToken, setLookupToken] = useState(0)
  const lookupInputVersionRef = useRef(0)
  const lookupSourceCodeRef = useRef("")
  const lookupReasonRef = useRef<"code" | "quantity">("code")
  const productCodeRootRef = useRef<HTMLDivElement>(null)
  const [productCandidates, setProductCandidates] = useState<InventoryDetailCandidate[]>([])
  const [isCandidateLoading, setIsCandidateLoading] = useState(false)
  const [candidateOpen, setCandidateOpen] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const priceArchiveCode = (formData.product_code || "").trim()
  const [subjects, setSubjects] = useState<InventoryAccountSubject[]>([])
  const [sizeGroups, setSizeGroups] = useState<SizeGroup[]>([])

  const purchaseTableSizeColumns = useMemo(
    () => sortPurchaseSizeLabels(items.flatMap((item) => getPurchaseDetailSizeColumns(item))),
    [items],
  )
  const tableSizeColumns = purchaseTableSizeColumns
  const firstVisibleColumn = columnOrder.find((key) => key !== "sizes" || tableSizeColumns.length > 0)
  const formSizeColumns = purchaseSizeColumns
  const detailColumnCount = isAccountingDocument ? 6 : isPurchaseOrder ? 18 + tableSizeColumns.length : 9 + tableSizeColumns.length
  const unitPriceDraftValueSet = useMemo(() => new Set(unitPriceDraftValues), [unitPriceDraftValues])
  const visibleUnitPriceOptions = useMemo(() => {
    const query = unitPriceOptionSearch.trim().toLocaleLowerCase("zh-CN")
    return unitPriceOptions
      .filter((option) => !query || unitPriceOptionLabel(option).toLocaleLowerCase("zh-CN").includes(query))
      .toSorted((left, right) => {
        if (left.value === null) return right.value === null ? 0 : -1
        if (right.value === null) return 1
        return Number(right.value) - Number(left.value)
      })
  }, [unitPriceOptionSearch, unitPriceOptions])
  const selectedUnitPriceValues = useMemo(() => {
    const matchingValues = new Set(visibleUnitPriceOptions.map(unitPriceOptionKey))
    return unitPriceOptions.map(unitPriceOptionKey)
      .filter((value) => matchingValues.has(value) && unitPriceDraftValueSet.has(value))
  }, [unitPriceDraftValueSet, unitPriceOptions, visibleUnitPriceOptions])
  const allVisibleUnitPriceOptionsSelected = visibleUnitPriceOptions.length > 0
    && visibleUnitPriceOptions.every((option) => unitPriceDraftValueSet.has(unitPriceOptionKey(option)))
  const hasUnitPriceFilter = unitPriceValues !== null

  const [deleteTarget, setDeleteTarget] = useState<InventoryDetail | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [printState, setPrintState] = useState<{
    documentId: number | null
    phase: "idle" | "preparing" | "sending" | "sent" | "cancelling"
  }>({ documentId, phase: "idle" })
  const printPhase = printState.documentId === documentId ? printState.phase : "idle"
  const setPrintPhase = (phase: typeof printState.phase) => setPrintState({ documentId, phase })
  if (printState.documentId !== documentId) setPrintState({ documentId, phase: "idle" })
  const printJobRef = useRef<{
    requestId: string
    controller: AbortController
    sending: boolean
    busy: boolean
    cancelling: boolean
  } | null>(null)
  const isPrinting = printPhase === "preparing" || printPhase === "sending" || printPhase === "cancelling"
  const [printTemplate, setPrintTemplate] = useState<PurchasePrintTemplateConfig>(DEFAULT_PURCHASE_PRINT_TEMPLATE)
  const [printTemplates, setPrintTemplates] = useState<PurchasePrintTemplate[]>([])
  const [selectedPrintTemplateKey, setSelectedPrintTemplateKey] = useState("")
  const [selectedPrintTemplateName, setSelectedPrintTemplateName] = useState("默认模板")
  const [printTemplateOpen, setPrintTemplateOpen] = useState(false)
  const [productionDateSelection, setProductionDateSelection] = useState<{
    documentId: number | null
    value: string
  }>({ documentId, value: "" })
  if (productionDateSelection.documentId !== documentId) {
    setProductionDateSelection({ documentId, value: "" })
  }
  const productionDate = productionDateSelection.documentId === documentId && productionDateSelection.value
    ? productionDateSelection.value
    : getPurchasePrintToday()
  const handleProductionDateChange = (value: string) => {
    setProductionDateSelection({ documentId, value: value || getPurchasePrintToday() })
  }
  const [isPrintTemplateLoading, setIsPrintTemplateLoading] = useState(false)
  const [messageOpen, setMessageOpen] = useState(false)
  const [messageContent, setMessageContent] = useState({ title: "", description: "" })

  useEffect(() => {
    return () => {
      printJobRef.current?.controller.abort()
      printJobRef.current = null
    }
  }, [documentId])

  const searchDetails = useCallback((code: string) => {
    if (!documentId || code === detailCode) return
    detailRequestIdRef.current += 1
    setCodeFilter(code ? { documentId, code } : null)
    setDetailPage(1)
    setSelectedIds(new Set())
    setIsLoading(true)
    setItems([])
    if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0
  }, [documentId, detailCode])

  const load = useCallback(async () => {
    if (!documentId) return
    const requestId = ++detailRequestIdRef.current
    setIsLoading(true)
    try {
      const res = await listDetails(documentId, {
        page: detailPage,
        pageSize: DETAIL_PAGE_SIZE,
        productCode: detailCode || undefined,
        unitPriceValues: unitPriceValues || undefined,
      })
      if (requestId !== detailRequestIdRef.current) return
      const lastPage = Math.max(1, Math.ceil(res.total / DETAIL_PAGE_SIZE))
      if (res.total > 0 && detailPage > lastPage) {
        setDetailPage(lastPage)
        return
      }
      setItems(res.items)
      setDetailCount(res.total)
      setSelectedIds((current) => {
        if (current.size === 0) return current
        const existingIds = new Set(res.items.map((item) => item.id))
        const next = new Set(Array.from(current).filter((id) => existingIds.has(id)))
        return next.size === current.size ? current : next
      })
    } catch {
      if (requestId !== detailRequestIdRef.current) return
      setItems([])
      setDetailCount("error")
      setSelectedIds(new Set())
    } finally {
      if (requestId === detailRequestIdRef.current) setIsLoading(false)
    }
  }, [detailPage, documentId, detailCode, unitPriceValues])

  useCrossTabRefresh(["inventory", "products"], () => { void load(); onTotalChanged() },
    !documentId || formOpen || isSaving || isReplacing || isDeleting
    || deleteTarget !== null || batchDeleteOpen || printTemplateOpen || unitPriceFilterOpen || columnSettingsOpen)

  useEffect(() => {
    setSelectedIds(new Set())
    setReplaceValidation(null)
    setDetailPage(1)
    setCodeFilter(null)
    setDetailCount(null)
    setUnitPriceValues(null)
    setUnitPriceFilterOpen(false)
    setUnitPriceFilterError("")
    setUnitPriceOptionSearch("")
    setUnitPriceOptions([])
    setUnitPriceOptionsLoaded(false)
    setUnitPriceOptionsTruncated(false)
    setUnitPriceDraftValues([])
    setPrintTemplateOpen(false)
    setSelectedPrintTemplateKey("")
    setColumnSettingsOpen(false)
  }, [documentId])

  useEffect(() => { void load() }, [load, importRevision])

  useEffect(() => {
    if (!unitPriceFilterOpen || !documentId) return
    let cancelled = false
    setUnitPriceOptionsLoading(true)
    setUnitPriceOptionsLoaded(false)
    setUnitPriceFilterError("")
    void listInventoryDetailUnitPriceOptions(documentId, { limit: 5000 })
      .then((result) => {
        if (cancelled) return
        setUnitPriceOptions(result.items)
        setUnitPriceOptionsLoaded(true)
        setUnitPriceOptionsTruncated(result.truncated)
        const availableValues = result.items.map(unitPriceOptionKey)
        const availableValueSet = new Set(availableValues)
        setUnitPriceDraftValues(
          unitPriceValues === null
            ? availableValues
            : unitPriceValues.filter((value) => availableValueSet.has(value)),
        )
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setUnitPriceOptions([])
        setUnitPriceOptionsLoaded(false)
        setUnitPriceOptionsTruncated(false)
        setUnitPriceDraftValues([])
        setUnitPriceFilterError(getErrorMessage(error))
      })
      .finally(() => {
        if (!cancelled) setUnitPriceOptionsLoading(false)
      })
    return () => { cancelled = true }
  }, [documentId, unitPriceFilterOpen, unitPriceValues])

  const applyUnitPriceFilter = () => {
    if (unitPriceOptionsLoading || !unitPriceOptionsLoaded) {
      if (!unitPriceOptionsLoading) setUnitPriceFilterError("单价选项尚未加载成功，请重试")
      return
    }
    const availableValues = unitPriceOptions.map(unitPriceOptionKey)
    const selectedValues = selectedUnitPriceValues
    if (availableValues.length > 0 && selectedValues.length === 0) {
      setUnitPriceFilterError("请至少选择一个单价")
      return
    }
    setUnitPriceFilterError("")
    const allSelected = !unitPriceOptionsTruncated && selectedValues.length === availableValues.length
    setUnitPriceValues(allSelected ? null : selectedValues)
    setDetailPage(1)
    setUnitPriceFilterOpen(false)
  }

  const toggleUnitPriceOption = (value: string) => {
    setUnitPriceDraftValues((current) => {
      const next = new Set(current)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return Array.from(next)
    })
    setUnitPriceFilterError("")
  }

  const toggleAllVisibleUnitPriceOptions = () => {
    const visibleValues = visibleUnitPriceOptions.map(unitPriceOptionKey)
    setUnitPriceDraftValues((current) => {
      const next = new Set(current)
      if (allVisibleUnitPriceOptionsSelected) visibleValues.forEach((value) => next.delete(value))
      else visibleValues.forEach((value) => next.add(value))
      return Array.from(next)
    })
    setUnitPriceFilterError("")
  }

  const invertVisibleUnitPriceOptions = () => {
    const visibleValues = visibleUnitPriceOptions.map(unitPriceOptionKey)
    setUnitPriceDraftValues((current) => {
      const next = new Set(current)
      visibleValues.forEach((value) => {
        if (next.has(value)) next.delete(value)
        else next.add(value)
      })
      return Array.from(next)
    })
    setUnitPriceFilterError("")
  }

  const clearUnitPriceFilter = () => {
    setUnitPriceValues(null)
    setUnitPriceFilterError("")
    setUnitPriceOptionSearch("")
    setUnitPriceDraftValues(unitPriceOptions.map(unitPriceOptionKey))
    setDetailPage(1)
    setUnitPriceFilterOpen(false)
  }

  const loadSubjects = useCallback(async () => {
    try {
      const res = await listInventoryAccountSubjects()
      setSubjects(res.items)
    } catch {
      setSubjects([])
    }
  }, [])

  useEffect(() => {
    if (isAccountingDocument) void loadSubjects()
  }, [isAccountingDocument, loadSubjects])

  useEffect(() => {
    if (!formOpen || isAccountingDocument) return
    let cancelled = false
    void listSizeGroupOptions()
      .then((result) => {
        if (!cancelled) setSizeGroups(result.items)
      })
      .catch(() => {
        if (!cancelled) setSizeGroups([])
      })
    return () => { cancelled = true }
  }, [formOpen, isAccountingDocument])

  const showMessage = (title: string, description: string) => {
    setMessageContent({ title, description })
    setMessageOpen(true)
  }

  const openCreate = () => {
    setFormError("")
    setIsLookupLoading(false)
    setFormMode("create")
    setFormData({ ...EMPTY_DETAIL })
    setSizeQuantities({})
    setPurchaseSizeRange("")
    setPurchaseSizeColumns([])
    setLookupToken(0)
    lookupInputVersionRef.current += 1
    lookupSourceCodeRef.current = ""
    setProductCandidates([])
    setCandidateOpen(false)
    setEditingId(null)
    setFormOpen(true)
  }

  const openEdit = (item: InventoryDetail) => {
    setFormError("")
    setIsLookupLoading(false)
    setFormMode("edit")
    setEditingId(item.id)
    setFormData({
      product_identity_id: item.product_identity_id ? String(item.product_identity_id) : "",
      product_code: item.product_code || "",
      product_name: item.product_name || "",
      color_spec: item.color_spec || "",
      color_barcode: item.color_barcode || "",
      color_name: item.color_name || "",
      ...emptyPurchaseExtraFields(),
      ...(item.extra_fields || {}),
      quantity: item.quantity || "",
      unit_price: item.unit_price || "",
      amount: String(item.amount ?? ""),
      remark: item.remark || "",
    })
    const detailSizeColumns = getPurchaseDetailSizeColumns(item)
    setPurchaseSizeRange(item.extra_fields?.size_range || "")
    setPurchaseSizeColumns(detailSizeColumns)
    setSizeQuantities(
      detailSizeColumns.length > 0
        ? normalizeSizeQuantitiesForColumns(item.size_quantities, detailSizeColumns)
        : normalizeSizeQuantitiesForBrand(item.size_quantities, inventorySizeBrand),
    )
    setLookupToken(0)
    lookupInputVersionRef.current += 1
    lookupSourceCodeRef.current = item.product_code || ""
    setProductCandidates([])
    setCandidateOpen(false)
    setFormOpen(true)
  }

  const handleProductCodeInput = (value: string, options: { resetPurchaseFields: boolean }) => {
    const { resetPurchaseFields } = options
    lookupInputVersionRef.current += 1
    lookupSourceCodeRef.current = value
    lookupReasonRef.current = "code"
    if (!isPurchaseOrder && formMode === "edit") setIsLookupLoading(Boolean(value.trim()))
    setLookupToken((token) => token + 1)
    setSizeQuantities({})
    setPurchaseSizeRange("")
    setPurchaseSizeColumns([])
    setCandidateOpen(true)
    setFormData((prev) => ({
      ...prev,
      product_identity_id: "",
      product_code: value,
      ...(isPurchaseOrder ? { remark: "" } : {}),
      ...(resetPurchaseFields ? emptyPurchaseExtraFields() : {}),
      ...(resetPurchaseFields ? {
        color_barcode: "",
        color_name: "",
        color_spec: "",
      } : {}),
      quantity: "",
      amount: "",
    }))
  }

  const handleCandidateSelect = (candidate: InventoryDetailCandidate) => {
    handleProductCodeInput(candidate.product_code, { resetPurchaseFields: true })
    setCandidateOpen(false)
    setProductCandidates([])
  }

  const handleSizeGroupChange = (sizeRange: string) => {
    const sizeGroup = sizeGroups.find((item) => item.name === sizeRange)
    const sizeLabels = sizeGroup
      ? sortPurchaseSizeLabels(sizeGroup.items.map((item) => item.size_name))
      : []
    setPurchaseSizeRange(sizeRange)
    setPurchaseSizeColumns(sizeLabels)
    setSizeQuantities({})
    setFormData((prev) => ({ ...prev, quantity: "", amount: "" }))
  }

  const changeUnitPrice = (price: string) => {
    setFormData((prev) => ({
      ...prev,
      unit_price: price,
      amount: computeAmount(prev.quantity || "", price),
    }))
  }

  const handleSave = async () => {
    setFormError("")
    if (!documentId || (formMode === "edit" && editingId === null)) {
      setFormError("单据或明细不存在，请刷新后重试")
      return
    }
    if (isAccountingDocument && (!formData.product_name?.trim() || !formData.amount?.trim())) {
      setFormError("请填写科目和金额")
      return
    }
    setIsSaving(true)
    try {
      const payload = isAccountingDocument
        ? {
            product_code: "",
            product_name: formData.product_name,
            amount: formData.amount,
            remark: formData.remark,
          }
        : {
            ...formData,
            color_spec: formData.color_name || formData.color_spec,
            size_quantities: sizeQuantities,
            extra_fields: buildPurchaseExtraFields(formData, purchaseSizeRange, purchaseSizeColumns),
          }
      if (formMode === "create") {
        await createDetail(documentId, payload)
      } else if (editingId !== null) {
        await updateDetail(documentId, editingId, payload)
      }
      setFormOpen(false)
      await load()
      onTotalChanged()
    } catch (e) {
      setFormError(getErrorMessage(e))
    } finally {
      setIsSaving(false)
    }
  }

  const handleSubjectSelect = (subjectName: string) => {
    setFormError("")
    setFormData((prev) => ({
      ...prev,
      product_name: subjectName,
      product_code: "",
    }))
  }

  useEffect(() => {
    if (isAccountingDocument || !formOpen || lookupToken === 0) return
    const productCode = (lookupSourceCodeRef.current || formData.product_code || "").trim()
    if (!productCode) {
      setSizeQuantities({})
      return
    }
    const inputVersion = lookupInputVersionRef.current
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setIsLookupLoading(true)
      try {
        const res = await lookupInventoryDetail({
          productCode,
          quantity: formData.quantity || undefined,
          brand: inventorySizeBrand,
          documentId: documentId || undefined,
        })
        if (
          controller.signal.aborted
          || inputVersion !== lookupInputVersionRef.current
          || productCode !== lookupSourceCodeRef.current.trim()
          || !res.item.matched_product
        ) return
        const item = res.item
        const lookupSizeColumns = sortPurchaseSizeLabels(item.size_labels || [])
        const resolvedPurchaseSizeColumns = lookupSizeColumns.length
          ? lookupSizeColumns
          : sortPurchaseSizeLabels(Object.keys(item.size_quantities || {}))
        setPurchaseSizeRange(item.size_range || "")
        setPurchaseSizeColumns(resolvedPurchaseSizeColumns)
        setFormData((prev) => {
          if (
            inputVersion !== lookupInputVersionRef.current
            || (prev.product_code || "").trim() !== productCode
          ) return prev
          return {
            ...prev,
            product_identity_id: item.product_identity_id ? String(item.product_identity_id) : "",
            ...(isPurchaseOrder ? { remark: item.remark || "" } : {}),
            product_code: item.product_code || prev.product_code,
            product_name: item.product_name || prev.product_name,
            color_spec: item.color_spec || prev.color_spec,
            color_barcode: item.color_barcode || prev.color_barcode,
            color_name: item.color_name || prev.color_name,
            ...(item.extra_fields || {}),
            inner_color_code: isPurchaseOrder ? item.extra_fields?.inner_color_code || "" : prev.inner_color_code,
            unit_price: item.unit_price || prev.unit_price,
            amount: item.amount || prev.amount,
          }
        })
        setSizeQuantities((prev) => {
          const next = item.size_quantities || {}
          if (Object.keys(next).length > 0) {
            return isPurchaseOrder
              ? normalizeSizeQuantitiesForColumns(next, resolvedPurchaseSizeColumns)
              : next
          }
          const filledSizes = Object.keys(prev).filter((size) => prev[size])
          if (filledSizes.length === 1 && formData.quantity) {
            return { [filledSizes[0]]: formData.quantity }
          }
          return prev
        })
      } catch {
        // Keep manually entered data if matching fails.
      } finally {
        if (!controller.signal.aborted) setIsLookupLoading(false)
      }
    }, 350)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [formOpen, lookupToken, isAccountingDocument, isPurchaseOrder, inventorySizeBrand])

  useEffect(() => {
    if (!formOpen || !isPurchaseOrder) return
    function handlePointerDown(event: MouseEvent) {
      if (!productCodeRootRef.current?.contains(event.target as Node)) {
        setCandidateOpen(false)
      }
    }
    document.addEventListener("mousedown", handlePointerDown)
    return () => document.removeEventListener("mousedown", handlePointerDown)
  }, [formOpen, isPurchaseOrder])

  useEffect(() => {
    if (!formOpen || !isPurchaseOrder) {
      setProductCandidates([])
      setCandidateOpen(false)
      setIsCandidateLoading(false)
      return
    }
    const query = (formData.product_code || "").trim()
    if (query.length < 2) {
      setProductCandidates([])
      setIsCandidateLoading(false)
      return
    }

    let cancelled = false
    const timer = window.setTimeout(async () => {
      setIsCandidateLoading(true)
      try {
        const result = await listInventoryDetailCandidates({
          query,
          brand: inventorySizeBrand,
          limit: 20,
        })
        if (!cancelled) setProductCandidates(result.items)
      } catch {
        if (!cancelled) setProductCandidates([])
      } finally {
        if (!cancelled) setIsCandidateLoading(false)
      }
    }, 220)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [formData.product_code, formOpen, inventorySizeBrand, isPurchaseOrder])

  const handleDelete = async () => {
    if (!deleteTarget || !documentId) return
    setIsDeleting(true)
    try {
      await deleteDetail(documentId, deleteTarget.id)
      setDeleteTarget(null)
      await load()
      onTotalChanged()
    } catch (e) {
      showMessage("删除失败", getErrorMessage(e))
    } finally {
      setIsDeleting(false)
    }
  }

  const toggleSelected = (id: number) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllSelected = () => {
    setSelectedIds((current) => {
      if (items.length > 0 && items.every((item) => current.has(item.id))) return new Set()
      return new Set(items.map((item) => item.id))
    })
  }

  const handleBatchDelete = async () => {
    if (!documentId || selectedIds.size === 0) return
    setIsDeleting(true)
    try {
      const result = await batchDeleteDetails(documentId, Array.from(selectedIds))
      setBatchDeleteOpen(false)
      setSelectedIds(new Set())
      await load()
      onTotalChanged()
      showMessage("删除完成", result.message)
    } catch (e) {
      showMessage("删除失败", getErrorMessage(e))
    } finally {
      setIsDeleting(false)
    }
  }

  const handleReplaceImport = async () => {
    if (!documentId || !replaceFile) return
    setIsReplacing(true)
    try {
      const result = await replaceDetailsFromExcel({
        documentId,
        file: replaceFile,
      })
      setReplaceFile(null)
      if (replaceInputRef.current) replaceInputRef.current.value = ""
      detailRequestIdRef.current += 1
      setDetailPage(1)
      setCodeFilter(null)
      setUnitPriceValues(null)
      setUnitPriceOptionsLoaded(false)
      setSelectedIds(new Set())
      setImportRevision((revision) => revision + 1)
      onTotalChanged()
      showMessage("导入完成", result.message)
    } catch (e) {
      if (e instanceof ApiError && e.validation) {
        setReplaceValidation(e.validation)
        setReplaceFile(null)
        if (replaceInputRef.current) replaceInputRef.current.value = ""
      } else {
        showMessage("导入失败", getErrorMessage(e))
      }
    } finally {
      setIsReplacing(false)
    }
  }

  const handlePrint = async (scope: "all" | "selected" = "all") => {
    if (!documentId || !isPurchaseOrder || isPrinting || printJobRef.current?.busy) return
    const detailIds = scope === "selected" ? Array.from(selectedIds) : undefined
    if (detailIds?.length === 0) return
    const selected = detailIds ? new Set(detailIds) : null
    const job = {
      requestId: Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, "0")).join(""),
      controller: new AbortController(),
      sending: false,
      busy: true,
      cancelling: false,
    }
    printJobRef.current = job
    setPrintPhase("preparing")
    try {
      const [result, templateResult] = await Promise.all([
        detailIds
          ? listInventoryPrintLabels(documentId, job.controller.signal, detailIds)
          : listInventoryPrintLabels(documentId, job.controller.signal),
        selectedPrintTemplateKey
          ? Promise.resolve({
              config: printTemplate,
              template: {
                template_key: selectedPrintTemplateKey,
                template_name: selectedPrintTemplateName,
                is_default: false,
                config: printTemplate,
              },
            })
          : getPurchasePrintTemplate(job.controller.signal),
      ])
      if (printJobRef.current !== job || job.controller.signal.aborted) return
      const labels = expandPrintLabels(result.items
        .filter((label) => !selected || selected.has(label.detail_id))
        .map((label) => ({ ...label, production_date: productionDate })))
      if (labels.length === 0) {
        showMessage("暂无可打印标签", selected ? "勾选明细没有数量大于 0 的尺码标签，请核对数量和尺码。" : "当前采购单没有数量大于 0 的尺码明细")
        return
      }
      const activeTemplate = templateResult.config ?? DEFAULT_PURCHASE_PRINT_TEMPLATE
      setPrintTemplate(activeTemplate)
      if (templateResult.template) {
        setSelectedPrintTemplateKey(templateResult.template.template_key)
        setSelectedPrintTemplateName(templateResult.template.template_name)
      }
      const printResult = await printLabelsWithLocalAgent(labels, activeTemplate, {
        requestId: job.requestId,
        signal: job.controller.signal,
        onSending: () => {
          job.sending = true
          if (printJobRef.current === job) setPrintPhase("sending")
        },
      })
      if (printJobRef.current !== job || job.controller.signal.aborted) return
      showMessage("打印任务已发送", `已向 ${printResult.printer} 发送 ${printResult.printed} 张鞋盒标签。`)
    } catch (error) {
      if (printJobRef.current !== job || job.controller.signal.aborted) return
      if (error instanceof LocalLabelPrintError && error.stopped) {
        printJobRef.current = null
        setPrintPhase("idle")
        showMessage("打印已停止", error.message)
        return
      }
      showMessage("打印失败", getErrorMessage(error))
    } finally {
      if (printJobRef.current === job && !job.cancelling) {
        job.busy = false
        setPrintPhase(job.sending ? "sent" : "idle")
        if (!job.sending) printJobRef.current = null
      }
    }
  }

  const handleCancelPrint = async () => {
    const job = printJobRef.current
    if (!job || job.cancelling) return
    job.cancelling = true
    job.busy = true
    job.controller.abort()
    setMessageOpen(false)
    if (!job.sending) {
      printJobRef.current = null
      setPrintPhase("idle")
      showMessage("打印已取消", "本次标签未发送到打印机。")
      return
    }
    setPrintPhase("cancelling")
    try {
      const result = await cancelLabelsWithLocalAgent(job.requestId)
      if (printJobRef.current !== job) return
      if (result.status === "queue_pending") {
        job.cancelling = false
        job.busy = false
        setPrintPhase("sent")
        showMessage("Windows 仍在取消", "已停止发送剩余标签。当前批次仍在 Windows 打印队列中，可重试取消。若打印机仍在出纸，请按机身暂停键。")
        return
      }
      printJobRef.current = null
      setPrintPhase("idle")
      if (result.status === "not_received") {
        showMessage("已阻止本次后续提交", "打印服务未查到本次任务，已阻止相同任务继续提交。如果打印服务刚重启或仍在出纸，请在 Windows 打印队列或打印机上核对并取消。")
      } else if (result.status === "not_in_queue") {
        showMessage("任务已离开打印队列", "本次任务已不在 Windows 打印队列中，可能已打印或已传入打印机，无法确认是否停止。若仍在出纸，请在打印机上取消。")
      } else if (result.status === "remaining_cancelled") {
        showMessage("已停止发送剩余标签", "当前批次已离开 Windows 打印队列，打印机可能仍会输出已接收的标签。若需要立即停纸，请按机身暂停键。")
      } else {
        showMessage("已取消本次打印任务", "本机打印服务已确认取消。若打印机还在输出已接收的标签，请按机身暂停键。")
      }
    } catch (error) {
      if (printJobRef.current !== job) return
      job.cancelling = false
      job.busy = false
      setPrintPhase("sent")
      showMessage("取消打印未确认", getErrorMessage(error))
    }
  }

  const openPrintTemplateEditor = async () => {
    if (isPrintTemplateLoading) return
    setIsPrintTemplateLoading(true)
    try {
      const [result, catalog] = await Promise.all([
        getPurchasePrintTemplate(),
        listPurchasePrintTemplates(),
      ])
      const activeConfig = result.config ?? DEFAULT_PURCHASE_PRINT_TEMPLATE
      let templates = catalog.items
      if (templates.length === 0) {
        const created = await createPurchasePrintTemplate({
          template_name: "默认模板",
          config: activeConfig,
          is_default: true,
        })
        templates = [created.template]
      }
      setPrintTemplates(templates)
      const selected = templates.find((item) => item.template_key === selectedPrintTemplateKey)
        ?? result.template ?? templates[0]
      setSelectedPrintTemplateKey(selected.template_key)
      setSelectedPrintTemplateName(selected.template_name)
      setPrintTemplate(selected.config)
      setPrintTemplateOpen(true)
    } catch (error) {
      showMessage("模板加载失败", getErrorMessage(error))
    } finally {
      setIsPrintTemplateLoading(false)
    }
  }

  const handleSavePrintTemplate = async (config: PurchasePrintTemplateConfig, templateName: string) => {
    try {
      if (!selectedPrintTemplateKey) {
        const result = await savePurchasePrintTemplate(config)
        setPrintTemplate(result.config)
        return
      }
      const result = await updatePurchasePrintTemplate(selectedPrintTemplateKey, {
        config,
        template_name: templateName,
      })
      setPrintTemplate(result.template.config)
      setSelectedPrintTemplateName(result.template.template_name)
      setPrintTemplates((items) => items.map((item) => item.template_key === result.template.template_key ? result.template : item))
    } catch (error) {
      showMessage("模板保存失败", getErrorMessage(error))
      throw error
    }
  }

  const handleTemplateChange = (templateKey: string) => {
    const template = printTemplates.find((item) => item.template_key === templateKey)
    if (!template) return
    setSelectedPrintTemplateKey(template.template_key)
    setSelectedPrintTemplateName(template.template_name)
    setPrintTemplate(template.config)
  }

  const handleCreatePrintTemplate = async (templateName: string, config: PurchasePrintTemplateConfig) => {
    try {
      const result = await createPurchasePrintTemplate({ template_name: templateName, config })
      setPrintTemplates((items) => [result.template, ...items])
      setSelectedPrintTemplateKey(result.template.template_key)
      setSelectedPrintTemplateName(result.template.template_name)
      setPrintTemplate(result.template.config)
    } catch (error) {
      showMessage("模板创建失败", getErrorMessage(error))
    }
  }

  const handleDuplicatePrintTemplate = async (templateName: string, config: PurchasePrintTemplateConfig) => {
    await handleCreatePrintTemplate(templateName, config)
  }

  const handleSetDefaultPrintTemplate = async () => {
    if (!selectedPrintTemplateKey) return
    try {
      const result = await setDefaultPurchasePrintTemplate(selectedPrintTemplateKey)
      setPrintTemplates((items) => items.map((item) => ({ ...item, is_default: item.template_key === result.template.template_key })))
    } catch (error) {
      showMessage("设置默认模板失败", getErrorMessage(error))
    }
  }

  const handleDeletePrintTemplate = async () => {
    if (!selectedPrintTemplateKey) return
    try {
      await deletePurchasePrintTemplate(selectedPrintTemplateKey)
      const catalog = await listPurchasePrintTemplates()
      setPrintTemplates(catalog.items)
      const next = catalog.items[0]
      if (next) {
        setSelectedPrintTemplateKey(next.template_key)
        setSelectedPrintTemplateName(next.template_name)
        setPrintTemplate(next.config)
      }
    } catch (error) {
      showMessage("模板删除失败", getErrorMessage(error))
    }
  }

  if (documentId === null) return null

  const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id))
  const totalPages = Math.max(1, Math.ceil(detailTotal / DETAIL_PAGE_SIZE))
  const firstDetailIndex = detailTotal === 0 ? 0 : (detailPage - 1) * DETAIL_PAGE_SIZE + 1
  const lastDetailIndex = Math.min(detailPage * DETAIL_PAGE_SIZE, detailTotal)
  const documentSummary = record?.summary?.trim() || ""
  const inventoryTableMinWidth = 880 + tableSizeColumns.length * 72
  const purchaseTableWidth = 136 + columnOrder.reduce((total, key) => total + columnWidths[key] * (key === "sizes" ? tableSizeColumns.length : 1), 0)
  const tableClassName = isPurchaseOrder
    ? "table-fixed text-xs"
    : isAccountingDocument
      ? "w-full text-sm"
      : "w-full table-fixed text-sm"
  const purchaseHeaderClassName = "relative px-3 py-2.5 pr-4 font-medium whitespace-nowrap"
  const purchaseCodeCellClassName = "truncate px-3 py-2.5 whitespace-nowrap font-mono text-[11px]"
  const purchaseTextCellClassName = "px-3 py-2.5 truncate whitespace-nowrap"
  const purchaseNumberCellClassName = "px-2 py-2.5 text-right whitespace-nowrap tabular-nums"
  return (
    <>
      {/* Backdrop */}
      {presentation === "drawer" && <div className="fixed inset-0 z-[80] bg-black/30 transition-opacity" onClick={onClose} />}

      {/* Panel */}
      <div className={presentation === "page"
        ? "flex h-[calc(100dvh-var(--page-tabs-height,2.75rem))] min-h-96 w-full flex-col overflow-hidden bg-background"
        : "fixed inset-y-0 right-0 z-[90] flex w-full max-w-[1500px] flex-col overflow-hidden rounded-l-lg border-l border-border bg-background shadow-2xl"}>
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-6 py-4 shrink-0">
          <div className="min-w-0 flex-1 basis-64">
            <h2
              className="truncate text-lg font-semibold"
              title={documentSummary ? `单据明细（${documentSummary}）` : "单据明细"}
            >
              单据明细{documentSummary ? `（${documentSummary}）` : ""}
            </h2>
            <p className="text-xs text-muted-foreground">单据 {record?.document_number || documentId}{!isPurchaseOrder && detailTotal > 0 ? ` · ${firstDetailIndex}-${lastDetailIndex} / ${detailTotal} 条` : ""}</p>
            {isPurchaseOrder && record && <PurchaseDocumentNote key={record.id} record={record} onUpdated={canEdit ? onDocumentUpdated : undefined} />}
            {isPurchaseOrder && (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                <PurchaseDetailSearch key={`${documentId}:${importRevision}`} value={detailCode} onSearch={searchDetails} />
                <span role="status" className="font-medium tabular-nums text-foreground">
                  {isLoading ? "正在读取明细行数…" : detailCount === "error" ? "明细行数读取失败" : (
                    typeof detailCount === "number" && `${detailCode ? "匹配" : "共"} ${detailCount} 行明细`
                  )}
                  {!isLoading && detailTotal > DETAIL_PAGE_SIZE && (
                    <span className="ml-2 font-normal text-muted-foreground">
                      当前第 {firstDetailIndex}{firstDetailIndex < lastDetailIndex ? `–${lastDetailIndex}` : ""} 行
                    </span>
                  )}
                </span>
                <span>拖动表头右边界调整列宽，双击恢复默认；尺码列同步调整。</span>
              </div>
            )}
          </div>
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
            {detailTotal > DETAIL_PAGE_SIZE && (
              <div className="flex h-8 items-center rounded-lg border border-border bg-card">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 cursor-pointer rounded-md"
                  disabled={detailPage <= 1 || isLoading}
                  onClick={() => setDetailPage((current) => Math.max(1, current - 1))}
                  title="上一页"
                  aria-label="上一页"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">{detailPage} / {totalPages}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 cursor-pointer rounded-md"
                  disabled={detailPage >= totalPages || isLoading}
                  onClick={() => setDetailPage((current) => Math.min(totalPages, current + 1))}
                  title="下一页"
                  aria-label="下一页"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            )}
            {canImport && !isAccountingDocument && (
              <>
                <input
                  ref={replaceInputRef}
                  type="file"
                  accept=".xlsx,.xls,.xlsm"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null
                    if (file) setReplaceFile(file)
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => replaceInputRef.current?.click()}
                  disabled={isReplacing}
                  className="cursor-pointer"
                  title="用 Excel 重新导入当前单据明细，不会删除未包含的原明细"
                >
                  <Upload className="h-4 w-4" />
                  <span className="ml-1.5">重新导入明细</span>
                </Button>
              </>
            )}
            {isPurchaseOrder && (
              <div className="flex items-center gap-1">
                {canPrint && <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handlePrint()}
                  disabled={isPrinting || isLoading}
                  className="cursor-pointer"
                  title="直接打印到本机 TSCTTP-244 Pro"
                >
                  {isPrinting ? <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Printer className="h-4 w-4" />}
                  <span className="ml-1.5">{printPhase === "preparing" ? "准备标签..." : printPhase === "sending" ? "正在发送..." : printPhase === "cancelling" ? "正在取消..." : detailCode ? "打印整单" : "打印"}</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handlePrint("selected")}
                  disabled={isPrinting || isLoading || selectedIds.size === 0}
                  title="仅打印已勾选明细的鞋盒标签"
                >
                  <Printer className="h-4 w-4" />
                  <span className="ml-1.5">打印已选{selectedIds.size > 0 ? `（${selectedIds.size}）` : ""}</span>
                </Button>
                {printPhase !== "idle" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleCancelPrint()}
                    disabled={printPhase === "cancelling"}
                    className="cursor-pointer"
                    title="仅取消本次打印任务，已出纸的标签无法撤回"
                  >
                    <X className="h-4 w-4" />
                    <span className="ml-1.5">{printPhase === "cancelling" ? "取消中..." : "取消打印"}</span>
                  </Button>
                )}
                </>}
                {canEditPrintTemplate && <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  onClick={() => void openPrintTemplateEditor()}
                  disabled={isPrintTemplateLoading}
                  className="h-8 w-8 cursor-pointer"
                  title="自定义打印模板"
                  aria-label="自定义打印模板"
                >
                  <Settings2 className="h-4 w-4" />
                </Button>}
                <Button size="sm" variant="outline" onClick={() => setColumnSettingsOpen(true)}>
                  <Settings2 className="h-4 w-4" />
                  <span className="ml-1.5">字段位置</span>
                </Button>
              </div>
            )}
            {canDelete && selectedIds.size > 0 && (
              <Button
                size="sm"
                variant="destructive"
                onClick={() => setBatchDeleteOpen(true)}
                disabled={isDeleting}
                className="cursor-pointer"
              >
                <Trash2 className="h-4 w-4" />
                <span className="ml-1.5">删除选中 {selectedIds.size}</span>
              </Button>
            )}
            {canCreate && <Button size="sm" onClick={openCreate} className="cursor-pointer">
              <Plus className="h-4 w-4" />
              <span className="ml-1.5">新增明细</span>
            </Button>}
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭单据明细" title="关闭单据明细" className="cursor-pointer">
              <X className="h-5 w-5" />
            </Button>
          </div>
        </div>

        {/* Table */}
        <div ref={tableScrollRef} className="flex-1 overflow-auto">
          <table
            className={tableClassName}
            style={isPurchaseOrder ? { width: purchaseTableWidth, minWidth: purchaseTableWidth } : !isAccountingDocument ? { minWidth: inventoryTableMinWidth } : undefined}
          >
            {isPurchaseOrder && <colgroup>
              <col style={{ width: 40 }} />
              {columnOrder.flatMap((key) => key === "sizes"
                ? tableSizeColumns.map((size) => <col key={`size:${size}`} style={{ width: columnWidths.sizes }} />)
                : [<col key={key} style={{ width: columnWidths[key] }} />])}
              <col style={{ width: 96 }} />
            </colgroup>}
            <thead>
              {isAccountingDocument ? (
                <tr className="sticky top-0 z-20 border-b border-border bg-muted text-left text-muted-foreground shadow-sm">
                  <th className="w-10 px-3 py-2.5 font-medium whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      disabled={items.length === 0 || isLoading}
                      onChange={toggleAllSelected}
                      className="h-4 w-4 cursor-pointer rounded border-border"
                      aria-label="选择全部明细"
                    />
                  </th>
                  <th className="px-3 py-2.5 w-16 font-medium">序号</th>
                  <th className="px-3 py-2.5 font-medium">费用项目名 / 科目</th>
                  <th className="px-3 py-2.5 text-right font-medium">{accountingAmountLabel}</th>
                  <th className="px-3 py-2.5 font-medium">备注</th>
                  <th className="sticky right-0 z-30 w-20 border-l border-border bg-muted px-4 py-2.5 font-medium shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)]">操作</th>
                </tr>
              ) : isPurchaseOrder ? (
                <tr className="sticky top-0 z-20 border-b border-border bg-muted text-left text-muted-foreground shadow-sm">
                  <th className="sticky left-0 z-40 w-10 bg-muted px-3 py-2.5 font-medium whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      disabled={items.length === 0 || isLoading}
                      onChange={toggleAllSelected}
                      className="h-4 w-4 cursor-pointer rounded border-border"
                      aria-label="选择全部明细"
                    />
                  </th>
                  {columnOrder.map((key) => {
                    const column = PURCHASE_DETAIL_COLUMNS.find((field) => field.key === key)!
                    const fixed = key === firstVisibleColumn ? "sticky left-10 z-40 bg-muted" : ""
                    const resizeHandle = (label: string) => <PurchaseDetailColumnResizeHandle
                      key={`${documentId}:${key}:${label}`} label={label} width={columnWidths[key]} defaultWidth={column.width}
                      {...purchaseDetailColumnWidthLimits(key)}
                      onPreview={(width) => setResizingColumn(width === null ? null : { documentId, key, width })}
                      onCommit={(width) => commitColumnWidth(key, width)}
                    />
                    return key === "sizes" ? tableSizeColumns.map((size, sizeIndex) => (
                      <th key={`size:${size}`} aria-label={size} style={{ width: columnWidths.sizes }} className={`${purchaseHeaderClassName} text-right ${sizeIndex === 0 ? fixed : ""}`}>{size}{resizeHandle(`尺码${size}`)}</th>
                    )) : (
                      <th key={key} aria-label={column.label} style={{ width: columnWidths[key] }} className={`${purchaseHeaderClassName} ${fixed} ${["quantity", "unit_price", "amount"].includes(key) ? "text-right" : ""}`}><span className="block truncate" title={column.label}>{column.label}</span>{resizeHandle(column.label)}</th>
                    )
                  })}
                  <th className="sticky right-0 z-30 w-20 border-l border-border bg-muted px-4 py-2.5 font-medium whitespace-nowrap shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)]">操作</th>
                </tr>
              ) : (
                <tr className="sticky top-0 z-20 border-b border-border bg-muted text-left text-muted-foreground shadow-sm">
                  <th className="sticky left-0 z-40 w-10 bg-muted px-3 py-2.5 font-medium">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      disabled={items.length === 0 || isLoading}
                      onChange={toggleAllSelected}
                      className="h-4 w-4 cursor-pointer rounded border-border"
                      aria-label="选择全部明细"
                    />
                  </th>
                  <th className="sticky left-10 z-40 w-[140px] bg-muted px-3 py-2.5 font-medium whitespace-nowrap">货号</th>
                  <th className="w-[180px] px-3 py-2.5 font-medium whitespace-nowrap">商品全名</th>
                  <th className="w-[96px] px-3 py-2.5 font-medium whitespace-nowrap">颜色条码</th>
                  <th className="w-[104px] px-3 py-2.5 font-medium whitespace-nowrap">颜色名称</th>
                  {tableSizeColumns.map((size) => (
                    <th key={size} className="w-[72px] px-2 py-2.5 text-right font-medium whitespace-nowrap">{size}</th>
                  ))}
                  <th className="w-[72px] px-3 py-2.5 text-right font-medium whitespace-nowrap">数量</th>
                  <th className="relative w-[112px] px-3 py-2.5 font-medium whitespace-nowrap">
                    <div className="flex items-center justify-end gap-1">
                      <span className={hasUnitPriceFilter ? "font-semibold text-foreground" : ""}>单价</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className={`h-6 w-6 cursor-pointer rounded-md ${hasUnitPriceFilter ? "bg-primary/10 text-primary" : ""}`}
                        title={hasUnitPriceFilter ? "单价已筛选" : "筛选单价"}
                        aria-label={hasUnitPriceFilter ? "单价已筛选" : "筛选单价"}
                        onClick={() => {
                          setUnitPriceFilterError("")
                          setUnitPriceFilterOpen((open) => {
                            if (!open) {
                              setUnitPriceOptionSearch("")
                            }
                            return !open
                          })
                        }}
                      >
                        <Filter className={`h-3.5 w-3.5 ${hasUnitPriceFilter ? "fill-current" : ""}`} />
                      </Button>
                    </div>
                    {unitPriceFilterOpen && (
                      <div
                        role="dialog"
                        aria-label="单价筛选"
                        className="absolute right-1 top-[calc(100%+6px)] z-[80] flex w-[340px] flex-col overflow-hidden rounded-lg border border-border bg-popover text-left text-popover-foreground shadow-xl"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <div className="flex items-center justify-between border-b border-border px-3 py-2">
                          <div>
                            <p className="text-sm font-medium">单价筛选</p>
                            <p className="mt-0.5 text-[11px] font-normal text-muted-foreground">勾选具体单价筛选整张单据</p>
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 cursor-pointer rounded-md"
                            onClick={() => setUnitPriceFilterOpen(false)}
                            aria-label="关闭单价筛选"
                            title="关闭"
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                        <div className="border-b border-border px-3 py-2">
                          <div className="relative">
                            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                            <Input
                              value={unitPriceOptionSearch}
                              onChange={(event) => setUnitPriceOptionSearch(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                                  event.preventDefault()
                                  applyUnitPriceFilter()
                                }
                                if (event.key === "Escape") setUnitPriceFilterOpen(false)
                              }}
                              className="h-8 rounded-md pl-8 text-xs"
                              placeholder="搜索单价"
                              aria-label="搜索单价"
                              autoFocus
                            />
                          </div>
                        </div>
                        <div className="flex items-center justify-between border-b border-border bg-muted/20 px-3 py-2 text-xs font-normal">
                          <div className="flex items-center gap-3">
                            <label className="flex cursor-pointer items-center gap-2">
                              <input
                                type="checkbox"
                                checked={allVisibleUnitPriceOptionsSelected}
                                disabled={unitPriceOptionsLoading || visibleUnitPriceOptions.length === 0}
                                onChange={toggleAllVisibleUnitPriceOptions}
                                className="h-4 w-4 cursor-pointer rounded border-border"
                              />
                              <span>全选</span>
                            </label>
                            <button
                              type="button"
                              className="cursor-pointer text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                              disabled={unitPriceOptionsLoading || visibleUnitPriceOptions.length === 0}
                              onClick={invertVisibleUnitPriceOptions}
                            >
                              反选
                            </button>
                          </div>
                          <span className="text-muted-foreground">已选 {selectedUnitPriceValues.length} / {unitPriceOptions.length}</span>
                        </div>
                        <div className="min-h-40 max-h-56 overflow-y-auto px-2 py-1.5 font-normal">
                          {unitPriceOptionsLoading && (
                            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                              <LoaderCircle className="h-4 w-4 animate-spin" />
                              正在读取单价...
                            </div>
                          )}
                          {!unitPriceOptionsLoading && unitPriceOptionsTruncated && (
                            <p className="mx-1 mb-1.5 rounded-md border border-border bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">单价选项较多，当前展示前 5000 项</p>
                          )}
                          {!unitPriceOptionsLoading && visibleUnitPriceOptions.length === 0 && (
                            <p className="py-12 text-center text-xs text-muted-foreground">没有匹配的单价</p>
                          )}
                          {!unitPriceOptionsLoading && visibleUnitPriceOptions.map((option) => {
                            const value = unitPriceOptionKey(option)
                            return (
                              <label key={value} className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-xs hover:bg-muted/70">
                                <input
                                  type="checkbox"
                                  aria-label={`选择${unitPriceOptionLabel(option)}`}
                                  checked={unitPriceDraftValueSet.has(value)}
                                  onChange={() => toggleUnitPriceOption(value)}
                                  className="h-4 w-4 cursor-pointer rounded border-border"
                                />
                                <span className="min-w-0 flex-1 truncate tabular-nums text-foreground">{unitPriceOptionLabel(option)}</span>
                                <span className="shrink-0 tabular-nums text-muted-foreground">{option.count.toLocaleString("zh-CN")}</span>
                              </label>
                            )
                          })}
                        </div>
                        {unitPriceFilterError && (
                          <p className="border-t border-border bg-destructive/5 px-3 py-2 text-xs font-normal text-destructive">{unitPriceFilterError}</p>
                        )}
                        <div className="flex items-center justify-between border-t border-border px-3 py-2">
                          <Button type="button" variant="ghost" size="sm" className="h-8 cursor-pointer px-2 text-xs" onClick={clearUnitPriceFilter}>清除此列</Button>
                          <div className="flex gap-2">
                            <Button type="button" variant="outline" size="sm" className="h-8 cursor-pointer" onClick={() => setUnitPriceFilterOpen(false)}>取消</Button>
                            <Button type="button" size="sm" className="h-8 cursor-pointer" disabled={unitPriceOptionsLoading || !unitPriceOptionsLoaded} onClick={applyUnitPriceFilter}>确定</Button>
                          </div>
                        </div>
                      </div>
                    )}
                  </th>
                  <th className="w-[90px] px-3 py-2.5 text-right font-medium whitespace-nowrap">金额</th>
                  <th className="sticky right-0 z-30 w-20 border-l border-border bg-muted px-4 py-2.5 font-medium whitespace-nowrap shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)]">操作</th>
                </tr>
              )}
            </thead>
            <tbody className="divide-y divide-border">
              {isLoading && (
                <tr>
                    <td colSpan={detailColumnCount} className="px-6 py-12 text-center text-muted-foreground">加载中...</td>
                </tr>
              )}
              {!isLoading && items.length === 0 && (
                <tr>
                  <td colSpan={detailColumnCount} className="px-6 py-12 text-muted-foreground">
                    <span className={detailCode ? "sticky left-6" : "block text-center"}>
                      {isPurchaseOrder && detailCount === "error" ? "明细加载失败" : detailCode ? "没有匹配该货号的明细" : hasUnitPriceFilter ? "没有符合单价条件的明细" : "暂无明细数据"}
                    </span>
                  </td>
                </tr>
              )}
              {items.map((item, index) => (
                <tr key={item.id} className="group hover:bg-muted/30 transition-colors">
                  <td className={!isAccountingDocument
                    ? "sticky left-0 z-10 w-10 bg-background px-3 py-2.5 group-hover:bg-muted"
                    : "px-3 py-2.5"}>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(item.id)}
                      aria-label={`选择明细 ${item.product_code || item.id}`}
                      onChange={() => toggleSelected(item.id)}
                      className="h-4 w-4 cursor-pointer rounded border-border"
                    />
                  </td>
                  {isAccountingDocument ? (
                    <>
                      <td className="px-3 py-2.5 text-muted-foreground tabular-nums">{index + 1}</td>
                      <td className="px-3 py-2.5">{item.product_name || "-"}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{item.amount || "-"}</td>
                      <td className="px-3 py-2.5 max-w-64 truncate">{item.remark || "-"}</td>
                    </>
                  ) : isPurchaseOrder ? (
                    <>
                      {columnOrder.map((key) => {
                        const fixed = key === firstVisibleColumn ? "sticky left-10 z-10 bg-background group-hover:bg-muted" : ""
                        if (key === "sizes") return tableSizeColumns.map((size, sizeIndex) => (
                          <td key={`size:${size}`} className={`${purchaseNumberCellClassName} ${sizeIndex === 0 ? fixed : ""}`}>{getPurchaseSizeQuantity(item.size_quantities, size) || "-"}</td>
                        ))
                        const value = purchaseColumnValue(item, key)
                        const cellClass = ["quantity", "unit_price", "amount"].includes(key) ? purchaseNumberCellClassName
                          : ["product_code", "image_code", "factory_code", "style_code", "inner_color_code"].includes(key) ? purchaseCodeCellClassName : purchaseTextCellClassName
                        return <td key={key} className={`${cellClass} ${fixed}`} title={String(value)}>
                          {key === "product_code" && item.product_code
                            ? <CopyablePurchaseCode key={item.product_code} code={item.product_code} />
                            : value}
                        </td>
                      })}
                    </>
                  ) : (
                    <>
                      <td className="sticky left-10 z-10 w-[140px] truncate bg-background px-3 py-2.5 font-mono text-xs whitespace-nowrap group-hover:bg-muted" title={item.product_code || ""}>{item.product_code || "-"}</td>
                      <td className="truncate px-3 py-2.5 whitespace-nowrap" title={item.product_name || ""}>{item.product_name || "-"}</td>
                      <td className="truncate px-3 py-2.5 font-mono text-xs whitespace-nowrap" title={item.color_barcode || ""}>{item.color_barcode || "-"}</td>
                      <td className="truncate px-3 py-2.5 whitespace-nowrap" title={item.color_name || item.color_spec || ""}>{item.color_name || item.color_spec || "-"}</td>
                      {tableSizeColumns.map((size) => (
                        <td key={size} className="px-2 py-2.5 text-right whitespace-nowrap tabular-nums">
                          {getSizeQuantity(item.size_quantities, size, inventorySizeBrand) || "-"}
                        </td>
                      ))}
                      <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">{item.quantity || "-"}</td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">{item.unit_price || "-"}</td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">{item.amount || "-"}</td>
                    </>
                  )}
                  <td className="sticky right-0 z-10 border-l border-border bg-background px-4 py-2.5 shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)] transition-colors group-hover:bg-muted">
                    {(canEdit || canDelete) && <div className="flex items-center gap-0.5">
                      {canEdit && <Button variant="ghost" size="icon" onClick={() => openEdit(item)} aria-label="编辑明细" className="h-8 w-8 cursor-pointer">
                        <Edit className="h-3.5 w-3.5" />
                      </Button>}
                      {canDelete && <Button variant="ghost" size="icon" onClick={() => setDeleteTarget(item)} aria-label="删除明细" className="h-8 w-8 cursor-pointer">
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>}
                    </div>}
                  </td>
                </tr>
              ))}
            </tbody>
            {isPurchaseOrder && !isLoading && detailTotal > 0 && (
              <tfoot>
                <tr className="border-t-2 border-border bg-muted/60 font-medium">
                  <td className="sticky left-0 z-10 bg-muted px-1 py-3 text-center whitespace-nowrap">{detailCode && <span className="block">整单</span>}合计</td>
                  {columnOrder.map((key) => {
                    const fixed = key === firstVisibleColumn ? "sticky left-10 z-10 bg-muted" : ""
                    if (key === "sizes") return tableSizeColumns.map((size, sizeIndex) => <td key={`size:${size}`} className={sizeIndex === 0 ? fixed : ""} />)
                    return <td key={key} className={`px-2 py-3 text-right tabular-nums ${fixed}`}>{key === "quantity" ? record?.total_count || "-" : key === "amount" ? record?.amount ?? "-" : key === "unit_price" ? "-" : ""}</td>
                  })}
                  <td className="sticky right-0 z-10 border-l border-border bg-muted/60 px-4 py-3" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {isPurchaseOrder && columnSettingsOpen && (
        <PurchaseDetailColumnSettings order={columnOrder} onClose={() => setColumnSettingsOpen(false)} onApply={(order) => { setColumnOrder(order); setColumnSettingsOpen(false) }} />
      )}
      {canEditPrintTemplate && isPurchaseOrder && documentId !== null && (
        <PurchasePrintTemplateEditor
          open={printTemplateOpen}
          documentId={documentId}
          documentNumber={record?.document_number}
          config={printTemplate}
          templates={printTemplates}
          selectedTemplateKey={selectedPrintTemplateKey}
          templateName={selectedPrintTemplateName}
          productionDate={productionDate}
          onProductionDateChange={handleProductionDateChange}
          onOpenChange={setPrintTemplateOpen}
          onTemplateChange={handleTemplateChange}
          onCreateTemplate={handleCreatePrintTemplate}
          onDuplicateTemplate={handleDuplicatePrintTemplate}
          onSetDefaultTemplate={handleSetDefaultPrintTemplate}
          onDeleteTemplate={handleDeletePrintTemplate}
          onSave={handleSavePrintTemplate}
        />
      )}

      {/* Detail Form Dialog */}
      <Dialog open={formOpen && (editingId === null ? canCreate : canEdit)} onOpenChange={setFormOpen}>
        <DialogContent className={isPurchaseOrder ? "max-w-5xl" : "max-w-2xl"}>
          <DialogHeader>
            <DialogTitle>{formMode === "create" ? "新增明细" : "编辑明细"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {isAccountingDocument ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="detail-subject">费用项目名 / 科目</Label>
                  <AccountSubjectSelect
                    id="detail-subject"
                    value={formData.product_name || ""}
                    subjects={subjects}
                    onValueChange={handleSubjectSelect}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="detail-accounting-amount">{accountingAmountLabel}</Label>
                  <Input
                    id="detail-accounting-amount"
                    type="number"
                    step="0.01"
                    value={formData.amount || ""}
                    onChange={(event) => setFormData((prev) => ({ ...prev, amount: event.target.value }))}
                    placeholder="0.00"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="detail-remark">备注</Label>
                  <Input
                    id="detail-remark"
                    value={formData.remark || ""}
                    onChange={(event) => setFormData((prev) => ({ ...prev, remark: event.target.value }))}
                    placeholder="备注"
                  />
                </div>
              </>
            ) : isPurchaseOrder ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-product-code">商品货号</Label>
                    <div ref={productCodeRootRef} className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="detail-product-code"
                        value={formData.product_code || ""}
                        onFocus={() => {
                          if ((formData.product_code || "").trim().length >= 2) setCandidateOpen(true)
                        }}
                        onChange={(e) => handleProductCodeInput(e.target.value, { resetPurchaseFields: true })}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") setCandidateOpen(false)
                        }}
                        placeholder="商品货号"
                        autoComplete="off"
                        className="pl-9"
                      />
                      {candidateOpen && (formData.product_code || "").trim().length >= 2 && (
                        <div className="absolute z-50 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-border bg-popover p-1 text-sm shadow-lg">
                          {isCandidateLoading ? (
                            <div className="px-3 py-2 text-muted-foreground">匹配中...</div>
                          ) : productCandidates.length === 0 ? (
                            <div className="px-3 py-2 text-muted-foreground">没有匹配货号</div>
                          ) : (
                            productCandidates.map((candidate) => (
                              <button
                                key={`${candidate.brand}-${candidate.product_code}-${candidate.original_sku}`}
                                type="button"
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => handleCandidateSelect(candidate)}
                                className="flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-3 py-2 text-left hover:bg-muted"
                              >
                                <span className="font-mono text-xs font-medium text-foreground">{candidate.product_code}</span>
                                <span className="truncate text-xs text-muted-foreground">
                                  {candidate.product_name || candidateSubtitle(candidate) || "商品档案"}
                                </span>
                                {candidate.product_name && candidateSubtitle(candidate) && (
                                  <span className="truncate text-[11px] text-muted-foreground">{candidateSubtitle(candidate)}</span>
                                )}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-purchase-remark">商品备注</Label>
                    <textarea
                      id="detail-purchase-remark"
                      value={formData.remark || ""}
                      readOnly
                      rows={2}
                      className="w-full resize-y rounded-md border border-input bg-muted/30 px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      placeholder="商品档案未填写备注"
                      aria-describedby="detail-purchase-remark-help"
                    />
                    <p id="detail-purchase-remark-help" className="text-xs text-muted-foreground">已关联商品的备注、工厂货号、材质和鞋盒规格由商品信息档案维护。</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-image-code">图片</Label>
                    <Input
                      id="detail-image-code"
                      value={formData.image_code || ""}
                      onChange={(e) => setFormData((prev) => ({ ...prev, image_code: e.target.value, style_code: e.target.value }))}
                      placeholder="原始货号"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-factory-code">工厂货号</Label>
                    <Input
                      id="detail-factory-code"
                      value={formData.factory_code || ""}
                      readOnly={Boolean(formData.product_identity_id)}
                      onChange={(e) => setFormData((prev) => ({ ...prev, factory_code: e.target.value }))}
                      placeholder="工厂货号"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-style-code">款号（鞋内丝印）</Label>
                    <Input
                      id="detail-style-code"
                      value={formData.style_code || ""}
                      onChange={(e) => setFormData((prev) => ({ ...prev, style_code: e.target.value }))}
                      placeholder="款号"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-inner-color-code">色号（鞋内丝印）</Label>
                    <Input
                      id="detail-inner-color-code"
                      value={formData.inner_color_code || ""}
                      onChange={(e) => setFormData((prev) => ({ ...prev, inner_color_code: e.target.value }))}
                      placeholder=""
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-color-name">颜色名称</Label>
                    <Input
                      id="detail-color-name"
                      value={formData.color_name || ""}
                      onChange={(e) => setFormData((prev) => ({ ...prev, color_name: e.target.value, color_spec: e.target.value }))}
                      placeholder="颜色名称"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-upper-material">鞋面材质</Label>
                    <Input id="detail-upper-material" value={formData.upper_material || ""} readOnly={Boolean(formData.product_identity_id)} onChange={(e) => setFormData((prev) => ({ ...prev, upper_material: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-lining-material">内里材质</Label>
                    <Input id="detail-lining-material" value={formData.lining_material || ""} readOnly={Boolean(formData.product_identity_id)} onChange={(e) => setFormData((prev) => ({ ...prev, lining_material: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-outsole-material">大底材质</Label>
                    <Input id="detail-outsole-material" value={formData.outsole_material || ""} readOnly={Boolean(formData.product_identity_id)} onChange={(e) => setFormData((prev) => ({ ...prev, outsole_material: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-insole-material">鞋垫材质</Label>
                    <Input id="detail-insole-material" value={formData.insole_material || ""} readOnly={Boolean(formData.product_identity_id)} onChange={(e) => setFormData((prev) => ({ ...prev, insole_material: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-shoe-box-spec">鞋盒规格</Label>
                    <Input id="detail-shoe-box-spec" value={formData.shoe_box_spec || ""} readOnly={Boolean(formData.product_identity_id)} onChange={(e) => setFormData((prev) => ({ ...prev, shoe_box_spec: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-execution-standard">执行标准</Label>
                    <Input id="detail-execution-standard" value={formData.execution_standard || ""} onChange={(e) => setFormData((prev) => ({ ...prev, execution_standard: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-unit-price">单价</Label>
                    <Input
                      id="detail-unit-price"
                      type="number"
                      step="0.01"
                      value={formData.unit_price || ""}
                      onChange={(e) => {
                        const price = e.target.value
                        const qty = formData.quantity || ""
                        const amount = computeAmount(qty, price)
                        setFormData((prev) => ({ ...prev, unit_price: price, amount }))
                      }}
                      placeholder="0.00"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label>尺码</Label>
                  {purchaseSizeColumns.length ? (
                    <div className="grid grid-cols-7 gap-1.5 rounded-lg border border-border bg-muted/20 p-2">
                      {purchaseSizeColumns.map((size, index) => (
                        <label key={size} className="flex flex-col gap-1 rounded-md border border-border bg-background p-1.5 text-xs">
                          <span className="text-center text-muted-foreground">{size}</span>
                          <Input
                            ref={(node) => {
                              purchaseSizeInputRefs.current[size] = node
                            }}
                            value={sizeQuantities[size] || ""}
                            onChange={(e) => {
                              const value = e.target.value
                              setSizeQuantities((prev) => {
                                const next = { ...prev }
                                if (value) next[size] = value
                                else delete next[size]
                                const quantity = sumSizeQuantities(next, purchaseSizeColumns)
                                const amount = computeAmount(quantity, formData.unit_price || "")
                                setFormData((current) => ({
                                  ...current,
                                  quantity,
                                  amount,
                                }))
                                return next
                              })
                            }}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter") return
                              event.preventDefault()
                              const nextSize = purchaseSizeColumns[index + 1]
                              const nextInput = nextSize
                                ? purchaseSizeInputRefs.current[nextSize]
                                : purchaseQuantityInputRef.current
                              nextInput?.focus()
                              nextInput?.select()
                            }}
                            inputMode="numeric"
                            className="h-7 px-1 text-center text-xs tabular-nums"
                            placeholder="-"
                          />
                        </label>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
                      请选择已维护尺码段的商品
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-quantity">数量</Label>
                    <Input
                      ref={purchaseQuantityInputRef}
                      id="detail-quantity"
                      type="number"
                      value={formData.quantity || ""}
                      onChange={(e) => {
                        const qty = e.target.value
                        const amount = computeAmount(qty, formData.unit_price || "")
                        setFormData((prev) => ({ ...prev, quantity: qty, amount }))
                      }}
                      placeholder="自动计算"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="detail-amount">金额</Label>
                    <Input
                      id="detail-amount"
                      type="number"
                      step="0.01"
                      value={formData.amount || ""}
                      onChange={(e) => setFormData((prev) => ({ ...prev, amount: e.target.value }))}
                      placeholder="自动计算"
                    />
                  </div>
                </div>
              </>
            ) : (
              <>
            <div className="space-y-1.5">
              <Label htmlFor="detail-product-code">货号</Label>
              <Input
                id="detail-product-code"
                value={formData.product_code || ""}
                onChange={(e) => handleProductCodeInput(e.target.value, { resetPurchaseFields: true })}
                placeholder="货号"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="detail-product-name">商品全名</Label>
              <Input
                id="detail-product-name"
                value={formData.product_name || ""}
                onChange={(e) => setFormData((prev) => ({ ...prev, product_name: e.target.value }))}
                placeholder="商品全名"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="detail-color-barcode">颜色条码</Label>
              <Input
                id="detail-color-barcode"
                value={formData.color_barcode || ""}
                onChange={(e) => setFormData((prev) => ({ ...prev, color_barcode: e.target.value }))}
                placeholder="颜色条码"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="detail-color-name">颜色名称</Label>
              <Input
                id="detail-color-name"
                value={formData.color_name || ""}
                onChange={(e) => setFormData((prev) => ({ ...prev, color_name: e.target.value, color_spec: e.target.value }))}
                placeholder="颜色名称"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="detail-size-range">尺码段</Label>
              <SizeGroupSelect
                id="detail-size-range"
                value={purchaseSizeRange}
                groups={sizeGroups}
                onValueChange={handleSizeGroupChange}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="detail-quantity">数量</Label>
                <Input
                  id="detail-quantity"
                  type="number"
                  value={formData.quantity || ""}
                  onChange={(e) => {
                    const qty = e.target.value
                    const price = formData.unit_price || ""
                    const amount = computeAmount(qty, price)
                    setFormData((prev) => ({ ...prev, quantity: qty, amount }))
                  }}
                  placeholder="0"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="detail-unit-price">单价</Label>
                <div className="flex flex-wrap gap-2">
                  <Input
                    id="detail-unit-price"
                    type="number"
                    step="0.01"
                    value={formData.unit_price || ""}
                    onChange={(event) => changeUnitPrice(event.target.value)}
                    placeholder="0.00"
                    className="min-w-20 flex-1"
                  />
                  {formMode === "edit" && documentId !== null && editingId !== null && (
                    <ArchiveUnitPriceMenu
                      key={`${documentId}:${editingId}:${priceArchiveCode}`}
                      documentId={documentId}
                      detailId={editingId}
                      productCode={priceArchiveCode}
                      disabled={!priceArchiveCode || isLookupLoading || isSaving || !canEdit}
                      onSelect={changeUnitPrice}
                    />
                  )}
                </div>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>尺码</Label>
              {formSizeColumns.length ? (
                <div className="grid grid-cols-5 gap-1.5 rounded-lg border border-border bg-muted/20 p-2">
                  {formSizeColumns.map((size) => (
                    <label key={size} className="flex flex-col gap-1 rounded-md border border-border bg-background p-1.5 text-xs">
                      <span className="text-center text-muted-foreground">{size}</span>
                      <Input
                        value={sizeQuantities[size] || ""}
                        onChange={(e) => {
                          const value = e.target.value
                          setSizeQuantities((prev) => {
                            const next = { ...prev }
                            if (value) next[size] = value
                            else delete next[size]
                            const quantity = sumSizeQuantities(next, formSizeColumns)
                            const amount = computeAmount(quantity, formData.unit_price || "")
                            setFormData((current) => ({
                              ...current,
                              quantity,
                              amount,
                            }))
                            return next
                          })
                        }}
                        inputMode="numeric"
                        className="h-7 px-1 text-center text-xs tabular-nums"
                        placeholder="-"
                      />
                    </label>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
                  请选择或确认尺码段
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="detail-amount">金额</Label>
              <Input
                id="detail-amount"
                type="number"
                step="0.01"
                value={formData.amount || ""}
                onChange={(e) => setFormData((prev) => ({ ...prev, amount: e.target.value }))}
                placeholder="自动计算"
              />
            </div>
              </>
            )}
          </div>
          {formError && <p role="alert" className="text-sm text-destructive">保存失败：{formError}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={isSaving} className="cursor-pointer">取消</Button>
            <Button onClick={handleSave} disabled={isSaving || isLookupLoading} className="cursor-pointer">
              {isSaving ? "保存中..." : isLookupLoading ? "匹配中..." : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={canDelete && deleteTarget !== null}
        title="确认删除"
        description={`确定删除明细 ${deleteTarget?.product_code || deleteTarget?.id}？此操作不可撤销。`}
        confirmLabel={isDeleting ? "删除中..." : "删除"}
        variant="destructive"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={canDelete && batchDeleteOpen}
        title="确认批量删除"
        description={`确定删除选中的 ${selectedIds.size} 条明细？删除后单据总数和金额会自动重算。`}
        confirmLabel={isDeleting ? "删除中..." : "删除"}
        variant="destructive"
        onConfirm={handleBatchDelete}
        onCancel={() => setBatchDeleteOpen(false)}
      />

      <ConfirmDialog
        open={canImport && replaceFile !== null}
        title="确认重新导入明细"
        description={`确定导入 ${replaceFile?.name || "这个 Excel"}？同款色明细会更新，不在 Excel 中的原明细会保留。`}
        confirmLabel={isReplacing ? "导入中..." : "确认导入"}
        onConfirm={handleReplaceImport}
        onCancel={() => {
          if (isReplacing) return
          setReplaceFile(null)
          if (replaceInputRef.current) replaceInputRef.current.value = ""
        }}
      />

      <Dialog open={replaceValidation !== null} onOpenChange={(open) => { if (!open) setReplaceValidation(null) }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>明细导入校验结果</DialogTitle>
            <DialogDescription>请修正商品资料后重新选择文件导入。</DialogDescription>
          </DialogHeader>
          {replaceValidation && <InventoryImportError message={replaceValidation.message} validation={replaceValidation} />}
          <DialogFooter><Button type="button" variant="outline" onClick={() => setReplaceValidation(null)}>关闭</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <MessageDialog
        open={messageOpen}
        title={messageContent.title}
        description={messageContent.description}
        onClose={() => setMessageOpen(false)}
      />
    </>
  )
}
