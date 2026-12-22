import { ApiError, request } from "./api"
import { newPickingRequestId } from "./picking-pending"

interface Owner {
  open_id: string
  name: string | null
}

export interface SubmittedBuyerStyle {
  draft_uuid: string
  permanent_style_id: string | null
  title: string | null
  remark: string
  supplier_name: string | null
  cover: string | null
  submitted_at: string | null
  uploader_name: string | null
  owner: Owner
  owner_revision: number
  revision: number
}

interface SubmittedPage {
  items: SubmittedBuyerStyle[]
  page: number
  page_size: number
  total: number
  can_assign: boolean
}

export interface OwnerChange {
  draft_uuid: string
  request_id: string
  expected_revision: number
  expected_owner_revision: number
  expected_actor_open_id: string
  owner_open_id: string
}

interface Receipt {
  draft_uuid: string
  request_id: string
  expected_revision: number
  expected_owner_revision: number
  owner_revision: number
  owner: Owner
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const version = (value: number, min: number) => Number.isSafeInteger(value) && value >= min

export async function listSubmittedBuyerStyles(q: string, page: number, pageSize: number, signal: AbortSignal): Promise<SubmittedPage> {
  const query = new URLSearchParams({ q, page: String(page), page_size: String(pageSize) })
  const data: SubmittedPage = await request<SubmittedPage>(`/buyer-owners?${query}`, { signal })
  if (!Array.isArray(data?.items) || data.page !== page || data.page_size !== pageSize ||
    typeof data.can_assign !== "boolean" || !version(data.total, data.items.length) ||
    data.items.some(row => !uuid.test(row?.draft_uuid) || !row.owner?.open_id ||
      !version(row.revision, 1) || !version(row.owner_revision, 0) ||
      (row.cover != null && !/^\/api\/jinbankuai\/buyer-assets\/[a-f0-9]{64}$/.test(row.cover)))) {
    throw new ApiError("已提报清单不完整，请重新读取。", 502)
  }
  return data
}

export function newOwnerChange(row: SubmittedBuyerStyle, actor: string, owner: string): OwnerChange {
  return { draft_uuid: row.draft_uuid, request_id: newPickingRequestId(), expected_revision: row.revision,
    expected_owner_revision: row.owner_revision, expected_actor_open_id: actor, owner_open_id: owner }
}

/** 按账号和环境隔离，只保留尚未确认的请求。回读时绝不重发写入。 */
export function readOwnerChange(key: string, accountId: string): OwnerChange | null {
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
  const value: OwnerChange = JSON.parse(raw)
  if (!uuid.test(value?.draft_uuid) || !uuid.test(value.request_id) || !value.owner_open_id ||
    value.expected_actor_open_id !== accountId || !version(value.expected_revision, 1) ||
    !version(value.expected_owner_revision, 0)) throw new Error("请核对上次的操作记录。")
  return value
}

export function saveOwnerChange(key: string, change: OwnerChange) {
  if (readOwnerChange(key, change.expected_actor_open_id)) throw new Error("请先核对上次的操作记录。")
  sessionStorage.setItem(key, JSON.stringify(change))
}

export function clearOwnerChange(key: string, change: OwnerChange) {
  if (readOwnerChange(key, change.expected_actor_open_id)?.request_id === change.request_id) sessionStorage.removeItem(key)
}

export async function confirmOwnerChange(change: OwnerChange, readOnly: boolean): Promise<Receipt> {
  const { draft_uuid, ...body } = change
  const signal = AbortSignal.timeout(20000)
  const result = await (readOnly
    ? request<Receipt>(`/buyer-owners/requests/${encodeURIComponent(change.request_id)}`, { signal })
    : request<Receipt>(`/buyer-owners/${encodeURIComponent(draft_uuid)}`, { method: "PUT", body: JSON.stringify(body), signal }))
  if (result?.draft_uuid !== draft_uuid || result.request_id !== change.request_id ||
    result.expected_revision !== change.expected_revision || result.expected_owner_revision !== change.expected_owner_revision ||
    result.owner?.open_id !== change.owner_open_id || !result.owner.name ||
    result.owner_revision !== change.expected_owner_revision + 1) {
    throw new ApiError("回执与本次修改不一致，请核对操作记录。", 502)
  }
  return result
}
