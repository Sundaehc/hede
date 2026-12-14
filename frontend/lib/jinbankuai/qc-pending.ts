import type { QcAssignmentResult } from "./qc-registration-types"

export interface PendingQcAssignment {
  permanentId: string
  styleNo: string
  requestId: string
  qcId: string
  purchaseToken: string
  correctionReason?: string
  revision?: number
  accountId?: string
}

const STORAGE_KEY = "jinbankuai:qc-pending:v1"
export const QC_PENDING_CHANGED = "jinbankuai:qc-pending-changed"

export function readPendingQcAssignments(): PendingQcAssignment[] {
  const raw = sessionStorage.getItem(STORAGE_KEY)
  if (!raw) return []
  const entries: unknown = JSON.parse(raw)
  if (
    !Array.isArray(entries) ||
    !entries.every((value: unknown) => {
      if (!value || typeof value !== "object") return false
      const entry = value as Partial<PendingQcAssignment>
      return [
        entry.permanentId,
        entry.styleNo,
        entry.requestId,
        entry.qcId,
        entry.purchaseToken,
      ].every((part) => typeof part === "string" && part.length > 0) &&
        (entry.revision === undefined || Number.isSafeInteger(entry.revision)) &&
        (entry.correctionReason === undefined || (typeof entry.correctionReason === "string" && !!entry.correctionReason.trim())) &&
        (entry.accountId === undefined || (typeof entry.accountId === "string" && !!entry.accountId))
    })
  ) {
    throw new Error("无法读取上次分配记录。请联系管理员核对，暂勿重复分配。")
  }
  return entries as PendingQcAssignment[]
}

export function savePendingQcAssignment(entry: PendingQcAssignment) {
  const entries = readPendingQcAssignments()
  if (entries.some((item) => item.permanentId === entry.permanentId))
    throw new Error("该款已有待核对的分配请求，请先核对。")
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...entries, entry]))
  window.dispatchEvent(new Event(QC_PENDING_CHANGED))
}

export function forgetPendingQcAssignment(requestId: string) {
  const entries = readPendingQcAssignments().filter(
    (item) => item.requestId !== requestId,
  )
  if (entries.length)
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  else sessionStorage.removeItem(STORAGE_KEY)
  window.dispatchEvent(new Event(QC_PENDING_CHANGED))
}

export function matchesQcAssignment(
  result: QcAssignmentResult,
  pending: PendingQcAssignment,
) {
  return (
    result.request_id === pending.requestId &&
    result.permanent_style_id === pending.permanentId &&
    result.qc.id === pending.qcId &&
    result.purchase_context.token === pending.purchaseToken &&
    result.correction_reason === pending.correctionReason &&
    (pending.accountId === undefined || result.actor.id === pending.accountId) &&
    (pending.revision === undefined || result.revision === pending.revision + 1)
  )
}
