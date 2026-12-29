import assert from "node:assert/strict"
import { afterEach, test, vi } from "vitest"
import * as api from "./api"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const requestId = "00000000-0000-4000-8000-000000000001"
const applicant = "test-applicant"
const submittedAt = "2026-12-12T12:34:56.123456+08:00"
const sourceInfo = {
  request_id: requestId, applicant_open_id: applicant, applicant_name: "测试申请人",
  submitted_at: submittedAt, channel: "抖音", category: "活动", description: "",
}
const item = { line_no: 2, goods_no: "00011BLK", quantity: 36, expected_arrival_date: "2026-12-24" }
const sizeDetails = {
  style_no: "00011",
  size_breakdown: [
    { size: "37", ratio: "2", quantity: 36 },
    { size: "36", ratio: 0, quantity: 0 },
    { size: "38", ratio: null, quantity: null },
  ],
  confirmation_fields: [{ label: "鞋楦", value: "A" }, { label: "库存", value: 0 }, { label: "备注", value: null }],
}
const selected = source => ({ ...sourceInfo, ...item, source, status: "confirming" })
const signal = () => new AbortController().signal

function mockRead(getData) {
  const calls = []
  vi.stubGlobal("fetch", async (path, init) => {
    assert.ok(path.startsWith("/api/jinbankuai/"))
    assert.equal(init?.method ?? "GET", "GET")
    assert.equal(init.credentials, "same-origin")
    const url = new URL(path, "http://test.invalid")
    calls.push(url)
    const data = getData(url, init.signal)
    return data instanceof Response ? data : Response.json({ data })
  })
  return calls
}

test("运营详情按原申请与原行号取款号、配码和附加字段，保留微秒及偏移", async () => {
  const otherLine = { ...item, line_no: 1, style_no: "OTHER", size_breakdown: [{ size: "40", quantity: 36 }] }
  const calls = mockRead(() => ({ ...sourceInfo, lines: [otherLine, { ...item, ...sizeDetails }] }))
  const detail = await api.getPurchaseConfirmationDetail(selected("stocking_request"), signal())
  assert.deepEqual(detail, { ...sourceInfo, ...item, source: "stocking_request", ...sizeDetails })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].pathname, "/api/jinbankuai/stocking-requests/detail")
  assert.deepEqual(Object.fromEntries(calls[0].searchParams), { applicant_open_id: applicant, submitted_at: submittedAt })
})

for (const [label, id] of [["缺失", undefined], ["错误", "00000000-0000-4000-8000-000000000002"]]) {
  test(`运营申请编号已知时拒绝编号${label}的详情，即使人员、时间及原行相同`, async () => {
    const line = selected("stocking_request")
    mockRead(() => ({ ...sourceInfo, request_id: id, lines: [{ ...item, status: line.status }] }))
    await assert.rejects(api.getPurchaseConfirmationDetail(line, signal()), { name: "ApiError" })
  })
}

test("商品新增详情按需求号及原行号取回，保留字段顺序、零值与空值", async () => {
  const original = { ...selected("manual"), ...sizeDetails }
  const calls = mockRead(() => original)
  assert.deepEqual(await api.getPurchaseConfirmationDetail(selected("manual"), signal()), original)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].pathname, "/api/jinbankuai/purchase-requests/detail")
  assert.deepEqual(Object.fromEntries(calls[0].searchParams), { request_id: requestId, line_no: "2" })
})

const actionable = { ...selected("manual"), revision: 2, can_confirm: true }
for (const [label, change] of [
  ["权限已撤回", { can_confirm: false }], ["版本已更新", { revision: 3 }],
  ["版本为零", { revision: 0 }], ["版本非整数", { revision: 1.5 }], ["版本为文本", { revision: "2" }],
]) {
  test(`商品新增详情${label}时仍可查阅，禁止继续办理`, async () => {
    const original = { ...actionable, ...change, ...sizeDetails }
    mockRead(() => original)
    const detail = await api.getPurchaseConfirmationDetail(actionable, signal())
    assert.deepEqual(detail, original)
    assert.match(api.purchaseConfirmationBlockReason(actionable, detail), /\S/)
  })
}

test("确认详情与列表授权及版本相同可办理，旧详情省略权限和版本时沿用列表授权", async () => {
  const responses = [actionable, selected("manual")]
  const pending = responses.values()
  mockRead(() => pending.next().value)
  for (const original of responses) {
    const detail = await api.getPurchaseConfirmationDetail(actionable, signal())
    assert.deepEqual(detail, original)
    assert.equal(api.purchaseConfirmationBlockReason(actionable, detail), null)
  }
})

test("同货号多批仅核对当前原行的办理权限和版本，运营旧详情未声明时仍可办理", async () => {
  const line = { ...actionable, source: "stocking_request" }
  const rows = [item, { ...item, can_confirm: false, revision: 2 }, { ...item, can_confirm: true, revision: 3 }]
  const responses = rows.values()
  const another = { ...item, line_no: 1, can_confirm: true, revision: 2 }
  mockRead(() => ({ ...sourceInfo, lines: [another, responses.next().value] }))
  for (const row of rows) {
    const detail = await api.getPurchaseConfirmationDetail(line, signal())
    assert.equal(detail.line_no, line.line_no)
    assert.equal(detail.can_confirm, row.can_confirm)
    assert.equal(detail.revision, row.revision)
    assert.equal(api.purchaseConfirmationBlockReason(line, detail) === null, row === item)
  }
})

test("已有详情可省略款号和配码，也可显式返回空字段", async () => {
  const key = selected("manual")
  const responses = [key, { ...key, style_no: null, size_breakdown: [], confirmation_fields: null }]
  const pending = responses.values()
  mockRead(() => pending.next().value)
  for (const original of responses) assert.deepEqual(await api.getPurchaseConfirmationDetail(key, signal()), original)
})

test("采购确认按原申请量核对整数配码，保留零双、历史文本比例和未提供双数的尺码", async () => {
  const key = { ...selected("manual"), status: "approved", approved_quantity: 30 }
  const rows = [
    [{ size: "36", quantity: 0, ratio: 0 }, { size: "37", quantity: 12, ratio: 1 }, { size: "38", quantity: 24, ratio: 2 }],
    [{ size: "36", quantity: 36, ratio: "100%" }],
    [{ size: "36", ratio: 1 }, { size: "37", ratio: 2, quantity: null }],
  ]
  const responses = rows.values()
  mockRead(() => ({ ...key, size_breakdown: responses.next().value }))
  for (const row of rows) assert.deepEqual((await api.getPurchaseConfirmationDetail(key, signal())).size_breakdown, row)
})

test("已驳回的原行可查，兼容旧详情省略状态，保留零库存和零销量", async () => {
  const rejected = { ...selected("stocking_request"), status: "rejected" }
  const original = { ...item, inventory_quantity: 0, sales_7d: 0, sales_30d: 0 }
  const rows = [{ ...original, status: "rejected" }, original]
  const responses = rows.values()
  mockRead(() => ({ ...sourceInfo, lines: [responses.next().value] }))
  for (const row of rows) {
    assert.deepEqual(await api.getPurchaseConfirmationDetail(rejected, signal()),
      { ...sourceInfo, ...row, source: "stocking_request" })
  }
})

const inconsistent = [
  ["错行", { line_no: 1 }, 502],
  ["货号不同", { goods_no: "00012BLK" }, 409],
  ["申请数量不同", { quantity: 35 }, 409],
  ["到货批次日期不同", { expected_arrival_date: "2026-12-25" }, 409],
  ["确认状态已变化", { status: "approved" }, 409],
  ["库存不是数值或文本", { inventory_quantity: { sum: 12 } }, 502],
  ["七天销量不是数值或文本", { sales_7d: [2, 5] }, 502],
  ["三十天销量不是数值或文本", { sales_30d: false }, 502],
  ["申请人不同", { applicant_open_id: "another-test-account" }, 409],
  ["提交时间相差一微秒", { submitted_at: "2026-12-12T04:34:56.123457Z" }, 409],
  ["逐码数量为字符串", { size_breakdown: [{ size: "37", quantity: "36" }] }, 502],
  ["配码合计少于申请量", { size_breakdown: [{ size: "37", quantity: 35, ratio: 1 }] }, 502],
  ["配码合计超过申请量", { size_breakdown: [{ size: "37", quantity: 37, ratio: 1 }] }, 502],
  ["整数比未化简", { size_breakdown: [{ size: "36", quantity: 12, ratio: 2 }, { size: "37", quantity: 24, ratio: 4 }] }, 502],
  ["尺码归一后重复", { size_breakdown: [{ size: "36", quantity: 18, ratio: 1 }, { size: "036.00", quantity: 18, ratio: 1 }] }, 502],
  ["尺码格式错误", { size_breakdown: [{ size: "37码", quantity: 36, ratio: 1 }] }, 502],
  ["附加字段为对象", { confirmation_fields: [{ label: "颜色", value: { name: "黑" } }] }, 502],
]
for (const [label, change, status] of inconsistent) {
  test(`拒绝与所选确认明细不一致的数据（${label}）`, async () => {
    const key = selected("manual")
    mockRead(() => ({ ...key, ...change }))
    await assert.rejects(api.getPurchaseConfirmationDetail(key, signal()), { name: "ApiError", status })
  })
}

const firstLine = { ...item, line_no: 1, revision: 1 }
const pending = { ...sourceInfo, scope: "request", source: "stocking_request", status: "pending",
  can_review: true, revision: 1, line_count: 1, lines: [firstLine] }
const locked = { ...pending, request_id: "00000000-0000-4000-8000-000000000002", applicant_open_id: "test-locked",
  can_review: false, can_read_review_panel: true, line_count: 2, lines: [{ ...firstLine, line_no: 2 }] }
const pendingPage = { scope: "request", items: [pending, locked], page: 1, page_size: 20, total: 2 }

function mockPendingProgress(progress) {
  return mockRead((url, requestSignal) => {
    if (url.pathname === "/api/jinbankuai/purchase-requests/pending") {
      assert.equal(url.searchParams.get("scope"), "request")
      return pendingPage
    }
    assert.equal(url.pathname, "/api/jinbankuai/stocking-requests/progress")
    assert.deepEqual(Object.fromEntries(url.searchParams), { applicant_open_id: locked.applicant_open_id, submitted_at: submittedAt })
    return progress(requestSignal)
  })
}

test("历史部分已审的运营整单查询真实进度，其他待审申请使用清单状态", async () => {
  const calls = mockPendingProgress(() => ({ ...locked, status: "rejected", events: [] }))
  const result = await api.listPendingDemands(1, 20, signal())
  assert.deepEqual(result.items.map(api.pendingPurchaseStatus), ["pending", "rejected"])
  assert.equal(calls.length, 2)
})

test("锁单进度读取期间列表请求超时，保留已读分页，锁单状态暂缺", async () => {
  const page = new AbortController()
  const timeout = new DOMException("读取超时", "TimeoutError")
  let progressReason
  mockPendingProgress(progressSignal => {
    page.abort(timeout)
    progressReason = progressSignal.reason
    progressSignal.throwIfAborted()
  })
  const result = await api.listPendingDemands(1, 20, page.signal)
  assert.equal(progressReason, timeout)
  assert.deepEqual(result, { ...pendingPage, items: [pending, { ...locked, workflowStatus: null }] })
  assert.equal(api.pendingPurchaseStatus(result.items[1]), null)
})

test("锁单进度读取期间用户取消，仍抛出取消原因", async () => {
  const page = new AbortController()
  mockPendingProgress(progressSignal => {
    page.abort()
    progressSignal.throwIfAborted()
  })
  await assert.rejects(api.listPendingDemands(1, 20, page.signal), error => error === page.signal.reason)
})

test("锁单进度读取返回 401，保留登录失效错误", async () => {
  mockPendingProgress(() => Response.json({ detail: "登录已失效" }, { status: 401 }))
  await assert.rejects(api.listPendingDemands(1, 20, signal()), { name: "ApiError", status: 401, message: "登录已失效" })
})

const sender = { name: "测试送审人", openId: "test-forwarder", avatarUrl: "https://avatars.example.test/forwarder.png" }
const applicantAvatar = "https://avatars.example.test/applicant.png"
const forwarded = { ...selected("stocking_request"), applicant_avatar_url: applicantAvatar, forwarded_by: sender.name,
  forwarded_at: "2026-12-12T13:45:00.654321+08:00", forward_note: "送采购确认" }

test("运营送审和历史人工送审使用实际提交人的身份，同名申请人的头像不能代用", () => {
  for (const source of ["stocking_request", "manual"]) {
    const sameName = { ...forwarded, source, applicant_name: sender.name }
    assert.deepEqual(api.confirmationSubmitter(sameName), { name: sender.name, openId: null, avatarUrl: null })
    assert.deepEqual(api.confirmationSubmitter({ ...sameName, forwarded_by_avatar_url: sender.avatarUrl }),
      { name: sender.name, openId: null, avatarUrl: sender.avatarUrl })
    assert.deepEqual(api.confirmationSubmitter({ ...forwarded, source, forwarded_by_open_id: sender.openId,
      forwarded_by_avatar_url: sender.avatarUrl }), sender)
  }
})

test("商品新增的两种直送格式使用申请人，显式冲突的头像不覆盖申请人头像", () => {
  const manual = { ...selected("manual"), applicant_avatar_url: applicantAvatar }
  const expected = { name: manual.applicant_name, openId: applicant, avatarUrl: applicantAvatar }
  assert.deepEqual(api.confirmationSubmitter(manual), expected)
  const direct = { ...manual, direct_to_confirmation: true, forwarded_by: manual.applicant_name,
    forwarded_at: manual.submitted_at, forward_note: null, forwarded_by_avatar_url: sender.avatarUrl }
  assert.deepEqual(api.confirmationSubmitter({ ...direct, forwarded_by_open_id: applicant }), { ...expected, avatarUrl: sender.avatarUrl })
  assert.deepEqual(api.confirmationSubmitter({ ...direct, forwarded_by_open_id: sender.openId }), expected)
})

const submission = { stage: "submission", result: "approved", action: "提交采购确认", actor_name: sender.name,
  occurred_at: "2026-12-12T05:45:00.654321Z", actor_avatar_url: sender.avatarUrl }
const rowEvent = { ...submission, line_no: item.line_no, goods_no: item.goods_no }
const batchEvent = { ...submission, scope: "request", line_nos: [1, item.line_no] }
const progress = { request_id: requestId, applicant_open_id: applicant, submitted_at: "2026-12-12T04:34:56.123456Z",
  status: "confirming", events: [batchEvent] }

test("按同一份申请的唯一初审事件取头像，兼容整单、原行及微秒相等的时区写法", () => {
  const legacy = { ...rowEvent, stage: undefined, result: undefined }
  for (const event of [batchEvent, rowEvent, legacy, { ...rowEvent, goods_no: null }]) {
    const unrelated = { ...rowEvent, line_no: 1, actor_avatar_url: applicantAvatar }
    assert.equal(api.submissionAvatarFromProgress(forwarded, { ...progress, events: [unrelated, event] }), sender.avatarUrl)
  }
})

test("来源、申请编号、申请人或原始提交时间不匹配时不取进度头像", () => {
  assert.equal(api.submissionAvatarFromProgress({ ...forwarded, source: "manual" }, progress), null)
  for (const change of [{ request_id: locked.request_id }, { applicant_open_id: "another-test-account" },
    { submitted_at: "2026-12-12T04:34:56.123457Z" }]) {
    assert.equal(api.submissionAvatarFromProgress(forwarded, { ...progress, ...change }), null, Object.keys(change)[0])
  }
})

test("送审人、时间、阶段、结果及原行须匹配；重复事件无法确定提交人", () => {
  const knownSender = { ...forwarded, forwarded_by_open_id: sender.openId }
  assert.equal(api.submissionAvatarFromProgress(knownSender, { ...progress, events: [{ ...rowEvent, actor_open_id: sender.openId }] }), sender.avatarUrl)
  const invalid = [
    ["同名的其他飞书账号", [{ ...rowEvent, actor_open_id: applicant }]],
    ["其他操作人", [{ ...rowEvent, actor_name: sourceInfo.applicant_name }]],
    ["送审时间相差一微秒", [{ ...rowEvent, occurred_at: "2026-12-12T05:45:00.654322Z" }]],
    ["终审", [{ ...rowEvent, stage: "confirmation", action: "审核通过" }]],
    ["没有阶段码的旧版终审", [{ ...rowEvent, stage: undefined, result: undefined, action: "审核通过" }]],
    ["送审驳回", [{ ...rowEvent, result: "rejected", action: "已驳回" }]],
    ["同货号的其他行", [{ ...rowEvent, line_no: 1 }]],
    ["相同行号的其他货号", [{ ...rowEvent, goods_no: "00012BLK" }]],
    ["整单实际办理时未包含该行", [{ ...batchEvent, line_nos: [1] }]],
    ["两条匹配送审记录", [batchEvent, { ...rowEvent, actor_avatar_url: applicantAvatar }]],
    ["缺头像", [{ ...rowEvent, actor_avatar_url: null }]],
  ]
  for (const [label, events] of invalid) {
    assert.equal(api.submissionAvatarFromProgress(knownSender, { ...progress, events }), null, label)
  }
})
