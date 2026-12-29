import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AuthProvider } from "@/components/auth/auth-provider"
import type { AccessLogItem } from "@/lib/api"
import {
  getVisibleNavigation,
  isPageAccessDenied,
  NAV_ITEMS,
} from "@/lib/navigation"
import type { AuthUser } from "@/lib/types"
import { AccessLogsPage } from "./access-logs-page"

const admin: AuthUser = {
  id: 8,
  username: "admin",
  display_name: "测试管理员",
  department_code: "开发部",
  department_name: "开发部",
  role_code: "super_admin",
  role_name: "超级管理员",
  status: "active",
  permissions: ["*"],
}
const item: AccessLogItem = {
  id: 41,
  created_at: "2026-12-20T16:09:10Z",
  event_type: "search",
  outcome: "success",
  user_id: 12,
  username: "buyer",
  display_name: "测试买手",
  department_code: "商品部",
  role_code: "staff",
  client_ip: "198.51.100.5",
  method: "GET",
  route: "/products",
  status_code: 200,
  duration_ms: 12,
  details: { filters: { query: "短靴", page: 1 }, operation_log_ids: [1234] },
}
const firstPage = {
  items: [item],
  total: 51,
  page: 1,
  page_size: 50,
  snapshot_id: 45,
}
const path = "/access-logs"

function visible(user: AuthUser) {
  return (
    getVisibleNavigation(
      user,
      (permission) =>
        user.permissions.includes("*") || user.permissions.includes(permission)
    )
      .find((group) => group.section === "系统管理")
      ?.items.map((link) => link.href) ?? []
  )
}

function mount(user: AuthUser | null = admin) {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ user }))
    .mockImplementation(async () => Response.json(firstPage))
  render(
    <AuthProvider>
      <AccessLogsPage />
    </AuthProvider>
  )
  return fetch
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("访问审计日志权限", () => {
  it("只在超级管理员的系统管理菜单加入入口，权限目录不提供授权选项", () => {
    expect(visible(admin)).toContain(path)
    expect(isPageAccessDenied(admin, path)).toBe(false)
    expect(
      NAV_ITEMS.flatMap((group) => group.items.map((link) => link.href))
    ).not.toContain(path)
  })

  it.each([
    { role_code: "admin", permissions: ["system.admin"] },
    {
      role_code: "staff",
      group_ids: [1],
      page_access: { "/admin": "allow", "/access-logs": "allow" } as const,
    },
    { status: "disabled" },
    { permissions: ["product.view"] },
  ])("阻止受限账号打开菜单、直接访问和请求日志 %j", async (overrides) => {
    const user = { ...admin, ...overrides }
    expect(visible(user)).not.toContain(path)
    expect(isPageAccessDenied(user, path)).toBe(true)
    const fetch = mount(user)
    expect(await screen.findByRole("alert")).toHaveTextContent("仅超级管理员")
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("等待身份确认，未登录时不发日志请求", async () => {
    const fetch = mount(null)
    expect(screen.getByRole("status")).toHaveTextContent("正在确认管理权限")
    await screen.findByRole("alert")
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([{ role_code: "admin" }, { status: "disabled" }])(
    "重新确认身份后移除无权查看的内容 %j",
    async (changes) => {
      const fetch = mount()
      await screen.findByText(item.display_name!)
      const signal = fetch.mock.calls[1][1]?.signal
      fetch.mockResolvedValueOnce(
        Response.json({ user: { ...admin, ...changes } })
      )
      await act(async () => {
        window.dispatchEvent(new Event("focus"))
      })
      expect(screen.getByRole("alert")).toHaveTextContent("仅超级管理员")
      expect(screen.queryByText(item.display_name!)).not.toBeInTheDocument()
      expect(signal?.aborted).toBe(true)
    }
  )
})

describe("访问审计日志列表", () => {
  it("按北京时间展示记录，展开查看请求和筛选详情", async () => {
    const actions = userEvent.setup()
    const fetch = mount()
    const table = within(
      await screen.findByRole("table", { name: "访问审计日志列表" })
    )
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/auth/admin/access-logs?page=1&page_size=50",
      expect.objectContaining({ cache: "no-store" })
    )
    expect(table.getByText("2026-12-21 00:09:10")).toBeInTheDocument()
    expect(table.getByText("buyer")).toBeInTheDocument()
    expect(table.getByText(/198\.51\.100\.5/)).toBeInTheDocument()
    expect(table.getByText(/商品信息档案 · 关键词 短靴/)).toBeInTheDocument()
    const details = table.getByRole("button", { name: "查看日志 #41 详情" })
    await actions.click(details)
    expect(table.getByText("GET /products")).toBeInTheDocument()
    expect(table.getByText("12 ms")).toBeInTheDocument()
    expect(table.getByText("1234")).toBeInTheDocument()
    expect(table.getByText("关键词 短靴 · 页码 1")).toBeInTheDocument()
    await actions.click(details)
    expect(table.queryByText("GET /products")).not.toBeInTheDocument()
  })

  it("区分失败的登录尝试和已认证身份，显示飞书回调实际结果", async () => {
    const fetch = mount()
    const anonymous = {
      ...item,
      user_id: null,
      username: null,
      display_name: null,
      outcome: "failed",
    }
    fetch.mockResolvedValueOnce(
      Response.json({
        ...firstPage,
        items: [
          {
            ...anonymous,
            event_type: "login",
            route: "/auth/login",
            details: { attempted_username: "try_login" },
          },
          {
            ...anonymous,
            id: 42,
            event_type: "feishu_login",
            route: "/auth/feishu/callback",
            details: { result: "expired" },
          },
        ],
      })
    )
    await screen.findByText("尝试登录")
    expect(screen.getByText("try_login")).toBeInTheDocument()
    expect(screen.getByText("身份未确认")).toBeInTheDocument()
    expect(screen.getByText("授权已过期")).toBeInTheDocument()
  })

  it("校验日期、组合筛选、沿用翻页范围，刷新和重置重新取最新记录", async () => {
    const actions = userEvent.setup()
    const fetch = mount()
    const params = () =>
      Object.fromEntries(
        new URL(String(fetch.mock.calls.at(-1)?.[0]), "https://example.test")
          .searchParams
      )
    await screen.findByRole("table")
    await actions.type(screen.getByRole("searchbox"), " 198.51.100.5 ")
    await actions.selectOptions(
      screen.getByRole("combobox", { name: "事件类型" }),
      "login"
    )
    await actions.selectOptions(
      screen.getByRole("combobox", { name: "操作结果" }),
      "failed"
    )
    fireEvent.change(screen.getByLabelText("开始日期"), {
      target: { value: "2026-12-21" },
    })
    fireEvent.change(screen.getByLabelText("结束日期"), {
      target: { value: "2026-12-20" },
    })
    const submit = screen.getByRole("button", { name: "查询" })
    await actions.click(submit)
    expect(screen.getByRole("alert")).toHaveTextContent(
      "开始日期不能晚于结束日期"
    )
    expect(fetch).toHaveBeenCalledTimes(2)
    fireEvent.change(screen.getByLabelText("结束日期"), {
      target: { value: "2026-12-22" },
    })
    await actions.click(submit)
    const filters = {
      query: "198.51.100.5",
      event_type: "login",
      outcome: "failed",
      date_start: "2026-12-21",
      date_end: "2026-12-22",
      page: "1",
      page_size: "50",
    }
    expect(params()).toEqual(filters)
    await actions.click(await screen.findByRole("button", { name: "下一页" }))
    expect(params()).toEqual({ ...filters, page: "2", snapshot_id: "45" })
    expect(await screen.findByRole("button", { name: "下一页" })).toBeDisabled()
    await actions.selectOptions(screen.getByLabelText("每页条数"), "20")
    expect(params()).toEqual({ ...filters, page_size: "20", snapshot_id: "45" })
    await actions.click(screen.getByRole("button", { name: "刷新" }))
    expect(params()).toEqual({ ...filters, page_size: "20" })
    await actions.click(screen.getByRole("button", { name: "重置" }))
    expect(params()).toEqual({ page: "1", page_size: "20" })
    expect(screen.getByRole("searchbox")).toHaveValue("")
  })

  it("查询失败可重试，空列表明确提示", async () => {
    const fetch = mount()
    fetch
      .mockResolvedValueOnce(
        Response.json({ detail: "暂时无法读取日志" }, { status: 503 })
      )
      .mockResolvedValueOnce(
        Response.json({ ...firstPage, items: [], total: 0 })
      )
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "暂时无法读取日志"
    )
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    await screen.findByText("没有符合条件的审计日志")
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled()
  })
})
