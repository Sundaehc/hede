import type { CurrentUser } from "./types"
import type { SupplierOption } from "./suppliers"

/** 本机图文草稿。这里的 ID 只定位浏览器草稿，不是永久身份号或服务端来源号。 */
export interface BuyerDraftImage {
  id: string
  name: string
  type: string
  size: number
  blob: Blob
}

export interface BuyerSubmissionDraft {
  id: string
  name: string
  /** 从 /auth/me 读取的本机账号快照，不是服务端审计。旧稿没有此字段。 */
  buyer: CurrentUser | null
  /** 仅保留旧稿手填资料，不作为账号身份，也不再允许手填。 */
  buyer_label?: string
  supplier?: SupplierOption | null
  text: string
  images: BuyerDraftImage[]
  created_at: string
  updated_at: string
  revision: number
  submission?: {
    request_id: string
    server_id: string
    state: "pending" | "submitted"
    /** 按本机选图顺序保存服务端返回的站内地址，不保存 US3 临时签名。 */
    asset_urls?: string[]
    source_record_uuid?: string | null
    /** 旧版未记录后端环境，只留本机记录，不能按当前环境回读或重发。 */
    legacy?: true
  }
}

export interface BuyerDraftSummary extends Omit<
  BuyerSubmissionDraft,
  "images"
> {
  image_count: number
}

const DATABASE = "jinbankuai-buyer-submission-drafts"
const LEGACY_METADATA = "drafts"
const LEGACY_IMAGES = "images"
const METADATA = "environment_drafts"
const IMAGES = "environment_images"

export const BUYER_DRAFT_IMAGE_LIMIT = 10
export const BUYER_DRAFT_IMAGE_BYTES = 10 * 1024 * 1024
export const BUYER_DRAFT_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"]

/** 手机通过局域网 HTTP 访问时 randomUUID 不一定可用。 */
export function newBuyerDraftId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("此浏览器无法保存本机草稿，请使用支持本地存储的浏览器"))
      return
    }
    const request = indexedDB.open(DATABASE, 2)
    let blocked = false
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion === 0) {
        request.result.createObjectStore(LEGACY_METADATA, { keyPath: "id" })
        request.result.createObjectStore(LEGACY_IMAGES, { keyPath: "draft_id" })
      }
      request.result.createObjectStore(METADATA, { keyPath: ["scope", "id"] })
        .createIndex("scope", "scope")
      request.result.createObjectStore(IMAGES, { keyPath: ["scope", "draft_id"] })
    }
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else {
        request.result.onversionchange = () => request.result.close()
        resolve(request.result)
      }
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => {
      blocked = true
      reject(new Error("本机草稿存储正在更新，请关闭其他提报页面后重试"))
    }
  })
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function buyerDraftError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "QuotaExceededError")
      return "本机存储空间不足，请减少图片或清理不需要的草稿后重试；当前填写内容仍保留"
    if (error.name === "SecurityError" || error.name === "InvalidStateError")
      return "浏览器阻止了本机存储，请检查隐私设置后重试；当前填写内容仍保留"
  }
  return error instanceof Error
    ? error.message
    : "无法访问本机草稿，请重试；当前填写内容仍保留"
}

function sortedDrafts(rows: BuyerDraftSummary[]) {
  return rows
    .map((row) => ({ ...row, buyer: row.buyer ?? null }))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
}

export async function listBuyerSubmissionDrafts(scope: string): Promise<BuyerDraftSummary[]> {
  const database = await openDatabase()
  try {
    // 图片单独保存；草稿箱不读取所有图片文件。
    return sortedDrafts(await readRequest(
      database.transaction(METADATA).objectStore(METADATA).index("scope").getAll(scope),
    ))
  } finally {
    database.close()
  }
}

export async function listUnassignedBuyerDrafts(accountId: string): Promise<BuyerDraftSummary[]> {
  const database = await openDatabase()
  try {
    const rows: BuyerDraftSummary[] = await readRequest(
      database.transaction(LEGACY_METADATA).objectStore(LEGACY_METADATA).getAll(),
    )
    return sortedDrafts(rows.filter((row) => !row.buyer || row.buyer.open_id === accountId))
  } finally {
    database.close()
  }
}

/** 逐份归类；新旧位置在同一事务内切换，失败时保留原草稿和图片。 */
export async function assignBuyerDraftEnvironment(
  scope: string,
  id: string,
  expectedRevision: number,
  actor: CurrentUser,
) {
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction([LEGACY_METADATA, LEGACY_IMAGES, METADATA, IMAGES], "readwrite")
      const previousDrafts = tx.objectStore(LEGACY_METADATA)
      const previousImages = tx.objectStore(LEGACY_IMAGES)
      let failure: unknown
      const abort = (error: unknown) => {
        failure = error
        tx.abort()
      }
      const metaRequest = previousDrafts.get(id)
      metaRequest.onsuccess = () => {
        const draft = metaRequest.result as BuyerDraftSummary | undefined
        if (!draft || draft.revision !== expectedRevision) {
          abort(new Error("旧草稿已归类或有变化，请刷新草稿箱后核对"))
          return
        }
        if (!actor.open_id || (draft.buyer && draft.buyer.open_id !== actor.open_id)) {
          abort(new Error("请使用这份草稿的原飞书账号归类"))
          return
        }
        const imageRequest = previousImages.get(id)
        imageRequest.onsuccess = () => {
          const media = imageRequest.result as { images: BuyerDraftImage[] } | undefined
          if (!media || media.images.length !== draft.image_count) {
            abort(new Error("旧草稿的图片记录不完整，原草稿已保留"))
            return
          }
          try {
            tx.objectStore(METADATA).add({
              ...draft,
              scope,
              submission: draft.submission ? { ...draft.submission, legacy: true } : undefined,
            })
            tx.objectStore(IMAGES).add({ scope, draft_id: id, images: media.images })
            previousDrafts.delete(id)
            previousImages.delete(id)
          } catch (error) {
            abort(error)
          }
        }
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(failure ?? tx.error)
    })
  } finally {
    database.close()
  }
}

export async function getBuyerSubmissionDraft(
  scope: string,
  id: string,
): Promise<BuyerSubmissionDraft> {
  const database = await openDatabase()
  try {
    const transaction = database.transaction([METADATA, IMAGES])
    const [metadata, media]: [
      BuyerDraftSummary | undefined,
      { images: BuyerDraftImage[] } | undefined,
    ] = await Promise.all([
      readRequest(transaction.objectStore(METADATA).get([scope, id])),
      readRequest(transaction.objectStore(IMAGES).get([scope, id])),
    ])
    if (!metadata || !media)
      throw new Error("这份草稿已删除或图片记录缺失，请刷新草稿箱后核对")
    const { image_count: count, ...draft } = metadata
    if (media.images.length !== count)
      throw new Error("草稿的图片记录不完整，请联系管理员核对，暂勿覆盖保存")
    return { ...draft, buyer: draft.buyer ?? null, images: media.images }
  } finally {
    database.close()
  }
}

export async function saveBuyerSubmissionDraft(
  scope: string,
  draft: BuyerSubmissionDraft,
  expectedRevision: number | null,
  actor: CurrentUser,
): Promise<BuyerSubmissionDraft> {
  if (!actor.open_id || draft.buyer?.open_id !== actor.open_id)
    throw new Error(
      "买手账号不一致，请使用原飞书账号，或明确复制为自己的新草稿",
    )
  if (!draft.name.trim() && !draft.text.trim() && !draft.images.length && !draft.supplier)
    throw new Error("请先添加图片、选择工厂或填写文字，再保存草稿")
  const database = await openDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction([METADATA, IMAGES], "readwrite")
      let failure: unknown = null
      let saved: BuyerSubmissionDraft
      const request = transaction.objectStore(METADATA).get([scope, draft.id])
      request.onsuccess = () => {
        const current = request.result as BuyerDraftSummary | undefined
        if ((current?.revision ?? null) !== expectedRevision) {
          failure = new Error(
            "草稿已在另一窗口修改或删除，请保留当前内容，刷新草稿箱后重新打开核对",
          )
          transaction.abort()
          return
        }
        if (current && current.buyer?.open_id !== actor.open_id) {
          failure = new Error(
            "旧稿或其他账号的草稿不能直接改归当前账号，请复制为自己的新草稿",
          )
          transaction.abort()
          return
        }
        const now = new Date().toISOString()
        saved = {
          ...draft,
          buyer: current?.buyer ?? draft.buyer,
          created_at: current?.created_at ?? now,
          updated_at: now,
          revision: (current?.revision ?? 0) + 1,
        }
        try {
          const { images, ...metadata } = saved
          transaction
            .objectStore(METADATA)
            .put({ ...metadata, scope, image_count: images.length })
          transaction.objectStore(IMAGES).put({ scope, draft_id: saved.id, images })
        } catch (error) {
          failure = error
          transaction.abort()
        }
      }
      transaction.oncomplete = () => resolve(saved)
      transaction.onabort = () => reject(failure ?? transaction.error)
      transaction.onerror = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

export async function deleteBuyerSubmissionDraft(
  scope: string,
  id: string,
  expectedRevision: number,
  actor: CurrentUser | null,
) {
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction([METADATA, IMAGES], "readwrite")
      let conflict: Error | null = null
      const key = [scope, id]
      const request = transaction.objectStore(METADATA).get(key)
      request.onsuccess = () => {
        const current = request.result as BuyerDraftSummary | undefined
        if (current?.buyer && current.buyer.open_id !== actor?.open_id) {
          conflict = new Error("请使用这份草稿的原飞书账号删除")
          transaction.abort()
          return
        }
        if (current && current.revision !== expectedRevision) {
          conflict = new Error(
            "草稿已在另一窗口更新，请刷新草稿箱后重新核对，未删除新内容",
          )
          transaction.abort()
          return
        }
        if (current?.submission?.state === "pending" && !current.submission.legacy) {
          conflict = new Error("请先核对提交结果，未删除本机草稿")
          transaction.abort()
          return
        }
        transaction.objectStore(METADATA).delete(key)
        transaction.objectStore(IMAGES).delete(key)
      }
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(conflict ?? transaction.error)
      transaction.onerror = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}
