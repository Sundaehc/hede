import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { InventoryPage } from "@/components/inventory-admin/inventory-page"

const mockCancelExport = vi.hoisted(() => vi.fn())
const { mockListInventory, mockListSelectionIds, mockCustomerShops, mockCustomerUnits, mockCustomerBrands, mockInventoryBrands, mockProductCandidates, mockAccountSubjects, mockCreateRecord, mockCreateDetail, mockSuppliers, mockWarehouses, mockSubmitExport, mockGetExport } = vi.hoisted(() => ({
  mockListInventory: vi.fn(), mockCustomerShops: vi.fn(),
  mockListSelectionIds: vi.fn(),
  mockCustomerUnits: vi.fn(), mockCustomerBrands: vi.fn(),
  mockInventoryBrands: vi.fn(),
  mockProductCandidates: vi.fn(),
  mockAccountSubjects: vi.fn(),
  mockCreateRecord: vi.fn(),
  mockCreateDetail: vi.fn(),
  mockSuppliers: vi.fn(),
  mockWarehouses: vi.fn(),
  mockSubmitExport: vi.fn(),
  mockGetExport: vi.fn(),
}))

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ user: { id: 1, username: "test" } }),
}))

vi.mock("@/components/inventory-admin/inventory-detail-panel", () => ({
  InventoryDetailPanel: ({ record, onClose }: { record: { document_number?: string }; onClose: () => void }) => (
    <div role="dialog" aria-label="单据明细">
      <span>明细：{record.document_number}</span>
      <button onClick={onClose}>关闭明细</button>
    </div>
  ),
}))

vi.mock("@/components/operation-log-dialog", () => ({
  OperationLogDialog: ({ title, onOpenChange }: { title: string; onOpenChange: (open: boolean) => void }) => (
    <div role="dialog" aria-label={title}>
      <button onClick={() => onOpenChange(false)}>关闭日志</button>
    </div>
  ),
}))

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  listInventory: mockListInventory,
  listInventorySelectionIds: mockListSelectionIds,
  listInventoryBrands: mockInventoryBrands,
  listInventoryDetailCandidates: mockProductCandidates,
  listSuppliers: mockSuppliers,
  listWarehouseBrands: async () => ({ items: [] }),
  listWarehouses: mockWarehouses,
  listGeneralCustomerBrands: mockCustomerBrands,
  listGeneralCustomerShops: mockCustomerShops,
  listGeneralCustomerUnits: mockCustomerUnits,
  listInventoryAccountSubjects: mockAccountSubjects,
  createInventoryRecord: mockCreateRecord,
  createDetail: mockCreateDetail,
  submitInventoryExportJob: mockSubmitExport,
  getInventoryExportJob: mockGetExport,
  cancelInventoryExportJob: mockCancelExport,
}))

const readyExport = { id: "export-1", status: "ready", filename: "进销存.xlsx", error: null }

beforeEach(() => {
  vi.clearAllMocks()
  mockCustomerBrands.mockResolvedValue({ items: [] })
  mockCustomerShops.mockResolvedValue({ items: [] })
  mockCustomerUnits.mockResolvedValue({ items: [] })
  mockInventoryBrands.mockResolvedValue({ items: [] })
  mockProductCandidates.mockResolvedValue({ items: [] })
  mockAccountSubjects.mockResolvedValue({ items: [] })
  mockSuppliers.mockResolvedValue({ items: [] })
  mockWarehouses.mockResolvedValue({ items: [] })
  mockListSelectionIds.mockResolvedValue({ ids: [1, 2, 30], total: 3 })
  window.localStorage.clear()
  mockSubmitExport.mockResolvedValue(readyExport)
  mockGetExport.mockResolvedValue(readyExport)
  mockCancelExport.mockResolvedValue({ ...readyExport, status: "cancelled", filename: null })
  mockListInventory.mockResolvedValue({
    items: [{
      id: 1,
      document_number: "EXPORT-0001",
      document_type: "应付款减少",
      date: "2026-09-03",
      supplier: "测试供应商",
      amount: "1000",
      summary: "质量罚款",
    }],
    total: 30,
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("purchase supplier search displays factory codes, matches them and submits supplier names", async () => {
  mockSuppliers.mockResolvedValue({ items: [
    { id: 1, name: "甲鞋厂", factory_code: "  001AbC  " },
    { id: 2, name: "乙鞋厂", factory_code: "001ABD" },
    { id: 3, name: "无编号鞋厂", factory_code: null },
  ] })
  const user = userEvent.setup()
  render(<InventoryPage mode="purchase-orders" />)
  await screen.findByText("EXPORT-0001")
  const input = screen.getByRole("combobox", { name: "客户/供应商" })
  expect(input).toHaveAttribute("placeholder", "供应商名称或工厂货号")
  await user.click(input)
  expect(await screen.findByRole("button", { name: /甲鞋厂\s*001AbC/ })).toHaveAttribute("title", "甲鞋厂（001AbC）")
  expect(screen.getByRole("button", { name: "无编号鞋厂" })).toBeInTheDocument()
  await user.type(input, "abc")
  expect(screen.getByRole("button", { name: /甲鞋厂\s*001AbC/ })).toBeInTheDocument()
  expect(screen.queryByRole("button", { name: /乙鞋厂\s*001ABD/ })).not.toBeInTheDocument()
  await user.keyboard("{Enter}")
  expect(screen.getByRole("button", { name: "移除 甲鞋厂" })).toBeInTheDocument()
  await user.type(input, "001abd{Enter}")
  expect(screen.getByRole("button", { name: "移除 乙鞋厂" })).toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    suppliers: ["甲鞋厂", "乙鞋厂"], document_type: "进货订单", page: 1,
  })))
})

test.each(["pending", "failed"])("shows the list and available filters while customer shops are %s", async (shopState) => {
  if (shopState === "pending") {
    mockCustomerShops.mockReturnValue(new Promise(() => {}))
  } else {
    mockCustomerShops.mockRejectedValue(new Error("店铺暂时不可用"))
  }
  mockInventoryBrands.mockResolvedValue({ items: [{ value: "smiley", label: "笑脸" }] })
  const user = userEvent.setup()
  render(<InventoryPage />)

  await screen.findByText("EXPORT-0001")
  expect(screen.getByRole("button", { name: "刷新列表" })).toBeEnabled()
  await user.click(screen.getByRole("combobox", { name: "品牌" }))
  await user.click(await screen.findByRole("button", { name: "笑脸" }))
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ brands: ["smiley"] })))
  expect(screen.getByText("EXPORT-0001")).toBeInTheDocument()
})

test("cancels replaced list requests and ignores their late responses", async () => {
  let resolveOld!: (response: { items: { id: number; document_number: string }[]; total: number }) => void
  mockListInventory.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve }))
  const { unmount } = render(<InventoryPage />)
  await waitFor(() => expect(mockListInventory).toHaveBeenCalledTimes(1))
  const oldSignal = mockListInventory.mock.calls[0][0].signal as AbortSignal
  expect(oldSignal.aborted).toBe(false)

  fireEvent.click(screen.getByRole("tab", { name: "未完成单据" }))
  await screen.findByText("EXPORT-0001")
  expect(oldSignal.aborted).toBe(true)
  const currentSignal = mockListInventory.mock.lastCall![0].signal as AbortSignal
  expect(currentSignal.aborted).toBe(false)

  await act(async () => {
    resolveOld({ items: [{ id: 99, document_number: "STALE-0001" }], total: 1 })
  })
  expect(screen.queryByText("STALE-0001")).not.toBeInTheDocument()
  expect(screen.getByText("EXPORT-0001")).toBeInTheDocument()

  unmount()
  expect(currentSignal.aborted).toBe(true)
})

test("opens and closes the deferred detail and operation log panels", async () => {
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

  await user.click(screen.getByRole("button", { name: "明细" }))
  const detail = await screen.findByRole("dialog", { name: "单据明细" })
  expect(within(detail).getByText("明细：EXPORT-0001")).toBeInTheDocument()
  await user.click(within(detail).getByRole("button", { name: "关闭明细" }))
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

  await user.click(screen.getByRole("button", { name: "操作日志" }))
  const logs = await screen.findByRole("dialog", { name: "经营历程操作日志" })
  await user.click(within(logs).getByRole("button", { name: "关闭日志" }))
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
})

test("keeps all inventory filters accessible and clears unsubmitted changes", async () => {
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  const filters = within(screen.getByRole("form", { name: "经营历程筛选" }))
  for (const name of ["品牌", "单据类型", "仓库", "客户/供应商", "商品编码"]) {
    expect(filters.getByRole("combobox", { name })).toBeInTheDocument()
  }
  for (const name of ["单据编号", "经手人", "原始货号", "备注"]) {
    expect(filters.getByRole("textbox", { name })).toBeInTheDocument()
  }
  expect(filters.getByRole("button", { name: "清空" })).toBeDisabled()
  await user.type(filters.getByRole("textbox", { name: "单据编号" }), "DRAFT-001")
  expect(filters.getByRole("button", { name: "清空" })).toBeEnabled()
  filters.getByRole("button", { name: "清空" }).focus()
  await user.keyboard("{Enter}")
  expect(filters.getByRole("textbox", { name: "单据编号" })).toHaveValue("")
  expect(filters.getByRole("button", { name: "清空" })).toBeDisabled()
  expect(filters.queryByRole("status")).not.toBeInTheDocument()
})

test("counts applied filter groups and preserves Enter search, refresh and clear", async () => {
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  const filters = within(screen.getByRole("form", { name: "经营历程筛选" }))
  await user.click(filters.getByRole("button", { name: "日" }))
  await user.type(filters.getByRole("textbox", { name: "经手人" }), "张三{Enter}")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    handler: "张三", date_start: expect.any(String), date_end: expect.any(String),
  })))
  expect(filters.getByRole("status")).toHaveTextContent("已应用 2 项筛选")
  await waitFor(() => expect(filters.getByRole("button", { name: "刷新列表" })).toBeEnabled())
  const requestCount = mockListInventory.mock.calls.length
  await user.click(filters.getByRole("button", { name: "刷新列表" }))
  await waitFor(() => expect(mockListInventory.mock.calls.length).toBeGreaterThan(requestCount))
  expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ handler: "张三" }))
  await user.click(filters.getByRole("button", { name: "清空" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    date_start: undefined, date_end: undefined, handler: undefined,
  })))
  expect(filters.getByRole("textbox", { name: "经手人" })).toHaveValue("")
  expect(filters.queryByRole("status")).not.toBeInTheDocument()
})

test("keeps the shared purchase filters in purchase mode", async () => {
  render(<InventoryPage mode="purchase-orders" />)
  await screen.findByText("EXPORT-0001")
  const filters = within(screen.getByRole("form", { name: "采购单筛选" }))
  expect(filters.getByRole("combobox", { name: "客户/供应商" })).toBeInTheDocument()
  expect(filters.getByRole("textbox", { name: "单据编号" })).toBeInTheDocument()
  expect(filters.getByRole("textbox", { name: "货号" })).toBeInTheDocument()
  expect(filters.getByRole("combobox", { name: "品牌" })).toBeInTheDocument()
  expect(filters.getByRole("button", { name: "清空" })).toBeDisabled()
})

test.each(["inventory", "purchase-orders"] as const)("accepts multiple typed handlers and preserves the submitted %s export scope", async (mode) => {
  const user = userEvent.setup()
  const first = render(<InventoryPage mode={mode} />)
  await screen.findByText("EXPORT-0001")
  const input = screen.getByRole("textbox", { name: "经手人" })
  expect(input).toHaveAttribute("placeholder", "姓名，多个用逗号分隔")
  expect(input).toHaveAttribute("rows", "1")
  expect(input).toHaveAccessibleDescription(/匹配任意一人/)
  const requestCount = mockListInventory.mock.calls.length
  await user.type(input, "张三，李四;王五{Shift>}{Enter}{/Shift}赵六")
  const handlers = "张三，李四;王五\n赵六"
  expect(input).toHaveValue(handlers)
  expect(input).toHaveAttribute("rows", "2")
  expect(mockListInventory).toHaveBeenCalledTimes(requestCount)
  await user.keyboard("{Enter}")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    handler: handlers,
    page: 1,
    document_type: mode === "purchase-orders" ? "进货订单" : undefined,
    exclude_document_type: mode === "inventory" ? "进货订单" : undefined,
  })))
  expect(screen.getByRole("status")).toHaveTextContent("已应用 1 项筛选")

  await user.type(input, "，未提交")
  const exportNames = mode === "purchase-orders" ? ["汇总导出", "尺码明细导出", "生产采购单导出"] : ["导出Excel"]
  for (const name of exportNames) {
    const exportButton = screen.getByRole("button", { name })
    await waitFor(() => expect(exportButton).toBeEnabled())
    await user.click(exportButton)
    expect(mockSubmitExport).toHaveBeenLastCalledWith(expect.objectContaining({ handler: handlers }))
  }

  first.unmount()
  render(<InventoryPage mode={mode} />)
  await screen.findByText("EXPORT-0001")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ handler: handlers })))
  expect(screen.getByRole("textbox", { name: "经手人" })).toHaveValue(`${handlers}，未提交`)
  await user.click(screen.getByRole("button", { name: "清空" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ handler: undefined })))
  expect(screen.getByRole("textbox", { name: "经手人" })).toHaveValue("")
})

test("allows pasting multiple handler lines without submitting during composition", async () => {
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  const input = screen.getByRole("textbox", { name: "经手人" })
  await user.click(input)
  await user.paste("张三\n李四\n王五\n赵六")
  expect(input).toHaveAttribute("rows", "3")
  const requestCount = mockListInventory.mock.calls.length
  fireEvent.keyDown(input, { key: "Enter", code: "Enter", isComposing: true })
  expect(mockListInventory).toHaveBeenCalledTimes(requestCount)
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ handler: "张三\n李四\n王五\n赵六" })))
})

test("exports all filtered fine records rather than only the visible page", async () => {
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  await user.type(screen.getByPlaceholderText("摘要/备注"), "罚款")
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    summary: "罚款", completion_status: "completed", exclude_document_type: "进货订单",
  })))
  const exportButton = screen.getByRole("button", { name: "导出Excel" })
  await waitFor(() => expect(exportButton).toBeEnabled())
  await user.click(exportButton)

  expect(mockSubmitExport).toHaveBeenCalledOnce()
  expect(mockSubmitExport.mock.lastCall?.[0]).toMatchObject({
    summary: "罚款", completion_status: "completed", exclude_document_type: "进货订单",
    ids: undefined, document_type: undefined,
  })
  expect(mockSubmitExport.mock.lastCall?.[0]).not.toHaveProperty("page")
})

test.each([true, false])("searches and exports product codes with candidate selection=%s", async (selectCandidate) => {
  mockProductCandidates.mockResolvedValue({ items: [{
    product_code: "QT653891S73", sku: "QT653891S73", original_sku: "QT653891",
    product_name: "休闲鞋", color_name: "黑色", factory_code: "", brand: "cbanner_mens",
  }] })
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  const input = screen.getByRole("combobox", { name: "商品编码" })
  await user.type(input, "QT65")
  const option = await screen.findByRole("button", { name: "QT653891S73" })
  expect(mockProductCandidates).toHaveBeenLastCalledWith({ query: "QT65", limit: 20 })
  const productCode = selectCandidate ? "QT653891S73" : "QT65"
  if (selectCandidate) {
    await user.click(option)
    await user.click(screen.getByRole("button", { name: "搜索" }))
  } else {
    await user.keyboard("{Enter}")
  }
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ product_code: productCode })))
  expect(input).toHaveValue(productCode)
  const exportButton = screen.getByRole("button", { name: "导出Excel" })
  await waitFor(() => expect(exportButton).toBeEnabled())
  await user.click(exportButton)
  expect(mockSubmitExport).toHaveBeenCalledOnce()
  expect(mockSubmitExport).toHaveBeenLastCalledWith(expect.objectContaining({ product_code: productCode }))
})

test("excludes disabled shops and their units from new customer business options", async () => {
  mockCustomerBrands.mockResolvedValue({ items: [{ id: 1, name: "客户品牌" }] })
  mockCustomerShops.mockResolvedValue({ items: [
    { id: 1, customer_name: "客户品牌", shop_name: "启用店铺", is_active: true },
    { id: 2, customer_name: "客户品牌", shop_name: "停用店铺", is_active: false },
  ] })
  mockCustomerUnits.mockResolvedValue({ items: [
    { id: 1, shop_id: 1, unit_name: "启用单位" },
    { id: 2, shop_id: 2, unit_name: "停用单位" },
  ] })
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  await user.click(screen.getByRole("button", { name: "新增经营历程" }))
  const dialog = screen.getByRole("dialog")
  await user.selectOptions(within(dialog).getByRole("combobox"), "批发销售单")
  const customerInput = within(dialog).getByPlaceholderText("选择品牌后选收货客户")
  await user.type(customerInput, "停用")
  expect(within(dialog).getByText("没有可选项")).toBeInTheDocument()
  await user.clear(customerInput)
  await user.type(customerInput, "启用")
  expect(within(dialog).getByRole("button", { name: "客户品牌 / 启用店铺" })).toBeInTheDocument()
  expect(within(dialog).getByRole("button", { name: "客户品牌 / 启用店铺 / 启用单位" })).toBeInTheDocument()
})

test("shows only the selected customer and warehouse names in ordinary import", async () => {
  mockCustomerShops.mockResolvedValue({ items: [
    { id: 1, customer_name: "客户品牌", shop_name: "示例店铺", is_active: true },
  ] })
  mockCustomerUnits.mockResolvedValue({ items: [{ id: 1, shop_id: 1, unit_name: "示例单位" }] })
  mockWarehouses.mockResolvedValue({ items: [{ id: 1, name: "电商仓", brand: "仓库品牌" }] })
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  await user.click(screen.getByRole("button", { name: "导入Excel" }))
  const dialog = within(screen.getByRole("dialog", { name: "导入单据明细" }))
  await user.click(dialog.getByRole("button", { name: "普通导入" }))
  await user.selectOptions(dialog.getByRole("combobox"), "批发销售退货单")

  const customer = dialog.getByPlaceholderText("选择品牌后选收货客户")
  await user.type(customer, "示例单位")
  await user.click(dialog.getByRole("button", { name: "客户品牌 / 示例店铺 / 示例单位" }))
  expect(customer).toHaveValue("示例单位")

  const warehouse = dialog.getByPlaceholderText("选择品牌后选发货仓库")
  await user.click(warehouse)
  await user.click(dialog.getByRole("button", { name: "仓库品牌" }))
  await user.click(dialog.getByRole("button", { name: "电商仓" }))
  expect(warehouse).toHaveValue("电商仓")
})

test("shows the saved customer and warehouse without parent categories when editing business history", async () => {
  mockCustomerShops.mockResolvedValue({ items: [
    { id: 1, customer_name: "客户品牌", shop_name: "示例店铺", is_active: true },
  ] })
  mockCustomerUnits.mockResolvedValue({ items: [{ id: 1, shop_id: 1, unit_name: "示例单位" }] })
  mockWarehouses.mockResolvedValue({ items: [{ id: 1, name: "电商仓", brand: "仓库品牌" }] })
  mockListInventory.mockResolvedValue({ items: [{
    id: 1, document_number: "RETURN-0001", document_type: "批发销售退货单",
    supplier: "示例单位", warehouse: "电商仓", date: "2026-11-24",
  }], total: 1 })
  const user = userEvent.setup()
  render(<InventoryPage />)

  const row = (await screen.findByText("RETURN-0001")).closest("tr")!
  await user.click(within(row).getByTitle("编辑"))
  const dialog = within(screen.getByRole("dialog", { name: "编辑经营历程" }))
  expect(dialog.getByPlaceholderText("选择品牌后选收货客户")).toHaveValue("示例单位")
  expect(dialog.getByPlaceholderText("选择品牌后选发货仓库")).toHaveValue("电商仓")
})

test("creates a record with an accounting subject from the searchable grouped dropdown", async () => {
  mockAccountSubjects.mockResolvedValue({ items: [
    { id: 1, name: "大底收入", category: "收入类" },
    { id: 2, name: "包装费用", category: "支出类" },
  ] })
  mockCreateRecord.mockResolvedValue({ item: { id: 22 } })
  mockCreateDetail.mockResolvedValue({ item: { id: 23 } })
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  await user.click(screen.getByRole("button", { name: "新增经营历程" }))
  const dialog = screen.getByRole("dialog", { name: "新增经营历程" })
  await user.selectOptions(within(dialog).getByRole("combobox"), "应付款减少")
  await user.type(within(dialog).getByLabelText("减少金额"), "268.5")
  await user.type(within(dialog).getByLabelText("明细备注"), "包装调整")
  await user.click(within(dialog).getByLabelText("费用项目名 / 科目"))
  await user.type(within(dialog).getByRole("combobox", { name: "搜索科目" }), "包装")
  await user.click(within(dialog).getByRole("option", { name: "包装费用" }))
  expect(within(dialog).getByLabelText("减少金额")).toHaveValue(268.5)
  await user.click(within(dialog).getByRole("button", { name: "保存" }))
  await waitFor(() => expect(mockCreateRecord).toHaveBeenCalledWith(expect.objectContaining({ document_type: "应付款减少" })))
  await waitFor(() => expect(mockCreateDetail).toHaveBeenCalledWith(22, {
    product_code: "",
    product_name: "包装费用",
    amount: "268.5",
    remark: "包装调整",
  }))
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "新增经营历程" })).not.toBeInTheDocument())
})

test.each(["inventory", "purchase-orders"] as const)("searches and exports using unified brand options in %s without warehouses", async (mode) => {
  mockInventoryBrands.mockResolvedValue({ items: [
    { value: "yandou", label: "烟斗" },
    { value: "custom", label: "自定义品牌" },
  ] })
  const user = userEvent.setup()
  render(<InventoryPage mode={mode} />)
  await screen.findByText("EXPORT-0001")
  await user.click(screen.getByPlaceholderText("选择品牌"))
  await user.click(await screen.findByRole("button", { name: "烟斗" }))
  await user.click(await screen.findByRole("button", { name: "自定义品牌" }))
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    brands: ["yandou", "custom"],
    completion_status: mode === "inventory" ? "completed" : undefined,
    document_type: mode === "purchase-orders" ? "进货订单" : undefined,
  })))
  for (const name of mode === "purchase-orders" ? ["汇总导出", "尺码明细导出", "生产采购单导出"] : ["导出Excel"]) {
    await user.click(screen.getByRole("button", { name }))
    expect(mockSubmitExport).toHaveBeenLastCalledWith(expect.objectContaining({ brands: ["yandou", "custom"] }))
  }
})

test("preserves applied purchase brands across paging, detail views, selection and return, then clears them", async () => {
  mockInventoryBrands.mockResolvedValue({ items: [
    { value: "yandou", label: "烟斗" },
    { value: "custom", label: "自定义品牌" },
  ] })
  const user = userEvent.setup()
  const first = render(<InventoryPage mode="purchase-orders" />)
  await screen.findByText("EXPORT-0001")
  await user.click(screen.getByRole("combobox", { name: "品牌" }))
  await user.click(await screen.findByRole("button", { name: "烟斗" }))
  await user.type(screen.getByRole("textbox", { name: "货号" }), "SKU-01")
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    brands: ["yandou"], document_type: "进货订单", product_code: "SKU-01", page: 1,
    purchaseDetailMode: "summary",
  })))
  await user.click(screen.getByText("下一页"))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ brands: ["yandou"], page: 2 })))
  await user.click(screen.getByRole("button", { name: "按尺码" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    brands: ["yandou"], page: 1, purchaseDetailMode: "size_rows",
  })))
  const requestCount = mockListInventory.mock.calls.length
  await user.click(screen.getByRole("combobox", { name: "品牌" }))
  await user.click(await screen.findByRole("button", { name: "自定义品牌" }))
  expect(mockListInventory).toHaveBeenCalledTimes(requestCount)
  await user.click(screen.getByRole("button", { name: "全选筛选结果" }))
  await waitFor(() => expect(mockListSelectionIds).toHaveBeenCalledWith(expect.objectContaining({
    brands: ["yandou"], document_type: "进货订单", product_code: "SKU-01",
  })))
  await user.click(screen.getByRole("button", { name: "取消选择" }))
  for (const name of ["汇总导出", "尺码明细导出", "生产采购单导出"]) {
    await user.click(screen.getByRole("button", { name }))
    expect(mockSubmitExport).toHaveBeenLastCalledWith(expect.objectContaining({ brands: ["yandou"] }))
  }

  first.unmount()
  const inventory = render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ brands: undefined })))
  expect(screen.queryByRole("button", { name: "移除 烟斗" })).not.toBeInTheDocument()
  inventory.unmount()
  render(<InventoryPage mode="purchase-orders" />)
  await screen.findByText("EXPORT-0001")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ brands: ["yandou"] })))
  expect(screen.getByRole("button", { name: "移除 自定义品牌" })).toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "清空" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    brands: undefined, document_type: "进货订单", page: 1,
  })))
  expect(screen.queryByRole("button", { name: "移除 烟斗" })).not.toBeInTheDocument()
  expect(screen.queryByText(/已应用 \d+ 项筛选/)).not.toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: /下载中心/ }))
  expect(within(await screen.findByRole("dialog", { name: "下载中心" })).getByRole("link", { name: "下载 Excel" })).toBeInTheDocument()
})

test.each(["inventory", "purchase-orders"] as const)("shows new supplier brand names rather than internal codes in %s creation and import controls", async (mode) => {
  const brandCode = "supplier_brand_33aa8a0c3b6a"
  mockInventoryBrands.mockResolvedValue({ items: [{ value: brandCode, label: "千百度赫锦" }] })
  mockSuppliers.mockResolvedValue({ items: [{ id: 1676, brand: brandCode, name: "靓典（千百度赫锦）" }] })
  const user = userEvent.setup()
  render(<InventoryPage mode={mode} />)
  await screen.findByText("EXPORT-0001")
  if (mode === "inventory") {
    await user.click(screen.getByRole("combobox", { name: "品牌" }))
    await user.click(await screen.findByRole("button", { name: "千百度赫锦" }))
    await user.click(screen.getByRole("button", { name: "搜索" }))
    await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ brands: [brandCode] })))
  }
  await user.click(screen.getByRole("button", { name: mode === "inventory" ? "新增经营历程" : "新增采购单" }))
  const dialog = screen.getByRole("dialog", { name: mode === "inventory" ? "新增经营历程" : "新增采购单" })
  const supplier = within(dialog).getByPlaceholderText("选择品牌后选供应商")
  await user.click(supplier)
  await user.click(await within(dialog).findByRole("button", { name: "千百度赫锦" }))
  await user.click(within(dialog).getByRole("button", { name: "靓典（千百度赫锦）" }))
  expect(supplier).toHaveValue("千百度赫锦 / 靓典（千百度赫锦）")
  expect(within(dialog).queryByText(brandCode)).not.toBeInTheDocument()
  await user.click(within(dialog).getByRole("button", { name: "取消" }))
  if (mode === "purchase-orders") return
  await user.click(screen.getByRole("button", { name: "导入Excel" }))
  const importDialog = screen.getByRole("dialog", { name: "导入单据明细" })
  await user.click(within(importDialog).getByRole("button", { name: "按模板导入" }))
  const fallbackBrand = within(importDialog).getByRole("combobox", { name: "备用品牌" })
  await user.selectOptions(fallbackBrand, brandCode)
  expect(fallbackBrand).toHaveValue(brandCode)
  expect(within(fallbackBrand).getByRole("option", { name: "千百度赫锦" })).toBeInTheDocument()
  await user.click(within(importDialog).getByRole("button", { name: "普通导入" }))
  const importSupplier = within(importDialog).getByPlaceholderText("选择品牌后选供货单位")
  await user.type(importSupplier, "赫锦")
  expect(within(importDialog).getByRole("button", { name: "千百度赫锦 / 靓典（千百度赫锦）" })).toBeInTheDocument()
  expect(within(importDialog).queryByText(brandCode)).not.toBeInTheDocument()
})

test("restores inventory filters after another page and keeps purchase queries isolated", async () => {
  const user = userEvent.setup()
  const first = render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  await user.type(screen.getByPlaceholderText("输入单据编号"), "KEEP-123")
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ document_number: "KEEP-123" })))
  first.unmount()

  const purchase = render(<InventoryPage mode="purchase-orders" />)
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ document_type: "进货订单", document_number: undefined })))
  expect(screen.getByRole("textbox", { name: "单据编号" })).toHaveValue("")
  await user.type(screen.getByRole("textbox", { name: "单据编号" }), "PURCHASE-456{Enter}")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ document_type: "进货订单", document_number: "PURCHASE-456" })))
  purchase.unmount()

  const restored = render(<InventoryPage />)
  expect(screen.getByPlaceholderText("输入单据编号")).toHaveValue("KEEP-123")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ document_number: "KEEP-123" })))
  await user.click(screen.getByRole("button", { name: "清空" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ document_number: undefined })))
  restored.unmount()

  const restoredPurchase = render(<InventoryPage mode="purchase-orders" />)
  expect(screen.getByRole("textbox", { name: "单据编号" })).toHaveValue("PURCHASE-456")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ document_type: "进货订单", document_number: "PURCHASE-456" })))
  restoredPurchase.unmount()

  render(<InventoryPage />)
  expect(screen.getByPlaceholderText("输入单据编号")).toHaveValue("")
  await screen.findByText("EXPORT-0001")
})

test("filters purchase SKU results by color across pages and exports", async () => {
  mockListInventory.mockImplementation(async ({ purchase_colors }: { purchase_colors?: string[] }) => ({
    items: [{ id: 1, document_id: 1, document_number: "COLOR-0001", product_code: "SKU001" }],
    total: purchase_colors?.length ? 11 : 30,
    purchase_color_options: [{ value: "01 / 黑色", count: 19 }, { value: "02 / 白色", count: 11 }],
  }))
  const user = userEvent.setup()
  render(<InventoryPage mode="purchase-orders" />)
  expect(screen.queryByRole("button", { name: "筛选颜色" })).not.toBeInTheDocument()
  await user.type(screen.getByRole("textbox", { name: "货号" }), "SKU001{Enter}")
  await user.click(await screen.findByRole("button", { name: "筛选颜色" }))
  await user.click(screen.getByRole("checkbox", { name: /01 \/ 黑色/ }))
  await user.click(screen.getByRole("button", { name: "确定" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    product_code: "SKU001", purchase_colors: ["02 / 白色"], page: 1,
  })))
  await user.click(screen.getByText("下一页"))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    purchase_colors: ["02 / 白色"], page: 2,
  })))
  await user.click(screen.getByRole("button", { name: "汇总导出" }))
  expect(mockSubmitExport).toHaveBeenLastCalledWith(expect.objectContaining({ purchase_colors: ["02 / 白色"] }))
  await user.click(screen.getByRole("button", { name: "颜色已筛选" }))
  await user.click(screen.getByRole("button", { name: "清除筛选" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    purchase_colors: undefined, page: 1,
  })))
})

test.each(["button", "enter"])("filters purchase document numbers through %s, paginates and exports all modes", async (submitMode) => {
  const user = userEvent.setup()
  render(<InventoryPage mode="purchase-orders" />)
  await screen.findByText("EXPORT-0001")
  const filters = within(screen.getByRole("form", { name: "采购单筛选" }))

  await user.click(screen.getByText("下一页"))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })))
  const callsBeforeTyping = mockListInventory.mock.calls.length
  const input = filters.getByRole("textbox", { name: "单据编号" })
  await user.type(input, "  JHDD-2026-0001  ")
  expect(mockListInventory).toHaveBeenCalledTimes(callsBeforeTyping)
  expect(filters.getByRole("button", { name: "清空" })).toBeEnabled()
  if (submitMode === "button") {
    await user.click(filters.getByRole("button", { name: "搜索" }))
  } else {
    await user.keyboard("{Enter}")
  }
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    document_number: "JHDD-2026-0001", document_type: "进货订单", page: 1,
  })))
  expect(filters.getByRole("status")).toHaveTextContent("已应用 1 项筛选")

  await user.click(screen.getByText("下一页"))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    document_number: "JHDD-2026-0001", document_type: "进货订单", page: 2,
  })))

  await user.clear(input)
  await user.type(input, "UNSUBMITTED")
  const exportModes = [
    { label: "汇总导出", mode: "summary" },
    { label: "尺码明细导出", mode: "size_rows" },
    { label: "生产采购单导出", mode: "production_order" },
  ]
  for (const exportMode of exportModes) {
    const exportButton = screen.getByRole("button", { name: exportMode.label })
    await waitFor(() => expect(exportButton).toBeEnabled())
    await user.click(exportButton)
    expect(mockSubmitExport).toHaveBeenLastCalledWith(expect.objectContaining({
      document_number: "JHDD-2026-0001", document_type: "进货订单", purchase_export_mode: exportMode.mode,
    }))
    expect(mockSubmitExport.mock.lastCall?.[0]).not.toHaveProperty("page")
  }
  expect(mockSubmitExport).toHaveBeenCalledTimes(exportModes.length)

  await user.click(filters.getByRole("button", { name: "清空" }))
  expect(input).toHaveValue("")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    document_number: undefined, document_type: "进货订单", page: 1,
  })))
  expect(filters.queryByRole("status")).not.toBeInTheDocument()
  expect(filters.getByRole("button", { name: "清空" })).toBeDisabled()
})

test("searches and exports by document number, then clears the filter", async () => {
  const user = userEvent.setup()
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")

  await user.type(screen.getByPlaceholderText("输入单据编号"), "0001")
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    document_number: "0001", exclude_document_type: "进货订单",
  })))

  await user.click(screen.getByRole("button", { name: "导出Excel" }))
  expect(mockSubmitExport).toHaveBeenLastCalledWith(expect.objectContaining({ document_number: "0001" }))

  await user.click(screen.getByRole("button", { name: "清空" }))
  expect(screen.getByPlaceholderText("输入单据编号")).toHaveValue("")
  await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
    document_number: undefined,
  })))
})

test.each(["应付款减少", "应付款增加", "应收款减少", "应收款增加"])(
  "allows exporting when %s is the selected document type",
  async (documentType) => {
    const user = userEvent.setup()
    render(<InventoryPage />)
    await screen.findByText("EXPORT-0001")
    await user.click(screen.getByPlaceholderText("选择单据类型"))
    await user.click(screen.getByRole("button", { name: documentType }))
    await user.click(screen.getByRole("button", { name: "搜索" }))
    await waitFor(() => expect(mockListInventory).toHaveBeenLastCalledWith(expect.objectContaining({
      document_types: [documentType],
    })))
    const exportButton = screen.getByRole("button", { name: "导出Excel" })
    await waitFor(() => expect(exportButton).toBeEnabled())
    await user.click(exportButton)

    expect(mockSubmitExport).toHaveBeenCalledOnce()
    expect(mockSubmitExport).toHaveBeenLastCalledWith(expect.objectContaining({ document_types: [documentType] }))
    expect(screen.queryByText("暂不支持导出")).not.toBeInTheDocument()
  },
)

test("resumes a cross-page export after returning to the page and offers a browser download", async () => {
  const ids = Array.from({ length: 1_500 }, (_, index) => 100_000 + index)
  mockListSelectionIds.mockResolvedValue({ ids, total: ids.length })
  mockListInventory.mockResolvedValue({
    items: [{ id: ids[0], document_number: "EXPORT-0001", document_type: "应付款减少" }],
    total: ids.length,
  })
  mockSubmitExport.mockResolvedValueOnce({ ...readyExport, status: "queued", filename: null })
  mockGetExport.mockResolvedValueOnce({ ...readyExport, status: "running", filename: null })
  const user = userEvent.setup()
  const first = render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")
  await user.click(screen.getByRole("button", { name: "全选筛选结果" }))
  await screen.findByText(/已选 1500 张单据/)
  await user.click(screen.getByRole("button", { name: "导出Excel" }))

  expect(mockSubmitExport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    ids, exclude_document_type: "进货订单", completion_status: "completed",
  }))
  const center = within(await screen.findByRole("dialog", { name: "下载中心" }))
  await center.findByText("正在生成 Excel…")
  expect(center.getByRole("button", { name: "取消导出" })).toBeEnabled()
  await user.click(center.getByRole("button", { name: "关闭下载中心" }))
  expect(screen.queryByRole("dialog", { name: "下载中心" })).not.toBeInTheDocument()
  expect(mockCancelExport).not.toHaveBeenCalled()
  expect(screen.getByRole("button", { name: "导出Excel" })).toBeDisabled()
  const signal = mockGetExport.mock.lastCall?.[1] as AbortSignal
  first.unmount()
  expect(signal.aborted).toBe(true)
  render(<InventoryPage />)
  await user.click(screen.getByRole("button", { name: /下载中心/ }))
  const restored = within(await screen.findByRole("dialog", { name: "下载中心" }))
  expect(await restored.findByRole("link", { name: "下载 Excel" })).toHaveAttribute("href", "/api/inventory/export/jobs/export-1/download")
  expect(mockSubmitExport).toHaveBeenCalledOnce()
})

test("cancels the queued export even when clicked before submission returns", async () => {
  const user = userEvent.setup()
  let finishSubmission!: (job: { id: string; status: string; filename: null; error: null }) => void
  mockSubmitExport.mockReturnValueOnce(new Promise((resolve) => { finishSubmission = resolve }))
  mockGetExport.mockReturnValueOnce(new Promise(() => {}))
  render(<InventoryPage />)
  await screen.findByText("EXPORT-0001")

  await user.click(screen.getByRole("button", { name: "导出Excel" }))
  const center = within(await screen.findByRole("dialog", { name: "下载中心" }))
  await user.click(center.getByRole("button", { name: "取消导出" }))
  expect(mockCancelExport).not.toHaveBeenCalled()
  expect(center.getByRole("button", { name: "正在取消…" })).toBeDisabled()

  vi.useFakeTimers()
  try {
    await act(async () => finishSubmission({ ...readyExport, status: "queued", filename: null }))
    expect(mockCancelExport).toHaveBeenCalledExactlyOnceWith(readyExport.id)
    expect(screen.getByText("已取消导出")).toBeVisible()
    expect(screen.queryByRole("link", { name: "下载 Excel" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "导出Excel" })).toBeEnabled()
    act(() => vi.advanceTimersByTime(3_000))
    expect(screen.queryByText("已取消导出")).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test("aligns inventory totals with their table headers", async () => {
  mockListInventory.mockResolvedValueOnce({
    items: [{ id: 1, document_number: "ALIGN-0001", document_type: "进货单", date: "2026-09-03", total_count: "5", amount: "100" }],
    total: 1,
    totals: {
      current_page: { total_count: "5", amount: "100" },
      all: { total_count: "50", amount: "1000" },
    },
  })
  render(<InventoryPage />)
  await screen.findByText("ALIGN-0001")

  const table = screen.getByText("ALIGN-0001").closest("table")!
  const headers = Array.from(table.querySelectorAll("thead th"))
  const rows = Array.from(table.querySelectorAll("tfoot tr"))
  expect(rows).toHaveLength(2)
  for (const [rowIndex, values] of [["5", "100"], ["50", "1000"]].entries()) {
    const cells = Array.from(rows[rowIndex].querySelectorAll("td"))
    expect(cells).toHaveLength(headers.length)
    expect(cells[headers.findIndex((header) => header.textContent?.includes("总数"))]).toHaveTextContent(values[0])
    expect(cells[headers.findIndex((header) => header.textContent?.includes("金额"))]).toHaveTextContent(values[1])
  }
})

test("keeps totals under their headers after dragging amount and count", async () => {
  mockListInventory.mockResolvedValueOnce({
    items: [{ id: 1, document_number: "ALIGN-0002", document_type: "进货单", date: "2026-09-03", total_count: "5", amount: "100" }],
    total: 1,
    totals: {
      current_page: { total_count: "5", amount: "100" },
      all: { total_count: "50", amount: "1000" },
    },
  })
  render(<InventoryPage />)
  await screen.findByText("ALIGN-0002")

  const table = screen.getByText("ALIGN-0002").closest("table")!
  const dataTransfer = {
    effectAllowed: "move",
    dropEffect: "move",
    setData: vi.fn(),
    getData: vi.fn(() => "amount"),
  }
  fireEvent.dragStart(screen.getByRole("button", { name: "拖拽排序金额" }), { dataTransfer })
  fireEvent.dragOver(screen.getByRole("button", { name: "拖拽排序日期" }).closest("th")!, { dataTransfer })
  fireEvent.drop(screen.getByRole("button", { name: "拖拽排序日期" }).closest("th")!, { dataTransfer })

  const headers = Array.from(table.querySelectorAll("thead th"))
  const totalRows = Array.from(table.querySelectorAll("tfoot tr"))
  const bodyCells = Array.from(table.querySelector("tbody tr")!.querySelectorAll("td"))
  const amountIndex = headers.findIndex((header) => header.textContent?.includes("金额"))
  const countIndex = headers.findIndex((header) => header.textContent?.includes("总数"))
  expect(amountIndex).toBe(2)
  expect(bodyCells[amountIndex]).toHaveTextContent("100")
  expect(bodyCells[countIndex]).toHaveTextContent("5")
  for (const [rowIndex, values] of [["100", "5"], ["1000", "50"]].entries()) {
    const cells = Array.from(totalRows[rowIndex].querySelectorAll("td"))
    expect(cells).toHaveLength(headers.length)
    expect(cells[amountIndex]).toHaveTextContent(values[0])
    expect(cells[countIndex]).toHaveTextContent(values[1])
  }

  dataTransfer.getData.mockReturnValue("total_count")
  fireEvent.dragStart(screen.getByRole("button", { name: "拖拽排序总数" }), { dataTransfer })
  fireEvent.drop(screen.getByRole("button", { name: "拖拽排序单据编号" }).closest("th")!, { dataTransfer })

  const reorderedHeaders = Array.from(table.querySelectorAll("thead th"))
  const reorderedCountIndex = reorderedHeaders.findIndex((header) => header.textContent?.includes("总数"))
  const reorderedAmountIndex = reorderedHeaders.findIndex((header) => header.textContent?.includes("金额"))
  expect(reorderedCountIndex).toBe(1)
  for (const [rowIndex, values] of [["5", "100"], ["50", "1000"]].entries()) {
    const cells = Array.from(totalRows[rowIndex].querySelectorAll("td"))
    expect(cells[reorderedCountIndex]).toHaveTextContent(values[0])
    expect(cells[reorderedAmountIndex]).toHaveTextContent(values[1])
  }
})
