import { IDENTITY_UUID } from "./style-identity"
import type { TaskStepItem } from "./types"

const approvalNodes = {
  "03A": { name: "三方审版", capability: "task_approval", event: "third_party_review", confirmation: "确认这款商品的三方审版已通过。" },
  fittingSample: { name: "试穿/签署确认样", capability: "task_approval", event: "fitting_sample_confirmed", confirmation: "请核实试穿通过，并且已签署确认样。" },
  shipmentQuality: { name: "出货/质检", capability: "task_approval", event: "shipment_quality_confirmed", confirmation: "请核实该款已经出货，并且质检通过。" },
  // 只用于核对改版前已发出的原请求。
  "07A": { name: "试穿", capability: "record_evidence", event: "fitting_result", confirmation: "确认这款商品的试穿已通过。" },
  "07B": { name: "签署确认样", capability: "record_evidence", event: "sample_confirmed", confirmation: "确认这款商品的确认样已签署并通过。" },
  "08A": { name: "拍照样", capability: "record_evidence", event: "photo_sample_ready", confirmation: "确认这款商品的拍照样已就绪。" },
  "08B": { name: "条码预打", capability: "record_evidence", event: "barcode_printed", confirmation: "确认这款商品的条码预打已完成。" },
  "11": { name: "出货", capability: "task_approval", event: "shipment_confirmed", confirmation: "确认这款商品已实际出货。" },
  "12": { name: "质检", capability: "task_approval", event: "quality_confirmed", confirmation: "确认这款商品的质检已通过。" },
} as const

type ApprovalNodeNo = keyof typeof approvalNodes
const activeApprovalNodes: Record<string, ApprovalNodeNo> = {
  "03A": "03A", "07A": "fittingSample", "11": "shipmentQuality",
}

function isApprovalNodeNo(value: string | null | undefined): value is ApprovalNodeNo {
  return typeof value === "string" && Object.hasOwn(approvalNodes, value)
}

export function getApprovalNode(nodeNo: ApprovalNodeNo) {
  return approvalNodes[nodeNo]
}

export interface TaskApprovalTarget {
  nodeNo: ApprovalNodeNo
  taskId: number
  styleNo: string
  permanentId: string
  revision: number
}

export interface TaskApprovalBody {
  permanent_style_id: string
  expected_revision: number
  request_id: string
  remark: string
}

export interface TaskApprovalResult {
  task_id?: number
  permanent_style_id: string
  request_id: string
  node: string
  event_type: string
  status: string
  decision?: string
  evidence?: string
  revision: number
  actor: { id: string } | null
}

export interface PendingTaskApproval {
  nodeNo: ApprovalNodeNo
  taskId: number
  styleNo: string
  accountId: string
  body: TaskApprovalBody
  evidence?: string
}

export function getTaskApprovalTarget(task: TaskStepItem): TaskApprovalTarget | null {
  const { node_no, task_id, permanent_style_id, workflow_revision } = task
  const approval = node_no ? activeApprovalNodes[node_no] : undefined
  if (!approval || task.node !== approvalNodes[approval].name || task.workflow_version !== 2 ||
      task.link_status !== "node_level" || task.step_code || !task.is_actionable ||
      !task.source_task_id?.startsWith("sys:v2:") ||
      task.business?.capability !== approvalNodes[approval].capability ||
      task.business.node_code !== node_no ||
      !task_id || !Number.isSafeInteger(task_id) || task_id < 1 ||
      !permanent_style_id || !IDENTITY_UUID.test(permanent_style_id) ||
      workflow_revision == null || !Number.isSafeInteger(workflow_revision) || workflow_revision < 0) return null
  return { nodeNo: approval, taskId: task_id, styleNo: task.style_no, permanentId: permanent_style_id, revision: workflow_revision }
}

// Retain the existing key so approvals saved before this update can still be checked.
const KEY = "jinbankuai:third-party-approval:v1"

export function readPendingTaskApproval(): PendingTaskApproval | null {
  const raw = sessionStorage.getItem(KEY)
  if (!raw) return null
  const entry = JSON.parse(raw) as Partial<PendingTaskApproval> | null
  const nodeNo = entry?.nodeNo === undefined ? "03A" : entry.nodeNo
  const body = entry?.body
  if (!entry || !isApprovalNodeNo(nodeNo) || typeof entry.taskId !== "number" || !Number.isSafeInteger(entry.taskId) || entry.taskId < 1 ||
      typeof entry.styleNo !== "string" || !entry.styleNo || typeof entry.accountId !== "string" || !entry.accountId ||
      !body || typeof body.permanent_style_id !== "string" || !IDENTITY_UUID.test(body.permanent_style_id) ||
      typeof body.request_id !== "string" || !IDENTITY_UUID.test(body.request_id) ||
      !Number.isSafeInteger(body.expected_revision) || body.expected_revision < 0 ||
      typeof body.remark !== "string" || body.remark.length > 2000 ||
      (approvalNodes[nodeNo].capability === "record_evidence" && (typeof entry.evidence !== "string" || !entry.evidence.trim()))) {
    throw new Error("无法读取原待办请求，请联系管理员核对提交结果。")
  }
  return { nodeNo, taskId: entry.taskId, styleNo: entry.styleNo, accountId: entry.accountId, body, evidence: entry.evidence }
}

export function savePendingTaskApproval(entry: PendingTaskApproval) {
  if (readPendingTaskApproval()) throw new Error("请先核对已有的待办通过记录。")
  sessionStorage.setItem(KEY, JSON.stringify(entry))
}

export function clearPendingTaskApproval(requestId: string) {
  if (readPendingTaskApproval()?.body.request_id === requestId) sessionStorage.removeItem(KEY)
}

export function getTaskApprovalEvent(entry: PendingTaskApproval) {
  const { nodeNo, body } = entry
  const node = approvalNodes[nodeNo]
  const decision = nodeNo === "07A" || nodeNo === "07B" ? "pass" : undefined
  return {
    event_type: node.event,
    request_id: body.request_id,
    expected_revision: body.expected_revision,
    payload: { evidence: entry.evidence, decision },
  }
}

export function matchesTaskApproval(result: TaskApprovalResult | undefined, entry: PendingTaskApproval) {
  const node = approvalNodes[entry.nodeNo]
  if (!result || result.permanent_style_id !== entry.body.permanent_style_id ||
      result.request_id !== entry.body.request_id || result.node !== node.name || result.event_type !== node.event ||
      result.status !== "passed" || result.revision !== entry.body.expected_revision + 1 ||
      result.actor?.id !== entry.accountId) return false

  if (node.capability === "task_approval") return result.task_id === entry.taskId && result.decision === "pass"

  const { payload } = getTaskApprovalEvent(entry)
  return result.evidence === payload.evidence && (payload.decision === undefined || result.decision === payload.decision)
}
