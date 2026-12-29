"use client"

import "../mobile-records.css"

/**
 * 商品进度列表与单款流程总览。
 *
 * 查询区位于表格上方；输入条件点查询提交，节点选择即筛选。
 * 表格和分页都使用已提交条件，不把正在编辑的款号/状态夹带进节点筛选。
 */

import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowUpRight, LoaderCircle, RefreshCw } from "lucide-react"
import Link from "next/link"
import { StyleWorkflowToggle } from "@/components/jinbankuai/style-workflow-toggle"
import { StyleProgressPreview } from "@/components/jinbankuai/style-progress-preview"
import { OwnerBadges } from "@/components/jinbankuai/owner-badges"
import { OverdueHours } from "@/components/jinbankuai/overdue-hours"
import { showHours, styleTiming } from "@/lib/jinbankuai/flow-timing"
import { displayStyleNo } from "@/lib/jinbankuai/style-detail"
import { StyleImageThumbnail } from "@/components/jinbankuai/style-image-thumbnail"
import { ProductCardImage, ProductCardStatus, StyleCardGrid, StyleListCard, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { PermanentStyleIdentity } from "@/components/jinbankuai/permanent-style-identity"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"
import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { Button, buttonClassName } from "@/components/ui/button"
import { ApiError, listStyles } from "@/lib/jinbankuai/api"
import {
  FLOW_STATUS,
  STYLE_PROGRESS_NODE_OPTIONS,
  show,
  showNodeName,
} from "@/lib/jinbankuai/fields"
import {
  readStylesPageState,
  saveStylesPageState,
} from "@/lib/jinbankuai/styles-page-state"
import { useRefreshOnVisibility } from "@/lib/jinbankuai/use-refresh-on-visibility"
import { showDate } from "@/lib/jinbankuai/style-detail"
import type { PageData, StyleItem, StyleListQuery, StyleWorkflowVersion } from "@/lib/jinbankuai/types"
import { StylesCardsLoading, StylesTableLoading } from "./styles-loading"

const columns = [
  "款式 / 永久身份号",
  "当前环节 · 负责人",
  "停留 / 节点时间",
  "进度与超期",
  "查看",
]

export default function StylesPage() {
  // 已提交的条件：表格、合计、分页都看这个
  const [query, commitQuery] = useState<StyleListQuery>(
    () =>
      readStylesPageState()?.query ?? {
        workflow_version: 2,
        page: 1,
        page_size: 20,
      },
  )
  const workflowVersion = query.workflow_version ?? 2
  // 正在编辑的条件：输入框绑这个，点查询才写进 query
  const [draft, setDraft] = useState<StyleListQuery>(
    () => readStylesPageState()?.draft ?? { page: 1, page_size: 20 },
  )
  const restoreScroll = useRef(readStylesPageState()?.scrollY ?? 0)
  const restored = useRef(false)
  const tableRef = useRef<HTMLDivElement>(null)
  const tablePosition = useRef({
    top: readStylesPageState()?.tableScrollTop ?? 0,
    left: readStylesPageState()?.tableScrollLeft ?? 0,
  })
  const activeLoad = useRef<AbortController | null>(null)

  const [data, setData] = useState<PageData<StyleItem> | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pageTarget, setPageTarget] = useState(() => String(query.page ?? 1))
  const [pageTargetError, setPageTargetError] = useState<string | null>(null)
  const [selectedStyleNo, setSelectedStyleNo] = useState<string | null>(null)
  const [mode, setMode] = useState<StyleListMode>(() => readStylesPageState()?.mode ?? "table")
  const [imagePreview, setImagePreview] = useState<{
    styleNo: string
    url: string
  } | null>(null)

  const setQuery = useCallback((next: StyleListQuery) => {
    activeLoad.current?.abort()
    setPageTarget(String(next.page ?? 1))
    setPageTargetError(null)
    setLoading(true)
    setError(null)
    setSelectedStyleNo(null)
    commitQuery(next)
  }, [])

  const load = useCallback(async (q: StyleListQuery) => {
    activeLoad.current?.abort()
    const controller = new AbortController()
    activeLoad.current = controller
    if (restored.current) {
      tablePosition.current = { top: 0, left: 0 }
      tableRef.current?.scrollTo(0, 0)
    }
    try {
      const d = await listStyles({ ...q, exclude_picking: true }, { signal: controller.signal })
      if (controller.signal.aborted) return
      const lastPage = Math.max(1, Math.ceil(d.total / (q.page_size ?? 20)))
      if ((q.page ?? 1) > lastPage) {
        setQuery({ ...q, page: lastPage })
        return
      }
      setData(d)
    } catch (e) {
      if (controller.signal.aborted) return
      // 网络失败和没有数据是不同状态
      setError(e instanceof ApiError ? e.message : "加载失败")
      setData(null)
    } finally {
      if (activeLoad.current === controller) {
        activeLoad.current = null
        if (!controller.signal.aborted) setLoading(false)
      }
    }
  }, [setQuery])

  function refresh() {
    setLoading(true)
    setError(null)
    setSelectedStyleNo(null)
    void load(query)
  }

  useRefreshOnVisibility(() => {
    if (!selectedStyleNo) refresh()
  })

  useEffect(() => {
    // Skip a stale query if the user switches workflows before the request starts.
    let active = true
    queueMicrotask(() => {
      if (active) void load(query)
    })
    return () => {
      active = false
      activeLoad.current?.abort()
    }
  }, [query, load])

  useEffect(() => {
    saveStylesPageState({
      query,
      draft,
      mode,
      scrollY: restoreScroll.current,
      tableScrollTop: tablePosition.current.top,
      tableScrollLeft: tablePosition.current.left,
    })
  }, [query, draft, mode])

  useEffect(() => {
    if (!loading && !error && data && !restored.current) {
      restored.current = true
      window.scrollTo(0, restoreScroll.current)
      tableRef.current?.scrollTo(
        tablePosition.current.left,
        tablePosition.current.top,
      )
    }
  }, [loading, error, data])

  function switchWorkflow(version: StyleWorkflowVersion) {
    setData(null)
    setImagePreview(null)
    restored.current = true
    restoreScroll.current = 0
    setQuery({ ...query, workflow_version: version, page: 1 })
  }

  function submit() {
    setQuery({ ...draft, workflow_version: workflowVersion, page: 1 })
  }

  function reset() {
    const empty: StyleListQuery = { page: 1, page_size: 20 }
    setDraft(empty)
    setQuery({ ...empty, workflow_version: workflowVersion })
  }

  function filterNode(node: string | undefined) {
    setDraft((value) => ({ ...value, node }))
    setQuery({ ...query, node, page: 1 })
  }

  function openFlow(styleNo: string) {
    setSelectedStyleNo(styleNo)
    requestAnimationFrame(() =>
      document
        .getElementById("style-flow-preview-title")
        ?.focus({ preventScroll: false }),
    )
  }

  function collapseFlow() {
    const styleNo = selectedStyleNo
    setSelectedStyleNo(null)
    if (styleNo)
      requestAnimationFrame(() =>
        document
          .getElementById(`style-flow-trigger-${encodeURIComponent(styleNo)}`)
          ?.focus({ preventScroll: false }),
      )
  }

  const total = data?.total ?? 0
  const items = loading || error ? [] : (data?.items ?? [])
  const totalPages = Math.max(1, Math.ceil(total / (query.page_size ?? 20)))

  function jumpToPage() {
    if (loading || error || total === 0) return
    const text = pageTarget.trim()
    const page = Number(text)
    if (
      !/^\d+$/.test(text) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > totalPages
    ) {
      setPageTargetError(`请输入 1–${totalPages} 的整数页码`)
      return
    }
    setPageTargetError(null)
    setPageTarget(String(page))
    if (page !== (query.page ?? 1)) {
      setQuery({ ...query, page })
    }
  }

  function rememberList() {
    restoreScroll.current = window.scrollY
    saveStylesPageState({
      query,
      draft,
      mode,
      scrollY: window.scrollY,
      tableScrollTop: tableRef.current?.scrollTop ?? 0,
      tableScrollLeft: tableRef.current?.scrollLeft ?? 0,
    })
  }

  return (
    <div className="app-content-wide styles-workspace">
      <header className="page-header">
        <div>
          <h1 className="page-title">商品进度</h1>
          <p className="page-subtitle mt-1">
            查看选款后的当前环节、负责人和流程记录
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StyleWorkflowToggle value={workflowVersion} onChange={switchWorkflow} />
          <Button
            variant="outline"
            disabled={loading}
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            刷新
          </Button>
        </div>
      </header>

      <form
        className="surface-panel workspace-filters"
        aria-label="商品进度筛选"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <fieldset className="styles-filter-grid">
          <label className="workspace-field styles-search">
            <span>款号</span>
            <input
              placeholder="输入款号查询"
              value={draft.style_no ?? ""}
              onChange={(event) =>
                setDraft({ ...draft, style_no: event.target.value })
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.nativeEvent.isComposing)
                  event.preventDefault()
              }}
            />
          </label>
          <label className="workspace-field">
            <span>流程状态</span>
            <select
              value={draft.status ?? ""}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  status: (event.target.value ||
                    undefined) as StyleListQuery["status"],
                })
              }
            >
              <option value="">全部状态</option>
              {FLOW_STATUS.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </label>
          <label className="workspace-field">
            <span>当前款所属节点</span>
            <select
              aria-label="当前款所属节点"
              aria-describedby="style-node-filter-hint"
              value={draft.node ?? ""}
              onChange={(event) => filterNode(event.target.value || undefined)}
            >
              <option value="">全部节点</option>
              {STYLE_PROGRESS_NODE_OPTIONS.map((node) => (
                <option key={node.value} value={node.value}>
                  {node.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.overdue ?? false}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  overdue: event.target.checked || undefined,
                })
              }
            />
            只看超期
          </label>
          <div className="flex gap-2">
            <Button type="submit">查询</Button>
            <Button variant="outline" onClick={reset}>
              清空
            </Button>
          </div>
        </fieldset>
        <p
          id="style-node-filter-hint"
          className="text-muted-foreground mt-3 text-xs"
        >
          节点选中即筛选，其他条件点击查询
        </p>
      </form>

      <StyleProgressPreview
        key={workflowVersion}
        styleNo={selectedStyleNo}
        listLoading={loading}
        onOpenDetail={rememberList}
        onCollapse={collapseFlow}
      />

      <section
        className="table-panel"
        aria-labelledby="styles-list-title"
      >
        <header className="workspace-table-toolbar">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 id="styles-list-title" className="text-base font-semibold">
                款式列表
              </h2>
              <span
                className={loading
                  ? "inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground"
                  : "tabular text-muted-foreground text-xs"}
                role="status"
              >
                {loading
                  ? <><LoaderCircle aria-hidden="true" className="size-3 motion-safe:animate-spin" />正在加载商品进度…</>
                  : error
                    ? "加载失败"
                    : `${workflowVersion === 1 ? "历史查询" : "新流程"} · 共 ${total} 个款`}
                {!loading && !error && query.node
                  ? ` · ${showNodeName(query.node)}`
                  : ""}
                {!loading && !error && query.overdue ? " · 只看超期" : ""}
              </span>
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              {mode === "table" ? "点击整行查看流程" : "点击款号查看流程"} · 悬停或点击鞋图放大 · 在我的待办办理
            </p>
          </div>
          <StyleViewToggle mode={mode} onChange={setMode} />
        </header>
        {mode === "cards" && loading ? (
          <div aria-busy="true"><StylesCardsLoading /></div>
        ) : mode === "cards" && items.length > 0 ? (
          <div className="p-3 sm:p-4">
            <StyleCardGrid label="商品进度款式卡片">
              {items.map((s) => {
                const title = displayStyleNo(s.style_no, s.is_archived)
                const selected = selectedStyleNo === s.style_no
                return <StyleListCard key={s.style_no} selected={selected}
                  title={<button type="button" className="cursor-pointer hover:underline" aria-label={`查看 ${title} 的流程`}
                    aria-expanded={selected} aria-controls="style-flow-preview" onClick={() => openFlow(s.style_no)}
                    id={`style-flow-trigger-${encodeURIComponent(s.style_no)}`}>{title}</button>}
                  media={<ProductCardImage label={`${title} 的鞋图`} image={s.image}
                    onPreview={(url) => setImagePreview({ styleNo: title, url })} />}
                  status={<ProductCardStatus tone={s.flow_status === "已完成" ? "success" : s.flow_status === "阻塞" ? "danger" : "neutral"}>{show(s.flow_status)}</ProductCardStatus>}
                  subtitle={<>{show(s.brand_name)} · {showNodeName(s.current_node)}{s.current_node_status && ` · ${s.current_node_status}`}<PermanentStyleIdentity value={s.permanent_style_id} compact /></>}
                  fields={[
                    ["负责人", <OwnerBadges key="owner" owner={s.owner} owners={s.owners} align="start" />],
                    ["节点时间", showDate(s.node_enter_time)],
                    ["停留时长", showHours(styleTiming(s).stay)],
                    ["超期 / 剩余", <OverdueHours key="overdue" hours={styleTiming(s).overdue} />],
                  ]}
                  actions={<Link href={`/jinbankuai/styles/${encodeURIComponent(s.is_archived === false && s.permanent_style_id ? s.permanent_style_id : s.style_no)}`} prefetch={false}
                    onClick={rememberList} className={`${buttonClassName} border-border hover:bg-muted border`}>款详情 <ArrowUpRight aria-hidden="true" className="size-3.5" /></Link>} />
              })}
            </StyleCardGrid>
          </div>
        ) : <div
          className="mobile-records workspace-table-scroll focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none"
          ref={tableRef}
          tabIndex={0}
          role="region"
          aria-label="商品进度列表"
          aria-busy={loading}
        >
          <table role="table" className="styles-table text-sm">
            <caption className="sr-only">
              商品进度列表，单击鞋图放大，点击行查看款流程；键盘可聚焦鞋图或款号并按回车打开
            </caption>
            <thead className="table-head-row">
              <tr>
                {columns.map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && <StylesTableLoading />}
              {!loading && error && (
                <tr>
                  <td colSpan={columns.length} className="px-5 py-12">
                    <div role="alert" className="space-y-3">
                      <p className="text-danger">{error}</p>
                      <Button
                        variant="outline"
                        onClick={refresh}
                      >
                        重新加载
                      </Button>
                    </div>
                  </td>
                </tr>
              )}
              {!loading && !error && items.length === 0 && (
                <tr>
                  <td
                    colSpan={columns.length}
                    className="text-muted-foreground"
                  >
                    <div className="py-6 text-center whitespace-normal">
                      {workflowVersion === 2 ? (
                        <>
                          <p>当前条件下暂无新流程款式</p>
                          <Button variant="outline" className="text-foreground mt-3" onClick={() => switchWorkflow(1)}>
                            前往历史查询
                          </Button>
                        </>
                      ) : "当前条件下暂无历史款式，请调整查询条件。"}
                    </div>
                  </td>
                </tr>
              )}
              {items.map((s) => (
                <tr
                  key={s.style_no}
                  data-selected={selectedStyleNo === s.style_no}
                  onClick={(event) => {
                    if (
                      event.target instanceof Element &&
                      event.target.closest("button, a, input, select, textarea")
                    )
                      return
                    if (window.getSelection()?.toString()) return
                    openFlow(s.style_no)
                  }}
                  className="styles-data-row table-row cursor-pointer"
                >
                  <td data-mobile-wide="">
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className="shrink-0 cursor-default"
                        onClick={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => event.stopPropagation()}
                      >
                        <StyleImageThumbnail
                          variant="progress"
                          styleNo={displayStyleNo(s.style_no, s.is_archived)}
                          image={s.image}
                          disabled={false}
                          onPreview={(url) =>
                            setImagePreview({ styleNo: displayStyleNo(s.style_no, s.is_archived), url })
                          }
                        />
                      </div>
                      <div className="min-w-0">
                        <Button
                          id={`style-flow-trigger-${encodeURIComponent(s.style_no)}`}
                          variant="ghost"
                          className="-ml-2 px-2 font-mono whitespace-nowrap"
                          aria-label={`查看 ${displayStyleNo(s.style_no, s.is_archived)} 的流程`}
                          aria-pressed={selectedStyleNo === s.style_no}
                          aria-expanded={selectedStyleNo === s.style_no}
                          aria-controls="style-flow-preview"
                          onClick={() => openFlow(s.style_no)}
                        >
                          {displayStyleNo(s.style_no, s.is_archived)}
                        </Button>
                        <PermanentStyleIdentity
                          value={s.permanent_style_id}
                          compact
                        />
                        <span className="text-muted-foreground mt-1 block text-xs">
                          {show(s.brand_name)}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td data-label="当前环节 · 负责人">
                    <span className="font-medium">
                      {showNodeName(s.current_node)}
                      {s.current_node_status && <span className="text-success ml-2 text-xs">{s.current_node_status}</span>}
                    </span>
                    <div className="mt-2">
                      <OwnerBadges
                        owner={s.owner}
                        owners={s.owners}
                        align="start"
                      />
                    </div>
                  </td>
                  <td data-label="停留 / 节点时间">
                    <span className="tabular font-medium">
                      {showHours(styleTiming(s).stay)}
                    </span>
                    <time className="tabular text-muted-foreground mt-2 block text-xs">
                      {showDate(s.node_enter_time)}
                    </time>
                  </td>
                  <td data-label="进度与超期">
                    <span className="workspace-status">
                      {show(s.flow_status)}
                    </span>
                    <div className="text-muted-foreground mt-2 text-xs">
                      时限 <OverdueHours hours={styleTiming(s).overdue} />
                    </div>
                  </td>
                  <td>
                    <Link
                      href={`/jinbankuai/styles/${encodeURIComponent(s.is_archived === false && s.permanent_style_id ? s.permanent_style_id : s.style_no)}`}
                      prefetch={false}
                      onClick={rememberList}
                      className={`${buttonClassName} border-border hover:bg-muted border`}
                    >
                      款详情
                      <ArrowUpRight aria-hidden="true" className="size-3.5" />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
        <footer className="workspace-table-footer text-xs">
          {loading ? <Skeleton aria-hidden="true" className="h-3 w-32" /> : (
            <span className="tabular text-muted-foreground">
              {error ? "—" : `共 ${total} 款 · 第 ${query.page ?? 1} / ${totalPages} 页`}
            </span>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-muted-foreground flex items-center gap-2">
              每页
              <select
                className="border-border bg-card h-9 rounded-lg border px-2"
                value={query.page_size ?? 20}
                disabled={loading}
                onChange={(event) => {
                  const pageSize = Number(event.target.value)
                  setDraft((value) => ({ ...value, page_size: pageSize }))
                  setQuery({
                    ...query,
                    page_size: pageSize,
                    page: 1,
                  })
                }}
              >
                {[20, 50, 100].map((size) => (
                  <option key={size} value={size}>
                    {size} 款
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="outline"
              disabled={loading || error !== null || (query.page ?? 1) <= 1}
              onClick={() =>
                setQuery({ ...query, page: (query.page ?? 1) - 1 })
              }
            >
              上一页
            </Button>
            <Button
              variant="outline"
              disabled={
                loading || error !== null || (query.page ?? 1) >= totalPages
              }
              onClick={() =>
                setQuery({ ...query, page: (query.page ?? 1) + 1 })
              }
            >
              下一页
            </Button>
            <form
              className="flex items-center gap-2"
              aria-label="跳转到指定页"
              onSubmit={(event) => {
                event.preventDefault()
                jumpToPage()
              }}
            >
              <label className="text-muted-foreground flex items-center gap-2">
                跳至
                <input
                  type="text"
                  inputMode="numeric"
                  enterKeyHint="go"
                  aria-label="跳转页码"
                  aria-invalid={pageTargetError ? true : undefined}
                  aria-describedby={
                    pageTargetError
                      ? "style-page-jump-error"
                      : "style-page-jump-hint"
                  }
                  className="border-border bg-card text-foreground tabular focus-visible:ring-ring h-9 w-16 rounded-lg border px-2 text-center text-sm focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                  value={pageTarget}
                  disabled={loading || error !== null || total === 0}
                  onChange={(event) => {
                    setPageTarget(event.target.value)
                    setPageTargetError(null)
                  }}
                />
                页
              </label>
              <span id="style-page-jump-hint" className="sr-only">
                可输入 1 至 {totalPages} 页，按回车或点击跳转
              </span>
              <Button
                type="submit"
                variant="outline"
                disabled={loading || error !== null || total === 0}
              >
                跳转
              </Button>
            </form>
            {pageTargetError && (
              <p
                id="style-page-jump-error"
                role="alert"
                className="text-danger w-full"
              >
                {pageTargetError}
              </p>
            )}
          </div>
        </footer>
      </section>
      {imagePreview && (
        <ImagePreviewDialog
          key={`${imagePreview.styleNo}:${imagePreview.url}`}
          url={imagePreview.url}
          title={`${imagePreview.styleNo} · 鞋图`}
          onClose={() => setImagePreview(null)}
        />
      )}
    </div>
  )
}
