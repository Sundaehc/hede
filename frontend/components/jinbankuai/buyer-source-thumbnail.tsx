"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ImageOff, Images, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { ZoomableImage } from "@/components/jinbankuai/ui/zoomable-image"
import { getBuyerSource } from "@/lib/jinbankuai/api"
import { isBuyerAssetUrl } from "@/lib/jinbankuai/buyer-media"
import { show } from "@/lib/jinbankuai/fields"
import type { BuyerMediaItem, BuyerSourceItem } from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

function ThumbnailImage({
  media,
  buyer,
  count,
}: {
  media: BuyerMediaItem
  buyer: string
  count: number
}) {
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  if (failed)
    return (
      <Button
        variant="ghost"
        className="size-full flex-col gap-1 rounded-lg p-1 text-xs"
        aria-label="重试加载鞋图"
        onClick={() => {
          setLoaded(false)
          setFailed(false)
        }}
      >
        <RefreshCw aria-hidden="true" className="size-4" />
        重试图片
      </Button>
    )
  return (
    <>
      {!loaded && (
        <Skeleton className="absolute inset-0 size-full rounded-lg" />
      )}
      <ZoomableImage
        src={media.url}
        alt={`买手 ${buyer} 的当前鞋图`}
        width={64}
        height={64}
        loading="lazy"
        decoding="async"
        className="size-full object-contain"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
      {count > 1 && loaded && (
        <span className="bg-primary text-primary-foreground tabular absolute right-0 bottom-0 rounded-tl-md px-1.5 py-0.5 text-xs">
          +{count - 1}
        </span>
      )}
    </>
  )
}

/** 列表接口暂不含媒体；仅在滚动区域附近读取详情，且只预览当前版本图片。 */
export function BuyerSourceThumbnail({ source, card = false }: { source: BuyerSourceItem; card?: boolean }) {
  const container = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const element = container.current
    if (!element || source.media_count < 1) return
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      {
        root: element.closest('[data-slot="table-container"]'),
        rootMargin: "80px 0px",
      },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [source.media_count])

  const load = useCallback(
    async (signal: AbortSignal) => {
      if (!visible || source.media_count < 1) return null
      const detail = await getBuyerSource(source.source_record_uuid, { signal })
      const changed =
        detail.source_record_uuid !== source.source_record_uuid ||
        detail.source_revision !== source.source_revision
      return {
        changed,
        media: detail.media.filter((media) => media.is_current === true),
      }
    },
    [
      visible,
      source.source_record_uuid,
      source.source_revision,
      source.media_count,
    ],
  )
  const { result, refresh } = useReadResult(load)
  const media = result.status === "success" ? result.data?.media[0] : null
  return (
    <div
      ref={container}
      className={`text-muted-foreground relative overflow-hidden ${card ? "size-full min-h-0 min-w-0" : "border-border bg-muted/40 size-16 shrink-0 rounded-lg border"}`}
      aria-label="当前鞋图预览"
    >
      {source.media_count < 1 ? (
        <span className="flex size-full flex-col items-center justify-center gap-1 text-xs">
          <Images aria-hidden="true" className="size-4" />
          暂无附件
        </span>
      ) : result.status === "error" ? (
        <Button
          variant="ghost"
          className="size-full flex-col gap-1 rounded-lg p-1 text-xs"
          aria-label="重新读取鞋图预览"
          onClick={refresh}
          title={result.message}
        >
          <RefreshCw aria-hidden="true" className="size-4" />
          重试预览
        </Button>
      ) : !visible || result.status === "loading" || result.data === null ? (
        <Skeleton className="size-full rounded-lg" />
      ) : result.data.changed ? (
        <span
          className="flex size-full items-center justify-center p-1 text-center text-xs"
          title="资料已更新，请刷新列表"
        >
          资料已更新
        </span>
      ) : !media || !isBuyerAssetUrl(media.url) ? (
        <span className="flex size-full flex-col items-center justify-center gap-1 text-xs">
          <ImageOff aria-hidden="true" className="size-4" />
          {media ? "图片不可用" : "无当前图"}
        </span>
      ) : (
        <ThumbnailImage
          key={media.url}
          media={media}
          buyer={show(source.buyer_label)}
          count={result.data.media.length}
        />
      )}
    </div>
  )
}
