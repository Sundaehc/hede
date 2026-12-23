import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { PurchaseInboundDetailPage } from "@/components/inventory-admin/purchase-inbound-detail-page"

const { listMock, brandsMock, downloadMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  brandsMock: vi.fn(),
  downloadMock: vi.fn(),
}))

vi.mock("@/components/operation-log-dialog", () => ({
  OperationLogDialog: () => null,
}))
vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  listPurchaseInboundDetails: listMock,
  listInventoryBrands: brandsMock,
  downloadExcelExport: downloadMock,
  listSuppliers: async () => ({ items: [] }),
  listWarehouses: async () => ({ items: [] }),
  listInventoryDetailCandidates: async () => ({ items: [] }),
}))

beforeEach(() => {
  vi.resetAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  brandsMock.mockResolvedValue({
    items: [
      { value: "cbanner_mens", label: "千百度男鞋" },
      { value: "yandou", label: "烟斗" },
      { value: "custom", label: "自定义品牌" },
    ],
  })
  const totals = {
    purchase_quantity: "0",
    purchase_amount: "0",
    retail_amount: "",
  }
  listMock.mockResolvedValue({
    items: [],
    total: 101,
    totals: { ...totals, current_page: totals, all: totals },
  })
  downloadMock.mockResolvedValue({ filename: "商品进货明细.xlsx", size: 10 })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function openPage() {
  const user = userEvent.setup()
  const rendered = render(<PurchaseInboundDetailPage />)
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "查询" })).toBeEnabled()
  )
  return { user, ...rendered }
}

test("supports the same searchable brand multiselect as inventory without querying before submission", async () => {
  const { user } = await openPage()
  expect(brandsMock).toHaveBeenCalledOnce()
  const calls = listMock.mock.calls.length
  const brandInput = screen.getByRole("combobox", { name: "品牌" })
  await user.type(brandInput, "千百度")
  await user.click(await screen.findByRole("button", { name: "千百度男鞋" }))
  await user.click(await screen.findByRole("button", { name: "烟斗" }))
  expect(listMock).toHaveBeenCalledTimes(calls)
  await user.click(screen.getByRole("button", { name: "查询" }))
  await waitFor(() =>
    expect(listMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ brands: ["cbanner_mens", "yandou"], page: 1 }), expect.any(AbortSignal)
    )
  )
  await user.click(screen.getByLabelText("Go to next page"))
  await waitFor(() =>
    expect(listMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ brands: ["cbanner_mens", "yandou"], page: 2 }), expect.any(AbortSignal)
    )
  )
})

test("shows a newly registered brand by its name and queries using its internal code", async () => {
  const code = "supplier_brand_33aa8a0c3b6a"
  brandsMock.mockResolvedValue({ items: [{ value: code, label: "千百度赫锦" }] })
  const { user } = await openPage()
  await user.type(screen.getByRole("combobox", { name: "品牌" }), "赫锦")
  await user.click(await screen.findByRole("button", { name: "千百度赫锦" }))
  expect(screen.getByRole("button", { name: "移除 千百度赫锦" })).toBeInTheDocument()
  await user.click(screen.getByRole("button", { name: "查询" }))
  await waitFor(() => expect(listMock).toHaveBeenLastCalledWith(expect.objectContaining({ brands: [code], page: 1 }), expect.any(AbortSignal)))
})

test("exports applied brand filters rather than an unsubmitted brand draft", async () => {
  const { user } = await openPage()
  await user.click(screen.getByRole("combobox", { name: "品牌" }))
  await user.click(await screen.findByRole("button", { name: "烟斗" }))
  await user.click(screen.getByRole("button", { name: "查询" }))
  await waitFor(() =>
    expect(listMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ brands: ["yandou"] }), expect.any(AbortSignal)
    )
  )
  await user.click(screen.getByRole("combobox", { name: "品牌" }))
  await user.click(await screen.findByRole("button", { name: "自定义品牌" }))
  await user.click(screen.getByRole("button", { name: "导出Excel" }))
  expect(downloadMock).toHaveBeenCalledOnce()
  const url = new URL(downloadMock.mock.calls[0][0], window.location.origin)
  expect(url.searchParams.getAll("brands")).toEqual(["yandou"])
  expect(url.searchParams.has("page")).toBe(false)
  await user.click(screen.getByRole("button", { name: "清空" }))
  await waitFor(() =>
    expect(listMock).toHaveBeenLastCalledWith({ page: 1, pageSize: 50, sort_direction: "asc" }, expect.any(AbortSignal))
  )
  expect(
    screen.queryByRole("button", { name: "移除 烟斗" })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole("button", { name: "移除 自定义品牌" })
  ).not.toBeInTheDocument()
})

test("submits selected brands with Enter and restores the selection after returning", async () => {
  const { user, unmount } = await openPage()
  const input = screen.getByRole("combobox", { name: "品牌" })
  await user.type(input, "自定义")
  await user.keyboard("{Enter}")
  await user.keyboard("{Enter}")
  await waitFor(() =>
    expect(listMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ brands: ["custom"] }), expect.any(AbortSignal)
    )
  )
  unmount()
  render(<PurchaseInboundDetailPage />)
  expect(
    await screen.findByRole("button", { name: "移除 自定义品牌" })
  ).toBeInTheDocument()
  await waitFor(() =>
    expect(listMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ brands: ["custom"] }), expect.any(AbortSignal)
    )
  )
})
