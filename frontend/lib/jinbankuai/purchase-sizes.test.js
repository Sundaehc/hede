import assert from "node:assert/strict"
import { afterEach, test, vi } from "vitest"
import * as api from "./api"
import * as sizes from "./purchase-sizes"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const requestId = "00000000-0000-4000-8000-000000000001"
const sourceId = "00000000-0000-4000-8000-000000000002"
const submittedAt = "2026-12-17T09:00:00.123456+08:00"
const info = { request_id: sourceId, source: "stocking_request", applicant_open_id: "applicant-test", applicant_name: "测试申请人",
  submitted_at: submittedAt, channel: "全平台", category: "活动", description: "" }
const line = { goods_no: "001BLK", revision: 1, expected_arrival_date: "2027-01-02" }
const lines = [{ ...line, line_no: 1, quantity: 75 }, { ...line, line_no: 2, quantity: 32, revision: 2 }]
const pending = { ...info, lines, line_count: lines.length, revision: 2, can_review: true, scope: "request", status: "pending" }
const targets = api.requestTargets(pending)
const breakdowns = [
  [{ size: "35.5", quantity: 25 }, { size: "37", quantity: 50 }, { size: "38", quantity: 0 }],
  [{ size: "XL", quantity: 32 }],
]
const legacy = { request_id: requestId, source_request_id: sourceId, scope: "request", action: "submit", expected_revision: 2,
  expected_reviewer_open_id: "reviewer-test", review_note: "", targets }
const body = { ...legacy, targets: targets.map((target, i) => ({ ...target, size_breakdown: breakdowns[i] })) }
const items = lines.map(row => ({ ...row, ...info, revision: row.revision + 1, status: "confirming", can_review: false,
  forwarded_at: submittedAt, forwarded_by: "测试初审", forward_note: "", can_confirm: false, confirmation_action: null,
  confirmation_note: null, reviewer_name: null, reviewed_at: null, review_note: null, demand_no: null, approved_quantity: null,
  approved_arrival_date: null }))
const details = lines.map(({ line_no, goods_no, quantity }, i) => ({ line_no, goods_no, quantity, style_no: i ? null : "001",
  size_breakdown: breakdowns[i].map(entry => ({ ...entry, ratio: entry.quantity / (i ? 32 : 25) })) }))
const oldReceipt = { request_id: requestId, kind: "submission", scope: "request", action: "submit", items }
const receipt = { ...oldReceipt, line_details: details }
const signal = () => new AbortController().signal

function mockRequests(...responses) {
  const calls = []
  vi.stubGlobal("fetch", async (path, init) => {
    calls.push({ path, ...init })
    return Response.json({ data: responses.shift() })
  })
  return calls
}

test("尺码按文本规范化，英文字母与等值数字不能重复，保留长标签末位", () => {
  for (const [label, expected] of [[" 035.500 ", "35.5"], [" XL ", "XL"], ["xl", "XL"], ["00.00", "0"],
    ["9999999999999999", "9999999999999999"], ["000.01", "0.01"]]) assert.equal(sizes.normalizeSize(label), expected)
  for (const bad of ["", "x2", "35 .0", "3e3", "-1", ".5", "36.", "L".repeat(17)]) assert.equal(sizes.normalizeSize(bad), "")
  for (const pair of [["035.500", "35.5"], ["xl", " XL"], ["037.0", "37"]]) {
    assert.equal(sizes.validBreakdown(pair.map(size => ({ size, quantity: 1 })), 2), false)
  }
})

test("逐行草稿保留零，忽略空白，定位欠量、超量及非法整数，原行版本隔离", () => {
  const draft = [{ size: "34", value: "" }, { size: "35", value: "0" }, { size: "36", value: "002" }]
  const checked = sizes.checkSizeDraft(draft, 2)
  assert.deepEqual(checked.entries, [{ size: "35", quantity: 0 }, { size: "36", quantity: 2 }])
  assert.equal(checked.error, "")
  assert.equal(sizes.checkSizeDraft(draft, 3).error, "还差 1 双")
  assert.equal(sizes.checkSizeDraft(draft, 1).error, "超出 1 双")
  for (const value of ["-1", "1.5", "2e1", " 1", "2147483648"]) {
    assert.equal(sizes.checkSizeDraft([...draft, { size: "XL", value }], 2).invalidSize, "XL")
  }
  assert.notEqual(sizes.sizeDraftKey(lines[0]), sizes.sizeDraftKey({ ...lines[0], revision: 2 }))
  assert.notEqual(sizes.sizeDraftKey(lines[0]), sizes.sizeDraftKey({ ...lines[0], line_no: 2 }))
})

test("配码最多 32 项，不接受小数、负数、字符串、布尔值或前端指定比例", () => {
  const entries = Array.from({ length: 32 }, (_, i) => ({ size: String(i), quantity: 1 }))
  assert.ok(sizes.validBreakdown(entries, 32))
  assert.equal(sizes.validBreakdown([...entries, { size: "32", quantity: 0 }], 32), false)
  assert.ok(sizes.validBreakdown([{ size: "XL", quantity: 2147483647 }], 2147483647))
  for (const quantity of [-1, 0, "1", true, 1.1, 2147483648, null]) {
    assert.equal(sizes.validBreakdown([{ size: "36", quantity }]), false)
  }
  assert.equal(sizes.validBreakdown([{ size: "36", quantity: 2, ratio: 1 }]), false)
})

test("同货号各行独立核对双数与版本，驳回无需配码，缺配码旧提交只能回读", async () => {
  const calls = mockRequests(oldReceipt)
  assert.ok(api.matchesSubmission(pending, body))
  assert.ok(api.matchesSubmission(pending, { ...legacy, action: "reject", review_note: "原因" }))
  assert.equal(api.matchesSubmission(pending, { ...body, action: "reject", review_note: "原因" }), false)
  assert.equal(api.matchesSubmission(pending, { ...body, targets: body.targets.map((target, i) =>
    ({ ...target, size_breakdown: breakdowns[1 - i] })) }), false)
  assert.equal(api.matchesSubmission(pending, { ...body, targets: [{ ...body.targets[0], expected_revision: 2 }, body.targets[1]] }), false)
  assert.equal(api.validSubmissionTargets({ ...body, targets: [body.targets[0], targets[1]] }, true), false)
  assert.equal(api.matchesSubmission(pending, legacy), false)
  await assert.rejects(api.submitPurchaseAction(legacy, signal()), { status: 400 })
  const read = await api.readPurchaseRequest(requestId, signal())
  assert.ok(api.matchesPurchaseAction(read, legacy))
  assert.equal(api.matchesPurchaseAction(read, body), false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method ?? "GET", "GET")
})

test("面板只回原行版本，配码能力单独声明，旧面板仍可读，非布尔标识报错", async () => {
  const panel = { targets, request_id: sourceId, scope: "request", revision: 2, fields: [], attachments: [], can_upload: true, can_submit: true }
  mockRequests({ ...panel, size_breakdown_required: true }, panel, { ...panel, size_breakdown_required: "true" })
  assert.equal((await api.getReviewPanel(pending, signal())).size_breakdown_required, true)
  assert.equal((await api.getReviewPanel(pending, signal())).size_breakdown_required, undefined)
  await assert.rejects(api.getReviewPanel(pending, signal()), { status: 409 })
})

test("整单初审只在原行目标中提交尺码和双数，核对完整回执，比例含 0", async () => {
  const calls = mockRequests(receipt)
  assert.deepEqual(await api.submitPurchaseAction(body, signal()), receipt)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, "/api/jinbankuai/purchase-requests/submissions")
  assert.equal(calls[0].method, "POST")
  assert.deepEqual(JSON.parse(calls[0].body), body)
})

for (const [label, field] of [["缺少配码", undefined], ["缺行", [details[0]]], ["错行", [...details].reverse()],
  ["错货号", [{ ...details[0], goods_no: "other" }, details[1]]], ["错数量", [{ ...details[0], quantity: 76 }, details[1]]],
  ["错比例", [details[0], { ...details[1], size_breakdown: [{ size: "XL", quantity: 32, ratio: 2 }] }]],
  ["同合计不同分配", [details[0], { ...details[1], size_breakdown: [{ size: "39", quantity: 32, ratio: 1 }] }]],
  ["遗漏显式零", [{ ...details[0], size_breakdown: details[0].size_breakdown.slice(0, 2) }, details[1]]]]) {
  test(`初审回执不一致需核对，禁止自动重发（${label}）`, async () => {
    const calls = mockRequests({ ...receipt, line_details: field })
    await assert.rejects(api.submitPurchaseAction(body, signal()), { status: 502 })
    assert.equal(calls.length, 1)
  })
}

test("Excel 新增只传原文件、编号和账号，created 必须带配码，收件与历史回执允许缺省", async () => {
  const file = new File(["test"], "采购.xlsx")
  const saved = { request_id: requestId, expected_applicant_open_id: "test", file: { name: file.name, size: file.size } }
  const upload = { ...saved, size_breakdown_required: true }
  const old = { kind: "create", request_id: requestId, file: saved.file, fields: [], status: "created", submitted_at: submittedAt, line_count: 2 }
  const created = { ...old, next_stage: "confirming", line_details: details }
  const uploaded = { ...old, status: "uploaded", line_count: 0 }
  const calls = mockRequests(created, old, uploaded, old)
  assert.deepEqual(await api.uploadPurchaseWorkbook(upload, file, signal()), created)
  assert.deepEqual(Array.from(calls[0].body.keys()), ["request_id", "expected_applicant_open_id", "files"])
  assert.equal(calls[0].body.get("files").name, file.name)
  await assert.rejects(api.uploadPurchaseWorkbook(upload, file, signal()), { status: 502 })
  assert.deepEqual(await api.uploadPurchaseWorkbook(upload, file, signal()), uploaded)
  assert.ok(api.matchesPurchaseWorkbook(await api.readPurchaseRequest(requestId, signal()), saved))
  assert.equal(api.matchesPurchaseWorkbook(old, upload), false)
  await assert.rejects(api.uploadPurchaseWorkbook(saved, file, signal()), { status: 400 })
  assert.equal(calls.length, 4)
})
