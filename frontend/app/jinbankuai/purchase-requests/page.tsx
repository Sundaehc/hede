"use client"

import { Suspense, useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react"
import { useSearchParams } from "next/navigation"
import { ClipboardCheck, ClipboardList, FileText, History, Inbox, Plus, RefreshCw, X } from "lucide-react"
import { useRememberTabQuery } from "@/components/jinbankuai/workspace-tabs"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button } from "@/components/ui/button"
import {
  canStartPurchaseReview, canOpenPurchaseReview, listPendingDemands, listPurchaseConfirmations, listReviewedDemands,
  type AwaitingConfirmation, type DemandFilters, type PendingStockingRequest, type PurchaseAction, type ReviewedDemand, type RequestReceipt, type RequestTarget,
} from "@/lib/jinbankuai/api"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import type { SizeDrafts } from "@/lib/jinbankuai/purchase-sizes"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import type { CurrentUser, PageData } from "@/lib/jinbankuai/types"
import { DemandSearch, DemandTable, demandKey, showLineNumber, type Demand, type View } from "./demand-list"
import { ConfirmPurchaseDialog, useReviewSubmission } from "./review-queue"
import { ReviewDrawer, type UploadDraft } from "./review-drawer"
import { NewDemandDialog } from "./new-demand-dialog"
import { usePurchaseAvatars } from "./use-purchase-avatars"

const tabs = [
  { id: "pending", label: "待审核采购需求", Icon: ClipboardList },
  { id: "confirmations", label: "采购确认", Icon: ClipboardCheck },
  { id: "orders", label: "采购需求单", Icon: FileText },
] as const
const PAGE_SIZE = 20
const emptyMessage = {
  pending: "暂无待审核采购需求", confirmations: "暂无采购确认记录", reviews: "暂无审核记录", orders: "暂无采购需求单",
}
type Notice = { text: string; demandNo?: string | null; forwarded?: boolean; refused?: boolean }
type Query = { view: View; filters: DemandFilters; page: number }
const section = (view: View) => view === "reviews" ? "pending" : view

function parseQuery(raw: string, access: CurrentUser["purchase_access"]): Query {
  const params = new URLSearchParams(raw)
  const tab = params.get("tab")
  const view = tab === "orders" && access?.can_read_orders === true ? "orders"
    : tab === "reviews" && access?.can_read_reviews === true ? "reviews"
    : (tab === "confirmations" || tab === "review") && access?.can_read_confirmations === true ? "confirmations" : "pending"
  const page = view === "pending" && params.get("source") === "manual" ? 1 : Number(params.get("page"))
  const filters: DemandFilters = {}
  if (access?.can_filter === true) {
    const source = params.get("source")
    const status = params.get("status")
    if (view !== "pending" && (source === "stocking_request" || source === "manual")) filters.source = source
    if ((view === "reviews" || view === "confirmations") && (status === "approved" || status === "rejected")) filters.status = status
    if (view === "confirmations" && status === "confirming") filters.status = status
    if (view === "orders") filters.demand_no = params.get("demand_no")?.trim().slice(0, 64) || undefined
    filters.goods_no = params.get("goods_no")?.trim().slice(0, 64) || undefined
    filters.applicant_name = params.get("applicant_name")?.trim().slice(0, 128) || undefined
  }
  return { view, filters, page: Number.isSafeInteger(page) && page > 0 && page <= 2147483647 ? page : 1 }
}

function changeQuery({view, filters, page}: Query) {
  const params = new URLSearchParams()
  if (view !== "pending") params.set("tab", view)
  if (page > 1) params.set("page", String(page))
  for (const [field, value] of Object.entries(filters)) if (value) params.set(field, value)
  const search = params.toString()
  window.history.replaceState(null, "", window.location.pathname + (search ? `?${search}` : ""))
}

function PurchaseWorkspace({ user }: { user: CurrentUser }) {
  const params = useSearchParams()
  const access = user.purchase_access
  const search = params.toString()
  useRememberTabQuery("/jinbankuai/purchase-requests", search)
  const query = useMemo(() => parseQuery(search, access), [search, access])
  const { view, page, filters } = query
  useEffect(() => {
    if (query.view === "pending" && params.has("source")) changeQuery(query)
  }, [params, query])
  const active = section(view)
  const [creating, setCreating] = useState(false)
  const [drawer, setDrawer] = useState<string | null>(null)
  const [confirmation, setConfirmation] = useState<{ key: string; action: PurchaseAction["action"] } | null>(null)
  const [uploads, setUploads] = useState<Record<string, UploadDraft>>({})
  const [sizeDrafts, setSizeDrafts] = useState<Record<string, SizeDrafts>>({})
  const [notice, setNotice] = useState<Notice | null>(null)
  const filterKey = JSON.stringify(filters)
  const paging = useMemo(() => JSON.parse(filterKey) as DemandFilters, [filterKey])
  const load = useCallback((signal: AbortSignal): Promise<PageData<Demand>> => {
    const abort = AbortSignal.any([signal, AbortSignal.timeout(15000)])
    if (view === "pending") return listPendingDemands(page, PAGE_SIZE, abort, paging)
    if (view === "confirmations") return listPurchaseConfirmations(page, PAGE_SIZE, abort, paging)
    return listReviewedDemands(view, page, PAGE_SIZE, abort, paging)
  }, [view, page, paging])
  const { result, refresh } = useReadResult(load)
  const data = result.status === "success" ? result.data : null
  const personAvatar = usePurchaseAvatars(view, data?.items, user)
  const hasFilters = Object.values(filters).some(Boolean)
  const openOrder = access?.can_read_orders === true && access.can_filter === true ? (demandNo: string) => {
    setNotice(null)
    changeQuery({ view: "orders", filters: { demand_no: demandNo }, page: 1 })
  } : undefined
  const canReview = access?.can_read_reviews === true
  const canConfirm = access?.can_read_confirmations === true
  const showCreate = view === "pending" && access?.can_create === true
  if (!showCreate && creating) setCreating(false)
  const actionable = data?.items.filter((line): line is PendingStockingRequest | AwaitingConfirmation =>
    (canReview && "scope" in line && canStartPurchaseReview(line)) ||
    (canConfirm && line.status === "confirming" && "can_confirm" in line && line.can_confirm)) ?? []
  const reviewRows = data?.items.filter((line): line is PendingStockingRequest =>
    canReview && "scope" in line && canOpenPurchaseReview(line)) ?? []
  const drawerLine = drawer ? reviewRows.find(line => demandKey(line) === drawer) : undefined
  const confirmLine = confirmation ? actionable.find((line): line is AwaitingConfirmation =>
    "can_confirm" in line && demandKey(line) === confirmation.key) : undefined
  const uploadKey = drawerLine ? `${demandKey(drawerLine)}:${drawerLine.revision}` : ""
  const keepDraft = useCallback((draft?: UploadDraft) => {
    setUploads(previous => {
      const next = { ...previous }
      if (draft) next[uploadKey] = draft
      else delete next[uploadKey]
      return next
    })
  }, [uploadKey])
  function closeReview(sizes: SizeDrafts) {
    if (Object.keys(sizes).length) setSizeDrafts(previous => ({ ...previous, [uploadKey]: sizes }))
    closeActions()
  }
  function clearSizeDrafts(requestId: string) {
    setSizeDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith(`${requestId}:request:`))))
  }
  function closeActions() {
    setDrawer(null)
    setConfirmation(null)
  }
  function finishReview(outcome: ReviewedDemand | AwaitingConfirmation | RequestReceipt) {
    closeActions()
    const whole = "scope" in outcome
    const item = whole ? outcome.items[0] : outcome
    if (whole) clearSizeDrafts(item.request_id)
    const label = whole && outcome.items.length > 1 ? `本次申请的 ${outcome.items.length} 条待审明细` : item.goods_no
    if (item.status === "confirming") {
      setNotice({ text: `${label} 已提交至采购确认。`, forwarded: true })
    } else {
      const final = "confirmation_action" in item || item.status === "approved"
      const result = item.status === "approved" ? "同意" : "拒绝"
      const prefix = "simulated" in item && item.simulated === true ? "本机模拟结果" : "采购确认结果"
      setNotice({ text: final ? `${label} · ${prefix}为${result}。` : `${label} 已驳回，原因已记入审核记录。`,
        demandNo: item.demand_no, refused: item.status === "rejected" })
    }
    const removed = view === "pending" ||
      (view === "confirmations" && filters.status === "confirming" && item.status !== "confirming")
    const completedKey = whole ? `${item.request_id}:request` : demandKey(item)
    if (removed && page > 1 && data?.items.length === 1 && demandKey(data.items[0]) === completedKey) {
      changeQuery({ view, filters, page: page - 1 })
    }
    refresh()
    window.scrollTo({ top: 0 })
  }
  function refreshConflict(body: { source_request_id: string }) {
    clearSizeDrafts(body.source_request_id)
    closeActions()
    setNotice(null)
    refresh()
    window.scrollTo({ top: 0 })
  }
  const submission = useReviewSubmission(user.open_id, finishReview, refreshConflict, actionable)
  function go(next: View) {
    if (submission.busy || next === view) return
    setNotice(null)
    changeQuery({ view: next, filters: {}, page: 1 })
  }
  function choose(line: PendingStockingRequest) {
    if (submission.locked || !canReview || !canOpenPurchaseReview(line)) return
    setNotice(null)
    setDrawer(demandKey(line))
  }
  function openConfirmation(line: AwaitingConfirmation, action: PurchaseAction["action"]) {
    if (submission.locked || !canConfirm || !line.can_confirm) return
    setNotice(null)
    setConfirmation({ key: demandKey(line), action })
  }
  function decide(action: PurchaseAction["action"], review_note: string, targets: RequestTarget[]) {
    if (submission.locked || !drawerLine || !canStartPurchaseReview(drawerLine) || uploads[uploadKey]?.files.length) return
    const body = { request_id: newPickingRequestId(), expected_reviewer_open_id: user.open_id,
      source_request_id: drawerLine.request_id, expected_revision: drawerLine.revision, action, review_note }
    void submission.send({ ...body, scope: "request", targets })
  }
  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    const available = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]:not(:disabled)"))
    const current = available.indexOf(event.target as HTMLButtonElement)
    if (current < 0 || !available.length) return
    let index = current
    switch (event.key) {
      case "ArrowLeft": index = (current + available.length - 1) % available.length; break
      case "ArrowRight": index = (current + 1) % available.length; break
      case "Home": index = 0; break
      case "End": index = available.length - 1; break
      default: return
    }
    event.preventDefault()
    available[index].focus()
    available[index].click()
  }
  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <h1 className="page-title">采购需求</h1>
        {showCreate && <Button className="min-h-11 md:min-h-9" aria-haspopup="dialog" disabled={submission.busy}
          onClick={() => { setNotice(null); setCreating(true) }}>
          <Plus className="size-4" aria-hidden="true" />新增需求
        </Button>}
      </header>
      {notice && <div role="status" className={`flex flex-wrap items-center gap-2 rounded-xl border px-4 py-2 text-sm ${
        notice.refused ? "border-danger/30 bg-danger/5" : "border-success/30 bg-success/5"}`}>
        <span className="mr-auto min-w-0 [overflow-wrap:anywhere]">{notice.text}</span>
        {notice.forwarded && canConfirm && view !== "confirmations" && <Button variant="outline" onClick={() => go("confirmations")}>查看采购确认</Button>}
        {notice.demandNo && openOrder && <Button variant="outline" onClick={() => openOrder(notice.demandNo!)}>查看需求单</Button>}
        <Button variant="ghost" aria-label="关闭提示" className="px-2" onClick={() => setNotice(null)}><X className="size-4" /></Button>
      </div>}
      {!drawerLine && !confirmLine && (canReview || canConfirm) && submission.notice}
      <div className="surface-panel min-w-0 overflow-hidden">
        <div role="tablist" aria-label="采购需求分类" className="border-border grid grid-cols-3 gap-1 border-b px-2 pt-2 sm:flex sm:gap-1.5 sm:px-4 sm:pt-3" onKeyDown={navigateTabs}>
          {tabs.map(({ id, label, Icon }) => {
            const available = id === "pending" || (id === "confirmations" ? canConfirm : access?.can_read_orders === true)
            return <button key={id} id={`purchase-tab-${id}`} type="button" role="tab" disabled={!available || submission.busy}
              title={!available ? "当前账号或服务未开放" : undefined} aria-selected={id === active} aria-controls={`purchase-panel-${id}`}
              tabIndex={active === id ? 0 : -1} onClick={() => go(id)}
              className="text-foreground hover:bg-muted focus-visible:outline-ring -mb-px inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-t-md border border-transparent px-1 py-2 text-center text-xs leading-snug font-medium focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 aria-selected:border-[var(--workspace-tab-selected-border)] aria-selected:bg-[var(--workspace-tab-selected-bg)] aria-selected:font-semibold aria-selected:text-[var(--workspace-tab-selected-ink)] max-[360px]:px-0 max-[360px]:text-[11px] sm:min-h-10 sm:px-3 sm:text-sm">
              <Icon className="hidden size-4 sm:block" aria-hidden="true" />{label}
            </button>
          })}
        </div>
        {tabs.map(({id}) => <section key={id} id={`purchase-panel-${id}`} role="tabpanel" aria-labelledby={`purchase-tab-${id}`} hidden={active !== id}>
          {active === id && <>
            {access?.can_filter === true && <DemandSearch key={`${view}:${filterKey}`} filters={filters} view={view} locked={submission.busy}
              onChange={values => {
                setNotice(null)
                changeQuery({view, filters: values, page: 1})
                refresh()
              }} />}
            <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-sm">
              <p className="text-muted-foreground" aria-live="polite">
                {data ? <>共 <strong className="text-foreground tabular font-semibold">{data.total}</strong> {view === "orders" ? "张需求单" : view === "reviews" ? "条审核记录" : view === "pending" ? "条需求" : "条明细"}</> : result.status === "loading" ? "正在读取…" : "读取失败"}
              </p>
              <div className="flex flex-wrap items-center justify-end gap-1">
                {canReview && active === "pending" && <Button variant="ghost" className="min-h-10 gap-1.5 px-2 text-xs md:min-h-8"
                  disabled={submission.busy} onClick={() => go(view === "reviews" ? "pending" : "reviews")}>
                  <History className="size-3.5" aria-hidden="true" />{view === "reviews" ? "返回待审核" : "审核记录"}
                </Button>}
                <Button variant="ghost" className="text-muted-foreground min-h-10 gap-1.5 px-2 text-xs md:min-h-8" disabled={submission.busy || result.status === "loading"} onClick={refresh}>
                  <RefreshCw className="size-3.5" aria-hidden="true" />刷新
                </Button>
              </div>
            </div>
            <div aria-busy={result.status === "loading"}>
              {result.status === "loading" && <div className="divide-border border-border divide-y border-t" role="status"><span className="sr-only">正在加载采购需求</span>
                {[0, 1, 2, 3].map(n => <div key={n} className="flex items-center gap-4 px-4 py-3 motion-safe:animate-pulse"><span className="bg-muted size-12 rounded-lg" /><span className="bg-muted h-4 w-1/4 rounded" /><span className="bg-muted ml-auto h-4 w-1/3 rounded" /></div>)}
              </div>}
              {result.status === "error" && <div role="alert" className="border-border space-y-3 border-t px-4 py-10 text-center">
                <p className="text-danger-text text-sm">{result.message}</p><Button variant="outline" onClick={refresh}>重新加载</Button>
              </div>}
              {data && !data.items.length && <div className="border-border text-muted-foreground space-y-3 border-t px-4 py-10 text-center text-sm">
                <Inbox aria-hidden="true" className="mx-auto size-6" />
                <p>{page > 1 ? "这一页暂无明细，请返回上一页。" : hasFilters ? "没有符合查询条件的记录" : emptyMessage[view]}</p>
                {view === "confirmations" && !hasFilters && page === 1 && <p className="text-xs">这里显示初审提交的运营备货申请和免初审的商品新增需求。</p>}
                {hasFilters && <Button variant="outline" onClick={() => changeQuery({view, filters:{}, page:1})}>清空筛选</Button>}
              </div>}
              {data && data.items.length > 0 && <DemandTable view={view} rows={data.items} personAvatar={personAvatar} onReview={choose}
                onConfirm={openConfirmation} onOrder={openOrder} locked={submission.locked || (view === "pending" ? !canReview : !canConfirm)} />}
            </div>
            {data && (data.total > 0 || data.page > 1) && <footer className="workspace-table-footer">
              <p className="text-muted-foreground tabular text-sm">第 {data.page} 页 · 共 {Math.max(1, Math.ceil(data.total / PAGE_SIZE))} 页</p>
              <div className="flex gap-2">
                {([-1, 1] as const).map(delta => <Button key={delta} variant="outline" className="min-h-11 md:min-h-9"
                  disabled={submission.busy || (delta < 0 ? data.page <= 1 : data.page * data.page_size >= data.total)}
                  onClick={() => { setNotice(null); changeQuery({ view, filters, page: data.page + delta }); window.scrollTo({top: 0}) }}>
                  {delta === -1 ? "上一页" : "下一页"}
                </Button>)}
              </div>
            </footer>}
          </>}
        </section>)}
      </div>
      {drawerLine && <ReviewDrawer key={uploadKey} line={drawerLine} account={user.open_id} applicantAvatar={personAvatar(drawerLine)}
        draft={uploads[uploadKey]} onDraft={keepDraft} draftSizes={sizeDrafts[uploadKey]} onClose={closeReview} onDecision={decide}
        locked={submission.locked} submitting={submission.busy} feedback={submission.notice} />}
      {confirmLine && confirmation && <ConfirmPurchaseDialog key={`${confirmation.key}:${confirmLine.revision}`} line={confirmLine}
        showLine={showLineNumber(confirmLine, data?.items ?? [])} submitterAvatar={personAvatar(confirmLine) ?? null}
        action={confirmation.action} account={user.open_id} submission={submission} onClose={closeActions} />}
      {showCreate && <NewDemandDialog open={creating} canReadConfirmations={canConfirm} onClose={() => setCreating(false)} onCreated={receipt => {
        setCreating(false)
        const created = receipt.status === "created"
        setNotice({ text: created ? `商品新增${receipt.line_count > 1 ? `的 ${receipt.line_count} 条` : ""}采购需求已免初审，进入采购确认。`
          : receipt.line_count > 1 ? `已查到原申请，共 ${receipt.line_count} 条明细。` : "已查到原申请。" })
        if (created && canConfirm) changeQuery({ view: "confirmations", filters: { source: "manual" }, page: 1 })
        refresh()
        window.scrollTo({top: 0})
      }} />}
    </div>
  )
}

export default function PurchaseRequestsPage() {
  const { state, retry } = useAuthSession()
  const account = state.status === "authenticated" ? state.user : null
  const [initial] = useState(account)
  const user = account ?? initial
  if (!user) {
    if (state.status === "error") return <div className="surface-panel space-y-3 p-4">
      <p role="alert">{state.message}</p><Button variant="outline" onClick={retry}>重新核对账号</Button>
    </div>
    return <p role="status" className="surface-panel p-4 text-sm">{state.status === "anonymous" ? "请先登录赫德" : "正在加载采购需求…"}</p>
  }
  return <Suspense fallback={<p role="status">正在加载采购需求…</p>}>
    <PurchaseWorkspace key={user.open_id} user={user} />
  </Suspense>
}
