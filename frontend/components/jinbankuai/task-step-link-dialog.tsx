"use client"

import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import {
  ApiError,
  getCurrentUser,
  getFlowDefinition,
  linkTaskStep,
  readTaskStep,
} from "@/lib/jinbankuai/api"
import { normalizeNodeName, showNodeName, showStepName } from "@/lib/jinbankuai/fields"
import type { CurrentUser, FlowStepDefinition, TaskStepItem } from "@/lib/jinbankuai/types"

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; user: CurrentUser; steps: FlowStepDefinition[] }

export function TaskStepLinkDialog({
  task,
  onClose,
  onSaved,
}: {
  task: TaskStepItem
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" })
  const [version, setVersion] = useState(0)
  const [code, setCode] = useState("")
  const [reason, setReason] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)
  const taskId = task.task_id

  useEffect(() => {
    const controller = new AbortController()
    setLoad({ status: "loading" })
    async function loadData() {
      if (taskId === null) throw new Error("任务缺少编号，无法关联")
      const [user, latest, definition] = await Promise.all([
        getCurrentUser({ signal: controller.signal }),
        readTaskStep(taskId, task.style_no, controller.signal),
        getFlowDefinition({ signal: controller.signal }),
      ])
      if (!user.open_id?.trim())
        throw new Error("登录账号信息不完整，请重新登录")
      if (
        !latest ||
        latest.link_status !== "unlinked" ||
        normalizeNodeName(latest.node) !== normalizeNodeName(task.node)
      )
        throw new Error("任务不存在、已关联或所属环节已变化，请刷新列表核对")
      const node = definition.nodes.find(
        (item) =>
          item.node_no === latest.node_no &&
          normalizeNodeName(item.node_name) === normalizeNodeName(latest.node),
      )
      if (!node || node.steps.length < 2)
        throw new Error("未能核对当前环节的小步骤，请刷新后重试")
      return { user, steps: node.steps }
    }
    void loadData()
      .then((data) => {
        if (!controller.signal.aborted) setLoad({ status: "ready", ...data })
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setLoad({
            status: "error",
            message:
              cause instanceof ApiError && cause.status === 401
                ? "请先登录飞书后再核对"
                : cause instanceof Error
                  ? cause.message
                  : "读取任务失败",
          })
      })
    return () => controller.abort()
  }, [taskId, task.style_no, task.node, version])

  async function verify() {
    if (pending.current || taskId === null) return
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      const latest = await readTaskStep(taskId, task.style_no)
      await onSaved()
      if (!latest) throw new Error("当前列表无法找到任务，请联系管理员核对")
      setError(
        latest.link_status === "linked"
          ? `当前已关联：${latest.step_name ?? "步骤待核对"}。请核对后关闭。`
          : "当前任务仍未关联。请联系管理员核对，勿重复提交。",
      )
      setUncertain(false)
      setLoad({
        status: "error",
        message: "已回读最新状态，请关闭窗口后查看列表。",
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "回读失败，请重试")
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  async function submit() {
    if (
      pending.current ||
      uncertain ||
      load.status !== "ready" ||
      !code ||
      !reason.trim() ||
      !confirmed ||
      taskId === null
    )
      return
    pending.current = true
    setBusy(true)
    setError(null)
    let sent = false
    try {
      const [user, latest] = await Promise.all([
        getCurrentUser(),
        readTaskStep(taskId, task.style_no),
      ])
      if (user.open_id !== load.user.open_id)
        throw new Error("登录账号已变化，请关闭后重新核对")
      if (
        !latest ||
        latest.link_status !== "unlinked" ||
        normalizeNodeName(latest.node) !== normalizeNodeName(task.node)
      )
        throw new Error("任务已变化，请关闭后刷新列表核对")
      sent = true
      const result = await linkTaskStep(taskId, code, reason.trim())
      if (
        result.task_id !== taskId ||
        result.style_no !== task.style_no ||
        result.step_code !== code ||
        normalizeNodeName(result.node) !== normalizeNodeName(task.node)
      )
        throw new Error("保存结果与核对内容不一致")
      const actual = await readTaskStep(taskId, task.style_no)
      if (
        !actual ||
        actual.link_status !== "linked" ||
        actual.step_code !== code
      )
        throw new Error("回读的关联结果不一致")
      await onSaved()
      onClose()
    } catch (cause) {
      const unknown =
        sent &&
        (!(cause instanceof ApiError) ||
          cause.status === 0 ||
          cause.status >= 500 ||
          cause.status === 409)
      setUncertain(unknown)
      const message = cause instanceof Error ? cause.message : "关联失败"
      setError(unknown ? `${message}。请先回读核对，勿重复提交。` : message)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <ConfirmationDialog
      open
      title="核对并关联小步骤"
      busy={busy || uncertain}
      onClose={onClose}
    >
      <div className="space-y-4 text-sm">
        <p>
          款号 <strong>{task.style_no}</strong> · {showNodeName(task.node)} ·
          任务 {task.task_id}
        </p>
        <p className="text-muted-foreground text-xs break-all">
          来源任务：{task.source_task_id ?? "未记录"}；任务状态：
          {task.status ?? "未记录"}；创建时间：
          {task.created_at_task ?? "未记录"}
        </p>
        <p className="text-muted-foreground">
          请依据原始业务记录核对，只有确认该任务对应的小步骤时才关联。关联不会完成任务或推进流程。
        </p>
        {load.status === "loading" ? (
          <p role="status">正在核对登录、任务和步骤…</p>
        ) : load.status === "error" ? (
          <div className="space-y-2">
            <p role="alert">{load.message}</p>
            {load.message === "请先登录飞书后再核对" && (
              <a className="underline underline-offset-4" href="/login">
                前往登录
              </a>
            )}
            {!uncertain && (
              <Button
                variant="outline"
                onClick={() => setVersion((v) => v + 1)}
              >
                重新核对
              </Button>
            )}
          </div>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">
              当前账号：{load.user.name}
            </p>
            <label className="block space-y-1">
              <span>对应小步骤</span>
              <select
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={busy || uncertain}
                className="border-border bg-background h-10 w-full rounded-lg border px-3"
              >
                <option value="">请选择已核实的小步骤</option>
                {load.steps.map((step) => (
                  <option key={step.code} value={step.code}>
                    {showStepName(step.name)}（{step.code}）
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span>核对依据</span>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={busy || uncertain}
                rows={3}
                className="border-border bg-background w-full rounded-lg border p-2"
                placeholder="填写核对来源或依据"
              />
            </label>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                disabled={busy || uncertain}
                className="mt-1"
              />
              <span>我已根据原始记录核实任务与小步骤的对应关系</span>
            </label>
          </>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {uncertain ? (
            <Button disabled={busy} onClick={() => void verify()}>
              回读核对结果
            </Button>
          ) : (
            <Button
              disabled={
                busy ||
                load.status !== "ready" ||
                !code ||
                !reason.trim() ||
                !confirmed
              }
              onClick={() => void submit()}
            >
              确认关联
            </Button>
          )}
          <Button
            variant="outline"
            disabled={busy || uncertain}
            onClick={onClose}
          >
            取消
          </Button>
        </div>
      </div>
    </ConfirmationDialog>
  )
}
