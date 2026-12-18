import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { progressThumbnailSize } from "@/components/jinbankuai/style-image-thumbnail"

const tableRows = [0, 1, 2, 3]
const cards = [0, 1, 2, 3, 4, 5]

export function StylesTableLoading() {
  return tableRows.map((row) => (
    <tr key={row} aria-hidden="true" className="styles-data-row">
      <td data-mobile-wide="">
        <div className="flex items-center gap-3">
          <Skeleton className={`${progressThumbnailSize} shrink-0 rounded-lg`} />
          <div className="w-full max-w-36 space-y-2">
            <Skeleton className="h-4 w-28 max-w-full" />
            <Skeleton className="h-2.5 w-full" />
            <Skeleton className="h-2.5 w-14" />
          </div>
        </div>
      </td>
      <td data-label="当前环节 · 负责人">
        <div className="space-y-2">
          <Skeleton className="h-3.5 w-24 max-w-full" />
          <Skeleton className="h-5 w-16 max-w-full rounded-full" />
        </div>
      </td>
      <td data-label="停留 / 节点时间">
        <div className="space-y-2">
          <Skeleton className="h-3.5 w-11" />
          <Skeleton className="h-2.5 w-20 max-w-full" />
        </div>
      </td>
      <td data-label="进度与超期">
        <div className="space-y-2">
          <Skeleton className="h-6 w-16 rounded-lg" />
          <Skeleton className="h-2.5 w-16" />
        </div>
      </td>
      <td>
        <Skeleton className="h-8 w-20 rounded-lg md:ml-auto" />
      </td>
    </tr>
  ))
}

export function StylesCardsLoading() {
  return (
    <div aria-hidden="true" className="product-card-grid p-3 sm:p-4">
      {cards.map((card) => (
        <div key={card} className="product-card">
          <div className="product-card-main" data-has-media="true">
            <div className="product-card-media">
              <Skeleton className="size-full rounded-none" />
            </div>
            <div className="product-card-body">
              <Skeleton className="h-4 w-28 max-w-full" />
              <Skeleton className="mt-2 h-2.5 w-36 max-w-full" />
              <div className="mt-3 space-y-2">
                {tableRows.map((row) => (
                  <div key={row} className="flex justify-between gap-2">
                    <Skeleton className="h-2.5 w-12" />
                    <Skeleton className="h-2.5 w-16" />
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="product-card-footer">
            <Skeleton className="h-8 w-20 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  )
}
