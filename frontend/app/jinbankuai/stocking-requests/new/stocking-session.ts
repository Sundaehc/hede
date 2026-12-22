import type { StockingRequestBody } from "@/lib/jinbankuai/api"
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

type Draft = StockingFields & { lines: Omit<StockingLine, "id">[] }

export function isValidGoodsNo(value: string) {
  return /^[a-zA-Z0-9]{3,64}$/.test(value.trim())
}

export function readArrivalDate(value: string) {
  const text = value.trim().replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith("0000")) return ""
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : ""
}

export function readDraft(key: string): Draft | null {
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
  const draft = JSON.parse(raw) as Draft
  if (!draft || (draft.channel !== "" && !channelOptions.includes(draft.channel)) ||
      (draft.category !== "" && !categoryOptions.includes(draft.category)) ||
      typeof draft.description !== "string" || draft.description.length > 2000 ||
      !Array.isArray(draft.lines) || draft.lines.length > MAX_LINES ||
      draft.lines.some((line) => !line || typeof line.goodsNo !== "string" || line.goodsNo.length > 64 ||
        typeof line.quantity !== "string" || typeof line.expectedArrival !== "string")) {
    throw new Error("备货草稿格式异常")
  }
  return draft
}

export function saveDraft(key: string, fields: StockingFields, lines: StockingLine[]) {
  if (!fields.channel && !fields.category && !fields.description && !lines.length) {
    sessionStorage.removeItem(key)
    return
  }
  const draft: Draft = {
    ...fields,
    lines: lines.map(({ goodsNo, quantity, expectedArrival }) => ({ goodsNo, quantity, expectedArrival })),
  }
  sessionStorage.setItem(key, JSON.stringify(draft))
}

// 刷新后仍须使用原账号和请求编号核对，不能用编辑草稿重建提交内容。
export function readPending(key: string, accountId: string): StockingRequestBody | null {
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
  const body = JSON.parse(raw) as StockingRequestBody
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
  return body
}

export function clearPending(key: string, body: StockingRequestBody, completedDraftKey?: string) {
  // 旧请求的迟到响应不能清掉新请求或新草稿。
  if (readPending(key, body.expected_applicant_open_id)?.request_id !== body.request_id) return
  if (completedDraftKey) sessionStorage.removeItem(completedDraftKey)
  sessionStorage.removeItem(key)
}
