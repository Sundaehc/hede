import { ApiError } from "./api"
import type { StyleDetail, StyleTimelineData } from "./types"

function assertStyleIdentity(value: StyleTimelineData, requestedStyleNo: string) {
  if (value?.style?.style_no !== requestedStyleNo &&
      value?.style?.permanent_style_id?.toLowerCase() !== requestedStyleNo.toLowerCase()) {
    throw new ApiError("返回的款号与当前款不一致，请重试或联系数据负责人", 502)
  }
}

export function assertStyleTimeline(value: StyleTimelineData, requestedStyleNo: string): StyleTimelineData {
  assertStyleIdentity(value, requestedStyleNo)
  if (!Array.isArray(value.timeline)) {
    throw new ApiError("款流程数据不完整，请重试或联系数据负责人", 502)
  }
  return value
}

export function assertStyleDetail(
  value: StyleDetail,
  requestedStyleNo: string,
): StyleDetail {
  assertStyleIdentity(value, requestedStyleNo)
  if (
    !Array.isArray(value.timeline) ||
    !Array.isArray(value.tasks) ||
    !Array.isArray(value.backflows) ||
    !Array.isArray(value.missing)
  ) {
    throw new ApiError("款详情数据不完整，请重试或联系数据负责人", 502)
  }
  return value
}

export function showDate(value: string | null | undefined): string {
  if (!value) return "—"
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  return showRecordTime(value).slice(0, 10)
}

const recordTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})

/** 按业务时区展示原始时间；只有日期或分钟时不补造更高精度。 */
export function showRecordTime(value: string | null | undefined): string {
  if (!value) return "—"
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const match = value.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i)
  if (!match) return "—"
  if (!match[4]) return `${match[1]} ${match[2]}${match[3] ? `:${match[3]}` : ""}`
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  const parts = recordTimeFormatter.formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? ""
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}${match[3] ? `:${part("second")}` : ""}`
}

/** 后端暂未在待办行返回 is_archived；PENDING 前缀是其明确保留的内部编号。 */
export function displayStyleNo(value: string, isArchived?: boolean): string {
  return isArchived === false || (isArchived === undefined && /^PENDING-[0-9A-F]{12}$/i.test(value)) ? "未建档" : value
}
