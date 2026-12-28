import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ReplenishmentPage } from "./replenishment-page"
import { clearSessionQueryStates } from "@/lib/session-query-state"
import { clearStockModuleQueries } from "@/lib/stock-module-query"
import type { ReplenishmentResponse } from "@/lib/stock-replenishment"

const { load, options, getRule, save, saveAllocation, permission } = vi.hoisted(
  () => ({
    load: vi.fn(),
    options: vi.fn(),
    getRule: vi.fn(),
    save: vi.fn(),
    saveAllocation: vi.fn(),
    permission: { manage: true },
  })
)
vi.mock("@/lib/api", () => ({
  getReplenishment: load,
  getStockAlertOptions: options,
  getReplenishmentRule: getRule,
  saveReplenishmentRule: save,
  saveReplenishmentAllocation: saveAllocation,
}))
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    hasPermission: (value: string) =>
      value !== "product.manage" || permission.manage,
  }),
}))

function response(): ReplenishmentResponse {
  const summary = {
    supplier: "工厂甲",
    suggested_quantity: 70,
    suggested_products: 2,
    pending_products: 0,
    min_order_qty: 100,
    moq_gap: 30,
    meets_moq: false,
  }
  return {
    items: [
      {
        id: 1,
        sku: "A",
        original_sku: "原始A",
        product_name: "休闲鞋",
        color: "黑",
        supplier: "工厂甲",
        size_group: "女鞋",
        available_quantity: "5",
        purchase_in_transit: "6",
        net_sales: "60",
        sales_returns: "0",
        observation_days: 30,
        daily_sales: "2",
        stock_days: "2.5",
        suggested_quantity: 35,
        lead_days: 10,
        cover_days: 10,
        pending_reasons: [],
        supplier_summary: summary,
        size_details: [
          {
            name: "35",
            ratio: 1,
            available_quantity: "5",
            purchase_in_transit: "6",
            daily_demand: "1",
            stock_days: "5",
            at_risk: true,
            suggested_quantity: 15,
          },
        ],
      },
    ],
    total: 30,
    page: 1,
    page_size: 25,
    counts: { suggested: 2, pending: 1, all: 3 },
    suggested_quantity: 70,
    supplier_summaries: [summary],
    supplier_options: {
      工厂甲: {
        女鞋: [
          { name: "35", barcode: "035" },
          { name: "36", barcode: "036" },
        ],
      },
    },
    window_days: 30,
    stock_date: "2026-11-14",
    sales_start: "2026-10-15",
    sales_end: "2026-11-13",
    ready: true,
    source_issues: ["尺码需求按配比估算"],
    unmatched_stock_rows: 0,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  clearSessionQueryStates()
  clearStockModuleQueries()
  permission.manage = true
  options.mockResolvedValue({
    brands: [
      { value: "cbanner_mens", label: "千百度男鞋" },
      { value: "cbanner_womens", label: "千百度女鞋" },
      { value: "eblan", label: "伊伴" },
      { value: "smiley", label: "笑脸" },
    ],
  })
  load.mockResolvedValue(response())
  getRule.mockResolvedValue({
    rule: null,
    groups: response().supplier_options["工厂甲"],
  })
  save.mockResolvedValue({ message: "已保存" })
  saveAllocation.mockImplementation(async (payload) => ({
    version: payload.version + 1,
    sizes: payload.sizes,
  }))
})
afterEach(cleanup)

test("男鞋清单列出十码、零发货尺码、样本来源及合计", async () => {
  const data = response()
  data.brand_grades = ["B"]
  const item = data.items[0]
  const quantities = [0, 13, 30, 35, 39, 24, 14, 0, 0, 0]
  item.suggested_quantity = 155
  item.allocation_basis = "本款发货 1135 双 · 覆盖 354 天"
  item.size_details = quantities.map((quantity, i) => ({
    ...item.size_details[0],
    name: String(240 + i * 5),
    ratio: i < 7 ? 1 : 0,
    order_shortage: i === 5 ? 2 : undefined,
    suggested_quantity: quantity,
  }))
  item.allocation = Object.fromEntries(
    item.size_details.map((row) => [row.name, row.suggested_quantity])
  )
  load.mockResolvedValue(data)
  render(<ReplenishmentPage />)
  const grid = within(await screen.findByRole("form", { name: "A 建议配码" }))
  expect(grid.getAllByRole("columnheader").slice(1, -1)).toHaveLength(10)
  expect(
    within(grid.getByRole("row", { name: /^补单 / }))
      .getAllByRole("cell")
      .slice(0, -1)
      .map((el) => Number(el.textContent))
  ).toEqual(quantities)
  expect(grid.getByText(item.allocation_basis)).toBeVisible()
  expect(grid.getByRole("cell", { name: "155" })).toBeVisible()
  expect(grid.getByText("已含订单欠货 265 码 2 双")).toBeVisible()
  expect(grid.getByText(/275、280、285 码无发货记录/)).toBeVisible()
  expect(screen.getByRole("button", { name: "复核与配码" })).toBeEnabled()
})

test("配码表逐码汇总库存，并可保存低于试算量的手调配码", async () => {
  const data = response()
  data.brand_grades = ["B"]
  const item = data.items[0]
  Object.assign(item, {
    grade: "B",
    suggested_quantity: 20,
    allocation_basis: "本款发货 200 双 · 覆盖 30 天",
    stock_by_size: { "240": "8", "245": "4" },
    purchase_warehouse_by_size: { "240": "2", "245": "1" },
    transit_by_size: { "240": "5", "245": "3" },
    size_details: [
      {
        ...item.size_details[0],
        name: "240",
        ratio: 1,
        available_quantity: "10",
        purchase_in_transit: "5",
        suggested_quantity: 12,
      },
      {
        ...item.size_details[0],
        name: "245",
        ratio: 1,
        available_quantity: "5",
        purchase_in_transit: "3",
        suggested_quantity: 8,
      },
    ],
    allocation: { "240": 12, "245": 8 },
  })
  load.mockResolvedValue(data)
  render(<ReplenishmentPage />)

  const grid = within(await screen.findByRole("form", { name: "A 建议配码" }))
  expect(grid.getByRole("row", { name: "可用＋进货仓 10 5 15" })).toBeVisible()
  expect(grid.getByRole("row", { name: "采购在途 5 3 8" })).toBeVisible()
  expect(grid.getByRole("row", { name: "补后汇总 27 16 43" })).toBeVisible()
  expect(screen.getByRole("button", { name: "修改配码" })).toBeEnabled()

  const user = userEvent.setup()
  await user.click(screen.getByRole("button", { name: "修改配码" }))
  await user.clear(screen.getByLabelText("补单 240 码"))
  await user.type(screen.getByLabelText("补单 240 码"), "13")
  expect(screen.getByRole("button", { name: "保存配码" })).toBeDisabled()
  await user.clear(screen.getByLabelText("补单 245 码"))
  await user.type(screen.getByLabelText("补单 245 码"), "6")
  expect(grid.getByText("补单合计 19 双 · 试算上限 20 双")).toBeVisible()
  expect(grid.getByRole("row", { name: "补后汇总 28 14 42" })).toBeVisible()
  expect(screen.getByRole("button", { name: "保存配码" })).toBeEnabled()
  await user.click(screen.getByRole("button", { name: "保存配码" }))
  await waitFor(() =>
    expect(saveAllocation).toHaveBeenCalledWith(
      expect.objectContaining({
        brand: "cbanner_mens",
        product_id: 1,
        version: 0,
        sizes: { "240": 13, "245": 6 },
      })
    )
  )
  expect(await screen.findByText("配码已保存")).toBeVisible()
  expect(grid.getByRole("row", { name: "补单 13 6 19" })).toBeVisible()
})

test("无手动配码权限时保持建议配码只读", async () => {
  permission.manage = false
  const data = response()
  data.brand_grades = ["B"]
  data.items[0].allocation = { "35": 15 }
  data.items[0].suggested_quantity = 15
  load.mockResolvedValue(data)
  render(<ReplenishmentPage />)

  expect(await screen.findByRole("form", { name: "A 建议配码" })).toBeVisible()
  expect(
    screen.queryByRole("button", { name: "修改配码" })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole("textbox", { name: "补单 35 码" })
  ).not.toBeInTheDocument()
})

test.each([
  ["cbanner_womens", "一般", "本款分码净销 · 29 天 · 正净销 80 双"],
  ["eblan", "B", "品类模板 · 优先补齐 36–38 码"],
])("%s 清单直接预配，保留零补量的毫米码及来源", async (brand, grade, basis) => {
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  fireEvent.change(screen.getByLabelText("品牌"), { target: { value: brand } })
  const data = response()
  data.brand_grades = [grade]
  const item = data.items[0]
  const quantities = [0, 5, 10, 20, 15, 8, 2]
  item.grade = grade
  item.sku = "B-01"
  item.suggested_quantity = 60
  item.allocation_basis = basis
  item.size_details = quantities.map((quantity, i) => ({
    ...item.size_details[0],
    name: String(220 + i * 5),
    ratio: i,
    suggested_quantity: quantity,
  }))
  const allocation = Object.fromEntries(
    item.size_details.map((row) => [row.name, row.suggested_quantity])
  )
  if (brand === "eblan") item.allocation = allocation
  else item.preview_allocation = allocation
  load.mockResolvedValue(data)
  fireEvent.click(screen.getByRole("button", { name: "查询" }))
  const grid = within(
    await screen.findByRole("form", { name: "B-01 建议配码" })
  )
  expect(
    grid
      .getAllByRole("columnheader")
      .slice(1, -1)
      .map((el) => el.textContent)
  ).toEqual(["220", "225", "230", "235", "240", "245", "250"])
  expect(
    within(grid.getByRole("row", { name: /^补单 / }))
      .getAllByRole("cell")
      .slice(0, -1)
      .map((el) => Number(el.textContent))
  ).toEqual(quantities)
  expect(grid.getByRole("cell", { name: "60" })).toBeVisible()
  expect(grid.getByText(basis)).toBeVisible()
  expect(grid.queryByText(/无发货记录/)).not.toBeInTheDocument()
  expect(screen.getByRole("button", { name: "复核与配码" })).toBeEnabled()
})

test("男鞋样本不足提示待确认，停补款不展示配码", async () => {
  const data = response()
  data.brand_grades = ["B"]
  const item = data.items[0]
  item.pending_reasons = ["本款发货 20 双，未达 30 双"]
  data.items.push({
    ...item,
    id: 2,
    sku: "B",
    suggested_quantity: 0,
    pending_reasons: [],
  })
  load.mockResolvedValue(data)
  render(<ReplenishmentPage />)
  const status = await screen.findByText("配码待确认")
  expect(status.parentElement).toHaveTextContent("本款发货 20 双，未达 30 双")
  expect(
    screen.queryByRole("form", { name: /建议配码/ })
  ).not.toBeInTheDocument()
})

test("品牌试评保留原等级，切换等级查看全部并隐藏合计起订规则", async () => {
  const data = response()
  data.brand_grades = ["S", "A", "B", "待核对"]
  Object.assign(data.items[0], {
    grade: "待核对",
    original_grade: "B",
    rule_notes: ["常规周销 15 双"],
    replenishment_reason: "到货后缺口 35 双",
    pending_reasons: ["核实季末日期"],
  })
  load.mockResolvedValue(data)
  render(<ReplenishmentPage />)
  expect(await screen.findByText("原 B")).toBeInTheDocument()
  expect(screen.getByText("核实季末日期")).toBeInTheDocument()
  expect(screen.queryByText("设置供应商规则")).not.toBeInTheDocument()
  expect(screen.queryByText("供应商起订汇总")).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText("商品分级"), {
    target: { value: "B" },
  })
  fireEvent.click(screen.getByRole("button", { name: "查询" }))
  await waitFor(() =>
    expect(load.mock.calls.at(-1)?.[0]).toMatchObject({
      brand: "cbanner_mens",
      grade: "B",
      status: "all",
    })
  )
})

test("按货号展示本次试算的补货依据，保留复核说明且不另发请求", async () => {
  permission.manage = false
  const data = response()
  data.brand_grades = ["B"]
  const item = data.items[0]
  Object.assign(item, {
    brand: "cbanner_mens",
    original_grade: "A",
    grade: "B",
    suggested_quantity: 48,
    replenishment_reason: "到货后最大缺口 41 双，待采购审核",
    calculation_basis: {
      测算范围: "目标 21 天，仅计入期内确认到货 5 双",
      起订与箱规:
        "缺口 41 双达到起订量 40 双，按每箱 12 双向上取整，建议补 48 双",
    },
    rule_notes: ["常规周销 28，月销 96"],
    pending_reasons: ["核实季末日期"],
  })
  data.items.push({
    ...item,
    id: 2,
    sku: "B",
    blocked_reason: "商品组已确认清仓",
    suggested_quantity: null,
  })
  load.mockResolvedValue(data)
  render(<ReplenishmentPage />)
  expect(await screen.findByText(item.replenishment_reason!)).toBeVisible()
  expect(
    screen.queryByRole("button", { name: "B 查看补货依据" })
  ).not.toBeInTheDocument()
  const trigger = screen.getByRole("button", { name: "A 查看补货依据" })
  fireEvent.click(trigger)
  const dialog = await screen.findByRole("dialog", { name: "补货依据" })
  expect(dialog).toHaveTextContent("A · 休闲鞋 · 黑 · 工厂甲")
  expect(dialog).toHaveTextContent("原 A · 试评 B")
  expect(dialog).toHaveTextContent("目标 21 天，仅计入期内确认到货 5 双")
  expect(dialog).toHaveTextContent("按每箱 12 双向上取整，建议补 48 双")
  expect(within(dialog).getByText("核实季末日期")).toBeVisible()
  fireEvent.click(within(dialog).getByText("分级与配码说明"))
  expect(within(dialog).getByText("常规周销 28，月销 96")).toBeVisible()
  fireEvent.keyDown(dialog, { key: "Escape" })
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
  expect(load).toHaveBeenCalledTimes(1)
})

test("供应商规则展示分码需求、在途抵扣与交期风险，零补货仍能核对原因", async () => {
  const data = response()
  const item = data.items[0]
  item.suggested_quantity = 0
  item.replenishment_reason = "各码库存已覆盖目标需求"
  item.calculation_basis = { 库存抵扣: "扣除同码现货和采购在途" }
  item.size_details[0].target_demand = "10.50"
  item.size_details[0].suggested_quantity = 0
  load.mockResolvedValue(data)
  render(<ReplenishmentPage />)
  expect(await screen.findByText("各码库存已覆盖目标需求")).toBeVisible()
  expect(screen.getByText("交期内可能缺货 35 码")).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "A 查看补货依据" }))
  const dialog = within(await screen.findByRole("dialog", { name: "补货依据" }))
  expect(dialog.getByText("暂不补货")).toBeVisible()
  expect(dialog.getByText("扣除同码现货和采购在途")).toBeVisible()
  expect(dialog.getByRole("row", { name: "35 1 10.50 5 6 0" })).toBeVisible()
})

test("smiley grades use fixed windows and show the size target after purchases", async () => {
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  fireEvent.change(screen.getByLabelText("品牌"), {
    target: { value: "smiley" },
  })
  expect(screen.queryByLabelText("销量统计天数")).not.toBeInTheDocument()
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText("商品分级"), {
    target: { value: "动销" },
  })
  const result = response()
  result.brand_rules = {
    slow_sales: 30,
    clear_stock: 100,
    hot_sales: 500,
    active_sales: 300,
    active_target: 155,
    hot_target: 310,
    low_size: 10,
    ratios: [11, 20, 26, 21, 14, 8],
  }
  const item = result.items[0]
  Object.assign(item, {
    sku: "SMILEY-1",
    grade: "动销",
    sales_180: 342,
    sales_365: null,
    target_quantity: 150,
    suggested_quantity: 4,
    replenishment_reason: "35 码现货＜10 双",
    calculation_basis: { 分码计算: "只合计正缺口，尺码之间不抵扣，共补 4 双" },
  })
  Object.assign(item.size_details[0], {
    ratio: 10,
    target_quantity: 15,
    suggested_quantity: 4,
  })
  load.mockResolvedValue(result)
  fireEvent.click(screen.getByRole("button", { name: "查询" }))
  await screen.findByText("SMILEY-1")
  expect(load.mock.calls[1][0]).toMatchObject({
    brand: "smiley",
    grade: "动销",
    status: "all",
  })
  expect(screen.queryByText("设置供应商规则")).not.toBeInTheDocument()
  const rules = screen.getByRole("region", { name: "笑脸补单规则" })
  expect(rules).toHaveTextContent("切货优先于滞销，爆款优先于动销")
  expect(rules).toHaveTextContent("切货近 365 天净销 ≤ 30 且库存＞100")
  expect(rules).toHaveTextContent("滞销近 365 天净销 ≤ 30")
  expect(rules).toHaveTextContent("动销近 180 天净销 ≥ 300")
  expect(rules).toHaveTextContent("爆款近 180 天净销 ≥ 500")
  expect(rules).toHaveTextContent("动销按 155 双、爆款按 310 双分码")
  expect(rules).toHaveTextContent("35 码 11% · 36 码 20%")
  expect(screen.getByText("已抵扣采购在途")).toBeInTheDocument()
  expect(screen.getByText("342")).toBeInTheDocument()
  expect(screen.getByText("35 码现货＜10 双")).toBeInTheDocument()
  expect(screen.getByText("4 双")).toBeInTheDocument()
  const grid = within(screen.getByRole("form", { name: "SMILEY-1 建议配码" }))
  expect(within(grid.getByRole("row", { name: "补单 4 4" })).getAllByRole("cell")).toHaveLength(2)
  expect(grid.getByText("笑脸固定配比")).toBeVisible()
  expect(screen.getByRole("button", { name: "复核与配码" })).toBeEnabled()
  fireEvent.click(screen.getByRole("button", { name: "SMILEY-1 查看补货依据" }))
  const basis = within(await screen.findByRole("dialog", { name: "补货依据" }))
  expect(basis.getByText(/尺码之间不抵扣/)).toBeVisible()
  expect(basis.getByRole("row", { name: "35 10% 15 5 6 4" })).toBeVisible()
  fireEvent.click(basis.getByRole("button", { name: "关闭" }))
  fireEvent.click(screen.getByText("查看 1 个尺码"))
  expect(
    screen.getByRole("row", { name: "35 10% 15 5 6 4" })
  ).toBeInTheDocument()
})

test("keeps supplier MOQ as returned for the whole supplier rather than the visible item", async () => {
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  expect(screen.queryByLabelText("笑脸补单规则")).not.toBeInTheDocument()
  expect(screen.getByText("35 双")).toBeInTheDocument()
  expect(screen.getByText("供应商合计 70 双")).toBeInTheDocument()
  expect(screen.getAllByText("未达起订量，还差 30 双")).not.toHaveLength(0)
  fireEvent.click(screen.getByText("查看 1 个尺码"))
  expect(screen.getByText(/建议 15 双/)).toHaveTextContent("35 · 建议 15 双")
})

test("drafts apply only on query; pagination retains committed window and transit assumptions", async () => {
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  fireEvent.change(screen.getByLabelText("供应商"), {
    target: { value: "工厂甲" },
  })
  fireEvent.change(screen.getByLabelText("销量统计天数"), {
    target: { value: "15" },
  })
  fireEvent.click(screen.getByRole("checkbox"))
  fireEvent.change(screen.getByLabelText("商品搜索"), {
    target: { value: " A " },
  })
  expect(load).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole("button", { name: "查询" }))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  expect(load.mock.calls[1][0]).toMatchObject({
    supplier: "工厂甲",
    window_days: 15,
    deduct_transit: true,
    query: "A",
    page: 1,
  })
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "下一页" })).toBeEnabled()
  )
  fireEvent.change(screen.getByLabelText("商品搜索"), {
    target: { value: "draft" },
  })
  fireEvent.click(screen.getByRole("button", { name: "下一页" }))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(3))
  expect(load.mock.calls[2][0]).toMatchObject({
    query: "A",
    supplier: "工厂甲",
    page: 2,
  })
})

test("saves supplier-wide MOQ in the committed brand and keeps inputs after a save conflict", async () => {
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  fireEvent.change(screen.getByLabelText("品牌"), {
    target: { value: "cbanner_womens" },
  })
  fireEvent.click(screen.getByRole("button", { name: "设置补货规则" }))
  const dialog = within(screen.getByRole("dialog"))
  await dialog.findByLabelText("供应商交期")
  expect(dialog.getByText(/千百度男鞋 · 工厂甲/)).toBeInTheDocument()
  fireEvent.change(dialog.getByLabelText("供应商交期"), {
    target: { value: "10" },
  })
  fireEvent.change(dialog.getByLabelText("供应商合计起订量"), {
    target: { value: "100" },
  })
  fireEvent.change(dialog.getByLabelText("女鞋 35 配比"), {
    target: { value: "1" },
  })
  fireEvent.change(dialog.getByLabelText("女鞋 36 配比"), {
    target: { value: "2" },
  })
  save.mockRejectedValueOnce(new Error("供应商规则已被其他页面修改"))
  fireEvent.click(dialog.getByRole("button", { name: "保存规则" }))
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "规则已被其他页面修改"
  )
  expect(dialog.getByLabelText("供应商合计起订量")).toHaveValue(100)
  expect(save).toHaveBeenCalledWith({
    brand: "cbanner_mens",
    supplier: "工厂甲",
    lead_days: 10,
    min_order_qty: 100,
    cover_days: 14,
    size_ratios: { 女鞋: { "35": 1, "36": 2 } },
    version: 0,
  })
  fireEvent.click(dialog.getByRole("button", { name: "保存规则" }))
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  )
  expect(load).toHaveBeenCalledTimes(2)
})

test("does not silently save an all-zero size ratio group", async () => {
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  fireEvent.click(screen.getByRole("button", { name: "设置补货规则" }))
  const dialog = within(screen.getByRole("dialog"))
  await dialog.findByLabelText("供应商交期")
  fireEvent.change(dialog.getByLabelText("供应商交期"), {
    target: { value: "10" },
  })
  fireEvent.change(dialog.getByLabelText("供应商合计起订量"), {
    target: { value: "100" },
  })
  fireEvent.change(dialog.getByLabelText("女鞋 35 配比"), {
    target: { value: "0" },
  })
  fireEvent.click(dialog.getByRole("button", { name: "保存规则" }))
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "至少填写一个大于 0"
  )
  expect(save).not.toHaveBeenCalled()
})

test("view-only access hides edits and missing sources show unknown statistics", async () => {
  permission.manage = false
  load.mockResolvedValue({ ...response(), items: [], ready: false })
  render(<ReplenishmentPage />)
  await screen.findByText("数据源未就绪，请先补齐库存及日销")
  expect(
    screen.queryByRole("button", { name: /设置.*规则/ })
  ).not.toBeInTheDocument()
  expect(screen.getByRole("button", { name: /需要补货/ })).toHaveTextContent(
    "—"
  )
  expect(
    screen.queryByRole("region", { name: "供应商规则设置" })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole("button", { name: "去完善规则" })
  ).not.toBeInTheDocument()
})

test("opens supplier rules without querying a supplier and searches all archive suppliers in the committed brand", async () => {
  const data = response()
  data.supplier_options["工厂乙"] = data.supplier_options["工厂甲"]
  load.mockResolvedValue(data)
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  fireEvent.change(screen.getByLabelText("品牌"), {
    target: { value: "cbanner_womens" },
  })
  fireEvent.change(screen.getByLabelText("商品搜索"), {
    target: { value: "不提交的商品筛选" },
  })
  const settings = within(
    screen.getByRole("region", { name: "供应商规则设置" })
  )
  fireEvent.click(settings.getByRole("button", { name: "设置供应商规则" }))
  const picker = within(
    screen.getByRole("dialog", { name: "选择供应商设置规则" })
  )
  expect(picker.getByText(/千百度男鞋/)).toBeInTheDocument()
  expect(picker.getByRole("status")).toHaveTextContent("共 2 家供应商")
  fireEvent.change(picker.getByLabelText("搜索规则供应商"), {
    target: { value: "乙" },
  })
  expect(
    picker.queryByRole("button", { name: "工厂甲，设置规则" })
  ).not.toBeInTheDocument()
  fireEvent.click(picker.getByRole("button", { name: "工厂乙，设置规则" }))
  const editor = within(
    await screen.findByRole("dialog", { name: "供应商补货规则" })
  )
  await editor.findByLabelText("供应商交期")
  expect(editor.getByText(/千百度男鞋 · 工厂乙/)).toBeInTheDocument()
  expect(getRule).toHaveBeenCalledWith(
    "cbanner_mens",
    "工厂乙",
    expect.any(AbortSignal)
  )
  expect(load).toHaveBeenCalledTimes(1)
  expect(save).not.toHaveBeenCalled()
})

test("offers rule setup and pending-product navigation when there are no suggestions", async () => {
  load.mockResolvedValue({ ...response(), items: [], total: 0 })
  render(<ReplenishmentPage />)
  await screen.findByText("暂无有效补货建议")
  fireEvent.click(screen.getByRole("button", { name: "去设置规则" }))
  const picker = within(
    screen.getByRole("dialog", { name: "选择供应商设置规则" })
  )
  expect(picker.getByRole("button", { name: "工厂甲，设置规则" })).toBeEnabled()
  fireEvent.click(picker.getByRole("button", { name: "关闭" }))
  fireEvent.click(screen.getByRole("button", { name: "去完善规则" }))
  expect(
    screen.getByRole("dialog", { name: "选择供应商设置规则" })
  ).toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "关闭" }))
  fireEvent.click(screen.getByRole("button", { name: "查看待完善商品" }))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  expect(load.mock.calls[1][0]).toMatchObject({ status: "pending", page: 1 })
  expect(save).not.toHaveBeenCalled()
})

test("cancels superseded queries and ignores late results", async () => {
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  let resolve!: (value: ReplenishmentResponse) => void
  load.mockReturnValueOnce(
    new Promise<ReplenishmentResponse>((done) => {
      resolve = done
    })
  )
  fireEvent.click(screen.getByRole("button", { name: "刷新" }))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  const signal = load.mock.calls[1][1].signal as AbortSignal
  expect(load.mock.calls[1][1].refresh).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: /数据或规则待完善/ }))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(3))
  expect(signal.aborted).toBe(true)
  await act(async () => resolve({ ...response(), total: 999 }))
  expect(screen.queryByText(/共 999 项/)).not.toBeInTheDocument()
})

test("refresh failures retain suggestions and offer a fresh retry", async () => {
  render(<ReplenishmentPage />)
  await screen.findByText("A")
  let reject!: (reason: Error) => void
  load.mockReturnValueOnce(
    new Promise((_resolve, fail) => {
      reject = fail
    })
  )
  fireEvent.click(screen.getByRole("button", { name: "刷新" }))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  expect(screen.getByText("A")).toBeInTheDocument()
  await act(async () => reject(new Error("连接超时")))
  expect(screen.getByRole("alert")).toHaveTextContent(
    "当前仍显示上次加载的记录"
  )
  expect(screen.getByText("A")).toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "重试" }))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(3))
  expect(load.mock.calls[2][1].refresh).toBe(true)
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  )
})
