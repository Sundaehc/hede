import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { AppShell } from "@/components/auth/app-shell"
import type { AuthUser } from "@/lib/types"

const { navigation, auth } = vi.hoisted(() => ({
  navigation: { pathname: "/inventory", replace: vi.fn() },
  auth: { loading: false, logout: vi.fn(), user: { id: 1 } as Pick<AuthUser, "id" | "page_access" | "feishu_binding"> | null },
}))

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ replace: navigation.replace }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/components/auth/auth-provider", () => ({ useAuth: () => auth }))
vi.mock("@/components/sidebar-nav", () => ({ SidebarNav: () => <nav>侧边栏</nav> }))
vi.mock("@/components/auth/page-tabs", () => ({ PageTabs: () => <nav aria-label="页面标签">顶部标签</nav> }))
vi.mock("@/lib/session-query-state", () => ({ SessionQueryProvider: ({ children }: { children: React.ReactNode }) => children }))
vi.mock("@/lib/session-scroll-restoration", () => ({
  SessionScrollRestoration: ({ pathname, userId, children }: { pathname: string; userId: number; children: React.ReactNode }) => <div data-testid="scroll-scope" data-pathname={pathname} data-user-id={userId}>{children}</div>,
}))

beforeEach(() => {
  navigation.pathname = "/inventory"
  navigation.replace.mockReset()
  auth.loading = false
  auth.logout.mockReset().mockResolvedValue(undefined)
  auth.user = { id: 1 }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test("reports each visible page once including cached returns, without sending identity or query strings", () => {
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal("fetch", send)
  const renderPage = () => <AppShell><p>工作台</p></AppShell>
  const view = render(renderPage())
  view.rerender(renderPage())
  navigation.pathname = "/suppliers/31/ledger"
  view.rerender(renderPage())
  navigation.pathname = "/inventory"
  view.rerender(renderPage())
  auth.user = { id: 1, page_access: { "/purchase-orders": "deny" } }
  navigation.pathname = "/purchase-orders/41"
  view.rerender(renderPage())
  navigation.pathname = "/login"
  auth.user = null
  view.rerender(renderPage())
  expect(send.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)])).toEqual(
    ["/inventory", "/suppliers/31/ledger", "/inventory"].map(page_path =>
      ["/api/auth/me/activity", { event: "page_view", page_path }]
    )
  )
})

test("applies scroll restoration to every authenticated page using its route and user", () => {
  const view = render(<AppShell><p>单据列表</p></AppShell>)
  expect(screen.getByTestId("scroll-scope")).toHaveAttribute("data-pathname", "/inventory")
  expect(screen.getByTestId("scroll-scope")).toHaveAttribute("data-user-id", "1")
  expect(screen.getByRole("navigation", { name: "页面标签" })).toBeInTheDocument()
  navigation.pathname = "/products"
  view.rerender(<AppShell><p>商品列表</p></AppShell>)
  expect(screen.getByTestId("scroll-scope")).toHaveAttribute("data-pathname", "/products")
  expect(screen.getByText("商品列表")).toBeInTheDocument()
  auth.user = { id: 2 }
  view.rerender(<AppShell><p>新用户列表</p></AppShell>)
  expect(screen.getByTestId("scroll-scope")).toHaveAttribute("data-user-id", "2")
})

test("does not apply cached page positions to the login screen", () => {
  navigation.pathname = "/login"
  auth.user = null
  render(<AppShell><p>登录</p></AppShell>)
  expect(screen.queryByTestId("scroll-scope")).not.toBeInTheDocument()
  expect(screen.queryByRole("navigation", { name: "页面标签" })).not.toBeInTheDocument()
  expect(screen.getByText("登录")).toBeInTheDocument()
})

test("blocks a direct link to a purchase order when the account page is disabled", () => {
  navigation.pathname = "/purchase-orders/41"
  auth.user = { id: 1, page_access: { "/purchase-orders": "deny" } }
  render(<AppShell><p>采购单资料</p></AppShell>)
  expect(screen.getByRole("status")).toHaveTextContent("没有此页面的访问权限")
  expect(screen.queryByText("采购单资料")).not.toBeInTheDocument()
})

test("keeps protected content unmounted until Feishu binding is complete", async () => {
  const actor = userEvent.setup()
  auth.user = { id: 1, feishu_binding: { origin: window.location.origin, allowed: true } }
  const view = render(<AppShell><p>单据列表</p></AppShell>)
  expect(screen.getByRole("dialog", { name: "绑定飞书后使用中台" })).toBeVisible()
  expect(screen.getByRole("button", { name: "绑定飞书" })).toBeVisible()
  expect(screen.queryByLabelText("登录中台时使用的密码")).not.toBeInTheDocument()
  expect(screen.queryByText("单据列表")).not.toBeInTheDocument()
  await actor.keyboard("{Escape}")
  expect(screen.getByRole("dialog")).toBeVisible()
  await actor.click(screen.getByRole("button", { name: "退出登录" }))
  expect(auth.logout).toHaveBeenCalledOnce()

  auth.user = { id: 1 }
  view.rerender(<AppShell><p>单据列表</p></AppShell>)
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(screen.getByText("单据列表")).toBeVisible()
})

test("directs unbound users on a different origin to the configured login URL", () => {
  auth.user = { id: 1, feishu_binding: { origin: "https://platform.example", allowed: true } }
  render(<AppShell><p>单据列表</p></AppShell>)

  expect(screen.getByRole("link", { name: "打开中台授权网址" })).toHaveAttribute("href", "https://platform.example/login")
  expect(screen.queryByLabelText("登录中台时使用的密码")).not.toBeInTheDocument()
  expect(screen.queryByText("单据列表")).not.toBeInTheDocument()
})
