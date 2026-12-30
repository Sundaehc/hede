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
  brand_labels: {
    supplier_brand_5e9a195c253d: "Lee Cooper",
    supplier_brand_new: "新增品牌",
    eblan: "伊伴男鞋",
    all: "全部品牌",
  },
  total: 51,
  daily_counts: [
    { date: "2026-12-26", count: 10 },
    { date: "2026-12-27", count: 12 },
    { date: "2026-12-28", count: 0 },
    { date: "2026-12-29", count: 4 },
    { date: "2026-12-30", count: 10 },
    { date: "2026-12-31", count: 6 },
    { date: "2027-01-01", count: 9 },
  ],
  storage_bytes: 1572864,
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
  it("按北京时间跨年选择七天，支持全部历史、快速恢复、跨天刷新", async () => {
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-12-31T16:00:00Z"))
    const fetch = mount()
    const params = () =>
      Object.fromEntries(
        new URL(String(fetch.mock.calls.at(-1)?.[0]), "https://example.test")
          .searchParams
      )
    await screen.findByRole("table")
    const recent = {
      date_start: "2026-12-26",
      date_end: "2027-01-01",
      page: "1",
      page_size: "50",
    }
    expect(params()).toEqual(recent)
    expect(screen.getByLabelText("开始日期")).toHaveValue(recent.date_start)
    expect(screen.getByLabelText("结束日期")).toHaveValue(recent.date_end)
    fireEvent.click(screen.getByRole("button", { name: "全部日期" }))
    await screen.findByRole("table")
    expect(params()).toEqual({ all_dates: "true", page: "1", page_size: "50" })
    expect(screen.getByLabelText("开始日期")).toHaveValue("")
    fireEvent.click(screen.getByRole("button", { name: "近 7 天" }))
    await screen.findByRole("table")
    expect(params()).toEqual(recent)
    now.mockReturnValue(Date.parse("2027-01-01T16:00:01Z"))
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await screen.findByRole("table")
    expect(params()).toEqual({
      ...recent,
      date_start: "2026-12-27",
      date_end: "2027-01-02",
    })
    expect(screen.getByLabelText("结束日期")).toHaveValue("2027-01-02")
  })

  it("展开全系统每日统计，翻页复用总数、容量和品牌，刷新后更新统计", async () => {
    const fetch = mount()
    const growth = await screen.findByLabelText("日志增长统计")
    expect(growth).toHaveTextContent("今日新增 9 条")
    expect(growth).toHaveTextContent("近 7 天 51 条")
    expect(growth).toHaveTextContent("1.5 MiB")
    fireEvent.click(screen.getByText("全系统日志"))
    expect(growth).toHaveAttribute("open")
    expect(within(growth).getByText("12-28")).toBeVisible()
    expect(within(growth).getByText("0 条")).toBeVisible()
    fetch.mockResolvedValueOnce(
      Response.json({
        items: [
          {
            ...item,
            id: 1,
            details: { filters: { brand: "supplier_brand_new" } },
          },
        ],
        snapshot_id: 45,
        page: 2,
        page_size: 50,
      })
    )
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await screen.findByText("商品信息档案 · 品牌 新增品牌")
    expect(screen.getByText("共 51 条")).toBeVisible()
    expect(screen.getByLabelText("日志增长统计")).toHaveAttribute("open")
    expect(screen.getByLabelText("日志增长统计")).toHaveTextContent("1.5 MiB")
    expect(String(fetch.mock.calls.at(-1)?.[0])).not.toContain("brand_labels")
    fetch.mockResolvedValueOnce(
      Response.json({ ...firstPage, total: 52, storage_bytes: null })
    )
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await screen.findByText("共 52 条")
    expect(screen.getByLabelText("日志增长统计")).toHaveTextContent("暂不可用")
  })

  it("后台任务失败时展示中文任务状态和接口返回码", async () => {
    const fetch = mount()
    fetch.mockResolvedValueOnce(
      Response.json({
        ...firstPage,
        items: [
          {
            ...item,
            route: "/inventory/import-purchase/tasks/{task_id}",
            outcome: "failed",
            event_type: "view",
            details: { task_status: "failed" },
          },
        ],
      })
    )
    const table = within(await screen.findByRole("table"))
    expect(table.getByText("采购单导入 · 任务状态 失败")).toBeVisible()
    fireEvent.click(table.getByRole("button", { name: "查看日志 #41 详情" }))
    expect(table.getByText("200")).toBeVisible()
    expect(table.queryByText("failed")).not.toBeInTheDocument()
  })

  it("商品信息档案的列表与详情显示品牌名称和全部品牌，保留原始搜索词", async () => {
    const fetch = mount()
    const code = "supplier_brand_5e9a195c253d"
    fetch.mockResolvedValueOnce(
      Response.json({
        ...firstPage,
        items: [
          {
            ...item,
            details: { filters: { brand: code, query: "LCQBCA7271002" } },
          },
          { ...item, id: 42, details: { filters: { brand: "all" } } },
          {
            ...item,
            id: 43,
            details: { filters: { brand: "eblan", query: "all" } },
          },
        ],
      })
    )
    const table = within(await screen.findByRole("table"))
    expect(
      table.getByText("商品信息档案 · 品牌 Lee Cooper · 关键词 LCQBCA7271002")
    ).toBeInTheDocument()
    expect(table.getByText("商品信息档案 · 全部品牌")).toBeInTheDocument()
    expect(
      table.getByText("商品信息档案 · 品牌 伊伴 · 关键词 all")
    ).toBeInTheDocument()
    fireEvent.click(table.getByRole("button", { name: "查看日志 #41 详情" }))
    expect(
      table.getByText("品牌 Lee Cooper · 关键词 LCQBCA7271002")
    ).toBeInTheDocument()
    expect(
      table.queryByText(/supplier_brand_|品牌 all/)
    ).not.toBeInTheDocument()
  })

  it("识别供应商搜索和多选筛选中的品牌，未匹配的内部编码不冒充其他品牌", async () => {
    const fetch = mount()
    fetch.mockResolvedValueOnce(
      Response.json({
        ...firstPage,
        items: [
          {
            ...item,
            event_type: "supplier_search",
            route: "/auth/me/activity",
            details: { brand: "supplier_brand_new", query: "eblan" },
          },
          {
            ...item,
            id: 42,
            route: "/inventory",
            details: { filters: { brands: ["eblan", "supplier_brand_new"] } },
          },
          {
            ...item,
            id: 43,
            details: {
              filters: {
                columns: {
                  brand: ["supplier_brand_missing", "已记录的品牌名"],
                },
              },
            },
          },
        ],
      })
    )
    const table = within(await screen.findByRole("table"))
    expect(
      table.getByText("应付款明细账本 · 品牌 新增品牌 · 关键词 eblan")
    ).toBeInTheDocument()
    expect(table.getByText(/品牌 伊伴男鞋、新增品牌/)).toBeInTheDocument()
    expect(
      table.getByText(/列筛选 品牌 未识别品牌、已记录的品牌名/)
    ).toBeInTheDocument()
    fireEvent.click(table.getByRole("button", { name: "查看日志 #41 详情" }))
    expect(table.getByText("新增品牌")).toBeInTheDocument()
    expect(table.queryByText(/supplier_brand_/)).not.toBeInTheDocument()
  })

  it("按北京时间展示记录，展开查看请求和筛选详情", async () => {
    const actions = userEvent.setup()
    const fetch = mount()
    const table = within(
      await screen.findByRole("table", { name: "访问审计日志列表" })
    )
    expect(fetch).toHaveBeenLastCalledWith(
      expect.stringMatching(
        /^\/api\/auth\/admin\/access-logs\?date_start=\d{4}-\d{2}-\d{2}&date_end=\d{4}-\d{2}-\d{2}&page=1&page_size=50$/
      ),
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
    const defaults = params()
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
    expect(params()).toEqual({
      ...filters,
      page: "2",
      snapshot_id: "45",
      include_summary: "false",
    })
    expect(await screen.findByRole("button", { name: "下一页" })).toBeDisabled()
    await actions.selectOptions(screen.getByLabelText("每页条数"), "20")
    expect(params()).toEqual({
      ...filters,
      page_size: "20",
      snapshot_id: "45",
      include_summary: "false",
    })
    await actions.click(screen.getByRole("button", { name: "刷新" }))
    expect(params()).toEqual({ ...filters, page_size: "20" })
    await actions.click(screen.getByRole("button", { name: "重置" }))
    expect(params()).toEqual({ ...defaults, page_size: "20" })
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
