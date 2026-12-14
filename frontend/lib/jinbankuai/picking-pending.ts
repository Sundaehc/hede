import type { BuyerSourceItem, PickingDecisionRequest } from "./types"

export type PickingSourceReference = Pick<
  BuyerSourceItem,
  | "source_key"
  | "source_record_uuid"
  | "source_revision"
  | "permanent_style_id"
  | "decision"
>

export interface PendingPickingWrite {
  source_key: string
  source_record_uuid: string
  body: PickingDecisionRequest
}

const KEY = "jinbankuai:picking-pending:v1"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 仅保存待核对写请求；绝不代表服务端已保存或节点已通过。 */
export function readPendingPickingWrites(): PendingPickingWrite[] {
  const raw = sessionStorage.getItem(KEY)
  if (!raw) return []
  const values: unknown = JSON.parse(raw)
  if (
    !Array.isArray(values) ||
    !values.every((value: unknown) => {
      if (!value || typeof value !== "object") return false
      const item = value as Partial<PendingPickingWrite>
      return (
        typeof item.source_key === "string" &&
        typeof item.source_record_uuid === "string" &&
        UUID.test(item.source_record_uuid) &&
        item.body?.decision === "accept" &&
        Number.isSafeInteger(item.body.expected_revision) &&
        item.body.expected_revision >= 0 &&
        UUID.test(item.body.expected_permanent_style_id) &&
        UUID.test(item.body.request_id)
      )
    })
  )
    throw new Error("待核对请求读取失败，请联系管理员核对，暂勿重新提交")
  return values as PendingPickingWrite[]
}

export function writePendingPickingWrites(values: PendingPickingWrite[]) {
  if (values.length) sessionStorage.setItem(KEY, JSON.stringify(values))
  else sessionStorage.removeItem(KEY)
}

/** 局域网 HTTP 下 randomUUID 可能不可用，getRandomValues 仍可产生随机请求键。 */
export function newPickingRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function pendingSourceReference(
  pending: PendingPickingWrite,
): PickingSourceReference {
  return {
    source_key: pending.source_key,
    source_record_uuid: pending.source_record_uuid,
    source_revision: pending.body.expected_revision,
    permanent_style_id: pending.body.expected_permanent_style_id,
  }
}
