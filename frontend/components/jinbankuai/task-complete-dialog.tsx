"use client"

import { displayStyleNo } from "@/lib/jinbankuai/style-detail"

import { useEffect, useId, useRef, useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { ApiError, completeTask } from "@/lib/jinbankuai/api"
import { isArchiveNode, showNodeName } from "@/lib/jinbankuai/fields"
import { getTaskBusinessEntry } from "@/lib/jinbankuai/task-business-entry"
import { isProcurementWork } from "@/lib/jinbankuai/procurement-work"
import type { TaskItem } from "@/lib/jinbankuai/types"

export function canCompleteTask(task: TaskItem) {
  return (
    (!task.business || task.business.capability === "manual") &&
    !getTaskBusinessEntry(task) &&
    !isArchiveNode(task.node) &&
    !isProcurementWork(task.node) &&
    task.task_id != null &&
    task.is_actionable !== false &&
    task.status != null &&
    ["待接收", "处理中", "待处理", "待启动"].includes(task.status)
  )
}

/** 列表和款详情共用；只在人工确认后写入，不推算或推进主节点。 */
export function TaskCompleteDialog({
  task,
  onClose,
  onCompleted,
  onReview,
}: {
  task: TaskItem
  onClose: () => void
  onCompleted: (task: TaskItem) => void | Promise<void>
  onReview: () => void | Promise<void>
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const submitting = useRef(false)
  const titleId = useId()
  const descriptionId = useId()
  const remarkId = useId()
  const [remark, setRemark] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    dialog.showModal()
    return () => {
      dialog.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      submitting.current ||
      uncertain ||
      !canCompleteTask(task) ||
      task.task_id == null
    )
      return
    submitting.current = true
    setBusy(true)
    setError(null)
    let written = false
    try {
      const updated = await completeTask(task.task_id, {
        result: "pass",
        remark: remark.trim(),
      })
      written = true
      await onCompleted(updated)
      onClose()
    } catch (cause: unknown) {
      const unknownResult =
        written ||
        !(cause instanceof ApiError) ||
        cause.status === 0 ||
        cause.status >= 500
      setUncertain(unknownResult)
      const message =
        cause instanceof ApiError ? cause.message : "未能确认任务完成结果"
      setError(
        unknownResult ? `${message}。请先回读核对，暂勿重复提交。` : message,
      )
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  async function review() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    try {
      await onReview()
      onClose()
    } catch {
      setError("任务回读失败，请再次核对，暂勿重复提交")
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault()
        if (!submitting.current && !uncertain) onClose()
      }}
      className="border-border bg-card text-foreground backdrop:bg-foreground/35 fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border p-0"
    >
      <form
        onSubmit={(event) => void submit(event)}
        className="space-y-5 p-5 sm:p-6"
      >
        <div>
          <h2 id={titleId} className="text-lg font-semibold">
            完成任务
          </h2>
          <p
            id={descriptionId}
            className="text-muted-foreground mt-2 text-sm break-words"
          >
            确认将 {displayStyleNo(task.style_no)} 的「{showNodeName(task.node)}
            {"step_name" in task && typeof task.step_name === "string" && task.step_name ? ` · ${task.step_name}` : ""}
            」任务标记为已完成？
          </p>
        </div>
        <div className="space-y-2">
          <label htmlFor={remarkId} className="block text-sm font-medium">
            备注{" "}
            <span className="text-muted-foreground font-normal">（选填）</span>
          </label>
          <textarea
            id={remarkId}
            value={remark}
            disabled={busy || uncertain}
            onChange={(event) => setRemark(event.target.value)}
            rows={3}
            className="border-border bg-background focus-visible:ring-ring w-full resize-y rounded-lg border px-3 py-2 text-base focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 sm:text-sm"
            placeholder="填写本次任务完成说明"
          />
        </div>
        {error && (
          <p role="alert" className="text-danger text-sm break-words">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            disabled={busy || uncertain}
            onClick={onClose}
          >
            取消
          </Button>
          {uncertain && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void review()}
            >
              回读核对
            </Button>
          )}
          <Button
            type="submit"
            disabled={busy || uncertain || !canCompleteTask(task)}
          >
            {busy ? "正在提交…" : "确认完成"}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
