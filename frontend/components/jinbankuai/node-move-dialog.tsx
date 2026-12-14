"use client"

import { useRef, useState, type FormEvent, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { ApiError, moveNode } from "@/lib/jinbankuai/api"
import { NODE_MOVE_OPTIONS, showNodeName } from "@/lib/jinbankuai/fields"

const control =
  "mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"

/** 操作始终绑定显式传入的款号；不依赖其他页面展开的流程。 */
export function NodeMoveDialog({
  styleNo,
  currentNode,
  action,
  terminology = "movement",
  details,
  onClose,
  onSaved,
}: {
  styleNo: string
  currentNode: string | null
  action: "advance" | "rollback"
  terminology?: "movement" | "decision"
  details?: ReactNode
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const [target, setTarget] = useState("")
  const [remark, setRemark] = useState("")
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)
  const isDecision = terminology === "decision"
  const actionName =
    action === "rollback"
      ? isDecision
        ? "拒绝"
        : "打回"
      : isDecision
        ? "通过"
        : "推进"
  const close = () => {
    if (!lock.current && !uncertain) onClose()
  }

  async function review() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await onSaved()
      onClose()
    } catch {
      setError("回读失败，请再次核对，暂勿重复提交")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current || uncertain) return
    if (!NODE_MOVE_OPTIONS.some((node) => node.name === target)) {
      setError("请选择目标节点")
      return
    }
    if (action === "rollback" && !remark.trim()) {
      setError(`${actionName}必须填写原因`)
      return
    }
    lock.current = true
    setBusy(true)
    setError(null)
    let written = false
    try {
      await moveNode(styleNo, { node: target, action, remark: remark.trim() })
      written = true
      await onSaved()
      onClose()
    } catch (cause: unknown) {
      const unknownResult =
        written ||
        !(cause instanceof ApiError) ||
        cause.status === 0 ||
        cause.status >= 500
      setUncertain(unknownResult)
      const message =
        cause instanceof ApiError ? cause.message : "操作结果未能确认"
      setError(
        unknownResult ? `${message}。请先回读核对，暂勿重复提交。` : message,
      )
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return (
    <ConfirmationDialog
      open
      title={details ? "待办详情" : `${actionName}节点`}
      size={details ? "wide" : "default"}
      stickyHeader={Boolean(details)}
      busy={busy || uncertain}
      onClose={close}
    >
      <form onSubmit={submit} className="space-y-4">
        {details ?? <p className="text-sm break-words">
          款号 <strong className="font-mono">{styleNo}</strong> · 当前节点{" "}
          {showNodeName(currentNode)}
        </p>}
        <label className="block text-sm">
          目标节点
          <select
            required
            className={control}
            value={target}
            disabled={busy || uncertain}
            onChange={(event) => setTarget(event.target.value)}
          >
            <option value="">请选择目标节点</option>
            {NODE_MOVE_OPTIONS.map((node) => (
              <option key={node.no} value={node.name}>
                {node.no} {showNodeName(node.name)}
              </option>
            ))}
          </select>
        </label>
        <p className="text-muted-foreground text-xs">
          提交后此款由系统维护流程，飞书同步不再覆盖其节点；不会回写飞书。
          {isDecision && "节点操作不会自动完成任务。"}
        </p>
        <label className="block text-sm">
          {action === "rollback" ? `${actionName}原因（必填）` : "备注（可选）"}
          <textarea
            className={control}
            rows={3}
            required={action === "rollback"}
            value={remark}
            disabled={busy || uncertain}
            onChange={(event) => setRemark(event.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="text-danger text-sm">
            {error}
          </p>
        )}
        <div className={`flex flex-wrap gap-2 ${details ? "justify-end" : ""}`}>
          <Button type="submit" disabled={busy || uncertain}>
            {busy ? "处理中…" : isDecision ? `确认${actionName}` : "确认提交"}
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
            variant="outline"
            disabled={busy || uncertain}
            onClick={close}
          >
            取消
          </Button>
        </div>
      </form>
    </ConfirmationDialog>
  )
}
