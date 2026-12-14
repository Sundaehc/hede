import { ApiError, getFlowDefinition, getStyle } from "./api"
import { assertStyleDetail } from "./style-detail"
import type { FeishuOwner, StepOwnerSource } from "./types"

export interface StepOwnerState {
  code: string
  owners: FeishuOwner[]
  source: StepOwnerSource
}

/** 配置和单款分开读取，不以名字、父负责人或操作人推测配置。 */
export async function readStepOwners(
  code: string,
  styleNo?: string,
  signal?: AbortSignal,
  nodeMode = false,
): Promise<StepOwnerState> {
  if (styleNo) {
    const detail = assertStyleDetail(
      await getStyle(styleNo, { signal }),
      styleNo,
    )
    const step = detail.timeline
      .flatMap((node) => node.steps)
      .find((item) => item.code === code)
    if (!step || !Array.isArray(step.owners) || !step.owner_source)
      throw new ApiError("该款小环节负责人信息不完整，请刷新详情", 502)
    return { code, owners: step.owners, source: step.owner_source }
  }
  const definition = await getFlowDefinition({ signal })
  if (nodeMode) {
    const node = definition.nodes.find((item) => item.node_no === code)
    if (!node || !Array.isArray(node.node_owners))
      throw new ApiError("节点负责人接口尚未就绪，请联系管理员", 502)
    return {
      code,
      owners: node.node_owners,
      source: node.node_owners.length ? "default" : "none",
    }
  }
  const step = definition.nodes
    .flatMap((node) => node.steps)
    .find((item) => item.code === code)
  if (!step || !Array.isArray(step.owners))
    throw new ApiError("小环节定义或负责人信息已变化，请刷新页面", 502)
  return {
    code,
    owners: step.owners,
    source: step.has_default_owners ? "default" : "none",
  }
}

export function sameStepOwners(left: StepOwnerState, right: StepOwnerState) {
  const ids = (value: StepOwnerState) =>
    value.owners
      .map((person) => `${person.id_type}:${person.id}`)
      .sort()
      .join("|")
  return (
    left.code === right.code &&
    left.source === right.source &&
    ids(left) === ids(right)
  )
}

export function showStepKind(kind: string) {
  return (
    (
      { action: "动作", judge: "判断", check: "检查" } as Record<string, string>
    )[kind] ?? kind
  )
}
