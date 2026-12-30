import type { OverviewBatchTaskCreate, OverviewFilters, OverviewResponse, OverviewTaskCreate, OverviewWeek } from "@/lib/stock-overview"
import {
  getProductArchiveBrandLabel,
  type BrandKey,
  type ProductArchiveBrandKey,
  type ProductArchiveRecordBrandKey,
} from "@/lib/brands"
import type {
  ImageLookupResult,
  ProductListItem,
  ProductListResponse,
  ProductRecycleResponse,
  ProductTagDefinition,
  ProductGoodsResponse,
  FactoryChannelDashboardResponse,
  ProductMutationPayload,
  ProductColorBarcodeListResponse,
  ProductAuxiliaryOptionsResponse,
  ProductAuxiliaryAttributeMetadataResponse,
  ProductAuxiliaryAttributeWritePayload,
  ManagedProductAuxiliaryAttributeItem,
  ManagedProductAuxiliaryAttributeListResponse,
  ColorBarcodeBrandSummary,
  ColorBarcodeWritePayload,
  ManagedColorBarcodeItem,
  ManagedColorBarcodeListResponse,
  SizeGroup,
  SizeGroupWritePayload,
  ProductImageRefreshStatus,
  RefreshProductImagesResult,
  AuthDepartment,
  AuthRole,
  AuthUser,
  PageAccessSettings,
  AccessGroup,
  AccessBrand,
  FineTableResponse,
  FineTableSnapshotListResponse,
  FineTableSnapshotResponse,
  GeneralCustomerBrandItem,
  GeneralCustomerBrandListResponse,
  GeneralCustomerShopItem,
  GeneralCustomerShopListResponse,
  GeneralCustomerUnitItem,
  GeneralCustomerUnitListResponse,
  OperationLogResponse,
  ScheduledTaskBusinessStatusListResponse,
  ScheduledTaskRunItem,
  ScheduledTaskRunListResponse,
} from "@/lib/types"
import { INVENTORY_IMPORT_MAX_FILE_BYTES } from "@/lib/upload-limits.mjs"
import { notifyBusinessMutation, publishBusinessDataChange } from "@/lib/business-data-sync"
import { requestSessionCheck } from "@/lib/auth-session-events"
import { isProductImportValidation, type ProductImportValidation } from "@/lib/product-import-validation"
import { isPostedProductChangeWarning, type PostedProductChangeWarning } from "@/lib/posted-product-change"
import type { StockAlertFilters, StockAlertKind, StockAlertResponse, StockAlertRuleWrite } from "@/lib/stock-alerts"
import type { AutoAssignmentRule, ClearanceDecision, PortfolioDetail, PortfolioFilters, PortfolioResponse } from "@/lib/stock-portfolio"
import type { QualityReportList } from "@/lib/product-quality-reports"
import type { ArrivalBoard, ArrivalScope, ArrivalWrite, OrderLinkWrite, Campaign, CampaignWrite, ClearanceRecovery, ClearanceWeek, PlanFilters, Quantities, StockPlan } from "@/lib/stock-planning"
import type { BrandRuleRecord, ReplenishmentAllocationRecord, ReplenishmentAllocationWrite, ReplenishmentFilters, ReplenishmentResponse, ReplenishmentRule, ReplenishmentRuleResponse } from "@/lib/stock-replenishment"
import type { StockingReport } from "@/lib/new-product-stocking"
import type { StockAlertTask, TaskAssignee, TaskCreate, TaskEventsResponse, TaskFilters, TaskListResponse, TaskUpdate } from "@/lib/stock-alert-tasks"
import type { TaskBatchCreate, TaskBatchResult, TaskBatchUpdate } from "@/lib/stock-alert-tasks"

import type {
  SeasonalFilters,
  SeasonalItemReview,
  SeasonalResponse,
} from "@/lib/seasonal-analysis"

const API_PREFIX = "/api"
const SESSION_CHECK_EXCLUDED_PATHS = new Set(["/auth/login", "/auth/logout", "/auth/register", "/auth/me"])

export function getNewProductStocking(signal: AbortSignal, refresh: boolean) {
  return request<StockingReport>(`/stock-alerts/new-product-stocking${refresh ? "?refresh=true" : ""}`, { signal, cache: "no-store" })
}

export const newProductStockingExportUrl = `${API_PREFIX}/stock-alerts/new-product-stocking/export`

export function getStockAlertTasks(filters: TaskFilters, signal?: AbortSignal) {
  const search = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => search.set(key, String(value)))
  return request<TaskListResponse>(`/stock-alerts/tasks?${search}`, { signal, cache: "no-store" })
}

export function getStockAlertTask(id: number, signal?: AbortSignal) {
  return request<{ item: StockAlertTask }>(`/stock-alerts/tasks/${id}`, { signal, cache: "no-store" })
}

export function getStockAlertTaskEvents(id: number, page: number, signal?: AbortSignal) {
  return request<TaskEventsResponse>(`/stock-alerts/tasks/${id}/events?page=${page}`, { signal, cache: "no-store" })
}

export function getStockAlertAssignees(signal?: AbortSignal) {
  return request<{ items: TaskAssignee[] }>("/stock-alerts/tasks/assignees", { signal, cache: "no-store" })
}

export function createStockAlertTask(payload: TaskCreate) {
  return request<{ item: StockAlertTask }>("/stock-alerts/tasks", { method: "POST", body: JSON.stringify(payload) })
}

export function updateStockAlertTask(id: number, payload: TaskUpdate) {
  return request<{ item: StockAlertTask }>(`/stock-alerts/tasks/${id}`, { method: "PATCH", body: JSON.stringify(payload) })
}

export function createStockAlertTasks(payload: TaskBatchCreate) {
  return request<TaskBatchResult>("/stock-alerts/tasks/batch-create", { method: "POST", body: JSON.stringify(payload) })
}

export function updateStockAlertTasks(payload: TaskBatchUpdate) {
  return request<TaskBatchResult>("/stock-alerts/tasks/batch-update", { method: "POST", body: JSON.stringify(payload) })
}

export async function getStockAlertOptions(signal?: AbortSignal) {
  const result = await request<{ brands: Array<{ value: string; label: string }> }>("/stock-alerts/options", { signal })
  return { ...result, brands: result.brands.map((brand) => ({
    ...brand, label: getProductArchiveBrandLabel(brand.value, brand.label),
  })) }
}

export function getStockOverview(filters: OverviewFilters, options: { signal?: AbortSignal; refresh?: boolean } = {}) {
  const search = new URLSearchParams(Object.entries(filters).map(([key, value]) => [key, String(value)]))
  if (options.refresh) search.set("refresh", "true")
  return request<OverviewResponse>(`/stock-alerts/overview?${search}`, { signal: options.signal, cache: "no-store" })
}

export function getStockPortfolio(brand: string, filters: PortfolioFilters, signal?: AbortSignal, refresh = false) {
  const search = new URLSearchParams(Object.entries({ brand, ...filters }).map(([key, value]) => [key, String(value)]))
  if (refresh) search.set("refresh", "true")
  return request<PortfolioResponse>(`/stock-alerts/overview/portfolio?${search}`, { signal, cache: "no-store" })
}

export function getStockPortfolioItem(brand: string, productId: number, signal?: AbortSignal) {
  return request<PortfolioDetail>(`/stock-alerts/overview/items/${productId}?${new URLSearchParams({ brand })}`, { signal, cache: "no-store" })
}

export function saveStockClearance(brand: string, product_id: number, confirmed: boolean, reason: string, version: number) {
  return request<{ message: string; item: ClearanceDecision }>("/stock-alerts/overview/clearance",
    { method: "PUT", body: JSON.stringify({ brand, product_id, confirmed, reason, version }) })
}

export function getStockAutoAssignment(brand: string, signal?: AbortSignal) {
  return request<{ items: AutoAssignmentRule[] }>(`/stock-alerts/overview/auto-assignment?${new URLSearchParams({ brand })}`, { signal, cache: "no-store" })
}

export function saveStockAutoAssignment(brand: string, rule: AutoAssignmentRule) {
  return request<{ message: string; item: AutoAssignmentRule }>("/stock-alerts/overview/auto-assignment",
    { method: "PUT", body: JSON.stringify({ brand, kind: rule.kind, enabled: rule.enabled, assignee_id: rule.assignee_id, due_days: rule.due_days, version: rule.version }) })
}

export function getStockPlan(brand: string, productId: number, filters: PlanFilters = {}, signal?: AbortSignal) {
  const query = new URLSearchParams({ brand })
  for (const [key, value] of Object.entries(filters)) if (value !== undefined) query.set(key, String(value))
  return request<StockPlan>(`/stock-alerts/planning/items/${productId}?${query}`, { signal, cache: "no-store" })
}

export function saveStockSizeBaseline(brand: string, product_id: number, weights: Quantities, season?: string) {
  return request<{ message: string }>("/stock-alerts/planning/size-baseline", { method: "PUT", body: JSON.stringify({ brand, product_id, weights, season }) })
}

export function listStockCampaigns(brand: string, signal?: AbortSignal) {
  return request<{ items: Campaign[] }>(`/stock-alerts/planning/campaigns?${new URLSearchParams({ brand })}`, { signal, cache: "no-store" })
}

export function saveStockCampaign(brand: string, values: CampaignWrite) {
  return request<{ message: string; item: Campaign }>("/stock-alerts/planning/campaigns", { method: "POST", body: JSON.stringify({ brand, ...values }) })
}

export function getStockArrivalBoard(brand: string, scope: ArrivalScope, page: number, signal?: AbortSignal) {
  const params = new URLSearchParams({ brand, scope, page: String(page) })
  return request<ArrivalBoard>(`/stock-alerts/planning/arrivals?${params}`, { signal, cache: "no-store" })
}

export function saveStockPurchaseOrderLink(brand: string, product_id: number, values: OrderLinkWrite) {
  return request<{ message: string }>("/stock-alerts/planning/purchase-order-link",
    { method: "PUT", body: JSON.stringify({ brand, product_id, ...values }) })
}

export function saveStockArrival(brand: string, product_id: number, values: ArrivalWrite) {
  return request<{ message: string }>("/stock-alerts/planning/arrivals", { method: "PUT", body: JSON.stringify({ brand, product_id, ...values }) })
}

export function getStockClearanceWeek(brand: string, first: string, signal?: AbortSignal) {
  return request<ClearanceWeek>(`/stock-alerts/planning/clearance-week?${new URLSearchParams({ brand, first })}`, { signal, cache: "no-store" })
}

export function saveStockClearanceRecovery(brand: string, first: string, product_id: number, values: ClearanceRecovery) {
  return request<{ message: string; item: ClearanceRecovery }>("/stock-alerts/planning/clearance-week/recovery", { method: "PUT", body: JSON.stringify({ brand, first, product_id, ...values }) })
}

export function getStockOverviewWeek(brand: string, signal?: AbortSignal) {
  return request<OverviewWeek>(`/stock-alerts/overview/week?${new URLSearchParams({ brand })}`, { signal, cache: "no-store" })
}

export function createOverviewTasks(payload: OverviewBatchTaskCreate) {
  return request<TaskBatchResult<string>>("/stock-alerts/tasks/batch-from-overview", { method: "POST", body: JSON.stringify(payload) })
}

export function createOverviewTask(payload: OverviewTaskCreate) {
  return request<{ item: StockAlertTask }>("/stock-alerts/tasks/from-overview", { method: "POST", body: JSON.stringify(payload) })
}

export function getStockAlerts(filters: StockAlertFilters, kind: StockAlertKind, options: { signal?: AbortSignal; refresh?: boolean } = {}) {
  const search = new URLSearchParams({ kind })
  Object.entries(filters).forEach(([key, value]) => search.set(key, String(value)))
  if (options.refresh) search.set("refresh", "true")
  return request<StockAlertResponse>(`/stock-alerts?${search}`, { signal: options.signal, cache: "no-store" })
}

export function saveStockAlertRule(payload: StockAlertRuleWrite) {
  return request<{ message: string }>("/stock-alerts/rules", { method: "PUT", body: JSON.stringify(payload) })
}

export function getReplenishment(filters: ReplenishmentFilters, options: { signal?: AbortSignal; refresh?: boolean } = {}) {
  const search = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => search.set(key, String(value)))
  if (options.refresh) search.set("refresh", "true")
  return request<ReplenishmentResponse>(`/stock-alerts/replenishment?${search}`, { signal: options.signal, cache: "no-store" })
}

export function saveReplenishmentAllocation(payload: ReplenishmentAllocationWrite) {
  return request<ReplenishmentAllocationRecord>("/stock-alerts/replenishment/allocation", {
    method: "PUT", body: JSON.stringify(payload),
  })
}

export function getBrandRules(brand: string, signal?: AbortSignal) {
  return request<BrandRuleRecord>(`/stock-alerts/replenishment/brand-rules?${new URLSearchParams({ brand })}`, { signal, cache: "no-store" })
}

export function saveBrandRules(payload: Pick<BrandRuleRecord, "brand" | "version" | "values">) {
  return request<BrandRuleRecord>("/stock-alerts/replenishment/brand-rules", { method: "PUT", body: JSON.stringify(payload) })
}

export function getReplenishmentRule(brand: string, supplier: string, signal?: AbortSignal) {
  return request<ReplenishmentRuleResponse>(`/stock-alerts/replenishment/rules?${new URLSearchParams({ brand, supplier })}`, { signal, cache: "no-store" })
}

export function saveReplenishmentRule(payload: ReplenishmentRule & { brand: string; supplier: string }) {
  return request<{ message: string }>("/stock-alerts/replenishment/rules", { method: "PUT", body: JSON.stringify(payload) })
}

export class ApiError extends Error {
  public readonly validation: ProductImportValidation | null
  public readonly postedChange: PostedProductChangeWarning | null
  constructor(
    public readonly status: number,
    message: string | ProductImportValidation | PostedProductChangeWarning
  ) {
    super(typeof message === "string" ? message : message.message)
    this.name = "ApiError"
    this.validation = isProductImportValidation(message) ? message : null
    this.postedChange = isPostedProductChangeWarning(message) ? message : null
  }
}

function validateInventoryImportFile(file: File) {
  if (file.size > INVENTORY_IMPORT_MAX_FILE_BYTES) {
    throw new ApiError(413, "导入文件不能超过 100MB，请拆分 Excel 后重试")
  }
}

async function readApiError(response: Response) {
  const text = (await response.text()).trim()
  const isHtml = (value: string) => /<!doctype\s+html\b|<\/?(?:html|head|body|title)\b/i.test(value)
  try {
    const parsed = JSON.parse(text) as { detail?: unknown; code?: unknown }
    if (response.status === 403 && parsed?.code === "feishu_binding_required") requestSessionCheck()
    if (isProductImportValidation(parsed?.detail)) return parsed.detail
    if (isPostedProductChangeWarning(parsed?.detail)) return parsed.detail
    if (typeof parsed?.detail === "string" && !isHtml(parsed.detail)) {
      return parsed.detail
    }
  } catch {
    // Gateways may return HTML or plain text instead of the API's JSON format.
  }
  if (response.status === 502) {
    return "服务连接暂时中断（502），请稍后重试；若刚才正在导入或保存，请先核对结果，避免重复提交。"
  }
  if (response.status === 503) {
    return "服务暂时不可用（503），请稍后重试。"
  }
  if (response.status === 504) {
    return "服务器响应超时（504）；若刚才正在导入或保存，请先核对结果，避免重复提交。"
  }
  if (response.status === 500 && (!text || text.toLowerCase() === "internal server error")) {
    return "服务器处理异常（500），请联系管理员检查后端日志；若刚才正在导入或保存，请先核对结果，避免重复提交。"
  }
  if (!text || response.headers.get("Content-Type")?.toLowerCase().includes("text/html") || isHtml(text)) {
    return `请求失败（${response.status}），请稍后重试或联系管理员。`
  }
  return text
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_PREFIX}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  })

  if (!response.ok) {
    if (response.status === 401 && !SESSION_CHECK_EXCLUDED_PATHS.has(path)) requestSessionCheck()
    throw new ApiError(response.status, await readApiError(response))
  }

  const result = (await response.json()) as T
  notifyBusinessMutation(path, init.method)
  return result
}

export function login(payload: { username: string; password: string }) {
  return request<{ user: AuthUser; message: string }>("/auth/login", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function register(payload: {
  username: string
  password: string
  display_name: string
  department_code: string
}) {
  return request<{ user: AuthUser; message: string }>("/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function logout() {
  return request<{ message: string }>("/auth/logout", {
    method: "POST",
  })
}

export function getCurrentUser(signal?: AbortSignal) {
  return request<{ user: AuthUser }>("/auth/me", { signal, cache: "no-store" })
}

export function getFeishuStatus(signal?: AbortSignal) {
  return request<{ enabled: boolean; bound: boolean }>("/auth/feishu/status", { signal, cache: "no-store" })
}

export function startFeishuAuthorization(payload: { mode: "login" } | { mode: "bind"; password?: string }) {
  return request<{ authorize_url: string }>("/auth/feishu/start", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export type PinnedPageTabs = {
  pinned_paths: string[]
  purchase_details?: { id: number; document_number: string; summary: string }[]
}

export function getPinnedPageTabs() {
  return request<PinnedPageTabs>("/auth/me/page-tabs")
}

export function setPageTabPinned(pagePath: string, pinned: boolean) {
  return request<PinnedPageTabs>("/auth/me/page-tabs", {
    method: pinned ? "PUT" : "DELETE",
    body: JSON.stringify({ page_path: pagePath }),
  })
}

export function getAuthOptions() {
  return request<{
    departments: AuthDepartment[]
    roles: AuthRole[]
    has_users: boolean
  }>("/auth/options")
}

export type AccessLogItem = {
  id: number
  created_at: string
  event_type: string
  outcome: string
  user_id: number | null
  username: string | null
  display_name: string | null
  department_code: string | null
  role_code: string | null
  client_ip: string | null
  method: string
  route: string
  status_code: number
  duration_ms: number
  details: Record<string, unknown>
}

export type AccessLogSnapshot = {
  snapshot_id: number
  brand_labels: Record<string, string>
  total: number
  daily_counts: { date: string; count: number }[]
  storage_bytes: number | null
}

export type AccessLogPage = AccessLogSnapshot & {
  items: AccessLogItem[]
  page: number
  page_size: number
}

export function listAccessLogs(params: {
  query: string
  event_type: string
  outcome: string
  date_start: string
  date_end: string
  page: number
  page_size: number
  snapshot?: AccessLogSnapshot
}, signal: AbortSignal) {
  const { snapshot, ...filters } = params
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") search.set(key, String(value))
  }
  if (!filters.date_start && !filters.date_end) search.set("all_dates", "true")
  if (snapshot) {
    search.set("snapshot_id", String(snapshot.snapshot_id))
    search.set("include_summary", "false")
    return request<Pick<AccessLogPage, "items" | "page" | "page_size" | "snapshot_id">>(
      `/auth/admin/access-logs?${search}`, { signal, cache: "no-store" }
    ).then((page) => ({ ...snapshot, ...page }))
  }
  return request<AccessLogPage>(`/auth/admin/access-logs?${search}`, { signal, cache: "no-store" })
}

export function listAdminUsers(params: {
  page: number
  pageSize: number
  nameQuery?: string
  status?: "active" | "disabled"
}) {
  const search = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.nameQuery?.trim()) search.set("name_query", params.nameQuery.trim())
  if (params.status) search.set("status", params.status)
  return request<{
    items: AuthUser[]
    access_groups?: AccessGroup[]
    access_brands?: AccessBrand[]
    total: number
    page: number
    page_size: number
    stats: { total?: number; active: number; disabled: number; department_count: number }
  }>(`/auth/admin/users?${search.toString()}`)
}

export function createAdminUser(payload: {
  username: string
  password: string
  display_name: string
  department_code: string
  role_code: string
  status: string
  page_access?: PageAccessSettings
  group_ids?: number[]
}) {
  return request<{ item: AuthUser; message: string }>("/auth/admin/users", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateAdminUser(
  id: number,
  payload: Partial<
    Pick<AuthUser, "display_name" | "department_code" | "role_code" | "status">
  > & { password?: string }
) {
  return request<{ item: AuthUser; message: string }>(
    `/auth/admin/users/${id}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    }
  )
}

export function updateAdminUserPageAccess(
  userId: number,
  settings: PageAccessSettings,
  expected: PageAccessSettings,
  membership?: { group_ids: number[]; expected_group_ids: number[] },
) {
  return request<{ item: AuthUser; message: string }>(`/auth/admin/users/${userId}/page-access`, {
    method: "PUT",
    body: JSON.stringify({ settings, expected, ...membership }),
  }).then((result) => {
    requestSessionCheck(userId)
    return result
  })
}

export function saveAccessGroup(name: string, settings: PageAccessSettings, original?: AccessGroup) {
  return request<{ item: Omit<AccessGroup, "member_count"> }>(
    original ? `/auth/admin/access-groups/${original.id}` : "/auth/admin/access-groups",
    { method: original ? "PUT" : "POST", body: JSON.stringify({ name, settings, version: original?.version }) }
  )
}

export function deleteAccessGroup(group: AccessGroup) {
  return request<{ message: string }>(`/auth/admin/access-groups/${group.id}?version=${group.version}`, {
    method: "DELETE",
  })
}

export async function unbindAdminUserFeishu(id: number) {
  const result = await request<{ bound: boolean; message: string }>(`/auth/admin/users/${id}/feishu`, { method: "DELETE" })
  requestSessionCheck(id)
  return result
}

export function listOperationLogs(params: {
  module:
    | "product"
    | "size_group"
    | "color_barcode"
    | "product_auxiliary_attribute"
    | "product_tag"
    | "product_goods"
    | "fine_table"
    | "inventory"
    | "purchase"
    | "purchase_inbound_detail"
    | "sales_detail"
    | "purchase_order_detail"
    | "supplier"
    | "supplier_brand"
    | "warehouse"
    | "account_subject"
    | "general_customer"
    | "user"
  query?: string
  page: number
  pageSize: number
  documentDateStart?: string
  documentDateEnd?: string
  warehouses?: readonly string[]
  timeSort?: "asc" | "desc"
  signal?: AbortSignal
}) {
  const search = new URLSearchParams({
    module: params.module,
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.query) search.set("query", params.query)
  if (params.documentDateStart) search.set("document_date_start", params.documentDateStart)
  if (params.documentDateEnd) search.set("document_date_end", params.documentDateEnd)
  for (const warehouse of params.warehouses ?? []) search.append("warehouse", warehouse)
  if (params.timeSort) search.set("time_sort", params.timeSort)
  return request<OperationLogResponse>(`/operation-logs?${search.toString()}`, { signal: params.signal })
}

export function getProductYears(brand: ProductArchiveBrandKey) {
  return request<{ years: string[] }>(`/products/${brand}/years`)
}

export type ProductSearchOptions = {
  years: string[]
  seasons: string[]
  product_names: string[]
  supplier_names?: string[]
}

export function getProductSearchOptions(brand: ProductArchiveBrandKey) {
  return request<ProductSearchOptions>(`/products/${brand}/search-options`, { cache: "no-store" })
}

export type ProductBarcodeItem = {
  id: number
  brand: string
  sku: string | null
  original_sku: string | null
  product_name: string | null
  color: string | null
  color_code: string | null
  size_range: string | null
  barcode_build_rule: string | null
  size_name: string | null
  size_barcode: string | null
  barcode: string | null
  issue: string
}

export type ProductBarcodeResponse = {
  items: ProductBarcodeItem[]
  total: number
  page: number
  page_size: number
}

export function listProductBarcodes(params: { brand: string; query: string; page: number; pageSize: number }, signal?: AbortSignal) {
  const search = new URLSearchParams({ brand: params.brand, query: params.query, page: String(params.page), page_size: String(params.pageSize) })
  return request<ProductBarcodeResponse>(`/products/barcodes?${search.toString()}`, { cache: "no-store", signal })
}

export async function downloadProductBarcodes(params: { brand: string; query: string }, signal?: AbortSignal) {
  const search = new URLSearchParams(params)
  const response = await fetch(`${API_PREFIX}/products/barcodes/export?${search.toString()}`, {
    credentials: "include", cache: "no-store", signal,
  })
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  const blob = await response.blob()
  signal?.throwIfAborted()
  const filename = filenameFromContentDisposition(response.headers.get("content-disposition"), "条码搜索.xlsx")
  downloadBlob(blob, filename)
  return { filename, size: blob.size }
}

export function listProductColorBarcodes(brand: ProductArchiveRecordBrandKey) {
  const search = new URLSearchParams({ brand })
  return request<ProductColorBarcodeListResponse>(
    `/products/color-barcodes?${search.toString()}`
  )
}

export function listSizeGroups() {
  return request<{ items: SizeGroup[] }>("/size-groups")
}

export function listSizeGroupOptions() {
  return request<{ items: SizeGroup[] }>("/size-groups/options")
}

export function createSizeGroup(payload: SizeGroupWritePayload) {
  return request<{ item: SizeGroup; message: string }>("/size-groups", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateSizeGroup(id: number, payload: SizeGroupWritePayload) {
  return request<{ item: SizeGroup; message: string }>(`/size-groups/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  })
}

export function deleteSizeGroup(id: number) {
  return request<{ message: string }>(`/size-groups/${id}`, {
    method: "DELETE",
  })
}

export type ProductSelectionFilters = {
  brand: ProductArchiveBrandKey
  query?: string
  skuPrefix?: string
  year?: string
  season?: string
  productName?: string
  supplierName?: string
}

export function listProductSelectionIds({ skuPrefix, productName, supplierName, ...filters }: ProductSelectionFilters) {
  return request<{ items: ProductDeleteTarget[]; total: number }>("/products/selection-ids", {
    method: "POST",
    cache: "no-store",
    body: JSON.stringify({ ...filters, sku_prefix: skuPrefix, product_name: productName, supplier_name: supplierName }),
  })
}

export function listProducts(params: ProductSelectionFilters & {
  page: number
  pageSize: number
}) {
  const search = new URLSearchParams({
    brand: params.brand,
    page: String(params.page),
    page_size: String(params.pageSize),
  })

  if (params.query) {
    search.set("query", params.query)
  }
  if (params.skuPrefix) {
    search.set("sku_prefix", params.skuPrefix)
  }
  if (params.year) {
    search.set("year", params.year)
  }
  if (params.season) search.set("season", params.season)
  if (params.productName) search.set("product_name", params.productName)
  if (params.supplierName) search.set("supplier_name", params.supplierName)
  return request<ProductListResponse>(`/products?${search.toString()}`, { cache: "no-store" })
}

export type FineTableFilterField =
  | "sku"
  | "original_sku"
  | "status"
  | "group_name"
  | "product_level"
  | "year"
  | "season_category"
  | "platform"
  | "factory_code"
  | "factory_name"
  | "product_name"
  | "main_style"
  | "style_code"
  | "goods_id"
  | "p_spu"
  | "category_l3"
  | "factory_sku"
  | "execution_standard"
  | "upper_material"
  | "lining_material"
  | "outsole_material"
  | "insole_material"
  | "first_order_time"
  | "sales_tag"
  | "goods_tag"
  | "cost"
  | "final_price"
  | "vip_price"
  | "market_price"
  | "price_band"
  | "activity_profit"
  | "margin_rate"
  | "vip_1d_sales"
  | "vip_3d_sales"
  | "vip_7d_sales"
  | "vip_15d_sales"
  | "vip_30d_sales"
  | "vip_daily_average_sales"
  | "vip_projected_15d_sales"
  | "other_3d_sales"
  | "other_7d_sales"
  | "other_15d_sales"
  | "other_30d_sales"
  | "other_daily_average_sales"
  | "other_projected_15d_sales"
  | "original_other_3d_sales"
  | "original_other_7d_sales"
  | "original_all_7d_sales"
  | "original_other_15d_sales"
  | "original_other_30d_sales"
  | "vip_3d_uv"
  | "vip_7d_uv"
  | "vip_30d_uv"
  | "vip_3d_ctr"
  | "vip_7d_ctr"
  | "vip_30d_ctr"
  | "vip_3d_exposure"
  | "vip_7d_exposure"
  | "vip_30d_exposure"
  | "vip_3d_conversion"
  | "vip_7d_conversion"
  | "vip_30d_conversion"
  | "vip_3d_sales_change_rate"
  | "vip_3d_uv_change_rate"
  | "vip_3d_ctr_change_rate"
  | "vip_3d_conversion_change_rate"
  | "vip_7d_sales_change_rate"
  | "vip_7d_uv_change_rate"
  | "vip_7d_ctr_change_rate"
  | "vip_7d_conversion_change_rate"
  | "vip_30d_reject_count"
  | "vip_30d_reject_rate"
  | "stock_qty"
  | "original_stock_qty"
  | "projected_5d_stock_no_inbound"
  | "inbound_qty"
  | "defect_stock"
  | "original_defect_stock"
  | "original_inbound_qty"
  | "original_order_in_transit_stock"
  | "original_defect_in_transit_stock"
  | "off_shelf_stock"
  | "order_occupy_stock"
  | "order_in_transit_stock"
  | "defect_in_transit_stock"
  | "vip_projected_15d_stock"
  | "other_projected_15d_stock"
  | "risk"
  | "image"
  | `daily_sales_${number}_${"quantity" | "uv"}`
  | `size_${string}`
export type FineTableFilter = {
  field: FineTableFilterField
  operator: "in" | "not_in"
  values: string[]
}
export type FineTableFilterOption = { value: string; count: number }
export type FineTableFilterOptionsResponse = {
  field: FineTableFilterField
  total: number
  truncated: boolean
  options: FineTableFilterOption[]
}

export type FineTableSort = { field: string; direction: "asc" | "desc" }

function appendFineTableSort(search: URLSearchParams, sort?: FineTableSort) {
  if (!sort) return
  search.set("sort_by", sort.field)
  search.set("sort_direction", sort.direction)
}

export function listFineTable(params: {
  brand: Exclude<BrandKey, "all">
  query?: string
  skuPrefix?: string
  filters?: FineTableFilter[]
  sort?: FineTableSort
  page: number
  pageSize: number
  cacheBust?: number | string
  purpose?: "export"
}, signal?: AbortSignal) {
  const search = new URLSearchParams({
    brand: params.brand,
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.query) search.set("query", params.query)
  if (params.skuPrefix) search.set("sku_prefix", params.skuPrefix)
  if (params.filters?.length)
    search.set("filters", JSON.stringify(params.filters))
  if (params.cacheBust) search.set("cache_bust", String(params.cacheBust))
  if (params.purpose) search.set("purpose", params.purpose)
  appendFineTableSort(search, params.sort)
  return request<FineTableResponse>(`/fine-table?${search.toString()}`, { signal })
}

export function listFineTableFilterOptions(params: {
  brand: Exclude<BrandKey, "all">
  field: FineTableFilterField
  filters?: FineTableFilter[]
  query?: string
  skuPrefix?: string
  snapshotDate?: string
}) {
  const search = new URLSearchParams({
    brand: params.brand,
    field: params.field,
  })
  if (params.filters?.length)
    search.set("filters", JSON.stringify(params.filters))
  if (params.query) search.set("query", params.query)
  if (params.skuPrefix) search.set("sku_prefix", params.skuPrefix)
  if (params.snapshotDate) search.set("snapshot_date", params.snapshotDate)
  return request<FineTableFilterOptionsResponse>(
    `/fine-table/filter-options?${search.toString()}`
  )
}

export type ProductGoodsFilterField =
  | "year"
  | "season"
  | "platform"
  | "category_l4"
  | "first_order_date"
  | "factory_sku"
  | "factory_code"
  | "factory_name"
  | "style_code"
  | "goods_code"
  | "color"
  | "cost"
  | "product_role"
  | "product_type"
  | "douyin_hot"
  | "clearance"
  | "remark"
export type ProductGoodsFilterOperator =
  | "contains"
  | "equals"
  | "empty"
  | "not_empty"
  | "in"
  | "not_in"
export type ProductGoodsFilter = {
  field: ProductGoodsFilterField
  operator: ProductGoodsFilterOperator
  value?: string
  values?: string[]
}
export type ProductGoodsFilterOption = { value: string; count: number }
export type ProductGoodsFilterOptionsResponse = {
  field: ProductGoodsFilterField
  total: number
  truncated: boolean
  options: ProductGoodsFilterOption[]
}

export function listProductGoods(params: {
  brand?: BrandKey
  view?: "goods" | "style_summary" | "shortage_risk"
  query?: string
  platform?: string
  filters?: ProductGoodsFilter[]
  snapshotDate?: string
  page: number
  pageSize: number
  cacheBust?: number | string
  purpose?: "export"
}, signal?: AbortSignal) {
  const search = new URLSearchParams({
    brand: params.brand ?? "cbanner_womens",
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.view && params.view !== "goods") search.set("view", params.view)
  if (params.query) search.set("query", params.query)
  if (params.platform) search.set("platform", params.platform)
  if (params.filters?.length)
    search.set("filters", JSON.stringify(params.filters))
  if (params.snapshotDate) search.set("snapshot_date", params.snapshotDate)
  if (params.cacheBust) search.set("cache_bust", String(params.cacheBust))
  if (params.purpose) search.set("purpose", params.purpose)
  return request<ProductGoodsResponse>(`/product-goods?${search.toString()}`, { signal })
}

export function listProductGoodsFilterOptions(params: {
  brand?: BrandKey
  field: ProductGoodsFilterField
  filters?: ProductGoodsFilter[]
  query?: string
  search?: string
  snapshotDate?: string
}) {
  const requestParams = new URLSearchParams({
    brand: params.brand ?? "cbanner_womens",
    field: params.field,
  })
  if (params.filters?.length)
    requestParams.set("filters", JSON.stringify(params.filters))
  if (params.query) requestParams.set("query", params.query)
  if (params.search) requestParams.set("search", params.search)
  if (params.snapshotDate) requestParams.set("snapshot_date", params.snapshotDate)
  return request<ProductGoodsFilterOptionsResponse>(
    `/product-goods/filter-options?${requestParams.toString()}`
  )
}

export function getFactoryChannelDashboard(params: {
  brand: Exclude<BrandKey, "all">
  salesYear?: number
  productYear?: string
  dateStart?: string
  dateEnd?: string
  cacheBust?: string
}, init: RequestInit = {}) {
  const search = new URLSearchParams({ brand: params.brand })
  if (params.salesYear) search.set("sales_year", String(params.salesYear))
  if (params.productYear) search.set("product_year", params.productYear)
  if (params.dateStart) search.set("date_start", params.dateStart)
  if (params.dateEnd) search.set("date_end", params.dateEnd)
  if (params.cacheBust) search.set("cache_bust", params.cacheBust)
  return request<FactoryChannelDashboardResponse>(
    `/product-goods/factory-channel-dashboard?${search.toString()}`,
    init
  )
}

export function updateProductGoods(
  brand: BrandKey,
  id: number,
  payload: Record<
    string,
    string | boolean | number | Record<string, number> | null
  >
) {
  return request<{ message: string }>(`/product-goods/${id}?brand=${brand}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  })
}

export function logProductGoodsExport(payload: {
  brand: Exclude<BrandKey, "all">
  brand_label?: string
  exported_rows: number
  total_rows?: number
  view: "goods" | "style_summary"
  query?: string
  filters?: number
  history_date?: string
  column_count?: number
  filename?: string
}) {
  return request<{ message: string }>("/product-goods/export-log", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function requestPageExportAccess(page: "fine-table" | "product-goods", signal: AbortSignal) {
  return request<{ allowed: boolean }>(`/${page}/export-access`, { signal, cache: "no-store" })
}

export function logFineTableExport(payload: {
  brand: Exclude<BrandKey, "all">
  brand_label?: string
  exported_rows: number
  total_rows?: number
  view?: string
  query?: string
  sku_prefix?: string
  history_date?: string
  column_mode?: string
  column_count?: number
  filename?: string
}) {
  return request<{ message: string }>("/fine-table/export-log", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function listFineTableSnapshots(params: {
  brand: Exclude<BrandKey, "all">
  page: number
  pageSize: number
}) {
  const search = new URLSearchParams({
    brand: params.brand,
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  return request<FineTableSnapshotListResponse>(
    `/fine-table/snapshots?${search.toString()}`
  )
}

export function getFineTableSnapshot(params: {
  id: number
  query?: string
  skuPrefix?: string
  filters?: FineTableFilter[]
  sort?: FineTableSort
  page: number
  pageSize: number
}) {
  const search = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.query) search.set("query", params.query)
  if (params.skuPrefix) search.set("sku_prefix", params.skuPrefix)
  if (params.filters?.length)
    search.set("filters", JSON.stringify(params.filters))
  appendFineTableSort(search, params.sort)
  return request<FineTableSnapshotResponse>(
    `/fine-table/snapshots/${params.id}?${search.toString()}`
  )
}

export function getFineTableSnapshotByDate(params: {
  brand: Exclude<BrandKey, "all">
  snapshotDate: string
  query?: string
  skuPrefix?: string
  filters?: FineTableFilter[]
  sort?: FineTableSort
  page: number
  pageSize: number
  purpose?: "export"
}, signal?: AbortSignal) {
  const search = new URLSearchParams({
    brand: params.brand,
    snapshot_date: params.snapshotDate,
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.query) search.set("query", params.query)
  if (params.skuPrefix) search.set("sku_prefix", params.skuPrefix)
  if (params.filters?.length)
    search.set("filters", JSON.stringify(params.filters))
  appendFineTableSort(search, params.sort)
  if (params.purpose) search.set("purpose", params.purpose)
  return request<FineTableSnapshotResponse>(
    `/fine-table/snapshots/by-date?${search.toString()}`, { signal }
  )
}

export type ProductCopywritingResult = {
  content: string
  model: string
  generated_at: string
  source_updated_at: string
  source_sku: string
  launch_date: string
  stale: boolean
}

export function listProductTags(params: { group?: string; query?: string; includeInactive?: boolean } = {}) {
  const search = new URLSearchParams()
  if (params.group) search.set("group", params.group)
  if (params.query) search.set("query", params.query)
  if (params.includeInactive) search.set("include_inactive", "true")
  return request<{ items: ProductTagDefinition[]; total: number }>(`/product-tags?${search.toString()}`)
}

export function getProductTagMetadata() {
  return request<{ groups: string[]; sources: string[]; statuses: string[] }>("/product-tags/metadata")
}

export function rebuildProductTagsFromProducts() {
  return request<{ result: { brands: number; products: number; tag_definitions: number; assignments: number }; message: string }>("/product-tags/rebuild-from-products", {
    method: "POST",
  })
}

export function updateProductTag(
  id: number,
  payload: { tag_name: string; tag_group: string; sort_order: number; is_active: boolean },
) {
  return request<{ item: ProductTagDefinition; message: string }>(`/product-tags/definitions/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  })
}

export type SavedProductCopywriting = {
  status: "missing" | "pending" | "running" | "failed" | "completed"
  item: ProductCopywritingResult | null
  message: string
  input_prompt: string | null
  prompt_source: "saved" | "previous" | "archive" | null
}

export type RegenerateProductCopywritingResponse = {
  status: "running"
  message: string
  input_prompt: string
}

export type ProductCopywritingHistorySummary = {
  id: number
  generated_at: string
  model: string
  sku: string
}

export type ProductCopywritingHistoryPage = {
  items: ProductCopywritingHistorySummary[]
  next_before_id: number | null
}

export type ProductCopywritingHistoryVersion = {
  id: number
  content: string
  input_prompt: string | null
  model: string
  generated_at: string
  source_sku: string
  launch_date: string | null
  source_updated_at: string | null
  current_template: boolean
  image_source: "us3" | "shared" | "local" | "unknown"
  has_image: boolean
}

export function getProductCopywritingHistory(brand: string, id: number, beforeId?: number) {
  return request<ProductCopywritingHistoryPage>(
    `/product-copywriting/${encodeURIComponent(brand)}/${id}/history${beforeId === undefined ? "" : `?before_id=${beforeId}`}`,
    { method: "GET", cache: "no-store" }
  )
}

export function getProductCopywritingHistoryVersion(brand: string, id: number, historyId: number) {
  return request<ProductCopywritingHistoryVersion>(
    `/product-copywriting/${encodeURIComponent(brand)}/${id}/history/${historyId}`,
    { method: "GET", cache: "no-store" }
  )
}

const pendingProductCopywritingRequests = new Map<string, Promise<SavedProductCopywriting>>()

export function getSavedProductCopywriting(brand: string, id: number) {
  const key = JSON.stringify([brand, id])
  const pending = pendingProductCopywritingRequests.get(key)
  if (pending) return pending
  const promise = request<SavedProductCopywriting>(`/product-copywriting/${encodeURIComponent(brand)}/${id}`, { method: "GET", cache: "no-store" })
    .finally(() => pendingProductCopywritingRequests.delete(key))
  pendingProductCopywritingRequests.set(key, promise)
  return promise
}

export function regenerateProductCopywriting(brand: string, id: number, inputPrompt?: string) {
  return request<RegenerateProductCopywritingResponse>(
    `/product-copywriting/${encodeURIComponent(brand)}/${id}/regenerate`,
    { method: "POST", ...(inputPrompt === undefined ? {} : { body: JSON.stringify({ input_prompt: inputPrompt }) }) }
  )
}

export function getProductQualityReports(brand: string, productId: number, signal?: AbortSignal) {
  return request<QualityReportList>(`/products/${encodeURIComponent(brand)}/${productId}/quality-reports`, { signal, cache: "no-store" })
}

export function productQualityReportUrl(brand: string, productId: number, reportId: string, download = false) {
  const path = `${API_PREFIX}/products/${encodeURIComponent(brand)}/${productId}/quality-reports/${encodeURIComponent(reportId)}`
  return download ? `${path}?download=true` : path
}

export function getProduct(brand: ProductArchiveRecordBrandKey, id: number) {
  return request<ProductListItem>(`/products/${brand}/${id}`)
}

export function createProduct(
  brand: ProductArchiveRecordBrandKey,
  payload: ProductMutationPayload
) {
  return request<{ item: ProductListItem; message: string }>("/products", {
    method: "POST",
    body: JSON.stringify({ brand, payload }),
  })
}

export function updateProduct(
  brand: ProductArchiveRecordBrandKey,
  id: number,
  payload: ProductMutationPayload,
  postedChangeConfirmation?: string,
) {
  const search = postedChangeConfirmation ? `?posted_change_confirmation=${encodeURIComponent(postedChangeConfirmation)}` : ""
  return request<{ item: ProductListItem; message: string }>(
    `/products/${brand}/${id}${search}`,
    {
      method: "PUT",
      body: JSON.stringify({ brand, payload }),
    }
  )
}

export function deleteProduct(brand: ProductArchiveRecordBrandKey, id: number) {
  return request<{ message: string }>(`/products/${brand}/${id}`, {
    method: "DELETE",
  })
}

export type BatchDeleteResult = {
  deleted: number
  message: string
}

export type ProductDeleteTarget = {
  brand: ProductArchiveRecordBrandKey
  id: number
}

export function batchDeleteProducts(
  brand: ProductArchiveRecordBrandKey | ProductDeleteTarget[],
  ids?: number[],
) {
  const body = Array.isArray(brand)
    ? { items: brand }
    : { brand, ids: ids ?? [] }
  return request<BatchDeleteResult>("/products/batch-delete", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function lookupImage(params: {
  brand: ProductArchiveRecordBrandKey
  originalSku: string | null
  sku: string | null
}) {
  return request<ImageLookupResult>("/images/lookup", {
    method: "POST",
    body: JSON.stringify({
      brand: params.brand,
      original_sku: params.originalSku,
      sku: params.sku,
    }),
  })
}

export function refreshProductImages(brand: ProductArchiveBrandKey) {
  const search = new URLSearchParams()
  if (brand !== "all") {
    search.set("brand", brand)
  }
  const suffix = search.toString() ? `?${search.toString()}` : ""
  return request<RefreshProductImagesResult>(
    `/images/refresh-product-images${suffix}`,
    {
      method: "POST",
    }
  )
}

export function getProductImageRefreshStatus() {
  return request<ProductImageRefreshStatus>(
    "/images/refresh-product-images/status"
  )
}

export type ProductExportMode = "with_sizes" | "price"
export type ProductExportSelection = number[] | { selected_by_brand: Record<string, number[]> }

export function buildProductExportUrl(
  brand: ProductArchiveBrandKey,
  selection?: ProductExportSelection,
  mode?: ProductExportMode,
  activityDateStart?: string,
  activityDateEnd?: string,
  year?: string,
  query?: string,
  skuPrefix?: string,
  attributes?: { season?: string; productName?: string; supplierName?: string },
) {
  const params = new URLSearchParams({ brand })
  if (Array.isArray(selection) && selection.length > 0) {
    if (brand === "all") throw new Error("总览导出选中商品需要同时指定品牌和商品 ID")
    params.set("ids", selection.join(","))
  }
  if (mode) {
    params.set("mode", mode)
  }
  if (activityDateStart) {
    params.set("activity_date_start", activityDateStart)
  }
  if (activityDateEnd) {
    params.set("activity_date_end", activityDateEnd)
  }
  if (year) {
    params.set("year", year)
  }
  if (query?.trim()) {
    params.set("query", query.trim())
  }
  if (skuPrefix?.trim()) {
    params.set("sku_prefix", skuPrefix.trim())
  }
  if (attributes?.season?.trim()) params.set("season", attributes.season.trim())
  if (attributes?.productName?.trim()) params.set("product_name", attributes.productName.trim())
  if (attributes?.supplierName?.trim()) params.set("supplier_name", attributes.supplierName.trim())
  const path = selection && !Array.isArray(selection) ? "/products/selection/export" : "/export"
  return `${API_PREFIX}${path}?${params.toString()}`
}

export type ProductExportProgress = {
  phase: "preparing" | "downloading"
  loaded: number
  total: number | null
  percent: number | null
}

function filenameFromContentDisposition(
  header: string | null,
  fallback: string
) {
  if (!header) return fallback
  const encodedMatch = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (encodedMatch?.[1]) {
    try {
      return decodeURIComponent(encodedMatch[1].replace(/^"|"$/g, ""))
    } catch {
      return encodedMatch[1].replace(/^"|"$/g, "")
    }
  }
  const plainMatch = /filename="?([^";]+)"?/i.exec(header)
  return plainMatch?.[1] || fallback
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.style.display = "none"
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

async function downloadExportResponse(response: Response, fallback: string, signal?: AbortSignal) {
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  const blob = await response.blob()
  signal?.throwIfAborted()
  const filename = filenameFromContentDisposition(response.headers.get("content-disposition"), fallback)
  downloadBlob(blob, filename)
  return { filename, size: blob.size }
}

export async function downloadExcelExport(url: string, fallback: string, signal: AbortSignal) {
  const response = await fetch(url, { credentials: "include", cache: "no-store", signal })
  return downloadExportResponse(response, fallback, signal)
}

export async function downloadProductExport(
  brand: ProductArchiveBrandKey,
  selection?: ProductExportSelection,
  mode?: ProductExportMode,
  onProgress?: (progress: ProductExportProgress) => void,
  activityDateStart?: string,
  activityDateEnd?: string,
  year?: string,
  query?: string,
  skuPrefix?: string,
  attributes?: { season?: string; productName?: string; supplierName?: string },
  signal?: AbortSignal,
) {
  onProgress?.({ phase: "preparing", loaded: 0, total: null, percent: null })
  const response = await exportProducts(
    brand, selection, mode, activityDateStart, activityDateEnd, year, query, skuPrefix, attributes, signal,
  )
  signal?.throwIfAborted()

  const totalHeader = response.headers.get("content-length")
  const parsedTotal = totalHeader
    ? Number.parseInt(totalHeader, 10)
    : Number.NaN
  const total =
    Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : null
  const contentType =
    response.headers.get("content-type") ||
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  const filename = filenameFromContentDisposition(
    response.headers.get("content-disposition"),
    "商品信息档案.xlsx"
  )

  onProgress?.({
    phase: "downloading",
    loaded: 0,
    total,
    percent: total ? 0 : null,
  })

  if (!response.body) {
    const blob = await response.blob()
    signal?.throwIfAborted()
    onProgress?.({
      phase: "downloading",
      loaded: blob.size,
      total: total ?? blob.size,
      percent: 100,
    })
    downloadBlob(blob, filename)
    return { filename, size: blob.size }
  }

  const reader = response.body.getReader()
  const chunks: BlobPart[] = []
  let loaded = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      if (!value) continue
      const chunk = new Uint8Array(value.byteLength)
      chunk.set(value)
      chunks.push(chunk.buffer)
      loaded += value.byteLength
      onProgress?.({
        phase: "downloading",
        loaded,
        total,
        percent: total ? Math.min(100, Math.round((loaded / total) * 100)) : null,
      })
    }
  } finally {
    reader.releaseLock()
  }

  const blob = new Blob(chunks, { type: contentType })
  onProgress?.({
    phase: "downloading",
    loaded,
    total: total ?? loaded,
    percent: 100,
  })
  downloadBlob(blob, filename)
  return { filename, size: loaded }
}

export async function assertProductExportAllowed(
  brand: ProductArchiveBrandKey,
  selection?: ProductExportSelection,
  mode?: ProductExportMode,
  activityDateStart?: string,
  activityDateEnd?: string,
  year?: string,
  query?: string,
  skuPrefix?: string,
  attributes?: { season?: string; productName?: string; supplierName?: string },
  signal?: AbortSignal,
) {
  const response = await fetch(
    buildProductExportUrl(
      brand,
      Array.isArray(selection) ? selection : undefined,
      mode,
      activityDateStart,
      activityDateEnd,
      year,
      query,
      skuPrefix,
      attributes,
    ),
    {
      credentials: "include",
      method: "HEAD",
      signal,
    }
  )
  if (!response.ok) {
    throw new ApiError(response.status, await readApiError(response))
  }
}

export function exportProducts(
  brand: ProductArchiveBrandKey,
  selection?: ProductExportSelection,
  mode?: ProductExportMode,
  activityDateStart?: string,
  activityDateEnd?: string,
  year?: string,
  query?: string,
  skuPrefix?: string,
  attributes?: { season?: string; productName?: string; supplierName?: string },
  signal?: AbortSignal,
) {
  // Keep cross-page selections out of the URL, including when every matching row is selected.
  const overviewSelection = Array.isArray(selection) ? undefined : selection
  return fetch(
    buildProductExportUrl(
      brand,
      selection,
      mode,
      activityDateStart,
      activityDateEnd,
      year,
      query,
      skuPrefix,
      attributes,
    ),
    {
      credentials: "include",
      signal,
      ...(overviewSelection && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(overviewSelection),
      }),
    }
  ).then(async (response) => {
    if (!response.ok) {
      throw new ApiError(response.status, await readApiError(response))
    }
    return response
  })
}

export type ImportResult = {
  created: number
  updated: number
  skus: string[]
  message: string
}

export async function downloadProductImportTemplate() {
  const response = await fetch(`${API_PREFIX}/import/template`, {
    credentials: "include",
  })
  if (!response.ok) {
    throw new ApiError(response.status, await readApiError(response))
  }

  const filename = filenameFromContentDisposition(
    response.headers.get("content-disposition"),
    "商品信息档案导入模板.xlsx"
  )
  const blob = await response.blob()
  downloadBlob(blob, filename)
  return { filename, size: blob.size }
}

export function importProducts(
  brand: ProductArchiveRecordBrandKey,
  file: File
) {
  const formData = new FormData()
  formData.append("file", file)

  return fetch(`${API_PREFIX}/import?brand=${brand}`, {
    method: "POST",
    body: formData,
    credentials: "include",
  }).then(async (response) => {
    if (!response.ok) {
      throw new ApiError(response.status, await readApiError(response))
    }
    const result = (await response.json()) as ImportResult
    publishBusinessDataChange(["products", "inventory"])
    return result
  })
}

export function listProductRecycleBin(params: {
  brand?: ProductArchiveBrandKey
  page?: number
  pageSize?: number
}) {
  const search = new URLSearchParams({
    page: String(params.page ?? 1),
    page_size: String(params.pageSize ?? 20),
  })
  if (params.brand) search.set("brand", params.brand)
  return request<ProductRecycleResponse>(
    `/products/recycle-bin?${search.toString()}`
  )
}

export function restoreProductFromRecycleBin(
  brand: ProductArchiveRecordBrandKey,
  id: number
) {
  return request<{ item: ProductListItem; message: string }>(
    `/products/recycle-bin/${brand}/${id}/restore`,
    {
      method: "POST",
    }
  )
}

export function permanentlyDeleteProduct(
  brand: ProductArchiveRecordBrandKey,
  id: number
) {
  return request<{ message: string }>(`/products/recycle-bin/${brand}/${id}`, {
    method: "DELETE",
  })
}

export function listProductArchiveBrands() {
  return request<{ items: SupplierBrandItem[] }>("/products/brands")
}

// ── Inventory ────────────────────────────────────────────────────

export type InventoryRecord = {
  id: number
  document_number: string | null
  date: string | null
  supplier: string | null
  total_count: string | null
  amount: string | null
  warehouse: string | null
  document_type: string | null
  handler: string | null
  summary: string | null
  additional_note: string | null
  extra_fields: Record<string, string> | null
  source_workbook: string
  source_sheet: string
  source_row_number: string
  deleted_at: string | null
  created_at: string | null
  updated_at: string | null
  row_key?: string
  document_id?: number
  detail_id?: number
  product_code?: string | null
  product_name?: string | null
  color_spec?: string | null
  color_barcode?: string | null
  color_name?: string | null
  size_name?: string | null
  size_quantities?: Record<string, string> | null
  quantity?: string | null
  unit_price?: string | null
  detail_remark?: string | null
  purchase_detail_mode?: PurchaseDetailView
}

export type MatchSkuResult = {
  found: boolean
  image_url: string | null
  brand: string | null
}

export function matchSkuImage(sku: string) {
  return request<MatchSkuResult>("/images/match-sku", {
    method: "POST",
    body: JSON.stringify({ sku }),
  })
}

export type InventoryDetail = {
  id: number
  document_id: number
  product_identity_id: number | null
  product_code: string | null
  product_name: string | null
  archive_product_name?: string | null
  color_spec: string | null
  color_barcode: string | null
  color_name: string | null
  size_quantities: Record<string, string> | null
  extra_fields: Record<string, string> | null
  quantity: string | null
  unit_price: string | null
  amount: string | number | null
  remark: string | null
  created_at: string | null
  updated_at: string | null
}

export type PurchaseDetailView = "summary" | "size_rows"

export type InventoryPrintLabel = {
  detail_id: number
  product_code: string
  size_name: string
  size_barcode: string
  barcode: string
  international_code?: string
  /** Date selected for this print job, rather than stored on the purchase order. */
  production_date?: string
  copies: number
  brand: string
  brand_name: string
  product_level: string
  color_name: string
  upper_material: string
  product_name: string
  execution_standard: string
  origin: string
}

export type PurchasePrintTemplateField =
  | "product_code"
  | "size_name"
  | "brand_name"
  | "product_level"
  | "color_name"
  | "upper_material"
  | "product_name"
  | "execution_standard"
  | "origin"
  | "barcode"
  | "international_code"
  | "production_date"

export type PurchasePrintTemplateElement = {
  id: string
  kind: "text" | "barcode" | "line"
  field: PurchasePrintTemplateField | null
  label: string
  text: string
  x: number
  y: number
  width: number
  height: number
  font_size: number
  bold: boolean
  underline: boolean
  align: "left" | "center" | "right"
  show_label: boolean
  border: boolean
  wrap: boolean
}

export type PurchasePrintTemplateOuterBorder = {
  x: number
  y: number
  width: number
  height: number
  line_width: number
}

export type PurchasePrintTemplateConfig = {
  version: 6
  paper_width_mm: number
  paper_height_mm: number
  show_outer_border: boolean
  outer_border: PurchasePrintTemplateOuterBorder
  elements: PurchasePrintTemplateElement[]
}

export type PurchasePrintTemplate = {
  template_key: string
  template_name: string
  is_default: boolean
  config: PurchasePrintTemplateConfig
}

export type InventoryDetailLookupResult = {
  remark?: string | null
  matched_product: boolean
  product_identity_id: number | null
  product_code: string | null
  product_name: string | null
  color_spec: string | null
  color_barcode: string | null
  color_name: string | null
  size_range: string | null
  size_labels: string[]
  quantity: string | null
  unit_price: string | null
  amount: string | null
  size_quantities: Record<string, string> | null
  extra_fields: Record<string, string> | null
}

export type InventoryDetailCandidate = {
  product_code: string
  sku: string
  original_sku: string
  product_name: string
  color_name: string
  factory_code: string
  brand: string
}

export type PurchaseColorOption = { value: string; count: number }

export type InventoryListResponse = {
  items: InventoryRecord[]
  total: number
  page: number
  page_size: number
  purchase_color_options?: PurchaseColorOption[]
  totals?: {
    current_page: {
      total_count: string
      amount: string
    }
    all: {
      total_count: string
      amount: string
    }
  }
  view?: PurchaseDetailView
}

export type CounterpartyLedgerItem = {
  id: number
  row_number: number
  document_number: string | null
  date: string | null
  document_type: string | null
  summary: string | null
  handler: string | null
  warehouse: string | null
  increase_amount: string
  decrease_amount: string
  balance: string
}

export type CounterpartyLedgerResponse = {
  items: CounterpartyLedgerItem[]
  counterparty_type: "supplier" | "customer"
  name: string
  date_start: string | null
  date_end: string | null
  beginning_balance: string
  increase_total: string
  decrease_total: string
  ending_balance: string
}

export type SupplierItem = {
  id: number
  brand: string
  name: string
  factory_code: string | null
  contact: string | null
  wechat: string | null
  cooperation_status: string | null
  address: string | null
  notes: string | null
  beginning_balance?: string
  period_amount?: string
  ending_balance?: string
}

export type SupplierListResponse = {
  items: SupplierItem[]
  total: number
  page: number
  page_size: number
}

export type WarehouseItem = {
  id: number
  brand: string | null
  name: string
  address: string | null
  notes: string | null
  sort_order: number
}

export type SupplierBrandItem = {
  id: number
  code: string
  name: string
  sort_order: number
  created_at: string | null
  updated_at: string | null
}

export type WarehouseBrandItem = {
  id: number
  name: string
  sort_order: number
  warehouse_count: number
  created_at: string | null
  updated_at: string | null
}

export type WarehouseInventoryItem = {
  id?: number
  product_identity_id?: number | null
  inventory_size_key?: string
  unallocated?: boolean
  barcode?: string
  color_barcode?: string
  size_name?: string
  size_barcode?: string
  barcode_issue?: string
  product_code: string | null
  product_name: string | null
  color_name: string | null
  color_spec: string | null
  beginning_qty: string
  inbound_qty: string
  outbound_qty: string
  ending_qty: string
}

export type WarehouseInventorySummaryItem = {
  warehouse_id: number
  beginning_qty: string
  ending_qty: string
}

export type WarehouseInventoryResponse = {
  items: WarehouseInventoryItem[]
  total: number
  page: number
  page_size: number
  totals: {
    beginning_qty: string
    inbound_qty: string
    outbound_qty: string
    ending_qty: string
  }
}

export type WarehouseInventoryMovementItem = {
  detail_id: number
  document_id: number
  date: string | null
  date_value: string | null
  document_type: string | null
  document_number: string | null
  supplier: string | null
  warehouse: string | null
  summary: string | null
  handler: string | null
  product_code: string | null
  product_name: string | null
  color_name: string | null
  color_spec: string | null
  inbound_qty: string
  outbound_qty: string
  change_qty: string
}

export type WarehouseInventoryMovementResponse = {
  items: WarehouseInventoryMovementItem[]
  total: number
  page: number
  page_size: number
  totals: WarehouseInventoryResponse["totals"]
}

export type AccountSubjectCategory = "收入类" | "支出类"

export type InventoryAccountSubject = {
  id: number
  code: string | null
  category: AccountSubjectCategory
  name: string
  created_at: string | null
  updated_at: string | null
}

export type PurchaseOrderRequirementBrand =
  | Exclude<BrandKey, "all">
  | "smiley"
  | "ni"

export type PurchaseOrderRequirementTemplate = {
  brand: PurchaseOrderRequirementBrand
  label: string
  content: string
  default_content: string
  updated_at: string | null
  is_custom: boolean
}

export type InventorySelectionFilters = {
  date_start?: string
  date_end?: string
  supplier?: string
  suppliers?: string[]
  brands?: string[]
  warehouse?: string
  warehouses?: string[]
  document_type?: string
  document_types?: string[]
  exclude_document_type?: string
  document_number?: string
  summary?: string
  original_sku?: string
  product_code?: string
  purchase_colors?: string[]
  handler?: string
  completion_status?: string
}

export function listInventorySelectionIds(filters: InventorySelectionFilters) {
  return request<{ ids: number[]; total: number }>("/inventory/selection-ids", {
    method: "POST",
    body: JSON.stringify(filters),
    cache: "no-store",
  })
}

export function listInventory(params: InventorySelectionFilters & {
  signal?: AbortSignal
  purchaseDetailMode?: PurchaseDetailView
  sortBy?: string
  sortDirection?: "asc" | "desc"
  sortRules?: Array<{ key: string; direction: "asc" | "desc" }>
  page: number
  pageSize: number
}) {
  const search = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  if (params.supplier) search.set("supplier", params.supplier)
  for (const supplier of params.suppliers ?? []) if (supplier) search.append("suppliers", supplier)
  for (const brand of params.brands ?? []) if (brand) search.append("brands", brand)
  if (params.warehouse) search.set("warehouse", params.warehouse)
  for (const warehouse of params.warehouses ?? []) if (warehouse) search.append("warehouses", warehouse)
  if (params.document_type) search.set("document_type", params.document_type)
  for (const documentType of params.document_types ?? []) if (documentType) search.append("document_types", documentType)
  if (params.exclude_document_type)
    search.set("exclude_document_type", params.exclude_document_type)
  if (params.document_number) search.set("document_number", params.document_number)
  if (params.summary) search.set("summary", params.summary)
  if (params.original_sku) search.set("original_sku", params.original_sku)
  if (params.product_code) search.set("product_code", params.product_code)
  for (const color of params.purchase_colors ?? []) search.append("purchase_colors", color)
  if (params.handler) search.set("handler", params.handler)
  if (params.completion_status)
    search.set("completion_status", params.completion_status)
  if (params.purchaseDetailMode)
    search.set("purchase_detail_mode", params.purchaseDetailMode)
  if (params.sortBy) search.set("sort_by", params.sortBy)
  if (params.sortDirection) search.set("sort_direction", params.sortDirection)
  for (const rule of params.sortRules ?? []) {
    search.append("sort", `${rule.key}:${rule.direction}`)
  }
  return request<InventoryListResponse>(`/inventory?${search.toString()}`, { cache: "no-store", signal: params.signal })
}

let pendingInventoryPriceFill: Promise<InventoryPriceFillResult> | undefined

type InventoryPriceFillResult = { updated_details: number; updated_documents: number; skipped_documents: number }

export function autoFillInventoryPurchasePrices() {
  if (pendingInventoryPriceFill) return pendingInventoryPriceFill
  pendingInventoryPriceFill = request<InventoryPriceFillResult>(
    "/inventory/auto-fill-purchase-prices", { method: "POST", cache: "no-store" },
  ).then((result) => {
    if (result.updated_details > 0) publishBusinessDataChange(["inventory"])
    return result
  }).finally(() => { pendingInventoryPriceFill = undefined })
  return pendingInventoryPriceFill
}

export function createInventoryRecord(payload: Record<string, unknown>) {
  return request<{
    item: InventoryRecord
    message: string
    appended?: boolean
  }>("/inventory", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function getInventoryRecord(id: number, signal?: AbortSignal) {
  return request<InventoryRecord>(`/inventory/${id}`, { cache: "no-store", signal })
}

export function updateInventoryRecord(
  id: number,
  payload: Record<string, unknown>
) {
  return request<{ item: InventoryRecord; message: string }>(
    `/inventory/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  )
}

export function deleteInventoryRecord(id: number) {
  return request<{ message: string }>(`/inventory/${id}`, {
    method: "DELETE",
  })
}

export function listInventoryRecycleBin(params: {
  page: number
  pageSize: number
  document_type?: string
  exclude_document_type?: string
}) {
  const search = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.document_type) search.set("document_type", params.document_type)
  if (params.exclude_document_type)
    search.set("exclude_document_type", params.exclude_document_type)
  return request<InventoryListResponse>(
    `/inventory/recycle-bin?${search.toString()}`
  )
}

export type CounterpartyLedgerSortKey = "row_number" | "date" | "document_number" | "summary" | "increase_amount" | "decrease_amount" | "balance"

export function getSupplier(id: number, signal?: AbortSignal) {
  return request<{ item: SupplierItem }>(`/suppliers/${id}`, { signal, cache: "no-store" })
}

export function listCounterpartyLedger(params: {
  counterpartyType: "supplier" | "customer"
  name: string
  dateStart?: string
  dateEnd?: string
  sortBy?: CounterpartyLedgerSortKey
  sortDirection?: "asc" | "desc"
}, signal?: AbortSignal) {
  const search = new URLSearchParams({
    counterparty_type: params.counterpartyType,
    name: params.name,
  })
  if (params.dateStart) search.set("date_start", params.dateStart)
  if (params.dateEnd) search.set("date_end", params.dateEnd)
  if (params.sortBy) search.set("sort_by", params.sortBy)
  if (params.sortDirection) search.set("sort_direction", params.sortDirection)
  return request<CounterpartyLedgerResponse>(
    `/inventory/counterparty-ledger?${search.toString()}`, { signal, cache: "no-store" }
  )
}

export function restoreInventoryRecord(id: number) {
  return request<{ item: InventoryRecord; message: string }>(
    `/inventory/${id}/restore`,
    {
      method: "POST",
    }
  )
}

export function batchRestoreInventory(ids: number[]) {
  return request<{ restored: number; message: string }>(
    "/inventory/batch-restore",
    {
      method: "POST",
      body: JSON.stringify({ ids }),
    }
  )
}

export function batchPermanentlyDeleteInventory(ids: number[]) {
  return request<{ deleted: number; message: string }>(
    "/inventory/recycle-bin/batch-delete",
    {
      method: "POST",
      body: JSON.stringify({ ids }),
    }
  )
}

export type BatchUpdateInventoryCostsResult = {
  updated_details: number
  updated_documents: number
  message: string
  items: Array<Record<string, unknown>>
}

export function listScheduledTaskRuns(params: {
  runDate: string
  status?: string
  query?: string
  latestOnly?: boolean
  page: number
  pageSize: number
}) {
  const search = new URLSearchParams({
    run_date: params.runDate,
    latest_only: String(params.latestOnly ?? true),
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.status && params.status !== "all") {
    search.set("status", params.status)
  }
  if (params.query?.trim()) search.set("query", params.query.trim())
  return request<ScheduledTaskRunListResponse>(
    `/scheduled-tasks/runs?${search.toString()}`
  )
}

export function listScheduledTaskHistory(taskName: string, limit = 20) {
  const search = new URLSearchParams({
    task_name: taskName,
    limit: String(limit),
  })
  return request<{ items: ScheduledTaskRunItem[]; task_name: string }>(
    `/scheduled-tasks/history?${search.toString()}`
  )
}

export function listScheduledTaskBusinessStatuses(params: {
  businessDate: string
  status?: string
  query?: string
  page: number
  pageSize: number
}) {
  const search = new URLSearchParams({
    business_date: params.businessDate,
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.status && params.status !== "all") {
    search.set("status", params.status)
  }
  if (params.query?.trim()) search.set("query", params.query.trim())
  return request<ScheduledTaskBusinessStatusListResponse>(
    `/scheduled-tasks/business-statuses?${search.toString()}`
  )
}

export type InventoryCostDocumentOption = {
  document_number: string
  date: string | null
  document_type: string | null
  supplier: string | null
  warehouse: string | null
}

export function listInventoryCostDocumentOptions(params: {
  date_start?: string
  date_end?: string
  document_type?: string
}) {
  const search = new URLSearchParams()
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  if (params.document_type) search.set("document_type", params.document_type)
  return request<{ items: InventoryCostDocumentOption[] }>(
    `/inventory/cost-update-document-options?${search.toString()}`
  )
}

export function batchUpdateInventoryCosts(payload: {
  date_start?: string
  date_end?: string
  document_type?: string
  document_numbers?: string[]
  updates: Record<string, string>
}) {
  return request<BatchUpdateInventoryCostsResult>(
    "/inventory/batch-update-costs",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )
}

export function batchDeleteInventory(ids: number[]) {
  return request<{ deleted: number; message: string }>(
    "/inventory/batch-delete",
    {
      method: "POST",
      body: JSON.stringify({ ids }),
    }
  )
}

export type InventoryImportResult = {
  created: number
  details?: number
  appended?: number
  replaced?: number
  skipped?: number
  message: string
  item?: InventoryRecord
}

export function importInventory(file: File) {
  validateInventoryImportFile(file)
  const formData = new FormData()
  formData.append("file", file)
  return fetch(`${API_PREFIX}/inventory/import`, {
    method: "POST",
    body: formData,
    credentials: "include",
  }).then(async (response) => {
    if (!response.ok) {
      throw new ApiError(response.status, await readApiError(response))
    }
    const result = (await response.json()) as InventoryImportResult
    publishBusinessDataChange(["inventory"])
    return result
  })
}

type InventoryExportFilters = InventorySelectionFilters & {
  purchase_export_mode?: "summary" | "size_rows" | "production_order"
}

export type InventoryExportJob = {
  id: string
  status: "queued" | "running" | "ready" | "failed" | "cancelled"
  filename: string | null
  error: string | null
}

export function submitInventoryExportJob(params: InventoryExportFilters & { ids?: number[] }) {
  return request<InventoryExportJob>("/inventory/export/jobs", {
    method: "POST",
    body: JSON.stringify(params),
    cache: "no-store",
  })
}

export function getInventoryExportJob(id: string, signal: AbortSignal) {
  return request<InventoryExportJob>(`/inventory/export/jobs/${encodeURIComponent(id)}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    cache: "no-store",
  })
}

export function cancelInventoryExportJob(id: string) {
  return request<InventoryExportJob>(`/inventory/export/jobs/${encodeURIComponent(id)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  })
}

export function buildInventoryExportDownloadUrl(id: string) {
  return `${API_PREFIX}/inventory/export/jobs/${encodeURIComponent(id)}/download`
}

export function buildInventoryExportUrl(params: InventoryExportFilters = {}) {
  const search = new URLSearchParams()
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  if (params.supplier) search.set("supplier", params.supplier)
  for (const supplier of params.suppliers ?? []) if (supplier) search.append("suppliers", supplier)
  for (const brand of params.brands ?? []) if (brand) search.append("brands", brand)
  if (params.warehouse) search.set("warehouse", params.warehouse)
  for (const warehouse of params.warehouses ?? []) if (warehouse) search.append("warehouses", warehouse)
  if (params.document_type) search.set("document_type", params.document_type)
  for (const documentType of params.document_types ?? []) if (documentType) search.append("document_types", documentType)
  if (params.exclude_document_type)
    search.set("exclude_document_type", params.exclude_document_type)
  if (params.document_number) search.set("document_number", params.document_number)
  if (params.summary) search.set("summary", params.summary)
  if (params.original_sku) search.set("original_sku", params.original_sku)
  if (params.product_code) search.set("product_code", params.product_code)
  for (const color of params.purchase_colors ?? []) search.append("purchase_colors", color)
  if (params.handler) search.set("handler", params.handler)
  if (params.completion_status)
    search.set("completion_status", params.completion_status)
  if (params.purchase_export_mode)
    search.set("purchase_export_mode", params.purchase_export_mode)
  const suffix = search.toString() ? `?${search.toString()}` : ""
  return `${API_PREFIX}/inventory/export${suffix}`
}

export function buildPurchaseImportTemplateUrl() {
  return `${API_PREFIX}/inventory/import-purchase/template`
}

export function listGeneralCustomerShops(signal?: AbortSignal) {
  return request<GeneralCustomerShopListResponse>(
    "/inventory/general-customer-shops", { signal, cache: "no-store" }
  )
}

export function getGeneralCustomerBalances(params: { dateStart?: string; dateEnd?: string }, signal?: AbortSignal) {
  const search = new URLSearchParams()
  if (params.dateStart) search.set("date_start", params.dateStart)
  if (params.dateEnd) search.set("date_end", params.dateEnd)
  return request<{ items: { name: string; ending_balance: string }[]; date_start: string | null; date_end: string | null }>(
    `/inventory/general-customer-balances?${search.toString()}`, { signal, cache: "no-store" }
  )
}

export type PurchaseImportPayload = {
  file: File
  date?: string
  delivery_date?: string
  supplier: string
  warehouse: string
  document_type: string
  handler: string
  summary: string
  brand?: string
  preview?: boolean
  decisions?: Record<string, { action: "overwrite" | "new" | "skip"; new_summary?: string }>
}

export function listInventoryBrands() {
  return request<{ items: Array<{ value: string; label: string }> }>("/inventory/brands")
}

export type PurchaseImportPreview = {
  total: number
  conflicts: InventoryTemplateConflict[]
}

function purchaseImportFormData(payload: PurchaseImportPayload) {
  validateInventoryImportFile(payload.file)
  const formData = new FormData()
  formData.append("file", payload.file)
  formData.append("date", payload.date ?? "")
  formData.append("delivery_date", payload.delivery_date ?? "")
  formData.append("supplier", payload.supplier)
  formData.append("warehouse", payload.warehouse)
  formData.append("document_type", payload.document_type)
  formData.append("handler", payload.handler)
  formData.append("summary", payload.summary)
  formData.append("brand", payload.brand ?? "")
  if (payload.preview) formData.append("preview", "true")
  if (payload.decisions) formData.append("decisions", JSON.stringify(payload.decisions))
  return formData
}

function submitPurchaseInventory(payload: PurchaseImportPayload): Promise<InventoryImportResult | PurchaseImportPreview> {
  const formData = purchaseImportFormData(payload)
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 120_000)
  return fetch(`${API_PREFIX}/inventory/import-purchase`, {
    method: "POST",
    body: formData,
    signal: controller.signal,
    credentials: "include",
  })
    .then(async (response) => {
      if (!response.ok) {
        throw new ApiError(response.status, await readApiError(response))
      }
      const result = (await response.json()) as InventoryImportResult | PurchaseImportPreview
      if (!payload.preview) publishBusinessDataChange(["inventory"])
      return result
    })
    .catch((error) => {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new ApiError(
          408,
          "导入超过 2 分钟未返回，请检查 Excel 行数或稍后刷新确认是否已导入"
        )
      }
      throw error
    })
    .finally(() => window.clearTimeout(timeout))
}

export function listGeneralCustomerBrands(signal?: AbortSignal) {
  return request<GeneralCustomerBrandListResponse>(
    "/inventory/general-customer-brands", { signal, cache: "no-store" }
  )
}

export function listInventoryAccountSubjects() {
  return request<{ items: InventoryAccountSubject[] }>(
    "/inventory/account-subjects"
  )
}

export function listPurchaseOrderRequirements() {
  return request<{ items: PurchaseOrderRequirementTemplate[] }>(
    "/inventory/purchase-order-requirements"
  )
}

export function updatePurchaseOrderRequirement(
  brand: PurchaseOrderRequirementBrand,
  content: string
) {
  return request<{ item: PurchaseOrderRequirementTemplate; message: string }>(
    `/inventory/purchase-order-requirements/${brand}`,
    {
      method: "PUT",
      body: JSON.stringify({ content }),
    }
  )
}

export function createInventoryAccountSubject(
  payload: Record<string, unknown>
) {
  return request<{ item: InventoryAccountSubject; message: string }>(
    "/inventory/account-subjects",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )
}

export function updateInventoryAccountSubject(
  id: number,
  payload: Record<string, unknown>
) {
  return request<{
    item: InventoryAccountSubject
    message: string
    synced_detail_count: number
  }>(
    `/inventory/account-subjects/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  )
}

export function deleteInventoryAccountSubject(id: number) {
  return request<{ message: string }>(`/inventory/account-subjects/${id}`, {
    method: "DELETE",
  })
}

export function createGeneralCustomerBrand(payload: Record<string, unknown>) {
  return request<{ item: GeneralCustomerBrandItem; message: string }>(
    "/inventory/general-customer-brands",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )
}

export function updateGeneralCustomerBrand(
  id: number,
  payload: Record<string, unknown>
) {
  return request<{ item: GeneralCustomerBrandItem; message: string }>(
    `/inventory/general-customer-brands/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  )
}

export function deleteGeneralCustomerBrand(id: number) {
  return request<{ message: string }>(
    `/inventory/general-customer-brands/${id}`,
    {
      method: "DELETE",
    }
  )
}

export function createGeneralCustomerShop(payload: Record<string, unknown>) {
  return request<{ item: GeneralCustomerShopItem; message: string }>(
    "/inventory/general-customer-shops",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )
}

export function updateGeneralCustomerShop(
  id: number,
  payload: Record<string, unknown>
) {
  return request<{ item: GeneralCustomerShopItem; message: string }>(
    `/inventory/general-customer-shops/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  )
}

export function deleteGeneralCustomerShop(id: number) {
  return request<{ item: GeneralCustomerShopItem | null; message: string }>(
    `/inventory/general-customer-shops/${id}`,
    {
      method: "DELETE",
    }
  )
}

export function reorderGeneralCustomerShops(
  customer_name: string,
  ids: number[]
) {
  return request<{ message: string }>(
    "/inventory/general-customer-shops/order",
    {
      method: "PUT",
      body: JSON.stringify({ customer_name, ids }),
    }
  )
}

export function reorderGeneralCustomerBrands(ids: number[]) {
  return request<{ message: string }>(
    "/inventory/general-customer-brands/order",
    {
      method: "PUT",
      body: JSON.stringify({ ids }),
    }
  )
}

export function listGeneralCustomerUnits(signal?: AbortSignal) {
  return request<GeneralCustomerUnitListResponse>(
    "/inventory/general-customer-units", { signal, cache: "no-store" }
  )
}

export function createGeneralCustomerUnit(payload: {
  shop_id: number
  unit_name: string
}) {
  return request<{ item: GeneralCustomerUnitItem; message: string }>(
    "/inventory/general-customer-units",
    { method: "POST", body: JSON.stringify(payload) }
  )
}

export function updateGeneralCustomerUnit(
  id: number,
  payload: { shop_id: number; unit_name: string }
) {
  return request<{ item: GeneralCustomerUnitItem; message: string }>(
    `/inventory/general-customer-units/${id}`,
    { method: "PUT", body: JSON.stringify(payload) }
  )
}

export function deleteGeneralCustomerUnit(id: number) {
  return request<{ message: string }>(
    `/inventory/general-customer-units/${id}`,
    {
      method: "DELETE",
    }
  )
}

export function reorderGeneralCustomerUnits(shop_id: number, ids: number[]) {
  return request<{ message: string }>(
    "/inventory/general-customer-units/order",
    {
      method: "PUT",
      body: JSON.stringify({ shop_id, ids }),
    }
  )
}

type InventoryDetailPage = {
  items: InventoryDetail[]
  total: number
  page: number
  page_size: number
}

export function listDetails(
  documentId: number,
  params?: {
    page?: number
    pageSize?: number
    productCode?: string
    productCodeValues?: (string | null)[]
    unitPriceValues?: string[]
  }
) {
  if (params?.productCodeValues?.length) {
    return request<InventoryDetailPage>(`/inventory/${documentId}/details/query`, {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify({
        page: params.page,
        page_size: params.pageSize,
        product_code: params.productCode?.trim() || undefined,
        product_code_values: params.productCodeValues,
        unit_price_values: params.unitPriceValues?.join(","),
      }),
    })
  }
  const search = new URLSearchParams()
  if (params?.page) search.set("page", String(params.page))
  if (params?.pageSize) search.set("page_size", String(params.pageSize))
  if (params?.productCode?.trim()) search.set("product_code", params.productCode.trim())
  if (params?.unitPriceValues?.length) search.set("unit_price_values", params.unitPriceValues.join(","))
  const suffix = search.size > 0 ? `?${search.toString()}` : ""
  return request<InventoryDetailPage>(`/inventory/${documentId}/details${suffix}`, { cache: "no-store" })
}

export function setGeneralCustomerShopStatus(id: number, is_active: boolean) {
  return request<{ item: GeneralCustomerShopItem; message: string }>(
    `/inventory/general-customer-shops/${id}/status`,
    { method: "PUT", body: JSON.stringify({ is_active }) }
  )
}

export function importPurchaseInventory(payload: PurchaseImportPayload): Promise<InventoryImportResult> {
  return submitPurchaseInventory(payload) as Promise<InventoryImportResult>
}

export function previewPurchaseInventory(payload: PurchaseImportPayload): Promise<PurchaseImportPreview> {
  return submitPurchaseInventory({ ...payload, preview: true }) as Promise<PurchaseImportPreview>
}

export type InventoryTemplateKind = "purchase" | "purchase_return" | "sale" | "sale_return" | "stock_loss" | "stock_gain" | "transfer" | "accounting"

export type InventoryTemplateConflict = {
  key: string
  date: string
  summary: string
  document_type: string
  existing_number: string
  can_merge: boolean
}

export type InventoryTemplatePreview = {
  kind: InventoryTemplateKind
  total: number
  conflicts: InventoryTemplateConflict[]
  brand_by_key: Record<string, string>
  brand_sources: Record<string, string>
  unresolved_brand_keys: string[]
}

export function buildInventoryTemplateUrl(kind: InventoryTemplateKind) {
  return `${API_PREFIX}/inventory/import-template/download/${kind}`
}

export async function previewInventoryTemplate(file: File): Promise<InventoryTemplatePreview> {
  validateInventoryImportFile(file)
  const formData = new FormData()
  formData.append("file", file)
  const response = await fetch(`${API_PREFIX}/inventory/import-template/preview`, { method: "POST", body: formData, credentials: "include" })
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  return response.json()
}

export async function importInventoryTemplate(payload: {
  file: File
  brand: string
  decisions: Record<string, { action: "overwrite" | "new" | "skip"; new_summary?: string }>
}): Promise<InventoryImportResult> {
  validateInventoryImportFile(payload.file)
  const formData = new FormData()
  formData.append("file", payload.file)
  formData.append("brand", payload.brand)
  formData.append("decisions", JSON.stringify(payload.decisions))
  const response = await fetch(`${API_PREFIX}/inventory/import-template`, { method: "POST", body: formData, credentials: "include" })
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  const result = (await response.json()) as InventoryImportResult
  publishBusinessDataChange(["inventory"])
  return result
}

export type InventoryImportTask = {
  task_id: string
  filename: string
  status: "queued" | "running" | "succeeded" | "failed"
  result: InventoryImportResult | null
  error: string | null
  error_status: number | null
  validation?: ProductImportValidation
  preview?: PurchaseImportPreview
}

const notifiedImportTasks = new Set<string>()
function notifyCompletedImportTask(task: InventoryImportTask) {
  if (task.status === "succeeded" && task.result && !notifiedImportTasks.has(task.task_id)) {
    notifiedImportTasks.add(task.task_id)
    if (notifiedImportTasks.size > 100) notifiedImportTasks.delete(notifiedImportTasks.values().next().value!)
    publishBusinessDataChange(["inventory"])
  }
}

async function readImportTask(response: Response): Promise<InventoryImportTask> {
  const task = (await response.json()) as InventoryImportTask
  notifyCompletedImportTask(task)
  return task
}

export async function submitPurchaseImportTask(payload: PurchaseImportPayload & { taskId: string }): Promise<InventoryImportTask> {
  const response = await fetch(
    `${API_PREFIX}/inventory/import-purchase/tasks/${encodeURIComponent(payload.taskId)}`,
    { method: "POST", body: purchaseImportFormData(payload), credentials: "include", signal: AbortSignal.timeout(120_000) }
  )
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  return readImportTask(response)
}

export async function getPurchaseImportTask(taskId: string, signal?: AbortSignal): Promise<InventoryImportTask> {
  const response = await fetch(
    `${API_PREFIX}/inventory/import-purchase/tasks/${encodeURIComponent(taskId)}`,
    { credentials: "include", cache: "no-store", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) }
  )
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  return readImportTask(response)
}

export async function submitInventoryTemplateTask(payload: {
  taskId: string
  file: File
  brand: string
  decisions: Record<string, { action: "overwrite" | "new" | "skip"; new_summary?: string }>
}): Promise<InventoryImportTask> {
  validateInventoryImportFile(payload.file)
  const formData = new FormData()
  formData.append("file", payload.file)
  formData.append("brand", payload.brand)
  formData.append("decisions", JSON.stringify(payload.decisions))
  const response = await fetch(
    `${API_PREFIX}/inventory/import-template/tasks/${encodeURIComponent(payload.taskId)}`,
    { method: "POST", body: formData, credentials: "include", signal: AbortSignal.timeout(60_000) }
  )
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  return readImportTask(response)
}

export async function getInventoryTemplateTask(taskId: string, signal?: AbortSignal): Promise<InventoryImportTask> {
  const response = await fetch(
    `${API_PREFIX}/inventory/import-template/tasks/${encodeURIComponent(taskId)}`,
    { credentials: "include", cache: "no-store", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) }
  )
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  return readImportTask(response)
}

export async function resolveMissingImportTask(
  taskId: string,
  operation: "purchase" | "inventory",
  signal?: AbortSignal,
): Promise<{ closed: boolean; task: InventoryImportTask }> {
  const path = operation === "purchase" ? "import-purchase" : "import-template"
  const response = await fetch(
    `${API_PREFIX}/inventory/${path}/tasks/${encodeURIComponent(taskId)}/resolve-missing`,
    {
      method: "POST", credentials: "include", cache: "no-store",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
    },
  )
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  const result = (await response.json()) as { closed: boolean; task: InventoryImportTask }
  notifyCompletedImportTask(result.task)
  return result
}

export type InventoryDetailColumnOption = {
  value: string | null
  count: number
}

export type InventoryDetailArchivePriceOption = {
  id: string
  label: string
  value: string
}

export function listInventoryDetailArchivePriceOptions(
  documentId: number,
  detailId: number,
  productCode: string,
  signal?: AbortSignal,
) {
  const search = new URLSearchParams({ product_code: productCode })
  return request<{ items: InventoryDetailArchivePriceOption[]; message?: string }>(
    `/inventory/${documentId}/details/${detailId}/archive-price-options?${search}`,
    { signal, cache: "no-store" },
  )
}

export function listInventoryDetailUnitPriceOptions(
  documentId: number,
  params?: { search?: string; limit?: number },
  signal?: AbortSignal,
) {
  const search = new URLSearchParams()
  if (params?.search) search.set("search", params.search)
  if (params?.limit) search.set("limit", String(params.limit))
  const suffix = search.size > 0 ? `?${search.toString()}` : ""
  return request<{
    items: InventoryDetailColumnOption[]
    total: number
    truncated: boolean
  }>(`/inventory/${documentId}/details/unit-price-options${suffix}`, { signal, cache: "no-store" })
}

export function listInventoryDetailProductCodeOptions(documentId: number, signal?: AbortSignal) {
  return request<{ items: InventoryDetailColumnOption[] }>(
    `/inventory/${documentId}/details/product-code-options`,
    { signal, cache: "no-store" },
  )
}

export function listInventoryPrintLabels(documentId: number, signal?: AbortSignal, detailIds?: readonly number[]) {
  if (detailIds?.length === 0) return Promise.reject(new ApiError(400, "请先勾选要打印的明细"))
  const search = new URLSearchParams()
  detailIds?.forEach((id) => search.append("detail_ids", String(id)))
  const suffix = detailIds ? `?${search}` : ""
  return request<{
    items: InventoryPrintLabel[]
    label_count: number
  }>(`/inventory/${documentId}/print-labels${suffix}`, { signal, cache: "no-store" })
}

export function getPurchasePrintTemplate(signal?: AbortSignal) {
  return request<{
    template: PurchasePrintTemplate | null
    config: PurchasePrintTemplateConfig | null
  }>("/purchase-print-template/current", { signal })
}

export function listPurchasePrintTemplates() {
  return request<{ items: PurchasePrintTemplate[] }>("/purchase-print-templates")
}

export function createPurchasePrintTemplate(payload: {
  template_name: string
  config: PurchasePrintTemplateConfig
  is_default?: boolean
}) {
  return request<{ template: PurchasePrintTemplate; message: string }>("/purchase-print-templates", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updatePurchasePrintTemplate(
  templateKey: string,
  payload: { template_name: string; config: PurchasePrintTemplateConfig },
) {
  return request<{ template: PurchasePrintTemplate; message: string }>(
    `/purchase-print-templates/${encodeURIComponent(templateKey)}`,
    { method: "PUT", body: JSON.stringify(payload) },
  )
}

export async function downloadGeneralCustomerLedger(params: {
  name: string
  dateStart?: string
  dateEnd?: string
  sortBy?: CounterpartyLedgerSortKey
  sortDirection?: "asc" | "desc"
}, signal?: AbortSignal) {
  return downloadCounterpartyLedger("customer", params, signal)
}

export async function downloadCounterpartyLedger(counterpartyType: "supplier" | "customer", params: {
  name: string
  dateStart?: string
  dateEnd?: string
  sortBy?: CounterpartyLedgerSortKey
  sortDirection?: "asc" | "desc"
}, signal?: AbortSignal) {
  const search = new URLSearchParams({ name: params.name })
  if (params.dateStart) search.set("date_start", params.dateStart)
  if (params.dateEnd) search.set("date_end", params.dateEnd)
  if (params.sortBy) search.set("sort_by", params.sortBy)
  if (params.sortDirection) search.set("sort_direction", params.sortDirection)
  const path = counterpartyType === "supplier" ? "supplier-ledger" : "counterparty-ledger"
  const response = await fetch(
    `${API_PREFIX}/inventory/${path}/export?${search.toString()}`,
    { credentials: "include", signal, cache: "no-store" },
  )
  if (!response.ok) {
    throw new ApiError(response.status, await readApiError(response))
  }
  const filename = filenameFromContentDisposition(
    response.headers.get("content-disposition"),
    counterpartyType === "supplier" ? "供应商应付款明细账本.xlsx" : "一般客户应收款明细账本.xlsx",
  )
  const blob = await response.blob()
  if (signal?.aborted) return
  downloadBlob(blob, filename)
  return { filename, size: blob.size }
}

export function setDefaultPurchasePrintTemplate(templateKey: string) {
  return request<{ template: PurchasePrintTemplate; message: string }>(
    `/purchase-print-templates/${encodeURIComponent(templateKey)}/default`,
    { method: "POST" },
  )
}

export function deletePurchasePrintTemplate(templateKey: string) {
  return request<{ message: string }>(
    `/purchase-print-templates/${encodeURIComponent(templateKey)}`,
    { method: "DELETE" },
  )
}

export function savePurchasePrintTemplate(config: PurchasePrintTemplateConfig) {
  return request<{ config: PurchasePrintTemplateConfig; message: string }>("/purchase-print-template/current", {
    method: "PUT",
    body: JSON.stringify({ config }),
  })
}

export function resetPurchasePrintTemplate() {
  return request<{ message: string }>("/purchase-print-template/current", {
    method: "DELETE",
  })
}

export function replaceDetailsFromExcel(payload: {
  documentId: number
  file: File
  brand?: string
}) {
  validateInventoryImportFile(payload.file)
  const formData = new FormData()
  formData.append("file", payload.file)
  formData.append("brand", payload.brand ?? "")
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 120_000)
  return fetch(
    `${API_PREFIX}/inventory/${payload.documentId}/details/import-replace`,
    {
      method: "POST",
      body: formData,
      signal: controller.signal,
      credentials: "include",
    }
  )
    .then(async (response) => {
      if (!response.ok) {
        throw new ApiError(response.status, await readApiError(response))
      }
      const result = (await response.json()) as {
        updated: number
        details: number
        message: string
      }
      publishBusinessDataChange(["inventory"])
      return result
    })
    .catch((error) => {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new ApiError(
          408,
          "导入超过 2 分钟未返回，请检查 Excel 行数或稍后刷新确认是否已导入"
        )
      }
      throw error
    })
    .finally(() => window.clearTimeout(timeout))
}

export function lookupInventoryDetail(params: {
  productCode: string
  quantity?: string
  brand?: string
  documentId?: number
}) {
  const search = new URLSearchParams({ product_code: params.productCode })
  if (params.quantity) search.set("quantity", params.quantity)
  if (params.brand) search.set("brand", params.brand)
  if (params.documentId) search.set("document_id", String(params.documentId))
  return request<{ item: InventoryDetailLookupResult }>(
    `/inventory/detail-lookup?${search.toString()}`
  )
}

export function listInventoryDetailCandidates(params: {
  query: string
  brand?: string
  limit?: number
}) {
  const search = new URLSearchParams({ query: params.query })
  if (params.brand) search.set("brand", params.brand)
  if (params.limit) search.set("limit", String(params.limit))
  return request<{ items: InventoryDetailCandidate[] }>(
    `/inventory/detail-candidates?${search.toString()}`
  )
}

export function createDetail(
  documentId: number,
  payload: Record<string, unknown>
) {
  return request<{ item: InventoryDetail; message: string }>(
    `/inventory/${documentId}/details`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )
}

export function updateDetail(
  documentId: number,
  detailId: number,
  payload: Record<string, unknown>
) {
  return request<{ item: InventoryDetail; message: string }>(
    `/inventory/${documentId}/details/${detailId}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  )
}

export function deleteDetail(documentId: number, detailId: number) {
  return request<{ message: string }>(
    `/inventory/${documentId}/details/${detailId}`,
    {
      method: "DELETE",
    }
  )
}

export function batchDeleteDetails(documentId: number, ids: number[]) {
  return request<{ deleted: number; message: string }>(
    `/inventory/${documentId}/details/batch-delete`,
    {
      method: "POST",
      body: JSON.stringify({ ids }),
    }
  )
}

// ── Ending Inventory ──────────────────────────────────────────────

export type EndingInventoryItem = {
  product_code: string | null
  product_name: string | null
  color_spec: string | null
  beginning_qty: string | null
  inbound_qty: string | null
  return_qty: string | null
  ending_qty: string | null
}

export type EndingInventoryResponse = {
  items: EndingInventoryItem[]
  total: number
  page: number
  page_size: number
}

export type PurchaseInboundDetailItem = {
  summary?: string | null
  row_number: number
  detail_id: number
  document_id: number
  product_code: string | null
  product_name: string | null
  document_type: string | null
  document_number: string | null
  date: string | null
  purchase_quantity: string | null
  purchase_amount: string | null
  retail_amount: string | null
  factory_code: string | null
  unit_code: string | null
  unit_name: string | null
  warehouse_name: string | null
  color_name: string | null
  unit_price?: string | null
  size_quantities?: Record<string, string | number>
  row_key?: string
  barcode?: string | null
  color_barcode?: string | null
  size_name?: string | null
  size_barcode?: string | null
  barcode_issue?: string | null
}

export type PurchaseInboundDetailResponse = {
  items: PurchaseInboundDetailItem[]
  total: number
  page: number
  page_size: number
  totals: {
    purchase_quantity: string
    purchase_amount: string
    retail_amount: string
    current_page: {
      purchase_quantity: string
      purchase_amount: string
      retail_amount: string
    }
    all: {
      purchase_quantity: string
      purchase_amount: string
      retail_amount: string
    }
  }
}

export function importJstStock(stockDate?: string) {
  const search = stockDate ? `?stock_date=${stockDate}` : ""
  return request<{ imported: number; message: string }>(
    `/inventory/import-jst-stock${search}`,
    {
      method: "POST",
    }
  )
}

export function listEndingInventory(params: {
  stock_date: string
  date_start?: string
  date_end?: string
  product_code?: string
  page: number
  pageSize: number
}) {
  const search = new URLSearchParams({
    stock_date: params.stock_date,
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  if (params.product_code) search.set("product_code", params.product_code)
  return request<EndingInventoryResponse>(
    `/inventory/ending-balance?${search.toString()}`
  )
}

export function listPurchaseInboundDetails(params: {
  date_start?: string
  date_end?: string
  brands?: string[]
  document_type?: string
  supplier?: string
  warehouse?: string[]
  product_code?: string
  product_name?: string
  color_name?: string
  size_name?: string
  sort_direction?: "asc" | "desc"
  display_mode?: "goods" | "barcode"
  page: number
  pageSize: number
}, signal?: AbortSignal) {
  const search = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  if (params.document_type) search.set("document_type", params.document_type)
  if (params.supplier) search.set("supplier", params.supplier)
  for (const brand of params.brands ?? []) if (brand) search.append("brands", brand)
  for (const warehouse of params.warehouse ?? []) {
    if (warehouse) search.append("warehouse", warehouse)
  }
  if (params.product_code) search.set("product_code", params.product_code)
  if (params.product_name) search.set("product_name", params.product_name)
  if (params.color_name) search.set("color_name", params.color_name)
  if (params.size_name) search.set("size_name", params.size_name)
  if (params.sort_direction) search.set("sort_direction", params.sort_direction)
  if (params.display_mode) search.set("display_mode", params.display_mode)
  return request<PurchaseInboundDetailResponse>(
    `/inventory-reports/purchase-inbound-details?${search.toString()}`,
    { signal }
  )
}

export type PurchaseOrderDetailFilters = {
  date_start?: string
  date_end?: string
  brands?: string[]
  supplier?: string
  warehouse?: string[]
  product_code?: string
  product_name?: string
  color_name?: string
  size_name?: string
  sort_direction?: "asc" | "desc"
}

function purchaseOrderDetailSearch(params: PurchaseOrderDetailFilters) {
  const search = new URLSearchParams()
  for (const key of ["date_start", "date_end", "supplier", "product_code", "product_name", "color_name", "size_name", "sort_direction"] as const) {
    if (params[key]) search.set(key, params[key])
  }
  for (const brand of params.brands ?? []) if (brand) search.append("brands", brand)
  for (const warehouse of params.warehouse ?? []) if (warehouse) search.append("warehouse", warehouse)
  return search
}

export type SalesDetailFilters = PurchaseOrderDetailFilters & { document_type?: string; display_mode?: "goods" | "barcode" }
export type SalesDetailItem = Omit<PurchaseInboundDetailItem, "purchase_quantity" | "purchase_amount"> & {
  sales_quantity: string | null
  sales_amount: string | null
}
type SalesDetailTotals = { sales_quantity: string; sales_amount: string; retail_amount: string }
export type SalesDetailResponse = Omit<PurchaseInboundDetailResponse, "items" | "totals"> & {
  items: SalesDetailItem[]
  totals: SalesDetailTotals & { current_page: SalesDetailTotals; all: SalesDetailTotals }
}

function salesDetailSearch(params: SalesDetailFilters) {
  const search = purchaseOrderDetailSearch(params)
  if (params.document_type) search.set("document_type", params.document_type)
  if (params.display_mode) search.set("display_mode", params.display_mode)
  return search
}

export function listSalesDetails(params: SalesDetailFilters & { page: number; pageSize: number }, signal?: AbortSignal) {
  const search = salesDetailSearch(params)
  search.set("page", String(params.page))
  search.set("page_size", String(params.pageSize))
  return request<SalesDetailResponse>(`/inventory-reports/sales-details?${search}`, { signal })
}

export function buildSalesDetailExportUrl(params: SalesDetailFilters = {}) {
  return `${API_PREFIX}/inventory-reports/sales-details/export?${salesDetailSearch(params)}`
}

export function getSalesDetailOptions() {
  return request<{
    brands: { value: string; label: string }[]
    customers: { name: string }[]
    warehouses: Pick<WarehouseItem, "name" | "brand">[]
  }>("/inventory-reports/sales-details/options")
}

export function listPurchaseOrderDetails(params: PurchaseOrderDetailFilters & { page: number; pageSize: number }, signal?: AbortSignal) {
  const search = purchaseOrderDetailSearch(params)
  search.set("page", String(params.page))
  search.set("page_size", String(params.pageSize))
  return request<PurchaseInboundDetailResponse>(`/purchase-order-details?${search}`, { signal })
}

export function buildPurchaseOrderDetailExportUrl(params: PurchaseOrderDetailFilters = {}) {
  return `${API_PREFIX}/purchase-order-details/export?${purchaseOrderDetailSearch(params)}`
}

export async function downloadSelectedDetailExport(
  mode: "inbound" | "orders" | "sales",
  filters: SalesDetailFilters,
  rows: string[],
  signal?: AbortSignal,
) {
  if (rows.length === 0) throw new Error("请先选择需要导出的明细")
  if (rows.length > 100_000) throw new Error("单次最多选择 100000 条明细")
  const url = mode === "orders" ? buildPurchaseOrderDetailExportUrl(filters)
    : mode === "sales" ? buildSalesDetailExportUrl(filters) : buildPurchaseInboundDetailExportUrl(filters)
  const response = await fetch(url, {
    method: "POST", credentials: "include", cache: "no-store", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows }),
  })
  const fallback = mode === "orders" ? "采购明细.xlsx" : mode === "sales" ? "商品销售明细.xlsx" : "商品进货明细.xlsx"
  return downloadExportResponse(response, fallback, signal)
}

export function getPurchaseOrderDetailOptions() {
  return request<{
    brands: { value: string; label: string }[]
    suppliers: Pick<SupplierItem, "name" | "factory_code">[]
    warehouses: Pick<WarehouseItem, "name" | "brand">[]
  }>("/purchase-order-details/options")
}

export function listWarehouseBrands() {
  return request<{ items: WarehouseBrandItem[] }>("/warehouse-brands")
}

export function createWarehouseBrand(payload: { name: string }) {
  return request<{ item: WarehouseBrandItem; message: string }>(
    "/warehouse-brands",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )
}

export function updateWarehouseBrand(id: number, payload: { name: string }) {
  return request<{ item: WarehouseBrandItem; message: string }>(
    `/warehouse-brands/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  )
}

export function deleteWarehouseBrand(id: number) {
  return request<{ message: string }>(`/warehouse-brands/${id}`, {
    method: "DELETE",
  })
}

export function reorderWarehouseBrands(ids: number[]) {
  return request<{ message: string }>("/warehouse-brands/order", {
    method: "PUT",
    body: JSON.stringify({ ids }),
  })
}

export function buildPurchaseInboundDetailExportUrl(
  params: {
    date_start?: string
    date_end?: string
    brands?: string[]
    document_type?: string
    supplier?: string
    warehouse?: string[]
    product_code?: string
    product_name?: string
    color_name?: string
    size_name?: string
    sort_direction?: "asc" | "desc"
    display_mode?: "goods" | "barcode"
  } = {}
) {
  const search = new URLSearchParams()
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  if (params.document_type) search.set("document_type", params.document_type)
  if (params.supplier) search.set("supplier", params.supplier)
  for (const brand of params.brands ?? []) if (brand) search.append("brands", brand)
  for (const warehouse of params.warehouse ?? []) {
    if (warehouse) search.append("warehouse", warehouse)
  }
  if (params.product_code) search.set("product_code", params.product_code)
  if (params.product_name) search.set("product_name", params.product_name)
  if (params.color_name) search.set("color_name", params.color_name)
  if (params.size_name) search.set("size_name", params.size_name)
  if (params.sort_direction) search.set("sort_direction", params.sort_direction)
  if (params.display_mode) search.set("display_mode", params.display_mode)
  const suffix = search.toString() ? `?${search.toString()}` : ""
  return `${API_PREFIX}/inventory-reports/purchase-inbound-details/export${suffix}`
}

// ── Suppliers ────────────────────────────────────────────────────

export function listSuppliers(params?: {
  page?: number
  pageSize?: number
  query?: string
  brand?: string
  includeBalances?: boolean
  dateStart?: string
  dateEnd?: string
}) {
  if (!params) {
    return request<SupplierListResponse>("/suppliers")
  }
  const search = new URLSearchParams({
    page: String(params.page ?? 1),
    page_size: String(params.pageSize ?? 50),
  })
  if (params.query) search.set("query", params.query)
  if (params.brand) search.set("brand", params.brand)
  if (params.includeBalances) search.set("include_balances", "true")
  if (params.dateStart) search.set("date_start", params.dateStart)
  if (params.dateEnd) search.set("date_end", params.dateEnd)
  return request<SupplierListResponse>(`/suppliers?${search.toString()}`)
}

export function listProductAuxiliaryOptions(brand: ProductArchiveRecordBrandKey) {
  const search = new URLSearchParams({ brand })
  return request<ProductAuxiliaryOptionsResponse>(
    `/products/auxiliary-options?${search.toString()}`
  )
}

export function getProductAuxiliaryAttributeMetadata() {
  return request<ProductAuxiliaryAttributeMetadataResponse>(
    "/product-auxiliary-attributes/metadata"
  )
}

export function listManagedProductAuxiliaryAttributes(params: {
  brandScope: string
  attributeType?: string
  query?: string
  page?: number
  pageSize?: number
}) {
  const search = new URLSearchParams({
    brand_scope: params.brandScope,
    page: String(params.page ?? 1),
    page_size: String(params.pageSize ?? 50),
  })
  if (params.attributeType && params.attributeType !== "all")
    search.set("attribute_type", params.attributeType)
  if (params.query?.trim()) search.set("query", params.query.trim())
  return request<ManagedProductAuxiliaryAttributeListResponse>(
    `/product-auxiliary-attributes?${search.toString()}`
  )
}

export async function exportProductAuxiliaryAttributes(params: {
  brandScope: string
  attributeType?: string
  query?: string
}, signal?: AbortSignal) {
  const search = new URLSearchParams({ brand_scope: params.brandScope })
  if (params.attributeType && params.attributeType !== "all")
    search.set("attribute_type", params.attributeType)
  if (params.query?.trim()) search.set("query", params.query.trim())
  const response = await fetch(
    `${API_PREFIX}/product-auxiliary-attributes/export?${search.toString()}`,
    { credentials: "include", signal }
  )
  if (!response.ok)
    throw new ApiError(response.status, await readApiError(response))
  return response.blob()
}

export function createProductAuxiliaryAttribute(
  payload: ProductAuxiliaryAttributeWritePayload
) {
  return request<{
    item: ManagedProductAuxiliaryAttributeItem
    message: string
  }>("/product-auxiliary-attributes", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateProductAuxiliaryAttribute(
  id: number,
  payload: ProductAuxiliaryAttributeWritePayload
) {
  return request<{
    item: ManagedProductAuxiliaryAttributeItem
    message: string
  }>(`/product-auxiliary-attributes/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  })
}

export function deleteProductAuxiliaryAttribute(id: number) {
  return request<{ message: string }>(
    `/product-auxiliary-attributes/${id}`,
    { method: "DELETE" }
  )
}

export function listColorBarcodeBrands() {
  return request<{ items: ColorBarcodeBrandSummary[] }>("/color-barcodes/brands")
}

export function listManagedColorBarcodes(params: {
  brand: string
  query?: string
  page: number
  pageSize: number
}) {
  const search = new URLSearchParams({
    brand: params.brand,
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.query) search.set("query", params.query)
  return request<ManagedColorBarcodeListResponse>(`/color-barcodes?${search.toString()}`)
}

export async function exportColorBarcodes(params: { brand: string; query?: string }, signal?: AbortSignal) {
  const search = new URLSearchParams({ brand: params.brand })
  if (params.query?.trim()) search.set("query", params.query.trim())
  const response = await fetch(`${API_PREFIX}/color-barcodes/export?${search.toString()}`, {
    credentials: "include",
    signal,
  })
  if (!response.ok)
    throw new ApiError(response.status, await readApiError(response))
  return response.blob()
}

export function createColorBarcode(payload: ColorBarcodeWritePayload, confirmCrossBrandCode = false) {
  const suffix = confirmCrossBrandCode ? "?confirm_cross_brand_code=true" : ""
  return request<{ item: ManagedColorBarcodeItem; message: string; synced: { updated: number } }>(`/color-barcodes${suffix}`, {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateColorBarcode(id: number, payload: ColorBarcodeWritePayload) {
  return request<{ item: ManagedColorBarcodeItem; message: string; synced: { updated: number } }>(`/color-barcodes/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  })
}

export function deleteColorBarcode(id: number) {
  return request<{ message: string; synced: { updated: number } }>(`/color-barcodes/${id}`, {
    method: "DELETE",
  })
}

export async function listSuppliersByBrand(brand: ProductArchiveRecordBrandKey) {
  const load = (supplierBrand: string) => {
    const search = new URLSearchParams({ brand: supplierBrand })
    return request<SupplierListResponse>(`/suppliers?${search.toString()}`, {
      cache: "no-store",
    })
  }
  if (brand !== "eblan") return load(brand)

  // The shared Eblan product archive uses both supplier-management groups.
  const responses = await Promise.all([load("eblan"), load("eblan_womens")])
  const items = Array.from(
    new Map(
      responses.flatMap((response) => response.items).map((item) => [item.id, item])
    ).values()
  ).sort((left, right) =>
    left.name.localeCompare(right.name, "zh-CN", { numeric: true })
  )
  return { items, total: items.length, page: 1, page_size: items.length }
}

export async function exportSuppliers(params?: {
  query?: string
  brand?: string
  dateStart?: string
  dateEnd?: string
}, signal?: AbortSignal) {
  const search = new URLSearchParams()
  if (params?.query?.trim()) search.set("query", params.query.trim())
  if (params?.brand && params.brand !== "all") search.set("brand", params.brand)
  if (params?.dateStart) search.set("date_start", params.dateStart)
  if (params?.dateEnd) search.set("date_end", params.dateEnd)
  const suffix = search.size ? `?${search.toString()}` : ""
  const response = await fetch(`${API_PREFIX}/suppliers/export${suffix}`, {
    credentials: "include",
    signal,
  })
  if (!response.ok)
    throw new ApiError(response.status, await readApiError(response))
  return response.blob()
}

export function listSupplierBrands() {
  return request<{ items: SupplierBrandItem[] }>("/supplier-brands")
}

export function createSupplierBrand(payload: { name: string }) {
  return request<{ item: SupplierBrandItem; message: string }>(
    "/supplier-brands",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )
}

export function updateSupplierBrand(id: number, payload: { name: string }) {
  return request<{ item: SupplierBrandItem; message: string }>(
    `/supplier-brands/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  )
}

export function deleteSupplierBrand(id: number) {
  return request<{ message: string }>(`/supplier-brands/${id}`, {
    method: "DELETE",
  })
}

export function createSupplier(payload: Record<string, unknown>, confirmCrossBrandCode = false) {
  const suffix = confirmCrossBrandCode ? "?confirm_cross_brand_code=true" : ""
  return request<{ item: SupplierItem; message: string }>(`/suppliers${suffix}`, {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export type SupplierChangeStatus = "pending" | "approved" | "rejected"
export type SupplierChangeRequest = {
  id: number
  supplier_id: number
  supplier_name: string
  supplier_brand: string
  supplier_factory_code: string | null
  status: SupplierChangeStatus
  changes: Array<{ field: string; label: string; before: string | null; after: string | null }>
  expense_document_count: number
  requester_id: number
  requester_name: string
  reviewer_name: string | null
  review_note: string | null
  created_at: string
  reviewed_at: string | null
}

export function updateSupplier(id: number, payload: Record<string, unknown>) {
  return request<(
    | { item: SupplierItem; history_sync_skipped: boolean; review?: never }
    | { review: SupplierChangeRequest; item?: never; history_sync_skipped?: never }
  ) & { message: string }>(`/suppliers/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  })
}

export function listSupplierChanges(status: SupplierChangeStatus | "all", page: number, signal: AbortSignal) {
  const search = new URLSearchParams({ status, page: String(page) })
  return request<{ items: SupplierChangeRequest[]; total: number; page_size: number; can_review: boolean }>(
    `/suppliers/change-requests?${search}`, { signal, cache: "no-store" },
  )
}

export function reviewSupplierChange(id: number, decision: "approve" | "reject", note: string) {
  return request<{ review: SupplierChangeRequest; message: string }>(`/suppliers/change-requests/${id}`, {
    method: "PUT",
    body: JSON.stringify({ decision, note }),
  })
}

export function deleteSupplier(id: number) {
  return request<{ message: string }>(`/suppliers/${id}`, {
    method: "DELETE",
  })
}

// ── Warehouses ───────────────────────────────────────────────────

export function listWarehouses() {
  return request<{ items: WarehouseItem[] }>("/warehouses")
}

export function listWarehouseInventorySummary(
  params: { date_start?: string; date_end?: string },
  signal?: AbortSignal,
) {
  const search = new URLSearchParams()
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  return request<{ items: WarehouseInventorySummaryItem[] }>(
    `/warehouses/inventory-summary?${search.toString()}`,
    { signal, cache: "no-store" },
  )
}

export function getWarehouseInventory(
  warehouseId: number,
  params: {
    date_start?: string
    date_end?: string
    product_code?: string
    ending_nonzero?: boolean
    display_mode?: "goods" | "barcode"
    page: number
    pageSize: number
  },
  signal?: AbortSignal,
) {
  const search = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  if (params.product_code) search.set("product_code", params.product_code)
  if (params.ending_nonzero) search.set("ending_nonzero", "true")
  if (params.display_mode) search.set("display_mode", params.display_mode)
  return request<WarehouseInventoryResponse>(
    `/warehouses/${warehouseId}/inventory?${search.toString()}`,
    { signal, cache: "no-store" },
  )
}

export async function downloadWarehouseEndingInventory(
  warehouseId: number,
  params: { date_start?: string; date_end?: string; product_code?: string; display_mode?: "goods" | "barcode" },
  signal?: AbortSignal,
) {
  const search = new URLSearchParams()
  if (params.display_mode) search.set("display_mode", params.display_mode)
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  if (params.product_code) search.set("product_code", params.product_code)
  const response = await fetch(`${API_PREFIX}/warehouses/${warehouseId}/inventory/export?${search.toString()}`, {
    credentials: "include", cache: "no-store", signal,
  })
  if (!response.ok) throw new ApiError(response.status, await readApiError(response))
  const blob = await response.blob()
  signal?.throwIfAborted()
  const filename = filenameFromContentDisposition(response.headers.get("content-disposition"), "期末库存.xlsx")
  downloadBlob(blob, filename)
  return { filename, size: blob.size }
}

export function listWarehouseInventoryMovements(
  warehouseId: number,
  params: {
    date_start?: string
    date_end?: string
    product_code?: string | null
    product_name?: string | null
    color_name?: string | null
    color_spec?: string | null
    exact_match?: boolean
    display_mode?: "goods" | "barcode"
    product_identity_id?: number | null
    inventory_size_key?: string
    unallocated?: boolean
    page: number
    pageSize: number
  },
  signal?: AbortSignal,
) {
  const search = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  })
  if (params.date_start) search.set("date_start", params.date_start)
  if (params.date_end) search.set("date_end", params.date_end)
  for (const key of ["product_code", "product_name", "color_name", "color_spec"] as const) {
    const value = params[key]
    if (value !== undefined && value !== null) search.set(key, value)
  }
  if (params.exact_match) search.set("exact_match", "true")
  if (params.display_mode) search.set("display_mode", params.display_mode)
  if (params.product_identity_id != null) search.set("product_identity_id", String(params.product_identity_id))
  if (params.inventory_size_key !== undefined) search.set("inventory_size_key", params.inventory_size_key)
  if (params.unallocated !== undefined) search.set("unallocated", String(params.unallocated))
  return request<WarehouseInventoryMovementResponse>(
    `/warehouses/${warehouseId}/inventory/movements?${search.toString()}`,
    { signal, cache: "no-store" },
  )
}

export function createWarehouse(payload: Record<string, unknown>) {
  return request<{ item: WarehouseItem; message: string }>("/warehouses", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateWarehouse(id: number, payload: Record<string, unknown>) {
  return request<{ item: WarehouseItem; message: string }>(
    `/warehouses/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  )
}

export function deleteWarehouse(id: number) {
  return request<{ message: string }>(`/warehouses/${id}`, {
    method: "DELETE",
  })
}

export function reorderWarehouses(brand: string, ids: number[]) {
  return request<{ message: string }>("/warehouses/order", {
    method: "PUT",
    body: JSON.stringify({ brand, ids }),
  })
}

export function getSeasonalAnalysis(filters: SeasonalFilters, options: { signal?: AbortSignal; refresh?: boolean } = {}) {
  const search = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => search.set(key, String(value)))
  if (options.refresh) search.set("refresh", "true")
  return request<SeasonalResponse>("/stock-alerts/seasonal-analysis?" + search, { signal: options.signal, cache: "no-store" })
}

export function getSeasonalItemReview(
  filters: Pick<SeasonalFilters, "brand" | "year" | "quarter">,
  productId: number,
  receiptPage: number,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({
    brand: filters.brand,
    year: String(filters.year),
    quarter: String(filters.quarter),
    receipt_page: String(receiptPage),
  })
  return request<SeasonalItemReview>(
    `/stock-alerts/seasonal-analysis/items/${productId}?${search}`,
    { signal, cache: "no-store" }
  )
}
