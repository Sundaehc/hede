"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { Suspense, use, useEffect, useState } from "react"
import { ArrowLeft, Bell, RefreshCw } from "lucide-react"

import { StyleDetailContent } from "@/components/jinbankuai/style-detail-content"
import { StyleImageThumbnail } from "@/components/jinbankuai/style-image-thumbnail"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"
import { Button, buttonClassName } from "@/components/ui/button"
import { useWorkspaceTabTitle } from "@/components/jinbankuai/workspace-tabs"
import { ApiError, getStyle } from "@/lib/jinbankuai/api"
import { assertStyleDetail, displayStyleNo } from "@/lib/jinbankuai/style-detail"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import type { StyleDetail } from "@/lib/jinbankuai/types"
import { NOTIFICATION_SETTINGS } from "@/lib/jinbankuai/workspace-pages"

type DetailState =
  | { styleNo: string; status: "loading" }
  | { styleNo: string; status: "success"; detail: StyleDetail }
  | { styleNo: string; status: "error"; message: string; notFound: boolean }

function BackToTasks() {
  const path = "/jinbankuai/tasks"
  const returnTo = useSearchParams().get("returnTo")
  if (!returnTo || (returnTo !== path && !returnTo.startsWith(`${path}?`))) return null
  return (
    <Link href={returnTo} className={`${buttonClassName} border-border bg-card hover:bg-muted border`}>
      <ArrowLeft aria-hidden="true" size={16} />返回待办
    </Link>
  )
}

export default function StyleDetailPage({
  params,
}: {
  params: Promise<{ style_no: string }>
}) {
  const { style_no: styleNo } = use(params)
  const [attempt, setAttempt] = useState(0)
  const [imagePreview, setImagePreview] = useState<string | null>(null)
  const [state, setState] = useState<DetailState>({
    styleNo,
    status: "loading",
  })

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setState({ styleNo, status: "loading" })

    getStyle(styleNo, { signal: controller.signal })
      .then((data) => {
        if (!active) return
        const detail = assertStyleDetail(data, styleNo)
        setState({ styleNo, status: "success", detail })
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return
        setState({
          styleNo,
          status: "error",
          message:
            error instanceof ApiError
              ? error.message
              : "款详情加载失败，请重试",
          notFound: error instanceof ApiError && error.status === 404,
        })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [styleNo, attempt])

  const current =
    state.styleNo === styleNo ? state : { styleNo, status: "loading" as const }
  const loading = current.status === "loading"
  const label = current.status === "success"
    ? displayStyleNo(current.detail.style.style_no, current.detail.style.is_archived)
    : null
  useWorkspaceTabTitle(label === "未建档" && IDENTITY_UUID.test(styleNo) ? `未建档款 · ${styleNo.slice(0, 8)}` : label ? `款详情 · ${label}` : null)

  return (
    <div className="app-content-wide detail-page" aria-busy={loading}>
      <header className="page-header">
        <div className="flex min-w-0 items-center gap-4">
          {current.status === "success" && (
            <StyleImageThumbnail
              styleNo={styleNo}
              image={current.detail.style.image}
              disabled={false}
              onPreview={setImagePreview}
            />
          )}
          <div className="min-w-0">
            <h1 className="page-title break-words">
              <span className="font-mono">{label ?? "款详情"}</span>
            </h1>
            <p className="page-subtitle mt-1">查看款信息、环节记录和采购单</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Suspense fallback={null}><BackToTasks /></Suspense>
          {current.status === "success" && (
            <Link
              href={`${NOTIFICATION_SETTINGS}?${new URLSearchParams({
                style: current.detail.style.permanent_style_id ?? current.detail.style.style_no,
              })}`}
              className={`${buttonClassName} border-border bg-card hover:bg-muted border`}
            >
              <Bell aria-hidden="true" size={16} />订阅节点
            </Link>
          )}
          <Button
            variant="outline"
            disabled={loading}
            onClick={() => {
              setState({ styleNo, status: "loading" })
              setAttempt((value) => value + 1)
            }}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            {loading ? "加载中…" : "刷新"}
          </Button>
        </div>
      </header>

      {current.status === "loading" && (
        <section
          className="surface-panel text-muted-foreground px-5 py-12 text-sm"
          role="status"
        >
          正在加载款详情和时间线…
        </section>
      )}

      {current.status === "error" && (
        <section className="surface-panel p-5" role="alert">
          <h2 className="text-base font-semibold">
            {current.notFound ? "未找到该款" : "暂时无法加载款详情"}
          </h2>
          <p className="text-muted-foreground mt-2 text-sm break-words">
            {current.message}
          </p>
          <Button
            variant="outline"
            className="mt-4"
            onClick={() => {
              setState({ styleNo, status: "loading" })
              setAttempt((value) => value + 1)
            }}
          >
            重新加载
          </Button>
        </section>
      )}

      {current.status === "success" && (
        <StyleDetailContent key={styleNo} detail={current.detail} />
      )}
      {imagePreview && (
        <ImagePreviewDialog
          url={imagePreview}
          title={`${styleNo} · 鞋图`}
          onClose={() => setImagePreview(null)}
        />
      )}
    </div>
  )
}
