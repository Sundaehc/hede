import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SidebarNav } from "@/components/sidebar-nav"

const { mockAuth } = vi.hoisted(() => ({
  mockAuth: {
    user: { role_code: "super_admin", department_code: "开发部" },
    hasPermission: vi.fn<(permission: string) => boolean>(),
    logout: vi.fn(),
  },
}))

vi.mock("next/navigation", () => ({
  usePathname: () => "/size-groups",
}))

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => mockAuth,
}))

vi.mock("@/components/theme-toggle", () => ({
  ThemeToggle: () => null,
}))

describe("SidebarNav management groups", () => {
  beforeEach(() => {
    mockAuth.user = { role_code: "super_admin", department_code: "开发部" }
    mockAuth.hasPermission.mockReturnValue(true)
  })

  afterEach(cleanup)

  it("uses a distinct icon for each visible 进 shortcut", () => {
    render(<SidebarNav />)

    const group = screen.getByRole("heading", { name: /^进$/ }).parentElement!
    const links = within(group).getAllByRole("link")
    const icons = links.map((link) => {
      const icon = link.querySelector("svg")
      expect(icon).toBeInTheDocument()
      return icon!.innerHTML
    })
    expect(new Set(icons).size).toBe(links.length)
  })

  it("hides stocking requests and purchase demand from the 进 sidebar", () => {
    render(<SidebarNav />)

    const group = screen.getByRole("heading", { name: /^进$/ }).parentElement!
    expect(within(group).getByRole("link", { name: "商品进度" })).toBeInTheDocument()
    expect(within(group).queryByRole("link", { name: "运营备货申请" })).not.toBeInTheDocument()
    expect(within(group).queryByRole("link", { name: "采购需求" })).not.toBeInTheDocument()
  })

  it("places stock warnings and replenishment in the dedicated 存 group", () => {
    render(<SidebarNav />)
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
      ["预警待办", "/stock-alerts/tasks"],
    ])
  })

  it("places product settings in other management and keeps system entries separate", () => {
    render(<SidebarNav />)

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
    render(<SidebarNav />)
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

    render(<SidebarNav />)

    expect(screen.queryByRole("heading", { name: "其他管理" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "尺码组管理" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "颜色管理" })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "辅助属性管理" })).not.toBeInTheDocument()
  })
})
