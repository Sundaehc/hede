import { ApiError, readStockingRequest, type StockingRequestBody } from "@/lib/jinbankuai/api"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { categoryOptions, channelOptions } from "../stocking-request-options"

export const MAX_LINES = 200
export const MAX_QUANTITY = 2_147_483_647
export type StockingFields = Pick<StockingRequestBody, "channel" | "category" | "description">
export const emptyFields: StockingFields = { channel: "", category: "", description: "" }

export type StockingLine = {
  id: number
  goodsNo: string
  quantity: string
  expectedArrival: string
}

export type StockingDraft = StockingFields & { lines: Omit<StockingLine, "id">[] }
export type SavedDraft = StockingDraft & { remaining?: StockingDraft; previousRequest?: StockingRequestBody }

export function pendingDraft(body: StockingRequestBody): StockingDraft {
  return {
    channel: body.channel, category: body.category, description: body.description,
    lines: body.lines.map(line => ({
      goodsNo: line.goods_no, quantity: String(line.quantity), expectedArrival: line.expected_arrival_date,
    })),
  }
}

export function isValidGoodsNo(value: string) {
  return /^[a-zA-Z0-9]{3,64}$/.test(value.trim())
}

export function readArrivalDate(value: string) {
  const text = value.trim().replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith("0000")) return ""
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : ""
}

export function singleGoodsNo(lines: StockingRequestBody["lines"]) {
  return lines.length > 0 && lines.every(line => line.goods_no === lines[0].goods_no)
}

// 结束核对并不撤销原提交。仅本份草稿的完整提交内容一致时，沿用原编号去重。
export function reusableRequestId(body: Omit<StockingRequestBody, "request_id">, previous?: StockingRequestBody) {
  if (!previous || body.expected_applicant_open_id !== previous.expected_applicant_open_id ||
      body.channel !== previous.channel || body.category !== previous.category || body.description !== previous.description ||
      !singleGoodsNo(body.lines) || body.lines.length !== previous.lines.length) return undefined
  const unchanged = body.lines.every((line, index) => {
    const original = previous.lines[index]
    return line.goods_no === original.goods_no && line.quantity === original.quantity &&
      line.expected_arrival_date === original.expected_arrival_date
  })
  return unchanged ? previous.request_id : undefined
}

// 仅本人回读明确返回业务 404 才允许重试或人工结束核对。空回执、网关 404 等不能解锁。
export async function lookupPending(body: StockingRequestBody, signal: AbortSignal) {
  try {
    const receipt = await readStockingRequest(body.request_id, signal)
    return { status: "found", receipt } as const
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.detail === "未找到该备货申请") {
      return { status: "missing" } as const
    }
    throw error
  }
}

export function prepareStockingLines(lines: StockingDraft["lines"]): StockingRequestBody["lines"] | string {
  if (!lines.length || lines.length > MAX_LINES) return `请填写 1 至 ${MAX_LINES} 个到货批次。`
  const details: StockingRequestBody["lines"] = []
  for (const [index, line] of lines.entries()) {
    if (!isValidGoodsNo(line.goodsNo)) return "请输入 3 至 64 位字母或数字组成的完整货号。"
    const date = readArrivalDate(line.expectedArrival)
    const quantity = Number(line.quantity)
    if (!/^\d+$/.test(line.quantity) || !Number.isInteger(quantity) || quantity <= 0 || quantity > MAX_QUANTITY || !date) {
      return `请核对${lines.length > 1 ? `第 ${index + 1} 批的` : ""}申请数量和期望到货日期。`
    }
    details.push({ goods_no: line.goodsNo.trim().toUpperCase(), quantity, expected_arrival_date: date })
  }
  return singleGoodsNo(details) ? details : "每份申请只能填写一个货号，请分开提交。"
}

// 旧草稿可能混有不同货号。只展开首个货号，其他行保留原字段和顺序，等待逐份确认。
export function splitDraft(draft: SavedDraft): SavedDraft {
  const goodsNo = draft.lines[0]?.goodsNo.trim().toUpperCase()
  const lines: StockingDraft["lines"] = []
  const rest: StockingDraft["lines"] = []
  for (const line of draft.lines) {
    if (line.goodsNo.trim().toUpperCase() === goodsNo) lines.push(line)
    else rest.push(line)
  }
  if (!rest.length) return { ...draft, lines }
  const { channel, category, description } = draft
  return { channel, category, description, lines, remaining: { channel, category, description, lines: rest } }
}

function validateDraft(draft: StockingDraft) {
  if (!draft || (draft.channel !== "" && !channelOptions.includes(draft.channel)) ||
      (draft.category !== "" && !categoryOptions.includes(draft.category)) ||
      typeof draft.description !== "string" || draft.description.length > 2000 ||
      !Array.isArray(draft.lines) || draft.lines.length > MAX_LINES ||
      draft.lines.some((line) => !line || typeof line.goodsNo !== "string" || line.goodsNo.length > 64 ||
        typeof line.quantity !== "string" || typeof line.expectedArrival !== "string")) {
    throw new Error("备货草稿格式异常")
  }
}

export function readDraft(key: string, accountId: string): SavedDraft | null {
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
  const draft = JSON.parse(raw) as SavedDraft
  validateDraft(draft)
  if (draft.previousRequest) validateRequest(draft.previousRequest, accountId)
  if (draft.remaining) {
    validateDraft(draft.remaining)
    return draft
  }
  return splitDraft(draft)
}

export function saveDraft(key: string, fields: StockingFields, lines: StockingLine[], remaining?: StockingDraft, previousRequest?: StockingRequestBody) {
  if (!fields.channel && !fields.category && !fields.description && !remaining && !previousRequest &&
      lines.every(line => !line.goodsNo && !line.quantity && !line.expectedArrival)) {
    sessionStorage.removeItem(key)
    return
  }
  const draft: SavedDraft = {
    ...fields,
    lines: lines.map(({ goodsNo, quantity, expectedArrival }) => ({ goodsNo, quantity, expectedArrival })),
    remaining, previousRequest,
  }
  sessionStorage.setItem(key, JSON.stringify(draft))
}

export function advanceDraft(key: string, remaining?: StockingDraft) {
  if (remaining) sessionStorage.setItem(key, JSON.stringify(remaining))
  else sessionStorage.removeItem(key)
}

// 刷新后仍须使用原账号和请求编号核对，不能用编辑草稿重建提交内容。
export function readPending(key: string, accountId: string): StockingRequestBody | null {
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
  const body = JSON.parse(raw) as StockingRequestBody
  validateRequest(body, accountId)
  return body
}

function validateRequest(body: StockingRequestBody, accountId: string) {
  if (!body || typeof body.request_id !== "string" || !IDENTITY_UUID.test(body.request_id) ||
      body.expected_applicant_open_id !== accountId || !channelOptions.includes(body.channel) ||
      !categoryOptions.includes(body.category) || typeof body.description !== "string" ||
      !body.description.trim() || body.description.length > 2000 ||
      !Array.isArray(body.lines) || !body.lines.length || body.lines.length > MAX_LINES ||
      body.lines.some((line) => !line || typeof line.goods_no !== "string" ||
        !isValidGoodsNo(line.goods_no) || line.goods_no !== line.goods_no.trim().toUpperCase() ||
        !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_QUANTITY ||
        typeof line.expected_arrival_date !== "string" || !line.expected_arrival_date ||
        readArrivalDate(line.expected_arrival_date) !== line.expected_arrival_date)) {
    throw new Error("待核对的备货申请格式异常")
  }
}

export function clearPending(key: string, body: StockingRequestBody, completedDraftKey?: string, remaining?: StockingDraft) {
  // 旧请求的迟到响应不能清掉新请求或新草稿。
  if (readPending(key, body.expected_applicant_open_id)?.request_id !== body.request_id) throw new Error("待核对记录已变更")
  if (completedDraftKey) advanceDraft(completedDraftKey, remaining)
  sessionStorage.removeItem(key)
}
