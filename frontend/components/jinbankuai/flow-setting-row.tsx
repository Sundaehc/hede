"use client"

import { useEffect, useId, useState } from "react"
import { ChevronDown } from "lucide-react"

import { normalizeNodeName, showNodeName, showStepName } from "@/lib/jinbankuai/fields"
import { showHours } from "@/lib/jinbankuai/flow-timing"
import { isProductPickingNode } from "@/lib/jinbankuai/buyer-picking"
import { isInitialReview } from "@/lib/jinbankuai/three-party-review"
import { showStepKind } from "@/lib/jinbankuai/step-owners"
import type { ProcurementDefinitionNode } from "@/lib/jinbankuai/procurement-flow"
import { StepOwners } from "./step-owners"
import { OwnerBadge } from "./owner-badges"
import { StepOwnerEditor } from "./step-owner-editor"

export function FlowSettingRow({
  node,
  position,
  branchName,
  locked,
  onSaved,
  onBusyChange,
}: {
  node: ProcurementDefinitionNode
  position: number
  branchName?: string
  locked: boolean
  onSaved: () => Promise<void>
  onBusyChange: (value: boolean) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  const name = node.display_name ?? showNodeName(node.node_name)
  const hasSteps =
    node.steps.length > 1 ||
    (node.steps.length === 1 && !!node.steps[0].migration_pending)
  const hasAnySteps = node.steps.length > 0
  const ownerFromQc = node.owner_from_node_no === "07"
  const standaloneOwner =
    !hasAnySteps &&
    ["建档", "正式建档", "拍照样", "三方审版", "资料收集", "下单审批", "条码预打", "拍摄", "视觉制作", "采购", "登记QC", "试穿/签署确认样"].includes(node.node_name)
  const qcOwnerLabel = "按款分配 · 由登记 QC 指定"
  const laneName =
    node.lane === "main"
      ? "主线"
      : node.lane === "independent"
        ? "独立支线"
        : node.lane === "parallel"
          ? "独立并行"
          : "流转方式未返回"
  const procurement = normalizeNodeName(node.node_name) === "采购"
  const standardHours = procurement
    ? "—"
    : node.standard_hours === undefined
      ? "暂未返回"
      : node.standard_hours === null && ["定价", "出货/质检"].includes(node.node_name)
        ? "不设时限"
        : showHours(node.standard_hours)
  const flowDescription =
    node.node_name === "拍照样"
      ? "试穿/签署确认样通过后进入，按样品表里的到样日期自动完成"
      : node.lane === "independent"
      ? branchName
        ? `${showNodeName(branchName)}通过时并行启动；正常下单前核验审版结果`
        : "并行审版，未通过暂停后续放行"
      : node.lane === "parallel"
        ? "独立并行执行，与主线分别记录进度"
        : null
  // 老版本缺能力字段时，仅对已确认的选款动作保留兼容。
  const recordsCompletion = (
    step: ProcurementDefinitionNode["steps"][number],
  ) =>
    step.owner_configurable === false ||
    (step.owner_configurable === undefined &&
      isProductPickingNode(node.node_name))
  const allByAccount = hasAnySteps && node.steps.every(recordsCompletion)
  const initialReview = isInitialReview(node.node_name)

  useEffect(() => {
    if (initialReview && window.location.hash === "#initial-review")
      setExpanded(true)
  }, [initialReview])

  return (
    <>
      <tr
        id={initialReview ? "initial-review" : undefined}
        className="border-border table-row scroll-mt-5 border-t"
      >
        <td className="tabular text-muted-foreground px-3 py-3 align-top sm:px-4 sm:align-middle">
          {String(position).padStart(2, "0")}
        </td>
        <th scope="row" className="px-3 py-3 text-left font-medium sm:px-4">
          {hasSteps ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={panelId}
              aria-label={`${expanded ? "收起" : "展开"}${name}的小环节`}
              disabled={locked}
              onClick={() => setExpanded((value) => !value)}
              className="focus-visible:ring-ring -ml-2 flex min-h-10 w-full items-center gap-2 rounded-lg px-2 py-1 text-left focus-visible:ring-2 focus-visible:outline-none"
            >
              <ChevronDown
                aria-hidden="true"
                className="sidebar-nav-chevron text-muted-foreground size-4 shrink-0"
                data-expanded={expanded}
              />
              <span className="min-w-0">
                <span className="block">{name}</span>
                <span className="text-muted-foreground mt-1 block text-xs font-normal">
                  {laneName} · {node.steps.length} 个小环节
                  <span className="sm:hidden">
                    {" "}
                    · {node.stage_name ?? "未分组"}
                  </span>
                </span>
              </span>
            </button>
          ) : (
            <div className="py-1 pl-6">
              {name}
              <p className="text-muted-foreground mt-1 text-xs font-normal">
                {laneName}
                <span className="sm:hidden">
                  {" "}
                  · {node.stage_name ?? "未分组"}
                </span>
              </p>
              {standaloneOwner && (
                <div className="mt-2 sm:hidden">
                  <NodePersonnel
                    node={node}
                    locked={locked}
                    onSaved={onSaved}
                    onBusyChange={onBusyChange}
                    standalone
                  />
                </div>
              )}
              {node.steps.length === 1 && !node.steps[0].migration_pending && (
                <div className="mt-2 sm:hidden">
                  {allByAccount ? (
                    "按完成账号记录"
                  ) : (
                    <StepPersonnel
                      step={node.steps[0]}
                      locked={locked}
                      onSaved={onSaved}
                      onBusyChange={onBusyChange}
                    />
                  )}
                </div>
              )}
            </div>
          )}
          {ownerFromQc ? (
            <p className="text-muted-foreground mt-2 pl-6 text-xs font-normal sm:hidden">
              {qcOwnerLabel}
            </p>
          ) : hasSteps && (
            <div className="mt-2 pl-6 sm:hidden">
              <NodePersonnel
                node={node}
                locked={locked}
                onSaved={onSaved}
                onBusyChange={onBusyChange}
              />
            </div>
          )}
        </th>
        <td className="text-muted-foreground hidden px-4 py-3 sm:table-cell">
          {node.stage_name ?? "未分组"}
        </td>
        <td className="tabular text-muted-foreground px-3 py-3 text-right whitespace-nowrap sm:px-4">
          {standardHours}
          {procurement && <span className="sr-only">不设标准时长</span>}
        </td>
        <td className="text-muted-foreground hidden px-4 py-3 text-right text-xs sm:table-cell">
          {ownerFromQc ? qcOwnerLabel : hasSteps || standaloneOwner ? (
            <NodePersonnel
              node={node}
              locked={locked}
              onSaved={onSaved}
              onBusyChange={onBusyChange}
              standalone={standaloneOwner}
            />
          ) : allByAccount ? (
            "按完成账号记录"
          ) : node.steps.length === 1 && !node.steps[0].migration_pending ? (
            <StepPersonnel
              step={node.steps[0]}
              locked={locked}
              onSaved={onSaved}
              onBusyChange={onBusyChange}
            />
          ) : null}
        </td>
      </tr>
      {hasSteps && (
        <tr aria-hidden={!expanded}>
          <td colSpan={5} className="p-0">
            <div
              id={panelId}
              className="node-steps-panel"
              data-expanded={expanded}
              role="region"
              aria-label={`${name}的小环节`}
              aria-hidden={!expanded}
              inert={!expanded}
            >
              <div className="min-h-0 overflow-hidden">
                <div className="bg-muted/35 border-border border-t px-4 pt-3 pb-4 sm:px-8">
                  {flowDescription && (
                    <p className="text-muted-foreground mb-2 text-xs">
                      {flowDescription}
                    </p>
                  )}
                  <p className="text-muted-foreground mb-2 text-xs">
                    {allByAccount
                      ? "小步骤记录实际完成人与时间，无需预设负责人"
                      : initialReview
                        ? "小步骤负责人由此配置，不随当前登录账号变化；配置不代表步骤已完成"
                        : "小环节与默认负责人 · 按动作顺序排列"}
                  </p>
                  <ol className="divide-border divide-y">
                    {node.steps.map((step) => (
                      <li
                        key={step.code}
                        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3"
                      >
                        <span className="min-w-0 text-sm break-words">
                          {showStepName(step.name)}
                          <span className="text-muted-foreground ml-2 text-xs">
                            {showStepKind(step.kind)}
                          </span>
                        </span>
                        {step.migration_pending ? (
                          <div className="text-muted-foreground space-y-2 text-xs">
                            <p>合并后负责人待后台迁移，暂不可设置</p>
                            {!!step.legacy_steps?.length && (
                              <details>
                                <summary className="focus-visible:ring-ring cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:outline-none">
                                  查看合并前配置
                                </summary>
                                <ul className="mt-2 space-y-2">
                                  {step.legacy_steps.map((record) => (
                                    <li
                                      key={record.code}
                                      className="flex flex-wrap items-center gap-2"
                                    >
                                      <span>
                                        {record.name}（{record.code}）
                                      </span>
                                      <StepOwners
                                        owners={record.owners}
                                        defaultScope
                                      />
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}
                          </div>
                        ) : recordsCompletion(step) ? (
                          <span className="text-muted-foreground text-xs">
                            完成人按实际操作的飞书账号记录
                          </span>
                        ) : (
                          <StepPersonnel
                            step={step}
                            locked={locked}
                            onSaved={onSaved}
                            onBusyChange={onBusyChange}
                          />
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

function StepPersonnel({
  step,
  locked,
  onSaved,
  onBusyChange,
}: {
  step: ProcurementDefinitionNode["steps"][number]
  locked: boolean
  onSaved: () => Promise<void>
  onBusyChange: (value: boolean) => void
}) {
  if (!Array.isArray(step.owners))
    return <span className="text-muted-foreground text-xs">人员暂未返回</span>

  const configured = step.owners.length > 0
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-3">
      {configured && (
        <div className="flex flex-wrap gap-1">
          {step.owners.map((person, index) => (
            <OwnerBadge
              key={person.id ?? index}
              name={person.name || "姓名待补充"}
              avatarUrl={person.avatar_url}
            />
          ))}
        </div>
      )}
      <StepOwnerEditor
        code={step.code}
        name={showStepName(step.name)}
        configured={configured}
        disabled={locked}
        onSaved={onSaved}
        onBusyChange={onBusyChange}
      />
    </div>
  )
}

function NodePersonnel({
  node,
  locked,
  onSaved,
  onBusyChange,
  standalone = false,
}: {
  node: ProcurementDefinitionNode
  locked: boolean
  onSaved: () => Promise<void>
  onBusyChange: (value: boolean) => void
  standalone?: boolean
}) {
  if (!Array.isArray(node.node_owners)) return <span>节点负责人暂未返回</span>
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {node.node_owners.map((person, index) => (
        <OwnerBadge
          key={person.id ?? index}
          name={person.name || "姓名待补充"}
          avatarUrl={person.avatar_url}
        />
      ))}
      <StepOwnerEditor
        code={node.node_no}
        name={showNodeName(node.node_name)}
        nodeMode
        standaloneNode={standalone}
        configured={node.node_owners.length > 0}
        disabled={locked}
        onSaved={onSaved}
        onBusyChange={onBusyChange}
      />
    </div>
  )
}
