import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  createDetail,
  deleteProduct,
  getInventoryTemplateTask,
  getPurchaseImportTask,
  importProducts,
  listInventorySelectionIds,
  listProductSelectionIds,
  previewInventoryTemplate,
  previewPurchaseInventory,
  replaceDetailsFromExcel,
  resolveMissingImportTask,
  submitPurchaseImportTask,
  updateInventoryRecord,
  updateProduct,
  updateSizeGroup,
  getReplenishment,
  getBrandRules,
  saveBrandRules,
  saveReplenishmentRule,
  createOverviewTasks,
  createStockAlertTasks,
  updateStockAlertTasks,
} from "@/lib/api"
import { publishBusinessDataChange } from "@/lib/business-data-sync"

vi.mock("@/lib/business-data-sync", async () => ({
  ...(await vi.importActual<typeof import("@/lib/business-data-sync")>(
    "@/lib/business-data-sync"
  )),
  publishBusinessDataChange: vi.fn(),
  // Keep the real route classifier, observing only the transport output.
}))

let messages: unknown[]
beforeEach(() => {
  messages = []
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      postMessage(value: unknown) {
        messages.push(value)
      }
      close() {}
    }
  )
  vi.spyOn(global, "fetch").mockImplementation(
    async () =>
      new Response(JSON.stringify({ item: { id: 1 }, items: [], total: 0 }))
  )
  vi.mocked(publishBusinessDataChange).mockClear()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("batch alert assignment and processing send one request per batch and notify task consumers", async () => {
  const assignment = {
    brand: "cbanner_mens",
    kind: "zero" as const,
    product_ids: [11, 12],
    assignee_id: 2,
    due_date: "2026-11-30",
    measures: "核查上架",
  }
  const overviewAssignment = {
    brand: assignment.brand,
    items: [
      { product_id: 11, kind: "zero" as const, signature: "a".repeat(64) },
      { product_id: 11, kind: "clearance" as const, signature: "b".repeat(64) },
    ],
    assignee_id: assignment.assignee_id,
    due_date: assignment.due_date,
    measures: assignment.measures,
  }
  const processing = {
    items: [
      { id: 1, version: 2 },
      { id: 2, version: 3 },
    ],
    changes: { status: "processing" as const },
  }
  await createStockAlertTasks(assignment)
  await updateStockAlertTasks(processing)
  await createOverviewTasks(overviewAssignment)
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
    "/api/stock-alerts/tasks/batch-create",
    "/api/stock-alerts/tasks/batch-update",
    "/api/stock-alerts/tasks/batch-from-overview",
  ])
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual(
    assignment
  )
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body))).toEqual(
    processing
  )
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body))).toEqual(
    overviewAssignment
  )
  expect(messages).toEqual([
    expect.objectContaining({ resources: ["stock-alert-tasks"] }),
    expect.objectContaining({ resources: ["stock-alert-tasks"] }),
    expect.objectContaining({ resources: ["stock-alert-tasks"] }),
  ])
})

test("reading a brand rule bypasses HTTP caching and saving invalidates stock recommendations", async () => {
  await getBrandRules("smiley")
  expect(messages).toHaveLength(0)
  const [url, options] = vi.mocked(fetch).mock.calls[0]
  expect(String(url)).toContain("/replenishment/brand-rules?brand=smiley")
  expect(options?.cache).toBe("no-store")
  const payload = { brand: "smiley", version: 3, values: { hot_sales: 550 } }
  await saveBrandRules(payload)
  const request = vi.mocked(fetch).mock.calls[1][1]
  expect(request?.method).toBe("PUT")
  expect(JSON.parse(String(request?.body))).toEqual(payload)
  expect(messages).toEqual([expect.objectContaining({ resources: ["stock-alert-rules"] })])
})

test("supplier rules notify other tabs, and replenishment queries preserve filters and avoid HTTP caching", async () => {
  const payload = {
    brand: "cbanner_mens",
    supplier: "工厂甲",
    lead_days: 10,
    min_order_qty: 100,
    cover_days: 14,
    size_ratios: { 女鞋: { "35": 1, "36": 2 } },
    version: 1,
  }
  await saveReplenishmentRule(payload)
  expect(messages).toEqual([
    expect.objectContaining({ resources: ["stock-alert-rules"] }),
  ])
  const request = vi.mocked(fetch).mock.calls[0][1]
  expect(request?.method).toBe("PUT")
  expect(JSON.parse(String(request?.body))).toEqual(payload)
  await getReplenishment(
    {
      brand: "cbanner_mens",
      supplier: "工厂甲",
      query: "A",
      window_days: 15,
      deduct_transit: true,
      status: "pending",
      page: 2,
    },
    { refresh: true }
  )
  const [url, options] = vi.mocked(fetch).mock.calls[1]
  expect(String(url)).toContain("deduct_transit=true")
  expect(String(url)).toContain("page=2")
  expect(String(url)).toContain("window_days=15")
  expect(options?.cache).toBe("no-store")
  expect(messages).toHaveLength(1)
})

test("notifies after successful product, document, detail and size rule mutations", async () => {
  await updateProduct("cbanner_womens", 1, { product_name: "新名称" })
  await deleteProduct("cbanner_womens", 2)
  await updateInventoryRecord(1, { summary: "新摘要" })
  await createDetail(1, { product_code: "ABC", quantity: "1" })
  await updateSizeGroup(1, { name: "测试尺码", items: [] })
  expect(messages).toHaveLength(5)
  expect(messages).toEqual([
    expect.objectContaining({ resources: ["products"] }),
    expect.objectContaining({ resources: ["products"] }),
    expect.objectContaining({ resources: ["inventory"] }),
    expect.objectContaining({ resources: ["inventory"] }),
    expect.objectContaining({
      resources: ["reference-data", "products", "inventory"],
    }),
  ])
})

test("selection requests, prechecks and rejected saves never publish changes", async () => {
  await listProductSelectionIds({ brand: "all" })
  await listInventorySelectionIds({})
  const file = new File(["excel"], "import.xlsx")
  await previewInventoryTemplate(file)
  await previewPurchaseInventory({
    file,
    document_type: "进货订单",
    supplier: "工厂",
    warehouse: "",
    handler: "测试",
    summary: "采购",
  })
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ detail: "校验失败" }), { status: 400 })
  )
  await expect(updateInventoryRecord(1, {})).rejects.toThrow("校验失败")
  expect(messages).toHaveLength(0)
  expect(publishBusinessDataChange).not.toHaveBeenCalled()
})

test("file imports publish only after successful completion", async () => {
  const file = new File(["excel"], "import.xlsx")
  await importProducts("cbanner_womens", file)
  await replaceDetailsFromExcel({ documentId: 1, file })
  expect(publishBusinessDataChange).toHaveBeenNthCalledWith(1, [
    "products",
    "inventory",
  ])
  expect(publishBusinessDataChange).toHaveBeenNthCalledWith(2, ["inventory"])
})

test("background precheck and running tasks stay silent, successful writes notify once per task", async () => {
  const task = { task_id: "sync-task", status: "running", result: null }
  const respond = (value: object) =>
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(value)))
  respond(task)
  await submitPurchaseImportTask({
    taskId: task.task_id,
    file: new File(["excel"], "a.xlsx"),
    document_type: "进货订单",
    supplier: "工厂",
    warehouse: "",
    handler: "测试",
    summary: "采购",
  })
  respond({ ...task, status: "succeeded", preview: { total: 1 } })
  await getPurchaseImportTask("preview-task")
  expect(publishBusinessDataChange).not.toHaveBeenCalled()
  respond({ ...task, status: "succeeded", result: { created: 1 } })
  await getPurchaseImportTask(task.task_id)
  respond({ ...task, status: "succeeded", result: { created: 1 } })
  await getPurchaseImportTask(task.task_id)
  expect(publishBusinessDataChange).toHaveBeenCalledTimes(1)
  respond({
    ...task,
    task_id: "template-sync-task",
    status: "succeeded",
    result: { created: 1 },
  })
  await getInventoryTemplateTask("template-sync-task")
  expect(publishBusinessDataChange).toHaveBeenCalledTimes(2)
})

test("recovering a committed import also notifies other lists, without repeating the notification", async () => {
  const task = {
    task_id: "recovered-success-task",
    status: "succeeded",
    result: { created: 1 },
  }
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ closed: false, task }))
  )
  await resolveMissingImportTask(task.task_id, "purchase")
  expect(publishBusinessDataChange).toHaveBeenCalledExactlyOnceWith([
    "inventory",
  ])
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(task)))
  await getPurchaseImportTask(task.task_id)
  expect(publishBusinessDataChange).toHaveBeenCalledTimes(1)
})
