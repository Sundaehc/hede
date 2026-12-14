"use client"

import { ZoomableImage } from "@/components/jinbankuai/ui/zoomable-image"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { X } from "lucide-react"
import { Badge } from "@/components/jinbankuai/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { cn } from "@/lib/jinbankuai/utils"
import { getBuyerSource, getBuyerStyleLinks } from "@/lib/jinbankuai/api"
import { isBuyerAssetUrl } from "@/lib/jinbankuai/buyer-media"
import { rememberPickingDecision } from "@/lib/jinbankuai/buyer-picking"
import { show } from "@/lib/jinbankuai/fields"
import { displayStyleNo } from "@/lib/jinbankuai/style-detail"
import type {
  BuyerMediaItem,
  BuyerSourceDetail,
  PickingDecision,
} from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function buyerSourceStatus(status: string | null) {
  return (
    (
      {
        table_source_review: "待核实",
        manual_pending: "手动提报待核实",
        missing_image_review: "缺少图片待核实",
        source_excluded: "已排除",
      } as Record<string, string>
    )[status ?? ""] ?? show(status)
  )
}

function SourceImage({
  media,
  index,
  scope,
}: {
  media: BuyerMediaItem
  index: number
  scope: "当前" | "历史" | "状态待核实"
}) {
  const [failed, setFailed] = useState(false)
  if (!isBuyerAssetUrl(media.url))
    return (
      <p className="text-danger text-sm" role="alert">
        第 {index + 1} 张{scope}图片地址不可用
      </p>
    )
  return (
    <figure className="min-w-0">
      {failed ? (
        <p
          className="border-border text-muted-foreground flex min-h-44 items-center justify-center rounded-lg border p-4 text-sm"
          role="alert"
        >
          第 {index + 1} 张{scope}图片加载失败，请刷新资料后重试
        </p>
      ) : (
        <ZoomableImage
          src={media.url}
          alt={`${scope}鞋图 ${index + 1}，可打开原图核对款式与颜色`}
          loading={scope === "当前" ? "eager" : "lazy"}
          width={640}
          height={480}
          className="bg-muted/60 h-72 w-full rounded-lg object-contain sm:h-80"
          onError={() => setFailed(true)}
        />
      )}
      <figcaption className="mt-2 flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <a
          href={media.url}
          target="_blank"
          rel="noopener noreferrer"
          className="focus-visible:ring-ring rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
        >
          打开第 {index + 1} 张{scope}原图（新窗口）
        </a>
        <span className="text-muted-foreground tabular">
          {media.byte_size == null
            ? "大小未知"
            : `${media.byte_size.toLocaleString()} 字节`}
        </span>
      </figcaption>
    </figure>
  )
}

function StyleLinks({ uuid }: { uuid: string }) {
  const load = useCallback(
    (signal: AbortSignal) => getBuyerStyleLinks(uuid, { signal }),
    [uuid],
  )
  const { result, refresh } = useReadResult(load)
  return (
    <div
      className="border-border mt-3 border-t pt-3 text-sm"
      aria-live="polite"
    >
      <h4 className="font-medium">关联款号与来源</h4>
      {result.status === "loading" ? (
        <p role="status" className="mt-2">
          正在核对关联来源…
        </p>
      ) : result.status === "error" ? (
        <div role="alert" className="mt-2">
          <p>{result.message}</p>
          <Button variant="outline" className="mt-2" onClick={refresh}>
            重试关联查询
          </Button>
        </div>
      ) : result.data.length === 0 ? (
        <p className="text-muted-foreground mt-2">暂无关联来源记录</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {result.data.map((item) => (
            <li key={item.source_key} className="break-all">
              <span className="font-mono text-xs">{item.source_key}</span>
              <p className="text-muted-foreground mt-1.5 text-xs">
                {item.style_no ? `关联款 ${displayStyleNo(item.style_no)}` : "尚未关联正式款号"}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function SourceImages({ source }: { source: BuyerSourceDetail }) {
  const current = source.media.filter((media) => media.is_current === true)
  const historical = source.media.filter((media) => media.is_current === false)
  const unknown = source.media.filter(
    (media) => typeof media.is_current !== "boolean",
  )

  function gallery(
    media: BuyerMediaItem[],
    scope: "当前" | "历史" | "状态待核实",
  ) {
    return (
      <div
        className={cn(
          "mt-3 grid min-w-0 gap-5",
          media.length > 1 && "sm:grid-cols-2",
        )}
      >
        {media.map((item, index) => (
          <SourceImage
            key={`${scope}:${item.sha256}:${index}`}
            media={item}
            index={index}
            scope={scope}
          />
        ))}
      </div>
    )
  }

  return (
    <>
      <section className="mt-5" aria-label="当前版本图片">
        <h3 className="font-medium">当前图片（{current.length} 张）</h3>
        {current.length === 0 ? (
          <p className="text-muted-foreground mt-3 text-sm">当前版本暂无图片</p>
        ) : (
          gallery(current, "当前")
        )}
      </section>
      <div className="border-border mt-5 grid gap-4 border-t pt-4 text-sm sm:grid-cols-2">
        <div className="min-w-0">
          <h3 className="text-muted-foreground text-xs font-medium">工厂</h3>
          <p className="mt-2 leading-relaxed break-words whitespace-pre-wrap">
            {show(source.supplier?.name)}
          </p>
        </div>
        <div className="min-w-0">
          <h3 className="text-muted-foreground text-xs font-medium">
            买手文本
          </h3>
          <p className="mt-2 leading-relaxed break-words whitespace-pre-wrap">
            {show(source.buyer_text)}
          </p>
        </div>
      </div>
      {historical.length > 0 && (
        <details className="border-border mt-5 border-t pt-4">
          <summary className="focus-visible:ring-ring cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:outline-none">
            历史图片（{historical.length} 张）
          </summary>
          <p className="text-muted-foreground mt-2 text-xs">
            历史图片保留供追溯，不代表当前款式资料。
          </p>
          {gallery(historical, "历史")}
        </details>
      )}
      {unknown.length > 0 && (
        <section className="mt-5" aria-label="图片状态待核实">
          <h3 className="font-medium">图片状态待核实（{unknown.length} 张）</h3>
          <p className="text-muted-foreground mt-2 text-xs">
            这些图片尚无法区分当前或历史，请刷新资料后核对。
          </p>
          {gallery(unknown, "状态待核实")}
        </section>
      )}
    </>
  )
}

export function BuyerSourceDetailPanel({
  uuid,
  version,
  onClose,
  renderOperations,
  renderSelection,
}: {
  uuid: string
  version: number
  onClose: () => void
  renderOperations: (source: BuyerSourceDetail) => ReactNode
  renderSelection: (source: BuyerSourceDetail, knownDecision?: PickingDecision) => ReactNode
}) {
  const knownDecision = useRef<PickingDecision | undefined>(undefined)
  const [showLinks, setShowLinks] = useState(false)
  const load = useCallback(
    async (signal: AbortSignal) => {
      const source = await getBuyerSource(uuid, { signal })
      if (!signal.aborted)
        knownDecision.current = rememberPickingDecision(
          knownDecision.current,
          source.decision,
        )
      return source
    },
    [uuid, version],
  )
  const { result, refresh } = useReadResult(load)
  const linkedId = result.status === "success" ? result.data.permanent_style_id : null
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    title.current?.focus({ preventScroll: true })
    if (window.innerWidth < 1280)
      title.current?.closest("section")?.scrollIntoView({ block: "start" })
  }, [uuid])

  return (
    <section
      id="buyer-source-detail"
      className="surface-panel min-h-[calc(100svh-2rem)] min-w-0 scroll-mt-4 p-4 sm:p-5 xl:min-h-0"
      aria-labelledby="buyer-detail-title"
      aria-busy={result.status === "loading"}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="buyer-detail-title"
          ref={title}
          tabIndex={-1}
          className="font-semibold outline-none"
        >
          来源图文
        </h2>
        <Button
          variant="ghost"
          onClick={onClose}
          className="px-2 xl:size-9 xl:p-0"
          aria-label="关闭详情"
        >
          <X aria-hidden="true" className="size-4" />
          <span className="xl:sr-only">返回列表</span>
        </Button>
      </div>
      {result.status === "loading" ? (
        <div className="mt-5 space-y-4" role="status">
          <span className="sr-only">正在加载来源详情…</span>
          <Skeleton className="h-6 w-40" aria-hidden="true" />
          <Skeleton className="h-80 w-full" aria-hidden="true" />
          <Skeleton className="h-4 w-3/4" aria-hidden="true" />
        </div>
      ) : result.status === "error" ? (
        <div role="alert" className="mt-4 text-sm">
          <p>暂时无法加载来源详情</p>
          <p className="text-muted-foreground mt-2">{result.message}</p>
          <Button variant="outline" className="mt-3" onClick={refresh}>
            重试详情
          </Button>
        </div>
      ) : (
        <>
          <div className="border-border mt-4 flex flex-wrap items-center gap-2 border-b pb-4">
            <span className="mr-1 text-base font-semibold">
              {show(result.data.buyer_label)}
            </span>
            <span className="text-muted-foreground mr-2 text-xs">表内买手</span>
            <Badge variant="secondary">
              {buyerSourceStatus(result.data.status)}
            </Badge>
            <Badge variant="outline">版本 {result.data.source_revision}</Badge>
            {!result.data.active && <Badge variant="outline">来源无效</Badge>}
          </div>
          <SourceImages
            key={`${uuid}:${result.data.source_revision}`}
            source={result.data}
          />
          {renderOperations(result.data)}
          {renderSelection(result.data, knownDecision.current)}
          {linkedId && UUID.test(linkedId) && (
            <div className="mt-4">
              <Button variant="outline" aria-expanded={showLinks} onClick={() => setShowLinks(!showLinks)}>
                {showLinks ? "收起关联款号与来源" : "查看关联款号与来源"}
              </Button>
              {showLinks && <StyleLinks key={linkedId} uuid={linkedId} />}
            </div>
          )}
        </>
      )}
    </section>
  )
}
