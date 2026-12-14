"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ArrowUpRight, ChevronUp, RefreshCw } from "lucide-react"

import { Button, buttonClassName } from "@/components/ui/button"
import { ApiError, getStyleTimeline } from "@/lib/jinbankuai/api"
import { STAGES, show, showNodeName } from "@/lib/jinbankuai/fields"
import { FLOW_DISPLAY_NODES } from "@/lib/jinbankuai/flow-display"
import { assertStyleTimeline, displayStyleNo } from "@/lib/jinbankuai/style-detail"
import type { StyleTimelineData } from "@/lib/jinbankuai/types"

import { StyleTimeline } from "./style-timeline"
import { FlowTrack } from "./flow-track"
import { PermanentStyleIdentity } from "./permanent-style-identity"

type PreviewState =
  | { styleNo: string | null; status: "loading" }
  | { styleNo: string; status: "success"; detail: StyleTimelineData }
  | { styleNo: string; status: "error"; message: string }

export function StyleProgressPreview({
  styleNo,
  listLoading,
  onOpenDetail,
  refreshVersion = 0,
  onCollapse,
}: {
  styleNo: string | null
  listLoading: boolean
  onOpenDetail: () => void
  refreshVersion?: number
  onCollapse?: () => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<PreviewState>({
    styleNo,
    status: "loading",
  })

  useEffect(() => {
    if (!styleNo) return
    const controller = new AbortController()
    let active = true
    setState({ styleNo, status: "loading" })

    getStyleTimeline(styleNo, { signal: controller.signal })
      .then((data) => {
        if (!active) return
        setState({
          styleNo,
          status: "success",
          detail: assertStyleTimeline(data, styleNo),
        })
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return
        setState({
          styleNo,
          status: "error",
          message:
            error instanceof ApiError ? error.message : "流程加载失败，请重试",
        })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [styleNo, attempt, refreshVersion])

  // 收起时保留最后一款的布局，网格从实际内容高度平滑过渡到零。
  // 请求仍只由 styleNo 驱动；收起立即取消请求，不加载历史缓存款。
  const expanded = styleNo !== null
  const renderedStyleNo = styleNo ?? state.styleNo
  const current: PreviewState =
    state.styleNo === renderedStyleNo
      ? state
      : { styleNo: renderedStyleNo, status: "loading" }

  return (
    <section
      id="style-flow-preview"
      className="surface-panel min-w-0 scroll-mt-5 overflow-hidden"
      aria-labelledby="style-flow-preview-title"
      aria-busy={expanded && current.status === "loading"}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2
            id="style-flow-preview-title"
            tabIndex={-1}
            className="focus-visible:ring-ring flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-sm text-base font-semibold focus-visible:ring-2 focus-visible:outline-none"
          >
            款流程总览
            {styleNo && (
              <span className="font-mono text-sm font-medium break-all">
                {displayStyleNo(styleNo, current.status === "success" ? current.detail.style.is_archived : undefined)}
              </span>
            )}
          </h2>
          <div
            className="flow-preview-panel"
            data-expanded={expanded}
            aria-hidden={!expanded}
          >
            <div className="min-h-0 overflow-hidden">
              {current.status === "success" && (
                <div className="text-muted-foreground mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  <PermanentStyleIdentity
                    value={current.detail.style.permanent_style_id}
                  />
                  <span>
                    当前节点：{showNodeName(current.detail.style.current_node)}
                  </span>
                  <span>
                    流程状态：{show(current.detail.style.flow_status)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
        {styleNo ? (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              variant="ghost"
              disabled={current.status === "loading"}
              onClick={() => {
                setState({ styleNo, status: "loading" })
                setAttempt((value) => value + 1)
              }}
              aria-label={`刷新 ${displayStyleNo(styleNo)} 的流程`}
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              刷新
            </Button>
            <Link
              href={`/jinbankuai/styles/${encodeURIComponent(current.status === "success" && current.detail.style.is_archived === false && current.detail.style.permanent_style_id ? current.detail.style.permanent_style_id : styleNo)}`}
              onClick={onOpenDetail}
              className={`${buttonClassName} border-border hover:bg-muted border`}
            >
              查看款详情
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </Link>
            {onCollapse && (
              <Button
                variant="ghost"
                aria-expanded={expanded}
                aria-controls="style-flow-preview-content"
                onClick={onCollapse}
              >
                <ChevronUp aria-hidden="true" className="size-4" />
                收起流程
              </Button>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground self-center text-xs">
            已收起，点击下方任意一行查看对应流程
          </p>
        )}
      </header>

      <div
        id="style-flow-preview-content"
        className="flow-preview-panel"
        data-expanded={expanded}
        aria-hidden={!expanded}
        inert={!expanded}
      >
        <div className="min-h-0 overflow-hidden">
          {renderedStyleNo && (
            <div className="border-border border-t">
              {(listLoading || current.status === "loading") && (
                <FlowLoading styleNo={renderedStyleNo} />
              )}
              {!listLoading && current.status === "error" && (
                <div role="alert" className="space-y-3 px-5 py-6">
                  <p className="text-danger text-sm">{current.message}</p>
                  <Button
                    variant="outline"
                    onClick={() => {
                      if (!styleNo) return
                      setState({ styleNo, status: "loading" })
                      setAttempt((value) => value + 1)
                    }}
                  >
                    重新加载流程
                  </Button>
                </div>
              )}
              {!listLoading && current.status === "success" && (
                <StyleTimeline
                  key={renderedStyleNo}
                  timeline={current.detail.timeline}
                  styleNo={renderedStyleNo}
                  visible={expanded}
                  currentNode={current.detail.style.current_node}
                  timingStyle={current.detail.style}
                  embedded
                />
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

function FlowLoading({ styleNo }: { styleNo: string | null }) {
  const nodes = FLOW_DISPLAY_NODES.map((node) => ({
    ...node,
    node_no: node.no,
    stage_name:
      STAGES.find((stage) => stage.no === node.stage)?.name ?? "未分组",
    lane: node.lane ?? "main",
    branch_from: node.branch_from,
  }))
  return (
    <div>
      <p
        role="status"
        className="border-border text-muted-foreground border-b px-4 py-3 text-xs sm:px-5"
      >
        {styleNo ? `正在读取 ${displayStyleNo(styleNo)} 的全部环节…` : "正在读取款列表与流程…"}
      </p>
      <div aria-hidden="true" className="mobile-hide-flow-skeleton hidden px-3 pt-4 pb-1 md:block" inert>
        <FlowTrack
          nodes={nodes}
          renderNode={(node) => (
            <div className="flex flex-col items-center gap-1 px-1 py-2 text-xs">
              <span className="text-muted-foreground flex h-7 items-center">
                {showNodeName(node.name)}
              </span>
              <span
                data-flow-marker
                className="bg-muted my-1 size-11 rounded-full motion-safe:animate-pulse"
              />
            </div>
          )}
        />
      </div>
    </div>
  )
}
