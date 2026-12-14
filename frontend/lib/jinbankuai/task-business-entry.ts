import { isProductPickingNode } from "./buyer-picking"
import { isMaterialsRevision } from "./materials-collection"
import { IDENTITY_UUID } from "./style-identity"
import type { TaskItem } from "./types"

interface TaskBusinessEntry {
  href: string
  label: string
  hint: string
}

export function isMaterialsCollectionTask(task: TaskItem) {
  return task.workflow_version === 2 && task.node_no === "03" && task.node === "资料收集"
}

/** 只决定办理入口，不推断业务完成或下一节点。 */
export function getTaskBusinessEntry(task: TaskItem): TaskBusinessEntry | null {
  if (isMaterialsCollectionTask(task)) {
    if (
      !("link_status" in task) || task.link_status !== "node_level" ||
      task.is_actionable !== true ||
      task.status === "已完成" || task.status === "已取消" ||
      task.business?.capability !== "import_materials" ||
      task.business.entry !== "/jinbankuai/materials" ||
      !task.permanent_style_id || !IDENTITY_UUID.test(task.permanent_style_id) ||
      !isMaterialsRevision(task.workflow_revision)
    ) return null
    return {
      href: `/jinbankuai/materials?permanent_style_id=${encodeURIComponent(task.permanent_style_id.toLowerCase())}`,
      label: "前往资料收集",
      hint: "填写资料或导入 Excel，核对后绑定本款",
    }
  }

  let path: string
  let label: string
  let hint: string
  if (isProductPickingNode(task.node)) {
    path = "/jinbankuai/picking"
    label = "前往选款"
    hint = "在待选款核对并同意"
  } else if (task.node === "登记QC" && task.workflow_version === 2) {
    path = "/jinbankuai/qc-registration"
    label = "前往登记QC"
    hint = "核对采购资料并查看分配入口"
  } else if (task.node === "定价" && task.workflow_version === 2) {
    path = "/jinbankuai/pricing"
    label = "前往定价"
    hint = "核对产品资料并设置价格"
  } else if (["下单审批", "审版结论"].includes(task.node) && task.workflow_version === 2 &&
    task.business?.capability === "review_decision" && task.permanent_style_id) {
    path = "/jinbankuai/review-conclusions"
    label = "前往下单审批"
    hint = "核对本款资料并提交下单审批"
  } else {
    return null
  }
  const params = new URLSearchParams({
    style_no: task.style_no,
    task_node: task.node,
  })
  if (task.task_id != null) params.set("task_id", String(task.task_id))
  if (task.permanent_style_id)
    params.set("permanent_style_id", task.permanent_style_id)
  return { href: `${path}?${params}`, label, hint }
}
