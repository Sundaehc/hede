"use client"

import { useSearchParams } from "next/navigation"
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { ArrowRight, RefreshCw, Search } from "lucide-react"
import { MaterialsEditor } from "@/components/jinbankuai/materials-editor"
import { ActivityLogButton } from "@/components/jinbankuai/activity-log"
import { ProductCardImage, ProductCardStatus, StyleCardGrid, StyleListCard } from "@/components/jinbankuai/style-list-view"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { listMaterialsCollection } from "@/lib/jinbankuai/api"
import type { MaterialsFilter } from "@/lib/jinbankuai/materials-collection"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

const PAGE_SIZE = 20
const filters: { value: MaterialsFilter; name: string }[] = [
  { value: "all", name: "全部" }, { value: "pending", name: "待收集" }, { value: "completed", name: "已完成" },
]

export default function MaterialsPage() {
  return <Suspense fallback={<p className="text-muted-foreground p-5 text-sm" role="status">正在加载资料收集…</p>}><MaterialsRoute /></Suspense>
}

function MaterialsRoute() {
  const raw = useSearchParams().get("permanent_style_id")?.trim() ?? ""
  const id = IDENTITY_UUID.test(raw) ? raw.toLowerCase() : null
  return <MaterialsWorkspace selected={id} invalidLink={Boolean(raw && !id)} />
}

function MaterialsWorkspace({ selected, invalidLink }: { selected: string | null; invalidLink: boolean }) {
  const [filter, setFilter] = useState<MaterialsFilter>("all")
  const [draft, setDraft] = useState("")
  const [draftFactory, setDraftFactory] = useState("")
  const [reference, setReference] = useState("")
  const [factory, setFactory] = useState("")
  const [invalidSearch, setInvalidSearch] = useState(false)
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const dirty = useRef(false)
  const listHeading = useRef<HTMLHeadingElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const focusOnClose = useRef(false)
  const load = useCallback((signal: AbortSignal) => listMaterialsCollection({ status: filter, page, page_size: PAGE_SIZE,
    ...(IDENTITY_UUID.test(reference) ? { permanent_style_id: reference.toLowerCase() } : { style_no: reference || undefined }),
    factory: factory || undefined,
  }, signal), [filter, page, reference, factory])
  const { result, refresh } = useReadResult(load)
  const data = result.status === "success" ? result.data : null
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE))
  const loading = result.status === "loading" || (!!data && page > pages)

  useEffect(() => { if (data && page > pages) setPage(pages) }, [data, page, pages])
  useEffect(() => {
    if (selected || !focusOnClose.current) return
    focusOnClose.current = false
    const target = trigger.current?.isConnected ? trigger.current : listHeading.current
    target?.focus({ preventScroll: true })
    trigger.current = null
  }, [selected])

  function select(id: string | null) {
    const url = new URL(window.location.href)
    if (id) url.searchParams.set("permanent_style_id", id)
    else url.searchParams.delete("permanent_style_id")
    window.history.replaceState(null, "", url)
  }

  function closeEditor() {
    setConfirmClose(false)
    dirty.current = false
    focusOnClose.current = true
    select(null)
  }

  function requestClose() {
    if (busy) return
    if (dirty.current) setConfirmClose(true)
    else closeEditor()
  }

  const setDirty = useCallback((value: boolean) => { dirty.current = value }, [])

  function search(event: FormEvent) {
    event.preventDefault()
    const value = draft.trim()
    const newFactory = draftFactory.trim()
    if (value.length > 32 && !IDENTITY_UUID.test(value)) { setInvalidSearch(true); return }
    setInvalidSearch(false)
    if (value === reference && newFactory === factory && page === 1) refresh()
    else { setReference(value); setFactory(newFactory); setPage(1) }
  }

  return (
    <div className="app-content-wide min-w-0 [&_button]:min-h-11">
      <header className="page-header">
        <div className="flex w-full flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="page-title">资料收集</h1>
            <p className="page-subtitle mt-1">点击商品卡，手工填写或导入 Excel，核对后绑定到本款的永久 UUID</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ActivityLogButton module="materials" title="资料收集操作记录" />
          </div>
        </div>
      </header>
      {invalidLink && <p role="alert" className="text-danger text-sm">链接里的永久 UUID 无效，请从清单或待办重新选择。</p>}
      <form onSubmit={search} className="surface-panel grid min-w-0 items-end gap-3 p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <div className="min-w-0 space-y-1.5">
          <label htmlFor="materials-search" className="text-muted-foreground block text-xs">款号或永久 UUID</label>
          <Input id="materials-search" className="min-h-11" value={draft} maxLength={64} aria-invalid={invalidSearch} aria-describedby={invalidSearch ? "materials-search-error" : undefined}
            onChange={(event) => { setDraft(event.target.value); setInvalidSearch(false) }} />
        </div>
        <div className="min-w-0 space-y-1.5">
          <label htmlFor="materials-factory-filter" className="text-muted-foreground block text-xs">工厂</label>
          <Input id="materials-factory-filter" className="min-h-11" value={draftFactory} placeholder="工厂名称、代码或工厂货号"
            maxLength={256} onChange={(event) => setDraftFactory(event.target.value)} />
        </div>
        <div className="flex min-w-0 flex-wrap gap-2 sm:col-span-2 lg:col-span-1">
          <Button type="submit" variant="outline"><Search aria-hidden="true" className="size-4" />查询</Button>
          {(draft || draftFactory || reference || factory) && <Button type="button" variant="ghost" onClick={() => {
            setDraft(""); setDraftFactory(""); setReference(""); setFactory(""); setPage(1); setInvalidSearch(false)
          }}>清空</Button>}
        </div>
        {invalidSearch && <p id="materials-search-error" className="text-danger col-span-full text-xs" role="alert">请输入完整款号或有效的永久 UUID。</p>}
      </form>
      <section className="min-w-0 space-y-3" aria-labelledby="materials-list-title" aria-busy={loading}>
        <div className="border-border flex flex-wrap items-center justify-between gap-2 border-b pb-2">
          <div className="workspace-segmented" role="group" aria-label="资料收集状态">
            {filters.map(({ value, name }) => <button type="button" key={value} aria-pressed={filter === value}
              onClick={() => { setFilter(value); setPage(1) }}>{name}</button>)}
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <h2 id="materials-list-title" ref={listHeading} tabIndex={-1} className="text-sm font-semibold">
              商品清单{data && !loading && <span className="text-muted-foreground ml-2 text-xs font-normal">共 {data.total} 款</span>}
            </h2>
            <Button className="min-w-11" variant="ghost" disabled={loading} aria-label="刷新资料收集清单" onClick={refresh}><RefreshCw aria-hidden="true" className="size-4" /></Button>
          </div>
        </div>
        {loading ? (
          <div role="status">
            <span className="sr-only">正在读取鞋款…</span>
            <div className="product-card-grid" aria-hidden="true">
              {Array.from({ length: 4 }, (_, index) => <Skeleton className="h-36 rounded-xl md:h-64 motion-reduce:animate-none" key={index} />)}
            </div>
          </div>
        ) : result.status === "error" ? (
          <div className="surface-panel space-y-2 p-4" role="alert"><p className="text-danger text-sm">{result.message}</p><Button variant="outline" onClick={refresh}>重新读取</Button></div>
        ) : data?.items.length ? (
          <StyleCardGrid label="资料收集款式卡片">
            {data.items.map((item) => {
              const active = selected === item.permanent_style_id
              const completed = item.status === "completed"
              const title = item.style_no ?? "未绑定货号"
              const action = !completed && item.can_submit ? "填写资料" : "查看资料"
              return <StyleListCard key={item.permanent_style_id} title={title} selected={active}
                media={<ProductCardImage image={item.image} label={`${title} 的鞋图`} />} subtitle={item.permanent_style_id}
                status={<ProductCardStatus tone={completed ? "success" : "warning"}>{completed ? "已完成" : "待收集"}</ProductCardStatus>}
                fields={[["工厂", item.factory ?? "—"], ["工厂货号", item.factory_no ?? "—"], ["买手", item.buyer_label ?? "—"],
                  ...(completed ? [["完成时间", showRecordTime(item.completed_at)] as const] : [])]}
                activation={{
                  "aria-haspopup": "dialog",
                  "aria-expanded": active,
                  "aria-label": `${action}：${item.style_no ?? item.factory_no ?? item.permanent_style_id}`,
                  onClick: (event) => { trigger.current = event.currentTarget; select(item.permanent_style_id) },
                }}
                actions={<span className="text-primary inline-flex items-center gap-2 text-sm font-medium">{action}<ArrowRight aria-hidden="true" className="size-4" /></span>} />
            })}
          </StyleCardGrid>
        ) : <p className="surface-panel text-muted-foreground p-5 text-sm">{reference || factory ? "没有匹配的鞋款。" : filter === "completed" ? "暂无已完成的鞋款。" : filter === "pending" ? "暂无待收集的鞋款。" : "暂无资料收集记录。"}</p>}
        {data && !loading && pages > 1 && <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs">
          <span className="text-muted-foreground">第 {page} / {pages} 页</span>
          <div className="flex flex-wrap gap-1"><Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button><Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</Button></div>
        </div>}
      </section>
      {selected && <ConfirmationDialog open title="本款资料收集" size="wide" stickyHeader bodyClassName="[&_button]:min-h-11" busy={busy} onClose={requestClose}>
        <MaterialsEditor key={selected} id={selected} onBusy={setBusy} onDirty={setDirty} onRecorded={refresh} />
        <ConfirmationDialog open={confirmClose} title="关闭资料收集？" onClose={() => setConfirmClose(false)}>
          <p className="text-sm">这次填写或导入的资料还未提交，关闭后会丢失。</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmClose(false)}>继续填写</Button>
            <Button onClick={closeEditor}>放弃修改并关闭</Button>
          </div>
        </ConfirmationDialog>
      </ConfirmationDialog>}
    </div>
  )
}
