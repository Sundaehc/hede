"use client"

import { ProductCardImage, ProductCardStatus, StyleListCard } from "@/components/jinbankuai/style-list-view"
import { show } from "@/lib/jinbankuai/fields"
import type { PricingCatalogItem } from "@/lib/jinbankuai/pricing"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"

/** Price-specific content in the shared product card. The whole card opens the editor. */
export function PricingProductCard({ product, selected, disabled, onSelect }: {
  product: PricingCatalogItem
  selected: boolean
  disabled: boolean
  onSelect: () => void
}) {
  const priced = product.pricing_status === "priced"
  const subtitle = `${show(product.brand_name)} / ${show(product.factory)}`

  return (
    <StyleListCard
      title={product.style_no}
      media={<ProductCardImage image={product.image} label="当前款式鞋图" />}
      status={<ProductCardStatus tone={priced ? "success" : "warning"} dashed={!priced}>{priced ? "已定价" : "未定价"}</ProductCardStatus>}
      subtitle={<span className="pricing-card-subtitle block" title={subtitle}>{subtitle}</span>}
      fields={[["成本", show(product.cost)], ["建档通过", showRecordTime(product.archive_completed_at)]]}
      selected={selected}
      activation={{
        id: `pricing-card-${encodeURIComponent(product.permanent_style_id)}`,
        disabled,
        onClick: onSelect,
        "aria-pressed": selected,
        "aria-expanded": selected,
        "aria-controls": selected ? "pricing-editor" : undefined,
        "aria-label": `${priced ? "查看定价" : "设置价格"} ${product.style_no}`,
      }}
      footerClassName={`pricing-tag ${priced ? "" : "border-dashed"}`}
      actions={<>
        <span className="pricing-tag-hole" aria-hidden="true" />
        <span className="min-w-0">
          {priced ? (
            <>
              <span className="tabular block text-xl leading-tight font-semibold wrap-anywhere">
                {product.price == null ? <span className="text-sm">金额未返回</span> : <>¥{product.price}</>}
              </span>
              <span className="pricing-tag-detail tabular flex flex-wrap gap-x-3 text-xs wrap-anywhere">
                <span>{show(product.priced_by?.name || product.priced_by?.id)}</span>
                <span>{showRecordTime(product.priced_at)}</span>
              </span>
            </>
          ) : (
            <>
              <span className="pricing-tag-unpriced block text-sm font-medium">待定价</span>
              <span className="pricing-tag-detail block text-xs">{selected ? "正在办理" : "选择后设置价格"}</span>
            </>
          )}
        </span>
      </>}
    />
  )
}
