import type { FlowNodeDefinition, StepItem, TimelineItem } from "./types"

export const THREE_PARTY_REVIEW = "三方审版"
export const REVIEW_DISPLAY_ID = "display-three-party-review"

export function isThreePartyReview(step: {
  code?: string | null
  name: string
}) {
  return step.code === "03-04" || step.name === "三方审版（总部/允硕/赫德）"
}

export function isInitialReview(name: string) {
  return name === "审版" || name === "初次审核"
}

/** 只转换动作本身的明确状态，不从父节点或后续节点推算。 */
export function reviewDisplayStatus(step: StepItem): TimelineItem["status"] {
  if (["已完成", "已通过", "通过"].includes(step.status)) return "done"
  if (["进行中", "处理中"].includes(step.status)) return "current"
  if (step.status === "跳过") return "skipped"
  return "pending"
}

export function splitReviewDefinition(nodes: FlowNodeDefinition[]) {
  return nodes.flatMap((node) => {
    if (node.workflow_version === 2) return [node]
    if (node.node_name === THREE_PARTY_REVIEW) {
      return [{ ...node, lane: "independent", branch_from: "02", steps: [], standard_hours: undefined, node_owners: [], has_node_owners: false }]
    }
    if (!isInitialReview(node.node_name)) return [node]
    return [
      { code: "03-01", name: "资料收集", no: "display-review-materials" },
      { code: "03-06", name: "审版结论", no: "display-review-outcome" },
    ].map(({ code, name, no }) => ({
      ...node,
      node_no: no,
      node_name: name,
      standard_hours: undefined,
      node_owners: [],
      has_node_owners: false,
      steps: code === "03-01" ? [] : node.steps.filter((step) => step.code === code),
    }))
  })
}
