import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

import StylesPage from "./page"
import { StyleImageThumbnail } from "@/components/jinbankuai/style-image-thumbnail"
import { ApiError, getStockingGoodsImageFallback, listStyles } from "@/lib/jinbankuai/api"
import { StockingGoodsImage } from "../stocking-requests/stocking-goods-image"
import { ReviewPhoto } from "@/components/jinbankuai/review-conclusion-detail"
import { progressImageInset } from "@/lib/jinbankuai/progress-image-inset"
import type { PageData, StyleItem } from "@/lib/jinbankuai/types"

vi.mock("@/lib/jinbankuai/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/jinbankuai/api")>(),
  listStyles: vi.fn(),
  getStockingGoodsImageFallback: vi.fn(),
}))
vi.mock("@/lib/jinbankuai/styles-page-state", () => ({
  readStylesPageState: () => undefined,
  saveStylesPageState: () => undefined,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("keeps a single loading message and switches placeholders with the view", async () => {
  const pending = Promise.withResolvers<PageData<StyleItem>>()
  vi.mocked(listStyles).mockReturnValueOnce(pending.promise)
  const { container } = render(<StylesPage />)

  const list = within(screen.getByRole("region", { name: "款式列表" }))
  expect(list.getByRole("status")).toHaveTextContent("正在加载商品进度…")
  expect(list.getByRole("table").querySelectorAll("tbody tr")).toHaveLength(4)
  expect(list.getByRole("table").querySelector("tbody td [data-slot='skeleton']")).toHaveClass("md:w-28", "md:h-16")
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

test("商品进度默认新流程，切换历史时取消旧请求并从第一页查询", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {})
  HTMLElement.prototype.scrollTo ??= () => {}
  const pending = Promise.withResolvers<PageData<StyleItem>>()
  const listing = vi.mocked(listStyles)
  listing.mockClear()
  listing.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ items: [], total: 0, page: 1, page_size: 20 })
  render(<StylesPage />)
  await waitFor(() => expect(listing).toHaveBeenCalledTimes(1))
  expect(listing.mock.calls[0][0]).toMatchObject({ workflow_version: 2, page: 1 })
  fireEvent.click(screen.getByRole("button", { name: "历史查询" }))
  await waitFor(() => expect(listing).toHaveBeenCalledTimes(2))
  expect(listing.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(listing.mock.calls[1][0]).toMatchObject({ workflow_version: 1, page: 1 })
  expect(screen.getByRole("button", { name: "历史查询" })).toHaveAttribute("aria-pressed", "true")
  pending.resolve({ items: [], total: 0, page: 1, page_size: 20 })
})

test("keeps a wide shoe thumbnail in the progress list and opens the original on click", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {})
  // jsdom does not implement native dialog actions or element scrolling.
  HTMLElement.prototype.scrollTo ??= () => {}
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  HTMLDialogElement.prototype.close ??= function () { this.open = false }
  vi.mocked(listStyles).mockResolvedValueOnce({
    items: [{ style_no: "SH-01", image: { url: "/original.jpg", thumbnail_url: "/thumb.webp" } } as StyleItem],
    page: 1, total: 1, page_size: 20,
  })
  render(<StylesPage />)
  const button = await screen.findByRole("button", { name: "正在加载 SH-01 的鞋图" })
  expect(button).toHaveClass("md:w-28", "md:h-16", "w-22", "h-14")
  expect(button).toBeDisabled()
  const image = button.querySelector("img")!
  expect(image).toHaveAttribute("src", "/thumb.webp")
  expect(image).toHaveClass("size-full", "object-contain", "object-center")
  fireEvent.load(image)
  fireEvent.click(button)
  const dialog = screen.getByRole("dialog", { name: "SH-01 · 鞋图" })
  expect(within(dialog).getByRole("img")).toHaveAttribute("src", "/original.jpg")
  expect(screen.getByRole("button", { name: "查看 SH-01 的流程" })).toHaveAttribute("aria-expanded", "false")
})

test("retains the progress slot through fallback and failure without enlarging other pages", () => {
  const props = { styleNo: "SH-02", disabled: false, onPreview: vi.fn() }
  const view = render(<StyleImageThumbnail {...props} variant="progress" image={{ url: "/a.jpg", fallback_urls: ["/b.jpg"] }} />)
  fireEvent.error(view.container.querySelector("img")!)
  const fallback = view.container.querySelector("img")!
  expect(fallback).toHaveAttribute("src", "/b.jpg")
  fireEvent.load(fallback)
  fireEvent.click(screen.getByRole("button"))
  expect(props.onPreview).toHaveBeenCalledWith("/b.jpg")
  fireEvent.error(fallback)
  expect(screen.getByRole("button", { name: /鞋图加载失败/ })).toHaveClass("md:w-28", "md:h-16")
  view.rerender(<StyleImageThumbnail {...props} variant="progress" />)
  expect(screen.getByRole("button", { name: /暂无鞋图/ })).toHaveClass("md:w-28", "md:h-16")
  view.rerender(<StyleImageThumbnail {...props} image={{ url: "/a.jpg" }} />)
  expect(screen.getByRole("button")).toHaveClass("size-14")
})

test("switches from a failed cloud thumbnail to stock then buyer without retrying the same object", () => {
  const url = "/api/jinbankuai/styles/R100/image?color=01"
  const stock = "https://example.invalid/R100.jpg"
  const buyer = "/api/jinbankuai/buyer-assets/sample"
  const image = { url, thumbnail_url: url + "&thumbnail=true", fallback_urls: [stock, buyer] }
  const preview = vi.fn()
  const view = render(<StyleImageThumbnail styleNo="R100" image={image} disabled={false} onPreview={preview} />)
  const photo = () => view.container.querySelector("img")!
  expect(photo()).toHaveAttribute("src", image.thumbnail_url)
  fireEvent.error(photo())
  expect(photo()).toHaveAttribute("src", stock)
  fireEvent.error(photo())
  expect(photo()).toHaveAttribute("src", buyer)
  fireEvent.load(photo())
  fireEvent.click(screen.getByRole("button"))
  expect(preview).toHaveBeenCalledWith(buyer)
  view.rerender(<ReviewPhoto image={image} label="审批图片" />)
  expect(photo()).toHaveAttribute("src", url)
  fireEvent.error(photo())
  expect(photo()).toHaveAttribute("src", stock)
})

test("only requests an exact stock fallback on failure and resets when the goods number changes", async () => {
  const fallback = "https://example.invalid/R10001.jpg"
  vi.mocked(getStockingGoodsImageFallback).mockResolvedValueOnce({ url: fallback })
  const view = render(<StockingGoodsImage goodsNo="R10001" />)
  expect(getStockingGoodsImageFallback).not.toHaveBeenCalled()
  fireEvent.error(screen.getByRole("img"))
  await waitFor(() => expect(screen.getByRole("img")).toHaveAttribute("src", fallback))
  expect(getStockingGoodsImageFallback).toHaveBeenCalledWith("R10001")
  fireEvent.error(screen.getByRole("img"))
  expect(screen.getByRole("status")).toHaveTextContent("图片不可用")
  view.rerender(<StockingGoodsImage goodsNo="R10002" />)
  expect(screen.getByRole("img")).toHaveAttribute("src", "/api/jinbankuai/stocking-requests/goods-image?goods_no=R10002&thumbnail=true")
})

test("keeps the same shoe proportions across different margins and preserves unreadable or full-frame images", () => {
  vi.stubGlobal("CSS", { supports: () => true })
  const image = new Image()
  Object.defineProperty(image, "naturalWidth", { value: 800 })
  const edge = 200
  const data = new Uint8ClampedArray(edge * edge * 4).fill(255)
  const getImageData = vi.fn(() => ({ data }))
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(), getImageData,
  } as unknown as CanvasRenderingContext2D)
  expect(progressImageInset(image)).toBeUndefined()
  function drawShoe(left: number, top: number, width: number, height: number) {
    data.fill(255)
    for (let y = top; y < top + height; y++) {
      for (let x = left; x < left + width; x++) data[(y * edge + x) * 4] = 45
    }
  }
  // Both sources should give the subject 160/176 (or 80/88) of the visible width.
  drawShoe(20, 60, 160, 80)
  expect(progressImageInset(image)).toBe("inset(28% 6% 28% 6%)")
  drawShoe(60, 90, 80, 40)
  expect(progressImageInset(image)).toBe("inset(44% 28% 34% 28%)")
  data[0] = 50
  expect(progressImageInset(image)).toBeUndefined()
  getImageData.mockImplementationOnce(() => { throw new DOMException("Cross-origin", "SecurityError") })
  expect(progressImageInset(image)).toBeUndefined()
})
