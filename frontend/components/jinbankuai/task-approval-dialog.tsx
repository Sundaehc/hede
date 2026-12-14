"use client"

import Link from "next/link"
import { useRef, useState } from "react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { TaskStyleSummary, useTaskStyleDetail } from "@/components/jinbankuai/task-style-summary"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { ApiError, approveWorkflowTask, getWorkflowTaskApproval } from "@/lib/jinbankuai/api"
import { showNodeName } from "@/lib/jinbankuai/fields"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { displayStyleNo } from "@/lib/jinbankuai/style-detail"
import {
  clearPendingTaskApproval,
  getApprovalNode,
  matchesTaskApproval,
  savePendingTaskApproval,
  type PendingTaskApproval,
  type TaskApprovalResult,
  type TaskApprovalTarget,
} from "@/lib/jinbankuai/task-approval"
import type { TaskStepItem } from "@/lib/jinbankuai/types"

export function TaskApprovalDialog({ task, target, pending, onPendingChange, onClose, onRefresh, onRecorded }: {
  task: TaskStepItem | null
  target: TaskApprovalTarget | null
  pending: PendingTaskApproval | null
  onPendingChange: (entry: PendingTaskApproval | null) => void
  onClose: () => void
  onRefresh: () => Promise<void>
  onRecorded: (styleNo: string, node: string) => void
}) {
  const session = useAuthSession()
  const { state: style, retry } = useTaskStyleDetail(task)
  const user = session.state.status === "authenticated" ? session.state.user : null
  const [remark, setRemark] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [stale, setStale] = useState(false)
  const inFlight = useRef(false)
  const styleNo = pending?.styleNo ?? target?.styleNo
  const permanentId = pending?.body.permanent_style_id ?? target?.permanentId
  const node = pending ? getApprovalNode(pending.nodeNo) : target ? getApprovalNode(target.nodeNo) : null
  const nodeLabel = node ? showNodeName(node.name) : "待办"
  const supportsRemark = node?.capability === "task_approval"
  const remaining = task?.business?.remaining_actions
  const confirmation = remaining?.length === 1
    ? ({ "试穿": "请核实试穿已通过。", "签署确认样": "请核实已经签署确认样。",
         "出货": "请核实该款已经出货。", "质检": "请核实该款质检已通过。" } as Record<string, string>)[remaining[0]] ?? node?.confirmation
    : node?.confirmation

  async function finish(entry: PendingTaskApproval, result: TaskApprovalResult) {
    if (!matchesTaskApproval(result, entry)) throw new Error("回读记录与原待办请求不一致。")
    await onRefresh()
    clearPendingTaskApproval(entry.body.request_id)
    onPendingChange(null)
    onRecorded(entry.styleNo, showNodeName(getApprovalNode(entry.nodeNo).name))
  }

  async function submit() {
    if (inFlight.current || !target || !user || pending || stale || style.status !== "ready") return
    inFlight.current = true
    setBusy(true)
    setError("")
    let sent: PendingTaskApproval | undefined
    let responseReceived = false
    try {
      const account = await session.recheck()
      if (account?.open_id !== user.open_id) throw new Error("登录账号已变更或失效，请重新核对后提交。")
      const approval = getApprovalNode(target.nodeNo)
      const entry: PendingTaskApproval = {
        nodeNo: target.nodeNo,
        taskId: target.taskId,
        styleNo: target.styleNo,
        accountId: account.open_id,
        evidence: approval.capability === "record_evidence" ? approval.confirmation : undefined,
        body: {
          permanent_style_id: target.permanentId,
          expected_revision: target.revision,
          request_id: newPickingRequestId(),
          remark: supportsRemark ? remark.trim() : "",
        },
      }
      savePendingTaskApproval(entry)
      sent = entry
      onPendingChange(entry)
      const result = await approveWorkflowTask(entry, AbortSignal.timeout(20000))
      responseReceived = true
      await finish(entry, result)
    } catch (cause) {
      const rejected = !responseReceived && cause instanceof ApiError && [400, 401, 403, 405, 409, 422].includes(cause.status)
      if (sent && !rejected) {
        setError("提交结果待核对，请按原请求查询，暂勿重新提交。")
      } else {
        if (sent) {
          try {
            clearPendingTaskApproval(sent.body.request_id)
            onPendingChange(null)
          } catch {
            setError("无法清除原请求，请联系管理员核对。")
            return
          }
        }
        if (cause instanceof ApiError && cause.status === 409) {
          setStale(true)
          try {
            await onRefresh()
          } catch {
            setError("待办状态已变更，刷新失败。请关闭窗口后刷新列表。")
            return
          }
        }
        setError(cause instanceof Error ? cause.message : "提交失败，请重新核对待办。")
      }
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function check() {
    if (inFlight.current || !pending || user?.open_id !== pending.accountId) return
    inFlight.current = true
    setBusy(true)
    setError("")
    try {
      const account = await session.recheck()
      if (account?.open_id !== pending.accountId) throw new Error("请使用原提交账号登录后核对。")
      const result = await getWorkflowTaskApproval(pending.body.request_id, AbortSignal.timeout(15000))
      await finish(pending, result)
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 404
        ? "暂未查到提交记录，请稍后继续核对原请求。"
        : cause instanceof Error ? cause.message : "核对失败，请稍后再试。")
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <ConfirmationDialog open title={pending ? `核对${nodeLabel}提交` : `${nodeLabel}详情`} size={task ? "wide" : "default"} stickyHeader={Boolean(task)} busy={busy} onClose={onClose}>
      <div className="task-approval-content space-y-4 text-sm">
        {task && style.status === "ready" && <TaskStyleSummary detail={style.detail} task={task} />}
        {(!task || style.status !== "ready") && styleNo && permanentId && (
          <div>
            <p className="font-semibold">{displayStyleNo(styleNo)}</p>
            <p className="text-muted-foreground mt-1 break-all text-xs">永久身份 {permanentId}</p>
          </div>
        )}
        {!pending && task && style.status === "loading" && <p role="status" className="text-muted-foreground py-4">正在加载款详情…</p>}
        {!pending && task && style.status === "error" && (
          <div className="space-y-2">
            <p role="alert" className="text-danger">{style.message}</p>
            <Button variant="outline" onClick={retry}>重新加载款详情</Button>
          </div>
        )}
        {pending ? (
          <div className="space-y-2">
            <p className="text-muted-foreground break-all">原请求 {pending.body.request_id}</p>
            {user?.open_id === pending.accountId ? (
              <Button variant="outline" disabled={busy} onClick={() => void check()}>{busy ? "正在核对…" : "回读提交结果"}</Button>
            ) : <p>请使用原提交账号登录后核对。</p>}
          </div>
        ) : target && style.status === "ready" && (
          <>
            <p>{confirmation}</p>
            {session.state.status === "error" ? (
              <div className="space-y-2">
                <p role="alert" className="text-danger">{session.state.message}</p>
                <Button variant="outline" onClick={session.retry}>重试账号核对</Button>
              </div>
            ) : !user ? (
              <p className="text-muted-foreground">{session.state.status === "loading" ? "正在核对登录账号…" : <>请先<Link href="/login" className="text-primary underline underline-offset-4">登录飞书</Link>再办理。</>}</p>
            ) : (
              <>
                {supportsRemark && (
                  <label className="block">
                    备注（选填）
                    <textarea value={remark} maxLength={2000} disabled={busy || stale} onChange={(event) => setRemark(event.target.value)}
                      className="border-border bg-background focus-visible:ring-ring mt-1 block min-h-20 w-full resize-y rounded-lg border p-2 text-base focus-visible:ring-2 sm:text-sm" />
                  </label>
                )}
              </>
            )}
          </>
        )}
        {error && <p className="text-danger" role="alert">{error}</p>}
        {!pending && target && style.status === "ready" && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={onClose}>关闭</Button>
            <Button disabled={!user || busy || stale} onClick={() => void submit()}>{busy ? "正在提交…" : "通过"}</Button>
          </div>
        )}
      </div>
    </ConfirmationDialog>
  )
}
