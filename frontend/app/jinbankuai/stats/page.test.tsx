import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, test, vi } from "vitest"

import { getVisibleNavigation, isPageAccessDenied } from "@/lib/navigation"
import type { AuthUser } from "@/lib/types"
import StatsPage from "./page"

const nodes = "/api/jinbankuai/stats/nodes"
const buyers = "/api/jinbankuai/stats/buyer-selection"
const node = { node_no: "03", node_name: "资料收集", count: 15, task_rows: 17, avg_days: "1.5", max_days: 4, overdue_count: 0 }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

test("the statistics page works for default readers and never requests workflow settings", async () => {
  const user: AuthUser = {
    id: 1, username: "test", display_name: "测试", department_code: "商品部", department_name: "商品部",
    role_code: "staff", role_name: "员工", status: "active", permissions: [],
    page_access: {},
  }
  const items = getVisibleNavigation(user, () => false).flatMap((group) => group.items)
  expect(items.find((item) => item.label === "进板块统计")?.href).toBe("/jinbankuai/stats")
  expect(isPageAccessDenied(user, "/jinbankuai/stats")).toBe(false)
  expect(isPageAccessDenied(user, "/jinbankuai/styles/test")).toBe(false)
  expect(isPageAccessDenied({ ...user, page_access: { "/jinbankuai/stats": "deny" } }, "/jinbankuai/stats")).toBe(true)
  expect(isPageAccessDenied(user, "/jinbankuai/operation-logs")).toBe(true)
  expect(isPageAccessDenied(user, "/jinbankuai/purchase-requests")).toBe(true)
  expect(isPageAccessDenied(user, "/jinbankuai/flow-settings")).toBe(true)
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === nodes) return Response.json({ data: [node] })
    if (url === buyers) return Response.json({ data: [{
      buyer: "李晴", submitted: 8, passed_1: 6, passed_2: 5, ordered: 3, order_rate: 0.375,
    }] })
    throw new Error("unexpected request")
  })
  render(<StatsPage />)
  expect(screen.getByRole("heading", { name: "进板块统计" })).toBeVisible()
  const flow = within(await screen.findByRole("table", { name: "流程节点统计" }))
  expect(flow.getByRole("rowheader", { name: "资料收集" })).toBeVisible()
  expect(flow.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["15", "17", "1.5", "4"])
  const selection = within(await screen.findByRole("table", { name: "买手选款转化" }))
  expect(selection.getByText("李晴")).toBeVisible()
  expect(selection.getByText("37.5%")).toBeVisible()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([nodes, buyers])
})

test("a failed request can be retried without losing the other table", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ data: [node] }))
    .mockResolvedValueOnce(Response.json({ detail: "当前账号没有进板块访问权限" }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ data: [] }))
  render(<StatsPage />)
  expect(await screen.findByRole("alert")).toHaveTextContent("当前账号没有进板块访问权限")
  expect(screen.getByText("资料收集")).toBeVisible()
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }))
  expect(await screen.findByText("暂无买手选款转化数据")).toBeVisible()
  expect(screen.getByText("资料收集")).toBeVisible()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([nodes, buyers, buyers])
})

test("refresh reloads both statistics and distinguishes missing durations from zero", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ data: [] }))
  render(<StatsPage />)
  await screen.findByText("暂无流程节点统计数据")
  fetchMock.mockResolvedValueOnce(Response.json({ data: [{ ...node, avg_days: null, max_days: 0 }] }))
  await userEvent.click(screen.getByRole("button", { name: "刷新" }))
  const flow = within(await screen.findByRole("table", { name: "流程节点统计" }))
  expect(flow.getByText("—")).toBeVisible()
  expect(flow.getByText("0")).toBeVisible()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([nodes, buyers, nodes, buyers])
})
