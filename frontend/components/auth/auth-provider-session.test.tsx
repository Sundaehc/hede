import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

import { AuthProvider, useAuth } from "./auth-provider"
import { requestSessionCheck } from "@/lib/auth-session-events"
import { getPinnedPageTabs, login, unbindAdminUserFeishu } from "@/lib/api"

const employee = { id: 8, display_name: "测试用户", permissions: [] }

function SessionView() {
  const { user, loading } = useAuth()
  return <p>{loading ? "正在验证登录状态" : user ? user.display_name : "请重新登录"}{user?.page_access?.["/inventory"] === "deny" ? " · 经营历程已停用" : ""}</p>
}

function renderSession() {
  render(<AuthProvider><SessionView /></AuthProvider>)
}

function response(status = 200, body: object = { user: employee }) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

test("checks on return or focus without polling a visible idle page", async () => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response(503)).mockResolvedValueOnce(response(401))
  renderSession()
  await act(async () => {})
  expect(screen.getByText(employee.display_name)).toBeVisible()

  await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
  expect(fetch).toHaveBeenCalledTimes(1)

  visibility.mockReturnValue("hidden")
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")) })
  expect(fetch).toHaveBeenCalledTimes(1)
  visibility.mockReturnValue("visible")
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")) })
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(screen.getByText(employee.display_name)).toBeVisible()

  await act(async () => { window.dispatchEvent(new Event("focus")) })
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(screen.getByText("请重新登录")).toBeVisible()
})

test("revalidates the currently signed in account immediately after its Feishu binding is removed", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response())
  renderSession()
  await screen.findByText(employee.display_name)
  act(() => requestSessionCheck(employee.id + 1))
  expect(fetch).toHaveBeenCalledTimes(1)

  fetch.mockResolvedValueOnce(response(200, { bound: false, message: "已解除飞书绑定" }))
    .mockResolvedValueOnce(response(401))
  await act(async () => { await unbindAdminUserFeishu(employee.id) })
  expect(screen.getByText("请重新登录")).toBeVisible()
})

test("refreshes a signed-in account's page access when the user returns to the tab", async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response())
  renderSession()
  await screen.findByText(employee.display_name)
  fetch.mockResolvedValueOnce(response(200, { user: { ...employee, page_access: { "/inventory": "deny" } } }))
  await act(async () => { window.dispatchEvent(new Event("focus")) })
  expect(screen.getByText("测试用户 · 经营历程已停用")).toBeVisible()
})

test("a protected request can trigger a check while a rejected password does not end the current session", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response())
  renderSession()
  await screen.findByText(employee.display_name)
  fetch.mockResolvedValueOnce(response(401))
  await expect(login({ username: "example", password: "invalid" })).rejects.toMatchObject({ status: 401 })
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(screen.getByText(employee.display_name)).toBeVisible()

  fetch.mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(401))
  await act(async () => {
    await expect(getPinnedPageTabs()).rejects.toMatchObject({ status: 401 })
  })
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/auth/me", "/api/auth/login", "/api/auth/me/page-tabs", "/api/auth/me",
  ])
  await waitFor(() => expect(screen.getByText("请重新登录")).toBeVisible())
})
