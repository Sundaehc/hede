import type { FeishuOwner, PageData, StyleImage, StyleItem } from "./types"

export interface PricingNode {
  node: string
  node_no: string
  status: string
  revision: number | null
  enter_time: string | null
  completed_at: string | null
  actor: Partial<FeishuOwner> | null
  data: Record<string, unknown> | null
  can_correct?: boolean
}

interface PricingCorrection {
  request_id: string
  occurred_at: string
  actor: Partial<FeishuOwner>
  reason: string
  before: string | null
  after: string | null
}

export interface PricingWorkflow {
  workflow_version: number
  migration_required: boolean
  forward_blockers: string[]
  nodes: PricingNode[]
  pricing_corrections?: PricingCorrection[]
}

export interface PricingProduct {
  style: StyleItem
  workflow: PricingWorkflow
}

export type PricingFilter = "all" | "unpriced" | "priced"

/** 全量清单预接入模型，待后端按对接文档交付；不在前端推算建档或定价事实。 */
export interface PricingCatalogItem {
  permanent_style_id: string
  style_no: string
  image: StyleImage | null
  brand_name: string | null
  factory: string | null
  cost: string | null
  archive_completed_at: string | null
  pricing_status: Exclude<PricingFilter, "all">
  price: string | null
  priced_at: string | null
  priced_by: Partial<FeishuOwner> | null
}

export interface PricingCatalogQuery {
  pricing_status: PricingFilter
  style_no?: string
  permanent_style_id?: string
  page: number
  page_size: number
}

export type PricingCatalogPage = PageData<PricingCatalogItem>

export interface PricingRequest {
  request_id: string
  expected_revision: number
  event_type: "price_confirmed"
  payload: { price: string; evidence: string; correction_reason?: string }
}

export interface PricingResult {
  request_id: string
  permanent_style_id: string
  style_no: string
  event_type: "price_confirmed"
  node: "定价"
  status: "passed"
  revision: number
  occurred_at: string
  actor: Partial<FeishuOwner>
  evidence: string
  price?: string
  correction_reason?: string
  replayed: boolean
}

export function pricingUnavailableReason(product: PricingProduct, correcting = false) {
  if (
    product.workflow.workflow_version !== 2 ||
    product.workflow.migration_required
  )
    return "历史流程需要人工核对后接入定价。"
  if (!product.style.permanent_style_id)
    return "该款缺少永久身份，请先核对商品档案。"
  const archive = product.workflow.nodes.find((node) => node.node === "建档")
  if (archive?.status !== "passed") return "该款尚未通过建档。"
  const pricing = product.workflow.nodes.find((node) => node.node === "定价")
  if (product.style.flow_status === "已取消") return "该款流程已取消。"
  if (correcting) return pricing?.can_correct ? null : "当前定价记录不可更正。"
  if (pricing?.status === "passed") return "该款已有定价记录。"
  if (product.workflow.forward_blockers.length)
    return "审版未通过，请先处理审版结果。"
  if (!pricing || pricing.status !== "active" || pricing.revision == null)
    return "定价环节尚未开启，请先核对流程。"
  return null
}

/** 金额按十进制字符串提交，避免浮点运算或科学计数法改变用户输入。 */
export function normalizePricingAmount(input: string): string | null {
  const value = input.trim()
  if (!/^\d{1,15}(?:\.\d{1,2})?$/.test(value) || !/[1-9]/.test(value))
    return null
  const [integer, decimal = ""] = value.split(".")
  return integer.replace(/^0+(?=\d)/, "") + "." + decimal.padEnd(2, "0")
}

export interface PendingPricing {
  permanentId: string
  styleNo: string
  body: PricingRequest
}

const KEY = "jinbankuai:pricing-pending:v1"
export const PRICING_PENDING_CHANGED = "jinbankuai:pricing-pending-changed"

export function readPendingPricing(): PendingPricing[] {
  const raw = sessionStorage.getItem(KEY)
  if (!raw) return []
  const value: unknown = JSON.parse(raw)
  if (
    !Array.isArray(value) ||
    !value.every((entry: unknown) => {
      if (!entry || typeof entry !== "object") return false
      const item = entry as Partial<PendingPricing>
      return (
        typeof item.permanentId === "string" &&
        typeof item.styleNo === "string" &&
        item.body?.event_type === "price_confirmed" &&
        typeof item.body.request_id === "string" &&
        Number.isSafeInteger(item.body.expected_revision) &&
        typeof item.body.payload?.evidence === "string" &&
        (item.body.payload.correction_reason === undefined ||
          (typeof item.body.payload.correction_reason === "string" && !!item.body.payload.correction_reason.trim())) &&
        typeof item.body.payload.price === "string" &&
        normalizePricingAmount(item.body.payload.price) ===
          item.body.payload.price
      )
    })
  )
    throw new Error("待核对的定价请求读取失败，请联系管理员核对。")
  return value as PendingPricing[]
}

export function savePendingPricing(entry: PendingPricing) {
  const entries = readPendingPricing()
  if (entries.some((item) => item.permanentId === entry.permanentId))
    throw new Error("该款已有待核对的定价请求，请先回读结果。")
  sessionStorage.setItem(KEY, JSON.stringify([...entries, entry]))
  window.dispatchEvent(new Event(PRICING_PENDING_CHANGED))
}

export function removePendingPricing(requestId: string) {
  const entries = readPendingPricing().filter(
    (entry) => entry.body.request_id !== requestId,
  )
  if (entries.length) sessionStorage.setItem(KEY, JSON.stringify(entries))
  else sessionStorage.removeItem(KEY)
  window.dispatchEvent(new Event(PRICING_PENDING_CHANGED))
}
