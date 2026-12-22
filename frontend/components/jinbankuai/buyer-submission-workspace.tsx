"use client"

import { useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState } from "react"
import {
  Camera,
  Check,
  ChevronDown,
  Copy,
  FileImage,
  ImagePlus,
  LoaderCircle,
  Plus,
  RefreshCw,
  Save,
  Send,
  Trash2,
  X,
} from "lucide-react"
import { Badge } from "@/components/jinbankuai/ui/badge"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"
import { MobilePageHeader } from "@/components/jinbankuai/ui/mobile-page-header"
import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { ZoomableImage } from "@/components/jinbankuai/ui/zoomable-image"
import { ProductCardImagePlaceholder, ProductCardStatus, StyleCardGrid, StyleListCard, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import { SupplierPicker } from "@/components/jinbankuai/supplier-picker"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import type { CurrentUser } from "@/lib/jinbankuai/types"
import { ApiError, uploadBuyerSubmissionImage, createBuyerSubmissionDraft, submitBuyerSubmission, getBuyerSubmissionResult, getServerBuyerSubmissionDraft, getBuyerSource } from "@/lib/jinbankuai/api"
import { ActivityLogButton } from "@/components/jinbankuai/activity-log"
import { SubmittedBuyerStyles } from "./buyer-submission-owners"
import {
  BUYER_DRAFT_IMAGE_LIMIT,
  assignBuyerDraftEnvironment,
  buyerDraftError,
  deleteBuyerSubmissionDraft,
  getBuyerSubmissionDraft,
  listBuyerSubmissionDrafts,
  listUnassignedBuyerDrafts,
  newBuyerDraftId,
  saveBuyerSubmissionDraft,
  type BuyerDraftImage,
  type BuyerDraftSummary,
  type BuyerSubmissionDraft,
} from "@/lib/jinbankuai/buyer-submission-drafts"
import { prepareBuyerDraftImage } from "@/lib/jinbankuai/buyer-submission-images"
import { submittedBuyerAssetUrl } from "@/lib/jinbankuai/buyer-media"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { cn } from "@/lib/jinbankuai/utils"
import { registerWorkspaceHistoryGuard, registerWorkspaceNavigationGuard } from "@/lib/jinbankuai/workspace-history-guard"

type Intent =
  | { type: "new" }
  | { type: "open"; id: string }
  | { type: "navigate"; href: string }
  | { type: "workspace"; proceed: () => void }
  | { type: "traverse"; key: string }
type Operation = "save" | "open" | "images" | "delete" | "submit" | "check" | "assign"

// TypeScript's DOM definitions do not yet include the Navigation API in this project.
type HistoryNavigation = EventTarget & { traverseTo: (key: string) => { finished: Promise<unknown> } }
type HistoryNavigateEvent = Event & {
  navigationType: string
  canIntercept: boolean
  destination: { key: string; sameDocument: boolean; url: string }
}
function browserNavigation() {
  return (window as Window & { navigation?: HistoryNavigation }).navigation
}

function emptyDraft(): BuyerSubmissionDraft {
  return {
    id: newBuyerDraftId(),
    name: "",
    buyer: null,
    text: "",
    images: [],
    created_at: "",
    updated_at: "",
    revision: 0,
  }
}

function draftName(draft: {
  name: string
  text: string
  buyer?: CurrentUser | null
}) {
  return (
    draft.name.trim() ||
    draft.text.trim().split("\n")[0]?.slice(0, 40) ||
    (draft.buyer?.name ? `${draft.buyer.name}的选款草稿` : "未命名选款草稿")
  )
}

/** 已提报的封面优先使用服务器缩略图，草稿与离线回退才读取本机照片。 */
function DraftCardCover({ scope, item }: { scope: string; item: BuyerDraftSummary }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined")
  const [remote, setRemote] = useState(() => submittedBuyerAssetUrl(item.submission, 0))
  const [local, setLocal] = useState<string | false | null>(null)
  const cover = remote ? `${remote}?thumbnail=true` : local

  useEffect(() => {
    const node = ref.current
    if (!node || visible || remote) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: "80px" })
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible, remote])

  useEffect(() => {
    if (!visible || remote) return
    let active = true
    let objectUrl: string | null = null
    void getBuyerSubmissionDraft(scope, item.id).then((saved) => {
      if (!active) return
      if (saved.revision !== item.revision || saved.buyer?.open_id !== item.buyer?.open_id || !saved.images[0]) {
        setLocal(false)
        return
      }
      objectUrl = URL.createObjectURL(saved.images[0].blob)
      setLocal(objectUrl)
    }).catch(() => { if (active) setLocal(false) })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [scope, item.id, item.revision, item.buyer?.open_id, visible, remote])

  return (
    <div ref={ref} className="grid size-full min-h-0 min-w-0">
      {cover === null ? <Skeleton aria-hidden="true" className="size-full" />
        : cover === false ? <ProductCardImagePlaceholder>鞋图加载失败</ProductCardImagePlaceholder>
          : <ZoomableImage src={cover} previewSrc={remote} alt={`${draftName(item)} 的封面`} loading="lazy" width={320} height={240}
              className="size-full object-contain" onError={() => remote ? setRemote(null) : setLocal(false)} />}
    </div>
  )
}

function ImageTile({
  image,
  assetUrl,
  index,
  busy,
  readOnly,
  onRemove,
  onCover,
  onPreview,
}: {
  image: BuyerDraftImage
  assetUrl: string | null
  index: number
  busy: boolean
  readOnly: boolean
  onRemove: () => void
  onCover: () => void
  onPreview: (url: string) => void
}) {
  const [remoteFailed, setRemoteFailed] = useState(false)
  const [local, setLocal] = useState<string | null>(null)
  const remote = remoteFailed ? null : assetUrl
  const url = remote ?? local
  const attachPhoto = useCallback((element: HTMLLIElement | null) => {
    if (!element || remote) return
    const value = URL.createObjectURL(image.blob)
    setLocal(value)
    return () => URL.revokeObjectURL(value)
  }, [image.blob, remote])
  return (
    <li ref={attachPhoto} className="min-w-0">
      <div className="bg-muted group relative overflow-hidden rounded-lg">
        <button
          type="button"
          disabled={!url || busy}
          onClick={() => url && onPreview(url)}
          aria-label={`放大图片 ${image.name}`}
          className="focus-visible:ring-ring block aspect-square w-full cursor-zoom-in rounded-lg focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
        >
          {url && (
            <ZoomableImage
              src={remote ? `${remote}?thumbnail=true` : url}
              previewSrc={url}
              onError={() => { if (remote) setRemoteFailed(true) }}
              alt={image.name}
              className="size-full object-contain"
            />
          )}
        </button>
        {index === 0 && (
          <span className="bg-card/95 absolute top-2 left-2 rounded px-2 py-1 text-xs font-medium">
            首图
          </span>
        )}
        <button
          type="button"
          disabled={busy || readOnly}
          onClick={onRemove}
          aria-label={`移除图片 ${image.name}`}
          className="bg-card/95 hover:bg-muted focus-visible:ring-ring absolute top-1 right-1 grid size-11 place-items-center rounded-lg focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
      <p className="mt-2 truncate text-xs" title={image.name}>
        {image.name}
      </p>
      <div className="text-muted-foreground mt-1 flex flex-wrap items-center justify-between gap-1 text-xs">
        <span className="tabular">
          {(image.size / 1024 / 1024).toFixed(1)} MB
        </span>
        {index > 0 && !readOnly && (
          <button
            type="button"
            disabled={busy}
            onClick={onCover}
            className="hover:text-foreground focus-visible:ring-ring min-h-11 rounded px-2 underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
          >
            设为首图
          </button>
        )}
      </div>
    </li>
  )
}

export function BuyerSubmissionWorkspace({ scope, environment }: { scope: string; environment: string }) {
  const router = useRouter()
  const { state: session, recheck: readAccount } = useAuthSession()
  const account = session.status === "authenticated" ? session.user : null
  const canManageDrafts = account?.allowed_actions?.includes("buyer-submissions:edit") === true
  const accountId = account?.open_id
  const accountStatus =
    session.status === "authenticated" ? "ready" : session.status
  const [draft, setDraft] = useState<BuyerSubmissionDraft>(emptyDraft)
  const [drafts, setDrafts] = useState<BuyerDraftSummary[]>([])
  const [unassigned, setUnassigned] = useState<{ owner: string; rows: BuyerDraftSummary[] } | null>(null)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [assignmentError, setAssignmentError] = useState<string | null>(null)
  const [imageErrors, setImageErrors] = useState<string[]>([])
  const [notice, setNotice] = useState("")
  const [dirty, setDirty] = useState(false)
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [draftListMode, setDraftListMode] = useState<StyleListMode>("table")
  const dirtyRef = useRef(false)
  const protectedEntry = useRef<{ url: string; state: unknown } | null>(null)
  const [operation, setOperation] = useState<Operation | null>(null)
  const operationRef = useRef<Operation | null>(null)
  const expectedRevision = useRef<number | null>(null)
  const [intent, setIntent] = useState<Intent | null>(null)
  const [deleting, setDeleting] = useState<BuyerDraftSummary | null>(null)
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(
    null,
  )
  const input = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)
  const listSequence = useRef(0)
  const busy = operation !== null
  const unassignedRows = unassigned && unassigned.owner === accountId ? unassigned.rows : []
  const canEdit =
    canManageDrafts &&
    accountStatus === "ready" &&
    !!account &&
    !!draft &&
    !draft.submission &&
    (draft.buyer?.open_id === account.open_id ||
      (!draft.buyer && draft.revision === 0))

  const loadDrafts = useCallback(() => {
    const sequence = ++listSequence.current
    const current = () => mounted.current && sequence === listSequence.current
    return listBuyerSubmissionDrafts(scope)
      .then((rows) => { if (current()) setDrafts(rows) })
      .catch((failure) => { if (current()) setListError(buyerDraftError(failure)) })
      .finally(() => { if (current()) setListLoading(false) })
  }, [scope])

  function refreshDrafts() {
    setListLoading(true)
    setListError(null)
    return loadDrafts()
  }

  const refreshUnassigned = useCallback(async () => {
    if (!accountId) return
    const rows = await listUnassignedBuyerDrafts(accountId)
    if (mounted.current) {
      setAssignmentError(null)
      setUnassigned({ owner: accountId, rows })
    }
  }, [accountId])

  useEffect(() => {
    mounted.current = true
    void loadDrafts()
    return () => {
      mounted.current = false
      listSequence.current += 1
    }
  }, [loadDrafts])

  useEffect(() => {
    void refreshUnassigned().catch((failure) => {
      if (mounted.current) setAssignmentError(buyerDraftError(failure))
    })
  }, [refreshUnassigned])

  async function assignDraft(item: BuyerDraftSummary) {
    if (!account || !begin("assign")) return
    setAssignmentError(null)
    try {
      const actor = await readAccount()
      if (!actor || actor.open_id !== account.open_id)
        throw new Error("请使用原飞书账号登录后再归类草稿")
      await assignBuyerDraftEnvironment(scope, item.id, item.revision, actor)
      setUnassigned((current) => current && { ...current, rows: current.rows.filter((row) => row.id !== item.id) })
      await refreshDrafts()
    } catch (failure) {
      if (mounted.current) setAssignmentError(buyerDraftError(failure))
    } finally {
      finish()
    }
  }

  function markDirty(value: boolean) {
    if (value) rememberHistoryEntry()
    else if (!operationRef.current) protectedEntry.current = null
    dirtyRef.current = value
    setDirty(value)
  }

  function rememberHistoryEntry() {
    protectedEntry.current ??= { url: window.location.href, state: window.history.state }
  }

  useEffect(() => {
    const navigation = browserNavigation()
    const beforeLeave = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current || operationRef.current) {
        event.preventDefault()
        event.returnValue = ""
      }
    }
    // 保护侧栏及普通站内链接，避免 Next 导航直接丢掉未保存图片。
    const beforeLink = (event: MouseEvent) => {
      if (!dirtyRef.current && !operationRef.current) return
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      if (!(event.target instanceof Element)) return
      const anchor = event.target.closest<HTMLAnchorElement>("a[href]")
      if (
        !anchor ||
        anchor.target === "_blank" ||
        anchor.hasAttribute("download")
      )
        return
      const url = new URL(anchor.href)
      if (
        url.origin !== window.location.origin ||
        url.href === window.location.href
      )
        return
      event.preventDefault()
      event.stopPropagation()
      if (operationRef.current) return
      setIntent({
        type: "navigate",
        href: url.pathname + url.search + url.hash,
      })
    }
    const beforeTraverse = (event: Event) => {
      const { navigationType, canIntercept, destination } = event as HistoryNavigateEvent
      if (navigationType !== "traverse" || !canIntercept || !event.cancelable ||
        !destination.sameDocument || !destination.key || destination.url === window.location.href ||
        (!dirtyRef.current && !operationRef.current)) return
      event.preventDefault()
      if (!operationRef.current && !document.querySelector("[data-auth-workspace][hidden]")) {
        setIntent({ type: "traverse", key: destination.key })
      }
    }
    // Older browsers only expose popstate, after the URL changes. Restore this
    // entry before Next handles the event if the user chooses to keep editing.
    const afterTraverse = (event: PopStateEvent) => {
      const entry = protectedEntry.current
      if (!entry || entry.url === window.location.href || (!dirtyRef.current && !operationRef.current)) return
      const blocked = operationRef.current || document.querySelector("[data-auth-workspace][hidden]")
      if (!blocked && window.confirm("当前草稿有未保存的修改。确定不保存并离开吗？")) {
        dirtyRef.current = false
        protectedEntry.current = null
        return
      }
      event.stopImmediatePropagation()
      window.history.pushState(entry.state, "", entry.url)
    }
    window.addEventListener("beforeunload", beforeLeave)
    document.addEventListener("click", beforeLink, true)
    navigation?.addEventListener("navigate", beforeTraverse)
    const unregisterHistoryGuard = registerWorkspaceHistoryGuard(afterTraverse)
    const unregisterNavigationGuard = registerWorkspaceNavigationGuard((proceed) => {
      if (operationRef.current) return
      if (dirtyRef.current) setIntent({ type: "workspace", proceed })
      else proceed()
    })
    return () => {
      window.removeEventListener("beforeunload", beforeLeave)
      document.removeEventListener("click", beforeLink, true)
      navigation?.removeEventListener("navigate", beforeTraverse)
      unregisterHistoryGuard()
      unregisterNavigationGuard()
    }
  }, [])

  function begin(value: Operation) {
    if (operationRef.current) return false
    rememberHistoryEntry()
    operationRef.current = value
    setOperation(value)
    return true
  }
  function finish() {
    operationRef.current = null
    if (!dirtyRef.current) protectedEntry.current = null
    if (mounted.current) setOperation(null)
  }

  function update(patch: Partial<BuyerSubmissionDraft>) {
    if (operationRef.current || !canEdit || !account) return
    setDraft((current) =>
      current
        ? { ...current, ...patch, buyer: current.buyer ?? account }
        : current,
    )
    markDirty(true)
    setNotice("")
    setError(null)
  }

  async function addImages(files: File[]) {
    if (
      !draft ||
      !canEdit ||
      !account ||
      files.length === 0 ||
      !begin("images")
    )
      return
    setImageErrors([])
    const added: BuyerDraftImage[] = []
    const errors: string[] = []
    let converted = 0
    const available = BUYER_DRAFT_IMAGE_LIMIT - draft.images.length
    try {
      for (const file of files) {
        if (added.length >= available) {
          errors.push(
            `每份草稿最多 ${BUYER_DRAFT_IMAGE_LIMIT} 张图片，其余未添加`,
          )
          break
        }
        try {
          const prepared = await prepareBuyerDraftImage(file)
          added.push(prepared.image)
          if (prepared.converted) converted += 1
        } catch (failure) {
          errors.push(
            `${file.name}：${failure instanceof Error ? failure.message : "无法读取图片，请换一张图片"}`,
          )
        }
      }
      if (!mounted.current) return
      if (added.length) {
        setDraft((current) =>
          current
            ? {
                ...current,
                buyer: current.buyer ?? account,
                images: [...current.images, ...added],
              }
            : current,
        )
        markDirty(true)
        setNotice(
          converted
            ? `${converted} 张 HEIC 已转为 JPG，最长边不超过 2560 像素；尚未保存。`
            : "",
        )
      }
      setImageErrors(errors)
    } finally {
      finish()
    }
  }

  async function save() {
    if (!draft || !canEdit || !account || !begin("save")) return false
    setError(null)
    setNotice("")
    try {
      const actor = await readAccount()
      if (!actor)
        throw new Error("未能确认飞书账号，当前内容仍保留；登录或重试后再保存")
      if (
        actor.open_id !== account.open_id ||
        (draft.buyer && draft.buyer.open_id !== actor.open_id)
      )
        throw new Error(
          "飞书账号已切换，未保存；请切回原账号，或复制为当前账号的新草稿",
        )
      const saved = await saveBuyerSubmissionDraft(
        scope,
        { ...draft, buyer: draft.buyer ?? actor },
        expectedRevision.current,
        actor,
      )
      if (!mounted.current) return false
      setDraft(saved)
      expectedRevision.current = saved.revision
      markDirty(false)
      setNotice(
        "已保存本机草稿，图片和文字可在本浏览器中再次打开；尚未提交待选款。",
      )
      await refreshDrafts()
      return true
    } catch (failure) {
      if (mounted.current) setError(buyerDraftError(failure))
      return false
    } finally {
      finish()
    }
  }

  async function perform(next: Intent) {
    if (operationRef.current) return
    if (next.type === "workspace") {
      markDirty(false)
      setIntent(null)
      next.proceed()
      return
    }
    if (next.type === "traverse") {
      const navigation = browserNavigation()
      if (!navigation) return
      const wasDirty = dirtyRef.current
      markDirty(false)
      setIntent(null)
      try {
        await navigation.traverseTo(next.key).finished
      } catch {
        if (mounted.current) {
          markDirty(wasDirty)
          setError("未能返回目标页面，请重试。")
        }
      }
      return
    }
    if (next.type === "navigate") {
      markDirty(false)
      setIntent(null)
      if (next.href.startsWith("/api/")) window.location.assign(next.href)
      else router.push(next.href)
      return
    }
    if (next.type === "new") {
      setDraft(emptyDraft())
      expectedRevision.current = null
    } else {
      if (!begin("open")) return
      try {
        const loaded = await getBuyerSubmissionDraft(scope, next.id)
        if (!mounted.current) return
        setDraft(loaded)
        expectedRevision.current = loaded.revision
      } catch (failure) {
        if (mounted.current) setError(buyerDraftError(failure))
        return
      } finally {
        finish()
      }
    }
    markDirty(false)
    setError(null)
    setImageErrors([])
    setNotice("")
    setPreview(null)
    setIntent(null)
    requestAnimationFrame(() =>
      titleInput.current?.focus({ preventScroll: true }),
    )
  }

  function requestIntent(next: Intent) {
    if (operationRef.current) return
    if (dirtyRef.current) setIntent(next)
    else void perform(next)
  }

  function copyDraft() {
    if (!draft || !account || accountStatus !== "ready" || operationRef.current)
      return
    setDraft({
      ...draft,
      id: newBuyerDraftId(),
      buyer: account,
      buyer_label: undefined,
      submission: undefined,
      revision: 0,
      created_at: "",
      updated_at: "",
    })
    expectedRevision.current = null
    markDirty(true)
    setError(null)
    setNotice("已复制为当前账号的新草稿，原稿仍保留；请保存。")
  }

  async function publish() {
    if (!draft || !canEdit || !account || !begin("submit")) return
    setError(null)
    setNotice("")
    try {
      if (draft.images.length === 0)
        throw new Error("请先添加至少一张鞋款照片，再提交待选款")
      const actor = await readAccount()
      if (!actor || actor.open_id !== account.open_id || (draft.buyer && draft.buyer.open_id !== actor.open_id))
        throw new Error("飞书账号已失效或切换，请使用原账号重新登录；内容仍保留")
      // 先把当前图文存入本机，再进行网络操作，避免失败时丢失。
      let saved = await saveBuyerSubmissionDraft(scope, { ...draft, buyer: draft.buyer ?? actor }, expectedRevision.current, actor)
      expectedRevision.current = saved.revision
      setDraft(saved)
      markDirty(false)
      const uploads = []
      for (const image of saved.images) uploads.push(await uploadBuyerSubmissionImage(image))
      if ((await readAccount())?.open_id !== actor.open_id)
        throw new Error("飞书账号已切换，尚未创建服务端草稿")
      const server = await createBuyerSubmissionDraft(saved.name, saved.text, uploads.map((item) => item.sha256), saved.supplier?.id)
      if (saved.supplier && server.supplier?.id !== saved.supplier.id)
        throw new Error("服务端未保留选中的工厂，尚未提交；请核对后端版本或重新选择工厂")
      if ((await readAccount())?.open_id !== actor.open_id)
        throw new Error("飞书账号已切换，尚未提交；服务端草稿已保留")
      // 后端 event_id 当前含来源 UUID，需给 64 字段预留长度；保留 80 位随机性。
      const requestId = newBuyerDraftId().replaceAll("-", "").slice(0, 20)
      // 持久化请求标识后才发起提交，关闭页面后仍能核对结果。
      saved = await saveBuyerSubmissionDraft(scope, {
        ...saved,
        submission: {
          request_id: requestId, server_id: server.draft_uuid, state: "pending",
          asset_urls: uploads.map((item) => item.url),
        },
      }, saved.revision, actor)
      expectedRevision.current = saved.revision
      setDraft(saved)
      await refreshDrafts()
      const result = await submitBuyerSubmission(server.draft_uuid, server.revision, requestId)
      if (result.state !== "submitted" || !result.source_record_uuid) throw new Error("提交结果不完整，请核对提交结果")
      saved = await saveBuyerSubmissionDraft(scope, { ...saved, submission: { ...saved.submission!, state: "submitted", source_record_uuid: result.source_record_uuid } }, saved.revision, actor)
      expectedRevision.current = saved.revision
      setDraft(saved)
      setNotice("提交成功，已进入待选款。")
      await refreshDrafts()
    } catch (failure) {
      if (mounted.current) setError(buyerDraftError(failure))
    } finally { finish() }
  }

  async function checkSubmission() {
    if (!draft?.submission || draft.submission.legacy || !account || !begin("check")) return
    setError(null)
    try {
      const actor = await readAccount()
      if (!actor || actor.open_id !== draft.buyer?.open_id) throw new Error("请使用原飞书账号核对提交结果")
      let result
      try {
        result = await getBuyerSubmissionResult(draft.submission.request_id)
      } catch (failure) {
        if (!(failure instanceof ApiError) || failure.status !== 404) throw failure
        // 后端可能已核对并用其他请求号恢复同一草稿；只读取，不重新提交。
        result = await getServerBuyerSubmissionDraft(draft.submission.server_id)
      }
      if (result.state !== "submitted" || result.draft_uuid !== draft.submission.server_id ||
          !result.source_record_uuid || result.created_by?.open_id !== actor.open_id)
        throw new Error("这份草稿尚未确认提交，请稍后再次核对，暂勿重新提交")
      const source = await getBuyerSource(result.source_record_uuid)
      if (source.source_record_uuid !== result.source_record_uuid ||
          source.source_key !== `manual:${result.draft_uuid}` || !source.active)
        throw new Error("提交来源尚未核实，请稍后再次核对")
      const saved = await saveBuyerSubmissionDraft(scope, { ...draft, submission: { ...draft.submission, state: "submitted", source_record_uuid: result.source_record_uuid } }, draft.revision, actor)
      expectedRevision.current = saved.revision
      setDraft(saved)
      setNotice("已核实提交成功，资料已进入待选款。")
      await refreshDrafts()
    } catch (failure) {
      setError(failure instanceof ApiError && failure.status === 404 ? "暂未查到提交结果，可能仍在处理中；请稍后再次核对，暂勿重新提交。" : buyerDraftError(failure))
    } finally { finish() }
  }

  async function deleteDraft() {
    if (!deleting || !begin("delete")) return
    setError(null)
    try {
      const actor = deleting.buyer ? await readAccount() : null
      if (deleting.buyer && actor?.open_id !== deleting.buyer.open_id)
        throw new Error("未删除；请使用这份草稿的原飞书账号")
      await deleteBuyerSubmissionDraft(scope, deleting.id, deleting.revision, actor)
      if (!mounted.current) return
      if (draft?.id === deleting.id) {
        setDraft(emptyDraft())
        expectedRevision.current = null
        markDirty(false)
        setImageErrors([])
      }
      setDeleting(null)
      setNotice("已删除这份本机草稿，未改变待选款资料。")
      await refreshDrafts()
    } catch (failure) {
      if (mounted.current) {
        setDeleting(null)
        setError(buyerDraftError(failure))
      }
    } finally {
      finish()
    }
  }

  const fieldClass =
    "border-border bg-background focus-visible:ring-ring w-full rounded-lg border px-3 text-base focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 sm:text-sm"

  return (
    <div className="app-content-wide [&_button]:min-h-11">
      <MobilePageHeader>
        <div className="flex w-full items-center justify-between gap-3">
          <div>
            <h1 className="page-title">买手提报</h1>
            <p className="page-subtitle mt-1">添加照片，可选择工厂并填写备注后提交</p>
          </div>
        </div>
      </MobilePageHeader>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm leading-relaxed">
          {account && !canManageDrafts
            ? "当前账号仅可查看提报，无法新增、修改、删除或提交草稿。"
            : "添加鞋款照片，按需选择工厂和填写备注。提交后进入待选款，默认由上传人负责，可在「已提报」中查看负责人。"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {accountId && <SubmittedBuyerStyles key={accountId} accountId={accountId} scope={scope} disabled={busy} />}
          <ActivityLogButton module="buyer" title="买手提报操作记录" />
        </div>
      </div>

      <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[16rem_minmax(0,1fr)]">
        <section
          className="surface-panel min-w-0 overflow-hidden"
          aria-labelledby="buyer-drafts-heading"
        >
          <header className="border-border flex items-center justify-between gap-2 px-4 py-3 xl:border-b">
            <div className="hidden xl:block">
              <h2 id="buyer-drafts-heading" className="text-sm font-semibold">
                本机草稿箱 · {environment}
              </h2>
              <p className="text-muted-foreground mt-1 text-xs">
                {listLoading
                  ? "正在读取…"
                  : listError
                    ? "暂时无法读取"
                    : `共 ${drafts.length} 份草稿`}
              </p>
            </div>
            <button
              type="button"
              className="focus-visible:ring-ring flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg text-left focus-visible:ring-2 focus-visible:outline-none xl:hidden"
              onClick={() => setDraftsOpen((value) => !value)}
              aria-expanded={draftsOpen}
              aria-controls="buyer-drafts-list"
            >
              <span className="text-sm font-medium">
                本机草稿箱 · {environment}{" "}
                <span className="text-muted-foreground font-normal">
                  {listLoading
                    ? "读取中…"
                    : listError
                      ? "读取失败"
                      : `（${drafts.length}）`}
                </span>
              </span>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "size-4 transition-transform duration-200 motion-reduce:transition-none",
                  draftsOpen && "rotate-180",
                )}
              />
            </button>
            <Button
              variant="ghost"
              className="min-w-11"
              disabled={listLoading || busy}
              onClick={() => {
                setAssignmentError(null)
                void refreshDrafts()
                void refreshUnassigned().catch((failure) => setAssignmentError(buyerDraftError(failure)))
              }}
              aria-label="刷新草稿箱"
            >
              <RefreshCw aria-hidden="true" className="size-4" />
            </Button>
          </header>
          <div
            id="buyer-drafts-list"
            className={cn("xl:block", !draftsOpen && "hidden")}
          >
            <div className="flex flex-col gap-2 p-3">
              <Button
                variant="outline"
                className="w-full"
                disabled={busy || !canManageDrafts}
                onClick={() => requestIntent({ type: "new" })}
              >
                <Plus aria-hidden="true" className="size-4" />
                新建草稿
              </Button>
              <StyleViewToggle mode={draftListMode} onChange={setDraftListMode} disabled={busy} />
            </div>
            {listLoading ? (
              <div className="space-y-3 px-4 pb-5" role="status">
                <span className="sr-only">读取本机草稿…</span>
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : listError ? (
              <div role="alert" className="space-y-3 px-4 pb-5 text-sm">
                <p className="text-danger break-words">{listError}</p>
                <Button variant="outline" onClick={() => void refreshDrafts()}>
                  重新读取
                </Button>
              </div>
            ) : drafts.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm">
                <FileImage
                  aria-hidden="true"
                  className="text-muted-foreground mx-auto mb-3 size-6"
                />
                <p>还没有保存的草稿</p>
                <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
                  添加图片或文字后保存，稍后可以继续编辑。
                </p>
              </div>
            ) : draftListMode === "cards" ? (
              <StyleCardGrid className="px-3 pb-3" label="本机草稿卡片">
                {drafts.map((item) => {
                  const blocked = !canManageDrafts || busy || (item.submission?.state === "pending" && !item.submission.legacy) ||
                    (!!item.buyer && (accountStatus !== "ready" || item.buyer.open_id !== account?.open_id))
                  const submission = item.submission?.state
                  const canPreview = Boolean(accountId && item.buyer?.open_id === accountId)
                  return <StyleListCard key={item.id} title={draftName(item)} selected={draft?.id === item.id}
                    media={item.image_count > 0 && canPreview
                      ? <DraftCardCover key={`${scope}:${item.id}:${item.revision}`} scope={scope} item={item} />
                      : <ProductCardImagePlaceholder>{item.image_count > 0 ? "图片暂不可预览" : "暂无鞋图"}</ProductCardImagePlaceholder>}
                    status={<ProductCardStatus tone={submission === "submitted" ? "success" : submission === "pending" ? "warning" : "neutral"}>{submission === "submitted" ? "已提报" : submission === "pending" ? "待核对" : "草稿"}</ProductCardStatus>}
                    subtitle={item.buyer?.name ?? "旧稿未绑定账号"} fields={[
                      ["图片", `${item.image_count} 张`],
                      ["工厂", item.supplier?.name ?? "—"],
                      ["上次保存", showRecordTime(item.updated_at)],
                    ]}
                    actions={<>
                      <Button variant="outline" aria-pressed={draft?.id === item.id} disabled={busy}
                        onClick={() => requestIntent({ type: "open", id: item.id })}>打开草稿</Button>
                      <Button variant="ghost" disabled={blocked} onClick={() => setDeleting(item)} aria-label={`删除草稿 ${draftName(item)}`}>
                        <Trash2 aria-hidden="true" className="size-4" />
                      </Button>
                    </>} />
                })}
              </StyleCardGrid>
            ) : (
              <ul className="border-border max-h-64 overflow-y-auto border-t xl:max-h-[34rem]">
                {drafts.map((item) => (
                  <li
                    key={item.id}
                    className={cn(
                      "border-border flex items-start gap-1 border-b last:border-b-0",
                      draft?.id === item.id && "bg-muted/70",
                    )}
                  >
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        requestIntent({ type: "open", id: item.id })
                      }
                      aria-pressed={draft?.id === item.id}
                      className="hover:bg-muted focus-visible:ring-ring min-w-0 flex-1 px-4 py-4 text-left focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset disabled:opacity-50"
                    >
                      <span className="block truncate text-sm font-medium">
                        {draftName(item)}
                      </span>
                      <span className="text-muted-foreground mt-2 block text-xs">
                        {item.image_count} 张图片
                        {item.buyer
                          ? ` · ${item.buyer.name}`
                          : " · 旧稿未绑定账号"}
                      </span>
                      <time
                        dateTime={item.updated_at}
                        className="text-muted-foreground tabular mt-1 block text-xs"
                      >
                        {showRecordTime(item.updated_at)}
                      </time>
                    </button>
                    <Button
                      variant="ghost"
                      className="mt-2 mr-1 min-w-11 shrink-0 px-2"
                      disabled={
                        !canManageDrafts || busy || (item.submission?.state === "pending" && !item.submission.legacy) ||
                        (!!item.buyer &&
                          (accountStatus !== "ready" ||
                            item.buyer.open_id !== account?.open_id))
                      }
                      onClick={() => setDeleting(item)}
                      aria-label={`删除草稿 ${draftName(item)}`}
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {canManageDrafts && unassignedRows.length > 0 && (
              <section className="border-border space-y-3 border-t p-4" aria-label="未归类的旧草稿">
                <h3 className="text-sm font-semibold">未归类的旧草稿</h3>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  旧草稿未记录使用的后端。归类后，图文只在所选环境的本机草稿箱显示。
                </p>
                <ul className="space-y-3">
                  {unassignedRows.map((item) => (
                    <li key={item.id} className="space-y-1">
                      <p className="break-words text-sm">{draftName(item)}</p>
                      <Button
                        variant="outline"
                        disabled={busy}
                        aria-label={`将 ${draftName(item)} 归入${environment}`}
                        onClick={() => void assignDraft(item)}
                      >
                        归入{environment}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {accountId && assignmentError && <p role="alert" className="text-danger px-4 pb-4 text-sm break-words">{assignmentError}</p>}
          </div>
        </section>

        <section
          className="surface-panel min-w-0"
          aria-labelledby="buyer-draft-editor-heading"
          aria-busy={busy}
        >
          <header className="border-border flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
            <div>
              <h2
                id="buyer-draft-editor-heading"
                className="text-base font-semibold"
              >
                {!canManageDrafts ? "查看选款草稿" : draft?.revision ? "编辑选款草稿" : "新建选款草稿"}
              </h2>
              <p className="text-muted-foreground mt-1 hidden text-xs sm:block">
                一份草稿整理一款鞋，可放多张图片
              </p>
            </div>
            <Badge variant="outline">
              {dirty
                ? "有未保存修改"
                : draft?.revision
                  ? "本机已保存"
                  : "尚未保存"}
            </Badge>
          </header>

          {!draft ? (
            <div role="status" className="p-5">
              <Skeleton className="h-52 w-full" />
              <span className="sr-only">正在准备编辑器…</span>
            </div>
          ) : (
            <form
              className="space-y-6 p-4 sm:p-5"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
              onPaste={(event) => {
                if (event.clipboardData.files.length) {
                  event.preventDefault()
                  void addImages(Array.from(event.clipboardData.files))
                }
              }}
            >
              <div
                className="border-border space-y-2 border-b pb-4"
                aria-label="上传账号"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">上传人</span>
                    {draft.buyer ? (
                      <OwnerBadge
                        name={draft.buyer.name}
                        avatarUrl={draft.buyer.avatar_url}
                      />
                    ) : draft.revision > 0 ? (
                      <span className="text-muted-foreground">
                        旧稿未绑定账号
                      </span>
                    ) : accountStatus === "ready" && account ? (
                      <OwnerBadge
                        name={account.name}
                        avatarUrl={account.avatar_url}
                      />
                    ) : (
                      <span className="text-muted-foreground">
                        {accountStatus === "loading"
                          ? "正在读取当前账号…"
                          : accountStatus === "error"
                            ? "登录状态暂不可用"
                            : "未登录"}
                      </span>
                    )}
                  </div>
                </div>
                {accountStatus === "anonymous" && (
                  <p className="text-muted-foreground text-sm">
                    登录后默认由上传人负责。
                  </p>
                )}
                {session.status === "error" && (
                  <p role="alert" className="text-danger text-sm">
                    {session.message}，请在页面顶部重试；当前填写内容仍保留。
                  </p>
                )}
                {canManageDrafts && accountStatus === "ready" && account && !canEdit && !draft.submission && (
                  <div className="space-y-2">
                    <p className="text-muted-foreground text-sm leading-relaxed">
                      当前登录：{account.name}。
                      {draft.buyer
                        ? "这份草稿属于其他账号，仅可查看；如需修改，请切回原账号或复制新稿。"
                        : "旧稿未记录飞书身份，保留查看；复制后另存为自己的新稿，原稿不会改归当前账号。"}
                    </p>
                    {draft.buyer_label && (
                      <p className="text-muted-foreground text-xs">
                        旧稿手填买手：{draft.buyer_label}（非账号记录）
                      </p>
                    )}
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={copyDraft}
                    >
                      <Copy aria-hidden="true" className="size-4" />
                      复制为我的新草稿
                    </Button>
                  </div>
                )}
                {canManageDrafts && draft.submission?.state === "submitted" && account && (
                  <Button type="button" variant="outline" disabled={busy} onClick={copyDraft}>
                    <Copy aria-hidden="true" className="size-4" />复制为新草稿
                  </Button>
                )}
                {canEdit && (
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    自动沿用工作台当前的飞书账号，无需单独登录。
                  </p>
                )}
              </div>

              <fieldset disabled={busy} className="min-w-0 space-y-3">
                <legend className="mb-3 text-sm font-medium">
                  鞋款图片{" "}
                  <span className="text-muted-foreground tabular ml-1 text-xs font-normal">
                    {draft.images.length} / {BUYER_DRAFT_IMAGE_LIMIT}
                  </span>
                </legend>
                <div
                  className="border-border bg-background focus-within:ring-ring rounded-xl border border-dashed px-4 py-6 text-center focus-within:ring-2 sm:px-6"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault()
                    void addImages(Array.from(event.dataTransfer.files))
                  }}
                >
                  <ImagePlus
                    aria-hidden="true"
                    className="text-muted-foreground mx-auto mb-3 hidden size-7 stroke-[1.5] sm:block"
                  />
                  <div className="flex gap-3 sm:justify-center">
                    <Button
                      className="min-h-12 flex-1 sm:flex-none"
                      disabled={
                        busy ||
                        !canEdit ||
                        draft.images.length >= BUYER_DRAFT_IMAGE_LIMIT
                      }
                      onClick={() => cameraInput.current?.click()}
                    >
                      <Camera aria-hidden="true" className="size-5" />
                      拍照
                    </Button>
                    <Button
                      variant="outline"
                      className="min-h-12 flex-1 sm:flex-none"
                      disabled={
                        busy ||
                        !canEdit ||
                        draft.images.length >= BUYER_DRAFT_IMAGE_LIMIT
                      }
                      onClick={() => input.current?.click()}
                    >
                      {operation === "images" ? (
                        <LoaderCircle
                          aria-hidden="true"
                          className="size-4 animate-spin motion-reduce:animate-none"
                        />
                      ) : (
                        <Plus aria-hidden="true" className="size-4" />
                      )}
                      {operation === "images" ? "读取中…" : "从相册选择"}
                    </Button>
                  </div>
                  <input
                    ref={cameraInput}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="sr-only"
                    tabIndex={-1}
                    aria-label="拍摄鞋款图片"
                    disabled={busy || !canEdit}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? [])
                      event.target.value = ""
                      void addImages(files)
                    }}
                  />
                  <input
                    ref={input}
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
                    className="sr-only"
                    tabIndex={-1}
                    aria-label="添加鞋款图片"
                    disabled={busy || !canEdit}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? [])
                      event.target.value = ""
                      void addImages(files)
                    }}
                  />
                  <p className="mt-3 text-sm leading-relaxed">
                    手机可拍照或从相册多选
                  </p>
                  <p className="text-muted-foreground mt-1.5 text-xs leading-relaxed">
                    相机入口由手机浏览器提供，不支持时可从相册添加。
                  </p>
                  <p className="mt-3 hidden text-sm sm:block">
                    也可以把图片拖到这里，或在编辑区粘贴截图
                  </p>
                  <p className="text-muted-foreground mt-1.5 text-xs leading-relaxed">
                    JPG、PNG、WebP · 每张不超过 10 MB · 最多 10 张。HEIC
                    可读取时转为 JPG。
                  </p>
                </div>
                {imageErrors.length > 0 && (
                  <ul role="alert" className="text-danger space-y-1 text-sm">
                    {imageErrors.map((message, index) => (
                      <li key={index} className="break-words">
                        {message}
                      </li>
                    ))}
                  </ul>
                )}
                {draft.images.length > 0 && (
                  <ul
                    aria-label="已添加的鞋款图片"
                    className="grid grid-cols-2 gap-4 sm:grid-cols-3 2xl:grid-cols-4"
                  >
                    {draft.images.map((image, index) => (
                      <ImageTile
                        key={`${image.id}:${draft.submission?.state ?? "draft"}`}
                        image={image}
                        assetUrl={submittedBuyerAssetUrl(draft.submission, index)}
                        index={index}
                        busy={busy}
                        readOnly={!canEdit}
                        onRemove={() => {
                          setPreview(null)
                          update({
                            images: draft.images.filter(
                              (item) => item.id !== image.id,
                            ),
                          })
                        }}
                        onCover={() => {
                          setPreview(null)
                          update({
                            images: [
                              image,
                              ...draft.images.filter(
                                (item) => item.id !== image.id,
                              ),
                            ],
                          })
                        }}
                        onPreview={(url) =>
                          setPreview({ url, title: image.name })
                        }
                      />
                    ))}
                  </ul>
                )}
              </fieldset>

              <SupplierPicker key={draft.id} value={draft.supplier ?? null} disabled={busy || !canEdit}
                onChange={(supplier) => update({ supplier })} />

              <div>
                <label
                  htmlFor="submission-text"
                  className="mb-1.5 block text-sm font-medium"
                >
                  备注
                </label>
                <p id="submission-text-help" className="text-muted-foreground mb-2 text-xs">
                  请写清工厂、几款几色、渠道和买手。数量可不填。
                </p>
                <textarea
                  id="submission-text"
                  rows={7}
                  maxLength={5000}
                  value={draft.text}
                  disabled={busy || !canEdit}
                  onChange={(event) => update({ text: event.target.value })}
                  className={cn(
                    fieldClass,
                    "min-h-40 resize-y py-3 leading-relaxed",
                  )}
                  placeholder={"予她\n1款2色，各60双，共120双\n天猫\n买手 郭"}
                  aria-describedby="submission-text-help"
                />
                <p className="text-muted-foreground tabular mt-1.5 text-right text-xs">
                  {draft.text.length} / 5000
                </p>
              </div>

              <div>
                <label
                  htmlFor="submission-name"
                  className="mb-1.5 block text-sm font-medium"
                >
                  草稿名称{" "}
                  <span className="text-muted-foreground text-xs font-normal">
                    选填
                  </span>
                </label>
                <input
                  ref={titleInput}
                  id="submission-name"
                  maxLength={120}
                  value={draft.name}
                  disabled={busy || !canEdit}
                  onChange={(event) => update({ name: event.target.value })}
                  className={cn(fieldClass, "h-11")}
                  placeholder="方便在草稿箱中找到这款鞋"
                />
              </div>

              {error && (
                <p role="alert" className="text-danger text-sm break-words">
                  {error}
                </p>
              )}
              {notice && (
                <p
                  role="status"
                  className="text-success flex items-start gap-2 text-sm leading-relaxed"
                >
                  <Check
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0"
                  />
                  {notice}
                </p>
              )}

              <footer className="border-border flex flex-wrap items-center justify-between gap-4 border-t pt-5">
                <div className="text-muted-foreground text-xs leading-relaxed">
                  {draft.updated_at && (
                    <p>
                      本机保存：
                      <time dateTime={draft.updated_at}>
                        {showRecordTime(draft.updated_at)}
                      </time>
                    </p>
                  )}
                  <p>{draft.submission?.legacy ? "旧提交记录仅供本机查看，不能在当前环境核对。" : draft.submission?.state === "submitted" ? "已提交待选款" : draft.submission ? "提交结果待核对" : "添加照片后可直接提交，保存草稿不会进入待选款"}</p>
                </div>
                <div className="flex w-full flex-wrap gap-3 sm:w-auto">
                  <Button
                    type="submit"
                    variant="outline"
                    className="min-h-12 flex-1 sm:flex-none"
                    disabled={
                      busy || !canEdit || (!dirty && draft.revision > 0)
                    }
                  >
                    {operation === "save" ? (
                      <LoaderCircle
                        aria-hidden="true"
                        className="size-4 animate-spin motion-reduce:animate-none"
                      />
                    ) : (
                      <Save aria-hidden="true" className="size-4" />
                    )}
                    {operation === "save" ? "保存中…" : "保存本机草稿"}
                  </Button>
                  {draft.submission?.legacy ? null : draft.submission?.state === "pending" ? (
                    <Button type="button" className="min-h-12 flex-1 sm:flex-none" disabled={busy || !account} onClick={() => void checkSubmission()}>
                      <RefreshCw aria-hidden="true" className="size-4" />核对提交结果
                    </Button>
                  ) : (
                    <Button type="button" className="min-h-12 flex-1 sm:flex-none" disabled={busy || !canEdit} onClick={() => void publish()}>
                      <Send aria-hidden="true" className="size-4" />{operation === "submit" ? "提交中…" : draft.submission ? "已提交" : "提交待选款"}
                    </Button>
                  )}
                </div>
                <p
                  id="submission-pending-help"
                  className="text-muted-foreground w-full text-xs"
                >
                  本机草稿仅在此浏览器的当前环境可见，清理网站数据会删除草稿。提报通过商品组选款后，可在商品进度查看。
                </p>
              </footer>
            </form>
          )}
        </section>
      </div>

      {preview && (
        <ImagePreviewDialog
          key={preview.url}
          url={preview.url}
          title={preview.title}
          onClose={() => setPreview(null)}
        />
      )}
      <ConfirmationDialog
        open={intent !== null}
        title="先保存当前草稿？"
        busy={busy}
        onClose={() => setIntent(null)}
      >
        <p className="text-sm leading-relaxed">
          当前草稿有未保存的修改，继续后将丢失这些修改。
        </p>
        {error && (
          <p role="alert" className="text-danger mt-3 text-sm">
            {error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => setIntent(null)}
          >
            取消
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => intent && void perform(intent)}
          >
            不保存，继续
          </Button>
          <Button
            disabled={busy || !canEdit}
            onClick={async () => {
              if (!intent) return
              const next = intent
              if (await save()) await perform(next)
            }}
          >
            {operation === "save" ? "保存中…" : "保存并继续"}
          </Button>
        </div>
      </ConfirmationDialog>
      <ConfirmationDialog
        open={deleting !== null}
        title="删除本机草稿"
        busy={busy}
        onClose={() => setDeleting(null)}
      >
        <p className="text-sm leading-relaxed">
          删除“{deleting ? draftName(deleting) : ""}
          ”的本机图片和文字，删除后无法恢复。
          {draft?.id === deleting?.id && dirty
            ? "当前未保存的修改也会一并丢弃。"
            : ""}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setDeleting(null)}
          >
            取消
          </Button>
          <Button disabled={busy} onClick={() => void deleteDraft()}>
            {operation === "delete" ? "删除中…" : "确认删除"}
          </Button>
        </div>
      </ConfirmationDialog>
    </div>
  )
}
