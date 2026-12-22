import assert from "node:assert/strict"
import { afterEach, test, vi } from "vitest"
import * as api from "./api"
import * as materials from "./materials-collection"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const id = "00000000-0000-4000-8000-000000000003"
const requestId = "00000000-0000-4000-8000-000000000004"
const entry = { accountId: "ou_test", id, requestId, revision: 3, supplierId: "123", status: "pending" }
const supplier = { id: "123", name: "新工厂", factory_code: "BB" }
const result = {
  request_id: requestId, permanent_style_id: id, revision: 4, node: "资料收集", status: "active",
  event_type: "materials_factory_changed", supplier,
}

test("核对同款、同请求、同供应商和节点前后版本，状态保持不变", () => {
  assert.equal(materials.matchesFactoryResult(result, entry), true)
  assert.equal(materials.matchesFactoryResult({ ...result, status: "passed" }, { ...entry, status: "completed" }), true)
  for (const invalid of [
    { request_id: "other" }, { permanent_style_id: "other" }, { revision: 5 }, { node: "采购" },
    { event_type: "materials_imported" }, { status: "passed" }, { supplier: { id: "9" } },
  ]) assert.equal(materials.matchesFactoryResult({ ...result, ...invalid }, entry), false)
})

test("待核对期间阻止本款重复写入，跨环境隔离，旧回执不能清理新请求", () => {
  vi.stubEnv("BUYER_DRAFT_SCOPE", "factory-test")
  materials.savePendingFactory(entry)
  assert.deepEqual(materials.readPendingFactory(id), entry)
  assert.throws(() => materials.savePendingFactory(entry))
  assert.throws(() => materials.savePendingMaterials({ id }))
  vi.stubEnv("BUYER_DRAFT_SCOPE", "other")
  assert.equal(materials.readPendingFactory(id), null)
  vi.stubEnv("BUYER_DRAFT_SCOPE", "factory-test")
  materials.clearPendingFactory({ ...entry, requestId: "other" })
  assert.deepEqual(materials.readPendingFactory(id), entry)
  materials.clearPendingFactory(entry)
  assert.equal(materials.readPendingFactory(id), null)
  const regular = { ...entry, filename: "test.xlsx", sha256: "1".repeat(64) }
  materials.savePendingMaterials(regular)
  assert.throws(() => materials.savePendingFactory(entry))
  materials.clearPendingMaterials(regular)
})

test("工厂名称和代码在列表及详情使用同一展示口径", () => {
  assert.equal(materials.currentFactoryLabel({ factory: supplier.name, factory_supplier: supplier }), "新工厂 · BB")
  assert.equal(materials.currentFactoryLabel({ factory: "旧款" }), "旧款")
  assert.equal(materials.currentFactoryLabel({ factory: null }), "未设置")
})


test("工厂变更只写一次，核对使用原请求 ID，接口返回 409 不重发", async () => {
  const calls = []
  vi.stubGlobal("fetch", async (path, init) => {
    calls.push({ path, init })
    if (calls.length > 2) return Response.json({ detail: "版本已变化" }, { status: 409 })
    const data = calls.length === 1 ? result : { request_id: requestId, result, state: "recorded", retry_allowed: false }
    return Response.json({ data })
  })
  const body = {
    request_id: requestId, expected_revision: 3, expected_actor_open_id: entry.accountId,
    expected_factory: "旧工厂", expected_supplier_id: "77", supplier_id: supplier.id,
    supplier_name: supplier.name, factory_code: supplier.factory_code, reason: "产能调整",
  }
  const { signal } = new AbortController()
  assert.deepEqual(await api.changeMaterialsFactory(id, body, signal), result)
  assert.equal(calls[0].path, `/api/jinbankuai/materials-collection/${id}/factory`)
  assert.equal(calls[0].init.method, "POST")
  assert.deepEqual(JSON.parse(calls[0].init.body), body)
  assert.deepEqual((await api.getMaterialsFactoryRequest(requestId, signal)).result, result)
  assert.equal(calls[1].path, `/api/jinbankuai/materials-collection/requests/${requestId}`)
  assert.equal(calls[1].init.method ?? "GET", "GET")
  await assert.rejects(api.changeMaterialsFactory(id, body, signal), { status: 409, message: "版本已变化" })
  assert.equal(calls.length, 3)
})
