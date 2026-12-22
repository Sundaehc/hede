"use client"

import { useState } from "react"
import { getStockingGoodsImageFallback, stockingGoodsImageUrl } from "@/lib/jinbankuai/api"
import { styleImageUrl } from "@/lib/jinbankuai/style-image"

type GoodsImageProps = { goodsNo: string; loading?: "lazy" | "eager" }

export function StockingGoodsImage(props: GoodsImageProps) {
  return <GoodsPhoto key={props.goodsNo} {...props} />
}

function GoodsPhoto({ goodsNo, loading = "lazy" }: GoodsImageProps) {
  const [state, setState] = useState<"loading" | "loaded" | "unavailable">("loading")
  const [fallback, setFallback] = useState<string | null>(null)

  async function handleError() {
    if (!fallback) {
      const result = await getStockingGoodsImageFallback(goodsNo).catch(() => null)
      const url = styleImageUrl(result?.url)
      if (url && /^https?:\/\//i.test(url)) {
        setFallback(url)
        return
      }
    }
    setState("unavailable")
  }
  return (
    <span className="border-border bg-muted/40 relative grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg" aria-busy={state === "loading"}>
      <span className="text-muted-foreground text-center text-xs whitespace-normal" role="status">
        {state === "loading" && "加载中"}
        {state === "unavailable" && "图片不可用"}
      </span>
      {state !== "unavailable" && (
        <img
          src={fallback ?? stockingGoodsImageUrl(goodsNo)}
          referrerPolicy="no-referrer"
          alt={`${goodsNo} 商品图`}
          loading={loading}
          className={`absolute inset-0 size-full object-contain ${state === "loading" ? "opacity-0" : ""}`}
          onLoad={() => setState("loaded")}
          onError={handleError}
        />
      )}
    </span>
  )
}
