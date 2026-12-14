import { show } from "@/lib/jinbankuai/fields"
import { showDate } from "@/lib/jinbankuai/style-detail"
import type { StockSnapshot } from "@/lib/jinbankuai/types"

export function StockSnapshotView({
  stock,
  compact = false,
}: {
  stock: StockSnapshot
  compact?: boolean
}) {
  return (
    <span className={`block text-xs ${compact ? "text-center" : "text-left"}`}>
      <span
        className={`tabular flex flex-wrap gap-x-1 gap-y-1 ${compact ? "justify-center" : "justify-start"}`}
      >
        <span className="whitespace-nowrap">实际 {show(stock.actual)}</span>
        <span aria-hidden="true">/</span>
        <span className="whitespace-nowrap">可售 {show(stock.available)}</span>
        <span aria-hidden="true">/</span>
        <span className="whitespace-nowrap">在途 {show(stock.in_transit)}</span>
      </span>
      <span className="text-muted-foreground mt-1 block">
        数据日期：
        <time
          className="inline-block whitespace-nowrap"
          dateTime={stock.sync_date}
        >
          {showDate(stock.sync_date)}
        </time>
      </span>
    </span>
  )
}
