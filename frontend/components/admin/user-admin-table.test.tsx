import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { UserAdminPage } from "@/components/admin/user-admin-page"
import type { AuthUser } from "@/lib/types"

const mocks = vi.hoisted(() => ({
  listUsers: vi.fn(),
  saveGroup: vi.fn(),
  updateUser: vi.fn(),
  unbindFeishu: vi.fn(),
  updatePageAccess: vi.fn(),
  currentUser: vi.fn(),
  hasPermission: () => true,
}))

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ user: mocks.currentUser(), hasPermission: mocks.hasPermission }),
}))
vi.mock("@/components/operation-log-dialog", () => ({ OperationLogDialog: () => null }))
vi.mock("@/lib/api", () => ({
  createAdminUser: vi.fn(),
  saveAccessGroup: mocks.saveGroup,
  updateAdminUser: mocks.updateUser,
  unbindAdminUserFeishu: mocks.unbindFeishu,
  updateAdminUserPageAccess: mocks.updatePageAccess,
  listAdminUsers: mocks.listUsers,
  getAuthOptions: async () => ({
    departments: [{ id: 1, code: "ops", name: "运营部" }, { id: 2, code: "finance", name: "财务部" }, { id: 3, code: "other", name: "其他" }],
    roles: [
      { id: 1, code: "super_admin", name: "超级管理员", department_code: null, description: "系统全部权限", permissions: [] },
      { id: 2, code: "ops_staff", name: "运营组", department_code: "ops", description: "维护商品档案，查看和导出商品档案、精细表及采购单", permissions: [] },
      { id: 3, code: "finance_staff", name: "财务组", department_code: "finance", description: "管理经营历程和采购单", permissions: [] },
    ],
  }),
}))

const users: AuthUser[] = [
  { id: 1, username: "chen", display_name: "陈杰", department_code: "ops", department_name: "运营部", role_code: "ops_staff", role_name: "运营组", status: "active", permissions: [] },
  { id: 2, username: "zheng", display_name: "郑理允", department_code: "finance", department_name: "财务部", role_code: "finance_staff", role_name: "财务组", status: "disabled", permissions: [] },
]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.currentUser.mockReturnValue({ role_code: "super_admin" })
  mocks.listUsers.mockResolvedValue({
    items: users,
    total: users.length,
    page: 1,
    page_size: 20,
    stats: { active: 1, disabled: 1, department_count: 2 },
  })
  mocks.updateUser.mockImplementation(async (id, patch) => ({ item: { ...users.find((user) => user.id === id), ...patch } }))
})

afterEach(cleanup)

async function openTable() {
  render(<UserAdminPage />)
  await waitFor(() => expect(screen.getByRole("button", { name: "查询" })).toBeEnabled())
  return within(screen.getByRole("table", { name: "系统账号列表" }))
}

test("uses compact editable rows, a single status field and fixed actions", async () => {
  const table = await openTable()
  const name = table.getByRole("textbox", { name: "chen的姓名" })
  expect(name).toHaveClass("shadow-none")
  expect(name).toHaveValue("陈杰")
  expect(table.getByText("chen")).toBeInTheDocument()
  expect(table.getByRole("columnheader", { name: "权限分组" })).toBeInTheDocument()
  expect(name.closest("td")).toHaveClass("align-middle", "py-2.5")
  expect(table.getByRole("combobox", { name: "chen的状态" })).toHaveValue("active")
  expect(table.getByRole("combobox", { name: "zheng的状态" })).toHaveValue("disabled")
  expect(table.queryByText("已保存")).not.toBeInTheDocument()
  expect(table.queryByRole("button", { name: "保存账号 chen" })).not.toBeInTheDocument()
  expect(screen.queryByLabelText("chen的新密码")).not.toBeInTheDocument()
  const more = table.getByRole("button", { name: "chen 的更多操作" })
  expect(more.closest("td")).toHaveClass("sticky", "right-0")
  expect(screen.getByRole("heading", { name: "用户管理" }).closest(".app-content")).not.toHaveClass("min-w-[760px]")
})

test("hides unavailable actions and keeps read-only fields locked", async () => {
  mocks.currentUser.mockReturnValue({
    id: 8, role_code: "viewer", permissions: ["system.admin"],
    page_access: { "/admin:edit": "deny", "/admin:unbind": "deny", "/admin:create": "deny" },
  })
  mocks.listUsers.mockResolvedValue({
    items: [{ ...users[0], feishu_bound: true }], total: 1,
    stats: { active: 1, disabled: 0, department_count: 1 },
  })
  const table = await openTable()
  expect(table.getByLabelText("chen的姓名")).toHaveAttribute("readonly")
  expect(table.getByLabelText("chen的部门")).toBeDisabled()
  expect(table.getByLabelText("chen的角色")).toBeDisabled()
  expect(table.getByLabelText("chen的状态")).toBeDisabled()
  expect(screen.queryByRole("button", { name: /更多操作|创建账号|权限分组|页面权限/ })).not.toBeInTheDocument()
})

test("allows a delegated administrator to adjust membership only for eligible users", async () => {
  const actor = userEvent.setup()
  mocks.currentUser.mockReturnValue({ id: 2, role_code: "manager", permissions: ["system.admin"] })
  mocks.listUsers.mockResolvedValue({
    items: users, access_groups: [{ id: 8, name: "运营一组", settings: {} }], total: 2,
    stats: { active: 1, disabled: 1, department_count: 2 },
  })
  const table = await openTable()
  expect(within(table.getByLabelText("chen的角色")).queryByText("超级管理员")).not.toBeInTheDocument()
  expect(table.queryByRole("button", { name: "设置 郑理允 的权限分组" })).not.toBeInTheDocument()
  await actor.click(table.getByRole("button", { name: "设置 陈杰 的权限分组" }))
  const dialog = within(screen.getByRole("dialog", { name: "页面权限 · 陈杰" }))
  expect(dialog.getByRole("checkbox", { name: "运营一组" })).toBeEnabled()
  expect(dialog.getByLabelText("商品信息档案 · 只读")).toBeDisabled()
})

test("filters accounts using the status tabs and keeps the summary counts", async () => {
  mocks.listUsers.mockImplementation(async ({ status, page, pageSize }) => {
    const items = status ? users.filter((user) => user.status === status) : users
    return {
      items, total: items.length, page, page_size: pageSize,
      stats: { total: 2, active: 1, disabled: 1, department_count: 2 },
    }
  })
  const actor = userEvent.setup()
  const table = await openTable()
  await actor.type(screen.getByRole("textbox", { name: "姓名筛选" }), "测试{Enter}")
  const disabled = screen.getByRole("button", { name: /禁用账号/ })
  await waitFor(() => expect(disabled).toBeEnabled())
  await actor.click(disabled)

  await waitFor(() => expect(table.queryByText("chen")).not.toBeInTheDocument())
  expect(table.getByText("zheng")).toBeInTheDocument()
  expect(disabled).toHaveAttribute("aria-pressed", "true")
  expect(mocks.listUsers).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, nameQuery: "测试", status: "disabled" })
  const all = screen.getByRole("button", { name: "账号总数 2" })
  await actor.click(all)

  expect(await table.findByText("chen")).toBeInTheDocument()
  expect(all).toHaveAttribute("aria-pressed", "true")
  expect(disabled).toHaveAttribute("aria-pressed", "false")
  expect(mocks.listUsers).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, nameQuery: "测试" })

  const active = screen.getByRole("button", { name: "启用账号 1" })
  await actor.click(active)
  await waitFor(() => expect(table.queryByText("zheng")).not.toBeInTheDocument())
  expect(active).toHaveAttribute("aria-pressed", "true")
  await actor.click(active)
  expect(await table.findByText("zheng")).toBeInTheDocument()
  expect(all).toHaveAttribute("aria-pressed", "true")
})

test("shows full role descriptions on demand without making rows taller", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  expect(screen.queryByText("维护商品档案，查看和导出商品档案、精细表及采购单")).not.toBeInTheDocument()
  await actor.click(table.getByRole("button", { name: "查看 chen 的角色权限" }))
  const description = screen.getByRole("dialog", { name: "角色权限说明" })
  expect(description).toHaveTextContent("运营组")
  expect(description).toHaveTextContent("维护商品档案，查看和导出商品档案、精细表及采购单")
  await actor.keyboard("{Escape}")
  expect(screen.queryByRole("dialog", { name: "角色权限说明" })).not.toBeInTheDocument()
  expect(mocks.updateUser).not.toHaveBeenCalled()
})

test("saves page access for just the selected account and reopens its saved settings", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  const openAccess = table.getByRole("button", { name: "设置 陈杰 的页面权限" })
  await actor.click(openAccess)
  let dialog = within(screen.getByRole("dialog", { name: "页面权限 · 陈杰" }))
  const settings = {
    "/inventory": "allow",
    "/purchase-orders": "deny",
    "/inventory:export": "allow",
    "/inventory:edit": "deny",
    "/suppliers:review": "allow",
    "/products:price_export": "deny",
    "/purchase-orders:print": "deny",
    "/scheduled-tasks:history": "deny",
  }
  mocks.updatePageAccess.mockResolvedValue({ item: { ...users[0], page_access: settings } })
  await actor.click(dialog.getByLabelText("经营历程 · 按角色"))
  await actor.click(dialog.getByLabelText("采购单管理 · 禁止"))
  await actor.click(dialog.getByLabelText("商品信息档案 · 详细设置"))
  await actor.click(dialog.getByLabelText("商品信息档案 · 物价导出 · 禁止"))
  await actor.click(dialog.getByLabelText("采购单管理 · 详细设置"))
  await actor.click(dialog.getByLabelText("采购单管理 · 打印标签 · 禁止"))
  await actor.click(dialog.getByLabelText("定时任务 · 详细设置"))
  await actor.click(dialog.getByLabelText("定时任务 · 查看历史详情 · 禁止"))
  await actor.click(dialog.getByLabelText("经营历程 · 详细设置"))
  await actor.click(dialog.getByLabelText("经营历程 · 导出 · 允许"))
  await actor.click(dialog.getByLabelText("经营历程 · 编辑 · 禁止"))
  await actor.click(dialog.getByLabelText("供应商管理 · 详细设置"))
  await actor.click(dialog.getByLabelText("供应商管理 · 审批变更 · 允许"))
  const search = dialog.getByRole("textbox", { name: "搜索页面或功能" })
  await actor.type(search, "打印标签")
  expect(dialog.getByLabelText("采购单管理 · 打印标签 · 禁止")).toBeChecked()
  expect(dialog.queryByLabelText("经营历程 · 只读")).not.toBeInTheDocument()
  await actor.clear(search)
  await actor.click(dialog.getByRole("button", { name: "保存权限" }))
  expect(mocks.updatePageAccess).toHaveBeenCalledExactlyOnceWith(1, settings, {})
  await screen.findByText("页面权限已保存")

  await actor.click(openAccess)
  dialog = within(screen.getByRole("dialog", { name: "页面权限 · 陈杰" }))
  expect(dialog.getByLabelText("经营历程 · 按角色")).toBeChecked()
  expect(dialog.getByLabelText("采购单管理 · 禁止")).toBeChecked()
  await actor.click(dialog.getByLabelText("经营历程 · 详细设置"))
  expect(dialog.getByLabelText("经营历程 · 导出 · 允许")).toBeChecked()
  expect(dialog.getByLabelText("经营历程 · 编辑 · 禁止")).toBeChecked()
  expect(mocks.updateUser).not.toHaveBeenCalled()
})

test("highlights changed rows and undo restores only the selected account", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  const firstName = table.getByRole("textbox", { name: "chen的姓名" })
  const secondName = table.getByRole("textbox", { name: "zheng的姓名" })
  await actor.type(firstName, "改")
  await actor.type(secondName, "改")
  expect(screen.getByRole("status")).toHaveTextContent("当前页有 2 个账号待保存")
  expect(firstName.closest("tr")).toHaveAttribute("data-dirty", "true")
  expect(table.getByRole("button", { name: "保存账号 chen" })).toBeEnabled()
  await actor.click(table.getByRole("button", { name: "撤销 chen 的修改" }))
  expect(firstName).toHaveValue("陈杰")
  expect(secondName).toHaveValue("郑理允改")
  expect(firstName.closest("tr")).not.toHaveAttribute("data-dirty")
  expect(screen.getByRole("status")).toHaveTextContent("当前页有 1 个账号待保存")
  expect(mocks.updateUser).not.toHaveBeenCalled()
})

test("toggles an existing account password without changing its value or auto-saving", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  const openPassword = async () => {
    await actor.click(table.getByRole("button", { name: "chen 的更多操作" }))
    await actor.click(screen.getByRole("button", { name: "重置密码" }))
    return within(screen.getByRole("dialog", { name: "重置密码" }))
  }
  const dialog = await openPassword()
  const password = dialog.getByLabelText("chen的新密码")
  expect(dialog.getByRole("button", { name: "确认重置" })).toBeDisabled()
  expect(password).toHaveAttribute("type", "password")
  expect(password).toHaveAttribute("autocomplete", "new-password")
  await actor.type(password, "New-Password-123")
  await actor.click(dialog.getByRole("button", { name: "显示 chen 的新密码" }))
  expect(password).toHaveAttribute("type", "text")
  expect(password).toHaveValue("New-Password-123")
  await actor.click(dialog.getByRole("button", { name: "隐藏 chen 的新密码" }))
  expect(password).toHaveAttribute("type", "password")
  await actor.click(dialog.getByRole("button", { name: "取消" }))
  expect(mocks.updateUser).not.toHaveBeenCalled()
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  const reopened = await openPassword()
  expect(reopened.getByLabelText("chen的新密码")).toHaveValue("")
})

test("saves the row fields and excludes an unchanged password", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  const name = table.getByRole("textbox", { name: "chen的姓名" })
  await actor.clear(name)
  await actor.type(name, "陈杰新")
  await actor.selectOptions(table.getByRole("combobox", { name: "chen的状态" }), "disabled")
  await actor.click(table.getByRole("button", { name: "保存账号 chen" }))
  await waitFor(() => expect(mocks.updateUser).toHaveBeenCalledExactlyOnceWith(1, {
    display_name: "陈杰新", department_code: "ops", role_code: "ops_staff", status: "disabled",
  }))
  await screen.findByText("用户已更新")
  expect(table.queryByRole("button", { name: "保存账号 chen" })).not.toBeInTheDocument()
  expect(screen.queryByRole("status")).not.toBeInTheDocument()
})

test("keeps the existing department and role linkage while showing the updated permission description", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  await actor.selectOptions(table.getByRole("combobox", { name: "chen的部门" }), "finance")
  const role = table.getByRole("combobox", { name: "chen的角色" })
  expect(within(role).queryByRole("option", { name: "运营组" })).not.toBeInTheDocument()
  await actor.selectOptions(role, "finance_staff")
  await actor.click(table.getByRole("button", { name: "查看 chen 的角色权限" }))
  expect(screen.getByRole("dialog", { name: "角色权限说明" })).toHaveTextContent("管理经营历程和采购单")
  await actor.keyboard("{Escape}")
  await actor.click(table.getByRole("button", { name: "保存账号 chen" }))
  await waitFor(() => expect(mocks.updateUser).toHaveBeenCalledWith(1, expect.objectContaining({
    department_code: "finance", role_code: "finance_staff",
  })))
})

test("does not grant super admin by default when the department has no ordinary role", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  await actor.selectOptions(table.getByLabelText("chen的部门"), "other")
  expect(table.getByLabelText("chen的角色")).toHaveValue("")
  expect(table.getByRole("button", { name: "保存账号 chen" })).toBeDisabled()
  await actor.click(screen.getByRole("button", { name: "创建账号" }))
  const dialog = within(screen.getByRole("dialog", { name: "创建账号" }))
  await actor.selectOptions(dialog.getByLabelText("部门"), "other")
  expect(dialog.getByLabelText("角色")).toHaveValue("")
})

test("keeps the other account's draft when a saved row reloads the list", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  await actor.type(table.getByLabelText("chen的姓名"), "改")
  await actor.selectOptions(table.getByLabelText("zheng的状态"), "active")
  await actor.click(table.getByRole("button", { name: "保存账号 chen" }))
  await screen.findByText("用户已更新")
  expect(table.getByLabelText("zheng的状态")).toHaveValue("active")
  expect(table.getByRole("button", { name: "保存账号 zheng" })).toBeEnabled()
  expect(screen.getByRole("status")).toHaveTextContent("当前页有 1 个账号待保存")
  expect(mocks.updateUser).toHaveBeenCalledTimes(1)
})

test("shows memberships and only unbinds a linked account after confirmation", async () => {
  mocks.listUsers.mockResolvedValue({
    items: [{ ...users[0], feishu_bound: true, group_ids: [8, 9] }], total: 1,
    access_groups: [{ id: 8, name: "运营一组" }, { id: 9, name: "采购组" }],
    stats: { active: 1, disabled: 0, department_count: 1 },
  })
  mocks.unbindFeishu.mockResolvedValue({ bound: false, message: "解除成功" })
  const actor = userEvent.setup()
  const table = await openTable()
  expect(table.getByText("运营一组")).toBeVisible()
  expect(table.getByText("+1")).toBeVisible()
  expect(within(screen.getByRole("group", { name: "账号卡片" })).getByText("采购组")).toBeVisible()
  expect(table.getByText("已绑定")).toBeVisible()
  const more = table.getByRole("button", { name: "chen 的更多操作" })
  const openConfirm = async () => {
    await actor.click(more)
    await actor.click(screen.getByRole("button", { name: "解除飞书绑定" }))
  }
  await openConfirm()
  await actor.click(screen.getByRole("button", { name: "取消" }))
  expect(mocks.unbindFeishu).not.toHaveBeenCalled()
  await openConfirm()
  await actor.click(screen.getByRole("button", { name: "解除绑定" }))
  expect(mocks.unbindFeishu).toHaveBeenCalledExactlyOnceWith(1)
  expect(await table.findByText("未绑定")).toBeVisible()
  await actor.click(more)
  expect(screen.queryByRole("button", { name: "解除飞书绑定" })).not.toBeInTheDocument()
})

test("retains unsaved changes after a save fails", async () => {
  const actor = userEvent.setup()
  mocks.updateUser.mockRejectedValueOnce(new Error("保存失败，请重试"))
  const table = await openTable()
  await actor.type(table.getByRole("textbox", { name: "chen的姓名" }), "改")
  await actor.click(table.getByRole("button", { name: "保存账号 chen" }))
  await screen.findByText("保存失败，请重试")
  expect(table.getByRole("textbox", { name: "chen的姓名" })).toHaveValue("陈杰改")
  expect(table.getByRole("button", { name: "保存账号 chen" })).toBeEnabled()
  expect(screen.getByRole("status")).toHaveTextContent("1 个账号待保存")
})

test("the mobile card shares edits, undo and password submission with the table", async () => {
  const actor = userEvent.setup()
  await openTable()
  const cards = within(screen.getByRole("group", { name: "账号卡片" }))
  const name = cards.getByRole("textbox", { name: "chen的姓名" })
  await actor.type(name, "改")
  await actor.click(cards.getByRole("button", { name: "撤销 chen 的修改" }))
  expect(name).toHaveValue("陈杰")
  await actor.click(cards.getByRole("button", { name: "chen 的更多操作" }))
  await actor.click(screen.getByRole("button", { name: "重置密码" }))
  const dialog = within(screen.getByRole("dialog", { name: "重置密码" }))
  await actor.type(dialog.getByLabelText("chen的新密码"), "Updated-Password-123")
  await actor.click(dialog.getByRole("button", { name: "确认重置" }))
  expect(mocks.updateUser).toHaveBeenCalledExactlyOnceWith(1, { password: "Updated-Password-123" })
  expect(await screen.findByText("陈杰 的密码已重置")).toBeInTheDocument()
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
})

test("edits group brands and adds a user without copying grants into personal settings", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  const group = { id: 11, version: 1, member_count: 0, name: "笑脸运营", settings: { "/products": "ro", "/products:brand:smiley": "allow" } }
  mocks.saveGroup.mockResolvedValue({ item: group })
  mocks.listUsers.mockResolvedValue({
    items: users, access_groups: [group], total: users.length, page: 1, page_size: 20,
    stats: { active: 1, disabled: 1, department_count: 2 },
  })
  await actor.click(screen.getByRole("button", { name: "权限分组" }))
  await actor.click(screen.getByRole("button", { name: "新建分组" }))
  const editor = within(screen.getByRole("dialog", { name: "新建分组" }))
  await actor.type(editor.getByLabelText("分组名称"), group.name)
  await actor.click(editor.getByLabelText("商品信息档案 · 只读"))
  await actor.click(editor.getByLabelText("商品信息档案 · 详细设置"))
  await actor.click(editor.getByLabelText("商品信息档案 · 品牌 · 笑脸 · 可见"))
  await actor.click(editor.getByRole("button", { name: "保存分组" }))
  expect(mocks.saveGroup).toHaveBeenCalledWith(group.name, group.settings, undefined)
  await screen.findByText(group.name)
  await actor.click(screen.getByRole("button", { name: "关闭" }))
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  await actor.click(table.getByRole("button", { name: "设置 陈杰 的页面权限" }))
  const dialog = within(screen.getByRole("dialog", { name: "页面权限 · 陈杰" }))
  await actor.click(dialog.getByRole("checkbox", { name: group.name }))
  expect(dialog.getByText("只读 · 笑脸运营")).toBeInTheDocument()
  expect(dialog.getByLabelText("商品信息档案 · 只读")).not.toBeChecked()
  await actor.click(dialog.getByLabelText("商品信息档案 · 禁止"))
  expect(dialog.getByText("禁止 · 个人")).toBeInTheDocument()
  await actor.click(dialog.getByLabelText("商品信息档案 · 禁止"))
  expect(dialog.getByText("只读 · 笑脸运营")).toBeInTheDocument()
  mocks.updatePageAccess.mockResolvedValue({ item: { ...users[0], group_ids: [11], personal_access: {}, page_access: { "/products": "allow" } } })
  await actor.click(dialog.getByRole("button", { name: "保存权限" }))
  expect(mocks.updatePageAccess).toHaveBeenCalledWith(1, {}, {}, { group_ids: [11], expected_group_ids: [] })
})

test("checkboxes switch levels, clear overrides and search within brand and feature settings", async () => {
  const actor = userEvent.setup()
  const table = await openTable()
  await actor.click(table.getByRole("button", { name: "设置 陈杰 的页面权限" }))
  const dialog = within(screen.getByRole("dialog", { name: "页面权限 · 陈杰" }))
  expect(dialog.queryByRole("combobox")).not.toBeInTheDocument()
  const find = (name: string) => dialog.getByLabelText("商品信息档案 · " + name)
  const save = dialog.getByRole("button", { name: "保存权限" })
  const filter = dialog.getByRole("checkbox", { name: "仅看已设置" })
  expect(save).toBeDisabled()
  await actor.click(find("只读"))
  await actor.click(find("读写"))
  expect(find("只读")).not.toBeChecked()
  expect(find("读写")).toBeChecked()
  await actor.click(filter)
  expect(dialog.queryByLabelText("商品精细表 · 读写")).not.toBeInTheDocument()
  await actor.click(find("读写"))
  expect(save).toBeDisabled()
  await actor.click(dialog.getByRole("button", { name: "查看全部页面" }))
  const search = dialog.getByRole("textbox", { name: "搜索页面或功能" })
  await actor.type(search, "笑脸")
  const visible = find("品牌 · 笑脸 · 可见")
  const hidden = find("品牌 · 笑脸 · 隐藏")
  await actor.click(visible)
  await actor.click(hidden)
  expect(visible).not.toBeChecked()
  expect(hidden).toBeChecked()
  await actor.click(hidden)
  expect(save).toBeDisabled()
  await actor.clear(search)
  await actor.type(search, "物价导出")
  await actor.click(find("物价导出 · 禁止"))
  await actor.click(find("物价导出 · 允许"))
  expect(find("物价导出 · 禁止")).not.toBeChecked()
  await actor.click(find("物价导出 · 允许"))
  expect(save).toBeDisabled()
  expect(mocks.updatePageAccess).not.toHaveBeenCalled()
})
