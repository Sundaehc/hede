"use client"

import { useSearchParams } from "next/navigation"
import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react"
import { ReviewDetailDialog, ReviewPhoto, ReviewStatusBadge } from "@/components/jinbankuai/review-conclusion-detail"
import { ProductCardImage, ProductCardStatus, StyleCardGrid, StyleListCard, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { listReviewConclusions } from "@/lib/jinbankuai/api"
import { reviewStatusLabel, type ReviewStatus } from "@/lib/jinbankuai/review-conclusions"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { ActivityLogButton } from "@/components/jinbankuai/activity-log"

const PAGE_SIZE = 20
const emptyFilter = { reference: "", status: "" as ReviewStatus | "" }

export default function ReviewConclusionsPage() {
  return (
    <Suspense fallback={<p className="app-content-wide text-muted-foreground text-sm" role="status">正在加载下单审批…</p>}>
      <ReviewRoute />
    </Suspense>
  )
}

function ReviewRoute() {
  const params = useSearchParams()
  const identity = params.get("permanent_style_id")?.trim() ?? ""
  const validId = IDENTITY_UUID.test(identity) ? identity.toLowerCase() : null
  const reference = validId ?? params.get("style_no")?.trim() ?? ""
  return <ReviewQueue key={`${identity}:${reference}`} initialReference={reference} initialId={validId} />
}

function ReviewQueue({ initialReference, initialId }: { initialReference: string; initialId: string | null }) {
  const [draft, setDraft] = useState({ ...emptyFilter, reference: initialReference })
  const [filter, setFilter] = useState(draft)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState(initialId)
  const [mode, setMode] = useState<StyleListMode>("table")
  const [filterError, setFilterError] = useState("")
  const load = useCallback((signal: AbortSignal) => {
    const reference = filter.reference
    return listReviewConclusions({
      page,
      page_size: PAGE_SIZE,
      review_status: filter.status || undefined,
      ...(IDENTITY_UUID.test(reference)
        ? { permanent_style_id: reference.toLowerCase() }
        : { style_no: reference || undefined }),
    }, signal)
  }, [filter, page])
  const { result, refresh } = useReadResult(load)
  const data = result.status === "success" ? result.data : null
  const lastPage = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1

  useEffect(() => {
    if (data && page > lastPage) setPage(lastPage)
  }, [data, lastPage, page])

  function search(event: FormEvent) {
    event.preventDefault()
    const reference = draft.reference.trim()
    if (reference.length > 32 && !IDENTITY_UUID.test(reference)) {
      setFilterError("请输入完整款号（最多 32 字符）或有效的永久 UUID。")
      return
    }
    setFilterError("")
    if (page === 1 && filter.reference === reference && filter.status === draft.status) refresh()
    else {
      setPage(1)
      setFilter({ reference, status: draft.status })
    }
  }

  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <div>
          <h1 className="page-title">下单审批</h1>
          <p className="page-subtitle mt-1">核对已通过资料收集的款式，登记下单审批结果</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ActivityLogButton module="review" title="审版与下单审批操作记录" />
          <Button variant="outline" disabled={result.status === "loading"} onClick={refresh}>刷新清单</Button>
        </div>
      </header>
      <section className="surface-panel min-w-0" aria-labelledby="review-list-heading">
        <div className="border-border border-b p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold" id="review-list-heading">款式清单{data ? ` · 共 ${data.total} 款` : ""}</h2>
            <StyleViewToggle mode={mode} onChange={setMode} />
          </div>
          <form onSubmit={search} className="mt-4 flex flex-wrap items-end gap-3">
            <label className="w-full min-w-0 text-sm sm:max-w-xs">
              款号或永久身份
              <Input className="mt-1" value={draft.reference} maxLength={64} aria-invalid={Boolean(filterError)}
                onChange={(event) => { setDraft({ ...draft, reference: event.target.value }); setFilterError("") }} />
            </label>
            <label className="min-w-0 text-sm">
              审批状态
              <select className="border-border bg-card focus-visible:ring-ring mt-1 block h-9 rounded-lg border px-3 focus-visible:ring-2"
                value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as ReviewStatus | "" })}>
                <option value="">全部状态</option>
                {Object.entries(reviewStatusLabel).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select>
            </label>
            <Button type="submit">查询</Button>
            <Button variant="ghost" onClick={() => { setDraft(emptyFilter); setFilter(emptyFilter); setPage(1); setFilterError("") }}>清空</Button>
          </form>
          {filterError && <p className="text-danger mt-2 text-sm" role="alert">{filterError}</p>}
        </div>
        {result.status === "loading" || (data && page > lastPage) ? (
          <p className="text-muted-foreground p-8 text-center text-sm" role="status">正在加载款式清单…</p>
        ) : result.status === "error" ? (
          <div className="p-8 text-center text-sm" role="alert">
            <p className="text-danger">下单审批清单加载失败。{result.message}</p>
            <Button className="mt-3" variant="outline" onClick={refresh}>重试</Button>
          </div>
        ) : !data?.items.length ? (
          <p className="text-muted-foreground p-8 text-center text-sm">{filter.reference || filter.status ? "当前条件下没有款式" : "暂无通过资料收集的款式"}</p>
        ) : mode === "cards" ? (
          <div className="p-4 sm:p-5">
            <StyleCardGrid label="下单审批款式卡片">
              {data.items.map((item, index) => {
                const id = item.permanent_style_id
                const title = item.is_pending_style ? "未建档" : item.style_no ?? "款号待核实"
                const status = item.conclusion.status
                return <StyleListCard key={id ?? `${item.style_no}-${index}`} title={title} selected={!!id && id === selected}
                  media={<ProductCardImage image={item.image} label={`${title} 的鞋图`} />}
                  status={<ProductCardStatus tone={status === "passed" ? "success" : status === "rejected" ? "danger" : "warning"}>{reviewStatusLabel[status]}</ProductCardStatus>} subtitle={id ?? "永久身份待核实"}
                  fields={[["买手", item.buyer_label ?? "—"], ["资料通过", showRecordTime(item.materials.passed_at)]]}
                  actions={id ? <Button variant="outline" onClick={() => setSelected(id)}>查看资料</Button> : "需核实永久身份"} />
              })}
            </StyleCardGrid>
          </div>
        ) : (
          <ul className="divide-border divide-y">
            {data.items.map((item, index) => {
              const id = item.permanent_style_id
              const title = item.is_pending_style ? "未建档" : item.style_no ?? "款号待核实"
              return (
                <li key={id ?? `${item.style_no}-${index}`} className="grid min-w-0 grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-[3.5rem_minmax(0,1fr)_minmax(7rem,auto)_auto] sm:px-5">
                  <ReviewPhoto compact url={item.image?.thumbnail_url ?? item.image?.url} original={item.image?.url} label={`${title}鞋款图片`} />
                  <div className="min-w-0">
                    <p className="font-semibold [overflow-wrap:anywhere]">{title}</p>
                    <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">{id ?? "永久身份待核实"}</p>
                    {item.buyer_label && <p className="text-muted-foreground mt-1 text-xs [overflow-wrap:anywhere]">买手 {item.buyer_label}</p>}
                  </div>
                  <div className="col-start-2 min-w-0 sm:col-start-auto">
                    <ReviewStatusBadge status={item.conclusion.status} />
                    <p className="text-muted-foreground mt-1 text-xs tabular">资料通过 {showRecordTime(item.materials.passed_at)}</p>
                  </div>
                  <div className="col-start-2 sm:col-start-auto sm:text-right">
                    {id ? <Button variant="outline" onClick={() => setSelected(id)} aria-label={`查看${title} ${id} 的下单审批资料`}>查看资料</Button>
                      : <span className="text-muted-foreground text-sm">需核实永久身份</span>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        {data && lastPage > 1 && (
          <div className="border-border flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3 text-sm">
            <span className="text-muted-foreground tabular">第 {page} / {lastPage} 页</span>
            <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
            <Button variant="outline" disabled={page >= lastPage} onClick={() => setPage(page + 1)}>下一页</Button>
          </div>
        )}
      </section>
      {selected && <ReviewDetailDialog key={selected} id={selected} onClose={() => setSelected(null)} onRecorded={refresh} />}
    </div>
  )
}
