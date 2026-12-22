"use client"

import Link from "next/link"
import { useCallback, useId, useRef, useState, type FormEvent } from "react"
import { History, RefreshCw, Search } from "lucide-react"
import { Badge } from "@/components/jinbankuai/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { listActivityLogs } from "@/lib/jinbankuai/api"
import { showNodeName } from "@/lib/jinbankuai/fields"
import { displayStyleNo, showRecordTime } from "@/lib/jinbankuai/style-detail"
import { executionDetails, executionLabels } from "@/lib/jinbankuai/activity-execution"
import type { ActivityCategory, ActivityExecutionType, ActivityLogItem, ActivityModule } from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

const PAGE_SIZE = 20
const initialQuery = { q: "", page: 1, module: "" as ActivityModule | "", execution: "" as ActivityExecutionType | "" }
const executionStyles: Record<ActivityExecutionType, string> = {
  manual: "border-success/30 bg-success/5 text-success-text",
  automatic: "border-[var(--workspace-tab-selected-border)] bg-[var(--workspace-tab-selected-bg)] text-[var(--workspace-tab-selected-ink)]",
  history: "bg-muted text-foreground",
  unknown: "border-dashed text-muted-foreground",
}
const modules: [ActivityModule, string][] = [
  ["materials", "资料收集"], ["review", "审版与下单审批"], ["qc", "登记 QC"],
  ["pricing", "定价"], ["picking", "待选款"], ["buyer", "买手提报"], ["tasks", "待办"],
  ["archive", "建档与身份"], ["workflow", "流程流转"], ["settings", "流程设置"],
]

type Scope = {
  category?: ActivityCategory
  module?: ActivityModule
  styleReference?: string
}

export function ActivityLogButton({ title, module }: { title: string; module: ActivityModule }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <Button ref={trigger} variant="outline" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <History aria-hidden="true" className="size-4" />操作记录
    </Button>
    {open && <ConfirmationDialog open title={title} size="wide" stickyHeader onClose={() => {
      setOpen(false)
      requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
    }}>
      <ActivityLogList module={module} />
    </ConfirmationDialog>}
  </>
}

export function ActivityLogPanel({ styleReference }: { styleReference: string }) {
  const heading = useId()
  const [open, setOpen] = useState(false)
  return (
    <details className="surface-panel min-w-0" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary id={heading} className="flex min-h-11 cursor-pointer items-center gap-2 px-4 py-3 text-sm font-semibold sm:px-5">
        <History aria-hidden="true" className="size-4" />本款操作记录
      </summary>
      {open && <section aria-labelledby={heading} className="border-border border-t p-3 sm:p-4">
        <ActivityLogList styleReference={styleReference} />
      </section>}
    </details>
  )
}

export function ActivityLogList({ category = "business", module, styleReference }: Scope) {
  const id = useId()
  const [draft, setDraft] = useState("")
  const [draftModule, setDraftModule] = useState<ActivityModule | "">("")
  const [draftExecution, setDraftExecution] = useState<ActivityExecutionType | "">("")
  const [query, setQuery] = useState(initialQuery)
  const showFilter = category === "business" && !module
  const load = useCallback((signal: AbortSignal) =>
    listActivityLogs({
      category,
      module: module || (showFilter && query.module ? query.module : undefined),
      style_reference: styleReference,
      execution_type: query.execution || undefined,
      q: query.q || undefined,
      page: query.page,
      page_size: PAGE_SIZE,
    }, { signal }),
  [category, module, query, showFilter, styleReference])
  const { result, refresh } = useReadResult(load)
  const loading = result.status === "loading"
  const data = result.status === "success" ? result.data : null
  const filtered = Boolean(query.q || query.module || query.execution)
  // 老版本可能忽略执行方式参数，不能把未筛选的一页当作匹配结果。
  const mismatched = query.execution && data?.items.some((row) => row.execution_type !== query.execution)

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const q = draft.trim()
    if (q === query.q && draftModule === query.module && draftExecution === query.execution && query.page === 1) refresh()
    else setQuery({ q, module: draftModule, execution: draftExecution, page: 1 })
  }

  return (
    <div className="min-w-0 space-y-3">
      <form aria-label="操作记录筛选" className="flex flex-wrap items-end gap-2" onSubmit={search}>
        <label htmlFor={id} className="min-w-0 flex-[1_1_15rem] space-y-1.5 text-sm">
          <span className="block font-medium">关键词</span>
          <Input id={id} className="min-h-11" value={draft} maxLength={100}
            placeholder={category === "system" ? "操作人或登录动作" : "款号、永久 UUID、操作人或动作"}
            onChange={(event) => setDraft(event.target.value)} />
        </label>
        {showFilter && <label className="min-w-0 flex-[1_1_9rem] space-y-1.5 text-sm">
          <span className="block font-medium">业务环节</span>
          <select value={draftModule} onChange={(event) => setDraftModule(event.target.value as ActivityModule | "")}
            className="border-border bg-background focus-visible:ring-ring min-h-11 w-full rounded-md border px-3 focus-visible:ring-2 focus-visible:outline-none">
            <option value="">全部环节</option>
            {modules.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>}
        <label className="min-w-0 flex-[1_1_8rem] space-y-1.5 text-sm">
          <span className="block font-medium">执行方式</span>
          <select value={draftExecution} onChange={(event) => setDraftExecution(event.target.value as ActivityExecutionType | "")}
            className="border-border bg-background focus-visible:ring-ring min-h-11 w-full rounded-md border px-3 focus-visible:ring-2 focus-visible:outline-none">
            <option value="">全部方式</option>
            {Object.entries(executionLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-1">
          <Button type="submit" className="min-h-11"><Search aria-hidden="true" className="size-4" />查询</Button>
          {(draft || draftModule || draftExecution || filtered) && <Button variant="ghost" type="button" className="min-h-11"
            onClick={() => { setDraft(""); setDraftModule(""); setDraftExecution(""); setQuery(initialQuery) }}>清空</Button>}
          <Button type="button" variant="outline" className="min-h-11" aria-label="刷新操作记录" disabled={loading} onClick={refresh}>
            <RefreshCw aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </form>

      <section className="border-border min-w-0 rounded-lg border" aria-label="操作记录列表" aria-busy={loading}>
        {loading ? (
          <p role="status" className="text-muted-foreground p-4 text-sm">正在读取操作记录…</p>
        ) : result.status === "error" ? (
          <div role="alert" className="space-y-2 p-4 text-sm">
            <p className="text-danger">{result.message}</p>
            <Button type="button" variant="outline" onClick={refresh}>重新读取</Button>
          </div>
        ) : mismatched ? (
          <p role="alert" className="text-danger p-4 text-sm">执行方式筛选未生效，请清空筛选或稍后重试。</p>
        ) : data?.items.length ? (
          <ol className="divide-border divide-y">
            {data.items.map((row) => <ActivityRow key={row.id} row={row} showProduct={!styleReference && category === "business"} />)}
          </ol>
        ) : (
          <p className="text-muted-foreground p-4 text-sm">{filtered ? "没有匹配的操作记录。" : "暂无操作记录。"}</p>
        )}
        {data && !mismatched && (query.page > 1 || data.has_more) && (
          <nav aria-label="操作记录分页" className="border-border flex flex-wrap items-center justify-between gap-2 border-t p-3 text-sm">
            <span className="text-muted-foreground tabular">第 {query.page} 页</span>
            <div className="flex flex-wrap gap-1">
              <Button type="button" variant="outline" disabled={query.page <= 1} onClick={() => setQuery({ ...query, page: query.page - 1 })}>上一页</Button>
              <Button type="button" variant="outline" disabled={!data.has_more} onClick={() => setQuery({ ...query, page: query.page + 1 })}>下一页</Button>
            </div>
          </nav>
        )}
      </section>
    </div>
  )
}

function ActivityRow({ row, showProduct }: { row: ActivityLogItem; showProduct: boolean }) {
  const productLink = row.style_no ? `/jinbankuai/styles/${encodeURIComponent(row.style_no)}` : null
  const product = row.style_no ? displayStyleNo(row.style_no) : row.permanent_style_id ? "未建档" : null
  const { type, actor, basis } = executionDetails(row)
  const outcome = row.outcome
  const negative = outcome && ["未通过", "请求失败", "请求被拒绝", "会话无效", "无有效会话"].includes(outcome)
  const transition = row.from_node && row.to_node && row.from_node !== row.to_node
  return (
    <li className="grid min-w-0 gap-x-4 gap-y-1.5 px-4 py-3 text-sm md:grid-cols-[10.5rem_minmax(0,1fr)]">
      <div className="text-muted-foreground min-w-0 break-words text-xs">
        <time dateTime={row.created_at ?? undefined} className="tabular">{showRecordTime(row.created_at)}</time>
        {actor && <p className="mt-1">{actor}</p>}
      </div>
      <div className="min-w-0 space-y-1 break-words">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Badge variant="outline" className={executionStyles[type]}>
            <span className="sr-only">执行方式</span>{executionLabels[type]}
          </Badge>
          <span className="min-w-0 font-medium">{row.label}</span>
          {outcome && <span className={`text-xs ${negative ? "text-danger" : "text-muted-foreground"}`}>{outcome}</span>}
        </div>
        {basis && <p className="text-muted-foreground text-xs">{basis}</p>}
        {(row.node || row.step || transition) && <p className="text-muted-foreground text-xs">
          {(!transition || row.step || (row.node !== row.from_node && row.node !== row.to_node)) && row.node && showNodeName(row.node)}
          {row.step && <>{row.node && " · "}{row.step}</>}
          {transition && <span className={row.step || (row.node && row.node !== row.from_node && row.node !== row.to_node) ? "ml-2" : undefined}>
            {showNodeName(row.from_node)} → {showNodeName(row.to_node)}
          </span>}
        </p>}
        <div className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {showProduct && product && (productLink ? (
            <Link className="text-primary break-all hover:underline" href={productLink}>{product}</Link>
          ) : <span>{product}</span>)}
          {showProduct && row.permanent_style_id && (!row.style_no || product === "未建档") && <span className="break-all">{row.permanent_style_id}</span>}
          {showProduct && !row.style_no && !row.permanent_style_id && row.reference && <span className="break-all">{row.reference}</span>}
          <span>{row.source}</span>
        </div>
      </div>
    </li>
  )
}
