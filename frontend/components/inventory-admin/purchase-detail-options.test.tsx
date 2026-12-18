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

import { InventoryDetailPanel } from "./inventory-detail-panel"
import { DEFAULT_PURCHASE_PRINT_TEMPLATE } from "./purchase-print-template-editor"
import type {
  InventoryDetail,
  InventoryPrintLabel,
  InventoryRecord,
} from "@/lib/api"
import {
  clearSessionQueryStates,
  SessionQueryProvider,
} from "@/lib/session-query-state"

const { labelsMock, printMock, detailsMock } = vi.hoisted(() => ({
  labelsMock: vi.fn(),
  printMock: vi.fn(),
  detailsMock: vi.fn(),
}))
vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  listDetails: detailsMock,
  listInventoryPrintLabels: labelsMock,
  getPurchasePrintTemplate: async () => ({
    config: DEFAULT_PURCHASE_PRINT_TEMPLATE,
    template: null,
  }),
  listInventoryAccountSubjects: async () => ({ items: [] }),
  listSizeGroupOptions: async () => ({ items: [] }),
}))
vi.mock("@/lib/local-label-print", () => ({
  printLabelsWithLocalAgent: printMock,
  cancelLabelsWithLocalAgent: vi.fn(),
}))

const record = {
  id: 42,
  document_type: "进货订单",
  document_number: "JHDD-42",
  total_count: "5",
  amount: "50",
} as InventoryRecord
const detailDefaults = {
  product_identity_id: null,
  product_name: null,
  color_spec: null,
  color_barcode: null,
  color_name: null,
  extra_fields: null,
  unit_price: null,
  created_at: null,
  updated_at: null,
}
const details = [
  {
    ...detailDefaults,
    id: 101,
    document_id: 42,
    product_code: "SAME",
    remark: "第一行",
    quantity: "2",
    amount: 20,
    size_quantities: { "35": "2" },
  },
  {
    ...detailDefaults,
    id: 102,
    document_id: 42,
    product_code: "SAME",
    remark: "第二行",
    quantity: "3",
    amount: 30,
    size_quantities: { "36": "3" },
  },
] satisfies InventoryDetail[]
const labels = [
  { detail_id: 101, product_code: "SAME", barcode: "SAME35", copies: 2 },
  { detail_id: 102, product_code: "SAME", barcode: "SAME36", copies: 3 },
] as InventoryPrintLabel[]

function panel(userId = 1, nextRecord = record) {
  return (
    <SessionQueryProvider userId={userId}>
      <InventoryDetailPanel
        record={nextRecord}
        suppliers={[]}
        onClose={vi.fn()}
        onTotalChanged={vi.fn()}
      />
    </SessionQueryProvider>
  )
}
async function loaded() {
  await screen.findByText("第二行")
}
function columnNames() {
  return within(screen.getByRole("table"))
    .getAllByRole("columnheader")
    .map((cell) => cell.textContent)
}
async function settings() {
  await userEvent.click(screen.getByRole("button", { name: "字段位置" }))
  return screen.getByRole("dialog", { name: "明细字段位置" })
}

beforeEach(() => {
  window.localStorage.clear()
  clearSessionQueryStates()
  vi.clearAllMocks()
  detailsMock.mockResolvedValue({
    items: details,
    total: 2,
    page: 1,
    page_size: 100,
  })
  labelsMock.mockResolvedValue({ items: labels, label_count: 5 })
  printMock.mockResolvedValue({ ok: true, printed: 5, printer: "Test" })
})
afterEach(cleanup)

test("shows the purchase detail total across pages, including an empty order", async () => {
  const user = userEvent.setup()
  detailsMock
    .mockResolvedValueOnce({ items: [details[0]], total: 101, page: 1, page_size: 100 })
    .mockResolvedValueOnce({ items: [details[1]], total: 101, page: 2, page_size: 100 })
    .mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100 })
  const view = render(panel())
  expect(await screen.findByText("共 101 行明细")).toBeVisible()
  expect(screen.getByText("当前第 1–100 行")).toBeVisible()

  await user.click(screen.getByRole("button", { name: "下一页" }))
  expect(await screen.findByText("当前第 101 行")).toBeVisible()
  expect(screen.getByText("共 101 行明细")).toBeVisible()

  view.rerender(panel(1, { ...record, id: 43 }))
  expect(await screen.findByText("共 0 行明细")).toBeVisible()
})

test("searches the entire order from page one and clears the previous selection and query", async () => {
  const user = userEvent.setup()
  detailsMock.mockImplementation(async (_id, { page, productCode }) => ({
    items: productCode ? [{ ...details[0], product_code: "QG653223M85" }] : [details[1]],
    total: productCode ? 1 : 101, page, page_size: 100,
  }))
  render(panel())
  await user.click(await screen.findByRole("button", { name: "下一页" }))
  await screen.findByText("当前第 101 行")
  await user.click(screen.getByRole("checkbox", { name: "选择明细 SAME" }))
  const search = screen.getByRole("searchbox", { name: "按货号搜索" })
  await user.type(search, " qg653 {Enter}")
  expect(await screen.findByText("匹配 1 行明细")).toBeVisible()
  expect(detailsMock).toHaveBeenLastCalledWith(42, expect.objectContaining({ page: 1, pageSize: 100, productCode: "qg653" }))
  expect(screen.getByRole("button", { name: "复制货号 QG653223M85" })).toBeVisible()
  expect(screen.queryByRole("button", { name: "下一页" })).not.toBeInTheDocument()
  expect(screen.getByRole("button", { name: "打印已选" })).toBeDisabled()
  expect(screen.getByRole("button", { name: "打印整单" })).toBeVisible()
  expect(screen.getByRole("table").querySelector("tfoot")).toHaveTextContent("整单合计")
  await user.click(screen.getByRole("button", { name: "清空货号搜索" }))
  expect(search).toHaveValue("")
  expect(search).toHaveFocus()
  expect(await screen.findByText("共 101 行明细")).toBeVisible()
  expect(detailsMock).toHaveBeenLastCalledWith(42, expect.objectContaining({ page: 1, productCode: undefined }))
})

test("debounces code searches, shows no matches and resets the search on a different document", async () => {
  const user = userEvent.setup()
  detailsMock.mockImplementation(async (_id, { productCode }) => ({
    items: productCode ? [] : details, total: productCode ? 0 : 2, page: 1, page_size: 100,
  }))
  const view = render(panel())
  await loaded()
  const search = screen.getByRole("searchbox", { name: "按货号搜索" })
  await user.type(search, "MISSING")
  expect(await screen.findByText("没有匹配该货号的明细")).toBeVisible()
  expect(screen.getByText("匹配 0 行明细")).toBeVisible()
  expect(detailsMock).toHaveBeenCalledTimes(2)
  await user.keyboard("{Escape}")
  await loaded()
  expect(search).toHaveValue("")
  await user.type(search, "OTHER{Enter}")
  await screen.findByText("匹配 0 行明细")
  view.rerender(panel(1, { ...record, id: 43 }))
  await loaded()
  expect(screen.getByRole("searchbox", { name: "按货号搜索" })).toHaveValue("")
  expect(detailsMock).toHaveBeenLastCalledWith(43, expect.objectContaining({ productCode: undefined }))
  view.rerender(panel(1, { ...record, id: 44, document_type: "进货单" }))
  await screen.findByText(/1-2 \/ 2 条/)
  expect(screen.queryByRole("searchbox", { name: "按货号搜索" })).not.toBeInTheDocument()
})

test("keeps the active code while paging and ignores a late result after clearing", async () => {
  const user = userEvent.setup()
  const pending = Promise.withResolvers<{ items: typeof details; total: number }>()
  detailsMock.mockImplementation(async (_id, { page, productCode }) => {
    if (!productCode) return { items: details, total: 2 }
    return page === 1 ? { items: [details[0]], total: 101 } : pending.promise
  })
  render(panel())
  await loaded()
  await user.type(screen.getByRole("searchbox", { name: "按货号搜索" }), "SAM{Enter}")
  await user.click(await screen.findByRole("button", { name: "下一页" }))
  expect(detailsMock).toHaveBeenLastCalledWith(42, expect.objectContaining({ page: 2, productCode: "SAM" }))
  await user.click(screen.getByRole("button", { name: "清空货号搜索" }))
  await loaded()
  await act(async () => pending.resolve({ items: [details[0]], total: 101 }))
  expect(screen.getByText("共 2 行明细")).toBeVisible()
  expect(screen.getByText("第二行")).toBeVisible()
})

test("copies the exact purchase detail product code without selecting the row", async () => {
  const user = userEvent.setup()
  const writeText = vi.spyOn(navigator.clipboard, "writeText")
  const code = "QG653223M85"
  detailsMock.mockResolvedValue({
    items: [{ ...details[0], product_code: code }],
    total: 1,
    page: 1,
    page_size: 100,
  })

  render(panel())
  const copy = await screen.findByRole("button", { name: `复制货号 ${code}` })
  await user.click(copy)
  expect(writeText).toHaveBeenCalledWith(code)
  await waitFor(() => expect(copy).toHaveAttribute("title", "已复制货号"))
  expect(screen.getByRole("checkbox", { name: `选择明细 ${code}` })).not.toBeChecked()
  writeText.mockRestore()
})

test("linked purchase details show archive remarks and materials as read-only", async () => {
  const remark = "外箱注明商品货号，鞋垫增加防磨条，左右脚分别包装并附上说明。"
  detailsMock.mockResolvedValue({
    items: [{ ...details[0], product_identity_id: 1, remark, extra_fields: { insole_material: "猪皮" } }],
    total: 1,
    page: 1,
    page_size: 100,
  })
  render(panel())
  await screen.findByText(remark)
  await userEvent.click(screen.getByRole("button", { name: "编辑明细" }))
  const input = screen.getByRole("textbox", { name: "商品备注" })
  expect(input).toHaveValue(remark)
  expect(input).toHaveAttribute("readonly")
  const insole = screen.getByRole("textbox", { name: "鞋垫材质" })
  expect(insole).toHaveValue("猪皮")
  expect(insole).toHaveAttribute("readonly")
})

test("shows the archive product name in the purchase detail table", async () => {
  detailsMock.mockResolvedValue({
    items: [{ ...details[0], product_name: "旧单据商品全名", archive_product_name: "女休闲鞋" }, details[1]],
    total: 2,
    page: 1,
    page_size: 100,
  })
  render(panel())
  await loaded()
  const table = screen.getByRole("table") as HTMLTableElement
  const column = (screen.getByRole("columnheader", { name: "品名" }) as HTMLTableCellElement).cellIndex
  expect(table.tBodies[0].rows[0].cells[column]).toHaveTextContent("女休闲鞋")
  expect(table.tBodies[0].rows[1].cells[column]).toHaveTextContent("-")
  expect(within(table).queryByText("旧单据商品全名")).not.toBeInTheDocument()
})

test("page presentation keeps the top tabs visible and returns through the detail close button", async () => {
  const onClose = vi.fn()
  const view = render(
    <SessionQueryProvider userId={1}>
      <nav aria-label="页面标签">采购单管理</nav>
      <InventoryDetailPanel
        record={record}
        suppliers={[]}
        presentation="page"
        onClose={onClose}
        onTotalChanged={vi.fn()}
      />
    </SessionQueryProvider>
  )
  await loaded()
  expect(view.container.querySelector(".fixed.inset-0")).toBeNull()
  const heading = screen.getByRole("heading", { name: /单据明细/ })
  expect(heading.closest(".fixed")).toBeNull()
  expect(screen.getByRole("navigation", { name: "页面标签" })).toBeVisible()
  expect(screen.getByRole("button", { name: "打印已选" })).toBeDisabled()
  expect(screen.getByRole("button", { name: "字段位置" })).toBeVisible()
  await userEvent.click(screen.getByRole("button", { name: "关闭单据明细" }))
  expect(onClose).toHaveBeenCalledOnce()
})

test("prints only selected detail IDs even when goods codes match and an older server returns all labels", async () => {
  render(panel())
  await loaded()
  expect(screen.getByRole("button", { name: "打印已选" })).toBeDisabled()
  await userEvent.click(
    screen.getAllByRole("checkbox", { name: "选择明细 SAME" })[1]
  )
  await userEvent.click(screen.getByRole("button", { name: "打印已选（1）" }))
  await waitFor(() => expect(printMock).toHaveBeenCalledOnce())
  expect(labelsMock).toHaveBeenCalledExactlyOnceWith(
    42,
    expect.any(AbortSignal),
    [102]
  )
  expect(printMock.mock.calls[0][0]).toHaveLength(3)
  expect(
    printMock.mock.calls[0][0].every(
      (label: InventoryPrintLabel) =>
        label.detail_id === 102 && label.barcode === "SAME36"
    )
  ).toBe(true)
})

test("whole-order printing still prints every detail after selecting only one row", async () => {
  render(panel())
  await loaded()
  await userEvent.click(
    screen.getAllByRole("checkbox", { name: "选择明细 SAME" })[0]
  )
  await userEvent.click(screen.getByRole("button", { name: "打印" }))
  await waitFor(() => expect(printMock).toHaveBeenCalledOnce())
  expect(labelsMock).toHaveBeenCalledExactlyOnceWith(
    42,
    expect.any(AbortSignal)
  )
  expect(printMock.mock.calls[0][0]).toHaveLength(5)
})

test("does not send a print job for selected rows without printable sizes", async () => {
  labelsMock.mockResolvedValue({ items: [], label_count: 0 })
  render(panel())
  await loaded()
  await userEvent.click(screen.getByRole("checkbox", { name: "选择全部明细" }))
  await userEvent.click(screen.getByRole("button", { name: "打印已选（2）" }))
  expect(
    await screen.findByText(
      "勾选明细没有数量大于 0 的尺码标签，请核对数量和尺码。"
    )
  ).toBeInTheDocument()
  expect(printMock).not.toHaveBeenCalled()
})

test("moves headers, rows and totals together, remembers the order across orders, and isolates accounts", async () => {
  const view = render(panel())
  await loaded()
  const dialog = await settings()
  const source = dialog.querySelector('[data-column-key="amount"]')!
  const target = dialog.querySelector('[data-column-key="product_code"]')!
  fireEvent.dragStart(source, {
    dataTransfer: { setData: vi.fn(), effectAllowed: "" },
  })
  fireEvent.dragOver(target)
  fireEvent.drop(target)
  await userEvent.click(
    within(dialog).getByRole("button", { name: "应用顺序" })
  )
  expect(columnNames().slice(1, 3)).toEqual(["金额", "商品货号"])
  const table = screen.getByRole("table") as HTMLTableElement
  expect(table.tBodies[0].rows[0].cells[1]).toHaveTextContent("20")
  expect(table.tFoot!.rows[0].cells[1]).toHaveTextContent("50")
  expect(table.tBodies[0].rows[0].cells[1]).toHaveClass("sticky", "left-10")
  view.unmount()
  // Browser reload clears temporary queries before mounting the page again.
  clearSessionQueryStates()
  window.sessionStorage.clear()
  const another = render(panel(1, { ...record, id: 43 }))
  await loaded()
  expect(columnNames()[1]).toBe("金额")
  another.unmount()
  render(panel(2))
  await loaded()
  expect(columnNames()[1]).toBe("商品货号")
})

test("cancels field changes, applies keyboard moves, and restores the default order", async () => {
  render(panel())
  await loaded()
  const dialog = await settings()
  expect(within(dialog).getByRole("button", { name: "应用顺序" })).toBeDisabled()
  expect(within(dialog).getByRole("button", { name: "恢复默认" })).toBeDisabled()
  await userEvent.click(
    within(dialog).getByRole("button", { name: "上移商品备注" })
  )
  await userEvent.click(within(dialog).getByRole("button", { name: "取消" }))
  expect(columnNames()[1]).toBe("商品货号")
  const reopened = await settings()
  within(reopened).getByRole("button", { name: "上移商品备注" }).focus()
  await userEvent.keyboard("{Enter}")
  expect(within(reopened).getByRole("button", { name: "下移商品备注" })).toHaveFocus()
  await userEvent.click(
    within(reopened).getByRole("button", { name: "应用顺序" })
  )
  expect(columnNames()[1]).toBe("商品备注")
  const reset = await settings()
  await userEvent.click(within(reset).getByRole("button", { name: "恢复默认" }))
  await userEvent.click(within(reset).getByRole("button", { name: "应用顺序" }))
  expect(columnNames()[1]).toBe("商品货号")
})

test("moves size columns as one group without changing their internal order", async () => {
  render(panel())
  await loaded()
  const dialog = await settings()
  const source = dialog.querySelector('[data-column-key="sizes"]')!
  const target = dialog.querySelector('[data-column-key="product_code"]')!
  fireEvent.dragStart(source, {
    dataTransfer: { setData: vi.fn(), effectAllowed: "" },
  })
  fireEvent.drop(target)
  await userEvent.click(
    within(dialog).getByRole("button", { name: "应用顺序" })
  )
  expect(columnNames().slice(1, 4)).toEqual(["35", "36", "商品货号"])
  const table = screen.getByRole("table") as HTMLTableElement
  expect(table.tBodies[0].rows[0].cells[1]).toHaveTextContent("2")
  expect(table.tBodies[0].rows[1].cells[2]).toHaveTextContent("3")
})

function pointer(target: Element | Document, type: string, clientX: number) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX })
  Object.defineProperty(event, "pointerId", { value: 1 })
  fireEvent(target, event)
}

test("resizes long material text, keeps widths when reordered and reopened, and isolates accounts", async () => {
  const material = "合成革+上层合成革+织物复合材料"
  detailsMock.mockResolvedValue({ items: [{ ...details[0], extra_fields: { upper_material: material } }, details[1]], total: 2, page: 1, page_size: 100 })
  const view = render(panel())
  await loaded()
  expect(screen.getByTitle(material)).toHaveTextContent(material)
  const table = screen.getByRole("table") as HTMLTableElement
  const originalTableWidth = Number.parseFloat(table.style.width)
  const handle = screen.getByRole("separator", { name: "调整鞋面材质列宽" })
  pointer(handle, "pointerdown", 100)
  pointer(document, "pointermove", 300)
  expect(handle.closest("th")).toHaveStyle({ width: "312px" })
  expect(Number.parseFloat(table.style.width)).toBe(originalTableWidth + 200)
  pointer(document, "pointerup", 300)
  expect(JSON.parse(localStorage.getItem("hede:account-preference:v1:1:purchase-order:detail-column-widths:v1")!)).toMatchObject({ upper_material: 312 })
  const dialog = await settings()
  fireEvent.dragStart(dialog.querySelector('[data-column-key="upper_material"]')!, { dataTransfer: { setData: vi.fn(), effectAllowed: "" } })
  fireEvent.drop(dialog.querySelector('[data-column-key="product_code"]')!)
  await userEvent.click(within(dialog).getByRole("button", { name: "应用顺序" }))
  expect(table.querySelectorAll("col")[1]).toHaveStyle({ width: "312px" })
  expect(table.tBodies[0].rows[0].cells[1]).toHaveTextContent(material)
  expect(table.tBodies[0].rows[0].cells[1]).toHaveClass("sticky", "left-10")
  view.unmount()
  const another = render(panel(1, { ...record, id: 43 }))
  await loaded()
  expect(screen.getByRole("separator", { name: "调整鞋面材质列宽" })).toHaveAttribute("aria-valuenow", "312")
  another.unmount()
  render(panel(2))
  await loaded()
  expect(screen.getByRole("separator", { name: "调整鞋面材质列宽" })).toHaveAttribute("aria-valuenow", "112")
})

test("supports keyboard width changes, minimum and maximum widths, and resetting just one column", async () => {
  render(panel())
  await loaded()
  const material = screen.getByRole("separator", { name: "调整鞋面材质列宽" })
  const remark = screen.getByRole("separator", { name: "调整商品备注列宽" })
  fireEvent.keyDown(remark, { key: "ArrowRight", shiftKey: true })
  fireEvent.keyDown(material, { key: "ArrowRight" })
  expect(material).toHaveAttribute("aria-valuenow", "120")
  pointer(material, "pointerdown", 100)
  pointer(document, "pointermove", -1000)
  pointer(document, "pointerup", -1000)
  expect(material).toHaveAttribute("aria-valuenow", "64")
  pointer(material, "pointerdown", 100)
  pointer(document, "pointermove", 10000)
  pointer(document, "pointerup", 10000)
  expect(material).toHaveAttribute("aria-valuenow", "960")
  fireEvent.doubleClick(material)
  expect(material).toHaveAttribute("aria-valuenow", "112")
  expect(remark).toHaveAttribute("aria-valuenow", "152")
})

test("cancelled or unmounted drags cannot change saved widths or a newly opened order", async () => {
  const view = render(panel())
  await loaded()
  const material = screen.getByRole("separator", { name: "调整鞋面材质列宽" })
  pointer(material, "pointerdown", 100)
  pointer(document, "pointermove", 300)
  pointer(document, "pointercancel", 300)
  expect(material).toHaveAttribute("aria-valuenow", "112")
  pointer(material, "pointerdown", 100)
  pointer(document, "pointermove", 300)
  view.unmount()
  render(panel(1, { ...record, id: 43 }))
  await loaded()
  pointer(document, "pointermove", 500)
  pointer(document, "pointerup", 500)
  expect(screen.getByRole("separator", { name: "调整鞋面材质列宽" })).toHaveAttribute("aria-valuenow", "112")
  expect(localStorage.getItem("hede:account-preference:v1:1:purchase-order:detail-column-widths:v1")).toBeNull()
})
