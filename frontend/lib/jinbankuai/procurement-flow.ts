import type {
  FlowNodeDefinition,
  FlowStepDefinition,
  StepItem,
  TimelineItem,
} from "./types"

export const PROCUREMENT = "采购"
export const LEGACY_PROCUREMENT = "采购单入系统"
const ORDER_NODES = ["下单确认", "配码", "数量配码", "下单"]

export interface ProcurementDisplayStep extends StepItem {
  display_name?: string
  /** 展示迁移不改变原始写入目标。 */
  source_node?: TimelineItem
  migration_pending?: boolean
  legacy_steps?: { node_name: string; step: StepItem }[]
}

export interface ProcurementDefinitionStep extends FlowStepDefinition {
  migration_pending?: boolean
  legacy_steps?: FlowStepDefinition[]
}

export interface ProcurementDefinitionNode extends FlowNodeDefinition {
  steps: ProcurementDefinitionStep[]
}

function isQuantity(step: { code?: string | null; name: string }) {
  return step.code === "05-01" || ["数量配码", "配码确认"].includes(step.name)
}

function isOrder(step: { code?: string | null; name: string }) {
  return (
    ["06-01", "07-01"].includes(step.code ?? "") ||
    ["下单", "传达订单", "上传下单数量"].includes(step.name)
  )
}

function stepOrder(step: { code?: string | null; name: string }) {
  return isQuantity(step) ? 0 : isOrder(step) ? 1 : 2
}

function isProcurement(name: string) {
  return name === PROCUREMENT || name === LEGACY_PROCUREMENT
}

function isSource(name: string) {
  return isProcurement(name) || ORDER_NODES.includes(name)
}

/** 真正的新结构直接展示；不把两个历史动作的状态/时间/人员拼成新的完成事实。 */
function isNative(node: { node_name: string; steps: { name: string }[] }) {
  return (
    node.steps.some((step) => step.name === "数量配码") &&
    node.steps.some((step) => step.name === "下单") &&
    !node.steps.some((step) => step.name === "传达订单")
  )
}

export function procurementTimeline(nodes: TimelineItem[]) {
  const purchase =
    nodes.find((node) => node.node_name === PROCUREMENT) ??
    nodes.find((node) => node.node_name === LEGACY_PROCUREMENT)
  const sources = nodes.filter((node) => isSource(node.node_name))
  if (!sources.length) return nodes
  const anchor = purchase ?? sources[0]
  if (purchase && isNative(purchase)) {
    return nodes.flatMap((node) =>
      node === purchase
        ? [
            {
              ...purchase,
              source_nodes: sources,
              steps: purchase.steps.toSorted(
                (a, b) => stepOrder(a) - stepOrder(b),
              ),
            },
          ]
        : isSource(node.node_name)
          ? []
          : [node],
    )
  }
  const records = sources.flatMap((node) =>
    node.steps.map((step) => ({ node, step })),
  )
  const quantity = records.filter(({ step }) => isQuantity(step))
  const orders = records.filter(({ step }) => isOrder(step))
  const steps: ProcurementDisplayStep[] = [
    ...(quantity.length
      ? quantity.map(({ node, step }) => ({
          ...step,
          display_name: "数量配码",
          source_node: node,
        }))
      : [
          {
            name: "数量配码",
            kind: "action",
            status: "暂无动作记录",
            done_at: null,
            migration_pending: true,
          },
        ]),
    {
      name: "下单",
      code: "display-procurement-order",
      kind: "action",
      status: "待合并",
      done_at: null,
      migration_pending: true,
      legacy_steps: orders.map(({ node, step }) => ({
        node_name: node.node_name,
        step,
      })),
    },
    ...records
      .filter(({ step }) => !isQuantity(step) && !isOrder(step))
      .map(({ node, step }) => ({ ...step, source_node: node })),
  ]
  const combined = {
    ...anchor,
    node_no: anchor.node_no,
    node_name: PROCUREMENT,
    stage: purchase?.stage ?? "S3",
    stage_name: purchase?.stage_name ?? "生产",
    status: sources.some((node) => node.status === "current")
      ? ("current" as const)
      : (purchase?.status ?? ("pending" as const)),
    enter_time: null,
    leave_time: null,
    days: null,
    owner: null,
    owners: [],
    source_nodes: sources,
    procurement_pending: true,
    steps,
    documents: sources
      .flatMap((node) => node.documents)
      .filter(
        (doc, index, all) =>
          all.findIndex((item) => item.code === doc.code) === index,
      ),
    is_backflow: sources.some((node) => node.is_backflow),
  }
  return nodes.flatMap((node) =>
    node === anchor ? [combined] : isSource(node.node_name) ? [] : [node],
  )
}

export function procurementDefinition(
  nodes: FlowNodeDefinition[],
): ProcurementDefinitionNode[] {
  const purchase =
    nodes.find((node) => node.node_name === PROCUREMENT) ??
    nodes.find((node) => node.node_name === LEGACY_PROCUREMENT)
  const sources = nodes.filter((node) => isSource(node.node_name))
  if (!sources.length) return nodes
  const anchor = purchase ?? sources[0]
  if (purchase && isNative(purchase)) {
    return nodes.flatMap((node) =>
      node === purchase
        ? [
            {
              ...purchase,
              steps: purchase.steps.toSorted(
                (a, b) => stepOrder(a) - stepOrder(b),
              ),
            },
          ]
        : isSource(node.node_name)
          ? []
          : [node],
    )
  }
  const steps = sources.flatMap((node) => node.steps)
  const merged: ProcurementDefinitionNode = {
    ...anchor,
    node_no: anchor.node_no,
    node_name: PROCUREMENT,
    stage: purchase?.stage ?? "S3",
    stage_name: purchase?.stage_name ?? "生产",
    steps: [
      ...steps
        .filter(isQuantity)
        .map((step) => ({ ...step, name: "数量配码" })),
      {
        code: "display-procurement-order",
        name: "下单",
        kind: "action",
        node: PROCUREMENT,
        owners: [],
        has_default_owners: false,
        migration_pending: true,
        legacy_steps: steps.filter(isOrder),
      },
      ...steps.filter((step) => !isQuantity(step) && !isOrder(step)),
    ],
  }
  return nodes.flatMap((node) =>
    node === anchor ? [merged] : isSource(node.node_name) ? [] : [node],
  )
}
