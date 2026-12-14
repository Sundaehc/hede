"use client"

import { ZoomableImage } from "@/components/jinbankuai/ui/zoomable-image"

import { useEffect, useState, type ReactNode } from "react"
import { ImageIcon } from "lucide-react"

import { OwnerBadges } from "@/components/jinbankuai/owner-badges"
import { PermanentStyleIdentity } from "@/components/jinbankuai/permanent-style-identity"
import { TaskFlowSteps } from "@/components/jinbankuai/task-flow-steps"
import { ApiError, getStyle } from "@/lib/jinbankuai/api"
import { show, showNodeName } from "@/lib/jinbankuai/fields"
import { showHours } from "@/lib/jinbankuai/flow-timing"
import { assertStyleDetail, displayStyleNo, showRecordTime } from "@/lib/jinbankuai/style-detail"
import { styleImageCandidates } from "@/lib/jinbankuai/style-image"
import type { StyleDetail, StyleImage, TaskStepItem } from "@/lib/jinbankuai/types"

type StyleLoad = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; detail: StyleDetail }

export function useTaskStyleDetail(task: TaskStepItem | null) {
  const styleNo = task?.style_no
  const permanentId = task?.permanent_style_id
  const revision = task?.workflow_version === 2 ? task.workflow_revision : null
  const nodeNo = task?.node_no
  const [state, setState] = useState<StyleLoad>({ status: "loading" })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!styleNo) return
    const controller = new AbortController()
    const reference = permanentId || styleNo
    void getStyle(reference, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      const detail = assertStyleDetail(result, reference)
      if (detail.style.style_no !== styleNo ||
        (permanentId && detail.style.permanent_style_id?.toLowerCase() !== permanentId.toLowerCase())) {
        throw new ApiError("款式信息已变更，请关闭窗口后刷新待办。", 409)
      }
      if (revision != null && nodeNo && !detail.timeline.some((node) =>
        node.node_no === nodeNo && node.status === "current" && node.workflow_revision === revision,
      )) {
        throw new ApiError("待办环节已变更，请关闭窗口后刷新待办。", 409)
      }
      setState({ status: "ready", detail })
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setState({ status: "error", message: error instanceof ApiError ? error.message : "款详情加载失败，请重试。" })
      }
    })
    return () => controller.abort()
  }, [styleNo, permanentId, revision, nodeNo, attempt])

  return { state, retry: () => { setState({ status: "loading" }); setAttempt((value) => value + 1) } }
}

export function TaskStyleSummary({ detail, task }: { detail: StyleDetail; task: TaskStepItem }) {
  const { style, missing } = detail
  const styleNo = displayStyleNo(style.style_no, style.is_archived)

  return (
    <div className="space-y-5 text-sm">
      <section aria-label="款式信息" className="grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-6">
        <TaskSummaryImage styleNo={styleNo} image={style.image} />
        <div className="min-w-0 space-y-3">
          <div>
            <h3 className="break-words text-xl font-semibold">{styleNo}</h3>
            <div className="mt-1"><PermanentStyleIdentity value={style.permanent_style_id} /></div>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <Field label="品牌">{show(style.brand_name)}</Field>
            <Field label="内部货号">{show(style.inner_no)}</Field>
            <Field label="买手">{show(style.buyer)}</Field>
            <Field label="工厂">{show(style.factory)}</Field>
            <Field label="成本">{show(style.cost)}</Field>
            <Field label="渠道">{show(style.channel)}</Field>
          </dl>
          {missing.length > 0 && <p className="text-muted-foreground break-words text-xs">待补信息：{missing.join("、")}</p>}
        </div>
      </section>
      <section aria-label="待办进度" className="border-border border-y py-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">本条待办</h3>
          <span className={task.is_overdue ? "text-danger" : "text-muted-foreground"}>{show(task.business_status)}</span>
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="待办环节"><TaskFlowSteps task={task} /></Field>
          <Field label="商品当前节点">{showNodeName(style.current_node)}</Field>
          <Field label="待办负责人"><OwnerBadges owner={task.owner} owners={task.owners} align="start" /></Field>
          <Field label="进入时间">{showRecordTime(task.enter_at)}</Field>
          <Field label="待办已停留">{showHours(task.stay_hours)}</Field>
        </dl>
      </section>
    </div>
  )
}

function TaskSummaryImage({ styleNo, image }: { styleNo: string; image?: StyleImage | null }) {
  const urls = styleImageCandidates(image, false).map(({ src }) => src)
  return <TaskSummaryImageCandidates key={JSON.stringify([styleNo, urls])} styleNo={styleNo} urls={urls} />
}

function TaskSummaryImageCandidates({ styleNo, urls }: { styleNo: string; urls: string[] }) {
  const [index, setIndex] = useState(0)
  const url = urls[index]
  return (
    <div className="border-border bg-muted/40 relative grid h-36 place-items-center overflow-hidden rounded-xl border sm:h-40">
      {url ? (
        <ZoomableImage key={url} src={url} alt={`${styleNo}的鞋图`} className="absolute inset-0 size-full object-contain" decoding="async"
          onError={() => setIndex((current) => current === index ? current + 1 : current)} />
      ) : (
        <span className="text-muted-foreground grid justify-items-center gap-2 text-xs">
          <ImageIcon aria-hidden="true" className="size-5" />{urls.length ? "鞋图暂不可用" : "暂无鞋图"}
        </span>
      )}
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="mt-1 break-words">{children}</dd>
    </div>
  )
}
