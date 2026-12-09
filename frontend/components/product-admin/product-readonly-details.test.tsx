import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ProductAdminPage } from "@/components/product-admin/product-admin-page"
import { ProductDetailDialog } from "@/components/product-admin/product-detail-dialog"
import { ALL_PRODUCT_FIELDS } from "@/lib/fields"
import type { ProductListItem } from "@/lib/types"

const {
  mockAuth,
  mockListProducts,
  mockCreateProduct,
  mockUpdateProduct,
  mockEditOptions,
  mockPreflight,
  mockDownload,
  mockCopywriting,
  mockQualityReports,
} = vi.hoisted(() => ({
  mockAuth: {
    user: { role_code: "design_viewer", department_code: "美工部" },
    hasPermission: vi.fn<(permission: string) => boolean>(),
  },
  mockListProducts: vi.fn(),
  mockCreateProduct: vi.fn(),
  mockUpdateProduct: vi.fn(),
  mockEditOptions: vi.fn(),
  mockPreflight: vi.fn(),
  mockDownload: vi.fn(),
  mockCopywriting: vi.fn(),
  mockQualityReports: vi.fn(),
}))

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => mockAuth,
}))

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  listProducts: mockListProducts,
  listProductArchiveBrands: vi.fn().mockResolvedValue({ items: [] }),
  getProductSearchOptions: vi.fn().mockResolvedValue({ years: [], seasons: [], product_names: [] }),
  getProductImageRefreshStatus: vi
    .fn()
    .mockResolvedValue({ in_progress: false }),
  createProduct: mockCreateProduct,
  updateProduct: mockUpdateProduct,
  listProductAuxiliaryOptions: mockEditOptions,
  listProductColorBarcodes: mockEditOptions,
  listSizeGroupOptions: mockEditOptions,
  listSuppliersByBrand: mockEditOptions,
  lookupImage: mockEditOptions,
  assertProductExportAllowed: mockPreflight,
  downloadProductExport: mockDownload,
  getSavedProductCopywriting: mockCopywriting,
  getProductQualityReports: mockQualityReports,
}))

const sampleItem = {
  ...Object.fromEntries(ALL_PRODUCT_FIELDS.map((field) => [field, null])),
  id: 7,
  brand: "cbanner_mens",
  image_path: "/images/read-only.jpg",
  image_url: "/images/serve/cbanner_mens/read-only.jpg",
  image_storage_path: "us3://products/cbanner_mens/read-only.jpg",
  sku: "READONLY-007",
  original_sku: "ORIGINAL-007",
  international_code: "0012345678905",
  product_name: "只读测试商品",
  cost: "123.45",
  cost_price: "155.55",
  gender_costs: { female: "111.11", male: "222.22" },
  color: "黑色",
  selling_points: "完整卖点第一行\n完整卖点第二行，不应截断",
  size_range: "35-44",
  supplier_name: "测试供应商",
  source_workbook: "test.xlsx",
  source_sheet: "商品信息",
  source_row_number: "2",
} as ProductListItem

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, "", "/products")
  mockAuth.user = { role_code: "design_viewer", department_code: "美工部" }
  mockAuth.hasPermission.mockImplementation(
    (permission) => permission === "product.view"
  )
  mockListProducts.mockResolvedValue({
    items: [sampleItem],
    total: 1,
    page: 1,
    page_size: 10,
  })
  mockEditOptions.mockResolvedValue({ brand: "cbanner_mens", items: [] })
  mockUpdateProduct.mockResolvedValue({ item: sampleItem, message: "updated" })
  mockPreflight.mockResolvedValue(undefined)
  mockDownload.mockResolvedValue({ filename: "千百度男鞋物价.xlsx", size: 100 })
  mockCopywriting.mockResolvedValue({ status: "completed", message: "", item: { content: "【主标题】\n档案生成测试文案", model: "doubao-test", generated_at: "2026-09-21T10:00:00Z", stale: false } })
})

afterEach(cleanup)

it("keeps the product list and submitted search unchanged when the toolbar collapses", async () => {
  const user = userEvent.setup()
  render(<ProductAdminPage />)
  const product = await screen.findByTestId("card-title-7")
  await waitFor(() => expect(mockListProducts).toHaveBeenCalled())
  const requestCount = mockListProducts.mock.calls.length
  await user.click(screen.getByRole("button", { name: "收起搜索区" }))
  expect(product).toBeVisible()
  expect(screen.getByLabelText("包含搜索")).not.toBeVisible()
  expect(mockListProducts).toHaveBeenCalledTimes(requestCount)
  await user.click(screen.getByRole("button", { name: "展开搜索区" }))
  expect(product).toBeVisible()
  expect(screen.getByLabelText("包含搜索")).toBeVisible()
  expect(mockListProducts).toHaveBeenCalledTimes(requestCount)
})

it("restores the product query after navigation without reapplying an old link", async () => {
  const user = userEvent.setup()
  window.history.replaceState(null, "", "/products?brand=cbanner_womens&query=OLD-LINK")
  const first = render(<ProductAdminPage />)
  await screen.findByTestId("card-title-7")
  const input = screen.getByLabelText("包含搜索")
  await user.clear(input)
  await user.type(input, "NEW-QUERY")
  await user.click(screen.getByRole("button", { name: "搜索" }))
  await waitFor(() => expect(mockListProducts).toHaveBeenLastCalledWith(expect.objectContaining({ brand: "cbanner_womens", query: "NEW-QUERY" })))
  first.unmount()
  mockListProducts.mockClear()

  render(<ProductAdminPage />)
  expect(screen.getByLabelText("包含搜索")).toHaveValue("NEW-QUERY")
  await screen.findByTestId("card-title-7")
  expect(mockListProducts.mock.calls.every(([parameters]) => parameters.query === "NEW-QUERY")).toBe(true)
  expect(mockListProducts).toHaveBeenLastCalledWith(expect.objectContaining({ brand: "cbanner_womens", query: "NEW-QUERY" }))
})

it("shows Hejin women's style fields on product cards", async () => {
  mockListProducts.mockResolvedValue({
    items: [{
      ...sampleItem, brand: "supplier_brand_33aa8a0c3b6a", sole_style: "厚底", fashion_elements: "蝴蝶结",
      upper_height: "低帮", opening_depth: "浅口", boot_shaft: "短筒", closure_type: "搭扣",
      mesh_upper_type: "网面", toe_shape: "方头", rear_heel_height: "5cm",
    }],
    total: 1, page: 1, page_size: 10,
  })
  render(<ProductAdminPage />)
  const card = await screen.findByRole("group", { name: "商品信息 READONLY-007" })
  for (const value of ["女鞋款式信息", "跟底款式:", "流行元素:", "鞋帮高度:", "开口深度:", "靴筒:", "闭合方式:", "鞋网面类型:", "后跟高:", "厚底", "蝴蝶结", "低帮", "浅口", "短筒", "搭扣", "网面", "方头", "5cm"]) {
    expect(within(card).getByText(value)).toBeInTheDocument()
  }
})

it("design users see the copywriting button immediately after details and open the correct product", async () => {
  const user = userEvent.setup()
  render(<ProductAdminPage />)
  const details = await screen.findByRole("button", { name: "查看详情" })
  const button = screen.getByRole("button", { name: "生图提示词" })
  expect(details.nextElementSibling).toBe(button)
  await user.click(button)
  expect(await screen.findByRole("dialog", { name: "生图提示词" })).toBeInTheDocument()
  expect(screen.queryByRole("dialog", { name: "商品详情" })).not.toBeInTheDocument()
  expect(mockCopywriting).toHaveBeenCalledWith("cbanner_mens", 7)
  expect(mockUpdateProduct).not.toHaveBeenCalled()
})

it.each([
  ["财务部", "finance_user", true],
  ["客服部", "customer_service_viewer", false],
  ["商品部", "product_user", false],
  ["运营部", "operation_user", false],
  ["开发部", "developer_user", false],
  ["开发部", "super_admin", true],
])("copywriting access for %s / %s is %s", async (department, role, allowed) => {
  mockAuth.user = { department_code: department, role_code: role }
  render(<ProductAdminPage />)
  await screen.findByTestId("card-title-7")
  expect(Boolean(screen.queryByRole("button", { name: "生图提示词" }))).toBe(allowed)
  expect(mockCopywriting).not.toHaveBeenCalled()
})

it.each([
  ["美工部", "design_viewer", false, "product.export"],
  ["客服部", "customer_service_viewer", false, "product.export"],
  ["商品部", "product_user", true, "product.export"],
  ["美工部", "super_admin", true, "product.export"],
  ["美工部", "design_viewer", false, "product.price_export"],
  ["客服部", "customer_service_viewer", false, "product.price_export"],
  ["财务部", "finance_user", true, "product.price_export"],
  ["美工部", "super_admin", true, "product.price_export"],
])("price export visibility for %s / %s is %s with %s", async (department, role, allowed, exportPermission) => {
  mockAuth.user = { department_code: department, role_code: role }
  mockAuth.hasPermission.mockImplementation((permission) => ["product.view", exportPermission].includes(permission))
  render(<ProductAdminPage />)
  await screen.findByTestId("card-title-7")
  if (allowed) {
    expect(screen.getByRole("button", { name: "物价导出" })).toBeInTheDocument()
  } else {
    expect(screen.queryByRole("button", { name: "物价导出" })).not.toBeInTheDocument()
  }
})

it("finance can select and export prices without product editing or general export", async () => {
  const user = userEvent.setup()
  mockAuth.user = { department_code: "财务部", role_code: "finance_user" }
  mockAuth.hasPermission.mockImplementation((permission) => ["product.view", "product.price_export"].includes(permission))
  render(<ProductAdminPage />)
  await user.click(screen.getByRole("tab", { name: "千百度男鞋" }))

  const checkbox = await screen.findByRole("checkbox", { name: "选择商品 READONLY-007" })
  await user.click(checkbox)
  expect(checkbox).toBeChecked()
  expect(screen.queryByRole("button", { name: /^(新增商品|导入 Excel|编辑|批量删除|导出 Excel|导出选中|带尺码导出)/ })).not.toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "物价导出" }))
  await waitFor(() => expect(mockDownload).toHaveBeenCalledWith("cbanner_mens", [7], "price", expect.any(Function), undefined, undefined, undefined, undefined, undefined, undefined, expect.any(AbortSignal)))
  expect(mockPreflight).toHaveBeenCalledWith("cbanner_mens", [7], "price", undefined, undefined, undefined, undefined, undefined, undefined, expect.any(AbortSignal))
  expect(mockCreateProduct).not.toHaveBeenCalled()
  expect(mockUpdateProduct).not.toHaveBeenCalled()
})

it("finance can edit existing products with dedicated editing permission", async () => {
  const user = userEvent.setup()
  mockAuth.user = { department_code: "财务部", role_code: "finance_user" }
  mockAuth.hasPermission.mockImplementation((permission) =>
    ["product.view", "product.edit", "product.price_export"].includes(permission)
  )
  render(<ProductAdminPage />)
  await user.click(screen.getByRole("tab", { name: "千百度男鞋" }))
  const card = await screen.findByRole("group", { name: "商品信息 READONLY-007" })
  expect(screen.getByRole("button", { name: "物价导出" })).toBeInTheDocument()
  expect(screen.queryByRole("button", { name: /^(新增商品|删除|批量删除|回收站|刷新图片|导入 Excel|导出 Excel|带尺码导出)$/ })).not.toBeInTheDocument()
  await user.click(within(card).getByRole("button", { name: "编辑" }))
  const dialog = within(screen.getByRole("dialog", { name: "编辑商品" }))
  const productName = dialog.getByLabelText("品名")
  await user.clear(productName)
  await user.type(productName, "财务修改商品")
  await user.click(dialog.getByRole("button", { name: "保存" }))
  await waitFor(() => expect(mockUpdateProduct).toHaveBeenCalledWith(
    "cbanner_mens", 7, expect.objectContaining({ product_name: "财务修改商品" })
  ))
  expect(mockCreateProduct).not.toHaveBeenCalled()
})

it.each([false, true])("opens quality reports from the archive with edit access set to %s", async (canEdit) => {
  const user = userEvent.setup()
  mockListProducts.mockResolvedValue({
    items: [{ ...sampleItem, quality_report_status: "available" }],
    total: 1,
    page: 1,
    page_size: 10,
  })
  mockAuth.hasPermission.mockImplementation((permission) =>
    permission === "product.view" || (canEdit && permission === "product.edit")
  )
  mockQualityReports.mockResolvedValue({
    original_sku: sampleItem.original_sku,
    items: [
      { id: "one", name: "合格报告", file_name: "合格报告.pdf", modified_at: "2026-11-25T02:45:43+00:00", status: "matched",
        sources: [{ workbook: "质检表.xlsx", sheet: "汇总", row: 8 }] },
      { id: "two", name: "质检汇总", file_name: "质检汇总.xlsx", modified_at: null, status: "matched", sources: [] },
      { id: "missing", name: "待核对报告", file_name: null, modified_at: null, status: "missing", sources: [] },
    ],
  })
  render(<ProductAdminPage />)
  const card = await screen.findByRole("group", { name: "商品信息 READONLY-007" })
  expect(Boolean(within(card).queryByRole("button", { name: "编辑" }))).toBe(canEdit)
  expect(within(card).getByText("有质检报告")).toBeVisible()
  expect(within(card).getByRole("button", { name: "质检报告" })).toBeVisible()
  expect(mockQualityReports).not.toHaveBeenCalled()

  await user.click(within(card).getByRole("button", { name: "质检报告" }))
  const dialog = within(screen.getByRole("dialog", { name: "商品详情" }))
  const reports = within(await dialog.findByRole("region", { name: "质检报告列表" }))
  expect(mockQualityReports).toHaveBeenCalledWith("cbanner_mens", 7, expect.any(AbortSignal))
  const first = await reports.findByRole("link", { name: "合格报告.pdf" })
  expect(first).toHaveAttribute("href", "/api/products/cbanner_mens/7/quality-reports/one")
  expect(first).toHaveAttribute("target", "_blank")
  expect(reports.getByText("2026-11-25 10:45:43")).toHaveAttribute("datetime", "2026-11-25T02:45:43+00:00")
  expect(reports.getByRole("link", { name: "下载 合格报告.pdf" })).toHaveAttribute(
    "href", "/api/products/cbanner_mens/7/quality-reports/one?download=true"
  )
  expect(reports.getByRole("link", { name: "下载 质检汇总.xlsx" })).toHaveAttribute("download", "质检汇总.xlsx")
  expect(reports.queryByRole("link", { name: "质检汇总.xlsx" })).not.toBeInTheDocument()
  expect(reports.getByText("未找到原件")).toBeVisible()
  expect(reports.getAllByRole("link")).toHaveLength(3)
  await user.click(dialog.getByRole("button", { name: "商品资料" }))
  expect(dialog.getByRole("heading", { name: "基础信息" })).toBeVisible()
})

describe("ProductDetailDialog", () => {
  it("shows full read-only values and hides costs by default", async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<ProductDetailDialog item={{ ...sampleItem, remark: "商品档案备注，应完整展示" }} onClose={onClose} />)

    const dialog = screen.getByRole("dialog", { name: "商品详情" })
    expect(within(dialog).getByText("千百度男鞋")).toBeInTheDocument()
    expect(
      within(dialog).getByText("完整卖点第一行 完整卖点第二行，不应截断")
    ).toBeInTheDocument()
    expect(within(dialog).getByText("测试供应商")).toBeInTheDocument()
    expect(within(dialog).getByText("国际码")).toBeInTheDocument()
    expect(within(dialog).getByText("商品档案备注，应完整展示")).toBeInTheDocument()
    expect(within(dialog).getByText("0012345678905")).toBeInTheDocument()
    expect(
      within(dialog).getByText(sampleItem.image_storage_path!)
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole("img", { name: "READONLY-007" })
    ).toHaveAttribute("src", `/api${sampleItem.image_url}`)
    expect(dialog).not.toHaveTextContent(/成本|123\.45|111\.11|222\.22/)
    expect(
      dialog.querySelector("form, input, select, textarea, button[type=submit]")
    ).toBeNull()
    expect(
      within(dialog).queryByRole("button", { name: "保存" })
    ).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "关闭" }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it("shows gender costs only when explicitly permitted", () => {
    render(<ProductDetailDialog item={sampleItem} showCost onClose={vi.fn()} />)
    expect(screen.getByText("工厂出货价")).toBeInTheDocument()
    expect(screen.getByText("成本价")).toBeInTheDocument()
    expect(screen.getByText("155.55")).toBeInTheDocument()
    expect(screen.getByText("女码 111.11 / 男码 222.22")).toBeInTheDocument()
  })

  it("shows factory shipping and empty cost prices together between basic and material information", () => {
    render(<ProductDetailDialog item={{ ...sampleItem, cost: "118", cost_price: null, gender_costs: null }} showCost onClose={vi.fn()} />)
    const priceSection = screen.getByRole("heading", { name: "物价信息" }).closest("section")!
    expect(within(priceSection).getByText("工厂出货价")).toBeInTheDocument()
    expect(within(priceSection).getByText("118")).toBeInTheDocument()
    expect(within(priceSection).getByText("成本价")).toBeInTheDocument()
    expect(within(priceSection).getByText("—")).toBeInTheDocument()
    expect(screen.getAllByRole("heading", { level: 3 }).slice(0, 3).map((heading) => heading.textContent)).toEqual(["基础信息", "物价信息", "材质信息"])
    expect(within(screen.getByRole("heading", { name: "基础信息" }).closest("section")!).queryByText("工厂出货价")).not.toBeInTheDocument()
  })

  it("hides the whole price section without permission and preserves zero-valued prices", () => {
    const { rerender } = render(<ProductDetailDialog item={sampleItem} onClose={vi.fn()} />)
    expect(screen.queryByRole("heading", { name: "物价信息" })).not.toBeInTheDocument()
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/工厂出货价|成本价|155\.55/)
    rerender(<ProductDetailDialog item={{ ...sampleItem, cost: "0", cost_price: "0", gender_costs: null }} showCost onClose={vi.fn()} />)
    const priceSection = screen.getByRole("heading", { name: "物价信息" }).closest("section")!
    expect(within(priceSection).getAllByText("0")).toHaveLength(2)
  })

  it("keeps long values complete and groups fields in compact sections", () => {
    const longCode = "PRODUCT-".repeat(30)
    render(
      <ProductDetailDialog
        item={{ ...sampleItem, factory_sku: longCode }}
        onClose={vi.fn()}
      />
    )

    const basicSection = screen
      .getByRole("heading", { name: "基础信息" })
      .closest("section")!
    expect(within(basicSection).getByText("工厂货号")).toBeInTheDocument()
    expect(within(basicSection).getByText(longCode)).toHaveClass(
      "[overflow-wrap:anywhere]"
    )
    const sellingPoints = screen.getByText(
      "完整卖点第一行 完整卖点第二行，不应截断"
    )
    expect(sellingPoints).toHaveClass("whitespace-pre-wrap")
    expect(sellingPoints.parentElement).toHaveClass("sm:basis-full")
    expect(
      screen.queryByText("只读查看商品资料，不可修改。")
    ).not.toBeInTheDocument()
  })

  it.each(["cbanner_womens", "supplier_brand_33aa8a0c3b6a"])("uses women's field groups and displays their full values for %s", (brand) => {
    render(
      <ProductDetailDialog
        item={{
          ...sampleItem,
          brand,
          upper_height: "低帮",
          sole_style: "平底",
          fashion_elements: "蝴蝶结",
          opening_depth: "浅口",
          boot_shaft: "短筒",
          closure_type: "搭扣",
          mesh_upper_type: "网面",
          toe_shape: "方头",
          rear_heel_height: "5cm",
        }}
        onClose={vi.fn()}
      />
    )
    expect(
      screen.getByRole("heading", { name: "女鞋款式信息" })
    ).toBeInTheDocument()
    expect(screen.getByText("鞋帮高度")).toBeInTheDocument()
    expect(screen.getByText("低帮")).toBeInTheDocument()
    expect(screen.getByText("平底")).toBeInTheDocument()
    for (const value of ["蝴蝶结", "浅口", "短筒", "搭扣", "网面", "方头", "5cm"]) {
      expect(screen.getByText(value)).toBeInTheDocument()
    }
  })

  it("includes smiley-specific fields without leaking costs", () => {
    render(
      <ProductDetailDialog
        item={{
          ...sampleItem,
          brand: "smiley",
          factory_code: "FACTORY-007",
          market_price: 0,
          barcode: "BARCODE-007",
          accessories: "鞋带",
        }}
        onClose={vi.fn()}
      />
    )
    expect(
      screen.getByRole("heading", { name: "笑脸商品信息" })
    ).toBeInTheDocument()
    expect(screen.getByText("FACTORY-007")).toBeInTheDocument()
    expect(screen.getByText("BARCODE-007")).toBeInTheDocument()
    expect(screen.getByText("鞋带")).toBeInTheDocument()
    expect(screen.getByText("0")).toBeInTheDocument()
    expect(screen.getByRole("dialog")).not.toHaveTextContent(
      /成本|123\.45|111\.11|222\.22/
    )
  })

  it("supports managed brands, missing values and closing with Escape", async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <ProductDetailDialog
        item={{ ...sampleItem, brand: "custom", image_url: null }}
        brands={[{ key: "custom", label: "自定义品牌" }]}
        onClose={onClose}
      />
    )
    expect(screen.getByText("自定义品牌")).toBeInTheDocument()
    expect(screen.getByText("暂无图片")).toBeInTheDocument()
    expect(screen.getAllByText("—").length).toBeGreaterThan(0)
    await user.keyboard("{Escape}")
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe("ProductAdminPage read-only access", () => {
  it.each([
    ["财务部", "finance_user", true],
    ["美工部", "design_viewer", false],
    ["客服部", "customer_service_viewer", false],
  ])(
    "lets %s open explicit details with the appropriate cost visibility",
    async (department, role, canViewCost) => {
      const user = userEvent.setup()
      mockAuth.user = { department_code: department, role_code: role }
      render(<ProductAdminPage />)

      const card = await screen.findByRole("group", {
        name: "商品信息 READONLY-007",
      })
      if (canViewCost) {
        expect(card).toHaveTextContent("女码 111.11 / 男码 222.22")
      } else {
        expect(card).not.toHaveTextContent(/成本|123\.45|111\.11|222\.22/)
      }
      expect(
        screen.queryByRole("button", { name: "新增商品" })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole("button", { name: "导入 Excel" })
      ).not.toBeInTheDocument()
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()

      await user.click(within(card).getByRole("button", { name: "查看详情" }))
      const dialog = screen.getByRole("dialog", { name: "商品详情" })
      expect(
        within(dialog).queryByText("只读查看商品资料，不可修改。")
      ).not.toBeInTheDocument()
      expect(
        within(dialog).getByText("只读测试商品", { selector: "dd" })
      ).toBeInTheDocument()
      if (canViewCost) {
        expect(within(dialog).getByText("工厂出货价")).toBeInTheDocument()
        expect(within(dialog).getByText("成本价")).toBeInTheDocument()
        expect(
          within(dialog).getByText("女码 111.11 / 男码 222.22")
        ).toBeInTheDocument()
      } else {
        expect(dialog).not.toHaveTextContent(/成本|123\.45|111\.11|222\.22/)
      }
      expect(dialog.querySelector("input, textarea, select, form")).toBeNull()
      expect(
        screen.queryByRole("button", { name: "保存" })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole("button", { name: "编辑" })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole("button", { name: "删除" })
      ).not.toBeInTheDocument()

      await user.keyboard("{Enter}")
      expect(mockCreateProduct).not.toHaveBeenCalled()
      expect(mockUpdateProduct).not.toHaveBeenCalled()
      expect(mockEditOptions).not.toHaveBeenCalled()
    }
  )

  it.each(["{Enter}", " "])(
    "opens the explicit read-only details button with the %s key",
    async (key) => {
      const user = userEvent.setup()
      render(<ProductAdminPage />)
      const button = await screen.findByRole("button", {
        name: "查看详情",
      })
      button.focus()
      await user.keyboard(key)
      expect(
        screen.getByRole("dialog", { name: "商品详情" })
      ).toBeInTheDocument()
    }
  )

  it("opens read-only details from the overview with the item's own brand", async () => {
    const user = userEvent.setup()
    render(<ProductAdminPage />)
    await screen.findByTestId("card-title-7")
    await user.click(screen.getByRole("tab", { name: "总览" }))
    await user.click(await screen.findByRole("button", { name: "查看详情" }))
    const dialog = screen.getByRole("dialog", { name: "商品详情" })
    expect(within(dialog).getByText("千百度男鞋")).toBeInTheDocument()
    expect(within(dialog).queryByText("总览")).not.toBeInTheDocument()
  })

  it("keeps copying codes and image preview separate from opening details", async () => {
    const user = userEvent.setup()
    render(<ProductAdminPage />)
    await user.click(
      await screen.findByRole("button", { name: "复制货号 READONLY-007" })
    )
    expect(
      screen.queryByRole("dialog", { name: "商品详情" })
    ).not.toBeInTheDocument()
    await user.click(
      screen.getByRole("button", { name: "查看原图 READONLY-007" })
    )
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(
      screen.queryByRole("dialog", { name: "商品详情" })
    ).not.toBeInTheDocument()
  })

  it.each([false, true])(
    "lets users select and copy card information without opening dialogs with editing=%s",
    async (canManage) => {
      const user = userEvent.setup()
      if (canManage) {
        mockAuth.user = { role_code: "product_user", department_code: "商品部" }
        mockAuth.hasPermission.mockImplementation((permission) =>
          ["product.view", "product.manage"].includes(permission)
        )
      }
      render(<ProductAdminPage />)
      const card = await screen.findByRole("group", {
        name: "商品信息 READONLY-007",
      })
      expect(card).not.toHaveAttribute("tabindex")
      const productName = within(card).getByText("只读测试商品")
      await user.click(productName)
      await user.dblClick(productName)
      const sellingPoints = within(card).getByText(
        "完整卖点第一行 完整卖点第二行，不应截断"
      )
      expect(productName.closest(".select-text")).toHaveClass("cursor-text")
      const selection = window.getSelection()!
      const range = document.createRange()
      range.selectNodeContents(sellingPoints)
      selection.removeAllRanges()
      selection.addRange(range)
      try {
        await user.copy()
        expect(await navigator.clipboard.readText()).toBe(sampleItem.selling_points)
        expect(selection.toString()).toBe(sampleItem.selling_points)
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        expect(mockCreateProduct).not.toHaveBeenCalled()
        expect(mockUpdateProduct).not.toHaveBeenCalled()
      } finally {
        selection.removeAllRanges()
      }
    }
  )

  it("copies only selected text within a card field without opening details on mouse release", async () => {
    const user = userEvent.setup()
    mockListProducts.mockResolvedValue({
      items: [{ ...sampleItem, barcode_build_rule: "货号+颜色代码+尺码" }],
      total: 1, page: 1, page_size: 10,
    })
    render(<ProductAdminPage />)
    const card = await screen.findByRole("group", { name: "商品信息 READONLY-007" })
    const field = within(card).getByText("货号+颜色代码+尺码")
    const selection = window.getSelection()!
    const range = document.createRange()
    range.setStart(field.firstChild!, 3)
    range.setEnd(field.firstChild!, 7)
    selection.removeAllRanges()
    selection.addRange(range)
    try {
      fireEvent.mouseUp(field)
      fireEvent.click(field)
      await user.copy()
      expect(selection.toString()).toBe("颜色代码")
      expect(await navigator.clipboard.readText()).toBe("颜色代码")
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      expect(mockCreateProduct).not.toHaveBeenCalled()
      expect(mockUpdateProduct).not.toHaveBeenCalled()
    } finally {
      selection.removeAllRanges()
    }
  })

  it("does not expose a detail action without product viewing permission", async () => {
    mockAuth.hasPermission.mockReturnValue(false)
    render(<ProductAdminPage />)
    await screen.findByTestId("card-title-7")
    expect(
      screen.queryByRole("button", { name: /查看商品详情|查看详情/ })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("dialog", { name: "商品详情" })
    ).not.toBeInTheDocument()
  })

  it.each([
    ["财务部", "finance_user"],
    ["商品部", "product_user"],
    ["运营部", "operation_user"],
    ["开发部", "developer_user"],
    ...["财务部", "商品部", "运营部", "开发部", "美工部", "客服部"].map(
      (department) => [department, "super_admin"]
    ),
  ])(
    "preserves editing and cost visibility for %s / %s",
    async (department, role) => {
      const user = userEvent.setup()
      mockAuth.user = { department_code: department, role_code: role }
      const permissions =
        role === "super_admin"
          ? ["*"]
          : [
              "product.view",
              "product.manage",
              "product.import",
              "product.export",
            ]
      mockAuth.hasPermission.mockImplementation(
        (permission) =>
          permissions.includes("*") || permissions.includes(permission)
      )
      render(<ProductAdminPage />)

      await user.click(screen.getByRole("tab", { name: "千百度男鞋" }))
      const card = await screen.findByRole("group", {
        name: "商品信息 READONLY-007",
      })
      expect(card).toHaveTextContent("女码 111.11 / 男码 222.22")
      expect(
        screen.getByRole("button", { name: "新增商品" })
      ).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "编辑" })).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "删除" })).toBeInTheDocument()
      await user.click(within(card).getByRole("button", { name: "编辑" }))
      const dialog = screen.getByRole("dialog", { name: "编辑商品" })
      expect(within(dialog).getByLabelText("品牌")).toBeDisabled()
      expect(within(dialog).getByLabelText("工厂出货价")).toHaveValue("123.45")
      expect(within(dialog).getByLabelText("成本价")).toHaveValue("155.55")
      await user.clear(within(dialog).getByLabelText("颜色"))
      await user.type(within(dialog).getByLabelText("颜色"), "白色")
      await user.click(within(dialog).getByRole("button", { name: "保存" }))

      expect(mockUpdateProduct).toHaveBeenCalledWith(
        "cbanner_mens",
        7,
        expect.objectContaining({ color: "白色" })
      )
      expect(mockCreateProduct).not.toHaveBeenCalled()
    }
  )
})
