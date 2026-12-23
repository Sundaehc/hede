import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { OperationLogDialog } from "@/components/operation-log-dialog"
import type { OperationLogItem } from "@/lib/types"

const { mockListOperationLogs } = vi.hoisted(() => ({
  mockListOperationLogs: vi.fn(),
}))

vi.mock("@/lib/api", () => ({
  listOperationLogs: mockListOperationLogs,
}))

const logItem: OperationLogItem = {
  id: 101,
  module: "account_subject",
  action: "update",
  entity_type: "account_subject",
  entity_id: "20",
  entity_label: "鞋花费用",
  summary: "更新费用科目",
  changed_fields: null,
  before_data: null,
  after_data: null,
  user_id: 1,
  username: "admin",
  display_name: "管理员",
  department_name: null,
  created_at: "2026-10-14T08:00:00Z",
}

beforeEach(() => mockListOperationLogs.mockReset())
afterEach(cleanup)

test("expands a saved inventory batch price log into per-document price changes", async () => {
  const user = userEvent.setup()
  mockListOperationLogs.mockResolvedValue({
    items: [{
      ...logItem,
      module: "inventory",
      action: "batch_update_costs",
      entity_type: "inventory_detail",
      entity_label: "2 条明细",
      summary: "批量改成本价：更新 2 条明细，涉及 2 张单据",
      after_data: {
        updates: { NI22Q3A020104: "280" },
        result: {
          updated_details: 2,
          updated_documents: 2,
          items: [
            { detail_id: 1, document_number: "JH-01", product_code: "NI22Q3A020104", quantity: "6E+1", old_unit_price: "323.18", new_unit_price: "280", new_amount: "16800" },
            { detail_id: 2, document_number: "JH-02", product_code: "NI22Q3A020104", quantity: "1.25", old_unit_price: null, new_unit_price: "280", new_amount: "350" },
          ],
        },
      },
    }],
    total: 1, page: 1, page_size: 20,
  })

  render(<OperationLogDialog module="inventory" open title="经营历程操作日志" onOpenChange={vi.fn()} />)
  const toggle = await screen.findByRole("button", { name: "查看改价明细（2）" })
  expect(screen.queryByRole("table", { name: "批量改价明细" })).not.toBeInTheDocument()
  await user.click(toggle)
  const table = within(screen.getByRole("table", { name: "批量改价明细" }))
  const firstRow = within(table.getByRole("row", { name: /JH-01/ }))
  expect(firstRow.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["NI22Q3A020104", "60", "323.18", "280", "16800"])
  const secondRow = within(table.getByRole("row", { name: /JH-02/ }))
  expect(secondRow.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["NI22Q3A020104", "1.25", "空", "280", "350"])
  await user.click(toggle)
  expect(screen.queryByRole("table", { name: "批量改价明细" })).not.toBeInTheDocument()
})

test.each([false, true])("shows auto-price detail snapshots and labels older data (%s)", async (legacy) => {
  const user = userEvent.setup()
  mockListOperationLogs.mockResolvedValue({
    items: [{
      ...logItem,
      module: "inventory",
      action: "auto_fill_purchase_cost",
      entity_type: "product",
      after_data: {
        legacy_details: legacy,
        details: [{
          detail_id: 44, document_number: "JHTHD-2026-11-25-0028", document_type: "进货退货单",
          date: "2026-11-25", product_code: "SKU-NI", quantity: "5", old_unit_price: null,
          new_unit_price: "260.5", new_amount: "1302.5", price_source: "工厂出货价",
        }],
      },
    }], total: 1, page: 1, page_size: 20,
  })

  render(<OperationLogDialog module="inventory" open title="经营历程操作日志" onOpenChange={vi.fn()} />)
  await user.click(await screen.findByRole("button", { name: "查看补价明细（1）" }))
  const table = within(screen.getByRole("table", { name: "自动补价明细" }))
  const row = within(table.getByRole("row", { name: /JHTHD-2026-11-25-0028/ }))
  expect(row.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "SKU-NI", "5", legacy ? "—" : "空", "260.5", "1302.5", "工厂出货价",
  ])
  expect(Boolean(screen.queryByText(/参考现存记录/))).toBe(legacy)
})

test("shows supplier corrections and changed NI size prices in the import details", async () => {
  mockListOperationLogs.mockResolvedValue({
    items: [{
      ...logItem,
      module: "product",
      action: "import",
      entity_type: "product_import",
      after_data: {
        updated_items: [{
          sku: "NI-001",
          supplier_name: { before: "示例工厂", after: "示例工厂（NI）" },
          female_cost: { before: "178", after: "180" },
          male_cost: { before: "190", after: "190" },
        }],
      },
    }],
    total: 1,
    page: 1,
    page_size: 20,
  })

  render(<OperationLogDialog module="product" open title="商品操作日志" onOpenChange={vi.fn()} />)
  const details = (await screen.findByText("查看导入明细（1）")).closest("details")!
  expect(within(details).getByText("供应商名").parentElement).toHaveTextContent("示例工厂 → 示例工厂（NI）")
  expect(within(details).getByText("女码出货价").parentElement).toHaveTextContent("178 → 180")
  expect(within(details).queryByText("男码出货价")).not.toBeInTheDocument()
})

test.each(["warehouse", "general_customer"] as const)(
  "displays reorder actions in Chinese for %s logs",
  async (module) => {
    mockListOperationLogs.mockResolvedValue({
      items: [{ ...logItem, module, action: "reorder" }],
      total: 1,
      page: 1,
      page_size: 20,
    })

    render(
      <OperationLogDialog
        module={module}
        open
        title="操作日志"
        onOpenChange={vi.fn()}
      />
    )

    const actionLabel = await screen.findByText("调整排序")
    const actionCell = within(actionLabel.closest("tr")!).getAllByRole("cell")[2]

    expect(actionCell).toHaveTextContent("调整排序")
    expect(actionLabel).toHaveAttribute("title", "调整排序")
    expect(screen.queryByText("reorder")).not.toBeInTheDocument()
    expect(screen.queryByTitle("reorder")).not.toBeInTheDocument()
  }
)

test.each(["permanent_delete", "batch_permanent_delete"])(
  "displays %s actions and tooltips in Chinese",
  async (action) => {
    mockListOperationLogs.mockResolvedValue({
      items: [{ ...logItem, module: "product", action }],
      total: 1,
      page: 1,
      page_size: 20,
    })

    render(
      <OperationLogDialog
        module="product"
        open
        title="商品操作日志"
        onOpenChange={vi.fn()}
      />
    )

    const actionLabel = await screen.findByText("彻底删除")
    const actionCell = within(actionLabel.closest("tr")!).getAllByRole("cell")[2]
    expect(actionCell).toHaveTextContent("彻底删除")
    expect(actionLabel).toHaveAttribute("title", "彻底删除")
    expect(screen.queryByText(action)).not.toBeInTheDocument()
    expect(screen.queryByTitle(action)).not.toBeInTheDocument()
  }
)

test.each([
  { entityLabel: "鞋花费用", expectedLabel: "鞋花费用" },
  { entityLabel: null, expectedLabel: "-" },
])(
  "keeps object label $expectedLabel without displaying its ID",
  async ({ entityLabel, expectedLabel }) => {
    mockListOperationLogs.mockResolvedValue({
      items: [{ ...logItem, entity_label: entityLabel }],
      total: 1,
      page: 1,
      page_size: 20,
    })

    render(
      <OperationLogDialog
        module="account_subject"
        open
        title="科目操作日志"
        onOpenChange={vi.fn()}
      />
    )

    const summary = await screen.findByText("更新费用科目")
    const row = summary.closest("tr")!
    const objectCell = within(row).getAllByRole("cell")[3]

    expect(objectCell.textContent).toBe(expectedLabel)
    expect(within(objectCell).queryByText("20")).not.toBeInTheDocument()
    expect(within(objectCell).queryByTitle("20")).not.toBeInTheDocument()
    expect(mockListOperationLogs).toHaveBeenCalledWith({
      module: "account_subject",
      page: 1,
      pageSize: 20,
      query: undefined,
      signal: expect.any(AbortSignal),
    })
  }
)

test("filters inventory logs by document dates and warehouse and sorts operation time across pages", async () => {
  const user = userEvent.setup()
  mockListOperationLogs.mockResolvedValue({
    items: [{ ...logItem, module: "inventory" }],
    total: 24,
    page: 1,
    page_size: 20,
  })
  render(
    <OperationLogDialog
      module="inventory"
      open
      title="经营历程操作日志"
      warehouseOptions={[
        { value: "仙岩仓", label: "仙岩仓" },
        { value: "配送仓", label: "配送仓" },
      ]}
      onOpenChange={vi.fn()}
    />
  )

  await screen.findByText("更新费用科目")
  await user.click(screen.getByRole("button", { name: "自定义" }))
  const start = screen.getByLabelText("单据日期开始日期")
  const end = screen.getByLabelText("单据日期结束日期")
  await user.click(screen.getByRole("button", { name: "打开单据日期开始日期日历" }))
  const calendar = await screen.findByRole("dialog", { name: "单据日期开始日期日历" })
  expect(calendar).toBeVisible()
  await user.keyboard("{Escape}")
  expect(calendar).not.toBeInTheDocument()
  fireEvent.change(start, { target: { value: "2025-12-01" } })
  fireEvent.change(end, { target: { value: "2025-12-07" } })
  await user.click(screen.getByRole("button", { name: "完成" }))
  const warehouseInput = screen.getByRole("combobox", { name: "仓库" })
  const logs = screen.getByRole("dialog", { name: "经营历程操作日志" })
  await user.type(warehouseInput, "仙岩")
  await user.click(await within(logs).findByRole("button", { name: "仙岩仓" }))
  await user.type(warehouseInput, "配送")
  await user.keyboard("{Enter}")
  expect(within(logs).getByRole("button", { name: "移除 配送仓" })).toBeVisible()
  await user.click(screen.getByRole("button", { name: "搜索" }))
  const selected = {
    module: "inventory",
    documentDateStart: "2025-12-01",
    documentDateEnd: "2025-12-07",
    warehouses: ["仙岩仓", "配送仓"],
  }
  expect(mockListOperationLogs).toHaveBeenLastCalledWith(expect.objectContaining({
    ...selected, page: 1, timeSort: "desc",
  }))

  await user.click(screen.getByRole("button", { name: "下一页" }))
  expect(mockListOperationLogs).toHaveBeenLastCalledWith(expect.objectContaining({
    ...selected, page: 2, timeSort: "desc",
  }))
  const timeSort = screen.getByRole("button", { name: /操作时间/ })
  await user.click(timeSort)
  expect(timeSort.closest("th")).toHaveAttribute("aria-sort", "ascending")
  expect(mockListOperationLogs).toHaveBeenLastCalledWith(expect.objectContaining({
    ...selected, page: 1, timeSort: "asc",
  }))
  await user.click(timeSort)
  expect(timeSort.closest("th")).toHaveAttribute("aria-sort", "descending")

  await user.click(screen.getByRole("button", { name: "重置" }))
  expect(screen.getByLabelText("仓库")).toHaveValue("")
  expect(mockListOperationLogs).toHaveBeenLastCalledWith(expect.objectContaining({
    module: "inventory", page: 1, documentDateStart: undefined, documentDateEnd: undefined, warehouses: [],
  }))
})

test("shows historical manual price flags in Chinese in both the summary and details", async () => {
  mockListOperationLogs.mockResolvedValue({
    items: [{
      ...logItem,
      module: "product",
      entity_type: "product",
      entity_label: "SKU001",
      summary: "编辑商品 SKU001：修改了 工厂出货价、cost_manual_override；同步更新 1 条关联单据明细（1 张单据）",
      changed_fields: [
        { field: "cost", label: "工厂出货价", before: "100", after: "120" },
        { field: "cost_manual_override", label: "cost_manual_override", before: false, after: true },
      ],
    }], total: 1, page: 1, page_size: 20,
  })
  render(<OperationLogDialog module="product" open title="商品操作日志" onOpenChange={vi.fn()} />)
  expect(await screen.findByText("编辑商品 SKU001：修改了 工厂出货价、工厂出货价手动维护标记；同步更新 1 条关联单据明细（1 张单据）")).toBeInTheDocument()
  expect(screen.getByText("工厂出货价手动维护标记")).toBeInTheDocument()
  expect(screen.getByText("否 → 是")).toBeInTheDocument()
  expect(screen.queryByText(/cost_manual_override/)).not.toBeInTheDocument()
})
