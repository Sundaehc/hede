"use client"

import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { NodeMoveDialog } from "@/components/jinbankuai/node-move-dialog"
import { TaskStyleSummary, useTaskStyleDetail } from "@/components/jinbankuai/task-style-summary"
import { getStyle } from "@/lib/jinbankuai/api"
import { showNodeName } from "@/lib/jinbankuai/fields"
import { assertStyleDetail, displayStyleNo } from "@/lib/jinbankuai/style-detail"
import type { TaskStepItem } from "@/lib/jinbankuai/types"

/** 任务所属环节不等于款的当前环节，操作前先读取真实款详情。 */
export function TaskNodeDecisionDialog({
  task,
  action,
  onClose,
  onSaved,
}: {
  task: TaskStepItem
  action: "advance" | "rollback"
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const { state, retry } = useTaskStyleDetail(task)
  const showDetails = action === "advance"

  if (state.status === "ready") {
    return (
      <NodeMoveDialog
        styleNo={task.style_no}
        currentNode={state.detail.style.current_node}
        action={action}
        terminology="decision"
        details={showDetails ? <TaskStyleSummary detail={state.detail} task={task} /> : undefined}
        onClose={onClose}
        onSaved={async () => {
          // 写入后同时核对款详情和待办，不把节点流转当作任务已完成。
          await Promise.all([
            getStyle(task.style_no).then((result) =>
              assertStyleDetail(result, task.style_no),
            ),
            onSaved(),
          ])
        }}
      />
    )
  }

  return (
    <ConfirmationDialog
      open
      title={showDetails ? "待办详情" : "拒绝节点"}
      size={showDetails ? "wide" : "default"}
      stickyHeader={showDetails}
      onClose={onClose}
    >
      <div className="space-y-4">
        <p className="text-sm break-words">
          款号 <strong className="font-mono">{displayStyleNo(task.style_no)}</strong> · 待办环节{" "}
          {showNodeName(task.node)}
        </p>
        {state.status === "error" ? (
          <p role="alert" className="text-danger text-sm">
            {state.message}
          </p>
        ) : (
          <p role="status" className="text-muted-foreground text-sm">
            正在加载款详情…
          </p>
        )}
        <div className="flex gap-2">
          {state.status === "error" && (
            <Button variant="outline" onClick={retry}>
              重新加载款详情
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
        </div>
      </div>
    </ConfirmationDialog>
  )
}
