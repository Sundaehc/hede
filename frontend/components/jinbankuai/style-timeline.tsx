"use client"

import { displayStyleNo } from "@/lib/jinbankuai/style-detail"

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react"
import { Check, ChevronDown, Clock3, CornerDownLeft, History, Minus } from "lucide-react"

import {
  isArchiveNode,
  normalizeNodeName,
  show,
  showNodeName,
} from "@/lib/jinbankuai/fields"
import { showHours, styleTiming } from "@/lib/jinbankuai/flow-timing"
import { flowDisplayNodes, type FlowDisplayNode } from "@/lib/jinbankuai/flow-display"
import { ownerNames } from "@/lib/jinbankuai/owners"
import { isProductPickingNode } from "@/lib/jinbankuai/buyer-picking"
import { showDate, showRecordTime } from "@/lib/jinbankuai/style-detail"
import type { NodeStatus, StyleItem, TimelineItem } from "@/lib/jinbankuai/types"
import { OwnerBadge, OwnerBadges } from "./owner-badges"
import { StockSnapshotView } from "./stock-snapshot"
import { FlowTrack } from "./flow-track"
import { NodeHoverCard } from "./node-hover-card"
import { OverdueHours } from "./overdue-hours"
import { StepTimeline } from "./step-timeline"
import { StepOwners } from "./step-owners"
import { PickingCompletionRecord } from "./picking-completion-record"

const STATUS: Record<
  NodeStatus | "historical",
  { label: string; marker: string; text: string }
> = {
  done: {
    label: "已完成",
    marker: "border-success bg-success text-primary-foreground",
    text: "text-success",
  },
  historical: {
    label: "历史进度待核对",
    marker: "border-border border-dashed bg-muted text-muted-foreground",
    text: "text-muted-foreground",
  },
  current: {
    label: "当前环节",
    marker: "border-warning bg-warning text-[color:var(--warning-foreground)]",
    text: "text-foreground font-medium",
  },
  pending: {
    label: "待进入",
    marker: "border-border bg-card text-muted-foreground",
    text: "text-muted-foreground",
  },
  skipped: {
    label: "暂无记录 / 跳过",
    marker: "border-border border-dashed bg-muted text-muted-foreground",
    text: "text-muted-foreground italic",
  },
  failed: {
    label: "未通过",
    marker: "border-danger bg-danger text-[color:var(--danger-foreground)]",
    text: "text-danger",
  },
}
const NODE_KIND: Record<string, string> = {
  auto: "自动同步",
  confirm: "确认环节",
  manual: "手工登记",
}

const HISTORICAL_PROGRESS = new Map([
  ["progress", "旧流程按主档当前节点推算。此环节暂无单独的完成记录。"],
  ["log", "有历史节点日志。此环节暂无单独的完成结论。"],
  ["data", "有历史到货或入库数据。此环节的完成结果待核对。"],
  ["terminal", "旧主档将整款标为已完成。入库上架的库存核验记录待核对。"],
])

const VERIFIED_COMPLETION = new Map([
  ["product_archive", "中台商品档案已核验"],
  ["purchase_order", "有效采购单已核验"],
  ["photo_sample_workbook", "样品表已核验"],
  ["purchase_edit_log", "采购首单摘要已核验"],
  ["photography_directory", "摄影目录已核验"],
  ["completion_directory", "成品目录已核验"],
  ["inventory_available", "库存可用数已核验"],
  ["feishu_sample_group", "飞书确认样群已核验"],
])

function historicalProgress(item: TimelineItem) {
  if (item.status !== "done" || item.buyer_submission) return null
  return HISTORICAL_PROGRESS.get(item.done_source ?? "") ?? null
}

function displayStatus(item: TimelineItem) {
  return historicalProgress(item) ? "historical" : item.status
}

const mobileFlowQuery = "(max-width: 767px), (orientation: landscape) and (max-height: 500px) and (max-width: 1023px)"
function subscribeToMobileFlow(onChange: () => void) {
  const media = window.matchMedia(mobileFlowQuery)
  media.addEventListener("change", onChange)
  return () => media.removeEventListener("change", onChange)
}

function nodeStatusLabel(item: FlowDisplayNode) {
  const status = displayStatus(item)
  if (status === "historical") return STATUS.historical.label
  const verified = VERIFIED_COMPLETION.get(item.done_source ?? "")
  if (status === "done" && verified) return `已完成 · ${verified}`
  if (item.review_source && item.status === "pending") return "流转待接入"
  if (item.lane !== "independent") return STATUS[status].label
  return (
    item.display_status ??
    {
      done: "已完成",
      current: "进行中",
      pending: "待处理",
      skipped: "暂无记录 / 跳过",
      failed: "未通过",
    }[item.status]
  )
}

/** 流程图只读：主线显示名称与圆圈，悬浮卡查看记录，业务办理统一进入我的待办。 */
export function StyleTimeline({
  timeline,
  styleNo,
  embedded = false,
  visible = true,
  currentNode,
  timingStyle,
  layout = "horizontal",
}: {
  timeline: TimelineItem[]
  styleNo?: string
  embedded?: boolean
  /** 总览收起时立即关闭 portal 浮卡，保留流程布局供退出动画使用。 */
  visible?: boolean
  currentNode?: string | null
  timingStyle?: StyleItem
  /** 详情框架复用同一批只读节点，仅切换阅读布局。 */
  layout?: "horizontal" | "workspace"
}) {
  const headingId = useId()
  const mobileFlow = useSyncExternalStore(subscribeToMobileFlow, () => window.matchMedia(mobileFlowQuery).matches, () => false)
  const [selection, setSelection] = useState<{
    styleNo?: string
    nodeNo: string
  } | null>(null)
  const ordered = flowDisplayNodes(timeline)
  const nodeListRef = useRef<HTMLDivElement>(null)
  const mobileNodeListRef = useRef<HTMLDivElement>(null)
  const selectedNode =
    ordered.find(
      (item) =>
        selection?.styleNo === styleNo && selection?.nodeNo === item.node_no,
    ) ??
    ordered.find(
      (item) =>
        item.node_name === currentNode ||
        item.source_nodes?.some((source) => source.node_name === currentNode),
    ) ??
    ordered.find((item) => item.status === "current") ??
    ordered[0]

  useEffect(() => {
    const list = layout === "workspace" ? nodeListRef.current : mobileNodeListRef.current
    const button = list?.querySelector<HTMLElement>('[data-selected="true"]')
    if (list?.clientHeight && button) {
      const box = button.getBoundingClientRect()
      const viewport = list.getBoundingClientRect()
      if (box.top < viewport.top || box.bottom > viewport.bottom)
        list.scrollTop += box.top - viewport.top - 12
    }
  }, [layout, mobileFlow, selectedNode?.node_no])

  useEffect(() => {
    setSelection(null)
  }, [mobileFlow])

  useEffect(() => {
    if (!visible) setSelection(null)
  }, [visible])

  function isCurrentRecord(item: FlowDisplayNode) {
    return (
      normalizeNodeName(item.node_name) ===
        normalizeNodeName(currentNode ?? "") ||
      item.source_nodes?.some(
        (source) =>
          normalizeNodeName(source.node_name) ===
          normalizeNodeName(currentNode ?? ""),
      )
    )
  }

  function duration(item: FlowDisplayNode) {
    if (timingStyle && isCurrentRecord(item)) {
      const value = styleTiming(timingStyle).stay
      return { value, unit: "小时", text: showHours(value) }
    }
    if (item.hours != null) {
      return { value: item.hours, unit: "小时", text: showHours(item.hours) }
    }
    // 当前接口的历史节点只有 days，不能乘 24 假装获得了小时精度。
    return {
      value: item.days,
      unit: "天",
      text: item.days == null ? "—" : `${item.days} 天（历史记录）`,
    }
  }

  function isOverdue(item: FlowDisplayNode) {
    if (item.status !== "current" || normalizeNodeName(item.node_name) === "采购") return false
    return isCurrentRecord(item) && timingStyle
      ? styleTiming(timingStyle).isOverdue
      : item.is_stuck === true
  }

  function nodeView(item: FlowDisplayNode) {
    const state = displayStatus(item)
    const status = STATUS[state]
    const statusLabel = nodeStatusLabel(item)
    const names = ownerNames(item.owner, item.owners).join("、")
    const personLabel = normalizeNodeName(item.node_name) === "买手收板"
      ? item.buyer_submission_conflict
        ? "提报关联异常，请核实"
        : item.buyer_submission
          ? `提报人：${item.buyer_submission.actor.name || "未记录"}，提交时间：${showRecordTime(item.buyer_submission.submitted_at)}`
          : "暂无提报账号记录"
      : isProductPickingNode(item.node_name)
        ? item.picking_decision?.decision === "accept"
          ? `完成人：${item.picking_decision.actor.name || "未记录"}`
          : "暂无选款完成记录"
        : `负责人：${names || "待补充"}`
    const name = showNodeName(item.node_name)
    const overdue = isOverdue(item)
    const elapsed = normalizeNodeName(item.node_name) === "买手收板"
      ? { ...duration(item), value: null }
      : duration(item)
    const overdueHours = timingStyle && isCurrentRecord(item)
      ? styleTiming(timingStyle).overdue
      : item.overdue_hours
    const label = `${name}，${item.lane === "independent" || item.lane === "parallel" ? "独立并行，" : ""}${statusLabel}${elapsed.value == null ? "" : `，停留 ${elapsed.text}`}${overdue ? `，超期 ${showHours(overdueHours)}` : ""}，${personLabel}`
    const marker =
      state === "historical" ? <History className="size-5" /> :
      (state === "done" || state === "current") &&
      elapsed.value != null ? (
        <span className="tabular flex flex-col items-center gap-0.5 leading-none font-semibold">
          <span className="text-[15px]">{elapsed.value}</span>
          <span className="text-[10px] font-medium opacity-80">
            {elapsed.unit}
          </span>
        </span>
      ) : state === "done" ? (
        <Check className="size-5" strokeWidth={2.5} />
      ) : state === "current" ? (
        <Clock3 className="size-5" />
      ) : (
        <Minus className="size-4" />
      )
    return (
      <NodeHoverCard
        name={name}
        label={label}
        current={item.status === "current"}
        overdue={overdue}
        marker={marker}
        markerClassName={
          overdue
            ? "border-danger bg-danger text-[color:var(--danger-foreground)]"
            : status.marker
        }
        open={
          visible &&
          selection?.styleNo === styleNo &&
          selection?.nodeNo === item.node_no
        }
        locked={!visible}
        onOpenChange={(open) => {
          setSelection((current) =>
            open
              ? { styleNo, nodeNo: item.node_no }
              : current?.styleNo === styleNo && current?.nodeNo === item.node_no
                ? null
                : current,
          )
        }}
      >
        {nodeDetails(item)}
      </NodeHoverCard>
    )
  }

  function nodeDetails(selected: FlowDisplayNode) {
    const state = displayStatus(selected)
    const historic = historicalProgress(selected)
    const picking = isProductPickingNode(selected.node_name)
    const buyerPicking = normalizeNodeName(selected.node_name) === "买手收板"
    const archive = isArchiveNode(selected.node_name)
    const materials = selected.node_name === "资料收集"
    const sampleArrived = selected.status === "done" && selected.done_source === "photo_sample_workbook"
    const threeParty = selected.node_name === "三方审版"
    const reviewConclusion = ["审版结论", "下单审批"].includes(selected.node_name)
    const simpleOwnerNode = materials || threeParty || reviewConclusion || archive || ["采购", "登记QC", "试穿/签署确认样", "试穿", "签署确认样", "拍照样", "拍摄", "视觉制作", "条码预打", "出货/质检", "出货", "质检", "入库上架"].includes(selected.node_name)
    const standaloneNode = ["拍照样", "出货/质检", "三方审版"].includes(
      normalizeNodeName(selected.node_name),
    )
    const singleStep =
      !buyerPicking &&
      !simpleOwnerNode &&
      !archive &&
      selected.steps.length === 1 &&
      !selected.steps[0].migration_pending
        ? selected.steps[0]
        : null
    const currentTiming =
      !!timingStyle &&
      isCurrentRecord(selected) &&
      styleTiming(timingStyle).stay != null
    const recordTime = currentTiming
      ? timingStyle.node_enter_time
      : selected.enter_time
    return (
      <div className="px-5 py-4">
        <header className="border-border -mx-5 mb-4 border-b px-5 pr-12 pb-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-sm font-semibold">
              {showNodeName(selected.node_name)}
            </h3>
            <span
              className={`inline-flex items-center gap-1.5 text-xs ${singleStep ? "text-muted-foreground" : STATUS[state].text}`}
            >
              {!singleStep && (
                <span
                  aria-hidden="true"
                  className={`size-1.5 rounded-full border ${STATUS[state].marker}`}
                />
              )}
              {singleStep && !historic ? singleStep.status : nodeStatusLabel(selected)}
            </span>
          </div>
          {!buyerPicking && !picking && !simpleOwnerNode && (
            <p className="text-muted-foreground mt-1.5 flex gap-3 text-xs">
              <span>{NODE_KIND[selected.kind] ?? selected.kind}</span>
              {selected.lane === "parallel" && <span>独立并行</span>}
              {selected.lane === "independent" && <span>独立并行</span>}
            </p>
          )}
          {selected.node_name === "三方审版" && selected.lane === "independent" && (
            <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
              商品组选款通过后与资料收集同时开启，独立执行。
            </p>
          )}
          {["拍照样", "条码预打"].includes(selected.node_name) && (
            <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
              试穿/签署确认样通过后，拍照样和条码预打并行开启。
              {selected.node_name === "拍照样" && " 系统根据样品表的「拍照样是否已到」核验到样。"}
              {selected.node_name === "条码预打" && selected.status !== "done" && " 系统核验采购首单的摘要修改记录。"}
            </p>
          )}
          {selected.review_source && (
            <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
              {selected.node_name === "三方审版" ? "新环节状态及流转待后端接入。" : "当前展示原步骤记录，新环节的流转和时间待后端接入。"}
            </p>
          )}
        </header>
        {(buyerPicking || picking || simpleOwnerNode) && (
          <dl className="bg-muted/50 rounded-lg p-3 text-xs">
            <dt className="text-muted-foreground">{sampleArrived ? "拍照样到样日期" : "记录时间"}</dt>
            <dd className="tabular mt-1 font-medium">
              {sampleArrived
                ? selected.completion_time_precision === "datetime"
                  ? showRecordTime(selected.leave_time)
                  : showDate(selected.leave_time)
                : showRecordTime(buyerPicking ? selected.buyer_submission?.submitted_at : picking ? selected.picking_decision?.decided_at : selected.review_source ? selected.steps[0]?.done_at : selected.enter_time)}
            </dd>
          </dl>
        )}
        {simpleOwnerNode && selected.standard_hours != null && (
          <dl className="bg-muted/50 grid grid-cols-2 gap-3 rounded-lg p-3 text-xs">
            <div>
              <dt className="text-muted-foreground">标准时长</dt>
              <dd className="tabular mt-1 font-medium">{showHours(selected.standard_hours)}</dd>
            </div>
            {selected.status === "current" && selected.overdue_hours != null && (
              <div>
                <dt className="text-muted-foreground">超期 / 剩余</dt>
                <dd className="mt-1"><OverdueHours hours={selected.overdue_hours} /></dd>
              </div>
            )}
          </dl>
        )}
        {!buyerPicking && !picking && !simpleOwnerNode && !selected.procurement_pending && !singleStep && (
          <dl className="bg-muted/50 grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg p-3 text-xs">
            <div>
              <dt className="text-muted-foreground">
                {currentTiming ? "当前计时起点" : "记录时间"}
              </dt>
              <dd className="tabular mt-1 font-medium">
                <time dateTime={recordTime ?? undefined}>
                  {showDate(recordTime)}
                </time>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                {timingStyle && isCurrentRecord(selected)
                  ? "停留时长"
                  : "历史停留（天）"}
              </dt>
              <dd className="tabular mt-1 font-medium">
                {duration(selected).text}
              </dd>
            </div>
            {timingStyle && isCurrentRecord(selected) && (
              <div>
                <dt className="text-muted-foreground">标准时长</dt>
                <dd className="tabular mt-1 font-medium">
                  {showHours(styleTiming(timingStyle).standard)}
                </dd>
              </div>
            )}
            {timingStyle && isCurrentRecord(selected) && (
              <div className="col-span-2">
                <dt className="text-muted-foreground">超期 / 剩余</dt>
                <dd className="mt-1">
                  <OverdueHours hours={styleTiming(timingStyle).overdue} />
                </dd>
              </div>
            )}
          </dl>
        )}
        {!buyerPicking && !picking && !simpleOwnerNode && currentTiming &&
          selected.enter_time &&
          showDate(selected.enter_time) !== showDate(recordTime) && (
            <p className="text-muted-foreground mt-3 text-xs">
              历史节点记录日期：{showDate(selected.enter_time)}
              ；本次停留按当前计时起点统计。
            </p>
          )}
        {historic && <p className="text-muted-foreground mt-3 text-xs leading-relaxed">{historic}</p>}
        {buyerPicking && (
          <div className="mt-4 space-y-3 text-xs" aria-label="买手提报记录">
            {selected.buyer_submission_conflict ? (
              <p className="text-muted-foreground">提报关联异常，请核实</p>
            ) : selected.buyer_submission ? (
              <div className="space-y-1">
                <div className="flex items-center gap-3"><span className="text-muted-foreground">提报人</span>{selected.buyer_submission.actor.name ? <OwnerBadge name={selected.buyer_submission.actor.name} avatarUrl={selected.buyer_submission.actor.avatar_url} /> : <span>未记录</span>}</div>
              </div>
            ) : <p className="text-muted-foreground">暂无提报账号记录</p>}
          </div>
        )}
        {simpleOwnerNode && (
          <div className="mt-4 flex items-center gap-3 text-xs">
            <span className="text-muted-foreground">负责人</span>
            <OwnerBadges owner={selected.owner} owners={selected.owners} label="负责人" align="start" />
          </div>
        )}
        {!buyerPicking && !picking && !simpleOwnerNode && !selected.procurement_pending && (
          <div className="mt-4">
            <p className="text-muted-foreground mb-2 text-xs">环节负责人</p>
            <OwnerBadges
              owner={selected.owner}
              owners={selected.owners}
              align="start"
            />
          </div>
        )}
        {picking && (
          <div className="mt-4 space-y-3 text-xs">
            {selected.picking_decision?.decision === "accept" ? (
              <PickingCompletionRecord completion={selected.picking_decision} showTime={false} />
            ) : <p className="text-muted-foreground">暂无选款完成记录</p>}
          </div>
        )}
        {singleStep && !picking && (
          <div className="mt-4 space-y-2">
              <>
                <StepOwners
                  owners={singleStep.owners}
                  source={singleStep.owner_source}
                />
                <p className="text-muted-foreground tabular text-xs">
                  完成时间：
                  {singleStep.done_at
                    ? showRecordTime(singleStep.done_at)
                    : "暂无记录"}
                </p>
              </>
          </div>
        )}
        {selected.procurement_pending && (
          <div className="text-muted-foreground mt-3 text-xs leading-relaxed">
            <p>
              采购已按新流程展示，环节日期与负责人待后台迁移；小步骤保留各自原始记录。
            </p>
            <details className="mt-2">
              <summary className="focus-visible:ring-ring cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:outline-none">
                查看合并前环节记录
              </summary>
              <ul className="mt-2 space-y-3">
                {selected.source_nodes?.map((source) => (
                  <li key={source.node_no} className="space-y-1.5">
                    <p>
                      {source.node_name} · {STATUS[displayStatus(source)].label}
                    </p>
                    <p className="tabular">
                      记录时间：{showDate(source.enter_time)} · 停留{" "}
                      {source.days === null ? "—" : `${source.days} 天`}
                    </p>
                    <p>环节负责人</p>
                    <OwnerBadges
                      owner={source.owner}
                      owners={source.owners}
                      align="start"
                    />
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )}
        {selected.is_backflow && (
          <p className="text-muted-foreground mt-3 flex items-center gap-1.5 text-xs">
            <CornerDownLeft aria-hidden="true" className="size-3.5" />
            有回流记录
          </p>
        )}
        {selected.node_no === "15" && (
          <div className="border-border mt-4 border-t pt-3">
            <h4 className="text-muted-foreground mb-2 text-xs font-medium">
              当前库存快照
            </h4>
            {selected.stock ? (
              <StockSnapshotView stock={selected.stock} />
            ) : (
              <p className="text-muted-foreground text-xs">暂无库存快照</p>
            )}
          </div>
        )}
        {!buyerPicking && !picking && !simpleOwnerNode && !archive && (
          <section
            className="border-border mt-4 border-t pt-3"
            aria-label={
              standaloneNode ? "环节单据" : "节点小步骤与单据"
            }
          >
            {!singleStep && !standaloneNode && (
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h4 className="text-sm font-medium">
                  {picking ? "选款记录" : "小步骤"}
                </h4>
                <span className="text-muted-foreground text-xs">
                  {selected.steps.length} 个步骤 · {selected.documents.length}{" "}
                  类单据
                </span>
              </div>
            )}
            {!singleStep && !standaloneNode && (
              <div className="mt-3">
                <StepTimeline
                  steps={selected.steps}
                  completionByAccount={picking}
                  pickingCompletion={selected.picking_decision}
                  labels={Object.fromEntries(
                    selected.steps.map((step) => [
                      step.name,
                      step.display_name ?? step.name,
                    ]),
                  )}
                />
              </div>
            )}
            {selected.documents.length > 0 && (
              <details className="group border-border mt-4 border-t pt-3">
                <summary className="focus-visible:ring-ring flex cursor-pointer list-none items-center gap-2 rounded-sm text-xs font-medium focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                  <ChevronDown
                    aria-hidden="true"
                    className="size-3.5 transition-transform group-open:rotate-180"
                  />
                  查看单据记录
                </summary>
                <div className="min-w-0">
                  <ul className="divide-border mt-1 divide-y">
                    {selected.documents.map((doc) => (
                      <li key={doc.code} className="space-y-1 py-2 text-xs">
                        <div className="flex flex-wrap justify-between gap-2">
                          <span>
                            {doc.code} · {doc.name}
                          </span>
                          <span className="text-muted-foreground">
                            {doc.exists ? "已登记" : "暂无记录"}
                          </span>
                        </div>
                        {doc.exists && (
                          <>
                            <p className="text-muted-foreground break-all">
                              单号：{show(doc.doc_no)}
                            </p>
                            <p className="tabular text-muted-foreground">
                              记录时间：{showRecordTime(doc.created_at)}
                            </p>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            )}
            {!picking && <p className="text-muted-foreground mt-3 text-xs">
              此处仅展示流程记录，业务办理统一在我的待办进行。
            </p>}
          </section>
        )}
      </div>
    )
  }

  function renderVerticalNodes(selected: FlowDisplayNode, mobile = false) {
    return (
    <>
      <div
        className="detail-node-list"
        ref={mobile ? mobileNodeListRef : nodeListRef}
        role="region"
        aria-label="流程节点列表，可上下滚动"
        tabIndex={0}
      >
        <ol className="detail-node-track">
          {ordered.map((item) => (
            <li key={item.node_no} data-lane={item.lane}>
              <button
                type="button"
                className="detail-node-button"
                data-selected={selected.node_no === item.node_no}
                aria-pressed={selected.node_no === item.node_no}
                onClick={() =>
                  setSelection({ styleNo, nodeNo: item.node_no })
                }
              >
                <span
                  aria-hidden="true"
                  className={`detail-node-dot border ${STATUS[displayStatus(item)].marker}`}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">
                      {showNodeName(item.node_name)}
                    </span>
                    <span
                      className={`text-xs ${STATUS[displayStatus(item)].text}`}
                    >
                      {nodeStatusLabel(item)}
                    </span>
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {item.lane === "independent"
                      ? "独立并行 · 不阻塞主线"
                      : item.lane === "parallel"
                        ? "独立并行"
                        : (item.stage_name ?? "环节记录")}
                    {item.enter_time
                      ? ` · ${showDate(item.enter_time)}`
                      : ""}
                  </span>
                  {mobile && item.start_requirements && item.start_requirements.length > 0 && (
                    <span className="text-muted-foreground text-xs break-words">
                      前置环节：{item.start_requirements.map((code) =>
                        showNodeName(ordered.find((node) => node.node_no === code)?.node_name ?? code),
                      ).join("、")}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="detail-node-content" key={selected.node_no}>
        {nodeDetails(selected)}
      </div>
    </>
    )
  }

  if (layout === "workspace") {
    return (
      <aside
        id="timeline"
        className="surface-panel detail-process"
        aria-labelledby={headingId}
      >
        <header className="border-border flex flex-wrap items-center justify-between gap-2 border-b px-4 py-4">
          <h2 id={headingId} className="text-base font-semibold">流程与节点</h2>
          <span className="text-muted-foreground text-xs">{ordered.length} 个环节</span>
        </header>
        {selectedNode ? renderVerticalNodes(selectedNode) : (
          <p className="text-muted-foreground px-4 py-10 text-sm">
            该款暂无环节记录
          </p>
        )}
      </aside>
    )
  }

  return (
    <section
      id={embedded ? undefined : "timeline"}
      className={
        embedded
          ? "min-w-0"
          : "surface-panel min-w-0 scroll-mt-5 overflow-hidden"
      }
      aria-labelledby={embedded ? undefined : headingId}
      aria-label={embedded ? "全部环节状态" : undefined}
    >
      <div className="border-border border-b px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div>
            {!embedded && (
              <h2 id={headingId} className="text-base font-semibold">
                款流程总览
              </h2>
            )}
            <p className="text-muted-foreground mt-1 text-xs">
              {!embedded && styleNo ? `${displayStyleNo(styleNo)} · ` : ""}
              {mobileFlow ? "点击节点查看记录" : "入库上架后完成 · 悬停圆圈查看详情，点击可停留；并行环节上下排列"}
            </p>
          </div>
          <ul
            className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-2 text-xs"
            aria-label="环节状态图例"
          >
            {Object.entries(STATUS).map(([key, status]) => (
              <li key={key} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`size-2.5 rounded-full border ${status.marker}`}
                />
                {status.label}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {ordered.length === 0 ? (
        <p className="text-muted-foreground px-4 py-10 text-center text-sm">
          该款暂无环节记录
        </p>
      ) : (
        <>
          {mobileFlow ? (
            selectedNode && <div className="min-w-0">{renderVerticalNodes(selectedNode, true)}</div>
          ) : (
            <div className="hidden px-3 pt-4 pb-2 md:block">
              <FlowTrack nodes={ordered} renderNode={nodeView} />
            </div>
          )}
        </>
      )}
    </section>
  )
}
