/**
 * 接口封装。所有请求走 /api/* 由 Next 代理到后端 8137。
 *
 * 规范 3.3：API 调用统一放入封装，保留服务端 detail 信息。
 */

import type {
  ApiResponse,
  BuyerSelectionStatItem,
  BuyerStatItem,
  BuyerSourceDetail,
  BuyerSourceQuery,
  BuyerSourcePage,
  BuyerLinkItem,
  BuyerConfirmRequest,
  BuyerConfirmResult,
  PickingDecisionRequest,
  PickingDecisionResult,
  PickingOperationsCancelRequest,
  PickingOperationsCancelled,
  PickingOperationsMark,
  PickingOperationsRequest,
  PickingRequestResult,
  CurrentUser,
  BatchNodeRequest,
  BatchStepRequest,
  BatchWriteResult,
  NodeMoveRequest,
  StepUpdateRequest,
  DocumentUpsertRequest,
  NodeStatItem,
  FlowDefinition,
  NotificationPreferences,
  NotificationSettings,
  NotificationStyle,
  StepOwnersResult,
  PersonItem,
  FlowOwnerContactPage,
  PageData,
  PendingPurchaseRequest,
  PurchaseOrderItem,
  StyleDetail,
  StyleTimelineData,
  StyleItem,
  StyleListQuery,
  TaskItem,
  TaskListQuery,
  TaskPage,
  TaskStepRow,
  TaskStepPage,
  TaskStepView,
  TaskNodeCount,
  TaskScope,
  TaskAssigneeOption,
  OperationLogItem,
  OperationLogQuery,
  ActivityLogPage,
  ActivityLogQuery,
} from "./types"

import type {
  PricingCatalogPage,
  PricingCatalogQuery,
  PricingProduct,
  PricingRequest,
  PricingResult,
  PricingWorkflow,
} from "./pricing"

import type {
  QcAssignmentResult,
  QcAssignRequest,
  QcPersonPage,
  QcPersonQuery,
  QcRegistrationDetail,
  QcRegistrationPage,
  QcRegistrationQuery,
} from "./qc-registration-types"
import type {
  ReviewConclusionDetail,
  ReviewConclusionPage,
  ReviewConclusionQuery,
  ReviewDecisionBody,
  ReviewDecisionResult,
  ReviewRequestResult,
} from "./review-conclusions"
import { getApprovalNode, getTaskApprovalEvent, type PendingTaskApproval, type TaskApprovalResult } from "./task-approval"
import {
  isMaterialsIssue, isMaterialsRevision, MATERIALS_CORRECTIONS_PAGE_SIZE, MATERIALS_SHA,
  type MaterialsAttributes, type MaterialsItem, type MaterialsPage, type MaterialsPreview, type MaterialsQuery,
  type MaterialsRequest, type MaterialsResult, type MaterialsValidation, type MaterialsValidationBody, type VariantEdits,
  type MaterialsCorrection, type FactoryChangeInput, type FactoryChangeResult, type FactoryChangeRequest,
} from "./materials-collection"
import { isStockingTime, sameStockingTime } from "./stocking-time"
import { styleImageUrl } from "./style-image"
import { assembleStockingTrace, validProgressEvent } from "./stocking-trace"
import { IDENTITY_UUID } from "./style-identity"
import { sameBreakdown, validBreakdown, validSizeDetails, type SizeDetail, type SizeQuantity } from "./purchase-sizes"
import type { SupplierOption, SupplierOptionsPage } from "./suppliers"

const BASE = "/api/jinbankuai"
export const FEISHU_LOGIN_URL = "/account-settings"

export function stockingGoodsImageUrl(goodsNo: string) {
  return `${BASE}/stocking-requests/goods-image${qs({ goods_no: goodsNo, thumbnail: true })}`
}

export function getStockingGoodsImageFallback(goodsNo: string) {
  return request<{ url: string | null }>(`/stocking-requests/goods-image-fallback${qs({ goods_no: goodsNo })}`)
}

export type DemandStatus = "pending" | "confirming" | "partial" | "mixed" | "approved" | "rejected"
export type DemandDecision = "approved" | "rejected"
export type DemandFilters = {
  goods_no?: string
  applicant_name?: string
  source?: PendingPurchaseRequest["source"]
  demand_no?: string
  status?: "confirming" | DemandDecision
}

export type ReviewedDemand = Omit<PendingPurchaseRequest, "status"> & {
  status: DemandDecision
  legacy_decision?: true
  reviewer_name: string
  reviewed_at: string
  review_note: string
  demand_no: string | null
  approved_quantity: number | null
  approved_arrival_date: string | null
}

type ReviewTarget = {
  request_id: string
  expected_reviewer_open_id: string
  source_request_id: string
  line_no: number
  expected_revision: number
  review_note: string
}

// The legacy one-step contract is retained for reading and reconciling earlier requests.
export type PurchaseReview = ReviewTarget & {
  decision: DemandDecision
  approved_quantity: number | null
  approved_arrival_date: string | null
}

export type PurchaseSubmission = ReviewTarget & { action: "submit" | "reject" }
export type PurchaseConfirmation = PurchaseSubmission & { approved_quantity: number; approved_arrival_date: string }
export type RequestTarget = Pick<ReviewTarget, "line_no" | "expected_revision"> & { size_breakdown?: SizeQuantity[] }
export type RequestSubmission = Omit<PurchaseSubmission, "line_no"> & { scope: "request"; targets: RequestTarget[] }
export type PurchaseAction = PurchaseSubmission | PurchaseConfirmation | RequestSubmission

export type PendingStockingRequest = StockingSubmissionKey & {
  scope: "request"
  source: "stocking_request"
  request_id: string
  status: "pending" | "confirming"
  applicant_name: string
  applicant_avatar_url?: string | null
  channel: string
  category: string
  description: string
  revision: number
  can_review: boolean
  review_locked?: boolean
  can_read_review_panel?: boolean
  // 待审分页只带未办行，历史锁单的整单状态来自同一申请的进度接口。
  workflowStatus?: DemandStatus | null
  line_count: number
  lines: (StockingRequestBody["lines"][number] & { line_no: number; revision: number })[]
}
export type PendingDemand = PendingStockingRequest | PendingPurchaseRequest

export function isInitialReviewLocked(request: PendingStockingRequest) {
  // 旧待审接口只返回剩余明细。原行缺失意味着这份申请已办理过。
  return request.status === "confirming" || request.review_locked === true || request.lines.length < request.line_count
}

export function canStartPurchaseReview(line: PendingDemand): line is PendingStockingRequest & { status: "pending" } {
  return "scope" in line && line.status === "pending" && line.can_review === true && line.can_read_review_panel !== false &&
    !isInitialReviewLocked(line) &&
    Number.isSafeInteger(line.revision) && line.revision > 0
}

export function canOpenPurchaseReview(line: PendingStockingRequest) {
  return canStartPurchaseReview(line) || (line.can_read_review_panel === true && isInitialReviewLocked(line))
}

export function pendingPurchaseStatus(request: PendingStockingRequest) {
  if (request.status === "pending" && isInitialReviewLocked(request)) return request.workflowStatus ?? null
  return request.status
}

export function requestTargets(request: PendingStockingRequest): RequestTarget[] {
  return request.lines.map(({ line_no, revision }) => ({ line_no, expected_revision: revision }))
}

export function validTargets(targets: RequestTarget[]) {
  return Array.isArray(targets) && targets.length > 0 && targets.length <= 200 && targets.every((target, i) =>
    Number.isSafeInteger(target?.line_no) && target.line_no > (i ? targets[i - 1].line_no : 0) && target.line_no <= 200 &&
    Number.isSafeInteger(target.expected_revision) && target.expected_revision > 0)
}

export function matchesTargets(request: PendingStockingRequest, targets: RequestTarget[]) {
  return validTargets(targets) && request.lines.length === targets.length && request.lines.every((line, i) =>
    line.line_no === targets[i].line_no && line.revision === targets[i].expected_revision)
}

// 旧请求只可查回执。初审提交必须逐行配码，驳回必须省略配码。
export function validSubmissionTargets(body: RequestSubmission, allowLegacy = false) {
  if (!validTargets(body.targets)) return false
  const noSizes = body.targets.every(target => !("size_breakdown" in target))
  if (body.action === "reject") return noSizes
  return body.action === "submit" && ((allowLegacy && noSizes) || body.targets.every(target =>
    target.size_breakdown !== undefined && validBreakdown(target.size_breakdown)))
}

export function matchesSubmission(request: PendingStockingRequest, body: RequestSubmission) {
  return matchesTargets(request, body.targets) && validSubmissionTargets(body) &&
    (body.action === "reject" || request.lines.every((line, i) =>
      validBreakdown(body.targets[i].size_breakdown ?? [], line.quantity)))
}

type ConfirmationEntry = {
  revision: number
  simulated?: boolean
  forwarded_by_open_id?: string | null
  forwarded_by_avatar_url?: string | null
} & ({
  forwarded_at: string
  forwarded_by: string
  forward_note: string
  direct_to_confirmation?: never
} | {
  source: "manual"
  direct_to_confirmation: true
  forwarded_at: string
  forwarded_by: string
  forward_note: null
} | {
  source: "manual"
  direct_to_confirmation?: true
  forwarded_at?: null
  forwarded_by?: null
  forward_note?: null
})
export type AwaitingConfirmation = ConfirmationEntry & Omit<PendingPurchaseRequest, "status"> & {
  status: "confirming"
  can_confirm: boolean
  confirmation_action: null
  confirmation_note: null
  reviewer_name: null
  reviewed_at: null
  review_note: null
  demand_no: null
  approved_quantity: null
  approved_arrival_date: null
}
export type CompletedConfirmation = ConfirmationEntry & ReviewedDemand & {
  can_confirm: false
  confirmation_action: PurchaseAction["action"]
  confirmation_note: string
}
export type ConfirmationLine = AwaitingConfirmation | CompletedConfirmation
export type RequestReceipt = { request_id: string; kind: "submission"; scope: "request"; line_details?: SizeDetail[] } & (
  | { action: "submit"; items: AwaitingConfirmation[] }
  | { action: "reject"; items: (ReviewedDemand & { status: "rejected" })[] }
)
export type PurchaseActionReceipt = RequestReceipt | ({ request_id: string } & (
  | { kind: "submission"; action: "submit"; item: AwaitingConfirmation }
  | { kind: "submission"; action: "reject"; item: ReviewedDemand }
  | { kind: "confirmation"; action: PurchaseAction["action"]; item: CompletedConfirmation }
))

export type PurchaseField = { label: string; value: string | number | null }
export type PurchaseWorkbook = { name: string; size: number }
export type PurchaseUpload = {
  request_id: string
  expected_applicant_open_id: string
  file: PurchaseWorkbook
  size_breakdown_required?: true // 本地待核对记录的版本标记，上传时不发送。
}
export type PurchaseCreateReceipt = StockingReceipt & { kind: "create"; next_stage?: "confirming"; line_details?: SizeDetail[] } & (
  | { status: "uploaded" | "created"; file: PurchaseWorkbook; fields: PurchaseField[] }
  | { status?: never; file?: never; fields?: never } // 旧版手填请求只允许回读。
)
export type ReviewReceipt = { kind: "review"; request_id: string; item: ReviewedDemand }

type DemandLine = PendingPurchaseRequest | ReviewedDemand | ConfirmationLine

function validDemand(item: DemandLine, allowHistorical = false) {
  return item && typeof item.request_id === "string" && IDENTITY_UUID.test(item.request_id) &&
    Number.isSafeInteger(item.line_no) && item.line_no > 0 && item.line_no <= 200 &&
    typeof item.goods_no === "string" && !!item.goods_no.trim() && Number.isSafeInteger(item.quantity) && item.quantity > 0 &&
    typeof item.applicant_name === "string" && typeof item.applicant_open_id === "string" && !!item.applicant_open_id &&
    isStockingTime(item.submitted_at) && typeof item.expected_arrival_date === "string" &&
    isStockingTime(`${item.expected_arrival_date}T00:00:00Z`) &&
    (item.source === "stocking_request" || item.source === "manual") &&
    (item.status === "pending" || item.status === "confirming" || (
      typeof item.reviewer_name === "string" && !!item.reviewer_name && isStockingTime(item.reviewed_at) &&
      typeof item.review_note === "string" &&
      ("legacy_decision" in item ? allowHistorical && item.legacy_decision === true && item.source === "stocking_request" &&
        (item.status === "approved" || item.status === "rejected") && notForwarded(item) && item.can_review === false &&
        item.demand_no === null && item.approved_quantity === null && item.approved_arrival_date === null :
        item.status === "approved" ? typeof item.demand_no === "string" && !!item.demand_no && Number.isSafeInteger(item.approved_quantity) &&
        Number(item.approved_quantity) > 0 && typeof item.approved_arrival_date === "string" &&
        isStockingTime(`${item.approved_arrival_date}T00:00:00Z`) :
        item.status === "rejected" && !!item.review_note.trim() && item.demand_no === null &&
        item.approved_quantity === null && item.approved_arrival_date === null)
    ))
}

function notForwarded(line: DemandLine) {
  return !("direct_to_confirmation" in line) && !("forwarded_at" in line) && !("forwarded_by" in line) && !("forward_note" in line) &&
    !("confirmation_action" in line) && !("confirmation_note" in line) &&
    !("can_confirm" in line && line.can_confirm) && !("simulated" in line && line.simulated)
}

export function isDirectConfirmation(line: ConfirmationLine) {
  return line.source === "manual" && (line.direct_to_confirmation === true ||
    (line.forwarded_at == null && line.forwarded_by == null && line.forward_note == null))
}

export function confirmationSubmitter(line: ConfirmationLine) {
  const id = line.forwarded_by_open_id
  const openId = typeof id === "string" && id.trim() && id.length <= 64 ? id : null
  const photo = line.forwarded_by_avatar_url
  const avatarUrl = typeof photo === "string" ? styleImageUrl(photo) : null
  if (!isDirectConfirmation(line)) return { name: line.forwarded_by ?? "—", openId, avatarUrl }

  const creatorAvatar = typeof line.applicant_avatar_url === "string" ? styleImageUrl(line.applicant_avatar_url) : null
  return {
    name: line.applicant_name,
    openId: line.applicant_open_id,
    avatarUrl: id != null && id !== line.applicant_open_id ? creatorAvatar : avatarUrl ?? creatorAvatar,
  }
}

// 老版确认列表只给送审姓名，从同一原行的已通过初审事件读取当时的头像。
export function submissionAvatarFromProgress(line: ConfirmationLine, progress: StockingProgress) {
  if (line.source !== "stocking_request" || progress.request_id !== line.request_id ||
      progress.applicant_open_id !== line.applicant_open_id || !sameStockingTime(progress.submitted_at, line.submitted_at)) return null
  const matches = progress.events.filter(event => {
    const submitted = (event.stage === "submission" && event.result === "approved") ||
      (event.stage == null && event.result == null && event.action === "提交采购确认")
    if (!submitted || event.actor_name !== line.forwarded_by || !sameStockingTime(event.occurred_at, line.forwarded_at)) return false
    if (line.forwarded_by_open_id && event.actor_open_id && event.actor_open_id !== line.forwarded_by_open_id) return false
    return event.scope === "request" ? event.line_nos?.includes(line.line_no)
      : event.line_no === line.line_no && (event.goods_no == null || event.goods_no === line.goods_no)
  })
  const photo = matches.length === 1 ? matches[0].actor_avatar_url : null
  return typeof photo === "string" ? styleImageUrl(photo) : null
}

function validConfirmation(line: DemandLine): line is ConfirmationLine {
  if (line.status === "pending" || !("confirmation_action" in line) ||
      !Number.isSafeInteger(line.revision) || line.revision < 1 || line.can_review !== false) return false
  if (line.direct_to_confirmation !== undefined && line.direct_to_confirmation !== true) return false
  if (isDirectConfirmation(line)) {
    // 直送可省略送审字段。旧回执借用创建人和创建时间，必须与原申请一致。
    const omitted = line.forwarded_at == null && line.forwarded_by == null && line.forward_note == null
    if (!omitted && (line.direct_to_confirmation !== true || line.forward_note !== null ||
        typeof line.forwarded_by !== "string" || !line.forwarded_by.trim() || line.forwarded_by !== line.applicant_name ||
        !sameStockingTime(line.forwarded_at, line.submitted_at))) return false
  } else if (line.direct_to_confirmation !== undefined || !isStockingTime(line.forwarded_at) ||
      typeof line.forwarded_by !== "string" || !line.forwarded_by.trim() || typeof line.forward_note !== "string") return false
  // Simulated outcomes are allowed only on the isolated development preview.
  if (line.simulated != null && typeof line.simulated !== "boolean") return false
  if (line.simulated && (process.env.NODE_ENV !== "development" || process.env.NEXT_PUBLIC_JBK_PREVIEW !== "loopback")) return false
  if (line.status === "confirming") {
    return typeof line.can_confirm === "boolean" && line.confirmation_action === null && line.confirmation_note === null &&
      line.approved_quantity === null && line.approved_arrival_date === null && line.demand_no === null &&
      line.reviewer_name === null && line.reviewed_at === null && line.review_note === null
  }
  return line.can_confirm === false && typeof line.confirmation_note === "string" &&
    (line.confirmation_action === "submit" || (line.confirmation_action === "reject" && !!line.confirmation_note.trim() &&
      (line.simulated === true || line.status === "rejected")))
}

function belongsToList(view: "pending" | "confirmations" | "reviews" | "orders", item: DemandLine) {
  if (view === "pending") return item.status === "pending" && notForwarded(item)
  if (view === "confirmations") return validConfirmation(item)
  const terminal = item.status === "approved" || (view === "reviews" && item.status === "rejected")
  return terminal && (notForwarded(item) || validConfirmation(item))
}

async function demandPage<T extends DemandLine>(view: "pending" | "confirmations" | "reviews" | "orders", page: number, pageSize: number,
  signal: AbortSignal, filters: DemandFilters) {
  const result = await request<PageData<T>>(
    `/purchase-requests/${view}${qs({ page, page_size: pageSize, ...filters })}`, { signal },
  )
  if (!Array.isArray(result?.items) || result.page !== page || result.page_size !== pageSize ||
      !Number.isSafeInteger(result.total) || result.total < 0 || result.items.length > pageSize ||
      result.items.length > result.total || result.items.some(item => !validDemand(item, view === "reviews") || !belongsToList(view, item) ||
        (filters.source && filters.source !== item.source) || (filters.status && filters.status !== item.status)) ||
      new Set(result.items.map(item => `${item.request_id}:${item.line_no}`)).size !== result.items.length) {
    throw new ApiError("采购需求分页或明细与当前查询不一致，请重新加载。", 502)
  }
  return result
}

export function listPurchaseConfirmations(page: number, pageSize: number, signal: AbortSignal, filters: DemandFilters = {}) {
  return demandPage<ConfirmationLine>("confirmations", page, pageSize, signal, filters)
}

export function listPendingPurchaseRequests(page: number, pageSize: number, signal: AbortSignal, filters: DemandFilters = {}) {
  return demandPage<PendingPurchaseRequest>("pending", page, pageSize, signal, filters)
}

export type ReadonlyStockingDemand = StockingSummary & {
  legacy: true; source: "stocking_request"; status: "pending"; can_review: false
}

function validPendingRequest(item: PendingStockingRequest) {
  return item.scope === "request" && item.source === "stocking_request" && (item.status === "pending" ||
    (item.status === "confirming" && item.review_locked === true && item.can_review === false)) &&
    !("line_no" in item) && !("legacy" in item) && typeof item.request_id === "string" && IDENTITY_UUID.test(item.request_id) &&
    typeof item.applicant_open_id === "string" && !!item.applicant_open_id.trim() && typeof item.applicant_name === "string" &&
    typeof item.channel === "string" && typeof item.category === "string" && typeof item.description === "string" &&
    isStockingTime(item.submitted_at) && typeof item.can_review === "boolean" &&
    (item.review_locked === undefined || typeof item.review_locked === "boolean") &&
    (item.can_read_review_panel === undefined || typeof item.can_read_review_panel === "boolean") && Number.isSafeInteger(item.revision) &&
    item.revision > 0 && Number.isSafeInteger(item.line_count) && item.line_count <= 200 && Array.isArray(item.lines) &&
    item.lines.length > 0 && item.lines.length <= item.line_count && item.lines.every((line, i) =>
      Number.isSafeInteger(line?.line_no) && (!("status" in line) || line.status === item.status) &&
      line.line_no > (i ? item.lines[i - 1].line_no : 0) && line.line_no <= item.line_count &&
      Number.isSafeInteger(line.revision) && line.revision > 0 && typeof line.goods_no === "string" && !!line.goods_no.trim() &&
      Number.isSafeInteger(line.quantity) && line.quantity > 0 && line.quantity <= 2147483647 &&
      typeof line.expected_arrival_date === "string" && isStockingTime(`${line.expected_arrival_date}T00:00:00Z`))
}

// 旧 8137 固定返回所有保留的运营明细。只有这一版可以借用原申请清单的按次分页，且只读。
async function legacyPendingPage(page: number, pageSize: number, signal: AbortSignal, filters: DemandFilters) {
  const data = await listStockingRequests(page, pageSize,
    { goods_no: filters.goods_no, applicant_name: filters.applicant_name }, signal)
  if (data.items.some(item => item.status != null || !item.applicant_open_id || !Number.isSafeInteger(item.line_count) ||
      item.line_count < 1 || item.line_count > 200 || !Number.isSafeInteger(item.total_quantity) || item.total_quantity < 1 ||
      !item.goods_no || !item.first_arrival_date || !item.last_arrival_date)) {
    throw new ApiError("当前服务未提供按申请分页的待审数据，请更新采购接口。", 502)
  }
  return { ...data, items: data.items.map((row): ReadonlyStockingDemand => ({
    ...row, legacy: true, source: "stocking_request", status: "pending", can_review: false,
  })) }
}

export async function listPendingDemands(page: number, pageSize: number, signal: AbortSignal, filters: DemandFilters = {}) {
  const result = await request<PageData<PendingDemand> & { scope?: string }>(
    `/purchase-requests/pending${qs({ page, page_size: pageSize, ...filters, scope: "request" })}`, { signal },
  )
  const mismatch = new ApiError("待审申请或明细与当前查询不一致，请刷新待审列表。", 502)
  if (!Array.isArray(result?.items) || result.page !== page || result.page_size !== pageSize ||
      !Number.isSafeInteger(result.total) || result.total < 0 ||
      result.items.length !== Math.max(0, Math.min(pageSize, result.total - (page - 1) * pageSize))) throw mismatch
  if (result.scope == null && !filters.status && filters.source !== "manual" && result.items.every(item =>
    item && typeof item === "object" && !("scope" in item) && item.source === "stocking_request" && Object.keys(item).length === 10 &&
    validDemand(item) && belongsToList("pending", item))) {
    if (!result.total) return result
    return legacyPendingPage(page, pageSize, signal, filters)
  }
  const keys = new Set<string>()
  if (result.scope !== "request") throw mismatch
  for (const item of result.items) {
    if (!item || typeof item !== "object" || "legacy" in item || (filters.source && item.source !== filters.source)) throw mismatch
    const whole = "scope" in item
    if (whole ? !validPendingRequest(item) : item.source !== "manual" || !validDemand(item) || !belongsToList("pending", item)) throw mismatch
    const key = whole ? item.request_id : `${item.request_id}:${item.line_no}`
    if (keys.has(key)) throw mismatch
    keys.add(key)
  }
  const items = await Promise.all(result.items.map(async item => {
    if (!("scope" in item) || item.status !== "pending" || !isInitialReviewLocked(item)) return item
    try {
      const progressSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)])
      const progress = await getStockingProgress(item, progressSignal)
      return { ...item, workflowStatus: progress.request_id === item.request_id ? progress.status : null }
    } catch (error) {
      if ((signal.aborted && signal.reason?.name !== "TimeoutError") || (error instanceof ApiError && error.status === 401)) throw error
      return { ...item, workflowStatus: null }
    }
  }))
  return { ...result, items }
}

export function listReviewedDemands(view: "reviews" | "orders", page: number, pageSize: number, signal: AbortSignal, filters: DemandFilters) {
  return demandPage<ReviewedDemand>(view, page, pageSize, signal, filters)
}

export const PURCHASE_EXCEL_ACCEPT = ".xlsx"
export const PURCHASE_ATTACHMENT_ACCEPT = `${PURCHASE_EXCEL_ACCEPT},.png,.jpg,.jpeg,.pdf`
export const PURCHASE_FILE_BYTES = 10 * 1024 * 1024
const PURCHASE_TEMPLATE_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

export async function getPurchaseTemplate(signal: AbortSignal) {
  const response = await fetchResponse(`${BASE}/purchase-requests/template`, {
    signal, headers: { Accept: PURCHASE_TEMPLATE_TYPE },
  })
  const file = await response.blob()
  if (!file.size || file.type.split(";")[0] !== PURCHASE_TEMPLATE_TYPE) {
    throw new ApiError("未取得有效的采购需求模板，请重新下载。", 502)
  }
  return file
}

// 旧版未决记录可能来自 .xls。仍允许核对原回执，新上传单独校验当前格式和上限。
export function validPurchaseWorkbookRecord(file: PurchaseWorkbook) {
  return typeof file?.name === "string" && /\.xlsx?$/i.test(file.name) && Number.isSafeInteger(file.size) && file.size > 0
}

export function validPurchaseWorkbook(file: PurchaseWorkbook) {
  return validPurchaseWorkbookRecord(file) && /\.xlsx$/i.test(file.name) && file.size <= PURCHASE_FILE_BYTES
}

export function purchaseAttachmentError(files: File[]) {
  if (files.length > 10) return "每次最多上传 10 个附件，请分批上传。"
  if (files.some(file => !/\.(xlsx|png|jpe?g|pdf)$/i.test(file.name))) return "附件仅支持 .xlsx、PNG、JPEG 和 PDF。"
  if (files.some(file => file.size > PURCHASE_FILE_BYTES)) return "单个文件不能超过 10 MiB。"
  if (files.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) return "附件合计超过 20 MiB，请分批上传。"
  return ""
}

function validPurchaseFields(fields: PurchaseField[]) {
  return Array.isArray(fields) && fields.every(field => typeof field?.label === "string" && !!field.label.trim() &&
    (field.value === null || typeof field.value === "string" || Number.isFinite(field.value)))
}

export function matchesPurchaseWorkbook(result: PurchaseCreateReceipt, upload: PurchaseUpload) {
  return result.request_id === upload.request_id && result.file?.name === upload.file.name && result.file.size === upload.file.size &&
    (!upload.size_breakdown_required || result.status !== "created" ||
      (result.line_details !== undefined && validSizeDetails(result.line_details, result.line_count)))
}

export async function uploadPurchaseWorkbook(upload: PurchaseUpload, file: File, signal: AbortSignal) {
  if (upload.size_breakdown_required !== true || !IDENTITY_UUID.test(upload.request_id) ||
      !upload.expected_applicant_open_id || !validPurchaseWorkbook(file) ||
      file.name !== upload.file.name || file.size !== upload.file.size) throw new ApiError("请选择本次需求的 Excel 文件。", 400)
  const body = new FormData()
  body.set("request_id", upload.request_id)
  body.set("expected_applicant_open_id", upload.expected_applicant_open_id)
  body.set("files", file)
  const result = await request<PurchaseCreateReceipt>("/purchase-requests", { method: "POST", headers: {}, body, signal })
  if (result?.kind !== "create" || !validReceipt(result, upload.request_id) || !matchesPurchaseWorkbook(result, upload)) {
    throw new ApiError("上传回执与本次文件不一致，请先核对上传结果。", 502)
  }
  return result
}

type PurchaseReceipt = PurchaseCreateReceipt | ReviewReceipt | PurchaseActionReceipt

function validReceipt(result: PurchaseReceipt, requestId: string) {
  if (result?.request_id !== requestId) return false
  if (result.kind === "create") {
    if (!isStockingTime(result.submitted_at) || !Number.isSafeInteger(result.line_count)) return false
    if (result.next_stage !== undefined && (result.next_stage !== "confirming" || result.status !== "created")) return false
    if (result.line_details !== undefined && (result.status !== "created" || !validSizeDetails(result.line_details, result.line_count))) return false
    if (result.status === undefined) return !("file" in result) && !("fields" in result) && result.line_count > 0
    return validPurchaseWorkbookRecord(result.file) && validPurchaseFields(result.fields) &&
      (result.status === "uploaded" ? result.line_count === 0 : result.status === "created" && result.line_count > 0)
  }
  if ("scope" in result) {
    if (result.scope !== "request" || result.kind !== "submission" || "item" in result || !Array.isArray(result.items) ||
        !result.items.length || result.items.length > 200) return false
    if (result.line_details !== undefined && (result.action !== "submit" || !validSizeDetails(result.line_details, result.items.length) ||
        !result.line_details.every((row, i) => row.line_no === result.items[i]?.line_no && row.goods_no === result.items[i].goods_no &&
          row.quantity === result.items[i].quantity))) return false
    const first = result.items[0]
    return result.items.every((item, index) => validDemand(item) && item.source === "stocking_request" &&
      item.request_id === first.request_id && item.applicant_open_id === first.applicant_open_id &&
      sameStockingTime(item.submitted_at, first.submitted_at) && item.can_review === false &&
      item.line_no > (index ? result.items[index - 1].line_no : 0) &&
      (result.action === "submit" ? validConfirmation(item) && item.status === "confirming" && first.status === "confirming" &&
        item.forwarded_by === first.forwarded_by && sameStockingTime(item.forwarded_at, first.forwarded_at)
        : result.action === "reject" && item.status === "rejected" && notForwarded(item) && first.status === "rejected" &&
          item.reviewer_name === first.reviewer_name && sameStockingTime(item.reviewed_at, first.reviewed_at)))
  }
  if ("items" in result || "line_details" in result) return false
  if (!validDemand(result.item)) return false
  switch (result.kind) {
    case "review": return notForwarded(result.item) && (result.item.status === "approved" || result.item.status === "rejected")
    case "submission": return result.action === "submit"
      ? result.item.status === "confirming" && validConfirmation(result.item) && isStockingTime(result.item.forwarded_at)
      : result.action === "reject" && result.item.status === "rejected" && notForwarded(result.item)
    case "confirmation": return (result.item.status === "approved" || result.item.status === "rejected") &&
      (result.action === "submit" || result.action === "reject") && validConfirmation(result.item) &&
      result.item.confirmation_action === result.action
    default: return false
  }
}

export function matchesPurchaseAction(result: PurchaseActionReceipt, body: PurchaseAction) {
  if ("scope" in body || "scope" in result) {
    return "scope" in body && "scope" in result && body.scope === "request" && result.scope === "request" &&
      result.kind === "submission" && result.request_id === body.request_id && result.action === body.action &&
      validSubmissionTargets(body, true) && result.items.length === body.targets.length &&
      (result.line_details === undefined ? !body.targets[0].size_breakdown :
        result.line_details.length === body.targets.length && result.line_details.every((row, i) =>
          row.line_no === body.targets[i].line_no && sameBreakdown(row.size_breakdown, body.targets[i].size_breakdown ?? []))) &&
      result.items.every((item, index) =>
        item.request_id === body.source_request_id && item.line_no === body.targets[index].line_no &&
        Number.isSafeInteger(item.revision) && Number(item.revision) > body.targets[index].expected_revision &&
        (item.status === "confirming" ? item.forward_note : item.review_note) === body.review_note)
  }
  const { item } = result
  if (result.request_id !== body.request_id || result.action !== body.action || item.request_id !== body.source_request_id ||
      item.line_no !== body.line_no || !Number.isSafeInteger(item.revision) || Number(item.revision) <= body.expected_revision) return false
  if ("approved_quantity" in body) {
    return result.kind === "confirmation" && result.item.confirmation_note === body.review_note &&
      (result.item.status === "rejected" || (item.approved_quantity === body.approved_quantity &&
        item.approved_arrival_date === body.approved_arrival_date))
  }
  return result.kind === "submission" && (result.action === "submit" ? result.item.forward_note : result.item.review_note) === body.review_note
}

export async function submitPurchaseAction(body: PurchaseAction, signal: AbortSignal) {
  if (!("approved_quantity" in body) && (!("scope" in body) || !validSubmissionTargets(body))) {
    throw new ApiError("请核对整份申请的逐行配码后再提交。", 400)
  }
  const path = "approved_quantity" in body ? "confirmations" : "submissions"
  const result = await request<PurchaseActionReceipt>(`/purchase-requests/${path}`, { method: "POST", body: JSON.stringify(body), signal })
  if (!validReceipt(result, body.request_id) || !matchesPurchaseAction(result, body)) {
    throw new ApiError("无法核实采购操作回执，请先查询原结果。", 502)
  }
  return result
}

export async function readPurchaseRequest(requestId: string, signal: AbortSignal) {
  const result = await request<PurchaseReceipt>(`/purchase-requests/requests/${encodeURIComponent(requestId)}`, { signal })
  if (!validReceipt(result, requestId)) throw new ApiError("返回的采购回执与原请求不匹配。", 502)
  return result
}

// 只有本人回执查询明确返回业务 404 才表示暂未找到，网关和其他接口的 404 不能解锁。
export async function lookupPurchaseReceipt(requestId: string) {
  try {
    return await readPurchaseRequest(requestId, AbortSignal.timeout(15000))
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 &&
        (reason.payload as { code?: string } | undefined)?.code === "purchase_request_not_found") return null
    throw reason
  }
}

export type StockingRequestBody = {
  request_id: string
  expected_applicant_open_id: string
  channel: string
  category: string
  description: string
  lines: { goods_no: string; quantity: number; expected_arrival_date: string }[]
}

export type StockingReceipt = { request_id: string; submitted_at: string; line_count: number }

export type StockingSubmissionKey = { applicant_open_id: string; submitted_at: string }
type StockingSubmission = StockingSubmissionKey & {
  applicant_name: string; channel: string; category: string
  request_id?: string; status?: DemandStatus; reviewer_name?: string | null
}

export type StockingProgressEvent = {
  action: string
  occurred_at: string
  actor_name: string
  actor_open_id?: string | null
  actor_avatar_url?: string | null
  scope?: "request"
  line_nos?: number[]
  line_no?: number | null
  goods_no?: string | null
  note?: string | null
  demand_no?: string | null
  stage?: "submission" | "confirmation" | "review"
  result?: DemandDecision
}

export type StockingProgress = StockingSubmissionKey & {
  request_id?: string
  status: DemandStatus
  events: StockingProgressEvent[]
}

function stockingQuery({ applicant_open_id, submitted_at }: StockingSubmissionKey) {
  if (typeof applicant_open_id !== "string" || !applicant_open_id.trim() || applicant_open_id.length > 64 || !isStockingTime(submitted_at)) {
    throw new ApiError("申请人或提交时间无效，请从清单重新选择。", 400)
  }
  return qs({ applicant_open_id, submitted_at })
}

export async function getStockingProgress(key: StockingSubmissionKey, signal: AbortSignal) {
  const result = await request<StockingProgress>(`/stocking-requests/progress${stockingQuery(key)}`, { signal })
  if (result?.applicant_open_id !== key.applicant_open_id || !sameStockingTime(result.submitted_at, key.submitted_at) ||
      !["pending", "confirming", "approved", "rejected", "partial", "mixed"].includes(result.status) || !Array.isArray(result.events) ||
      !result.events.every(validProgressEvent)) {
    throw new ApiError("申请进度与所选记录不一致，请重新读取。", 502)
  }
  return result
}

export type StockingSummary = StockingSubmission & {
  applicant_avatar_url?: string | null
  goods_no: string
  line_count: number
  total_quantity: number
  first_arrival_date: string
  last_arrival_date: string
}

type PurchaseSizeRow = {
  size: string
  ratio?: string | number | null
  quantity?: number | null
}

export type StockingDetail = StockingSubmission & {
  description: string
  lines: (StockingRequestBody["lines"][number] & {
    line_no: number
    style_no?: string | null
    size_breakdown?: PurchaseSizeRow[] | null
    confirmation_fields?: PurchaseField[] | null
    status?: "pending" | "confirming" | DemandDecision
    forwarded_at?: string | null
    forwarded_by?: string | null
    forward_note?: string | null
    confirmation_action?: PurchaseAction["action"] | null
    confirmation_note?: string | null
    simulated?: boolean
    reviewer_name?: string | null
    reviewed_at?: string | null
    review_note?: string | null
    demand_no?: string | null
    approved_quantity?: number | null
    approved_arrival_date?: string | null
    estimated_cost?: string | null
    inventory_quantity?: number | string | null
    warehouse_inventory_quantity?: number | string | null
    in_transit_inventory_quantity?: number | string | null
    sales_3d?: number | string | null
    sales_7d?: number | string | null
    sales_15d?: number | string | null
    sales_30d?: number | string | null
  })[]
}

export type StockingRequestFilters = {
  goods_no?: string
  channel?: string
  category?: string
  applicant_name?: string
}

export async function listStockingRequests(page: number, pageSize: number, filters: StockingRequestFilters, signal: AbortSignal) {
  const result = await request<PageData<StockingSummary> & { applied_filters?: StockingRequestFilters }>(
    `/stocking-requests${qs({ page, page_size: pageSize, ...filters })}`, { signal },
  )
  if (!Array.isArray(result?.items) || result.page !== page || result.page_size !== pageSize ||
      !Number.isSafeInteger(result.total) || result.total < result.items.length || result.items.length > pageSize ||
      result.items.some(item => !isStockingTime(item?.submitted_at))) {
    throw new ApiError("备货申请的分页数据异常，请重新加载。", 502)
  }
  const applied = result.applied_filters
  if (Object.values(filters).some(Boolean) &&
      (!applied || applied.goods_no !== filters.goods_no || applied.channel !== filters.channel ||
       applied.category !== filters.category || applied.applicant_name !== filters.applicant_name)) {
    throw new ApiError("当前后端尚未确认筛选条件，清空条件可查看全部申请。", 502)
  }
  return result
}

export type StockingDetailKey = StockingSubmissionKey & { request_id?: string }

export async function getStockingDetail(key: StockingDetailKey, signal: AbortSignal) {
  // 旧链接仅有申请人和完整提交时间。新链接额外核对编号，不改变后端的查询参数。
  if (key.request_id !== undefined && (typeof key.request_id !== "string" || !IDENTITY_UUID.test(key.request_id))) {
    throw new ApiError("申请编号无效，请返回清单重新选择。", 400)
  }
  const detail = await request<StockingDetail>(`/stocking-requests/detail${stockingQuery(key)}`, { signal })
  if (key.request_id !== undefined && detail?.request_id !== key.request_id) {
    throw new ApiError("申请编号与所选记录不一致，请返回清单重新选择。", 409)
  }
  if (detail?.applicant_open_id !== key.applicant_open_id || !sameStockingTime(detail.submitted_at, key.submitted_at) ||
      (detail.request_id != null && (typeof detail.request_id !== "string" || !IDENTITY_UUID.test(detail.request_id))) ||
      !Array.isArray(detail.lines) || !detail.lines.length ||
      detail.lines.some(line => !Number.isSafeInteger(line?.line_no) || line.line_no < 1) ||
      new Set(detail.lines.map(line => line.line_no)).size !== detail.lines.length) {
    throw new ApiError("申请明细与所选记录不一致，请刷新重试。", 502)
  }
  return detail
}

export async function getStockingTrace(summary: StockingSummary, signal: AbortSignal) {
  const [detail, progress] = await Promise.all([getStockingDetail(summary, signal), getStockingProgress(summary, signal)])
  const trace = assembleStockingTrace(summary, detail, progress)
  if (!trace) throw new ApiError("申请明细与审批记录不一致，请重新读取进度。", 409)
  return trace
}

export type PurchaseDetailKey = Pick<PendingPurchaseRequest, "request_id" | "line_no" | "source"> & Partial<StockingSubmissionKey>
export type PurchaseDetail = Pick<PendingPurchaseRequest, "request_id" | "source"> &
  Pick<StockingDetail, "channel" | "category" | "description" | "applicant_name" | "applicant_open_id" | "submitted_at"> &
  StockingDetail["lines"][number] & { can_confirm?: boolean; revision?: number }

type PurchaseIdentity = Pick<PurchaseDetailKey, "request_id" | "line_no">
function purchaseLineQuery({ request_id, line_no }: PurchaseIdentity) {
  if (typeof request_id !== "string" || !IDENTITY_UUID.test(request_id) || !Number.isSafeInteger(line_no) || line_no < 1 || line_no > 200) {
    throw new ApiError("需求明细编号无效，请从采购需求重新选择。", 400)
  }
  return qs({ request_id, line_no })
}

export async function getPurchaseDetail(key: PurchaseDetailKey, signal: AbortSignal): Promise<PurchaseDetail> {
  const query = purchaseLineQuery(key)
  let detail: PurchaseDetail
  if (key.source === "stocking_request" && key.applicant_open_id && key.submitted_at) {
    // Existing stocking detail is session-protected and keyed by the original timestamp, including microseconds.
    const data = await getStockingDetail({ request_id: key.request_id, applicant_open_id: key.applicant_open_id, submitted_at: key.submitted_at }, signal)
    const line = data.lines.find(row => row.line_no === key.line_no)
    if (!line) {
      throw new ApiError("原申请与采购需求明细不匹配，请返回列表重新选择。", 409)
    }
    detail = { ...line, request_id: key.request_id, source: key.source,
      applicant_open_id: data.applicant_open_id, applicant_name: data.applicant_name, submitted_at: data.submitted_at,
      channel: data.channel, category: data.category, description: data.description }
  } else if (key.source === "manual") {
    detail = await request<PurchaseDetail>(`/purchase-requests/detail${query}`, { signal })
  } else {
    throw new ApiError("采购需求来源信息不完整。", 400)
  }
  if (detail?.request_id !== key.request_id || detail.line_no !== key.line_no || detail.source !== key.source ||
      !isStockingTime(detail.submitted_at) || typeof detail.applicant_open_id !== "string" || !detail.applicant_open_id.trim() ||
      typeof detail.applicant_name !== "string" || typeof detail.goods_no !== "string" || !detail.goods_no.trim() ||
      !Number.isSafeInteger(detail.quantity) || detail.quantity <= 0 || typeof detail.expected_arrival_date !== "string" ||
      !isStockingTime(`${detail.expected_arrival_date}T00:00:00Z`) ||
      (detail.status != null && !["pending", "confirming", "approved", "rejected"].includes(detail.status))) {
    throw new ApiError("采购需求与所选明细不匹配，请返回列表重新选择。", 502)
  }
  return detail
}

export async function getPurchaseConfirmationDetail(line: ConfirmationLine | ReviewedDemand, signal: AbortSignal) {
  const detail = await getPurchaseDetail(line, signal)
  if (detail.applicant_open_id !== line.applicant_open_id || !sameStockingTime(detail.submitted_at, line.submitted_at) ||
      detail.goods_no !== line.goods_no || detail.quantity !== line.quantity ||
      detail.expected_arrival_date !== line.expected_arrival_date || (detail.status != null && detail.status !== line.status)) {
    throw new ApiError("商品资料与所选采购确认明细不一致，请刷新列表后重新查看。", 409)
  }
  const { style_no, size_breakdown, confirmation_fields } = detail
  if ([detail.inventory_quantity, detail.sales_7d, detail.sales_30d].some(value =>
    value != null && typeof value !== "string" && !Number.isFinite(value))) {
    throw new ApiError("库存或销量格式异常，请重新读取。", 502)
  }
  if ((style_no != null && typeof style_no !== "string") ||
      (size_breakdown != null && (!Array.isArray(size_breakdown) || !size_breakdown.every(validPurchaseSize))) ||
      (confirmation_fields != null && !validPurchaseFields(confirmation_fields))) {
    throw new ApiError("款号或配码资料格式异常，请重新读取。", 502)
  }
  // 旧资料可能只有文字比例或缺少双数。完整配码按原申请量核对，终审调减不改变申请配码。
  if (size_breakdown?.length && size_breakdown.every((row): row is SizeDetail["size_breakdown"][number] =>
    typeof row.quantity === "number" && typeof row.ratio === "number") && !validBreakdown(size_breakdown, line.quantity, true)) {
    throw new ApiError("配码与原申请的数量或比例不一致，请核对后重新读取。", 502)
  }
  return detail
}

// 商品新增详情会重新计算办理权限。详情可以收紧列表授权，不能代替列表授权。
export function purchaseConfirmationBlockReason(line: AwaitingConfirmation, detail: PurchaseDetail): string | null {
  if (line.can_confirm !== true || (detail.can_confirm !== undefined && detail.can_confirm !== true)) {
    return "当前账号已无法办理这条采购确认，请刷新列表后重新查看。"
  }
  if (!Number.isSafeInteger(line.revision) || line.revision < 1 ||
      (detail.revision !== undefined && detail.revision !== line.revision)) {
    return "这条采购需求的版本已变化，请刷新列表后重新查看。"
  }
  return null
}

function validPurchaseSize(row: PurchaseSizeRow) {
  return typeof row?.size === "string" && !!row.size.trim() &&
    (row.ratio == null || typeof row.ratio === "string" || Number.isFinite(row.ratio)) &&
    (row.quantity == null || (Number.isSafeInteger(row.quantity) && row.quantity >= 0))
}

export type ReviewAttachment = { id: string; name: string; size: number; upload_id: string }
export type ReviewPanel = (PurchaseIdentity | { scope: "request"; request_id: string; targets: RequestTarget[] }) & {
  revision: number
  fields: PurchaseField[]
  attachments: ReviewAttachment[]
  can_upload: boolean
  can_submit?: boolean
  size_breakdown_required?: boolean
  temporary?: boolean
  max_upload_bytes?: number
}

function reviewQuery(line: PendingDemand) {
  if (!("scope" in line)) return purchaseLineQuery(line)
  if (!validPendingRequest(line)) throw new ApiError("待审申请信息无效，请从采购需求重新选择。", 400)
  return qs({ scope: line.scope, request_id: line.request_id })
}

function checkReviewPanel(data: ReviewPanel, line: PendingDemand, mismatchStatus = 409) {
  if (data?.request_id !== line.request_id || data.revision !== line.revision ||
      ("scope" in line ? !("scope" in data) || data.scope !== "request" || "line_no" in data || !matchesTargets(line, data.targets)
        : "scope" in data || "targets" in data || data.line_no !== line.line_no) ||
      !Number.isSafeInteger(data.revision) || data.revision < 1 || !validPurchaseFields(data.fields) ||
      !Array.isArray(data.attachments) || typeof data.can_upload !== "boolean" ||
      (data.can_submit !== undefined && typeof data.can_submit !== "boolean") ||
      (data.size_breakdown_required !== undefined && typeof data.size_breakdown_required !== "boolean") ||
      (data.temporary !== undefined && typeof data.temporary !== "boolean") ||
      (data.max_upload_bytes !== undefined && (!Number.isSafeInteger(data.max_upload_bytes) || data.max_upload_bytes < 1)) ||
      data.attachments.some(file => typeof file?.id !== "string" || !file.id.trim() ||
        typeof file.name !== "string" || !file.name.trim() || typeof file.upload_id !== "string" ||
        !IDENTITY_UUID.test(file.upload_id) || !Number.isSafeInteger(file.size) || file.size < 1) ||
      new Set(data.attachments.map(file => file.id)).size !== data.attachments.length) {
    throw new ApiError("审核内容与所选需求不一致，请刷新待审列表。", mismatchStatus)
  }
  return data
}

export async function getReviewPanel(line: PendingDemand, signal: AbortSignal) {
  const data = await request<ReviewPanel>(`/purchase-requests/review-panel${reviewQuery(line)}`, { signal })
  return checkReviewPanel(data, line)
}

export async function uploadReviewAttachments(line: PendingDemand, panel: ReviewPanel, files: File[], uploadId: string,
  reviewer: string, signal: AbortSignal) {
  if (!checkReviewPanel(panel, line).can_upload || ("scope" in line ? !canStartPurchaseReview(line) : line.can_review !== true) || !reviewer || !IDENTITY_UUID.test(uploadId) || !files.length) {
    throw new ApiError("当前需求暂不能上传附件。", 403)
  }
  const error = purchaseAttachmentError(files)
  if (error) throw new ApiError(error, 400)
  const body = new FormData()
  body.set("expected_revision", String(panel.revision))
  body.set("expected_reviewer_open_id", reviewer)
  body.set("upload_id", uploadId)
  for (const file of files) body.append("files", file)
  const data = await request<ReviewPanel>(`/purchase-requests/attachments${reviewQuery(line)}`, {
    method: "POST", headers: {}, body, signal,
  })
  // An invalid success response may follow a completed write. Reconcile it by upload ID before retrying.
  const received = checkReviewPanel(data, line, 502).attachments.filter(file => file.upload_id === uploadId)
  if (received.length !== files.length || received.some((file, i) => file.name !== files[i].name || file.size !== files[i].size)) {
    throw new ApiError("附件回执不完整，请先核对已上传的文件。", 502)
  }
  return data
}

export function submitStockingRequest(body: StockingRequestBody, signal: AbortSignal) {
  return request<StockingReceipt>("/stocking-requests", { method: "POST", body: JSON.stringify(body), signal })
}

export function readStockingRequest(requestId: string, signal: AbortSignal) {
  return request<StockingReceipt>(`/stocking-requests/requests/${encodeURIComponent(requestId)}`, { signal })
}

export async function searchSuppliers(query: string, pageSize: number, signal: AbortSignal) {
  const data = await request<SupplierOptionsPage>(`/suppliers${qs({ q: query || undefined, page: 1, page_size: pageSize })}`, { signal })
  if (!Array.isArray(data?.items) || !isMaterialsRevision(data.total) || data.page !== 1 || data.page_size !== pageSize ||
      data.items.some((row) => typeof row?.id !== "string" || !row.id || typeof row.name !== "string" || !row.name)) {
    throw new ApiError("供应商选项不完整，请刷新后重试。", 502)
  }
  return data
}

function materialsPath(id: string) {
  return `/materials-collection/${encodeURIComponent(id)}`
}

function validMaterialsItem(row: MaterialsItem) {
  return typeof row?.permanent_style_id === "string" && IDENTITY_UUID.test(row.permanent_style_id) &&
    (row.style_no === null || typeof row.style_no === "string") &&
    (row.status === "pending" || row.status === "completed") && isMaterialsRevision(row.revision) &&
    typeof row.can_submit === "boolean"
}

export async function listMaterialsCollection(query: MaterialsQuery, signal: AbortSignal) {
  const data = await request<MaterialsPage>(`/materials-collection${qs({ ...query })}`, { signal })
  if (!Array.isArray(data?.items) || !isMaterialsRevision(data.total) || data.page !== query.page ||
      data.page_size !== query.page_size || data.items.some((item) => !validMaterialsItem(item) ||
        (query.status !== "all" && item.status !== query.status) ||
        (query.permanent_style_id && item.permanent_style_id !== query.permanent_style_id) ||
        (query.style_no && item.style_no !== query.style_no)) ||
      new Set(data.items.map((item) => item.permanent_style_id)).size !== data.items.length) {
    throw new ApiError("资料收集清单不完整，请刷新后重试。", 502)
  }
  return data
}

export async function getMaterialsCollection(id: string, signal: AbortSignal) {
  const data = await request<MaterialsItem>(materialsPath(id), { signal })
  if (!validMaterialsItem(data) || data.permanent_style_id !== id) {
    throw new ApiError("资料收集详情与当前款不一致，请刷新后重试。", 502)
  }
  return data
}

export function listMaterialsCorrections(id: string, page: number, signal: AbortSignal) {
  return request<PageData<MaterialsCorrection>>(
    `${materialsPath(id)}/corrections${qs({ page, page_size: MATERIALS_CORRECTIONS_PAGE_SIZE })}`, { signal },
  )
}

export async function getMaterialsAttributes(signal: AbortSignal) {
  const data = await request<MaterialsAttributes>("/materials-collection/attributes", { signal })
  if (typeof data?.brand_scope !== "string" || !data.brand_scope || !data.fields || typeof data.fields !== "object" ||
      Array.isArray(data.fields) || Object.values(data.fields).some((entry) => typeof entry?.label !== "string" ||
        !Array.isArray(entry.options) || entry.options.some((option) => !isMaterialsRevision(option?.id) ||
          typeof option.value !== "string" || !option.value))) {
    throw new ApiError("材质字典返回不完整，请重新读取。", 502)
  }
  return data
}

function materialsFileForm(file: File, revision: number) {
  const body = new FormData()
  body.set("file", file)
  body.set("expected_revision", String(revision))
  return body
}

export async function previewMaterialsCollection(id: string, file: File, revision: number, signal: AbortSignal) {
  const data = await request<MaterialsPreview>(`${materialsPath(id)}/preview`, {
    method: "POST", headers: {}, body: materialsFileForm(file, revision), signal,
  })
  if (data?.permanent_style_id !== id || data.revision !== revision ||
      typeof data.filename !== "string" || !MATERIALS_SHA.test(data.sha256) ||
      typeof data.preview_token !== "string" || !/^[0-9]{1,12}\.[a-f0-9]{64}$/.test(data.preview_token) ||
      (data.stated_uuid != null && data.stated_uuid !== id) ||
      !Array.isArray(data.variants) || data.variants.length === 0 || data.variants.length !== data.variant_count ||
      data.variants.some((row) => !row || !isMaterialsRevision(row.row_number) || row.row_number === 0) ||
      new Set(data.variants.map((row) => row.row_number)).size !== data.variants.length ||
      (data.matched_factory_no != null && typeof data.matched_factory_no !== "string") ||
      (data.issues !== undefined && (!Array.isArray(data.issues) || !data.issues.every(isMaterialsIssue))) ||
      !Array.isArray(data.warnings) || data.warnings.some((warning) => typeof warning !== "string")) {
    throw new ApiError("预览结果与当前款或文件不一致，请重新预览。", 502)
  }
  // 旧服务仍可预览原表；只有新校验接口明确通过时才可提交。
  return { ...data, issues: data.issues ?? [], dictionary_available: data.dictionary_available === true }
}

export async function validateMaterialsCollection(
  id: string, input: MaterialsValidationBody & { source?: "manual" | "workbook" }, signal: AbortSignal,
) {
  const data = await request<MaterialsValidation>(`${materialsPath(id)}/validate`, {
    method: "POST", body: JSON.stringify(input), signal,
  })
  if (!Array.isArray(data?.issues) || !data.issues.every(isMaterialsIssue) ||
      typeof data.dictionary_available !== "boolean" || typeof data.can_submit !== "boolean" ||
      typeof data.style_no !== "string" || data.style_no.toUpperCase() !== input.style_no.toUpperCase() ||
      (data.collection_source !== "manual" && data.collection_source !== "workbook") ||
      (data.sha256 !== null && (typeof data.sha256 !== "string" || !MATERIALS_SHA.test(data.sha256))) ||
      (data.can_submit && (!data.dictionary_available || data.issues.length !== 0))) {
    throw new ApiError("资料校验结果不完整，请重新检查。", 502)
  }
  return data
}

export function submitMaterialsCollection(
  id: string, file: File, preview: MaterialsPreview, requestId: string,
  changes: { edits: VariantEdits[]; remark: string; factory_no?: string; style_no: string; correction_reason?: string },
  signal: AbortSignal,
) {
  const body = materialsFileForm(file, preview.revision)
  body.set("sha256", preview.sha256)
  body.set("preview_token", preview.preview_token)
  body.set("request_id", requestId)
  body.set("style_no", changes.style_no)
  if (changes.correction_reason) body.set("correction_reason", changes.correction_reason)
  if (changes.edits.length) body.set("edits", JSON.stringify(changes.edits))
  if (changes.remark) body.set("remark", changes.remark)
  if (changes.factory_no !== undefined) body.set("factory_no", changes.factory_no)
  return request<MaterialsResult>(`${materialsPath(id)}/submit`, { method: "POST", headers: {}, body, signal })
}

export function submitManualMaterialsCollection(
  id: string, input: MaterialsValidationBody & { request_id: string; sha256: string }, signal: AbortSignal,
) {
  return request<MaterialsResult>(`${materialsPath(id)}/submit-manual`, {
    method: "POST", body: JSON.stringify(input), signal,
  })
}

export function changeMaterialsFactory(id: string, input: FactoryChangeInput, signal: AbortSignal) {
  return request<FactoryChangeResult>(`${materialsPath(id)}/factory`, {
    method: "POST", body: JSON.stringify(input), signal,
  })
}

export function getMaterialsFactoryRequest(requestId: string, signal: AbortSignal) {
  return request<FactoryChangeRequest>(`/materials-collection/requests/${encodeURIComponent(requestId)}`, { signal })
}

export function getMaterialsRequest(requestId: string, signal: AbortSignal) {
  return request<MaterialsRequest>(`/materials-collection/requests/${encodeURIComponent(requestId)}`, { signal })
}

export async function listReviewConclusions(query: ReviewConclusionQuery, signal: AbortSignal) {
  const result = await request<ReviewConclusionPage>(`/review-conclusions${qs({ ...query })}`, { signal })
  if (!Array.isArray(result?.items) || !Number.isInteger(result.total) ||
      result.page !== query.page || result.page_size !== query.page_size ||
      result.review_status !== (query.review_status ?? null)) {
    throw new ApiError("审版清单返回不完整，请刷新重试", 502)
  }
  return result
}

export async function getReviewConclusion(id: string, signal: AbortSignal) {
  const result = await request<ReviewConclusionDetail>(`/review-conclusions/${encodeURIComponent(id)}`, { signal })
  if (result?.permanent_style_id !== id || !result.materials || !result.conclusion ||
      !result.product_data || !Array.isArray(result.sources) ||
      !Array.isArray(result.buyer_sources) || !Array.isArray(result.history)) {
    throw new ApiError("审版详情与当前商品不一致或不完整，请刷新重试", 502)
  }
  return result
}

export function submitReviewConclusion(id: string, body: ReviewDecisionBody, signal: AbortSignal) {
  return request<ReviewDecisionResult>(`/review-conclusions/${encodeURIComponent(id)}/decision`, {
    method: "POST", body: JSON.stringify(body), signal,
  })
}

export function getReviewRequestResult(requestId: string, signal: AbortSignal) {
  return request<ReviewRequestResult>(`/review-conclusions/requests/${encodeURIComponent(requestId)}`, { signal })
}

export function approveWorkflowTask(entry: PendingTaskApproval, signal: AbortSignal) {
  if (getApprovalNode(entry.nodeNo).capability === "task_approval") {
    return request<TaskApprovalResult>(`/tasks/${entry.taskId}/approve`, { method: "POST", body: JSON.stringify(entry.body), signal })
  }
  const identity = encodeURIComponent(entry.body.permanent_style_id)
  return request<TaskApprovalResult>(`/styles/${identity}/workflow/events`, {
    method: "POST", body: JSON.stringify(getTaskApprovalEvent(entry)), signal,
  })
}

export function getWorkflowTaskApproval(requestId: string, signal: AbortSignal) {
  return request<TaskApprovalResult>(`/workflow-requests/${encodeURIComponent(requestId)}`, { signal })
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public detail?: string,
    public payload?: unknown,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return requestAt<T>(`${BASE}${path}`, init)
}

async function requestAt<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetchResponse(path, init)
  const body = (await res.json()) as ApiResponse<T>
  return body.data
}

async function fetchResponse(path: string, init?: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(path, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      ...init,
    })
  } catch (error) {
    if (init?.signal?.aborted) throw error
    // 网络中断和"没有数据"是两回事
    throw new ApiError("网络连接失败，请检查后端是否启动", 0)
  }

  if (!res.ok) {
    let detail: string | undefined
    let payload: unknown
    try {
      const body = (await res.json()) as { detail?: unknown }
      payload = body.detail
      if (typeof payload === "string") detail = payload
      else if (Array.isArray(payload)) {
        detail = payload
          .map((item: { msg?: string }) => item.msg ?? "参数不合法")
          .join("；")
      } else if (payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string") {
        detail = payload.message
      }
    } catch {
      // 响应不是 JSON，保留状态码
    }
    throw new ApiError(
      detail ?? `请求失败（${res.status}）`,
      res.status,
      detail,
      payload,
    )
  }

  return res
}

export async function getCurrentUser(options?: { signal?: AbortSignal }) {
  const user = await request<CurrentUser>("/session", options)
  if (!user.open_id) {
    throw new ApiError("无法核对当前赫德账号，请重新登录后重试", 403)
  }
  return user
}

export function getPickingPreviewAccess(signal: AbortSignal): Promise<{ allowed: boolean; open_id?: string }> {
  return getCurrentUser({ signal }).then(() => ({ allowed: false }))
}

function qs(params: Record<string, unknown>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ""
}

export async function listStyles(
  q: StyleListQuery = {},
  options?: { signal?: AbortSignal },
) {
  const workflow = q.workflow_version ?? 2
  const pageSize = q.page_size ?? 20
  const result = await request<PageData<StyleItem>>(
    `/styles${qs({ ...q, workflow_version: workflow })}`,
    options,
  )
  // 旧服务可能忽略流程参数，不能把混合结果和总数当作当前流程展示。
  const page = q.page ?? 1
  if (!Array.isArray(result?.items) || result.page !== page || result.page_size !== pageSize ||
      !Number.isSafeInteger(result.total) || result.total < 0 ||
      result.items.length !== Math.max(0, Math.min(pageSize, result.total - (page - 1) * pageSize)) ||
      result.items.some(item => item?.workflow_version !== workflow)) {
    throw new ApiError("款式清单与当前流程或分页不一致，请刷新重试。", 502)
  }
  return result
}

export function getStyle(styleNo: string, options?: { signal?: AbortSignal }) {
  return request<StyleDetail>(`/styles/${encodeURIComponent(styleNo)}`, options)
}

export function getStyleTimeline(styleNo: string, options?: { signal?: AbortSignal }) {
  return request<StyleTimelineData>(`/styles/${encodeURIComponent(styleNo)}/timeline`, options)
}

export function listOperationLogs(
  query: OperationLogQuery = {},
  options?: { signal?: AbortSignal },
) {
  return request<OperationLogItem[]>(
    `/operation-logs${qs(query as Record<string, unknown>)}`,
    options,
  )
}

export function listActivityLogs(
  query: ActivityLogQuery,
  options?: { signal?: AbortSignal },
) {
  return request<ActivityLogPage>(
    `/activity-logs${qs(query as Record<string, unknown>)}`,
    options,
  )
}

export function getFlowDefinition(options?: { signal?: AbortSignal }) {
  return request<FlowDefinition>("/flow/definition", options)
}

export function getNotificationSettings(options?: { signal?: AbortSignal }) {
  return request<NotificationSettings>("/notification-settings", options)
}

export function findNotificationStyle(styleNo: string, signal: AbortSignal) {
  return request<NotificationStyle>(`/notification-settings/style${qs({ style_no: styleNo })}`, { signal })
}

export function saveNotificationSettings(
  openId: string,
  revision: number,
  preferences: NotificationPreferences,
  signal: AbortSignal,
) {
  return request<NotificationSettings>("/notification-settings", {
    method: "PUT",
    body: JSON.stringify({ expected_open_id: openId, revision, preferences }),
    signal,
  })
}

export async function getPersonByOpenId(openId: string, signal: AbortSignal) {
  const people = await request<PersonItem[]>(`/persons${qs({ open_id: openId })}`, { signal })
  if (!Array.isArray(people)) {
    throw new ApiError("飞书通讯录返回的数据不完整，请重试", 502)
  }
  return people.find((person) => person?.open_id === openId) ?? null
}

export async function listFlowOwnerContacts(
  query: { q: string; page: number; page_size: number },
  options?: { signal?: AbortSignal },
): Promise<FlowOwnerContactPage> {
  try {
    const data = await request<FlowOwnerContactPage>(
      `/flow/owner-persons${qs(query)}`,
      options,
    )
    if (
      !Array.isArray(data?.items) ||
      data.page !== query.page ||
      data.page_size !== query.page_size ||
      !Number.isSafeInteger(data.total) ||
      data.total < data.items.length ||
      !data.items.every((person) => person.open_id && person.status === 1) ||
      (data.source !== "feishu_directory" && data.source !== "test_directory")
    ) {
      throw new ApiError("飞书通讯录返回的数据不完整，请重试", 502)
    }
    return data
  } catch (cause) {
    if (!(cause instanceof ApiError) || cause.status !== 404 || query.page !== 1)
      throw cause
    // 新旧服务切换期，只在新路由不存在时使用同环境的旧通讯录；不跨库取人。
    const data = await request<PersonItem[]>(`/persons${qs({ q: query.q })}`, options)
    if (!Array.isArray(data))
      throw new ApiError("飞书通讯录返回的数据不完整，请重试", 502)
    const items = data.filter((person) => person.open_id && person.status === 1)
    return {
      items,
      total: items.length,
      page: 1,
      page_size: Math.max(1, items.length),
      source: "current_directory",
    }
  }
}

export function saveNodeOwners(nodeNo: string, openIds: string[]) {
  return request<{
    scope: string
    node: string
    style_no: string | null
    owners: import("./types").FeishuOwner[]
  }>(`/flow/nodes/${encodeURIComponent(nodeNo)}/owners`, {
    method: "POST",
    body: JSON.stringify({ open_ids: openIds }),
  })
}

export function saveStepOwners(
  code: string,
  openIds: string[],
  styleNo?: string,
) {
  const path = styleNo
    ? `/styles/${encodeURIComponent(styleNo)}/steps/${encodeURIComponent(code)}/owners`
    : `/flow/steps/${encodeURIComponent(code)}/owners`
  return request<StepOwnersResult>(path, {
    method: "POST",
    body: JSON.stringify({ open_ids: openIds }),
  })
}

export function moveNode(styleNo: string, body: NodeMoveRequest) {
  return request<{ style_no: string; current_node: string }>(
    `/styles/${encodeURIComponent(styleNo)}/node`,
    { method: "POST", body: JSON.stringify(body) },
  )
}

export function updateStep(styleNo: string, body: StepUpdateRequest) {
  return request<{
    style_no: string
    node: string
    step: string
    status: string
    done_at: string | null
  }>(`/styles/${encodeURIComponent(styleNo)}/step`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function upsertDocument(styleNo: string, body: DocumentUpsertRequest) {
  return request<{ style_no: string; doc_type: string; doc_no: string | null }>(
    `/styles/${encodeURIComponent(styleNo)}/document`,
    { method: "POST", body: JSON.stringify(body) },
  )
}

export function batchMoveNode(body: BatchNodeRequest) {
  return request<BatchWriteResult>("/styles/batch/node", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function batchUpdateStep(body: BatchStepRequest) {
  return request<BatchWriteResult>("/styles/batch/step", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export async function listTasks(
  q: TaskListQuery = {},
  options?: { signal?: AbortSignal },
) {
  if (q.view && q.status) {
    throw new ApiError("任务视图与原始状态不能同时查询", 400)
  }
  const result = await request<TaskPage>(
    `/tasks${qs(q as Record<string, unknown>)}`,
    options,
  )
  if (q.view) {
    // 旧服务会忽略 view；即使空结果，也必须核对服务端实际应用的筛选。
    if (result.view !== q.view) {
      throw new ApiError("待办筛选暂不可用，请更新服务后重试", 502)
    }
    if (
      result.items.some(
        (task) =>
          task.is_actionable !== true ||
          !["进行中", "超期"].includes(task.business_status ?? "") ||
          typeof task.is_overdue !== "boolean" ||
          (task.business_status === "超期") !== task.is_overdue ||
          (task.is_overdue &&
            !(task.overdue_hours != null && task.overdue_hours > 0)) ||
          (q.view === "overdue" && !task.is_overdue),
      )
    ) {
      throw new ApiError("待办状态与查询条件不一致，请刷新重试", 502)
    }
  }
  return result
}

export async function listTaskAssignees(options?: { signal?: AbortSignal }) {
  const people = await request<TaskAssigneeOption[]>("/tasks/assignees", options)
  if (!Array.isArray(people) || people.some((person) => !person?.open_id || !person.name))
    throw new ApiError("待办人员清单暂不可用，请重试", 502)
  return people
}

/** 新待办接口：保留真实任务与步骤关联，不从节点定义猜测历史任务。 */
export async function listTaskSteps(
  q: Omit<TaskListQuery, "view"> & { view?: TaskStepView; node_no?: string; scope?: TaskScope; assignee_open_id?: string } = {},
  options?: { signal?: AbortSignal },
): Promise<TaskStepPage> {
  const result = await request<{
    items: TaskStepRow[]
    total: number
    page: number
    page_size: number
    view: TaskStepView | null
    scope: TaskScope
    assignee_open_id: string | null
    base_from_node_no: string
    node_no?: string | null
    node_counts?: TaskNodeCount[]
  }>(`/tasks/by-step${qs(q as Record<string, unknown>)}`, options)
  if (
    !result ||
    !Array.isArray(result.items) ||
    result.base_from_node_no !== "03" ||
    result.view !== (q.view ?? null) ||
    (result.node_no ?? null) !== (q.node_no ?? null) ||
    result.scope !== (q.scope ?? "mine") ||
    (result.scope === "mine" && !result.assignee_open_id) ||
    (result.scope === "all" && result.assignee_open_id !== null) ||
    (result.scope === "person" && result.assignee_open_id !== q.assignee_open_id)
  )
    throw new ApiError("待办接口或筛选范围不匹配，请更新服务后重试", 502)
  if (
    result.items.some(
      (row) =>
        !["linked", "unlinked", "node_level"].includes(row.link_status) ||
        (row.link_status === "linked" && (!row.step_code || !row.step_name)) ||
        (row.link_status === "unlinked" && (row.step_code || row.step_name)) ||
        (q.view === "review" &&
          (row.is_actionable || row.is_overdue || row.business_status !== "待核对" ||
            row.business?.capability !== "historical" || !row.business.waiting_reason)) ||
        ((q.view === "active" || q.view === "overdue") &&
          (row.is_actionable !== true ||
            !["进行中", "超期"].includes(row.business_status ?? "") ||
            typeof row.is_overdue !== "boolean" ||
            (row.business_status === "超期") !== row.is_overdue ||
            (row.is_overdue &&
              !(row.overdue_hours != null && row.overdue_hours >= 0)) ||
            (q.view === "overdue" && !row.is_overdue))),
    )
  )
    throw new ApiError("待办步骤关联或状态与查询条件不一致，请刷新重试", 502)
  const counts = result.node_counts
  if (counts && (!Array.isArray(counts) ||
    new Set(counts.map((row) => row.node_no)).size !== counts.length ||
    counts.some((row) => !row.node_no || !row.node_name || !Number.isSafeInteger(row.count) || row.count < 0) ||
    (q.node_no ? counts.find((row) => row.node_no === q.node_no)?.count ?? 0 : counts.reduce((total, row) => total + row.count, 0)) !== result.total
  )) throw new ApiError("各环节任务数与清单不一致，请刷新重试", 502)
  return {
    ...result,
    items: result.items.map((row) => ({
      ...row,
      node: row.node_name,
      status: row.task_status,
      role: null,
      hours: null,
    })),
  }
}

export function linkTaskStep(taskId: number, stepCode: string, reason: string) {
  return request<{
    task_id: number
    style_no: string
    node: string
    step_code: string
    step_name: string
    manual: boolean
  }>(`/tasks/${encodeURIComponent(taskId)}/step`, {
    method: "POST",
    body: JSON.stringify({ step_code: stepCode, reason }),
  })
}

/** 精确款号下读取实际任务，允许跨页；不使用候选接口的截断结果判断不存在。 */
export async function readTaskStep(
  taskId: number,
  styleNo: string,
  signal?: AbortSignal,
) {
  let page = 1
  for (;;) {
    const result = await listTaskSteps(
      { style_no: styleNo, page, page_size: 200 },
      { signal },
    )
    const task = result.items.find((item) => item.task_id === taskId)
    if (task) return task
    if (page * 200 >= result.total || result.items.length === 0) return null
    page++
  }
}

export function completeTask(
  taskId: number,
  body: { result: "pass" | "reject"; remark?: string },
) {
  return request<TaskItem>(`/tasks/${taskId}/complete`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

/** 后端 034f6d3：按正式款号精确查询，包含首单、补单和全部颜色。 */
export async function listStylePurchaseOrders(
  styleNo: string,
  page = 1,
  pageSize = 20,
  options?: { signal?: AbortSignal },
) {
  const exactStyleNo = styleNo.trim()
  if (!exactStyleNo) throw new ApiError("缺少款号，无法查询采购单", 400)
  const result = await request<PageData<PurchaseOrderItem>>(
    `/purchase-orders${qs({ style_no: exactStyleNo, page, page_size: pageSize })}`,
    options,
  )
  if (result.items.some((item) => item.style_no !== exactStyleNo))
    throw new ApiError("采购单返回的款号不符，请刷新核对", 502)
  return result
}

/** 登记 QC 清单由后端按独立流程事实筛选和分页。 */
export async function listQcRegistrations(
  query: QcRegistrationQuery = {},
  options?: { signal?: AbortSignal },
) {
  const data = await request<QcRegistrationPage>(
    `/qc-registrations${qs({ ...query })}`,
    options,
  )
  if (
    data?.history_policy !== "independent_v2_facts_only" ||
    data.sort !== (query.sort ?? "procurement_completed_at_asc") ||
    data.page !== (query.page ?? 1) ||
    data.page_size !== (query.page_size ?? 20) ||
    !Number.isInteger(data.total) ||
    data.total < 0 ||
    !Array.isArray(data.items) ||
    data.items.some(
      (item) =>
        !item || (query.registration_status === "assigned"
          ? item.registration?.status !== "passed" : item.is_candidate !== true) ||
        (query.style_no && item.style_no !== query.style_no) ||
        (query.permanent_style_id &&
          item.permanent_style_id !== query.permanent_style_id),
    )
  )
    throw new ApiError("登记 QC 清单返回的数据与查询不一致，请重新加载", 502)
  return data
}

export async function getQcRegistration(
  permanentId: string,
  options?: { signal?: AbortSignal },
) {
  const data = await request<QcRegistrationDetail>(
    `/qc-registrations/${encodeURIComponent(permanentId)}`,
    options,
  )
  if (
    data?.permanent_style_id !== permanentId ||
    !data.style_no ||
    data.assignment_scope !== "style" ||
    data.purchase_context?.assignment_scope !== "style" ||
    typeof data.purchase_context.token !== "string" ||
    !/^[a-f0-9]{64}$/.test(data.purchase_context.token) ||
    !data.registration ||
    !data.procurement ||
    !data.personnel_scope ||
    !Array.isArray(data.unavailable_reasons) ||
    !Array.isArray(data.history)
  )
    throw new ApiError(
      "登记 QC 详情与当前款式不匹配或资料不完整，请重新核对",
      502,
    )
  return data
}

export async function listQcPersons(
  query: QcPersonQuery = {},
  options?: { signal?: AbortSignal },
) {
  const data = await request<QcPersonPage>(
    `/qc-registrations/persons${qs({ ...query })}`,
    options,
  )
  if (
    !data?.scope ||
    data.scope.assignee_count !== 1 ||
    data.page !== (query.page ?? 1) ||
    data.page_size !== (query.page_size ?? 20) ||
    !Number.isInteger(data.total) ||
    data.total < 0 ||
    !Array.isArray(data.items) ||
    (data.scope.status !== "available" && data.items.length > 0) ||
    data.items.some(
      (person) =>
        !person?.id ||
        person.id_type !== "open_id" ||
        person.status !== 1 ||
        !Array.isArray(person.departments),
    )
  )
    throw new ApiError("QC 人员列表返回的数据不完整，请重新加载", 502)
  return data
}

function assertQcAssignmentResult(data: QcAssignmentResult, requestId: string) {
  if (
    data?.request_id !== requestId ||
    data.event_type !== "qc_assigned" ||
    data.node !== "登记QC" ||
    data.status !== "passed" ||
    !data.permanent_style_id ||
    !data.qc?.id ||
    !data.purchase_context?.token
  )
    throw new ApiError("未能确认原登记 QC 请求结果，请按原请求编号核对", 502)
  return data
}

export async function assignQc(
  permanentId: string,
  body: QcAssignRequest,
  options?: { signal?: AbortSignal },
) {
  const data = assertQcAssignmentResult(
    await request<QcAssignmentResult>(
      `/qc-registrations/${encodeURIComponent(permanentId)}/assign`,
      { method: "POST", body: JSON.stringify(body), ...options },
    ),
    body.request_id,
  )
  if (
    data.permanent_style_id !== permanentId ||
    data.qc.id !== body.qc_open_id ||
    data.purchase_context.token !== body.expected_purchase_token
  )
    throw new ApiError("分配结果与本次核对内容不一致，请按原请求编号核对", 502)
  return data
}

export async function getQcAssignmentRequest(
  requestId: string,
  options?: { signal?: AbortSignal },
) {
  const data = await request<QcAssignmentResult>(
    `/workflow-requests/${encodeURIComponent(requestId)}`,
    options,
  )
  return assertQcAssignmentResult(data, requestId)
}

export function statsNodes(options?: { signal?: AbortSignal }) {
  return request<NodeStatItem[]>("/stats/nodes", options)
}

export function statsBuyer() {
  return request<BuyerStatItem[]>("/stats/buyer")
}

export const BUYER_SOURCE_SELECTION_UNAVAILABLE =
  "选款分类暂未接通，请先查看全部资料"

export async function listBuyerSources(
  query: BuyerSourceQuery = {},
  options?: { signal?: AbortSignal },
) {
  const data = await request<BuyerSourcePage>(
    `/buyer-sources${qs(query as Record<string, unknown>)}`,
    options,
  )
  // 旧后端会静默忽略未知参数；必须确认服务端确实应用了分类再展示。
  if (
    query.selection_status &&
    query.selection_status !== "all" &&
    data.selection_status !== query.selection_status
  )
    throw new ApiError(BUYER_SOURCE_SELECTION_UNAVAILABLE, 0)
  if (
    query.selection_status &&
    query.selection_status !== "all" &&
    data.items.some(
      (item) =>
        item.decision === undefined ||
        (item.decision?.decision === "accept") !==
          (query.selection_status === "selected"),
    )
  )
    throw new ApiError("选款分类与返回结论不一致，请刷新后核对", 0)
  return data
}

export function getBuyerSource(
  uuid: string,
  options?: { signal?: AbortSignal },
) {
  return request<BuyerSourceDetail>(
    `/buyer-sources/${encodeURIComponent(uuid)}`,
    options,
  )
}

export function getBuyerStyleLinks(
  uuid: string,
  options?: { signal?: AbortSignal },
) {
  return request<BuyerLinkItem[]>(
    `/buyer-style-links/${encodeURIComponent(uuid)}`,
    options,
  )
}

export function confirmBuyerSource(uuid: string, body: BuyerConfirmRequest) {
  return request<BuyerConfirmResult>(
    `/buyer-sources/${encodeURIComponent(uuid)}/confirm`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  )
}

export function getPickingRequest(requestId: string) {
  return request<PickingRequestResult>(
    `/picking-requests/${encodeURIComponent(requestId)}`,
  )
}

export function decideBuyerSource(uuid: string, body: PickingDecisionRequest) {
  return request<PickingDecisionResult>(
    `/buyer-sources/${encodeURIComponent(uuid)}/decide`,
    { method: "POST", body: JSON.stringify(body) },
  )
}

export function savePickingOperationsMark(uuid: string, body: PickingOperationsRequest) {
  return request<PickingOperationsMark>(
    `/buyer-sources/${encodeURIComponent(uuid)}/operations-mark`,
    { method: "PUT", body: JSON.stringify(body) },
  )
}

export function cancelPickingOperationsMark(uuid: string, body: PickingOperationsCancelRequest) {
  return request<PickingOperationsCancelled>(
    `/buyer-sources/${encodeURIComponent(uuid)}/operations-mark/cancel`,
    { method: "POST", body: JSON.stringify(body) },
  )
}

export interface BuyerServerDraft {
  draft_uuid: string
  revision: number
  state: "draft" | "submitted"
  source_record_uuid: string | null
  created_by: { open_id: string; name: string | null }
  supplier?: SupplierOption | null
}

export function getServerBuyerSubmissionDraft(id: string) {
  return request<BuyerServerDraft>(`/buyer-submissions/${encodeURIComponent(id)}`)
}

export async function uploadBuyerSubmissionImage(image: { blob: Blob; name: string; type: string }) {
  const body = new FormData()
  body.append("file", new Blob([image.blob], { type: image.type }), image.name)
  return request<{ sha256: string; url: string }>("/buyer-submissions/media", { method: "POST", headers: {}, body })
}

export function createBuyerSubmissionDraft(title: string, text: string, media: string[], supplierId?: string | null) {
  return request<BuyerServerDraft>("/buyer-submissions", {
    method: "POST", body: JSON.stringify({ title, text, media_sha256: media, ...(supplierId ? { supplier_id: supplierId } : {}) }),
  })
}

export function submitBuyerSubmission(id: string, revision: number, requestId: string) {
  return request<BuyerServerDraft>(`/buyer-submissions/${encodeURIComponent(id)}/submit`, {
    method: "POST", body: JSON.stringify({ expected_revision: revision, request_id: requestId }),
  })
}

export function getBuyerSubmissionResult(requestId: string) {
  return request<BuyerServerDraft>(`/buyer-submissions/requests/${encodeURIComponent(requestId)}`)
}

/** 定价清单预接入口：路径与字段待后端按交接文档确认，仅发出清单请求。 */
export async function listPricingProducts(
  query: PricingCatalogQuery,
  options?: { signal?: AbortSignal },
): Promise<PricingCatalogPage> {
  let data: PricingCatalogPage
  try {
    data = await request<PricingCatalogPage>(`/pricing-products${qs({ ...query })}`, options)
  } catch (cause) {
    if (cause instanceof ApiError && [404, 405, 501].includes(cause.status))
      throw new ApiError("定价产品清单尚未就绪，请稍后重试。", cause.status)
    throw cause
  }
  const nullableText = (value: unknown) => value === null || typeof value === "string"
  if (
    !data || !Array.isArray(data.items) ||
    !Number.isSafeInteger(data.total) || data.total < 0 ||
    data.page !== query.page || data.page_size !== query.page_size ||
    data.items.length > data.page_size || data.items.length > data.total ||
    new Set(data.items.map((item) => item?.permanent_style_id)).size !== data.items.length ||
    data.items.some((item) =>
      !item || typeof item.permanent_style_id !== "string" || !item.permanent_style_id ||
      typeof item.style_no !== "string" || !item.style_no ||
      !["unpriced", "priced"].includes(item.pricing_status) ||
      (query.pricing_status !== "all" && item.pricing_status !== query.pricing_status) ||
      (query.style_no && item.style_no !== query.style_no) ||
      (query.permanent_style_id && item.permanent_style_id !== query.permanent_style_id) ||
      !nullableText(item.cost) || !nullableText(item.price) ||
      !nullableText(item.archive_completed_at) || !nullableText(item.priced_at) ||
      !nullableText(item.brand_name) || !nullableText(item.factory) ||
      (item.image !== null && (!item.image || typeof item.image.url !== "string")) ||
      (item.priced_by !== null && (!item.priced_by || typeof item.priced_by !== "object"))
    )
  )
    throw new ApiError("定价产品清单与查询不一致，请重新加载。", 502)
  return data
}

/** 当前可用的单款定价读取。产品清单需后端按独立建档事实提供分页。 */
export async function getPricingProduct(
  reference: string,
  options?: { signal?: AbortSignal },
): Promise<PricingProduct> {
  const detail = await getStyle(reference, options)
  if (
    detail.style.style_no !== reference &&
    detail.style.permanent_style_id?.toLowerCase() !== reference.toLowerCase()
  )
    throw new ApiError("定价产品与所选款式不一致，请重新核对", 502)
  const identity = detail.style.permanent_style_id ?? detail.style.style_no
  const workflow = await request<PricingWorkflow>(
    `/styles/${encodeURIComponent(identity)}/workflow`, options,
  )
  if (
    !Array.isArray(workflow.nodes) || !Array.isArray(workflow.forward_blockers) ||
    workflow.nodes.some((node) => typeof node.node !== "string" || typeof node.status !== "string")
  )
    throw new ApiError("定价流程记录不完整，请重新读取", 502)
  return { style: detail.style, workflow }
}

function assertPricingResult(
  result: PricingResult,
  permanentId: string,
  requestId: string,
) {
  if (
    result?.event_type !== "price_confirmed" || result.node !== "定价" ||
    result.status !== "passed" || result.request_id !== requestId ||
    result.permanent_style_id !== permanentId
  )
    throw new ApiError("定价提交结果尚未确认，请按原请求核对", 502)
  return result
}

export async function submitPricing(
  permanentId: string,
  body: PricingRequest,
  options?: { signal?: AbortSignal },
) {
  const result = await request<PricingResult>(
    `/styles/${encodeURIComponent(permanentId)}/workflow/events`,
    { method: "POST", body: JSON.stringify(body), ...options },
  )
  return assertPricingResult(result, permanentId, body.request_id)
}

export async function getPricingRequestResult(
  permanentId: string,
  requestId: string,
  options?: { signal?: AbortSignal },
) {
  const result = await request<PricingResult>(
    `/workflow-requests/${encodeURIComponent(requestId)}`, options,
  )
  return assertPricingResult(result, permanentId, requestId)
}

export function statsBuyerSelection(options?: { signal?: AbortSignal }) {
  return request<BuyerSelectionStatItem[]>("/stats/buyer-selection", options)
}
