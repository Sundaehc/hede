export const stockingGroups = [
  ["stocking", "新品提前备货", "待备货"],
  ["size_risk", "断码预警", "断码预警"],
  ["watch", "重点观察次日销售", "重点观察"],
] as const

export type StockingGroup = (typeof stockingGroups)[number][0]

export type StockingItem = {
  id: number
  sku: string
  original_sku: string | null
  product_name: string | null
  color: string | null
  level: string | null
  year: string | null
  season: string | null
  main_style: string | null
  launch_date: string
  image_url?: string | null
  shops: string[]
  group: StockingGroup
  sales_7: number
  sales_3: number
  sales_1: number
  lifecycle: string
  demand: number
  coverage: number | null
  shortage: number | null
  available: number | null
  in_transit: number | null
  broken_sizes: string[]
  sizes: { name: string; sales: number; available: number | null; in_transit: number | null }[]
  suggested_by_size: Record<string, number>
  suggested_quantity: number | null
  daily_sales: { day: string; quantity: number | null }[]
  reason: string
}

export type StockingReport = {
  brand: "eblan"
  ready: boolean
  sales_start: string | null
  sales_end: string | null
  stock_date: string | null
  items: StockingItem[]
  counts: Record<StockingGroup, number>
  suggested_quantity: number
  notices: string[]
  rules: {
    new_product_days: number
    weekly_minimum: number
    three_day_minimum: number
    stocking_lots: number[]
    next_day_ratio: number
    recent_positive_days: number
    spike_multiple: number
    spike_extra_pairs: number
    growth_percent: number
    decline_percent: number
    hot_weekly_sales: number
    hot_selling_days: number
    season_control_days: number
  }
}
