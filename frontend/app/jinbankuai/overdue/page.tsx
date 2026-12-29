"use client"

import "../mobile-records.css"

import { useEffect, useRef, useState, type FormEvent } from "react"
import Link from "next/link"
import { RefreshCw } from "lucide-react"
import { StyleWorkflowToggle } from "@/components/jinbankuai/style-workflow-toggle"
import { OwnerBadges } from "@/components/jinbankuai/owner-badges"
import { ProductCardImage, ProductCardStatus, StyleCardGrid, StyleListCard, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"

import {
  readOverduePageState,
  saveOverduePageState,
  type OverdueFilters,
  type OverdueQuery,
} from "@/components/jinbankuai/overdue-page-state"
import { Button, buttonClassName } from "@/components/ui/button"
import { ApiError, listStyles } from "@/lib/jinbankuai/api"
import { displayStyleNo, showDate } from "@/lib/jinbankuai/style-detail"
import {
  FLOW_STATUS,
  NODE_FILTER_OPTIONS,
  show,
  showNodeName,
} from "@/lib/jinbankuai/fields"
import type { PageData, StyleItem } from "@/lib/jinbankuai/types"
import { showHours, styleTiming } from "@/lib/jinbankuai/flow-timing"
import { OverdueHours } from "@/components/jinbankuai/overdue-hours"

const PAGE_SIZE = 20
const EMPTY_FILTERS: OverdueFilters = {
  styleNo: "",
  node: "",
  owner: "",
  status: "",
}
const inputClassName =
  "border-border bg-background focus-visible:ring-ring h-9 w-full rounded-lg border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none"

export default function OverduePage() {
  const [draft, setDraft] = useState<OverdueFilters>(
    () => readOverduePageState()?.draft ?? { ...EMPTY_FILTERS },
  )
  const [query, setQuery] = useState<OverdueQuery>(
    () => readOverduePageState()?.query ?? { ...EMPTY_FILTERS, workflowVersion: 2, page: 1 },
  )
  const restoreScroll = useRef(readOverduePageState()?.scrollY ?? 0)
  const restored = useRef(false)
  const sequence = useRef(0)
  const [attempt, setAttempt] = useState(0)
  const [data, setData] = useState<PageData<StyleItem> | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<StyleListMode>(() => readOverduePageState()?.mode ?? "table")
  const [photo, setPhoto] = useState<{ styleNo: string; url: string } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const current = ++sequence.current

    void listStyles(
      {
        workflow_version: query.workflowVersion,
        overdue: true,
        style_no: query.styleNo || undefined,
        node: query.node || undefined,
        owner: query.owner || undefined,
        status: query.status || undefined,
        page: query.page,
        page_size: PAGE_SIZE,
      },
      { signal: controller.signal },
    )
      .then((result) => {
        if (controller.signal.aborted || current !== sequence.current) return
        const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE))
        if (query.page > lastPage) {
          sequence.current += 1
          setQuery((current) => ({ ...current, page: lastPage }))
          return
        }
        setData(result)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || current !== sequence.current) return
        setError(
          cause instanceof ApiError
            ? cause.message
            : "超期清单加载失败，请重试",
        )
      })
      .finally(() => {
        if (!controller.signal.aborted && current === sequence.current)
          setLoading(false)
      })

    return () => {
      controller.abort()
      sequence.current += 1
    }
  }, [query, attempt])

  useEffect(() => {
    function save() {
      if (!restored.current) return
      saveOverduePageState({ query, draft, mode, scrollY: window.scrollY })
    }
    saveOverduePageState({
      query,
      draft,
      mode,
      scrollY: restored.current ? window.scrollY : restoreScroll.current,
    })
    window.addEventListener("scroll", save, { passive: true })
    return () => window.removeEventListener("scroll", save)
  }, [query, draft, mode])

  useEffect(() => {
    if (!loading && !error && data && !restored.current) {
      restored.current = true
      window.scrollTo(0, restoreScroll.current)
    }
  }, [loading, error, data])

  function invalidate() {
    sequence.current += 1
    setLoading(true)
    setData(null)
    setError(null)
  }

  function changeQuery(next: OverdueQuery) {
    invalidate()
    // An explicit action takes over from a navigation scroll restoration.
    restored.current = true
    setQuery(next)
  }

  function switchWorkflow(workflowVersion: OverdueQuery["workflowVersion"]) {
    setPhoto(null)
    changeQuery({ ...query, workflowVersion, page: 1 })
  }

  function refresh() {
    invalidate()
    setAttempt((value) => value + 1)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    changeQuery({
      ...draft,
      workflowVersion: query.workflowVersion,
      styleNo: draft.styleNo.trim(),
      owner: draft.owner.trim(),
      page: 1,
    })
  }

  function reset() {
    setDraft({ ...EMPTY_FILTERS })
    changeQuery({ ...EMPTY_FILTERS, workflowVersion: query.workflowVersion, page: 1 })
  }

  const items = loading || error ? [] : (data?.items ?? [])
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const hasResult = !loading && !error && data !== null

  return (
    <div className="app-content-wide min-w-0" aria-busy={loading}>
      <header className="page-header">
        <div className="min-w-0">
          <h1 className="page-title">超期清单</h1>
          <p className="page-subtitle">
            查看超期款式、当前环节和负责人
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StyleWorkflowToggle value={query.workflowVersion} onChange={switchWorkflow} />
          <Button variant="outline" onClick={refresh} disabled={loading}>
            <RefreshCw aria-hidden="true" className="size-4" />
            刷新
          </Button>
        </div>
      </header>

      <section className="surface-panel p-4" aria-label="超期清单查询条件">
        <form
          onSubmit={submit}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.nativeEvent.isComposing)
              event.preventDefault()
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <label className="flex min-w-40 flex-1 flex-col gap-1 sm:flex-none">
            <span className="text-muted-foreground text-xs">款号</span>
            <input
              className={inputClassName}
              value={draft.styleNo}
              placeholder="支持模糊搜索"
              onChange={(event) =>
                setDraft({ ...draft, styleNo: event.target.value })
              }
            />
          </label>
          <label className="flex min-w-36 flex-1 flex-col gap-1 sm:flex-none">
            <span className="text-muted-foreground text-xs">当前节点</span>
            <select
              className={inputClassName}
              value={draft.node}
              onChange={(event) =>
                setDraft({ ...draft, node: event.target.value })
              }
            >
              <option value="">全部节点</option>
              {NODE_FILTER_OPTIONS.map((node) => (
                <option key={node.value} value={node.value}>
                  {node.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-32 flex-1 flex-col gap-1 sm:flex-none">
            <span className="text-muted-foreground text-xs">负责人</span>
            <input
              className={inputClassName}
              value={draft.owner}
              placeholder="输入负责人"
              onChange={(event) =>
                setDraft({ ...draft, owner: event.target.value })
              }
            />
          </label>
          <label className="flex min-w-32 flex-1 flex-col gap-1 sm:flex-none">
            <span className="text-muted-foreground text-xs">流程状态</span>
            <select
              className={inputClassName}
              value={draft.status}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  status: event.target.value as OverdueFilters["status"],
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
          <div className="flex gap-2 sm:ml-auto">
            <Button type="submit">查询</Button>
            <Button variant="outline" onClick={reset}>
              清空条件
            </Button>
          </div>
        </form>
      </section>

      <section
        className="surface-panel flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
        aria-live="polite"
        aria-atomic="true"
      >
        {loading ? (
          <span className="text-muted-foreground">正在加载超期清单…</span>
        ) : error ? (
          <span className="text-danger">超期清单加载失败</span>
        ) : (
          <span>
            {query.workflowVersion === 1 ? "历史查询" : "新流程"} · 共 <strong className="tabular">{total}</strong> 个超期款
          </span>
        )}
        <StyleViewToggle mode={mode} onChange={setMode} />
      </section>

      {mode === "cards" && items.length > 0 ? (
        <StyleCardGrid label="超期款式卡片">
          {items.map((item) => {
            const title = displayStyleNo(item.style_no, item.is_archived)
            const key = item.is_archived === false && item.permanent_style_id ? item.permanent_style_id : item.style_no
            return <StyleListCard key={item.style_no} title={title}
              media={<ProductCardImage label={`${title} 的鞋图`} image={item.image}
                onPreview={(url) => setPhoto({ styleNo: title, url })} />}
              subtitle={showNodeName(item.current_node)} status={<ProductCardStatus>{show(item.flow_status)}</ProductCardStatus>}
              fields={[
                ["负责人", <OwnerBadges key="owner" owner={item.owner} owners={item.owners} align="start" />],
                ["节点时间", showDate(item.node_enter_time)],
                ["已停留", showHours(styleTiming(item).stay)],
                ["标准时长", showHours(styleTiming(item).standard)],
                ["超期时长", <OverdueHours key="overdue" hours={styleTiming(item).overdue} />],
              ]} actions={<Link className={`${buttonClassName} border-border hover:bg-muted border`}
                href={`/jinbankuai/styles/${encodeURIComponent(key)}`}
                onClick={() => saveOverduePageState({ query, draft, mode, scrollY: window.scrollY })}>款详情</Link>} />
          })}
        </StyleCardGrid>
      ) : <section
        className="mobile-records table-panel focus-visible:ring-ring min-w-0 md:overflow-x-auto focus-visible:ring-2 focus-visible:outline-none"
        aria-label="超期款列表"
        tabIndex={0}
      >
        <table role="table" className="w-full text-sm md:min-w-[58rem]">
          <thead className="table-head-row">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                款号
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                当前节点
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                停留时长
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                标准时长
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                超期时长
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                负责人
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                流程状态
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                进入节点
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td
                  colSpan={8}
                  className="text-muted-foreground px-3 py-12 text-center"
                >
                  <div className="sticky left-4 w-[calc(100vw-4rem)] max-w-prose md:static md:w-auto md:max-w-none">
                    正在加载超期款…
                  </div>
                </td>
              </tr>
            )}
            {!loading && error && (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center">
                  <div className="sticky left-4 w-[calc(100vw-4rem)] max-w-prose md:static md:w-auto md:max-w-none">
                    <div role="alert">
                      <p className="font-medium">暂时无法加载超期清单</p>
                      <p className="text-muted-foreground mx-auto mt-2 max-w-prose break-words">
                        {error}
                      </p>
                      <Button
                        className="mt-4"
                        variant="outline"
                        onClick={refresh}
                      >
                        重新加载
                      </Button>
                    </div>
                  </div>
                </td>
              </tr>
            )}
            {hasResult && items.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center">
                  <div className="sticky left-4 w-[calc(100vw-4rem)] max-w-prose md:static md:w-auto md:max-w-none">
                    {query.page > 1 ? (
                      <>
                        <p className="font-medium">当前页暂无超期款</p>
                        <p className="text-muted-foreground mt-2">
                          数据可能已更新，可返回第一页查看
                        </p>
                        <Button
                          variant="outline"
                          className="mt-4"
                          onClick={() => changeQuery({ ...query, page: 1 })}
                        >
                          返回第一页
                        </Button>
                      </>
                    ) : (
                      <>
                        <p className="font-medium">当前条件下暂无超期款</p>
                        <p className="text-muted-foreground mt-2">
                          未设标准时长的环节不参与超期判定。
                        </p>
                        {query.workflowVersion === 2 && (
                          <Button variant="outline" className="mt-3" onClick={() => switchWorkflow(1)}>
                            前往历史查询
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            )}
            {items.map((item) => (
              <tr
                key={item.style_no}
                className="border-border table-row border-t"
              >
                <td data-label="款号" className="px-3 py-2 font-mono">
                  <Link
                    className="focus-visible:ring-ring rounded-sm underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none"
                    href={`/jinbankuai/styles/${encodeURIComponent(item.is_archived === false && item.permanent_style_id ? item.permanent_style_id : item.style_no)}`}
                    onClick={() =>
                      saveOverduePageState({
                        query,
                        draft,
                        mode,
                        scrollY: window.scrollY,
                      })
                    }
                  >
                    {displayStyleNo(item.style_no, item.is_archived)}
                  </Link>
                </td>
                <td data-label="当前环节" className="px-3 py-2">{showNodeName(item.current_node)}</td>
                <td data-label="已停留" className="tabular px-3 py-2 text-right">
                  {showHours(styleTiming(item).stay)}
                </td>
                <td data-label="标准时长" className="tabular px-3 py-2 text-right">
                  {showHours(styleTiming(item).standard)}
                </td>
                <td data-label="超期时长" className="tabular px-3 py-2 text-right">
                  <OverdueHours hours={styleTiming(item).overdue} />
                </td>
                <td data-label="负责人" className="px-3 py-2">
                  <OwnerBadges
                    owner={item.owner}
                    owners={item.owners}
                    align="start"
                  />
                </td>
                <td data-label="状态" className="px-3 py-2">{show(item.flow_status)}</td>
                <td data-label="节点时间" className="text-muted-foreground px-3 py-2">
                  {showDate(item.node_enter_time)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>}

      <nav
        className="flex flex-wrap items-center justify-between gap-3 text-sm"
        aria-label="超期清单分页"
      >
        <span className="text-muted-foreground">
          {hasResult ? (
            <>
              第{" "}
              <span className="tabular">
                {query.page} / {totalPages}
              </span>{" "}
              页
            </>
          ) : (
            "分页信息待加载"
          )}
        </span>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={!hasResult || query.page <= 1}
            onClick={() => changeQuery({ ...query, page: query.page - 1 })}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            disabled={!hasResult || query.page >= totalPages}
            onClick={() => changeQuery({ ...query, page: query.page + 1 })}
          >
            下一页
          </Button>
        </div>
      </nav>
      {photo && <ImagePreviewDialog url={photo.url} title={`${photo.styleNo}鞋图`} onClose={() => setPhoto(null)} />}
    </div>
  )
}
