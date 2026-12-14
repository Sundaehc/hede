"use client"

import { useRef, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { ApiError, moveNode, updateStep, upsertDocument } from "@/lib/jinbankuai/api"
import {
  NODE_MOVE_OPTIONS,
  showNodeName,
  isActiveFlowDocument,
} from "@/lib/jinbankuai/fields"
import { StepTimeline } from "./step-timeline"
import { isProductPickingNode } from "@/lib/jinbankuai/buyer-picking"
import type { ProcurementDisplayStep } from "@/lib/jinbankuai/procurement-flow"
import type {
  DocumentCode,
  DocumentItem,
  StepStatus,
  TimelineItem,
} from "@/lib/jinbankuai/types"

type Operation =
  | { kind: "advance" }
  | { kind: "rollback" }
  | { kind: "step"; step: ProcurementDisplayStep }
  | { kind: "document"; doc: DocumentItem }
const control =
  "mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-base sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
const documentCodes: DocumentCode[] = ["Q1", "H1", "P1", "K1", "K2"]

export function WorkflowActions({
  styleNo,
  node,
  currentNode,
  onSaved,
  onBusyChange,
  showNodeMoves = false,
  showSteps = true,
  stepLabels = {},
  disabled = false,
}: {
  styleNo: string
  node: TimelineItem & { steps: ProcurementDisplayStep[] }
  currentNode?: string | null
  onSaved: () => void | Promise<void>
  onBusyChange?: (busy: boolean) => void
  showNodeMoves?: boolean
  /** 单据办理区域不重复呈现步骤流程。 */
  showSteps?: boolean
  /** 仅展示别名；提交仍使用 step.name 和 node.node_name。 */
  stepLabels?: Record<string, string>
  disabled?: boolean
}) {
  const [operation, setOperation] = useState<Operation | null>(null)
  const [target, setTarget] = useState(node.node_name)
  const [remark, setRemark] = useState("")
  const [status, setStatus] = useState<StepStatus>("已完成")
  const [docNo, setDocNo] = useState("")
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const lock = useRef(false)
  const completionByAccount = isProductPickingNode(node.node_name)
  const documents = node.documents.filter((doc) =>
    isActiveFlowDocument(doc.code),
  )
  const start = (next: Operation) => {
    if (disabled || operation) return
    if (completionByAccount && next.kind === "step") return
    if (next.kind === "step" && next.step.migration_pending) return
    setOperation(next)
    setTarget(node.node_name === currentNode ? "" : node.node_name)
    setRemark("")
    setError(null)
    setUncertain(false)
    setNotice(null)
    if (next.kind === "step")
      setStatus(next.step.status === "跳过" ? "跳过" : "已完成")
    if (next.kind === "document") setDocNo(next.doc.doc_no ?? "")
    onBusyChange?.(true)
  }
  const close = () => {
    if (lock.current || uncertain) return
    setOperation(null)
    onBusyChange?.(false)
  }
  const refreshForReview = async () => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await onSaved()
      closeAfterRead()
    } catch {
      setError("回读失败，请重试核对，暂勿重复提交")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const closeAfterRead = () => {
    setOperation(null)
    setUncertain(false)
    onBusyChange?.(false)
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!operation || lock.current || uncertain) return
    if (
      (operation.kind === "advance" || operation.kind === "rollback") &&
      !NODE_MOVE_OPTIONS.some((item) => item.name === target)
    ) {
      setError("请选择目标节点")
      return
    }
    if (operation.kind === "rollback" && !remark.trim()) {
      setError("打回必须填写原因")
      return
    }
    lock.current = true
    setBusy(true)
    setError(null)
    let written = false
    try {
      if (operation.kind === "advance" || operation.kind === "rollback") {
        await moveNode(styleNo, {
          node: target,
          action: operation.kind,
          remark: remark.trim(),
        })
      } else if (operation.kind === "step") {
        await updateStep(styleNo, {
          node: operation.step.source_node?.node_name ?? node.node_name,
          step: operation.step.name,
          status,
          remark: remark.trim(),
        })
      } else {
        if (!documentCodes.includes(operation.doc.code as DocumentCode))
          throw new ApiError("单据类型不受支持，请刷新详情", 400)
        await upsertDocument(styleNo, {
          doc_type: operation.doc.code as DocumentCode,
          doc_no: docNo.trim() || null,
          data: operation.doc.data,
        })
      }
      written = true
      setNotice(
        operation.kind === "advance" || operation.kind === "rollback"
          ? "节点已更新，此款已在系统内流转，飞书同步不再覆盖节点。"
          : "已保存，正在回读最新记录。",
      )
      await onSaved()
      if (operation.kind === "step" || operation.kind === "document")
        setNotice("已保存，并已回读最新记录。")
      closeAfterRead()
    } catch (cause: unknown) {
      const message =
        cause instanceof ApiError ? cause.message : "操作结果未能确认"
      const unknownResult =
        written ||
        !(cause instanceof ApiError) ||
        cause.status === 0 ||
        cause.status >= 500
      setUncertain(unknownResult)
      setError(
        unknownResult
          ? `${message}。请先回读核对结果，不要重复提交。`
          : message,
      )
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const moving = operation?.kind === "advance" || operation?.kind === "rollback"
  return (
    <div className="mt-3 space-y-4">
      {showNodeMoves && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => start({ kind: "advance" })}
          >
            推进节点
          </Button>
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => start({ kind: "rollback" })}
          >
            打回节点
          </Button>
        </div>
      )}
      {showSteps && (
        <StepTimeline
          steps={node.steps}
          labels={stepLabels}
          disabled={disabled}
          completionByAccount={completionByAccount}
          pickingCompletion={node.picking_decision}
          onSelect={(step) => start({ kind: "step", step })}
        />
      )}
      {documents.length > 0 && (
        <div className="border-border flex flex-wrap gap-2 border-t pt-3">
          {documents.map((doc) => (
            <Button
              key={doc.code}
              variant="ghost"
              disabled={disabled}
              onClick={() => start({ kind: "document", doc })}
            >
              {doc.exists ? "编辑" : "登记"}：{doc.code} {doc.name}
            </Button>
          ))}
        </div>
      )}
      {notice && (
        <p role="status" className="text-muted-foreground mt-3 text-xs">
          {notice}
        </p>
      )}
      <ConfirmationDialog
        open={operation !== null}
        title={
          moving
            ? operation?.kind === "rollback"
              ? "打回节点"
              : "推进节点"
            : operation?.kind === "step"
              ? "更新节点动作"
              : "登记单据"
        }
        busy={busy || uncertain}
        onClose={close}
      >
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm break-words">
            款号 <strong className="font-mono">{styleNo}</strong> · 当前节点{" "}
            {showNodeName(currentNode)}
          </p>
          {moving ? (
            <>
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
                  {NODE_MOVE_OPTIONS.map((item) => (
                    <option key={item.no} value={item.name}>
                      {showNodeName(item.name)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-muted-foreground text-xs">
                提交后此款由系统维护流程，飞书同步不再覆盖其节点；不会回写飞书。
              </p>
            </>
          ) : operation?.kind === "step" ? (
            <>
              <p className="text-sm break-words">
                {showNodeName(node.node_name)} ·{" "}
                {operation.step.display_name ??
                  stepLabels[operation.step.name] ??
                  operation.step.name}
              </p>
              <label className="block text-sm">
                动作状态
                <select
                  className={control}
                  value={status}
                  disabled={busy || uncertain}
                  onChange={(event) =>
                    setStatus(event.target.value as StepStatus)
                  }
                >
                  {(["待处理", "已完成", "跳过"] as const).map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
            </>
          ) : operation?.kind === "document" ? (
            <>
              <p className="text-sm">
                {operation.doc.code} · {operation.doc.name}
              </p>
              <label className="block text-sm">
                单号（可选）
                <input
                  className={control}
                  value={docNo}
                  disabled={busy || uncertain}
                  onChange={(event) => setDocNo(event.target.value)}
                />
              </label>
              <p className="text-muted-foreground text-xs">
                登记当前单据，保留已有单据内容；是否满足业务条件需按实际记录核对。
              </p>
            </>
          ) : null}
          {operation?.kind !== "document" && (
            <label className="block text-sm">
              {operation?.kind === "rollback"
                ? "打回原因（必填）"
                : "备注（可选）"}
              <textarea
                className={control}
                rows={3}
                required={operation?.kind === "rollback"}
                value={remark}
                disabled={busy || uncertain}
                onChange={(event) => setRemark(event.target.value)}
              />
            </label>
          )}
          {error && (
            <p role="alert" className="text-danger text-sm">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || uncertain}>
              {busy ? "处理中…" : "确认提交"}
            </Button>
            {uncertain && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void refreshForReview()}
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
    </div>
  )
}
