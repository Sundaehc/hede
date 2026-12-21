import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import type { StockPlan } from "@/lib/stock-planning"
import { StockPlanningPanel } from "./stock-planning-panel"

const { getPlan } = vi.hoisted(() => ({ getPlan: vi.fn() }))

vi.mock("@/lib/api", () => ({ getStockPlan: getPlan }))
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ hasPermission: () => false }),
}))

afterEach(cleanup)

test("首次加载失败后重试成功，不把初始结果标为过期", async () => {
  getPlan
    .mockRejectedValueOnce(new Error("加载失败"))
    .mockResolvedValueOnce({ ...examplePlan(), basis: "brand" })
  render(
    <StockPlanningPanel brand="cbanner_womens" productId={1} manager={false} />
  )
  fireEvent.click(await screen.findByRole("button", { name: "重试" }))
  expect(await screen.findByRole("button", { name: "试算需求" })).toBeEnabled()
  expect(screen.queryByText(/当前仍显示上次结果/)).not.toBeInTheDocument()
})

test("只显示一次停补原因，计算依据可展开，未选活动时不显示空缺口", async () => {
  getPlan.mockResolvedValueOnce({
    ...examplePlan(),
    basis: "brand",
    grade: "较差",
    recommended_total: 0,
    blocked_reason: "消化余货，回暖后重评",
    rule_notes: ["近 7 天出单 1 天"],
  })
  render(
    <StockPlanningPanel brand="cbanner_womens" productId={1} manager={false} />
  )
  expect(await screen.findByText("暂停补单")).toBeVisible()
  expect(screen.getAllByText(/消化余货，回暖后重评/)).toHaveLength(1)
  expect(screen.getByText("未选择活动")).toBeVisible()
  expect(screen.queryByText("缺口 — 双")).not.toBeInTheDocument()
  const toggle = screen.getByRole("button", { name: "计算依据" })
  expect(toggle).toHaveAttribute("aria-expanded", "false")
  expect(screen.queryByText("近 7 天出单 1 天")).not.toBeInTheDocument()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute("aria-expanded", "true")
  expect(screen.getByText("近 7 天出单 1 天")).toBeVisible()
  fireEvent.click(toggle)
  expect(screen.queryByText("近 7 天出单 1 天")).not.toBeInTheDocument()
})

test("修改参数后提示旧结果，重新试算完成后允许复制最新配码", async () => {
  const plan = {
    ...examplePlan(),
    basis: "brand",
    recommended_total: 60,
    suggested: { "36": 25, "37": 35 },
  }
  getPlan.mockResolvedValueOnce(plan).mockResolvedValueOnce({
    ...plan,
    recommended_total: 100,
    suggested: { "36": 42, "37": 58 },
  })
  render(
    <StockPlanningPanel brand="cbanner_womens" productId={1} manager={false} />
  )
  const copy = await screen.findByRole("button", { name: "复制配码" })
  expect(copy).toBeEnabled()
  fireEvent.change(screen.getByLabelText("同款起订（双）"), {
    target: { value: "100" },
  })
  expect(screen.getByText(/当前仍显示上次结果/)).toBeVisible()
  expect(copy).toBeDisabled()
  fireEvent.click(screen.getByRole("button", { name: "试算需求" }))
  expect(await screen.findByText(/配码合计 100 \/ 100 双/)).toBeVisible()
  expect(screen.queryByText(/当前仍显示上次结果/)).not.toBeInTheDocument()
  expect(screen.getByRole("button", { name: "复制配码" })).toBeEnabled()
})

test("女鞋按整款试算，正价期和齐码核实参数只发给试算接口", async () => {
  const model = {
    ...examplePlan(),
    basis: "brand",
    grade: "一般",
    recommended_total: 60,
    rule_notes: ["整款缺口 25 双"],
    pending_reasons: ["核对在途"],
  }
  getPlan.mockResolvedValueOnce(model).mockResolvedValueOnce({
    ...model,
    suggested: { "36": 25, "37": 35 },
    weights: { "36": 10, "37": 15 },
  })
  render(
    <StockPlanningPanel brand="cbanner_womens" productId={1} manager={false} />
  )
  fireEvent.change(await screen.findByLabelText("剩余正价天数"), {
    target: { value: "35" },
  })
  fireEvent.change(screen.getByLabelText("同款起订（双）"), {
    target: { value: "60" },
  })
  fireEvent.click(screen.getByLabelText("已核实样本为正常齐码销售日"))
  expect(screen.queryByLabelText("补单总量（双）")).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "试算需求" }))
  expect(await screen.findByText(/配码合计 60 \/ 60 双/)).toBeInTheDocument()
  expect(getPlan).toHaveBeenLastCalledWith(
    "cbanner_womens",
    1,
    expect.objectContaining({
      remaining: 35,
      minimum: 60,
      verified: true,
    }),
    expect.any(AbortSignal)
  )
})

function examplePlan(): StockPlan {
  return {
    sku: "SKU-BLUE",
    color: "蓝",
    product_name: "单鞋",
    category: "单鞋",
    size_group: "女鞋",
    season: "春秋",
    allocation_season: "春秋",
    allocation_seasons: ["春秋", "春", "秋"],
    heel_group: "高跟",
    other_colors: [{ id: 5, sku: "SKU-RED", color: "红" }],
    related_categories: ["尖头鞋"],
    sizes: ["36", "37"],
    today: "2026-11-26",
    need_by: "2026-12-09",
    stock_date: "2026-11-26",
    stock_ready: true,
    stock: { "36": 7, "37": 2 },
    source_transit: { "36": 1 },
    eligible_transit: { "36": 1 },
    sales_start: "2026-10-26",
    cutoff: "2026-11-24",
    sales_complete: true,
    sales_days: 30,
    known_volume: 0,
    sales_volume: 0,
    sales: {},
    weights: {},
    baseline: null,
    legacy_baseline: null,
    basis: "manual",
    reference: null,
    total: null,
    suggested: null,
    blocked_reason: null,
    campaigns: [],
    selected_campaign: null,
    orders: [],
    demand: {
      normal: 0,
      campaign: null,
      days: 14,
      campaign_days: 0,
      normal_shortage: 0,
      campaign_shortage: null,
    },
  }
}

test("smiley allocation shows all purchases separately from confirmed forecast arrivals", async () => {
  getPlan.mockResolvedValueOnce({
    ...examplePlan(),
    basis: "smiley",
    grade: "动销",
    sales_180: 321,
    sales_365: null,
    recommended_total: 54,
    sizes: ["34", "36", "37"],
    weights: { "36": 21, "37": 26 },
    suggested: { "36": 17, "37": 37 },
    source_transit: { "36": 8 },
    replenishment_reason: "现货 9 双＜150 双",
  })
  render(<StockPlanningPanel brand="smiley" productId={1} manager />)
  expect(await screen.findByText("笑脸固定配比")).toBeInTheDocument()
  expect(screen.queryByLabelText("配码参考")).not.toBeInTheDocument()
  expect(screen.queryByText("维护品类配比")).not.toBeInTheDocument()
  expect(screen.queryByLabelText("补单 34 码")).not.toBeInTheDocument()
  const row = screen.getByRole("row", { name: /^36 / })
  expect(within(row).getByText("21%")).toBeInTheDocument()
  expect(within(row).getByText("8")).toBeInTheDocument()
  expect(within(row).getByText("32")).toBeInTheDocument()
  expect(screen.getByText(/配码合计 54 \/ 54 双/)).toBeInTheDocument()
})

test("shows reference color separately and recalculates the current color's stock after a manual size edit", async () => {
  const plan = examplePlan()
  getPlan.mockResolvedValueOnce(plan).mockResolvedValueOnce({
    ...plan,
    total: 20,
    suggested: { "36": 8, "37": 12 },
    basis: "other_color",
    reference: {
      kind: "other_color",
      label: "SKU-RED",
      color: "红",
      weights: { "36": 12, "37": 18 },
      sales: { "36": 12, "37": 18 },
    },
  })
  render(
    <StockPlanningPanel brand="cbanner_womens" productId={1} manager={false} />
  )
  fireEvent.change(await screen.findByLabelText("补单总量（双）"), {
    target: { value: "20" },
  })
  fireEvent.change(screen.getByLabelText("配码参考"), {
    target: { value: "color:5" },
  })
  fireEvent.click(screen.getByRole("button", { name: "生成配码" }))
  expect(
    await screen.findByRole("columnheader", { name: "参考色净销" })
  ).toBeInTheDocument()
  expect(getPlan).toHaveBeenLastCalledWith(
    "cbanner_womens",
    1,
    expect.objectContaining({
      total: 20,
      season: "春秋",
      reference_product_id: 5,
    }),
    expect.any(AbortSignal)
  )
  const size36 = screen.getByRole("row", { name: /^36 / })
  const size37 = screen.getByRole("row", { name: /^37 / })
  expect(within(size36).getByRole("cell", { name: "16" })).toBeInTheDocument()
  fireEvent.change(within(size36).getByLabelText("补单 36 码"), {
    target: { value: "9" },
  })
  fireEvent.change(within(size37).getByLabelText("补单 37 码"), {
    target: { value: "11" },
  })
  expect(within(size36).getByRole("cell", { name: "17" })).toBeInTheDocument()
  expect(within(size37).getByRole("cell", { name: "13" })).toBeInTheDocument()
  expect(screen.getByRole("button", { name: "复制配码" })).toBeEnabled()
})
