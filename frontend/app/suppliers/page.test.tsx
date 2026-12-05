import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, test, vi } from "vitest"

import SuppliersPage from "./page"

const { mockCreate, mockList, mockBrands } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockList: vi.fn(),
  mockBrands: vi.fn(),
}))

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock("@/components/auth/auth-provider", () => ({ useAuth: () => ({ hasPermission: () => true }) }))
vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  createSupplier: mockCreate,
  listSuppliers: mockList,
  listSupplierBrands: mockBrands,
}))

afterEach(cleanup)

test.each(["华兴（定制简称）", "华兴"])("saves the manually edited name %s instead of restoring the suggested suffix", async (savedName) => {
  const user = userEvent.setup()
  mockCreate.mockClear()
  mockList.mockResolvedValue({ items: [], total: 0 })
  mockBrands.mockResolvedValue({ items: [
    { code: "cbanner_mens", name: "千百度男鞋" },
    { code: "eblan", name: "伊伴男鞋" },
    { code: "new_brand", name: "测试品牌" },
  ] })
  mockCreate.mockResolvedValue({})
  render(<SuppliersPage />)
  await screen.findByRole("tab", { name: "千百度男鞋" })
  await user.click(screen.getByRole("button", { name: "新增供应商" }))

  const dialog = within(screen.getByRole("dialog", { name: "新增供应商" }))
  const name = dialog.getByRole("textbox", { name: /名称/ })
  expect(name).toHaveValue("（千百度）")
  expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled()
  expect(name).toHaveFocus()
  await user.keyboard("华兴")
  expect(name).toHaveValue("华兴（千百度）")
  const brand = dialog.getByRole("combobox", { name: /品牌/ })
  await user.selectOptions(brand, "eblan")
  expect(name).toHaveValue("华兴（伊伴）")
  await user.selectOptions(brand, "new_brand")
  expect(name).toHaveValue("华兴（测试品牌）")
  await user.clear(name)
  await user.paste(savedName)
  expect(name).toHaveValue(savedName)

  await user.click(dialog.getByRole("button", { name: "保存" }))
  expect(mockCreate).toHaveBeenCalledOnce()
  expect(mockCreate).toHaveBeenCalledWith({ name: savedName, brand: "new_brand", factory_code: "" }, false)
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "新增供应商" })).not.toBeInTheDocument())
})
