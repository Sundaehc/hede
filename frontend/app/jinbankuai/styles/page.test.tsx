import { fireEvent, render, screen, within } from "@testing-library/react"
import { expect, test, vi } from "vitest"

import StylesPage from "./page"
import { ApiError, listStyles } from "@/lib/jinbankuai/api"
import type { PageData, StyleItem } from "@/lib/jinbankuai/types"

vi.mock("@/lib/jinbankuai/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/jinbankuai/api")>(),
  listStyles: vi.fn(),
}))
vi.mock("@/lib/jinbankuai/styles-page-state", () => ({
  readStylesPageState: () => undefined,
  saveStylesPageState: () => undefined,
}))

test("keeps a single loading message and switches placeholders with the view", async () => {
  const pending = Promise.withResolvers<PageData<StyleItem>>()
  vi.mocked(listStyles).mockReturnValueOnce(pending.promise)
  const { container } = render(<StylesPage />)

  const list = within(screen.getByRole("region", { name: "款式列表" }))
  expect(list.getByRole("status")).toHaveTextContent("正在加载商品进度…")
  expect(list.getByRole("table").querySelectorAll("tbody tr")).toHaveLength(4)
  expect(list.getByRole("button", { name: "下一页" })).toBeDisabled()

  fireEvent.click(list.getByRole("button", { name: "卡片视图" }))
  expect(list.queryByRole("table")).not.toBeInTheDocument()
  expect(container.querySelectorAll(".product-card-grid[aria-hidden='true'] .product-card")).toHaveLength(6)
  expect(list.getByRole("status")).toHaveTextContent("正在加载商品进度…")

  pending.reject(new ApiError("请求失败（500）", 500))
  expect(await list.findByRole("alert")).toHaveTextContent("请求失败（500）")
  expect(list.getByRole("button", { name: "重新加载" })).toBeEnabled()
  expect(container.querySelector("[data-slot='skeleton']")).toBeNull()
})
