import type { BuyerSourceDetail, FeishuOwner, PageData, StyleImage } from "./types"
import type { MaterialsVariant, WorkbookInfo } from "./materials-collection"

export type ReviewStatus = "pending" | "passed" | "rejected"
export type ReviewDecision = "pass" | "reject"

export const reviewStatusLabel: Record<ReviewStatus, string> = {
  pending: "待审批",
  passed: "已通过",
  rejected: "未通过",
}

interface ReviewActor {
  id?: string | null
  name?: string | null
  avatar_url?: string | null
}

export interface ReviewConclusionItem {
  permanent_style_id: string | null
  style_no: string | null
  is_pending_style: boolean
  buyer_label: string | null
  image: StyleImage | null
  source_conflict: boolean
  sources: {
    source_record_uuid: string
    source_revision: number
    submission_conflict: boolean
    submission: { submitted_at: string | null; actor: ReviewActor | null } | null
  }[]
  materials: {
    revision: number
    passed_at: string | null
    actor: ReviewActor | null
    imported_fields: Record<string, unknown> | null
    completion_method: "file_import" | "manual_entry" | "feishu_group_file" | "unknown"
    data_entry_status?: "awaiting_frontend_spec" | "group_file_received" | "manual_file_bound" | "manual_entry"
    workbook?: WorkbookInfo | null
    variants?: MaterialsVariant[]
    remark?: string | null
  }
  conclusion: {
    status: ReviewStatus
    revision: number | null
    decision: ReviewDecision | null
    decided_at: string | null
    evidence: string | null
    actor: ReviewActor | null
    node_owners: FeishuOwner[]
  }
  can_submit: boolean
  can_correct?: boolean
  unavailable_reason: string | null
}

export interface ReviewConclusionDetail extends ReviewConclusionItem {
  product_data: {
    factory_no: string | null
    material: string | null
    cost: string | null
    factory: string | null
  }
  buyer_sources: BuyerSourceDetail[]
  history: {
    request_id: string
    event_type?: string
    node: string
    occurred_at: string | null
    actor: ReviewActor | null
    payload: { decision?: ReviewDecision; evidence?: string }
    correction_reason?: string | null
  }[]
}

export interface ReviewConclusionQuery {
  page: number
  page_size: number
  style_no?: string
  permanent_style_id?: string
  review_status?: ReviewStatus
}

export interface ReviewConclusionPage extends PageData<ReviewConclusionItem> {
  review_status: ReviewStatus | null
}

export interface ReviewDecisionBody {
  request_id: string
  expected_revision: number
  decision: ReviewDecision
  evidence: string
  correction_reason?: string
}

export interface ReviewDecisionResult {
  request_id: string
  permanent_style_id: string
  event_type: "internal_review"
  node: "下单审批" | "审版结论"
  status: "passed" | "rejected"
  revision: number
  decision: ReviewDecision
  evidence: string
  correction_reason?: string
  actor: ReviewActor | null
}

export type ReviewRequestResult = {
  request_id: string
  retry_allowed: false
} & ({ state: "recorded"; result: ReviewDecisionResult } | { state: "unknown"; result: null })

export interface PendingReview {
  accountId: string
  body: ReviewDecisionBody
}

const pendingKey = (id: string) => `jinbankuai:review-pending:v1:${id}`

export function readPendingReview(id: string): PendingReview | null {
  const raw = sessionStorage.getItem(pendingKey(id))
  if (!raw) return null
  const entry = JSON.parse(raw) as Partial<PendingReview> | null
  const body = entry?.body
  if (!entry?.accountId || !body || typeof body.request_id !== "string" ||
      !body.request_id || !Number.isInteger(body.expected_revision) ||
      (body.decision !== "pass" && body.decision !== "reject") ||
      (body.correction_reason !== undefined && (typeof body.correction_reason !== "string" || !body.correction_reason.trim())) ||
      typeof body.evidence !== "string" || !body.evidence) {
    throw new Error("待核对记录无法读取，请联系管理员核对提交结果。")
  }
  return { accountId: entry.accountId, body }
}

export function savePendingReview(id: string, entry: PendingReview) {
  if (readPendingReview(id)) throw new Error("该款已有待核对的提交，请先核对。")
  sessionStorage.setItem(pendingKey(id), JSON.stringify(entry))
}

export function clearPendingReview(id: string, requestId: string) {
  if (readPendingReview(id)?.body.request_id === requestId) {
    sessionStorage.removeItem(pendingKey(id))
  }
}

export function matchesReviewResult(result: ReviewDecisionResult, id: string, entry: PendingReview) {
  return result.request_id === entry.body.request_id &&
    result.permanent_style_id === id && result.event_type === "internal_review" &&
    (result.node === "下单审批" || result.node === "审版结论") && result.decision === entry.body.decision &&
    result.status === (entry.body.decision === "pass" ? "passed" : "rejected") &&
    result.revision === entry.body.expected_revision + 1 &&
    result.evidence === entry.body.evidence && result.actor?.id === entry.accountId &&
    result.correction_reason === entry.body.correction_reason
}
