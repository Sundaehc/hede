import { CornerDownRight } from "lucide-react"
import { showNodeName, showStepName } from "@/lib/jinbankuai/fields"
import type { TaskStepItem } from "@/lib/jinbankuai/types"

export function TaskFlowSteps({ task }: { task: TaskStepItem }) {
  if (task.business?.capability === "historical") {
    return <div className="max-w-64 py-0.5">{task.node}</div>
  }
  if (["视觉制作", "质检"].includes(task.node) && task.link_status === "linked") {
    return <div className="max-w-64 py-0.5">{task.node} · 历史小步骤待处理</div>
  }
  // V2 reuses node 03 for the standalone 资料收集 task.
  const oldReview = task.workflow_version !== 2 && (
    task.node_no === "03" || task.node === "审版" || task.node === "初次审核"
  )
  if (oldReview) {
    const name = task.link_status === "linked" && task.step_code === "03-01"
      ? "资料收集"
      : task.link_status === "linked" && task.step_code === "03-06"
        ? "下单审批"
        : "旧审核任务 · 待后端处理"
    return <div className="max-w-64 py-0.5">{name}</div>
  }
  return (
    <div className="max-w-64 py-0.5">
      <div>{showNodeName(task.node)}</div>
      {task.link_status === "linked" && (
        <div className="text-muted-foreground mt-1 flex items-start gap-1.5 pl-2 text-xs leading-5">
          <CornerDownRight
            aria-hidden="true"
            className="mt-1 size-3 shrink-0"
          />
          <span>
            <span className="sr-only">小环节：</span>
            {task.step_name ? showStepName(task.step_name) : "步骤待核对"}
            {task.step_status && ` · ${task.step_status}`}
          </span>
        </div>
      )}
      {task.link_status === "unlinked" && (
        <div
          className="text-muted-foreground mt-1 text-xs"
          title={
            task.source_task_id ? `来源任务：${task.source_task_id}` : undefined
          }
        >
          历史任务 · 未关联步骤
        </div>
      )}
    </div>
  )
}
