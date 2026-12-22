import assert from "node:assert/strict"
import { afterEach, test, vi } from "vitest"
import * as api from "./api"
import * as owners from "./buyer-owners"

const calls = []
let response
vi.mock("./api", async (importOriginal) => ({
  ...await importOriginal(),
  request: async (path, init) => { calls.push({ path, init }); return response },
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const row = { draft_uuid: "00000000-0000-4000-8000-000000000001", owner: { open_id: "old" }, owner_revision: 0, revision: 3 }
const change = owners.newOwnerChange(row, "actor", "target")
const receipt = { draft_uuid: row.draft_uuid, request_id: change.request_id, expected_revision: 3,
  expected_owner_revision: 0, owner: { open_id: "target", name: "测试人" }, owner_revision: 1 }

test("校验提报清单、权限、分页、账号和封面路径", async () => {
  const page = { items: [row], total: 1, page: 1, page_size: 12, can_assign: false }
  response = page
  const query = () => owners.listSubmittedBuyerStyles("鞋 & 款", 1, 12, new AbortController().signal)
  assert.equal((await query()).can_assign, false)
  assert.equal(new URLSearchParams(calls.at(-1).path.split("?")[1]).get("q"), "鞋 & 款")
  for (const invalid of [{ can_assign: "true" }, { page: 2 }, { items: [{ ...row, owner: {} }] },
    { items: [{ ...row, cover: "https://invalid.invalid/image" }] }, { items: [{ ...row, owner_revision: -1 }] }]) {
    response = { ...page, ...invalid }
    await assert.rejects(query, api.ApiError)
  }
})

test("改派只写一次，核对结果仅按原编号读取", async () => {
  response = receipt
  calls.length = 0
  await owners.confirmOwnerChange(change, false)
  assert.equal(calls[0].path, `/buyer-owners/${row.draft_uuid}`)
  assert.equal(calls[0].init.method, "PUT")
  assert.deepEqual(JSON.parse(calls[0].init.body), { request_id: change.request_id, expected_actor_open_id: "actor",
    expected_owner_revision: 0, expected_revision: 3, owner_open_id: "target" })
  await owners.confirmOwnerChange(change, true)
  assert.equal(calls[1].path, `/buyer-owners/requests/${change.request_id}`)
  assert.equal(calls[1].init.method, undefined)
  assert.equal(calls[1].init.body, undefined)
  assert.equal(calls.length, 2)
})

test("拒收错款、错人、错版本、错请求的回执", async () => {
  for (const invalid of [{ draft_uuid: "different" }, { request_id: "other" }, { expected_revision: 5 },
    { expected_owner_revision: 1 }, { owner_revision: 0 }, { owner: { name: "测试人", open_id: "other" } }]) {
    response = { ...receipt, ...invalid }
    await assert.rejects(owners.confirmOwnerChange(change, true), api.ApiError)
  }
})

test("账号和环境隔离，旧回执不能清理新请求", () => {
  owners.saveOwnerChange("test:actor", change)
  assert.deepEqual(owners.readOwnerChange("test:actor", "actor"), change)
  assert.equal(owners.readOwnerChange("production:actor", "actor"), null)
  assert.throws(() => owners.readOwnerChange("test:actor", "other"))
  assert.throws(() => owners.saveOwnerChange("test:actor", change))
  owners.clearOwnerChange("test:actor", { ...change, request_id: "other" })
  assert.deepEqual(owners.readOwnerChange("test:actor", "actor"), change)
  owners.clearOwnerChange("test:actor", change)
  assert.equal(owners.readOwnerChange("test:actor", "actor"), null)
})
