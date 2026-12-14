"use client"

import "../mobile-records.css"

import { useSearchParams } from "next/navigation"
import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react"
import {
  ClipboardList,
  MousePointerClick,
  RefreshCw,
  Search,
  WifiOff,
  X,
} from "lucide-react"
import { PricingEditor } from "@/components/jinbankuai/pricing-editor"
import { PricingProductCard } from "@/components/jinbankuai/pricing-product-card"
import { StyleCardGrid, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { StyleImageThumbnail } from "@/components/jinbankuai/style-image-thumbnail"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { listPricingProducts } from "@/lib/jinbankuai/api"
import {
  PRICING_PENDING_CHANGED,
  readPendingPricing,
  type PendingPricing,
  type PricingFilter,
} from "@/lib/jinbankuai/pricing"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { show } from "@/lib/jinbankuai/fields"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { ActivityLogButton } from "@/components/jinbankuai/activity-log"

import "./pricing.css"

const PAGE_SIZE = 20

const FILTERS: { value: PricingFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "unpriced", label: "未定价" },
  { value: "priced", label: "已定价" },
]

function revealPricingTarget(
  target: HTMLElement,
  behavior: ScrollBehavior = "instant",
) {
  const mobile = window.matchMedia("(max-width: 767px)").matches
  const bar = document.querySelector(
    mobile ? ".workspace-sidebar" : ".workspace-topbar",
  )
  const offset = (bar?.getBoundingClientRect().height ?? 0) + 12
  target.style.setProperty("--pricing-scroll-offset", `${offset}px`)
  window.scrollBy({
    top: target.getBoundingClientRect().top - offset,
    behavior,
  })
}

export default function PricingPage() {
  return (
    <Suspense
      fallback={
        <p role="status" className="text-muted-foreground p-5 text-sm">
          正在加载定价页面…
        </p>
      }
    >
      <PricingRoute />
    </Suspense>
  )
}

function PricingRoute() {
  const params = useSearchParams()
  const identity = params.get("permanent_style_id")?.trim()
  const reference =
    identity && IDENTITY_UUID.test(identity)
      ? identity.toLowerCase()
      : (params.get("style_no")?.trim() ?? "")
  return <PricingWorkspace key={reference} initialReference={reference} />
}

function PricingWorkspace({ initialReference }: { initialReference: string }) {
  const [draft, setDraft] = useState("")
  const [reference, setReference] = useState("")
  const [page, setPage] = useState(1)
  const [mode, setMode] = useState<StyleListMode>("cards")
  const [photo, setPhoto] = useState<{ styleNo: string; url: string } | null>(null)
  const [filter, setFilter] = useState<PricingFilter>("all")
  const [selected, setSelected] = useState<string | null>(
    initialReference || null,
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingPricing[]>([])
  const [pendingError, setPendingError] = useState<string | null>(null)
  const editor = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const load = useCallback(
    (signal: AbortSignal) =>
      listPricingProducts(
        {
          pricing_status: filter,
          page,
          page_size: PAGE_SIZE,
          ...(IDENTITY_UUID.test(reference)
            ? { permanent_style_id: reference.toLowerCase() }
            : { style_no: reference || undefined }),
        },
        { signal },
      ),
    [reference, filter, page],
  )
  const { result, refresh } = useReadResult(load)
  const data = result.status === "success" ? result.data : null
  const lastPage = data
    ? Math.max(1, Math.ceil(data.total / data.page_size))
    : null
  const adjustingPage = lastPage != null && page > lastPage

  useEffect(() => {
    if (lastPage != null && page > lastPage) setPage(lastPage)
  }, [lastPage, page])

  useEffect(() => {
    function read() {
      try {
        setPending(readPendingPricing())
        setPendingError(null)
      } catch (cause) {
        setPendingError(
          cause instanceof Error ? cause.message : "读取待核对请求失败。",
        )
      }
    }
    read()
    window.addEventListener(PRICING_PENDING_CHANGED, read)
    return () => window.removeEventListener(PRICING_PENDING_CHANGED, read)
  }, [])

  useEffect(() => {
    const target = editor.current
    if (!selected || !target) return
    if (!window.matchMedia("(min-width: 1180px)").matches) {
      const reduceMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches
      revealPricingTarget(target, reduceMotion ? "instant" : "smooth")
    }
    target.focus({ preventScroll: true })
  }, [selected])

  function select(next: string) {
    if (busy) return
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    setSelected(next)
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const next = draft.trim()
    if (next && !IDENTITY_UUID.test(next) && next.length > 32) {
      setError("请输入完整款号或有效的永久 UUID。")
      return
    }
    setError(null)
    setSelected(null)
    const value = IDENTITY_UUID.test(next) ? next.toLowerCase() : next
    if (value === reference && page === 1) refresh()
    else {
      setReference(value)
      setPage(1)
    }
  }

  return (
    <div className="app-content-wide pricing-page min-w-0">
      <header className="page-head pricing-heading">
        <div>
          <h1 className="page-title">定价</h1>
          <p className="page-subtitle mt-1">
            选择建档已通过的产品，设置价格或查看定价记录
          </p>
          <div className="mt-2"><ActivityLogButton module="pricing" title="定价操作记录" /></div>
        </div>
        <form className="pricing-search" onSubmit={search}>
          <div className="pricing-search-field min-w-0">
            <label
              htmlFor="pricing-reference"
              className="mb-2 block text-xs font-medium"
            >
              款号或永久 UUID（可选）
            </label>
            <Input
              id="pricing-reference"
              placeholder="输入完整款号或 UUID"
              value={draft}
              maxLength={64}
              disabled={busy}
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy}>
            <Search aria-hidden="true" className="size-4" />
            查询
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setDraft("")
              setReference("")
              setFilter("all")
              setPage(1)
              setSelected(null)
              setError(null)
              if (!reference && filter === "all" && page === 1) refresh()
            }}
          >
            清空
          </Button>
          {error && (
            <p role="alert" className="text-danger-text col-span-full text-sm">
              {error}
            </p>
          )}
        </form>
      </header>
      {(pending.length > 0 || pendingError) && (
        <section
          className="border-warning/35 bg-warning/8 space-y-3 rounded-xl border p-4 text-sm"
          aria-label="待核对的定价请求"
        >
          {pendingError && (
            <p role="alert" className="text-danger-text">
              {pendingError}
            </p>
          )}
          {pending.map((entry) => (
            <div
              key={entry.body.request_id}
              className="flex flex-wrap items-center justify-between gap-3"
            >
              <p className="text-warning-text break-all">
                {entry.styleNo} 的定价结果待核对
              </p>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => select(entry.permanentId)}
              >
                核对定价结果
              </Button>
            </div>
          ))}
        </section>
      )}
      <div className="pricing-toolbar">
        <div
          role="group"
          aria-label="定价状态筛选"
          className="workspace-segmented"
        >
          {FILTERS.map((item) => (
            <button
              type="button"
              key={item.value}
              aria-pressed={filter === item.value}
              disabled={busy}
              onClick={() => {
                setFilter(item.value)
                setPage(1)
                setSelected(null)
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-between gap-x-3">
          <h2 id="pricing-list-heading" className="text-sm font-semibold">
            <span className="sr-only">产品清单</span>
            {data && !adjustingPage && (
              <span className="text-muted-foreground tabular text-xs font-normal">
                共 {data.total} 款
              </span>
            )}
          </h2>
          <StyleViewToggle mode={mode} onChange={setMode} disabled={busy} />
          <Button
            variant="ghost"
            disabled={busy || result.status === "loading"}
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            读取最新记录
          </Button>
        </div>
      </div>
      <div className="pricing-work">
        <section
          aria-labelledby="pricing-list-heading"
          aria-busy={result.status === "loading" || adjustingPage}
          className="min-w-0 space-y-4"
        >
          {result.status === "loading" || adjustingPage ? (
            <div role="status">
              <span className="sr-only">正在读取产品清单…</span>
              <div className="product-card-grid" aria-hidden="true">
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton
                    key={index}
                    className="pricing-card-skeleton rounded-xl motion-reduce:animate-none"
                  />
                ))}
              </div>
            </div>
          ) : result.status === "error" ? (
            <div
              role="alert"
              className="surface-panel space-y-4 px-5 py-12 text-center text-sm"
            >
              <WifiOff
                className="text-muted-foreground mx-auto size-6"
                aria-hidden="true"
              />
              <p className="text-danger-text font-medium">{result.message}</p>
              <Button variant="outline" disabled={busy} onClick={refresh}>
                重新加载清单
              </Button>
            </div>
          ) : data && data.items.length > 0 ? mode === "table" ? (
            <div className="mobile-records table-panel md:overflow-x-auto" aria-label="定价列表">
              <table role="table" className="w-full text-sm md:min-w-[26rem]">
                <thead className="table-head-row"><tr>
                  {["鞋图", "款号 / 工厂", "成本", "定价"].map((item) => <th key={item} scope="col" className="px-3 py-2 text-left font-medium">{item}</th>)}
                </tr></thead>
                <tbody>
                  {data.items.map((item) => <tr key={item.permanent_style_id} className="border-border table-row border-t">
                    <td data-label="鞋图" className="p-2 md:w-16"><StyleImageThumbnail styleNo={item.style_no} image={item.image} disabled={busy}
                      onPreview={(url) => setPhoto({ styleNo: item.style_no, url })} /></td>
                    <td data-label="款号 / 工厂" className="px-3 py-2"><button type="button" id={`pricing-card-${encodeURIComponent(item.permanent_style_id)}`}
                      className="text-primary text-left font-mono hover:underline" disabled={busy}
                      aria-expanded={selected === item.permanent_style_id} onClick={() => select(item.permanent_style_id)}>{item.style_no}</button>
                      <p className="text-muted-foreground mt-1 text-xs">{show(item.factory)}</p></td>
                    <td data-label="成本" className="tabular px-3 py-2">{show(item.cost)}</td>
                    <td data-label="定价" className="tabular px-3 py-2">{item.pricing_status === "priced" ? show(item.price) : "未定价"}</td>
                  </tr>)}
                </tbody>
              </table>
            </div>
          ) : (
            <StyleCardGrid label="定价商品卡片">
              {data.items.map((item) => (
                <PricingProductCard
                  key={item.permanent_style_id}
                  product={item}
                  selected={selected === item.permanent_style_id}
                  disabled={busy}
                  onSelect={() => select(item.permanent_style_id)}
                />
              ))}
            </StyleCardGrid>
          ) : (
            <div
              className="surface-panel px-5 py-12 text-center text-sm"
              role="status"
            >
              <ClipboardList
                aria-hidden="true"
                className="text-muted-foreground mx-auto mb-3 size-6"
              />
              <p className="font-medium">
                {reference
                  ? "没有符合查询条件的产品"
                  : filter === "all"
                    ? "暂无建档已通过的产品"
                    : `暂无${filter === "priced" ? "已定价" : "未定价"}的产品`}
              </p>
              <p className="text-muted-foreground mt-2">
                {reference || filter !== "all"
                  ? "可清空筛选，查看全部产品。"
                  : "建档通过后，产品会自动出现在这里。"}
              </p>
            </div>
          )}
          {data && data.total > 0 && !adjustingPage && (
            <nav
              aria-label="定价产品分页"
              className="border-border flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-xs"
            >
              <p className="text-muted-foreground tabular">
                第 {data.page} / {lastPage} 页 · 每页 {data.page_size} 款
              </p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={busy || page <= 1}
                  onClick={() => {
                    setPage(page - 1)
                    setSelected(null)
                  }}
                >
                  上一页
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || lastPage == null || page >= lastPage}
                  onClick={() => {
                    setPage(page + 1)
                    setSelected(null)
                  }}
                >
                  下一页
                </Button>
              </div>
            </nav>
          )}
        </section>
        {selected ? (
          <section
            id="pricing-editor"
            ref={editor}
            tabIndex={-1}
            aria-label="所选产品定价"
            className="pricing-panel min-w-0 space-y-3 focus:outline-none"
          >
            <PricingEditor
              key={selected}
              reference={selected}
              onBusyChange={setBusy}
              onUpdated={refresh}
              closeButton={
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-label="收起定价办理"
                  onClick={() => {
                    setSelected(null)
                    const card = document.getElementById(
                      `pricing-card-${encodeURIComponent(selected)}`,
                    )
                    const previous = trigger.current?.isConnected
                      ? trigger.current
                      : null
                    const target =
                      card ??
                      previous ??
                      document.getElementById("pricing-reference")
                    target?.focus({ preventScroll: true })
                    if (
                      target &&
                      !window.matchMedia("(min-width: 1180px)").matches
                    ) {
                      revealPricingTarget(target)
                    }
                  }}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              }
            />
          </section>
        ) : (
          <aside
            className="pricing-panel pricing-panel-placeholder surface-panel"
            aria-label="定价办理"
          >
            <h2 className="border-border border-b px-[18px] py-3 text-sm font-semibold">
              定价办理
            </h2>
            <div className="grid justify-items-center gap-2 px-[18px] py-10 text-center text-sm">
              <MousePointerClick
                className="text-muted-foreground size-6"
                aria-hidden="true"
              />
              <p className="font-medium">选择一款产品</p>
              <p className="text-muted-foreground text-xs">
                设置价格或查看已保存的定价记录
              </p>
            </div>
          </aside>
        )}
      </div>
      {photo && <ImagePreviewDialog url={photo.url} title={`${photo.styleNo}鞋图`} onClose={() => setPhoto(null)} />}
    </div>
  )
}
