"use client"

import { useState } from "react"
import { stockingGoodsImageUrl } from "@/lib/jinbankuai/api"

export function StockingGoodsImage({ goodsNo, loading = "lazy" }: { goodsNo: string; loading?: "lazy" | "eager" }) {
  const [state, setState] = useState<"loading" | "loaded" | "unavailable">("loading")
  return (
    <div className="border-border bg-muted/40 relative grid size-14 place-items-center overflow-hidden rounded-lg" aria-busy={state === "loading"}>
      <span className="text-muted-foreground text-center text-xs whitespace-normal" role="status">
        {state === "loading" && "加载中"}
        {state === "unavailable" && "图片不可用"}
      </span>
      {state !== "unavailable" && (
        <img
          src={stockingGoodsImageUrl(goodsNo)}
          alt={`${goodsNo} 商品图`}
          loading={loading}
          className={`absolute inset-0 size-full object-contain ${state === "loading" ? "opacity-0" : ""}`}
          onLoad={() => setState("loaded")}
          onError={() => setState("unavailable")}
        />
      )}
    </div>
  )
}
