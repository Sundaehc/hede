export const MAX_SIZES = 32
const MAX_PAIRS = 2147483647
export type SizeQuantity = { size: string; quantity: number }
export type SizeDetail = {
  line_no: number
  goods_no: string
  quantity: number
  style_no: string | null
  size_breakdown: (SizeQuantity & { ratio: number })[]
}
export type SizeDraft = { size: string; value: string }[]
export type SizeDrafts = Record<string, SizeDraft>
export const defaultSizes: SizeDraft = ["34", "35", "36", "37", "38", "39", "40"].map(size => ({ size, value: "" }))
export const sizeDraftKey = (row: { line_no: number; revision: number }) => `${row.line_no}:${row.revision}`

// 尺码是标识，按十进制文本核对，避免长数字转换为浮点数后串码。
export function normalizeSize(value: string) {
  const label = typeof value === "string" ? value.trim() : ""
  if (!label || label.length > 16) return ""
  if (/^[A-Za-z]+$/.test(label)) return label.toUpperCase()
  if (!/^\d+(?:\.\d+)?$/.test(label)) return ""
  const [whole, fraction = ""] = label.split(".")
  const decimals = fraction.replace(/0+$/, "")
  return whole.replace(/^0+(?=\d)/, "") + (decimals ? `.${decimals}` : "")
}

export function checkSizeDraft(draft: SizeDraft, quantity: number) {
  const entries: SizeQuantity[] = []
  let total = 0
  let invalidSize = ""
  for (const { size, value } of draft) {
    if (value === "") continue
    if (!/^\d+$/.test(value) || Number(value) > MAX_PAIRS) {
      invalidSize ||= size
      continue
    }
    total += Number(value)
    entries.push({ size, quantity: Number(value) })
  }
  const error = invalidSize ? `${invalidSize} 码请填 0 至 ${MAX_PAIRS} 的整数`
    : entries.length > MAX_SIZES ? `最多填写 ${MAX_SIZES} 个尺码`
    : total > quantity ? `超出 ${total - quantity} 双`
    : total < quantity ? `还差 ${quantity - total} 双` : ""
  return { entries, total, invalidSize, error }
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

// 仅新提交与新回执使用严格格式，历史商品详情继续允许缺失的配码和文本比例。
export function validBreakdown(rows: SizeQuantity[], quantity?: number, receipt = false) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_SIZES) return false
  const labels = new Set<string>()
  let total = 0
  let divisor = 0
  for (const row of rows) {
    const size = normalizeSize(row?.size)
    if (!size || labels.has(size) || !Number.isSafeInteger(row.quantity) || row.quantity < 0 || row.quantity > MAX_PAIRS ||
        (!receipt && Object.keys(row).length !== 2)) return false
    labels.add(size)
    total += row.quantity
    divisor = gcd(divisor, row.quantity)
  }
  return total > 0 && total <= MAX_PAIRS && (quantity === undefined || total === quantity) &&
    (!receipt || rows.every(row => "ratio" in row && row.ratio === row.quantity / divisor))
}

export function validSizeDetails(details: SizeDetail[], count: number) {
  return Array.isArray(details) && count >= 1 && count <= 200 && details.length === count && details.every((row, i) =>
    row?.line_no === i + 1 && typeof row.goods_no === "string" && !!row.goods_no.trim() && Number.isSafeInteger(row.quantity) &&
    (row.style_no === null || (typeof row.style_no === "string" && !!row.style_no.trim())) &&
    validBreakdown(row.size_breakdown, row.quantity, true))
}

export function sameBreakdown(actual: SizeQuantity[], expected: SizeQuantity[]) {
  return actual.length === expected.length && actual.every((row, i) =>
    normalizeSize(row.size) === normalizeSize(expected[i].size) && row.quantity === expected[i].quantity)
}
