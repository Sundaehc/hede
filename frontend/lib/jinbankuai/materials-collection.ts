import { IDENTITY_UUID } from "./style-identity"
import type { PageData, StyleImage } from "./types"
import type { SupplierOption } from "./suppliers"

export type MaterialsStatus = "pending" | "completed"
export type MaterialsFilter = MaterialsStatus | "all"
export interface MaterialsQuery {
  status: MaterialsFilter
  page: number
  page_size: number
  style_no?: string
  permanent_style_id?: string
  factory?: string
}

export const MATERIALS_FIELD_GROUPS = [
  { title: "基础信息", fields: [
    { key: "product_name", label: "品名" },
    { key: "international_code", label: "国际码" },
    { key: "collection_group", label: "组别" },
    { key: "category", label: "分类" },
    { key: "color_name", label: "颜色" },
    { key: "color_code", label: "颜色代码" },
    { key: "product_grade", label: "商品等级" },
    { key: "barcode_logic", label: "条码构成逻辑" },
    { key: "season", label: "季节分类" },
    { key: "season_year", label: "年份" },
  ] },
  { title: "物价信息", fields: [
    { key: "factory_price", label: "工厂出货价", kind: "amount" },
    { key: "cost", label: "含包单价", kind: "amount" },
  ] },
  { title: "材质信息", fields: [
    { key: "upper_material", label: "鞋面材质", kind: "attribute" },
    { key: "lining_material", label: "内里材质", kind: "attribute" },
    { key: "outsole_material", label: "大底材质", kind: "attribute" },
    { key: "insole_material", label: "鞋垫材质", kind: "attribute" },
    { key: "shaft_material", label: "筒帮材质", kind: "attribute" },
  ] },
  { title: "尺寸信息", fields: [
    { key: "heel_height", label: "跟高" },
    { key: "shoe_width", label: "鞋宽" },
    { key: "shoe_length", label: "鞋长" },
    { key: "shaft_circumference", label: "筒围" },
    { key: "shaft_height", label: "筒高" },
    { key: "inner_height", label: "内增高" },
    { key: "inner_height_note", label: "内增高备注" },
    { key: "shoe_upper", label: "鞋帮" },
  ] },
  { title: "其他", fields: [
    { key: "toe_style", label: "鞋头款式" },
    { key: "closure_method", label: "闭合方式" },
    { key: "shoe_box_spec", label: "鞋盒规格" },
    { key: "shoe_box_type", label: "鞋盒类型" },
    { key: "selling_points", label: "卖点", kind: "memo" },
    { key: "execution_standard", label: "执行标准" },
    { key: "size_range", label: "尺码段" },
    { key: "product_model", label: "产品型号" },
    { key: "first_order_date", label: "首单时间" },
    { key: "launch_date", label: "上市时间" },
  ] },
] as const

export type MaterialsField = (typeof MATERIALS_FIELD_GROUPS)[number]["fields"][number]["key"]
export type VariantEdits = { row_number: number } & Partial<Record<MaterialsField, string | null>>
const materialsFields = MATERIALS_FIELD_GROUPS.flatMap((group) => group.fields.map((field) => field.key))

export function editableMaterialsRow(row: VariantEdits): VariantEdits {
  const edited: VariantEdits = { row_number: row.row_number }
  for (const field of materialsFields) {
    if (typeof row[field] === "string" || row[field] === null) edited[field] = row[field]
  }
  return edited
}

export function workbookEdits(original: MaterialsVariant[], rows: VariantEdits[]) {
  const byLine = new Map(original.map((row) => [row.row_number, row]))
  return rows.flatMap((row) => {
    const before = byLine.get(row.row_number)
    if (!before) return []
    const edited: VariantEdits = { row_number: row.row_number }
    for (const field of materialsFields) {
      if ((row[field] ?? null) !== (before[field] ?? null)) edited[field] = row[field] ?? null
    }
    return Object.keys(edited).length > 1 ? [edited] : []
  })
}

export interface WorkbookInfo {
  filename: string
  sheet_name?: string | null
  style_code?: string | null
  factory_no?: string | null
  variant_count?: number | null
}

export interface MaterialsUpload extends WorkbookInfo {
  sha256: string
  stated_uuid?: string | null
  download_url?: string | null
}

export interface MaterialsVariant extends VariantEdits {
  sku: string | null
  material?: string | null
  factory_no?: string | null
  factory?: string | null
}

export interface MaterialsIssue {
  row_number: number
  field: string
  value: string | null
  code: string
  message: string
}

export interface MaterialsAttributes {
  brand_scope: string
  fields: Partial<Record<MaterialsField, { label: string; options: { id: number; value: string }[] }>>
}

export interface MaterialsValidation {
  issues: MaterialsIssue[]
  dictionary_available: boolean
  can_submit: boolean
  sha256: string | null
  style_no: string
  collection_source: MaterialsCollection["source"]
}

export interface MaterialsValidationBody {
  expected_revision: number
  style_no: string
  correction_reason?: string
  variants: VariantEdits[]
  remark?: string
  factory_no?: string
}

export interface MaterialsCollection {
  source: "manual" | "workbook"
  sha256: string
  remark: string | null
  variants: MaterialsVariant[]
}

export interface MaterialsItem {
  permanent_style_id: string
  style_no: string | null
  image: StyleImage | null
  buyer_label: string | null
  brand_name: string
  factory: string | null
  factory_no: string | null
  current_node: string | null
  status: MaterialsStatus
  revision: number
  can_submit: boolean
  can_correct?: boolean | null
  can_edit_factory?: boolean
  factory_supplier?: SupplierOption | null
  can_edit_style_no?: boolean | null
  unavailable_reason: string | null
  entered_at: string
  completed_at: string | null
  upload: MaterialsUpload | null
  collection?: MaterialsCollection | null
}

export type MaterialsPage = PageData<MaterialsItem>

export function currentFactoryLabel(detail: Pick<MaterialsItem, "factory" | "factory_supplier">) {
  const code = detail.factory_supplier?.factory_code
  return detail.factory ? `${detail.factory}${code ? ` · ${code}` : ""}` : "未设置"
}

export interface FactoryChangeInput {
  request_id: string
  expected_actor_open_id: string
  expected_revision: number
  expected_factory: string | null
  expected_supplier_id: string | null
  supplier_id: string
  supplier_name: string
  factory_code: string | null
  reason: string
}

export interface FactoryChangeResult {
  request_id: string
  permanent_style_id: string
  event_type: "materials_factory_changed"
  node: "资料收集"
  revision: number
  status: "active" | "passed"
  previous_factory: string | null
  supplier: SupplierOption
  occurred_at: string
  replayed: boolean
}

export type FactoryChangeRequest = { request_id: string; retry_allowed: false } & (
  | { state: "recorded"; result: FactoryChangeResult }
  | { state: "unknown"; result: null }
)

export interface PendingFactoryChange {
  accountId: string
  id: string
  requestId: string
  revision: number
  status: MaterialsStatus
  supplierId: string
}

export interface MaterialsVersion {
  style_no: string | null
  collection: MaterialsCollection | null
  upload: MaterialsUpload | null
  fields: Record<string, unknown> | null
}

export interface MaterialsCorrection {
  event_type?: "materials_corrected" | "materials_factory_changed"
  request_id: string
  occurred_at: string
  actor: { id: string; name?: string | null }
  reason: string
  before: MaterialsVersion
  after: MaterialsVersion
}

export const MATERIALS_CORRECTIONS_PAGE_SIZE = 5

export interface MaterialsPreview extends MaterialsUpload {
  permanent_style_id: string
  revision: number
  preview_token: string
  variants: MaterialsVariant[]
  warnings: string[]
  issues: MaterialsIssue[]
  matched_factory_no?: string | null
  dictionary_available: boolean
}

export interface MaterialsResult {
  request_id: string
  permanent_style_id: string
  style_no?: string
  event_type?: "materials_imported" | "materials_corrected"
  sha256: string
  node: "资料收集"
  status: "passed"
  revision: number
  occurred_at: string
  replayed: boolean
}

export type MaterialsRequest = { request_id: string; retry_allowed: false } & (
  | { state: "recorded"; result: MaterialsResult }
  | { state: "unknown"; result: null }
)

export interface PendingMaterials {
  accountId: string
  id: string
  requestId: string
  revision: number
  sha256: string
  filename: string
  source?: MaterialsCollection["source"]
  styleNo?: string
  correcting?: boolean
}

export const MATERIALS_MAX_BYTES = 5 * 1024 * 1024
export const MATERIALS_MAX_ROWS = 250
export const MATERIALS_MAX_FIELD = 256
export const MATERIALS_MAX_REMARK = 2000
export const MATERIALS_SHA = /^[a-f0-9]{64}$/
export const MATERIALS_STYLE_NO = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/
export const isMaterialsRevision = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0

export function isMaterialsIssue(issue: unknown): issue is MaterialsIssue {
  if (!issue || typeof issue !== "object") return false
  const { row_number, field, value, code, message } = issue as Partial<MaterialsIssue>
  return isMaterialsRevision(row_number) && typeof field === "string" && typeof code === "string" &&
    (value === null || typeof value === "string") && typeof message === "string"
}

export function materialsFieldLabel(field: string) {
  for (const group of MATERIALS_FIELD_GROUPS) {
    const match = group.fields.find((entry) => entry.key === field)
    if (match) return match.label
  }
  return "资料"
}

// 与 Next 代理使用同一个环境标识，防止正式和测试环境共用待核对请求。
function pendingKey(id: string) {
  const scope = process.env.BUYER_DRAFT_SCOPE
  if (!scope) throw new Error("暂无法确认当前环境，不能提交资料。")
  return `jinbankuai:materials-pending:v1:${scope}:${id}`
}

export function readPendingMaterials(id: string): PendingMaterials | null {
  const raw = sessionStorage.getItem(pendingKey(id))
  if (raw === null) return null
  const value = JSON.parse(raw) as Partial<PendingMaterials> | null
  if (!value || value.id !== id || !IDENTITY_UUID.test(value.id) ||
      typeof value.requestId !== "string" || !IDENTITY_UUID.test(value.requestId) ||
      typeof value.accountId !== "string" || !value.accountId ||
      typeof value.filename !== "string" || !value.filename ||
      typeof value.sha256 !== "string" || !MATERIALS_SHA.test(value.sha256) ||
      (value.styleNo !== undefined && (typeof value.styleNo !== "string" || !value.styleNo)) ||
      (value.correcting !== undefined && typeof value.correcting !== "boolean") ||
      (value.source !== undefined && value.source !== "workbook" && value.source !== "manual") ||
      !isMaterialsRevision(value.revision)) {
    throw new Error("待核对记录无法读取，请联系管理员，暂勿重新提交。")
  }
  return value as PendingMaterials
}

export function savePendingMaterials(entry: PendingMaterials) {
  if (readPendingMaterials(entry.id) || readPendingFactory(entry.id)) throw new Error("这款已有待核对请求，请刷新页面后核对。")
  sessionStorage.setItem(pendingKey(entry.id), JSON.stringify(entry))
}

export function clearPendingMaterials(entry: PendingMaterials) {
  if (readPendingMaterials(entry.id)?.requestId === entry.requestId) sessionStorage.removeItem(pendingKey(entry.id))
}

export function matchesMaterialsResult(result: MaterialsResult | null, entry: PendingMaterials) {
  return result?.request_id === entry.requestId && result.permanent_style_id === entry.id &&
    result.sha256 === entry.sha256 && result.node === "资料收集" && result.status === "passed" &&
    (!entry.styleNo || result.style_no === entry.styleNo) &&
    (entry.correcting === undefined || result.event_type === (entry.correcting ? "materials_corrected" : "materials_imported")) &&
    result.revision === entry.revision + 1
}

export function readPendingFactory(id: string): PendingFactoryChange | null {
  const raw = sessionStorage.getItem(`${pendingKey(id)}:factory`)
  if (raw === null) return null
  const value = JSON.parse(raw) as Partial<PendingFactoryChange> | null
  if (!value || value.id !== id || !IDENTITY_UUID.test(id) || !isMaterialsRevision(value.revision) ||
      typeof value.requestId !== "string" || !IDENTITY_UUID.test(value.requestId) ||
      typeof value.accountId !== "string" || !value.accountId ||
      typeof value.supplierId !== "string" || !/^[1-9][0-9]{0,18}$/.test(value.supplierId) ||
      (value.status !== "pending" && value.status !== "completed")) {
    throw new Error("工厂变更记录无法读取，请联系管理员，暂勿重复提交。")
  }
  return value as PendingFactoryChange
}

export function savePendingFactory(entry: PendingFactoryChange) {
  if (readPendingMaterials(entry.id) || readPendingFactory(entry.id)) throw new Error("这款已有待核对请求，请先核对。")
  sessionStorage.setItem(`${pendingKey(entry.id)}:factory`, JSON.stringify(entry))
}

export function clearPendingFactory(entry: PendingFactoryChange) {
  if (readPendingFactory(entry.id)?.requestId === entry.requestId) sessionStorage.removeItem(`${pendingKey(entry.id)}:factory`)
}

export function matchesFactoryResult(result: FactoryChangeResult | null, entry: PendingFactoryChange) {
  return result?.request_id === entry.requestId && result.permanent_style_id === entry.id &&
    result.event_type === "materials_factory_changed" && result.node === "资料收集" &&
    result.status === (entry.status === "pending" ? "active" : "passed") &&
    result.revision === entry.revision + 1 && result.supplier?.id === entry.supplierId
}

export function materialsWorkbookHref(id: string, url?: string | null) {
  const expected = `/api/jinbankuai/materials-collection/${encodeURIComponent(id)}/workbook`
  return url === expected ? expected : null
}
