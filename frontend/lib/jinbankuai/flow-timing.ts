import { normalizeNodeName } from "./fields"
import type { StyleItem } from "./types"

/** 仅格式化后端小时值，不用天数或时间戳推算时长。 */
export function showHours(hours: number | null | undefined): string {
  return hours == null ? "—" : `${hours} 小时`
}

export function styleTiming(style: StyleItem) {
  const ended = style.flow_status === "已完成" || style.flow_status === "已取消"
  const procurement = normalizeNodeName(style.current_node ?? "") === "采购"
  const stay = ended ? null : (style.stay_hours ?? null)
  const standard = procurement ? null : (style.standard_hours ?? null)
  const overdue = procurement || ended ? null : (style.overdue_hours ?? null)
  return { stay, standard, overdue, isOverdue: !ended && !procurement && style.is_stuck }
}
