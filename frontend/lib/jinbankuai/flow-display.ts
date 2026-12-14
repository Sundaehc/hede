import {
  ACTIVE_FLOW_NODES,
  isActiveFlowNode,
  isActiveFlowDocument,
  isArchiveNode,
} from "./fields"
import type { FlowNodeDefinition, TimelineItem } from "./types"
import {
  procurementDefinition,
  procurementTimeline,
  type ProcurementDisplayStep,
} from "./procurement-flow"
import {
  isInitialReview,
  reviewDisplayStatus,
  splitReviewDefinition,
  THREE_PARTY_REVIEW,
} from "./three-party-review"

export type FlowDisplayStep = ProcurementDisplayStep

export interface FlowDisplayNode extends TimelineItem {
  steps: FlowDisplayStep[]
  source_nodes?: TimelineItem[]
  procurement_pending?: boolean
  /** 旧接口拆出的审版原记录，仅供历史查看。 */
  review_source?: TimelineItem
  display_status?: string
}

/** 旧接口仍返回审版时，仅依据原步骤展示两项；不把旧节点状态当作新节点完成依据。 */
function splitReviewTimeline(nodes: FlowDisplayNode[]): FlowDisplayNode[] {
  return nodes.flatMap((node) => {
    if (node.workflow_version === 2) return [node]
    if (node.node_name === THREE_PARTY_REVIEW) {
      return [{
        ...node, lane: "independent", branch_from: "02", steps: [],
        status: "pending" as const, enter_time: null, leave_time: null,
        days: null, owner: null, owners: [], documents: [],
        review_source: node,
      }]
    }
    if (!isInitialReview(node.node_name)) return [node]
    return [
      { code: "03-01", name: "资料收集", no: "display-review-materials" },
      { code: "03-06", name: "审版结论", no: "display-review-outcome" },
    ].map(({ code, name, no }) => {
      const step = node.steps.find((item) => item.code === code)
      return {
        ...node,
        node_no: no,
        node_name: name,
        status: step ? reviewDisplayStatus(step) : "pending" as const,
        steps: step ? [step] : [],
        enter_time: step?.done_at ?? null,
        leave_time: null,
        days: null,
        owner: null,
        owners: [],
        documents: [],
        source: null,
        stock: null,
        review_source: node,
      }
    })
  })
}

/** 新模型优先；旧接口仅展示分组，不伪造合并耗时、日期、负责人或动作完成状态。 */
export function flowDisplayNodes(timeline: TimelineItem[]): FlowDisplayNode[] {
  const ordered = timeline
    .filter(
      (node) =>
        node.node_name !== "基础资料" && isActiveFlowNode(node.node_name),
    )
    .map((node) => ({
      ...node,
      steps: isArchiveNode(node.node_name) || ["视觉制作", "质检"].includes(node.node_name) ? [] : node.steps,
      documents: node.documents.filter((doc) => isActiveFlowDocument(doc.code)),
    }))
  const projected = splitReviewTimeline(procurementTimeline(ordered))
  const hasQc = projected.some((node) => node.node_name === "登记QC")
  const hasBarcode = projected.some((node) => node.node_name === "条码预打")
  return projected.flatMap((node) => {
    if (node.node_name === "入库上架") return [{ ...node, steps: node.steps.filter((step) => step.name !== "条码预打") }]
    if (node.node_name === "拍照样" && !hasBarcode) return [node, {
      ...node, node_no: "display-barcode-print", node_name: "条码预打",
      lane: "parallel" as const, branch_from: "display-confirm-sample",
      status: "pending" as const, enter_time: null, leave_time: null, days: null,
      owner: null, owners: [], steps: [], documents: [], source: null, stock: null,
      is_backflow: false, display_status: "流转待接入",
    }]
    if (node.node_name === "试穿确认") return ["试穿", "签署确认样"].map((name, index) => ({
      ...node, node_no: index === 0 ? "display-fitting" : "display-confirm-sample",
      node_name: name, lane: "parallel" as const, branch_from: "display-procurement-qc",
      status: "pending" as const, enter_time: null, leave_time: null, days: null,
      owner: null, owners: [], steps: [], documents: [], source: null, stock: null,
      is_backflow: false, display_status: "流转待接入",
    }))
    if (node.node_name !== "采购") return [node]
    const purchase = { ...node, steps: [], procurement_pending: false }
    if (hasQc) return [purchase]
    return [purchase, {
      ...purchase, node_no: "display-procurement-qc", node_name: "登记QC",
      status: "pending" as const, enter_time: null, leave_time: null, days: null,
      owner: null, owners: [], documents: [], source: null, stock: null,
      is_backflow: false, display_status: "流转待接入",
    }]
  })
}

/** 设置和待办沿用相同的展示定义；建档只保留主环节，原响应不变。 */
export function flowDisplayDefinition(nodes: FlowNodeDefinition[]) {
  const projected = procurementDefinition(
    splitReviewDefinition(
      nodes
        .filter(
          (node) =>
            node.node_name !== "基础资料" && isActiveFlowNode(node.node_name),
        )
        .map((node) =>
          isArchiveNode(node.node_name) || ["视觉制作", "质检"].includes(node.node_name) ? { ...node, steps: [] } : node,
        ),
    ),
  )
  const hasQc = projected.some((node) => node.node_name === "登记QC")
  const hasBarcode = projected.some((node) => node.node_name === "条码预打")
  return projected.flatMap((node) => {
    if (node.node_name === "入库上架") return [{ ...node, steps: node.steps.filter((step) => step.name !== "条码预打") }]
    if (node.node_name === "拍照样" && !hasBarcode) return [node, {
      ...node, node_no: "display-barcode-print", node_name: "条码预打",
      lane: "parallel" as const, branch_from: "display-confirm-sample", steps: [],
      node_owners: [], has_node_owners: false, standard_hours: undefined,
    }]
    if (node.node_name === "试穿确认") return ["试穿", "签署确认样"].map((name, index) => ({
      ...node, node_no: index === 0 ? "display-fitting" : "display-confirm-sample",
      node_name: name, lane: "parallel" as const, branch_from: "display-procurement-qc",
      steps: [], node_owners: [], has_node_owners: false, standard_hours: undefined,
    }))
    if (node.node_name !== "采购") return [node]
    const purchase = { ...node, steps: [] }
    return hasQc ? [purchase] : [purchase, {
      ...purchase, node_no: "display-procurement-qc", node_name: "登记QC",
      node_owners: [], has_node_owners: false, standard_hours: undefined,
    }]
  })
}

export const FLOW_DISPLAY_NODES = ACTIVE_FLOW_NODES.filter(
  (node) => node.name !== "基础资料" && node.name !== "下单",
).flatMap((node) => node.name === "审版" ? [
  { ...node, no: "display-review-materials", name: "资料收集" },
  { ...node, no: "display-review-outcome", name: "审版结论" },
] : node.name === "试穿确认" ? [
  { ...node, no: "display-fitting", name: "试穿", lane: "parallel" as const, branch_from: "display-procurement-qc" },
  { ...node, no: "display-confirm-sample", name: "签署确认样", lane: "parallel" as const, branch_from: "display-procurement-qc" },
] : node.name === "采购" && !ACTIVE_FLOW_NODES.some((item) => item.name === "登记QC") ? [node, { ...node, no: "display-procurement-qc", name: "登记QC" }] : node.name === "三方审版" ? [{ ...node, branch_from: "02" }] : [node])
