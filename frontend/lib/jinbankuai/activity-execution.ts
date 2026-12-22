import type { ActivityExecutionType, ActivityLogItem } from "./types"

export const executionLabels: Record<ActivityExecutionType, string> = {
  manual: "人工操作",
  automatic: "系统自动",
  history: "历史同步",
  unknown: "未知",
}

function displayName(value: string | null, account: string | null) {
  const name = value?.trim()
  if (!name || name === account || /^(?:ou_|on_|oc_|system:|dev_test:)/i.test(name)) return null
  return name
}

export function executionDetails(row: ActivityLogItem) {
  // 旧接口或未知类型不推断执行人，尤其不能使用飞书任务负责人代替实际操作人。
  const type = Object.hasOwn(executionLabels, row.execution_type) ? row.execution_type : "unknown"
  let actor: string | null = null
  if (type === "manual") {
    const name = displayName(row.operator_name, row.operator_open_id)
    actor = name ? `操作人 ${name}` : "操作人未记录"
  } else if (type === "automatic") {
    const trigger = displayName(row.trigger_name, row.operator_open_id)
    if (trigger) actor = `触发人 ${trigger}`
  }
  const text = row.execution_basis?.trim()
  const basis = text && text !== row.label && text !== row.source ? text : null
  return { type, actor, basis }
}
