import type { StockingRequestFilters } from "@/lib/jinbankuai/api"

type StockingListState = {
  page: number
  filters: StockingRequestFilters
  draft: StockingRequestFilters
  scrollY: number
  scrollLeft: number
}

// 查看或取消新增后只在当前标签页内恢复一次。申请人和查询条件不写入地址或浏览器存储。
let lastList: { owner: string; state: StockingListState } | undefined

export function rememberStockingList(owner: string, state: StockingListState) {
  if (typeof window !== "undefined" && owner) lastList = { owner, state }
}

export function readStockingList(owner: string) {
  if (typeof window === "undefined" || lastList?.owner !== owner) return undefined
  return lastList.state
}

export function forgetStockingList() {
  lastList = undefined
}
