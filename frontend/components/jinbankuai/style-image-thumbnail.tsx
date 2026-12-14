"use client"

import { useState } from "react"
import { ImageOff, ImageIcon, ZoomIn } from "lucide-react"
import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { ZoomableImage } from "@/components/jinbankuai/ui/zoomable-image"
import { styleImageCandidates, type StyleImageCandidate } from "@/lib/jinbankuai/style-image"
import type { StyleImage } from "@/lib/jinbankuai/types"

type ThumbnailProps = {
  styleNo: string
  image?: StyleImage | null
  disabled: boolean
  onPreview: (url: string) => void
}

export function StyleImageThumbnail({ image, ...props }: ThumbnailProps) {
  const candidates = styleImageCandidates(image)

  return (
    <Thumbnail
      key={JSON.stringify([props.styleNo, candidates])}
      candidates={candidates}
      {...props}
    />
  )
}

function Thumbnail({
  candidates,
  styleNo,
  disabled,
  onPreview,
}: Omit<ThumbnailProps, "image"> & { candidates: StyleImageCandidate[] }) {
  const [{ index, loaded }, setState] = useState({ index: 0, loaded: false })
  const candidate = candidates[index]
  if (!candidate) {
    const failed = candidates.length > 0
    const Icon = failed ? ImageOff : ImageIcon
    return (
      <button
        type="button"
        disabled
        aria-label={`${styleNo} ${failed ? "鞋图加载失败" : "暂无鞋图，暂不可预览"}`}
        title={failed ? "可用图源均加载失败" : "当前款暂无可预览图片"}
        className="border-border bg-muted/40 text-muted-foreground flex size-14 cursor-default flex-col items-center justify-center gap-1 rounded-lg border text-xs"
      >
        <Icon aria-hidden="true" className="size-4" />
        {failed ? "加载失败" : "暂无图片"}
      </button>
    )
  }

  return (
    <button
      type="button"
      disabled={disabled || !loaded}
      aria-label={loaded ? `放大查看 ${styleNo} 的鞋图` : `正在加载 ${styleNo} 的鞋图`}
      title={loaded ? "单击放大鞋图" : "正在加载鞋图"}
      onClick={(event) => {
        event.stopPropagation()
        onPreview(candidate.previewUrl)
      }}
      className="group border-border bg-card focus-visible:ring-ring relative flex size-14 cursor-zoom-in items-center justify-center overflow-hidden rounded-lg border focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-wait disabled:opacity-60"
    >
      {!loaded && <Skeleton className="absolute inset-0 size-full" />}
      <ZoomableImage
        key={candidate.src}
        src={candidate.src}
        previewSrc={candidate.previewUrl}
        alt=""
        width={56}
        height={56}
        loading="lazy"
        decoding="async"
        className="size-full object-contain"
        onLoad={() => setState((state) => state.index === index ? { index, loaded: true } : state)}
        onError={() => setState((state) => state.index === index ? { index: index + 1, loaded: false } : state)}
      />
      {loaded && (
        <span className="bg-card/90 text-foreground pointer-events-none absolute right-0 bottom-0 rounded-tl-md p-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none">
          <ZoomIn aria-hidden="true" className="size-3" />
        </span>
      )}
    </button>
  )
}
