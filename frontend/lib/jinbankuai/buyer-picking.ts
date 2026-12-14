import type { BuyerSourceItem, PickingDecision } from "./types"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 商品组选款按实际同意账号留痕，不预设负责人；兼容旧接口节点名。 */
export function isProductPickingNode(name: string | null | undefined) {
  return name === "判断要不要" || name === "商品组选款"
}

export function hasCurrentPickingDecision(source: BuyerSourceItem) {
  return (
    source.decision?.decision === "accept" &&
    source.decision.source_revision === source.source_revision &&
    source.decision.permanent_style_id === source.permanent_style_id
  )
}

/** 保留看见过的服务端结论；null/缺字段不能抹掉已知记录。仅供展示，不能据此确认新写入。 */
export function rememberPickingDecision(
  previous: PickingDecision | undefined,
  current: PickingDecision | null | undefined,
) {
  if (!current) return previous
  if (!previous || current.source_revision > previous.source_revision)
    return current
  if (current.source_revision < previous.source_revision) return previous
  const before = Date.parse(previous.decided_at ?? "")
  const after = Date.parse(current.decided_at ?? "")
  return Number.isFinite(before) && (!Number.isFinite(after) || after < before)
    ? previous
    : current
}

/** 仅检查来源能否进入人工勾选，不代表服务端已同意或节点已通过。 */
export function pickingUnavailableReason(
  source: BuyerSourceItem,
): string | null {
  if (!source.active) return "来源已失效"
  if (source.status !== "table_source_review" && source.status !== "manual_pending")
    return "资料尚不在可选状态"
  if (!UUID.test(source.source_record_uuid)) return "来源编号待核实"
  if (!source.permanent_style_id || !UUID.test(source.permanent_style_id))
    return "等待分配永久身份号"
  if (source.media_count < 1) return "缺少图片，需先核实"
  if (source.decision === undefined) return "选款结论尚未返回，请刷新"
  if (hasCurrentPickingDecision(source)) return "本版本已同意选款"
  if (
    source.decision &&
    source.decision.permanent_style_id !== source.permanent_style_id
  )
    return "选款记录与身份关联不一致，请重新核对"
  return null
}

/** 比较带时区的同一时刻，同时保留毫秒以外的小数精度。 */
export function samePickingDecisionTime(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false
  const fraction = (value: string) => {
    const match = value.match(/T\d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?(?:Z|[+-]\d{2}:?\d{2})$/i)
    return match ? (match[1] ?? "").padEnd(9, "0") : null
  }
  const leftFraction = fraction(left)
  const rightFraction = fraction(right)
  const leftTime = Date.parse(left)
  const rightTime = Date.parse(right)
  return leftFraction !== null && rightFraction !== null && Number.isFinite(leftTime) && leftTime === rightTime && leftFraction === rightFraction
}
