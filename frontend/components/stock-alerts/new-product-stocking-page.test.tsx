import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { beforeEach, expect, test, vi } from "vitest"
import { clearStockModuleQueries } from "@/lib/stock-module-query"
import type { StockingItem, StockingReport } from "@/lib/new-product-stocking"
import { NewProductStockingPage } from "./new-product-stocking-page"

const { load, download } = vi.hoisted(() => ({ load: vi.fn(), download: vi.fn() }))

vi.mock("@/lib/api", () => ({
  getNewProductStocking: load,
  downloadExcelExport: download,
  newProductStockingExportUrl: "/api/stock-alerts/new-product-stocking/export",
}))
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ user: { id: 25 }, hasPermission: () => true }),
}))

beforeEach(() => {
  download.mockReset()
  clearStockModuleQueries()
})

test("shows the stock evidence, size quantities and the Excel download for 伊伴", async () => {
  const item: StockingItem = {
    id: 1,
    sku: "ECU64469M07",
    original_sku: "ECU64469M",
    product_name: "雪地靴",
    color: "栗色",
    level: "B",
    year: "2026",
    season: "冬季款",
    main_style: "雪地靴",
    launch_date: "2026-11-25",
    shops: ["伊伴-天猫旗舰店"],
    group: "size_risk",
    sales_7: 20,
    sales_3: 16,
    sales_1: 6,
    lifecycle: "启动期",
    demand: 20,
    coverage: 3,
    shortage: 17,
    available: -1,
    in_transit: 4,
    broken_sizes: ["235"],
    sizes: [{ name: "235", sales: 20, available: -1, in_transit: 4 }],
    suggested_by_size: { "235": 40 },
    suggested_quantity: 40,
    daily_sales: [{ day: "2026-11-30", quantity: 6 }],
    reason: "235 码已经断码，建议备货 40 双。",
  }
  const report: StockingReport = {
    brand: "eblan",
    ready: true,
    sales_start: "2026-11-24",
    sales_end: "2026-11-30",
    stock_date: "2026-12-01",
    items: [
      item,
      {
        ...item,
        id: 2,
        sku: "ECZ64479M85",
        group: "watch",
        lifecycle: "平销期",
        broken_sizes: [],
        sizes: [
          ...item.sizes,
          { name: "240", sales: 0, available: 2, in_transit: 0 },
        ],
        suggested_by_size: {},
        suggested_quantity: null,
        reason: "等待下一日数据确认。",
      },
    ],
    counts: { stocking: 0, size_risk: 1, watch: 1 },
    suggested_quantity: 40,
    notices: ["日销未更新至 2026-12-01，当前使用 2026-11-30。"],
    rules: {
      new_product_days: 30,
      weekly_minimum: 20,
      three_day_minimum: 15,
      stocking_lots: [40, 60, 80, 100, 200],
      next_day_ratio: 80,
      recent_positive_days: 2,
      spike_multiple: 2,
      spike_extra_pairs: 3,
      growth_percent: 130,
      decline_percent: 70,
      hot_weekly_sales: 40,
      hot_selling_days: 5,
      season_control_days: 14,
    },
  }
  load.mockResolvedValue(report)
  render(<NewProductStockingPage />)

  const table = await screen.findByRole("region", { name: /新品备货清单/ })
  expect(screen.getByText("伊伴", { exact: true })).toBeVisible()
  expect(
    within(table).getByRole("columnheader", { name: "235 码建议备货" })
  ).toBeVisible()
  expect(
    within(table).queryByRole("columnheader", { name: "240 码建议备货" })
  ).not.toBeInTheDocument()
  expect(
    within(table).getByRole("rowheader", { name: /断码预警 1 款/ })
  ).toBeVisible()
  expect(within(table).getByText(item.reason)).toBeVisible()
  expect(within(table).getByRole("cell", { name: "启动期" })).toBeVisible()
  fireEvent.click(screen.getByText("新品备货判断逻辑"))
  expect(screen.getByText("40 / 60 / 80 / 100 / 200")).toBeVisible()
  expect(screen.getByRole("button", { name: "导出新品备货" })).toBeEnabled()
  fireEvent.click(screen.getByRole("button", { name: /重点观察/ }))
  expect(
    within(table).queryByRole("button", { name: item.sku })
  ).not.toBeInTheDocument()
  expect(
    within(table).getByRole("button", { name: "ECZ64479M85" })
  ).toBeVisible()
  expect(
    within(table).queryByRole("columnheader", { name: "235 码建议备货" })
  ).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "显示全部" }))
  fireEvent.click(screen.getByRole("button", { name: "收起分码" }))
  expect(
    within(table).queryByRole("columnheader", { name: "235 码建议备货" })
  ).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "展开分码" }))
  expect(
    within(table).getByRole("columnheader", { name: "235 码建议备货" })
  ).toBeVisible()
  fireEvent.click(
    within(table).getByRole("button", { name: "查看 ECU64469M07 的判断依据" })
  )
  const dialog = await screen.findByRole("dialog", { name: "ECU64469M07" })
  expect(within(dialog).getByText(item.reason)).toBeVisible()
  expect(within(dialog).getByText("17 双")).toBeVisible()
  const sizes = within(dialog).getByRole("table", {
    name: "分码备货明细（双）",
  })
  expect(within(sizes).getByRole("rowheader", { name: "235" })).toBeVisible()
  expect(within(sizes).getByRole("cell", { name: "-1" })).toBeVisible()
  expect(within(sizes).getByRole("cell", { name: "40" })).toBeVisible()
  const daily = within(dialog).getByRole("table", { name: "每日净销量（双）" })
  expect(
    within(daily).getByRole("columnheader", { name: "11-30" })
  ).toBeVisible()
  expect(within(daily).getByRole("cell", { name: "6" })).toBeVisible()
})

test("offers the Excel download when data is ready and the stocking list is empty", async () => {
  load.mockResolvedValue({
    ready: true,
    items: [],
    counts: { stocking: 0, size_risk: 0, watch: 0 },
    suggested_quantity: 0,
    notices: [],
  })
  render(<NewProductStockingPage />)

  expect(await screen.findByText("暂无符合规则的伊伴新品")).toBeVisible()
  download.mockReturnValue(new Promise(() => {}))
  fireEvent.click(screen.getByRole("button", { name: "导出新品备货" }))
  expect(download).toHaveBeenCalledWith(
    "/api/stock-alerts/new-product-stocking/export", "新品备货.xlsx", expect.any(AbortSignal)
  )
  const signal = download.mock.lastCall?.[2] as AbortSignal
  vi.useFakeTimers()
  try {
    fireEvent.click(screen.getByRole("button", { name: "取消导出" }))
    expect(signal.aborted).toBe(true)
    expect(screen.getByText("已取消导出")).toBeVisible()
    expect(screen.getByRole("button", { name: "导出新品备货" })).toBeEnabled()
    act(() => vi.advanceTimersByTime(3_000))
    expect(screen.queryByText("已取消导出")).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})
