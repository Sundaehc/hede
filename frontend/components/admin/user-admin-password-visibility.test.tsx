import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { UserAdminPage } from "@/components/admin/user-admin-page"

const mocks = vi.hoisted(() => ({
  createAdminUser: vi.fn(),
  listAdminUsers: vi.fn(),
  hasPermission: () => true,
}))

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ user: { role_code: "super_admin" }, hasPermission: mocks.hasPermission }),
}))
vi.mock("@/components/operation-log-dialog", () => ({
  OperationLogDialog: () => null,
}))
vi.mock("@/lib/api", () => ({
  createAdminUser: mocks.createAdminUser,
  updateAdminUser: vi.fn(),
  getAuthOptions: async () => ({
    departments: [{ id: 1, code: "finance", name: "财务部" }],
    roles: [
      { id: 1, code: "finance_staff", name: "财务组", department_code: "finance", description: null, permissions: [] },
      { id: 2, code: "super_admin", name: "超级管理员", department_code: null, description: null, permissions: ["*"] },
    ],
  }),
  listAdminUsers: mocks.listAdminUsers,
}))

beforeEach(() => {
  mocks.createAdminUser.mockReset()
  mocks.createAdminUser.mockResolvedValue({ message: "账号已创建" })
  mocks.listAdminUsers.mockReset()
  mocks.listAdminUsers.mockImplementation(async ({ page, pageSize }) => ({
    items: [], total: 41, page, page_size: pageSize,
    stats: { active: 41, disabled: 0, department_count: 1 },
  }))
})

describe("Create account page access", () => {
  it("includes page and feature overrides in the account request", async () => {
    const actor = userEvent.setup()
    render(<UserAdminPage />)
    await waitFor(() => expect(screen.getByRole("button", { name: "查询" })).toBeEnabled())
    await actor.click(screen.getByRole("button", { name: "创建账号" }))
    const dialog = within(screen.getByRole("dialog", { name: "创建账号" }))
    await actor.type(dialog.getByLabelText("登录账号"), "history.reader")
    await actor.type(dialog.getByLabelText("姓名"), "测试用户")
    await actor.type(dialog.getByLabelText("初始密码"), "Test-Password-123")
    await actor.type(dialog.getByLabelText("确认密码"), "Test-Password-123")
    await actor.click(dialog.getByRole("button", { name: /页面权限/ }))
    await actor.type(dialog.getByRole("textbox", { name: "搜索页面或功能" }), "经营历程{Enter}")
    expect(dialog.queryByLabelText("商品信息档案 · 只读")).not.toBeInTheDocument()
    expect(mocks.createAdminUser).not.toHaveBeenCalled()
    await actor.click(dialog.getByLabelText("经营历程 · 按角色"))
    await actor.click(dialog.getByLabelText("经营历程 · 详细设置"))
    await actor.click(dialog.getByLabelText("经营历程 · 导出 · 允许"))
    await actor.click(dialog.getByLabelText("经营历程 · 编辑 · 禁止"))
    expect(dialog.getByText("已单独设置 3 项")).toBeInTheDocument()
    await actor.click(dialog.getByRole("button", { name: "创建账号" }))

    await waitFor(() => expect(mocks.createAdminUser).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      username: "history.reader",
      page_access: { "/inventory": "allow", "/inventory:export": "allow", "/inventory:edit": "deny" },
    })))
  })

  it("clears overrides for the super admin role and starts a fresh draft after canceling", async () => {
    const actor = userEvent.setup()
    render(<UserAdminPage />)
    await waitFor(() => expect(screen.getByRole("button", { name: "查询" })).toBeEnabled())
    await actor.click(screen.getByRole("button", { name: "创建账号" }))
    const dialog = within(screen.getByRole("dialog", { name: "创建账号" }))
    await actor.click(dialog.getByRole("button", { name: /页面权限/ }))
    await actor.click(dialog.getByLabelText("经营历程 · 禁止"))
    await actor.selectOptions(dialog.getByLabelText("角色"), "super_admin")
    expect(dialog.getByText("超级管理员拥有全部页面和功能权限")).toBeInTheDocument()
    expect(dialog.queryByLabelText("经营历程 · 只读")).not.toBeInTheDocument()

    await actor.selectOptions(dialog.getByLabelText("角色"), "finance_staff")
    expect(dialog.getByLabelText("经营历程 · 禁止")).not.toBeChecked()
    await actor.click(dialog.getByLabelText("经营历程 · 按角色"))
    await actor.click(dialog.getByRole("button", { name: "取消" }))
    await actor.click(screen.getByRole("button", { name: "创建账号" }))
    const reopenedDialog = within(screen.getByRole("dialog", { name: "创建账号" }))
    expect(reopenedDialog.getByRole("button", { name: /页面权限/ })).toHaveAttribute("aria-expanded", "false")
    await actor.click(reopenedDialog.getByRole("button", { name: /页面权限/ }))
    expect(reopenedDialog.getByLabelText("经营历程 · 按角色")).not.toBeChecked()
    expect(mocks.createAdminUser).not.toHaveBeenCalled()
  })
})
afterEach(cleanup)

describe("Create account password visibility", () => {
  it("toggles each password independently without changing values or submitting the form", async () => {
    const actor = userEvent.setup()
    render(<UserAdminPage />)
    await waitFor(() => expect(screen.getByRole("button", { name: "查询" })).toBeEnabled())
    await actor.click(screen.getByRole("button", { name: "创建账号" }))
    const dialog = within(screen.getByRole("dialog", { name: "创建账号" }))
    const password = dialog.getByLabelText("初始密码")
    const confirmation = dialog.getByLabelText("确认密码")
    expect(password).toHaveAttribute("type", "password")
    expect(confirmation).toHaveAttribute("type", "password")
    await actor.type(password, "Test-Password-123")
    await actor.type(confirmation, "Test-Password-123")

    await actor.click(dialog.getByRole("button", { name: "显示初始密码" }))
    expect(password).toHaveAttribute("type", "text")
    expect(confirmation).toHaveAttribute("type", "password")
    expect(dialog.getByRole("button", { name: "隐藏初始密码" })).toHaveAttribute("aria-pressed", "true")

    await actor.click(dialog.getByRole("button", { name: "显示确认密码" }))
    expect(confirmation).toHaveAttribute("type", "text")
    await actor.click(dialog.getByRole("button", { name: "隐藏初始密码" }))
    expect(password).toHaveAttribute("type", "password")
    expect(confirmation).toHaveAttribute("type", "text")

    dialog.getByRole("button", { name: "隐藏确认密码" }).focus()
    await actor.keyboard("{Enter}")
    expect(confirmation).toHaveAttribute("type", "password")
    expect(dialog.getByRole("button", { name: "显示确认密码" })).toHaveAttribute("aria-pressed", "false")
    expect(password).toHaveValue("Test-Password-123")
    expect(confirmation).toHaveValue("Test-Password-123")
    expect(mocks.createAdminUser).not.toHaveBeenCalled()
    expect(dialog.queryByText("账号至少需要 2 个字符")).not.toBeInTheDocument()
  })

  it("resets visibility and password values when reopening the dialog", async () => {
    const actor = userEvent.setup()
    render(<UserAdminPage />)
    await waitFor(() => expect(screen.getByRole("button", { name: "查询" })).toBeEnabled())
    await actor.click(screen.getByRole("button", { name: "创建账号" }))
    const dialog = within(screen.getByRole("dialog", { name: "创建账号" }))
    await actor.type(dialog.getByLabelText("初始密码"), "Test-Password-123")
    await actor.type(dialog.getByLabelText("确认密码"), "Test-Password-123")
    await actor.click(dialog.getByRole("button", { name: "显示初始密码" }))
    await actor.click(dialog.getByRole("button", { name: "显示确认密码" }))
    await actor.click(dialog.getByRole("button", { name: "取消" }))
    await actor.click(screen.getByRole("button", { name: "创建账号" }))

    const reopenedDialog = within(screen.getByRole("dialog", { name: "创建账号" }))
    expect(reopenedDialog.getByLabelText("初始密码")).toHaveAttribute("type", "password")
    expect(reopenedDialog.getByLabelText("确认密码")).toHaveAttribute("type", "password")
    expect(reopenedDialog.getByLabelText("初始密码")).toHaveValue("")
    expect(reopenedDialog.getByLabelText("确认密码")).toHaveValue("")
  })

  it("submits the original password after changing visibility", async () => {
    const actor = userEvent.setup()
    render(<UserAdminPage />)
    await waitFor(() => expect(screen.getByRole("button", { name: "查询" })).toBeEnabled())
    await actor.type(screen.getByRole("textbox", { name: "姓名筛选" }), "旧账号{Enter}")
    await waitFor(() => expect(mocks.listAdminUsers).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, nameQuery: "旧账号" }))
    await actor.click(screen.getByText("下一页"))
    await waitFor(() => expect(mocks.listAdminUsers).toHaveBeenLastCalledWith({ page: 2, pageSize: 20, nameQuery: "旧账号" }))
    await actor.click(screen.getByRole("button", { name: "创建账号" }))
    const dialog = within(screen.getByRole("dialog", { name: "创建账号" }))
    await actor.type(dialog.getByLabelText("登录账号"), "test.user")
    await actor.type(dialog.getByLabelText("姓名"), "测试用户")
    await actor.type(dialog.getByLabelText("初始密码"), "Test-Password-123")
    await actor.type(dialog.getByLabelText("确认密码"), "Test-Password-123")
    await actor.click(dialog.getByRole("button", { name: "显示初始密码" }))
    await actor.click(dialog.getByRole("button", { name: "显示确认密码" }))
    expect(mocks.createAdminUser).not.toHaveBeenCalled()
    await actor.click(dialog.getByRole("button", { name: "创建账号" }))

    await waitFor(() => expect(mocks.createAdminUser).toHaveBeenCalledExactlyOnceWith({
      username: "test.user",
      display_name: "测试用户",
      department_code: "finance",
      role_code: "finance_staff",
      status: "active",
      password: "Test-Password-123",
    }))
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "创建账号" })).not.toBeInTheDocument())
    await waitFor(() => expect(mocks.listAdminUsers).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, nameQuery: undefined }))
    expect(screen.getByRole("textbox", { name: "姓名筛选" })).toHaveValue("")
    expect(screen.getByText("账号已创建")).toBeInTheDocument()
  })
})

it("creates an account directly in multiple groups with no duplicate personal rules", async () => {
  mocks.listAdminUsers.mockResolvedValue({
    items: [], total: 0, page: 1, page_size: 20, stats: { active: 0, disabled: 0, department_count: 0 },
    access_groups: ["运营", "财务"].map((name, i) => ({ id: i + 1, name, settings: { "/products": "ro" } })),
  })
  const actor = userEvent.setup()
  render(<UserAdminPage />)
  await waitFor(() => expect(screen.getByRole("button", { name: "查询" })).toBeEnabled())
  await actor.click(screen.getByRole("button", { name: "创建账号" }))
  const dialog = within(screen.getByRole("dialog", { name: "创建账号" }))
  for (const [label, value] of [["登录账号", "member"], ["姓名", "成员"], ["初始密码", "password1"], ["确认密码", "password1"]]) {
    await actor.type(dialog.getByLabelText(label), value)
  }
  for (const name of ["运营", "财务"]) await actor.click(dialog.getByRole("checkbox", { name }))
  await actor.click(dialog.getByRole("button", { name: "创建账号" }))
  expect(mocks.createAdminUser.mock.calls[0][0].group_ids).toEqual([1, 2])
  expect(mocks.createAdminUser.mock.calls[0][0]).not.toHaveProperty("page_access")
})
