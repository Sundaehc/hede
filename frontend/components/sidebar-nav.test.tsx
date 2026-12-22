import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { MobileNavigation, SidebarNav } from "@/components/sidebar-nav"

const { mockAuth, navigation } = vi.hoisted(() => ({
  navigation: { pathname: "/size-groups" },
  mockAuth: {
    user: { role_code: "super_admin", department_code: "开发部" } as { id?: number; role_code: string; department_code: string },
    hasPermission: vi.fn<(permission: string) => boolean>(),
    logout: vi.fn(),
  },
}))

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}))

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => mockAuth,
}))

vi.mock("@/components/theme-toggle", () => ({
  ThemeToggle: () => null,
}))

describe("SidebarNav management groups", () => {
  beforeEach(() => {
    localStorage.clear()
    navigation.pathname = "/size-groups"
    mockAuth.user = { role_code: "super_admin", department_code: "开发部" }
    mockAuth.hasPermission.mockReturnValue(true)
  })

  afterEach(cleanup)

  function showAllSections() {
    render(<SidebarNav />)
    fireEvent.click(screen.getByRole("button", { name: "展开全部" }))
  }

  it("opens the current section, follows detail routes and remembers manual expansion", () => {
    const view = render(<SidebarNav />)
    const section = (name: string) => screen.getByRole("button", { name })
    expect(section("其他管理")).toHaveAttribute("aria-expanded", "true")
    expect(section("存")).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(section("存"))
    expect(screen.getByRole("link", { name: "补货建议" })).toBeVisible()
    view.unmount()
    navigation.pathname = "/jinbankuai/styles/shoe-1"
    const next = render(<SidebarNav />)
    expect(section("存")).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByRole("link", { name: "商品进度" })).toHaveAttribute("aria-current", "page")
    fireEvent.click(section("展开全部"))
    expect(screen.getByRole("link", { name: "定时任务" })).toBeVisible()
    fireEvent.click(section("收起全部"))
    expect(within(screen.getByRole("navigation")).queryAllByRole("link")).toHaveLength(0)
    navigation.pathname = "/purchase-orders/41"
    next.rerender(<SidebarNav />)
    expect(screen.getByRole("link", { name: "采购单管理" })).toHaveAttribute("aria-current", "page")
  })

  it("searches only visible entries, supports keyboard selection and restores groups on clear", () => {
    mockAuth.user = { role_code: "staff", department_code: "商品部" }
    mockAuth.hasPermission.mockImplementation((p) => p === "product.view" || p === "jinbankuai.view")
    render(<SidebarNav />)
    const input = screen.getByRole("textbox", { name: "搜索菜单" })
    for (const hidden of ["系统管理", "用户管理", "采购需求"]) {
      fireEvent.change(input, { target: { value: hidden } })
      expect(screen.getByText("没有匹配的菜单")).toBeVisible()
    }
    fireEvent.change(input, { target: { value: "备货申请" } })
    expect(screen.getByRole("link", { name: "运营备货申请" })).toHaveAttribute("href", "/jinbankuai/stocking-requests")
    fireEvent.change(input, { target: { value: " 进 qc " } })
    const link = screen.getByRole("link", { name: "登记QC" })
    const visit = vi.fn((event: Event) => event.preventDefault())
    link.addEventListener("click", visit)
    fireEvent.keyDown(input, { key: "Enter", isComposing: true })
    expect(visit).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: "Enter" })
    expect(visit).toHaveBeenCalledOnce()
    expect(input).toHaveValue("")
    expect(screen.getByRole("button", { name: "进" })).toHaveAttribute("aria-expanded", "false")
    expect(screen.getByRole("link", { name: "尺码组管理" })).toHaveAttribute("aria-current", "page")
  })

  it("opens section links from the compact sidebar and preserves its width on reload", async () => {
    const view = render(<SidebarNav />)
    fireEvent.click(screen.getByRole("button", { name: "收起侧栏" }))
    expect(screen.getByRole("complementary")).toHaveAttribute("data-compact", "true")
    view.unmount()
    render(<SidebarNav />)
    fireEvent.click(screen.getByRole("button", { name: "进" }))
    const menu = within(screen.getByRole("dialog", { name: "进" }))
    expect(menu.getByRole("link", { name: "买手提报" })).toHaveAttribute("href", "/jinbankuai/buyer-submissions")
    expect(menu.getByRole("link", { name: "运营备货申请" })).toHaveAttribute("href", "/jinbankuai/stocking-requests")
    expect(menu.getByRole("link", { name: "采购需求" })).toHaveAttribute("href", "/jinbankuai/purchase-requests")
    await userEvent.setup().keyboard("{Escape}")
    fireEvent.click(screen.getByRole("button", { name: "展开侧栏" }))
    expect(screen.getByRole("complementary")).toHaveAttribute("data-compact", "false")
  })

  it("keeps compact mode and expanded sections separate for each account", () => {
    mockAuth.user.id = 1
    const first = render(<SidebarNav key={1} />)
    fireEvent.click(screen.getByRole("button", { name: "展开全部" }))
    fireEvent.click(screen.getByRole("button", { name: "收起侧栏" }))
    mockAuth.user.id = 2
    first.rerender(<SidebarNav key={2} />)
    expect(screen.getByRole("complementary")).toHaveAttribute("data-compact", "false")
    expect(screen.getByRole("button", { name: "进" })).toHaveAttribute("aria-expanded", "false")
    expect(screen.getByRole("button", { name: "其他管理" })).toHaveAttribute("aria-expanded", "true")
  })

  it("clears the search and reopens the current group when switching workspace tabs", () => {
    const view = render(<SidebarNav />)
    fireEvent.click(screen.getByRole("button", { name: "其他管理" }))
    const input = screen.getByRole("textbox", { name: "搜索菜单" })
    fireEvent.change(input, { target: { value: "采购" } })
    navigation.pathname = "/jinbankuai/buyer-submissions"
    view.rerender(<SidebarNav />)
    expect(input).toHaveValue("")
    expect(screen.getByRole("link", { name: "买手提报" })).toHaveAttribute("aria-current", "page")
    navigation.pathname = "/size-groups"
    view.rerender(<SidebarNav />)
    expect(screen.getByRole("link", { name: "尺码组管理" })).toHaveAttribute("aria-current", "page")
  })

  it("clears mobile search on Escape before dismissing the drawer", async () => {
    render(<MobileNavigation />)
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "打开主菜单" }))
    const input = screen.getByRole("textbox", { name: "搜索菜单" })
    await user.type(input, "买手")
    expect(screen.getByRole("link", { name: "买手提报" })).toBeVisible()
    await user.keyboard("{Escape}")
    expect(input).toHaveValue("")
    expect(screen.getByRole("dialog")).toBeVisible()
    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("releases the mobile dialog when the desktop sidebar takes over", async () => {
    const desktop = Object.assign(new EventTarget(), { matches: false })
    vi.stubGlobal("matchMedia", () => desktop)
    try {
      render(<><SidebarNav /><MobileNavigation /></>)
      expect(screen.getByRole("complementary")).toHaveClass("hidden", "md:flex")
      await userEvent.setup().click(screen.getByRole("button", { name: "打开主菜单" }))
      expect(screen.getByRole("dialog")).toBeInTheDocument()
      act(() => {
        desktop.matches = true
        desktop.dispatchEvent(new Event("change"))
      })
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      expect(screen.getByRole("navigation", { name: "功能导航" })).toBeVisible()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("uses the same permissions in the mobile menu and dismisses it on selection", async () => {
    mockAuth.user = { role_code: "staff", department_code: "商品部" }
    mockAuth.hasPermission.mockImplementation((permission) => permission === "product.view")
    const user = userEvent.setup()
    render(<MobileNavigation />)
    const trigger = screen.getByRole("button", { name: "打开主菜单" })
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    await user.click(trigger)
    const menu = within(screen.getByRole("dialog", { name: "主菜单" }))
    await user.click(menu.getByRole("button", { name: "进" }))
    expect(menu.getByRole("link", { name: "商品进度" })).toHaveAttribute("href", "/jinbankuai/styles")
    expect(menu.getByRole("link", { name: "运营备货申请" })).toBeVisible()
    expect(menu.queryByRole("link", { name: "采购需求" })).not.toBeInTheDocument()
    expect(menu.queryByRole("link", { name: "流程设置" })).not.toBeInTheDocument()
    await user.click(menu.getByRole("button", { name: "其他管理" }))
    expect(menu.queryByRole("button", { name: "系统管理" })).not.toBeInTheDocument()
    expect(menu.getByRole("link", { name: "个人设置" })).toHaveAttribute("href", "/account-settings")
    const link = menu.getByRole("link", { name: "颜色管理" })
    expect(link).toHaveAttribute("href", "/color-barcodes")
    link.addEventListener("click", (event) => event.preventDefault())
    fireEvent.click(link)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    await user.click(trigger)
    await user.click(screen.getByRole("button", { name: "关闭主菜单" }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("shows 进 by default without a role grant and respects individual denials", () => {
    const visitor = { role_code: "custom", department_code: "客服部", page_access: { "/jinbankuai/pricing": "deny" } }
    mockAuth.user = visitor
    mockAuth.hasPermission.mockReturnValue(false)
    render(<SidebarNav />)
    const group = within(screen.getByRole("heading", { name: /^进$/ }).parentElement!)
    for (const name of ["商品进度", "我的待办", "买手提报", "待选款", "运营备货申请", "进板块统计"]) {
      expect(group.getByRole("link", { name })).toBeVisible()
    }
    for (const name of ["定价", "采购需求", "流程设置", "操作日志"]) {
      expect(group.queryByRole("link", { name })).not.toBeInTheDocument()
    }
  })

  it("uses a distinct icon for each visible 进 shortcut", () => {
    showAllSections()

    const group = screen.getByRole("heading", { name: /^进$/ }).parentElement!
    const links = within(group).getAllByRole("link")
    const icons = links.map((link) => {
      const icon = link.querySelector("svg")
      expect(icon).toBeInTheDocument()
      return icon!.innerHTML
    })
    expect(new Set(icons).size).toBe(links.length)
  })

  it("shows both 进 request pages to authorized users", () => {
    showAllSections()
    const group = within(screen.getByRole("heading", { name: /^进$/ }).parentElement!)
    expect(group.getByRole("link", { name: "运营备货申请" })).toHaveAttribute("href", "/jinbankuai/stocking-requests")
    expect(group.getByRole("link", { name: "采购需求" })).toHaveAttribute("href", "/jinbankuai/purchase-requests")
  })

  it("respects individual page grants and denials for 进 requests", () => {
    const user = { role_code: "custom", department_code: "商品部", page_access: {
      "/jinbankuai/stocking-requests": "deny", "/jinbankuai/purchase-requests": "allow",
    } }
    mockAuth.user = user
    mockAuth.hasPermission.mockReturnValue(false)
    navigation.pathname = "/jinbankuai/purchase-requests/view"
    render(<SidebarNav />)
    expect(screen.queryByRole("link", { name: "运营备货申请" })).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: "采购需求" })).toHaveAttribute("aria-current", "page")
  })

  it("uses the replenishment page permission for the brand rules entry", () => {
    mockAuth.user = Object.assign({ role_code: "custom", department_code: "商品部" }, {
      page_access: { "/stock-alerts/replenishment": "deny" },
    })
    showAllSections()
    expect(screen.queryByRole("link", { name: "补货建议" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "规则管理" })).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: "库存经营总览" })).toBeVisible()
  })

  it("places stock warnings and replenishment in the dedicated 存 group", () => {
    showAllSections()
    const incomingGroup = screen.getByRole("heading", { name: /^进$/ }).parentElement!
    const group = screen.getByRole("heading", { name: /^存$/ }).parentElement!
    expect(group.previousElementSibling).toBe(incomingGroup)
    expect(within(group).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["库存经营总览", "/stock-alerts/overview"],
      ["季度新品分析", "/stock-alerts/seasonal-analysis"],
      ["新品提前备货分析", "/stock-alerts/new-product-stocking"],
      ["新品零动销预警", "/stock-alerts/new-products"],
      ["低售罄、滞销预警", "/stock-alerts/slow-sales"],
      ["补货建议", "/stock-alerts/replenishment"],
      ["规则管理", "/stock-alerts/brand-rules"],
      ["预警待办", "/stock-alerts/tasks"],
    ])
  })

  it("places product settings in other management and keeps system entries separate", () => {
    showAllSections()

    const otherGroup = screen.getByRole("heading", { name: "其他管理" }).parentElement!
    const systemGroup = screen.getByRole("heading", { name: "系统管理" }).parentElement!

    expect(
      within(otherGroup).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])
    ).toEqual([
      ["尺码组管理", "/size-groups"],
      ["颜色管理", "/color-barcodes"],
      ["辅助属性管理", "/auxiliary-attributes"],
      ["商品标签", "/product-tags"],
    ])
    expect(
      within(systemGroup).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])
    ).toEqual([
      ["用户管理", "/admin"],
      ["定时任务", "/scheduled-tasks"],
    ])
  })

  it("keeps product department access without showing an empty system group", () => {
    mockAuth.user = { role_code: "staff", department_code: "商品部" }
    mockAuth.hasPermission.mockImplementation((permission) => permission === "product.view")

    render(<SidebarNav />)

    const otherGroup = screen.getByRole("heading", { name: "其他管理" }).parentElement!
    expect(within(otherGroup).getAllByRole("link")).toHaveLength(3)
    expect(screen.queryByRole("heading", { name: "系统管理" })).not.toBeInTheDocument()
  })

  it.each([false, true])("shows business history for product staff only with the dedicated permission (%s)", (granted) => {
    mockAuth.user = { role_code: "staff", department_code: "商品部" }
    mockAuth.hasPermission.mockImplementation((permission) =>
      permission === "inventory.view" || (granted && permission === "inventory.history_readonly"),
    )

    render(<SidebarNav />)
    expect(screen.getByRole("button", { name: "进销存管理" })).toHaveAttribute("aria-expanded", "true")

    const history = screen.queryByRole("link", { name: "经营历程" })
    if (granted) expect(history).toHaveAttribute("href", "/inventory")
    else expect(history).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "商品进货明细" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "商品销售明细" })).not.toBeInTheDocument()
  })

  it("shows finance all business pages while keeping system management hidden", () => {
    mockAuth.user = { role_code: "finance_user", department_code: "财务部" }
    const permissions = new Set([
      "product.view", "product.edit", "product.manage", "product.import", "product.export", "product.price_export",
      "fine_table.view", "fine_table.export", "inventory.view", "inventory.manage", "inventory.export",
      "purchase.view", "purchase.manage", "purchase.import", "purchase.export", "supplier.create", "supplier.manage",
    ])
    mockAuth.hasPermission.mockImplementation((permission) => permissions.has(permission))
    showAllSections()
    for (const label of ["商品信息档案", "商品精细表", "商品货品表", "工厂渠道看板", "采购单管理", "采购明细",
      "经营历程", "商品进货明细", "商品销售明细", "供应商管理", "品牌管理", "仓库管理", "一般客户", "科目管理",
      "尺码组管理", "颜色管理", "辅助属性管理", "商品标签"]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument()
    }
    expect(screen.queryByRole("heading", { name: "系统管理" })).not.toBeInTheDocument()
    for (const label of ["用户管理", "定时任务", "MCP 令牌管理"]) {
      expect(screen.queryByRole("link", { name: label })).not.toBeInTheDocument()
    }
  })

  it("hides other management when the department cannot access its entries", () => {
    mockAuth.user = { role_code: "staff", department_code: "运营部" }
    mockAuth.hasPermission.mockImplementation((permission) => permission === "product.view")

    showAllSections()

    expect(screen.queryByRole("heading", { name: "其他管理" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "尺码组管理" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "颜色管理" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "辅助属性管理" })).not.toBeInTheDocument()
  })
})
