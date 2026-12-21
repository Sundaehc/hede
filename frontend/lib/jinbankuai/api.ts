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
  type MaterialsCorrection,
} from "./materials-collection"
import { IDENTITY_UUID } from "./style-identity"
import type { SupplierOption, SupplierOptionsPage } from "./suppliers"

const BASE = "/api/jinbankuai"
export const FEISHU_LOGIN_URL = "/account-settings"

export type PurchaseDemandLine = {
  request_id: string
  line_no: number
  goods_no: string
  quantity: number
  expected_arrival_date: string
  applicant_name: string
  applicant_open_id: string
  submitted_at: string
  status: "pending" | "approved" | "rejected"
  reviewer_name: string | null
  reviewed_at: string | null
  remark: string | null
}

export function listPurchaseDemand(status: "pending" | "reviewed" | "approved", page: number, signal: AbortSignal) {
  return request<{ items: PurchaseDemandLine[]; total: number; page_size: number }>(
    `/purchase-requests/${status}?page=${page}&page_size=20`, { signal },
  )
}

export function reviewPurchaseDemand(line: PurchaseDemandLine, decision: "approved" | "rejected", remark: string) {
  return request<PurchaseDemandLine>(`/purchase-requests/${line.request_id}/${line.line_no}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision, remark }),
  })
}

export function stockingGoodsImageUrl(goodsNo: string) {
  return `${BASE}/stocking-requests/goods-image${qs({ goods_no: goodsNo, thumbnail: true })}`
}

export function getStockingGoodsImageFallback(goodsNo: string) {
  return request<{ url: string | null }>(`/stocking-requests/goods-image-fallback${qs({ goods_no: goodsNo })}`)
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
type StockingSubmission = StockingSubmissionKey & { applicant_name: string; channel: string; category: string }

export type StockingSummary = StockingSubmission & {
  goods_no: string
  line_count: number
  total_quantity: number
  first_arrival_date: string
  last_arrival_date: string
}

export type StockingDetail = StockingSubmission & {
  description: string
  lines: (StockingRequestBody["lines"][number] & {
    line_no: number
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
  const applied = result?.applied_filters
  if (Object.values(filters).some(Boolean) &&
      (!applied || applied.goods_no !== filters.goods_no || applied.channel !== filters.channel ||
       applied.category !== filters.category || applied.applicant_name !== filters.applicant_name)) {
    throw new ApiError("当前后端尚未确认筛选条件，清空条件可查看全部申请。", 502)
  }
  return result
}

export async function getStockingDetail(key: StockingSubmissionKey, signal: AbortSignal) {
  const detail = await request<StockingDetail>(`/stocking-requests/detail${qs(key)}`, { signal })
  if (detail?.applicant_open_id !== key.applicant_open_id || detail.submitted_at !== key.submitted_at ||
      !Array.isArray(detail.lines) || !detail.lines.length) {
    throw new ApiError("申请明细与所选记录不一致，请刷新重试。", 502)
  }
  return detail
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return requestAt<T>(`${BASE}${path}`, init)
}

async function requestAt<T>(path: string, init?: RequestInit): Promise<T> {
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

  const body = (await res.json()) as ApiResponse<T>
  return body.data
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

export function listStyles(
  q: StyleListQuery = {},
  options?: { signal?: AbortSignal },
) {
  return request<PageData<StyleItem>>(
    `/styles${qs(q as Record<string, unknown>)}`,
    options,
  )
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

export function statsBuyerSelection(options?: { signal?: AbortSignal }) {
  return request<BuyerSelectionStatItem[]>("/stats/buyer-selection", options)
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
