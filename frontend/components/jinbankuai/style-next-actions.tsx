"use client"

import Link from "next/link"
import { ArrowUpRight } from "lucide-react"

import { buttonClassName } from "@/components/ui/button"
import { normalizeNodeName, show, showNodeName } from "@/lib/jinbankuai/fields"
import { showHours, styleTiming } from "@/lib/jinbankuai/flow-timing"
import { showDate, showRecordTime } from "@/lib/jinbankuai/style-detail"
import type { StyleDetail, StyleSourceCheck, TimelineItem } from "@/lib/jinbankuai/types"

import { OverdueHours } from "./overdue-hours"
import { OwnerBadges } from "./owner-badges"

const sourceNames: Record<string, string> = {
  建档: "中台正式商品档案",
  采购: "采购单同步",
  "试穿/签署确认样": "飞书确认样群",
  拍照样: "拍照样到样表",
  条码预打: "采购首单修改日志",
  拍摄: "摄影返图目录",
  视觉制作: "视觉完成目录",
  入库上架: "库存数据",
}

const noMatchReasons: Record<string, string> = {
  拍照样: "样品表未匹配到本款货号。",
  拍摄: "摄影返图目录未找到本款符合条件的照片。",
  视觉制作: "视觉完成目录未找到本款货号目录。",
}

const acceptedSources: Record<string, string> = {
  photo_sample_workbook: "样品表",
  photography_directory: "摄影返图目录",
  completion_directory: "视觉完成目录",
}

function sourceMessage(node: TimelineItem, check: StyleSourceCheck | undefined, logUnreadable: boolean) {
  const name = node.node_name
  if (name === "条码预打" && logUnreadable) return "采购首单修改日志当前无法读取，请联系管理员检查。"
  const source = sourceNames[name]
  if (!check || !source) return null
  if (check.status === "failed") return `${source}最近一次核验失败，请联系管理员检查。`
  const checkedAt = check.last_attempt_at ? Date.parse(check.last_attempt_at) : NaN
  const enteredAt = node.enter_time ? Date.parse(node.enter_time) : NaN
  if (enteredAt > checkedAt) return "本轮进入环节后，等待系统下一次核验。"
  if (check.result === "no_match") return noMatchReasons[name]
  if (check.result === "missing_date") return "样品表已匹配本款，至少一个颜色的到样日期缺失或有冲突。"
  if (check.result === "needs_review") return `${source}已匹配本款，匹配记录仍需核对。`
  return null
}

export function StyleNextActions({ detail }: { detail: StyleDetail }) {
  const { style, timeline, tasks, workflow, source_checks: sourceChecks } = detail
  const timing = styleTiming(style)
  const currentName = style.current_node
  const canceled = style.flow_status === "已取消"
  const legacy = workflow?.workflow_version === 1
  const legacyFacts = new Set(workflow?.nodes?.filter((node) =>
    node.status === "active" || node.status === "rejected",
  ).map((node) => node.node))
  const active = canceled ? [] : timeline.filter((node) => {
    if (node.status !== "current" && node.status !== "failed") return false
    // The old timeline also shows branches inferred from their position. Require
    // a record for those before suggesting an action on the detail page.
    return !legacy || node.node_name === currentName || legacyFacts.has(node.node_name) ||
      node.done_source === "own_record" || (node.node_name !== "条码预打" && node.enter_time != null)
  })
  const activeNames = new Set(active.map((node) => node.node_name))
  const timelineByName = new Map(timeline.map((node) => [node.node_name, node]))
  const blockers = canceled || legacy ? [] : workflow?.forward_blockers ?? []
  const requirements = workflow?.transition_pending ?? {}
  const waiting = legacy || canceled ? [] : timeline.filter((node) => {
    const pending = requirements[node.node_name]
    return node.status === "pending" && pending?.length > 0 && (
      node.node_name === currentName || pending.some((name) => activeNames.has(name)) ||
      node.start_requirements?.some((code) => timeline.some((item) => item.node_no === code && item.status === "done"))
    )
  })
  const styleKey = (style.is_archived === false && style.permanent_style_id) || style.style_no
  const taskLink = `/jinbankuai/tasks?${new URLSearchParams({ style_no: styleKey })}`
  const hasReview = tasks.some((task) => task.business_status === "待核对")
  const hasMyTasksLink = !canceled && (tasks.some((task) => task.is_actionable) || active.some((node) => node.kind !== "auto"))
  const legacyFitting = legacy && currentName && normalizeNodeName(currentName) === "试穿/签署确认样"
  const logUnreadable = workflow?.unavailable_sources?.includes("purchase_edit_log") === true

  return (
    <section className="surface-panel col-span-full min-w-0" aria-labelledby="style-progress-title">
      <header className="border-border flex flex-wrap items-start justify-between gap-3 border-b p-4 sm:px-5">
        <div className="min-w-0">
          <h2 id="style-progress-title" className="text-base font-semibold">当前进度与下一步</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            {show(style.flow_status)}
            {currentName && <> · {showNodeName(currentName)}</>}
            {style.current_node_status && <>（环节{style.current_node_status}）</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasMyTasksLink && <Link href={taskLink} prefetch={false}
            className={`${buttonClassName} border-border bg-card hover:bg-muted border`}>
            查看本款待办 <ArrowUpRight aria-hidden="true" size={16} />
          </Link>}
          {hasReview && <Link href={`${taskLink}&view=review`} prefetch={false}
            className={`${buttonClassName} border-border bg-card hover:bg-muted border`}>
            待核对记录
          </Link>}
          <a className="text-primary px-2 py-2 text-sm underline-offset-4 hover:underline" href="#timeline">查看流程记录</a>
        </div>
      </header>

      <div className="space-y-3 p-4 sm:px-5">
        {blockers.length > 0 && <p className="border-danger/30 bg-danger/5 text-danger rounded-lg border px-3 py-2 text-sm">
          {blockers.map(showNodeName).join("、")}未通过，后续推进已暂停。请核对审版结论。
        </p>}
        {active.length > 0 ? (
          <ul className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {active.map((node) => (
              <ActiveNode key={node.node_no} node={node} legacy={legacy} pending={legacy ? [] : requirements[node.node_name] ?? []}
                tasks={tasks} timelineByName={timelineByName} sourceCheck={sourceChecks?.[node.node_name]} logUnreadable={logUnreadable} />
            ))}
          </ul>
        ) : !canceled && style.flow_status !== "已完成" && <p className="text-muted-foreground text-sm">
          {legacyFitting ? "本款仍在历史试穿节点，请核对旧试穿及签样记录。"
            : waiting.length ? "系统正在等待前置环节完成。" : "暂未找到可办理的环节记录，可以打开流程记录核对。"}
        </p>}
        {waiting.length > 0 && <details className="border-border rounded-lg border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">后续等待的前置环节</summary>
          <ul className="text-muted-foreground mt-2 space-y-1.5 text-sm">
            {waiting.map((node) => <li key={node.node_no}>
              {showNodeName(node.node_name)}等待{requirements[node.node_name].map(showNodeName).join("、")}完成
            </li>)}
          </ul>
        </details>}
        {style.flow_status === "进行中" && currentName && (
          <dl className="text-muted-foreground flex flex-wrap gap-x-5 gap-y-1 text-xs">
            <div className="flex gap-2"><dt>进入当前节点</dt><dd className="tabular">{showDate(style.node_enter_time)}</dd></div>
            <div className="flex gap-2"><dt>已停留</dt><dd>{showHours(timing.stay)}</dd></div>
            <div className="flex gap-2"><dt>标准时长</dt><dd>{showHours(timing.standard)}</dd></div>
            {timing.overdue != null && <div className="flex gap-2"><dt>超期 / 剩余</dt><dd><OverdueHours hours={timing.overdue} /></dd></div>}
          </dl>
        )}
      </div>
    </section>
  )
}

function ActiveNode({ node, legacy, pending, tasks, timelineByName, sourceCheck, logUnreadable }: {
  node: TimelineItem
  legacy: boolean
  pending: string[]
  tasks: StyleDetail["tasks"]
  timelineByName: Map<string, TimelineItem>
  sourceCheck?: StyleSourceCheck
  logUnreadable: boolean
}) {
  const name = node.node_name
  const automatic = node.kind === "auto"
  const matchingTasks = tasks.filter((task) => task.node === name && task.is_actionable)
  const assigned = matchingTasks.filter((task) => task.owners?.length || task.owner)
  const owners = Array.from(new Map(assigned.flatMap((task) => task.owners ?? []).map((owner) =>
    [owner.id ?? owner.name ?? "", owner] as const,
  )).values())
  const ownerName = Array.from(new Set(assigned.map((task) => task.owner).filter(Boolean))).join("、")
  const historicalFitting = legacy && normalizeNodeName(name) === "试穿/签署确认样"
  const previous = name === "拍摄" ? timelineByName.get("拍照样") : name === "视觉制作" ? timelineByName.get("拍摄") : undefined
  const previousSource = previous?.status === "done" && previous.done_source ? acceptedSources[previous.done_source] : null
  const observation = sourceMessage(node, sourceCheck, logUnreadable)
  const guidance = node.status === "failed" ? "已有未通过记录，请核对结论及原因。"
    : historicalFitting ? "本款沿用历史试穿流程，请核对旧试穿及签样记录。"
    : pending.length ? `等待${pending.map(showNodeName).join("、")}完成。`
    : observation ?? (automatic ? `等待系统核验${sourceNames[name] ?? "业务来源"}。` : node.source)
  return (
    <li className="border-border min-w-0 space-y-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="font-semibold">{showNodeName(name)}</h3>
        <span className={`text-xs ${node.status === "failed" || node.is_stuck ? "text-danger" : "text-muted-foreground"}`}>
          {node.status === "failed" ? "未通过" : node.is_stuck ? "超期" : "进行中"}
        </span>
        <span className="text-muted-foreground text-xs">{historicalFitting ? "历史核对"
          : automatic ? "自动核验" : name === "试穿/签署确认样" ? "人工或飞书核验" : "人工办理"}</span>
      </div>
      {guidance && <p>{guidance}</p>}
      {automatic && node.source && <p className="text-muted-foreground text-xs">完成依据为{node.source}</p>}
      {sourceCheck?.last_attempt_at && <p className="text-muted-foreground text-xs">
        {sourceNames[name]}最近一轮同步 {showRecordTime(sourceCheck.last_attempt_at)}
      </p>}
      {previous && previousSource && <p className="text-muted-foreground text-xs">
        {showNodeName(previous.node_name)}已由{previousSource}核验
        {previous.leave_time && <> · {previous.completion_time_precision === "date" ? showDate(previous.leave_time) : showRecordTime(previous.leave_time)}</>}
      </p>}
      {assigned.length > 0 ? <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground text-xs">待办负责人</span>
        <OwnerBadges owner={ownerName || null} owners={owners} align="start" label="待办负责人" />
      </div> : matchingTasks.length > 0 && !automatic && <p className="text-muted-foreground text-xs">待办尚未分配负责人</p>}
    </li>
  )
}
