import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { FeishuAuthorization, FeishuBindingButton } from "./feishu-authorization"

const mocks = vi.hoisted(() => ({ status: vi.fn(), start: vi.fn(), query: "" }))
vi.mock("@/lib/api", () => ({ getFeishuStatus: mocks.status, startFeishuAuthorization: mocks.start }))
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocks.query) }))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.query = ""
  mocks.status.mockResolvedValue({ enabled: true, bound: false })
})
afterEach(cleanup)

test("starts Feishu login from the login screen and shows the server error", async () => {
  const user = userEvent.setup()
  mocks.start.mockRejectedValue(new Error("无法连接飞书"))
  render(<FeishuAuthorization mode="login" />)
  await user.click(await screen.findByRole("button", { name: "飞书登录" }))
  expect(mocks.start).toHaveBeenCalledWith({ mode: "login" })
  expect(await screen.findByRole("alert")).toHaveTextContent("无法连接飞书")
})

test("starts mandatory Feishu binding without asking for the password again", async () => {
  const user = userEvent.setup()
  mocks.start.mockRejectedValue(new Error("登录时间较早，请退出后重新登录，再绑定飞书"))
  render(<FeishuBindingButton />)

  await user.click(screen.getByRole("button", { name: "绑定飞书" }))

  expect(mocks.start).toHaveBeenCalledWith({ mode: "bind" })
  expect(await screen.findByRole("alert")).toHaveTextContent("重新登录")
})

test("confirms the employee's password for binding and shows existing binding", async () => {
  const user = userEvent.setup()
  mocks.start.mockRejectedValue(new Error("中台账号密码不正确"))
  render(<FeishuAuthorization mode="bind" />)
  await user.type(await screen.findByLabelText("登录中台时使用的密码"), "incorrect-password")
  await user.click(screen.getByRole("button", { name: "绑定飞书" }))
  expect(mocks.start).toHaveBeenCalledWith({ mode: "bind", password: "incorrect-password" })
  expect(await screen.findByRole("alert")).toHaveTextContent("中台账号密码不正确")

  cleanup()
  mocks.status.mockResolvedValue({ enabled: true, bound: true })
  mocks.query = "feishu=bound"
  render(<FeishuAuthorization mode="bind" />)
  expect(await screen.findByText("已绑定")).toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "绑定飞书" })).not.toBeInTheDocument()
  expect(screen.getByRole("status")).toHaveTextContent("飞书绑定成功")
})
