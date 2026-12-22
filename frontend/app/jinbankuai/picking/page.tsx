"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Images,
  RefreshCw,
  Search,
  ScanLine,
} from "lucide-react"
import { Badge } from "@/components/jinbankuai/ui/badge"
import { Button } from "@/components/ui/button"
import { TaskPageContext } from "@/components/jinbankuai/task-page-context"
import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  BuyerSourceDetailPanel,
  buyerSourceStatus,
} from "@/components/jinbankuai/buyer-source-detail"
import { BuyerPickingReview } from "@/components/jinbankuai/buyer-picking-review"
import { PickingSourceApproval } from "@/components/jinbankuai/picking-source-approval"
import { PickingOperations, PickingOperationTags } from "@/components/jinbankuai/picking-operations"
import { BuyerSourceThumbnail } from "@/components/jinbankuai/buyer-source-thumbnail"
import { ProductCardStatus, StyleCardGrid, StyleListCard, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { PickingDecisionSummary } from "@/components/jinbankuai/picking-decision-summary"
import {
  ApiError,
  BUYER_SOURCE_SELECTION_UNAVAILABLE,
  getPickingPreviewAccess,
  listBuyerSources,
} from "@/lib/jinbankuai/api"
import {
  pickingUnavailableReason,
  rememberPickingDecision,
} from "@/lib/jinbankuai/buyer-picking"
import {
  pendingSourceReference,
  readPendingPickingWrites,
  writePendingPickingWrites,
  type PendingPickingWrite,
  type PickingSourceReference,
} from "@/lib/jinbankuai/picking-pending"
import { show } from "@/lib/jinbankuai/fields"
import { getPickingPreviewRole, isPickingPreviewEnvironment } from "@/lib/jinbankuai/picking-operations-preview"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import type {
  BuyerSourceDetail,
  BuyerSourceItem,
  BuyerSourceSelection,
  PickingDecision,
  PickingOperationsMark,
} from "@/lib/jinbankuai/types"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { ActivityLogButton } from "@/components/jinbankuai/activity-log"
import { cn } from "@/lib/jinbankuai/utils"
import styles from "./picking.module.css"

const PAGE_SIZE = 20
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PICKING_VIEWS = [
  { value: "all", label: "全部" },
  { value: "selected", label: "已选" },
  { value: "pending", label: "待选" },
] as const

function showBuyerSourceTime(value: BuyerSourceItem["business_time_ms"]) {
  if (typeof value !== "number") return showRecordTime(null)
  const date = new Date(value)
  return showRecordTime(Number.isNaN(date.getTime()) ? null : date.toISOString())
}

function BuyerSourceKind({ source }: { source: BuyerSourceItem }) {
  return (
    <span className="text-muted-foreground font-sans text-xs font-normal">
      {source.source_key.startsWith("manual:") ? "站内提报" : "表内买手"}
    </span>
  )
}

function BuyerSourceMetadata({ source }: { source: BuyerSourceItem }) {
  const { source_record_uuid: uuid, supplier } = source
  return (
    <>
      <p className="text-foreground mt-1.5 line-clamp-2 text-sm leading-relaxed break-words whitespace-pre-wrap">
        {show(source.remark)}
      </p>
      {supplier && (
        <p className="text-muted-foreground mt-1 text-xs">
          工厂 {supplier.name}{supplier.factory_code ? ` · ${supplier.factory_code}` : ""}
        </p>
      )}
      <p className="text-muted-foreground mt-2 text-xs">
        时间 <span className="tabular">{showBuyerSourceTime(source.business_time_ms)}</span>
      </p>
      <p className="text-muted-foreground mt-1 truncate font-mono text-xs" title={uuid}>
        来源 {uuid.slice(0, 8)}…{uuid.slice(-4)}
      </p>
    </>
  )
}

function BuyerSourceFlags({ source }: { source: BuyerSourceItem }) {
  return (
    <>
      {source.permanent_style_id && (
        <Badge variant="outline">
          <Check aria-hidden="true" />
          已关联款
        </Badge>
      )}
      {!source.active && <Badge variant="outline">来源无效</Badge>}
    </>
  )
}

export default function PickingPage() {
  const { state: session } = useAuthSession()
  const account = session.status === "authenticated" ? session.user : null
  const readPreviewAccess = useCallback(async (signal: AbortSignal) => {
    if (!account || !isPickingPreviewEnvironment(window.location)) return false
    const access = await getPickingPreviewAccess(signal)
    return access.allowed === true && access.open_id === account.open_id
  }, [account])
  const { result: previewAccess } = useReadResult(readPreviewAccess)
  const canPreview = previewAccess.status === "success" && previewAccess.data
  const [requestedPreview, setRequestedPreview] = useState<ReturnType<typeof getPickingPreviewRole>>(
    null,
  )
  const previewRole = canPreview ? requestedPreview : null
  const [previewMarks, setPreviewMarks] = useState<Record<string, PickingOperationsMark>>({})
  const pickingRole = previewRole ?? account?.picking_role
  const operationsView = pickingRole === "operations"
  const legacyApproval = account !== null && account.picking_role === undefined && previewRole === null
  const canApprove = pickingRole === "product_group" || legacyApproval
  const canRecoverApproval = account !== null && !previewRole
  const [selection, setSelection] = useState<BuyerSourceSelection>("all")
  const [page, setPage] = useState(1)
  const [mode, setMode] = useState<StyleListMode>("table")
  const [selected, setSelected] = useState<string | null>(null)
  const [detailVersion, setDetailVersion] = useState(0)
  const [invalidSource, setInvalidSource] = useState(false)
  const [review, setReview] = useState<{
    sources: PickingSourceReference[]
    recoveryOnly?: boolean
    remark?: string | null
  } | null>(null)
  const [initial] = useState(() => {
    try {
      return { pending: readPendingPickingWrites(), error: null }
    } catch {
      return { pending: [], error: "待核对请求无法读取，请联系管理员核对，暂勿提交同意" }
    }
  })
  const [pendingWrites, setPendingWrites] = useState<PendingPickingWrite[]>(initial.pending)
  const pendingRef = useRef<PendingPickingWrite[]>(initial.pending)
  const pendingError = initial.error
  const knownDecisions = useRef(new Map<string, PickingDecision>())
  const trigger = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const readSource = () => {
      const params = new URLSearchParams(window.location.search)
      setRequestedPreview(getPickingPreviewRole(params))
      const value = params.get("source")
      setInvalidSource(value !== null && !UUID.test(value))
      setSelected(value && UUID.test(value) ? value.toLowerCase() : null)
    }
    readSource()
    window.addEventListener("popstate", readSource)
    return () => window.removeEventListener("popstate", readSource)
  }, [])

  function switchPreviewRole() {
    if (!canPreview) return
    const url = new URL(window.location.href)
    const nextRole = previewRole === "operations" ? "product_group" : "operations"
    url.searchParams.set("operations_preview", nextRole === "operations" ? "1" : nextRole)
    window.history.replaceState(window.history.state, "", url)
    setRequestedPreview(nextRole)
  }

  function selectSource(uuid: string | null) {
    if (uuid !== null && !UUID.test(uuid)) {
      setInvalidSource(true)
      return
    }
    setInvalidSource(false)
    setSelected(uuid)
    const url = new URL(window.location.href)
    if (uuid) url.searchParams.set("source", uuid)
    else url.searchParams.delete("source")
    window.history.replaceState(window.history.state, "", url)
  }
  const readList = useCallback(
    async (signal?: AbortSignal) => {
      const response = await listBuyerSources(
        {
          selection_status: selection === "all" ? undefined : selection,
          page,
          page_size: PAGE_SIZE,
        },
        { signal },
      )
      if (signal?.aborted) return response
      if (
        selection === "pending" &&
        response.items.some(
          (item) =>
            knownDecisions.current.get(item.source_key)?.decision === "accept",
        )
      )
        throw new ApiError("列表尚未同步先前同意结论，请刷新后核对", 0)
      for (const item of response.items) {
        const decision = rememberPickingDecision(
          knownDecisions.current.get(item.source_key),
          item.decision,
        )
        if (decision) knownDecisions.current.set(item.source_key, decision)
      }
      return response
    },
    [page, selection],
  )
  const load = useCallback(async (signal: AbortSignal) => {
    const response = await readList(signal)
    const last = Math.max(1, Math.ceil(response.total / PAGE_SIZE))
    if (!signal.aborted && page > last) {
      selectSource(null)
      setPage(last)
    }
    return { ...response, decisions: new Map(knownDecisions.current) }
  }, [page, readList])
  const { result, refresh } = useReadResult(load)
  const data = result.status === "success" ? result.data : null
  const loading = result.status === "loading"

  function closeDetail() {
    const id = selected
    selectSource(null)
    requestAnimationFrame(() => {
      if (trigger.current?.isConnected) trigger.current.focus()
      else {
        const button = id
          ? document.getElementById("buyer-source-button-" + id)
          : null
        ;(
          button ?? document.getElementById("buyer-source-list-heading")
        )?.focus()
      }
    })
  }

  function openDetail(uuid: string) {
    const button = document.getElementById("buyer-source-button-" + uuid)
    trigger.current = button instanceof HTMLButtonElement ? button : null
    selectSource(uuid)
  }

  function markKey(source: BuyerSourceItem) {
    return `${source.source_record_uuid}:${source.source_revision}:${source.permanent_style_id ?? ""}:${account?.open_id ?? ""}`
  }

  function refreshAll() {
    refresh()
    setDetailVersion((v) => v + 1)
  }

  function changeSelection(value: BuyerSourceSelection) {
    if (value === selection) return
    selectSource(null)
    setPage(1)
    setSelection(value)
  }

  function unavailableReason(source: BuyerSourceItem) {
    const known = data?.decisions.get(source.source_key)
    if (known && !source.decision) return "本次未返回先前同意结论，请刷新核对"
    return pickingUnavailableReason(source)
  }

  function updatePending(pending: PendingPickingWrite, remove = false) {
    const rest = pendingRef.current.filter(
      (item) => item.source_record_uuid !== pending.source_record_uuid,
    )
    const next = remove ? rest : [...rest, pending]
    writePendingPickingWrites(next)
    pendingRef.current = next
    setPendingWrites(next)
  }

  async function onSaved(sources: BuyerSourceDetail[]) {
    for (const item of sources) {
      const decision = rememberPickingDecision(
        knownDecisions.current.get(item.source_key),
        item.decision,
      )
      if (decision) knownDecisions.current.set(item.source_key, decision)
    }
    const list = await readList()
    for (const source of sources) {
      const returned = list.items.find(
        (item) => item.source_key === source.source_key,
      )
      if (
        returned &&
        (!returned.decision ||
          returned.decision.source_revision !==
            source.decision?.source_revision ||
          returned.decision.permanent_style_id !==
            source.decision?.permanent_style_id)
      )
        throw new Error("列表尚未返回已确认结论，请继续回读核对")
    }
    refresh()
    setDetailVersion((version) => version + 1)
  }

  const selectionLabel = PICKING_VIEWS.find(
    (view) => view.value === selection,
  )!.label
  const selectionUnavailable =
    result.status === "error" &&
    result.message === BUYER_SOURCE_SELECTION_UNAVAILABLE

  return (
    <div className="app-content-wide">
      <header className="page-header">
        <div>
          <h1 className="page-title">待选款</h1>
          <p className="page-subtitle mt-1">
            {operationsView ? "查看买手资料，标记需求或专供" : "查看买手资料、运营标记和选款结论"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canPreview && (
            <Button variant="outline" onClick={switchPreviewRole}>
              {previewRole === "operations" ? "预览商品组视图" : "预览运营视图"}
            </Button>
          )}
          <ActivityLogButton module="picking" title="选款操作记录" />
          <Button variant="outline" disabled={loading} onClick={refreshAll}>
            <RefreshCw aria-hidden="true" className="size-4" />
            刷新
          </Button>
        </div>
      </header>

      <TaskPageContext showPermanentIdentity={false}>
        {operationsView ? "打开本款资料填写运营标记。" : "请核对本款对应的买手来源，再提交商品组选款结论。"}
      </TaskPageContext>

      {canRecoverApproval && pendingError && (
        <p role="alert" className="text-danger text-sm">
          {pendingError}
        </p>
      )}
      {canRecoverApproval && pendingWrites.length > 0 && (
        <div
          role="status"
          className="surface-panel flex flex-wrap items-center justify-between gap-3 p-4 text-sm"
        >
          <p>
            有 {pendingWrites.length} 条提交结果待核对，核对前不能重复同意。
          </p>
          <Button
            variant="outline"
            onClick={() =>
              setReview({ sources: pendingRef.current.map(pendingSourceReference), recoveryOnly: true })
            }
          >
            核对待定结果
          </Button>
        </div>
      )}

      {invalidSource && (
        <p role="alert" className="text-danger text-sm">
          来源索引无效，请从列表打开资料。
        </p>
      )}
      <section
        className="surface-panel px-4 py-4 sm:px-5"
        aria-label="买手资料筛选"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div
            className="workspace-segmented shrink-0"
            role="group"
            aria-label="选款分类"
          >
            {PICKING_VIEWS.map(({ value, label }) => (
              <button
                type="button"
                key={value}
                aria-pressed={selection === value}
                aria-controls="buyer-source-list"
                onClick={() => changeSelection(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-muted-foreground text-xs leading-relaxed">
            按商品组选款结果分类
          </p>
        </div>
      </section>

      <div className={cn(
        "grid min-w-0 items-start gap-5",
        mode === "cards"
          ? "xl:grid-cols-[minmax(0,1.9fr)_minmax(22rem,1fr)]"
          : "xl:grid-cols-[minmax(22rem,0.85fr)_minmax(0,1.15fr)]",
      )}>
        <section
          id="buyer-source-list"
          className={cn(
            "surface-panel min-w-0 overflow-hidden",
            selected && "hidden xl:block",
          )}
          aria-label="买手来源列表"
          aria-busy={loading}
        >
          <div className="border-border flex flex-wrap items-center justify-between gap-2 border-b px-4 py-4">
            <div>
              <h2
                id="buyer-source-list-heading"
                tabIndex={-1}
                className="text-sm font-semibold focus-visible:outline-none"
              >
                来源资料
              </h2>
              <p
                className="text-muted-foreground mt-1 text-xs"
                aria-live="polite"
              >
                {data
                  ? selectionLabel + " · 共 " + data.total + " 条来源资料"
                  : loading
                    ? "正在查询来源资料…"
                    : "来源数量暂不可用"}
                ，来源数量不等于鞋款数
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">每页 {PAGE_SIZE} 条</Badge>
              <StyleViewToggle mode={mode} onChange={setMode} />
            </div>
          </div>

          {loading ? (
            <div className="space-y-5 p-4" role="status">
              <span className="sr-only">正在加载买手资料…</span>
              {Array.from({ length: 5 }, (_, index) => (
                <div className="flex gap-3" aria-hidden="true" key={index}>
                  <Skeleton className="size-9 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-4/5" />
                  </div>
                </div>
              ))}
            </div>
          ) : result.status === "error" ? (
            <div role="alert" className="px-5 py-12 text-center text-sm">
              <p className="font-medium">
                {selectionUnavailable
                  ? "选款分类暂未接通"
                  : "暂时无法加载买手资料"}
              </p>
              <p className="text-muted-foreground mt-2 break-words">
                {selectionUnavailable
                  ? "全部资料仍可正常查看，分类筛选接通后即可使用。"
                  : result.message}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {selectionUnavailable && (
                  <Button onClick={() => changeSelection("all")}>
                    查看全部
                  </Button>
                )}
                <Button variant="outline" onClick={refresh}>
                  <RefreshCw className="size-4" aria-hidden="true" />
                  重新加载
                </Button>
              </div>
            </div>
          ) : data?.items.length === 0 ? (
            <div className="px-5 py-12 text-center text-sm">
              <Search
                className="text-muted-foreground mx-auto mb-3 size-6"
                aria-hidden="true"
              />
              <p className="font-medium">
                {selection === "all"
                  ? "暂无来源资料"
                  : selection === "selected"
                    ? "暂无已选资料"
                    : "暂无待选资料"}
              </p>
            </div>
          ) : mode === "cards" ? (
            <div className="p-3 sm:p-4">
              <StyleCardGrid label="待选款来源卡片" className={styles.cards}>
                {data?.items.map((item) => {
                  const reason = canApprove ? unavailableReason(item) : null
                  const known = data.decisions.get(item.source_key)
                  return <StyleListCard key={item.source_record_uuid} selected={selected === item.source_record_uuid}
                    title={<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <button type="button" className="hover:underline" id={"buyer-source-button-" + item.source_record_uuid}
                        aria-expanded={selected === item.source_record_uuid}
                        onClick={() => openDetail(item.source_record_uuid)}>{show(item.buyer_label)}</button>
                      <BuyerSourceKind source={item} />
                    </span>}
                    media={<BuyerSourceThumbnail key={`${item.source_record_uuid}:${item.source_revision}`} source={item} card />}
                    status={<ProductCardStatus>{buyerSourceStatus(item.status)}</ProductCardStatus>}
                    subtitle={<>
                      {pickingRole && (
                        <PickingOperationTags marks={item.operations_marks}
                          previewMark={previewRole ? previewMarks[markKey(item)] : undefined} />
                      )}
                      <BuyerSourceMetadata source={item} />
                    </>}
                    fields={[
                      ["附件", `${item.media_count} 张附件`],
                      ...(item.permanent_style_id || !item.active ? [["来源状态", <span key="source-flags" className="flex flex-wrap justify-end gap-1"><BuyerSourceFlags source={item} /></span>]] as const : []),
                      ...(reason ? [["办理状态", reason] as const] : []),
                      ...(known || item.decision ? [["选款结论", <PickingDecisionSummary key="decision" source={item} known={known} compact />]] as const : []),
                    ]}
                    actions={<Button variant="outline" onClick={() => openDetail(item.source_record_uuid)}>查看资料</Button>} />
                })}
              </StyleCardGrid>
            </div>
          ) : (
            <Table
              className="table-fixed"
              containerClassName="max-h-[32rem] xl:max-h-[calc(100dvh-24rem)] xl:min-h-80"
              containerProps={{ tabIndex: 0, "aria-label": "来源资料滚动区域" }}
            >
              <TableHeader className="bg-muted sticky top-0 z-10">
                <TableRow className="hover:bg-muted">
                  <TableHead>买手资料</TableHead>
                  <TableHead className="w-24 pr-3">状态 / 图片</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.items.map((item) => (
                  <TableRow
                    key={item.source_record_uuid}
                    className="focus-within:bg-muted/50 cursor-pointer"
                    onClick={(event) => {
                      if (
                        event.target instanceof Element &&
                        event.target.closest(
                          "button, a, input, select, textarea, label",
                        )
                      )
                        return
                      if (window.getSelection()?.toString()) return
                      openDetail(item.source_record_uuid)
                    }}
                    data-state={
                      selected === item.source_record_uuid
                        ? "selected"
                        : undefined
                    }
                  >
                    <TableCell className="min-w-0 py-4 whitespace-normal">
                      <div className="flex min-w-0 items-center gap-2">
                        <button
                          type="button"
                          id={"buyer-source-button-" + item.source_record_uuid}
                          className="focus-visible:ring-ring rounded-sm text-left text-sm font-semibold focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
                          aria-expanded={selected === item.source_record_uuid}
                          aria-controls={
                            selected ? "buyer-source-detail" : undefined
                          }
                          aria-label={
                            "查看买手 " +
                            show(item.buyer_label) +
                            " 的来源 " +
                            item.source_record_uuid +
                            " 的图片与详情"
                          }
                          onClick={() => openDetail(item.source_record_uuid)}
                        >
                          {show(item.buyer_label)}
                        </button>
                        <BuyerSourceKind source={item} />
                      </div>
                      <BuyerSourceMetadata source={item} />
                      {canApprove && unavailableReason(item) && (
                        <p className="text-muted-foreground mt-2 text-xs">
                          {unavailableReason(item)}
                        </p>
                      )}
                      <div className="mt-2">
                        <PickingDecisionSummary
                          source={item}
                          known={data.decisions.get(item.source_key)}
                          compact
                        />
                      </div>
                    </TableCell>
                    <TableCell className="py-4 pr-3 align-top">
                      <div className="flex flex-col items-start gap-2">
                        <BuyerSourceThumbnail
                          key={`${item.source_record_uuid}:${item.source_revision}`}
                          source={item}
                        />
                        <Badge
                          variant="secondary"
                          className="max-w-full text-left whitespace-normal"
                        >
                          {buyerSourceStatus(item.status)}
                        </Badge>
                        <BuyerSourceFlags source={item} />
                        <span className="text-muted-foreground tabular inline-flex items-center gap-1.5 text-xs">
                          <Images className="size-3.5" aria-hidden="true" />
                          {item.media_count} 张附件
                        </span>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}

          <nav
            className="border-border flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-xs"
            aria-label="买手资料分页"
          >
            <span className="text-muted-foreground tabular">
              {data
                ? "第 " +
                  page +
                  " / " +
                  Math.max(1, Math.ceil(data.total / PAGE_SIZE)) +
                  " 页"
                : "分页信息待加载"}
            </span>
            <div className="flex gap-1.5">
              <Button
                variant="outline"
                className="px-2.5"
                disabled={!data || page <= 1}
                onClick={() => {
                  selectSource(null)
                  setPage(page - 1)
                }}
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">上一页</span>
              </Button>
              <Button
                variant="outline"
                className="px-2.5"
                disabled={!data || page >= Math.ceil(data.total / PAGE_SIZE)}
                onClick={() => {
                  selectSource(null)
                  setPage(page + 1)
                }}
              >
                <span className="sr-only sm:not-sr-only">下一页</span>
                <ChevronRight className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </nav>
        </section>

        <div className={cn("min-w-0 xl:sticky xl:top-5", mode === "cards" && "xl:max-h-[calc(100dvh-2.5rem)] xl:overflow-y-auto")}>
          {selected ? (
            <BuyerSourceDetailPanel
              key={selected}
              uuid={selected}
              version={detailVersion}
              onClose={closeDetail}
              renderOperations={(source) => {
                const key = markKey(source)
                return (
                  <PickingOperations
                    key={`${key}:${Boolean(previewRole)}`}
                    source={source}
                    preview={previewRole !== null}
                    canMark={operationsView}
                    actorOpenId={account?.open_id}
                    previewMark={previewRole ? previewMarks[key] : undefined}
                    onPreview={previewRole === "operations" && account ? (mark) => {
                      setPreviewMarks((marks) => {
                        const next = { ...marks }
                        if (mark) next[key] = { ...mark, actor_open_id: account.open_id, actor_name: account.name, confirmed_at: null }
                        else delete next[key]
                        return next
                      })
                    } : undefined}
                    onSaved={refreshAll}
                  />
                )
              }}
              renderSelection={(source, knownDecision) => (
                <PickingSourceApproval
                  key={`${source.source_record_uuid}:${source.source_revision}:${source.permanent_style_id}:${account?.open_id}:${Boolean(previewRole)}`}
                  source={source}
                  knownDecision={knownDecision}
                  canApprove={canApprove}
                  preview={previewRole !== null}
                  collectRemark={pickingRole === "product_group"}
                  unavailableReason={
                    (!previewRole && (pendingError ?? (pendingWrites.length ? "请先核对待定结果" : null))) ||
                    (knownDecision && !source.decision ? "本次未返回先前同意结论，请刷新核对" : unavailableReason(source))
                  }
                  onApprove={(remark) => setReview({ sources: [source], remark: legacyApproval ? undefined : remark })}
                />
              )}
            />
          ) : (
            <section
              className="surface-panel hidden min-h-[32rem] flex-col items-center justify-center px-8 py-16 text-center xl:flex"
              aria-label="资料核对区"
            >
              <ScanLine
                className="text-muted-foreground size-9 stroke-1"
                aria-hidden="true"
              />
              <h2 className="mt-5 text-base font-semibold">
                选择一条资料开始核对
              </h2>
              <p className="text-muted-foreground mt-2 max-w-xs text-sm leading-relaxed">
                {operationsView ? "打开买手资料，查看原图和备注，再标记需求或专供。" : "打开一条买手资料，查看原图、备注和运营标记。"}
              </p>
            </section>
          )}
        </div>
      </div>
      {canRecoverApproval && review && (
        <BuyerPickingReview
          sources={review.sources}
          pendingWrites={pendingWrites}
          recoveryOnly={review.recoveryOnly}
          approvalRemark={review.remark}
          onPending={updatePending}
          onSaved={onSaved}
          onClose={() => {
            setReview(null)
            refresh()
            setDetailVersion((version) => version + 1)
          }}
          onInspect={(uuid) => {
            setReview(null)
            selectSource(uuid)
            setDetailVersion((version) => version + 1)
          }}
        />
      )}
    </div>
  )
}
