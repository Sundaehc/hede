"use client"

import { Check, Clock3, Minus } from "lucide-react"
import { showStepName } from "@/lib/jinbankuai/fields"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import type { PickingCompletion, StepItem } from "@/lib/jinbankuai/types"
import type { ProcurementDisplayStep } from "@/lib/jinbankuai/procurement-flow"
import { StepOwners } from "./step-owners"
import { PickingCompletionRecord } from "./picking-completion-record"

/** 纵向阅读顺序不构成业务依赖，状态和时间只取各动作自身记录。 */
export function StepTimeline({
  steps,
  labels = {},
  disabled = false,
  completionByAccount = false,
  pickingCompletion,
  onSelect,
}: {
  steps: ProcurementDisplayStep[]
  labels?: Record<string, string>
  disabled?: boolean
  /** 选款只展示实际完成账号，不提供负责人或手工改完成状态的入口。 */
  completionByAccount?: boolean
  pickingCompletion?: PickingCompletion | null
  onSelect?: (step: StepItem) => void
}) {
  if (!steps.length)
    return <p className="text-muted-foreground text-xs">该节点暂无小步骤</p>

  return (
    <div className="min-w-0 space-y-3">
      <ol className="min-w-0" aria-label="小步骤流程">
        {steps.map((step, index) => {
          const name = showStepName(
            step.display_name ?? labels[step.name] ?? step.name,
          )
          const done = step.status === "已完成"
          const skipped = step.status === "跳过"
          const current = ["进行中", "处理中"].includes(step.status)
          const markerClass = done
            ? "border-success bg-success text-[color:var(--success-foreground)]"
            : current
              ? "border-warning bg-warning text-[color:var(--warning-foreground)]"
              : skipped
                ? "border-border border-dashed bg-muted text-muted-foreground"
                : "border-border bg-card text-muted-foreground"
          const heading = (
            <>
              <span
                aria-hidden="true"
                className={`relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border-2 ${markerClass}`}
              >
                {done ? (
                  <Check className="size-3.5" />
                ) : current ? (
                  <Clock3 className="size-3.5" />
                ) : skipped ? (
                  <Minus className="size-3.5" />
                ) : (
                  <span className="size-1.5 rounded-full bg-current" />
                )}
              </span>
              <span
                className={`min-w-0 flex-1 break-words ${done ? "text-success" : "text-foreground"} ${skipped ? "text-muted-foreground italic" : ""}`}
              >
                {name}
              </span>
              <span
                className={`shrink-0 text-xs font-normal ${done ? "text-success" : "text-muted-foreground"}`}
              >
                {step.status}
              </span>
            </>
          )
          return (
            <li
              key={step.code ?? `${step.name}-${index}`}
              className="relative min-w-0"
              data-step-code={step.code}
            >
              {index < steps.length - 1 && (
                <span
                  aria-hidden="true"
                  className={`absolute top-7 bottom-0 left-3.5 -translate-x-1/2 border-l ${done && steps[index + 1].status === "已完成" ? "border-success" : "border-border"}`}
                />
              )}
              {onSelect && !completionByAccount && !step.migration_pending ? (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`${name}，${step.status}，设置步骤状态`}
                  aria-haspopup="dialog"
                  title="点击设置步骤状态"
                  onClick={() => onSelect(step)}
                  className="hover:bg-muted/50 focus-visible:ring-ring flex min-h-10 w-full items-center gap-3 rounded-lg py-1.5 text-left text-sm font-medium focus-visible:ring-2 focus-visible:outline-none disabled:cursor-wait disabled:opacity-60"
                >
                  {heading}
                </button>
              ) : (
                <div className="flex min-h-10 items-center gap-3 py-1.5 text-sm font-medium">
                  {heading}
                </div>
              )}
              <div
                className={`ml-10 min-w-0 space-y-2 pt-1 ${index < steps.length - 1 ? "pb-4" : "pb-1"}`}
              >
                {step.migration_pending ? (
                  <>
                    <p className="text-muted-foreground text-xs">
                      {step.legacy_steps?.length
                        ? "原下单与传达订单的记录待统一，暂不可编辑"
                        : "步骤记录待接入"}
                    </p>
                    {!!step.legacy_steps?.length && (
                      <details className="text-xs">
                        <summary className="focus-visible:ring-ring cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:outline-none">
                          查看合并前记录
                        </summary>
                        <ul className="mt-2 space-y-3">
                          {step.legacy_steps.map(
                            ({ node_name, step: record }) => (
                              <li
                                key={`${node_name}-${record.code ?? record.name}`}
                                className="space-y-1.5"
                              >
                                <p>
                                  {record.name} · {record.status}
                                </p>
                                <p className="text-muted-foreground tabular">
                                  记录时间：{showRecordTime(record.done_at)}
                                </p>
                                <StepOwners
                                  owners={record.owners}
                                  source={record.owner_source}
                                />
                              </li>
                            ),
                          )}
                        </ul>
                      </details>
                    )}
                  </>
                ) : completionByAccount ? (
                  pickingCompletion?.decision === "accept" ? (
                    <PickingCompletionRecord completion={pickingCompletion} />
                  ) : (
                    <p className="text-muted-foreground text-xs">
                      暂无选款完成记录
                    </p>
                  )
                ) : (
                  <>
                    <p className="text-muted-foreground tabular text-xs">
                      {done ? "完成时间：" : "记录时间："}
                      {step.done_at ? (
                        <time dateTime={step.done_at}>
                          {showRecordTime(step.done_at)}
                        </time>
                      ) : done ? (
                        "未记录"
                      ) : (
                        "暂无记录"
                      )}
                    </p>
                    <StepOwners
                      owners={step.owners}
                      source={step.owner_source}
                    />
                  </>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
