"use client"

import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { LoaderCircle, RefreshCw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { ApiError, batchMoveNode, batchUpdateStep, getStyle } from "@/lib/jinbankuai/api"
import { NODE_MOVE_OPTIONS, showNodeName } from "@/lib/jinbankuai/fields"
import type { BatchWriteResult, TimelineItem } from "@/lib/jinbankuai/types"

type BatchAction = "advance" | "rollback" | "step"

export function BatchWorkflowPanel({
  styleNos,
  onCompleted,
  onBusyChange,
  onReviewUncertain,
}: {
  styleNos: string[]
  onCompleted: (result: BatchWriteResult) => void | Promise<void>
  onBusyChange: (busy: boolean) => void
  onReviewUncertain: () => void | Promise<void>
}) {
  const id = useId()
  const submitting = useRef(false)
  const [action, setAction] = useState<BatchAction>("advance")
  const [node, setNode] = useState("")
  const [step, setStep] = useState("")
  const [status, setStatus] = useState<"待处理" | "已完成" | "跳过">("已完成")
  const [remark, setRemark] = useState("")
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BatchWriteResult | null>(null)
  const [timeline, setTimeline] = useState<TimelineItem[]>([])
  const [stepsLoading, setStepsLoading] = useState(false)
  const [stepsError, setStepsError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const firstStyleNo = styleNos[0]

  useEffect(() => {
    onBusyChange(busy || uncertain)
  }, [busy, uncertain, onBusyChange])

  useEffect(() => {
    if (action !== "step" || !firstStyleNo) return
    const controller = new AbortController()
    let active = true
    setStepsLoading(true)
    setStepsError(null)
    setTimeline([])
    getStyle(firstStyleNo, { signal: controller.signal })
      .then((detail) => {
        if (active) setTimeline(detail.timeline)
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return
        setStepsError(
          cause instanceof ApiError
            ? cause.message
            : "动作列表加载失败，请重试",
        )
      })
      .finally(() => {
        if (active) setStepsLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [action, firstStyleNo, loadAttempt])

  const steps = timeline.find((item) => item.node_name === node)?.steps ?? []
  const invalidSelection = styleNos.length === 0 || styleNos.length > 200

  function clearResult() {
    setError(null)
    setResult(null)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || uncertain) return
    if (invalidSelection) {
      setError("请勾选 1–200 个款后提交")
      return
    }
    if (!NODE_MOVE_OPTIONS.some((item) => item.name === node)) {
      setError("请选择目标节点")
      return
    }
    if (action === "rollback" && !remark.trim()) {
      setError("打回必须填写原因")
      return
    }
    if (action === "step" && !steps.some((item) => item.name === step)) {
      setError("请选择当前节点内的动作")
      return
    }

    submitting.current = true
    setBusy(true)
    clearResult()
    let written = false
    try {
      const response =
        action === "step"
          ? await batchUpdateStep({
              style_nos: styleNos,
              node,
              step,
              status,
              remark: remark.trim(),
            })
          : await batchMoveNode({
              style_nos: styleNos,
              node,
              action,
              remark: remark.trim(),
            })
      setResult(response)
      written = true
      await onCompleted(response)
    } catch (cause) {
      const unknownResult =
        written ||
        !(cause instanceof ApiError) ||
        cause.status === 0 ||
        cause.status >= 500
      setUncertain(unknownResult)
      const message =
        cause instanceof ApiError ? cause.message : "未能确认批量操作结果"
      setError(
        unknownResult
          ? `${message}。部分或全部款可能已保存，请先刷新核对，暂勿重复提交。`
          : message,
      )
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  async function reviewUncertain() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    try {
      await onReviewUncertain()
    } catch {
      setError("回读失败，请再次刷新核对，暂勿重复提交")
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const actionLabel =
    action === "step" ? "更新动作" : action === "rollback" ? "打回" : "推进"
  const fieldClass =
    "h-10 min-w-0 rounded-lg border border-border bg-background px-3 text-base sm:text-sm disabled:opacity-50"

  return (
    <section
      className="min-w-0"
      aria-labelledby={`${id}-title`}
      aria-busy={busy}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`${id}-title`} className="text-sm font-semibold">
          批量操作
        </h2>
        <span className="text-muted-foreground text-xs">
          已选 <span className="tabular">{styleNos.length}</span> 款 · 每次最多
          200 款
        </span>
      </div>
      <details className="text-muted-foreground mt-3 text-xs">
        <summary className="focus-visible:ring-ring cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:outline-none">
          核对已选款号（{styleNos.length}）
        </summary>
        <p className="mt-2 max-h-32 overflow-y-auto font-mono leading-6 break-all">
          {styleNos.join("、") || "尚未勾选款"}
        </p>
      </details>
      <form className="mt-4 space-y-4" onSubmit={submit}>
        <fieldset disabled={busy || uncertain} className="min-w-0 space-y-4">
          <legend className="sr-only">批量节点或动作更新</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs">
              操作
              <select
                className={fieldClass}
                value={action}
                onChange={(event) => {
                  setAction(event.target.value as BatchAction)
                  setStep("")
                  clearResult()
                }}
              >
                <option value="advance">推进节点</option>
                <option value="rollback">打回节点</option>
                <option value="step">更新同一动作</option>
              </select>
            </label>
            <label className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs">
              {action === "step" ? "动作所属节点" : "目标节点"}
              <select
                required
                className={fieldClass}
                value={node}
                onChange={(event) => {
                  setNode(event.target.value)
                  setStep("")
                  clearResult()
                }}
              >
                <option value="">请选择节点</option>
                {NODE_MOVE_OPTIONS.map((item) => (
                  <option key={item.no} value={item.name}>
                    {item.no} {showNodeName(item.name)}
                  </option>
                ))}
              </select>
            </label>
            {action === "step" && (
              <>
                <label className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs">
                  动作
                  <select
                    required
                    className={fieldClass}
                    disabled={
                      stepsLoading || Boolean(stepsError) || !steps.length
                    }
                    value={step}
                    onChange={(event) => {
                      setStep(event.target.value)
                      clearResult()
                    }}
                  >
                    <option value="">
                      {stepsLoading
                        ? "正在读取动作…"
                        : !node
                          ? "请先选节点"
                          : !steps.length
                            ? "该节点暂无动作"
                            : "请选择动作"}
                    </option>
                    {steps.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs">
                  更新为
                  <select
                    className={fieldClass}
                    value={status}
                    onChange={(event) => {
                      setStatus(event.target.value as typeof status)
                      clearResult()
                    }}
                  >
                    <option value="已完成">已完成</option>
                    <option value="待处理">待处理</option>
                    <option value="跳过">跳过</option>
                  </select>
                </label>
              </>
            )}
          </div>
          {action === "step" && stepsError && (
            <div
              role="alert"
              className="text-danger flex flex-wrap items-center gap-2 text-sm"
            >
              <span>{stepsError}</span>
              <Button
                variant="outline"
                onClick={() => setLoadAttempt((value) => value + 1)}
              >
                <RefreshCw aria-hidden="true" className="size-4" />
                重试读取动作
              </Button>
            </div>
          )}
          <label className="text-muted-foreground flex flex-col gap-1 text-xs">
            {action === "rollback" ? "打回原因（必填）" : "备注（选填）"}
            <textarea
              required={action === "rollback"}
              rows={2}
              value={remark}
              onChange={(event) => {
                setRemark(event.target.value)
                clearResult()
              }}
              className="border-border bg-background text-foreground min-h-20 resize-y rounded-lg border px-3 py-2 text-base sm:text-sm"
              placeholder={
                action === "rollback"
                  ? "说明需要返工或重新处理的原因"
                  : "记录本次操作说明"
              }
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-muted-foreground max-w-2xl text-xs">
              {action === "step"
                ? "为已勾选的款更新同一动作；节点不会随动作结果自动推进。"
                : "推进或打回后，这些款的节点由系统维护，飞书同步不再覆盖。"}
            </p>
            <Button
              type="submit"
              disabled={
                invalidSelection ||
                !node ||
                (action === "rollback" && !remark.trim()) ||
                (action === "step" &&
                  (stepsLoading ||
                    Boolean(stepsError) ||
                    !steps.some((item) => item.name === step)))
              }
            >
              {busy && (
                <LoaderCircle
                  aria-hidden="true"
                  className="size-4 animate-spin"
                />
              )}
              {busy ? "提交中…" : `确认${actionLabel} ${styleNos.length} 款`}
            </Button>
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="text-danger text-sm">
            {error}
          </p>
        )}
        {uncertain && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void reviewUncertain()}
          >
            {busy ? "正在回读…" : "刷新并结束本次操作"}
          </Button>
        )}
        {result && (
          <div role="status" className="space-y-2 text-sm">
            <p>
              已更新 <strong className="tabular">{result.updated}</strong> 款
              {result.failed.length
                ? `，${result.failed.length} 款未更新，已保留勾选，可处理后重试。`
                : "。"}
            </p>
            {result.failed.length > 0 && (
              <ul
                className="border-border text-danger max-h-48 space-y-1 overflow-y-auto rounded-lg border p-3"
                aria-label="未更新的款及原因"
              >
                {result.failed.map((item, index) => (
                  <li key={`${item.style_no}-${index}`}>
                    <span className="font-mono">{item.style_no}</span>：
                    {item.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </form>
    </section>
  )
}
