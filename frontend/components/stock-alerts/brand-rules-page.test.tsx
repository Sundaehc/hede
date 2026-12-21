import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { BrandRulesPage } from "./brand-rules-page"
import { clearStockModuleQueries } from "@/lib/stock-module-query"
import type { BrandRuleField, BrandRuleRecord } from "@/lib/stock-replenishment"

const { read, save } = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }))
vi.mock("@/lib/api", () => ({
  getBrandRules: read,
  saveBrandRules: save,
  getStockAlertOptions: async () => ({
    brands: [
      { value: "other", label: "其他品牌" },
      { value: "smiley", label: "笑脸" },
      { value: "eblan", label: "伊伴" },
    ],
  }),
}))
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ user: { id: 5 } }),
}))

const field: BrandRuleField = {
  key: "hot_sales",
  label: "爆款销量",
  default: 500,
  unit: "双",
  min: 1,
  max: 10000,
  step: 1,
  columns: null,
  total: null,
  order: null,
}
const record: BrandRuleRecord = {
  brand: "smiley",
  label: "笑脸",
  version: 3,
  updated_at: null,
  can_edit: true,
  values: { hot_sales: 520, ratios: [45, 55] },
  groups: [
    {
      section: "商品分级",
      title: "销量线",
      hint: "按净销分级",
      fields: [field],
    },
    {
      section: "配码比例",
      title: "码数",
      hint: "按目标配码",
      fields: [
        {
          ...field,
          key: "ratios",
          label: "动销",
          min: 0,
          max: 100,
          unit: "%",
          default: [40, 60],
          columns: ["35", "36"],
          total: 100,
        },
      ],
    },
  ],
}

beforeEach(() => {
  read.mockReset().mockResolvedValue(record)
  save.mockReset()
})
afterEach(() => {
  cleanup()
  clearStockModuleQueries()
  vi.restoreAllMocks()
})
const button = (name: string) => screen.getByRole("button", { name })
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

test("只读账号能查看当前品牌配置，隐藏写入操作及未支持的品牌", async () => {
  read.mockResolvedValue({
    ...record,
    brand: "eblan",
    label: "伊伴",
    can_edit: false,
  })
  render(<BrandRulesPage initialBrand="eblan" />)
  expect(await screen.findByLabelText("爆款销量")).toHaveAttribute("readonly")
  expect(button("伊伴")).toHaveAttribute("aria-pressed", "true")
  expect(screen.queryByText("其他品牌")).not.toBeInTheDocument()
  expect(screen.queryByText("保存规则")).not.toBeInTheDocument()
  expect(screen.queryByText("恢复默认")).not.toBeInTheDocument()
})

test("跨分类保留草稿，校验合计并按原版本保存", async () => {
  const values = { hot_sales: 510, ratios: [42, 58] }
  save.mockResolvedValue({ ...record, version: 4, values })
  render(<BrandRulesPage />)
  await screen.findByLabelText("爆款销量")
  change("爆款销量", "510")
  fireEvent.click(button("配码比例"))
  change("动销 35 码", "42")
  expect(button("保存规则")).toBeDisabled()
  expect(screen.getByText("合计须为 100%")).toBeVisible()
  change("动销 36 码", "58")
  fireEvent.click(button("保存规则"))
  expect(await screen.findByText(/版本 4 已生效/)).toBeVisible()
  expect(save).toHaveBeenCalledWith({ brand: "smiley", version: 3, values })
  expect(button("保存规则")).toBeDisabled()
  fireEvent.click(button("商品分级"))
  expect(screen.getByLabelText("爆款销量")).toHaveValue(510)
})

test("恢复默认只填入草稿，切换品牌前询问，可撤销", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false)
  render(<BrandRulesPage />)
  expect(await screen.findByLabelText("爆款销量")).toHaveValue(520)
  fireEvent.click(button("恢复默认"))
  expect(screen.getByLabelText("爆款销量")).toHaveValue(500)
  fireEvent.click(button("伊伴"))
  expect(confirm).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(button("撤销"))
  expect(screen.getByLabelText("爆款销量")).toHaveValue(520)
  expect(button("保存规则")).toBeDisabled()
})

test("并发保存失败后保留草稿，确认后重新读取最新版本", async () => {
  save.mockRejectedValue(new Error("规则已被其他人修改"))
  vi.spyOn(window, "confirm").mockReturnValue(true)
  render(<BrandRulesPage />)
  await screen.findByLabelText("爆款销量")
  change("爆款销量", "600")
  fireEvent.click(button("保存规则"))
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "规则已被其他人修改"
  )
  expect(screen.getByLabelText("爆款销量")).toHaveValue(600)
  read.mockResolvedValue({
    ...record,
    version: 4,
    values: { ...record.values, hot_sales: 530 },
  })
  fireEvent.click(button("加载最新版本"))
  await waitFor(() =>
    expect(screen.getByLabelText("爆款销量")).toHaveValue(530)
  )
  expect(button("保存规则")).toBeDisabled()
})
