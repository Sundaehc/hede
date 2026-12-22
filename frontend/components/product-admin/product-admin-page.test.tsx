import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ProductAdminPage } from "@/components/product-admin/product-admin-page"
import { ApiError } from "@/lib/api"

const { mockBatchDeleteProducts, mockCreateProduct, mockListProductArchiveBrands, mockListProducts, mockUpdateProduct } = vi.hoisted(() => ({
  mockBatchDeleteProducts: vi.fn(),
  mockCreateProduct: vi.fn(),
  mockListProductArchiveBrands: vi.fn(),
  mockListProducts: vi.fn(),
  mockUpdateProduct: vi.fn(),
}))

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api")

  return {
    ...actual,
    batchDeleteProducts: mockBatchDeleteProducts,
    createProduct: mockCreateProduct,
    listProductArchiveBrands: mockListProductArchiveBrands,
    listProducts: mockListProducts,
    getProductSearchOptions: async () => ({ years: [], seasons: [], product_names: [] }),
    updateProduct: mockUpdateProduct,
  }
})

const session = vi.hoisted(() => ({ user: undefined as { role_code: string; page_access: Record<string, string> } | undefined }))
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ hasPermission: () => true, user: session.user }),
}))

const NULL_FIELDS = {
  image_path: null,
  image_url: null,
  sku: null,
  original_sku: null,
  international_code: null,
  group_name: null,
  category: null,
  product_level: null,
  cost: null,
  cost_price: null,
  factory_sku: null,
  color: null,
  season_category: null,
  year: null,
  upper_material: null,
  lining_material: null,
  outsole_material: null,
  insole_material: null,
  execution_standard: null,
  heel_height: null,
  shoe_width: null,
  shoe_length: null,
  shaft_circumference: null,
  shaft_height: null,
  internal_height_increase: null,
  internal_height_note: null,
  upper_height: null,
  toe_shape: null,
  closure_type: null,
  shoe_box_spec: null,
  shoe_box_type: null,
  selling_points: null,
  first_order_time: null,
  size_range: null,
  product_model: null,
  supplier_name: null,
  color_code: null,
  launch_date: null,
}

const nullPayload = Object.fromEntries(
  Object.entries(NULL_FIELDS).filter(([k]) => k !== "image_url").map(([k]) => [k, null]),
)

const sampleResponse = {
  items: [
    {
      id: 1,
      brand: "cbanner_mens" as const,
      image_path: "/images/1.jpg",
      image_url: "/images/serve/cbanner_mens/1.jpg",
      sku: "SKU-001",
      original_sku: "ORIG-001",
      group_name: null,
      category: null,
      product_level: null,
      cost: null,
      factory_sku: null,
      color: "黑色",
      season_category: "春季",
      year: "2026",
      upper_material: null,
      lining_material: null,
      outsole_material: null,
      insole_material: null,
      execution_standard: null,
      heel_height: null,
      shoe_width: null,
      shoe_length: null,
      shaft_circumference: null,
      shaft_height: null,
      internal_height_increase: null,
      internal_height_note: null,
      upper_height: null,
      toe_shape: null,
      closure_type: null,
      shoe_box_spec: null,
      shoe_box_type: null,
      selling_points: null,
      first_order_time: null,
      size_range: null,
      product_model: null,
      supplier_name: null,
      color_code: null,
      launch_date: null,
      source_workbook: "book.xlsx",
      source_sheet: "sheet1",
      source_row_number: "2",
    },
  ],
  total: 1,
  page: 1,
  page_size: 10,
}

describe("ProductAdminPage", () => {
  beforeEach(() => {
    session.user = undefined
    mockBatchDeleteProducts.mockReset()
    mockCreateProduct.mockReset()
    mockListProductArchiveBrands.mockReset()
    mockListProducts.mockReset()
    mockUpdateProduct.mockReset()
    mockListProductArchiveBrands.mockResolvedValue({
      items: [
        {
          id: 31,
          code: "ns",
          name: "NS",
          sort_order: 7,
          created_at: null,
          updated_at: null,
        },
      ],
    })
    mockListProducts.mockResolvedValue(sampleResponse)
    mockCreateProduct.mockResolvedValue({ item: sampleResponse.items[0], message: "created" })
    mockUpdateProduct.mockResolvedValue({ item: sampleResponse.items[0], message: "updated" })
    mockBatchDeleteProducts.mockResolvedValue({ deleted: 2, message: "已移入回收站 2 条商品" })
  })

  it("switches a forbidden deep link to the visible dynamic brand and hides the overview", async () => {
    session.user = { role_code: "product_user", page_access: { "/products:brand:ns": "allow" } }
    const previousUrl = window.location.href
    try {
      window.history.replaceState(null, "", "/products?brand=cbanner_mens")
      render(<ProductAdminPage />)
      await waitFor(() => expect(mockListProducts).toHaveBeenCalledWith(expect.objectContaining({ brand: "ns" })))
      expect(mockListProducts.mock.calls.every(([request]) => request.brand === "ns")).toBe(true)
      expect(screen.queryByRole("tab", { name: "总览" })).not.toBeInTheDocument()
      expect(screen.queryByRole("tab", { name: "千百度男鞋" })).not.toBeInTheDocument()
      expect(screen.getByRole("tab", { name: "NS" })).toHaveAttribute("aria-selected", "true")
    } finally {
      window.history.replaceState(null, "", previousUrl)
    }
  })

  it("fetches the total overview on first render", async () => {
    render(<ProductAdminPage />)

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenCalledWith({
        brand: "all",
        page: 1,
        pageSize: 10,
        query: undefined,
        year: undefined,
      })
    })

    expect(screen.getByRole("heading", { name: "商品信息档案" })).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: "总览", selected: true })).toBeInTheDocument()
    expect(await screen.findByTestId("card-title-1")).toBeInTheDocument()
  })

  it("opens edit mode from the total overview using the item's brand", async () => {
    const user = userEvent.setup()

    render(<ProductAdminPage />)

    await screen.findByTestId("card-title-1")
    await user.click(screen.getByRole("tab", { name: "总览" }))

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenLastCalledWith({
        brand: "all",
        page: 1,
        pageSize: 10,
        query: undefined,
        year: undefined,
      })
    })

    await user.click(screen.getByRole("button", { name: "编辑" }))

    expect(await screen.findByRole("heading", { name: "编辑商品" })).toBeInTheDocument()
  })

  it("opens the delete confirmation from the total overview", async () => {
    const user = userEvent.setup()

    render(<ProductAdminPage />)

    await screen.findByTestId("card-title-1")
    await user.click(screen.getByRole("tab", { name: "总览" }))
    await waitFor(() => expect(mockListProducts).toHaveBeenLastCalledWith({
      brand: "all",
      page: 1,
      pageSize: 10,
      query: undefined,
      year: undefined,
    }))

    await user.click(screen.getByRole("button", { name: "删除" }))

    expect(await screen.findByText("确定将商品 ORIG-001 移入回收站吗？可在回收站中恢复或彻底删除。"))
      .toBeInTheDocument()
  })

  it("batch deletes total overview products by brand and id", async () => {
    const user = userEvent.setup()
    const secondItem = {
      ...sampleResponse.items[0],
      brand: "cbanner_womens" as const,
      sku: "SKU-002",
      original_sku: "ORIG-002",
    }
    mockListProducts.mockImplementation(({ brand }: { brand: string }) => Promise.resolve(
      brand === "all"
        ? { ...sampleResponse, items: [sampleResponse.items[0], secondItem], total: 2 }
        : sampleResponse,
    ))

    render(<ProductAdminPage />)

    await screen.findAllByTestId("card-title-1")
    await user.click(screen.getByRole("tab", { name: "总览" }))
    await waitFor(() => expect(screen.getAllByTestId("card-title-1")).toHaveLength(2))

    await user.click(screen.getByLabelText("选择商品 SKU-001"))
    await user.click(screen.getByLabelText("选择商品 SKU-002"))
    await user.click(screen.getByRole("button", { name: "批量删除" }))
    await user.click(screen.getByRole("button", { name: "移入回收站" }))

    await waitFor(() => {
      expect(mockBatchDeleteProducts).toHaveBeenCalledWith([
        { brand: "cbanner_mens", id: 1 },
        { brand: "cbanner_womens", id: 1 },
      ])
    })
  })

  it("shows product archive brands loaded from brand management", async () => {
    render(<ProductAdminPage />)

    expect(await screen.findByRole("tab", { name: "NS" })).toBeInTheDocument()
    expect(mockListProductArchiveBrands).toHaveBeenCalledOnce()
  })

  it("shows the loading state while products are being fetched", () => {
    mockListProducts.mockImplementation(() => new Promise(() => {}))

    render(<ProductAdminPage />)

    expect(screen.getByText("正在加载商品数据...")).toBeInTheDocument()
  })

  it("shows the error state when product loading fails", async () => {
    mockListProducts.mockRejectedValue(new ApiError(500, "服务异常"))

    render(<ProductAdminPage />)

    expect(await screen.findByText("加载失败")).toBeInTheDocument()
    expect(screen.getByText("服务异常")).toBeInTheDocument()
  })

  it("switching tabs fetches cbanner_womens", async () => {
    const user = userEvent.setup()

    render(<ProductAdminPage />)

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenCalledWith({
        brand: "all",
        page: 1,
        pageSize: 10,
        query: undefined,
        year: undefined,
      })
    })

    await user.click(screen.getByRole("tab", { name: "千百度女鞋" }))

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenLastCalledWith({
        brand: "cbanner_womens",
        page: 1,
        pageSize: 10,
        query: undefined,
        year: undefined,
      })
    })
  })

  it("switching to smiley loads the read-only product base-info tab", async () => {
    const user = userEvent.setup()

    render(<ProductAdminPage />)

    await screen.findByTestId("card-title-1")
    await user.click(screen.getByRole("tab", { name: "笑脸" }))

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenLastCalledWith({
        brand: "smiley",
        page: 1,
        pageSize: 10,
        query: undefined,
        year: undefined,
      })
    })

    expect(screen.getByRole("tab", { name: "笑脸", selected: true })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "新增商品" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "导入 Excel" })).not.toBeInTheDocument()
  })

  it("keyboard tab changes reset pagination to page 1 for the newly selected brand", async () => {
    const user = userEvent.setup()

    mockListProducts.mockImplementation(({ brand, page }: { brand: string; page: number }) => {
      if (brand === "cbanner_mens" && page === 1) {
        return Promise.resolve({
          ...sampleResponse,
          total: 11,
          page: 1,
        })
      }

      if (brand === "cbanner_mens" && page === 2) {
        return Promise.resolve({
          ...sampleResponse,
          total: 11,
          page: 2,
        })
      }

      if (brand === "cbanner_womens") {
        return Promise.resolve({
          ...sampleResponse,
          brand: "cbanner_womens",
          total: 1,
          page: 1,
        })
      }

      return Promise.resolve(sampleResponse)
    })

    render(<ProductAdminPage />)

    await user.click(screen.getByRole("tab", { name: "千百度男鞋" }))
    await screen.findByTestId("card-title-1")
    await user.click(screen.getByText("2"))

    screen.getByRole("tab", { name: "千百度男鞋", selected: true }).focus()
    await user.keyboard("{ArrowRight}")

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenLastCalledWith({
        brand: "cbanner_womens",
        page: 1,
        pageSize: 10,
        query: undefined,
        year: undefined,
      })
    })

    expect(screen.getByRole("tab", { name: "千百度女鞋", selected: true })).toBeInTheDocument()
  })

  it("searching submits the current tab and query", async () => {
    const user = userEvent.setup()

    render(<ProductAdminPage />)

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenCalledWith({
        brand: "all",
        page: 1,
        pageSize: 10,
        query: undefined,
        year: undefined,
      })
    })

    await user.click(screen.getByRole("tab", { name: "千百度女鞋" }))

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenLastCalledWith({
        brand: "cbanner_womens",
        page: 1,
        pageSize: 10,
        query: undefined,
        year: undefined,
      })
    })

    await user.type(screen.getByLabelText("货号搜索"), "ABC-123")
    await user.click(screen.getByRole("button", { name: "搜索" }))

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenLastCalledWith({
        brand: "cbanner_womens",
        page: 1,
        pageSize: 10,
        query: "ABC-123",
        year: undefined,
      })
    })
  })

  it("opens create mode from 新增商品 and refreshes after save", async () => {
    const user = userEvent.setup()

    render(<ProductAdminPage />)

    await user.click(screen.getByRole("tab", { name: "千百度男鞋" }))
    await screen.findByTestId("card-title-1")
    await user.click(screen.getByRole("button", { name: "新增商品" }))

    expect(await screen.findByRole("heading", { name: "新增商品" })).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText("品牌"), "cbanner_mens")
    await user.type(document.getElementById("product-form-image-path")!, "/images/created.jpg")
    await user.type(document.getElementById("product-form-sku")!, "SKU-NEW")
    await user.type(document.getElementById("product-form-color")!, "黑色")
    await user.type(document.getElementById("product-form-year")!, "2026")
    await user.click(document.getElementById("product-form-season_category")!)
    await user.click(screen.getByRole("option", { name: "春季" }))
    await user.type(document.getElementById("product-form-original_sku")!, "NEW-001")
    await user.click(screen.getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(mockCreateProduct).toHaveBeenCalledWith("cbanner_mens", {
        ...nullPayload,
        original_sku: "NEW-001",
        sku: "SKU-NEW",
        color: "黑色",
        year: "2026",
        season_category: "春季",
        image_path: "/images/created.jpg",
      })
    })

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenCalledTimes(2)
    })
  })

  it("opens edit mode from row 编辑 and keeps brand fixed while saving", async () => {
    const user = userEvent.setup()

    render(<ProductAdminPage />)

    await screen.findByTestId("card-title-1")
    await user.click(screen.getByRole("button", { name: "编辑" }))

    expect(await screen.findByRole("heading", { name: "编辑商品" })).toBeInTheDocument()
    expect(screen.getByLabelText("品牌")).toBeDisabled()
    expect(screen.getByLabelText("品牌")).toHaveValue("cbanner_mens")

    await user.clear(document.getElementById("product-form-color")!)
    await user.type(document.getElementById("product-form-color")!, "白色")
    await user.click(screen.getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(mockUpdateProduct).toHaveBeenCalledWith("cbanner_mens", 1, {
        ...nullPayload,
        image_path: "/images/1.jpg",
        original_sku: "ORIG-001",
        sku: "SKU-001",
        color: "白色",
        year: "2026",
        season_category: "春季",
      })
    })

    await waitFor(() => {
      expect(mockListProducts).toHaveBeenCalledTimes(2)
    })
  })
})
