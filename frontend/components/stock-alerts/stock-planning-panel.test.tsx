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

const { getPlan, permissions } = vi.hoisted(() => ({ getPlan: vi.fn(), permissions: { manage: true } }))

vi.mock("@/lib/api", () => ({ getStockPlan: getPlan }))
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ hasPermission: (permission: string) => permission === "product.manage" && permissions.manage }),
}))

afterEach(() => {
  cleanup()
  permissions.manage = true
})

test("男鞋预配可在审核后改用特大码模板，逐码合计须与审核量一致", async () => {
  const sizes = Array.from({ length: 10 }, (_, i) => String(240 + i * 5))
  const bySize = (values: number[]) =>
    Object.fromEntries(sizes.map((size, i) => [size, values[i]]))
  const plan = {
    ...examplePlan(),
    basis: "brand",
    sizes,
    recommended_total: 155,
    sales_complete: false,
    weights: bySize([43, 95, 209, 247, 273, 170, 98, 0, 0, 0]),
    suggested: bySize([0, 13, 30, 35, 39, 24, 14, 0, 0, 0]),
    allocation_basis: "本款发货 1135 双 · 覆盖 354 天",
  }
  getPlan.mockResolvedValueOnce(plan).mockResolvedValueOnce({
    ...plan,
    total: 100,
    weights: bySize([9, 16, 27, 32, 33, 20, 11, 5, 4, 3]),
    suggested: bySize([6, 10, 17, 20, 21, 12, 7, 3, 2, 2]),
    allocation_basis: "指定特大码补单模板",
  })
  render(
    <StockPlanningPanel brand="cbanner_mens" productId={1} manager={false} />
  )
  expect(await screen.findByText(plan.allocation_basis)).toBeVisible()
  expect(screen.getByText(/按整款建议量预配/)).toBeVisible()
  expect(screen.getByText(/配码合计 155 \/ 155 双/)).toBeVisible()
  expect(screen.getByLabelText("补单 285 码")).toHaveValue(0)
  expect(screen.getByRole("button", { name: "复制配码" })).toBeDisabled()
  fireEvent.change(screen.getByLabelText("采购审核量（双）"), {
    target: { value: "100" },
  })
  const template = screen.getByRole("combobox", { name: "补单配码模板" })
  expect(
    within(template).queryByRole("option", { name: /标准/ })
  ).not.toBeInTheDocument()
  fireEvent.change(template, { target: { value: "extended" } })
  fireEvent.click(screen.getByRole("button", { name: "生成配码" }))
  expect(await screen.findByText("指定特大码补单模板")).toBeVisible()
  expect(getPlan).toHaveBeenLastCalledWith(
    "cbanner_mens",
    1,
    expect.objectContaining({ total: 100, template: "extended" }),
    expect.any(AbortSignal)
  )
  expect(screen.getByText(/配码合计 100 \/ 100 双/)).toBeVisible()
  const copy = screen.getByRole("button", { name: "复制配码" })
  expect(copy).toBeEnabled()
  fireEvent.change(screen.getByLabelText("补单 285 码"), {
    target: { value: "3" },
  })
  expect(copy).toBeDisabled()
  fireEvent.change(screen.getByLabelText("补单 280 码"), {
    target: { value: "1" },
  })
  expect(copy).toBeEnabled()
})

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
    total: 60,
    suggested: { "36": 25, "37": 35 },
  }
  getPlan.mockResolvedValueOnce(plan).mockResolvedValueOnce({
    ...plan,
    recommended_total: 100,
    total: 100,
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
  fireEvent.change(screen.getByLabelText("采购审核量（双）"), {
    target: { value: "100" },
  })
  fireEvent.click(screen.getByLabelText("已核实样本为正常齐码销售日"))
  fireEvent.click(screen.getByRole("button", { name: "生成配码" }))
  expect(await screen.findByText(/配码合计 100 \/ 100 双/)).toBeVisible()
  expect(screen.queryByText(/当前仍显示上次结果/)).not.toBeInTheDocument()
  expect(screen.getByRole("button", { name: "复制配码" })).toBeEnabled()
})

test("女鞋核实样本和审核量后才能调整并复制", async () => {
  const model = {
    ...examplePlan(),
    basis: "brand",
    grade: "一般",
    recommended_total: 80,
    requires_verification: true,
    suggested: { "36": 30, "37": 50 },
    rule_notes: ["整款缺口 25 双"],
    pending_reasons: ["核对在途"],
  }
  getPlan.mockResolvedValueOnce(model).mockResolvedValueOnce({
    ...model,
    total: 60,
    requires_verification: false,
    suggested: { "36": 25, "37": 35 },
    weights: { "36": 10, "37": 15 },
  })
  render(
    <StockPlanningPanel brand="cbanner_womens" productId={1} manager={false} />
  )
  expect(await screen.findByText(/配码合计 80 \/ 80 双/)).toBeVisible()
  expect(screen.getByRole("button", { name: "复制配码" })).toBeDisabled()
  expect(screen.getByLabelText("补单 36 码")).toBeDisabled()
  fireEvent.change(await screen.findByLabelText("剩余正价天数"), {
    target: { value: "35" },
  })
  fireEvent.change(screen.getByLabelText("同款起订（双）"), {
    target: { value: "60" },
  })
  fireEvent.click(screen.getByLabelText("已核实样本为正常齐码销售日"))
  fireEvent.change(screen.getByLabelText("采购审核量（双）"), {
    target: { value: "60" },
  })
  fireEvent.click(screen.getByRole("button", { name: "生成配码" }))
  expect(await screen.findByText(/配码合计 60 \/ 60 双/)).toBeInTheDocument()
  expect(screen.getByRole("button", { name: "复制配码" })).toBeEnabled()
  expect(getPlan).toHaveBeenLastCalledWith(
    "cbanner_womens",
    1,
    expect.objectContaining({
      remaining: 35,
      minimum: 60,
      total: 60,
      verified: true,
    }),
    expect.any(AbortSignal)
  )
})

test.each(["smiley", "eblan"])(
  "%s 按审核量重算，合计不符禁止复制",
  async (brand) => {
    const plan = {
      ...examplePlan(),
      basis: brand === "smiley" ? "smiley" : "brand",
      recommended_total: 50,
      suggested: { "36": 20, "37": 30 },
      weights: { "36": 21, "37": 26 },
    }
    getPlan.mockResolvedValueOnce(plan).mockResolvedValueOnce({
      ...plan,
      total: 40,
      suggested: { "36": 18, "37": 22 },
    })
    render(<StockPlanningPanel brand={brand} productId={1} manager={false} />)
    expect(await screen.findByText(/配码合计 50 \/ 50 双/)).toBeVisible()
    const copy = screen.getByRole("button", { name: "复制配码" })
    expect(copy).toBeDisabled()
    fireEvent.change(screen.getByLabelText("采购审核量（双）"), {
      target: { value: "40" },
    })
    fireEvent.click(screen.getByRole("button", { name: "生成配码" }))
    expect(await screen.findByText(/配码合计 40 \/ 40 双/)).toBeVisible()
    expect(getPlan).toHaveBeenLastCalledWith(
      brand,
      1,
      expect.objectContaining({ total: 40 }),
      expect.any(AbortSignal)
    )
    expect(copy).toBeEnabled()
    fireEvent.change(screen.getByLabelText("补单 36 码"), {
      target: { value: "19" },
    })
    expect(copy).toBeDisabled()
    fireEvent.change(screen.getByLabelText("补单 37 码"), {
      target: { value: "21" },
    })
    expect(copy).toBeEnabled()
  }
)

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
