export const OPERATION_ACTIONS = [
  ["archive.save", "建档保存"],
  ["node.move", "推进 / 打回节点"],
  ["step.update", "更新小步骤"],
  ["document.update", "更新单据"],
  ["step.owners", "设置单款步骤负责人"],
  ["style.owners", "设置单款负责人"],
  ["picking.decide", "同意选款"],
  ["identity.release", "撤回身份认领"],
  ["flow.owners", "设置流程负责人"],
  ["task.complete", "完成任务"],
  ["task.batch", "批量处理任务"],
] as const

export function operationActionName(action: string | null) {
  return (
    OPERATION_ACTIONS.find(([code]) => code === action)?.[1] ??
    action ??
    "未标明操作"
  )
}

/** HTTP结果不冒充逐条业务成功；摘要与状态码一起供人工核对。 */
export function operationResult(code: number | null) {
  if (code == null)
    return { label: "结果未记录", className: "text-muted-foreground" }
  if (code >= 200 && code < 300)
    return { label: "请求成功", className: "text-success" }
  if (code === 401)
    return { label: "未登录 / 会话失效", className: "text-danger" }
  if (code === 403) return { label: "请求被禁止", className: "text-danger" }
  if (code >= 400) return { label: "请求失败", className: "text-danger" }
  return { label: "请求返回", className: "text-muted-foreground" }
}
