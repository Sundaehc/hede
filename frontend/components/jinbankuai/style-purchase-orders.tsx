"use client"

import "@/app/jinbankuai/mobile-records.css"

import { useEffect, useRef, useState } from "react"
import { ClipboardList, RefreshCw } from "lucide-react"
import { StyleCardGrid, StyleListCard, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { Button } from "@/components/ui/button"
import { ApiError, listStylePurchaseOrders } from "@/lib/jinbankuai/api"
import { show } from "@/lib/jinbankuai/fields"
import { showDate } from "@/lib/jinbankuai/style-detail"
import type { PageData, PurchaseOrderItem } from "@/lib/jinbankuai/types"

const PAGE_SIZE = 20

interface StylePurchaseOrdersProps {
  styleNo: string
  onReviewChange?: (reviewed: { total: number } | null) => void
}

/** 切款即卸载旧查询；精确关联、总数和分页均由后端提供。 */
export function StylePurchaseOrders(props: StylePurchaseOrdersProps) {
  return <PurchaseOrdersForStyle key={props.styleNo} {...props} />
}

function PurchaseOrdersForStyle({
  styleNo,
  onReviewChange,
}: StylePurchaseOrdersProps) {
  const [page, setPage] = useState(1)
  const [mode, setMode] = useState<StyleListMode>("table")
  const [version, setVersion] = useState(0)
  const [data, setData] = useState<PageData<PurchaseOrderItem> | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const sequence = useRef(0)
  const reviewedPages = useRef<{ total: number; pages: Set<number> } | null>(
    null,
  )

  useEffect(() => () => onReviewChange?.(null), [onReviewChange])

  useEffect(() => {
    const controller = new AbortController()
    const current = ++sequence.current
    setLoading(true)
    setError(null)
    setData(null)
    void listStylePurchaseOrders(styleNo, page, PAGE_SIZE, {
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted || sequence.current !== current) return
        const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE))
        if (page > lastPage) {
          reviewedPages.current = null
          onReviewChange?.(null)
          setPage(lastPage)
          return
        }
        setData(result)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || sequence.current !== current) return
        setError(
          cause instanceof ApiError ? cause.message : "采购单加载失败，请重试",
        )
      })
      .finally(() => {
        if (!controller.signal.aborted && sequence.current === current)
          setLoading(false)
      })
    return () => {
      controller.abort()
      sequence.current += 1
    }
  }, [styleNo, page, version, onReviewChange])

  const ready = !loading && !error && data !== null
  const items = ready ? data.items : []
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE))

  useEffect(() => {
    if (!onReviewChange) return
    if (error) {
      reviewedPages.current = null
      onReviewChange(null)
      return
    }
    if (!ready) return

    // Count only complete pages rendered for the current reported total.
    const expectedCount = Math.min(
      PAGE_SIZE,
      data.total - (page - 1) * PAGE_SIZE,
    )
    if (
      data.page !== page ||
      data.page_size !== PAGE_SIZE ||
      data.items.length !== expectedCount
    ) {
      reviewedPages.current = null
      onReviewChange(null)
      return
    }
    if (reviewedPages.current?.total !== data.total) {
      reviewedPages.current = { total: data.total, pages: new Set() }
    }
    const review = reviewedPages.current
    review.pages.add(page)
    onReviewChange(review.pages.size === pages ? { total: review.total } : null)
  }, [data, error, onReviewChange, page, pages, ready])

  function changePage(next: number) {
    setLoading(true)
    setData(null)
    setError(null)
    setPage(next)
  }
  function refresh() {
    reviewedPages.current = null
    onReviewChange?.(null)
    setLoading(true)
    setData(null)
    setError(null)
    setVersion((current) => current + 1)
  }

  return (
    <section
      className="table-panel min-w-0"
      aria-label={`${styleNo} 的采购单`}
      aria-busy={loading}
    >
      <header className="border-border flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <ClipboardList
            aria-hidden="true"
            className="text-muted-foreground size-4"
          />
          <h2 className="text-base font-semibold">采购单</h2>
          {ready && (
            <span className="text-muted-foreground tabular text-xs">
              共 {data.total} 行明细
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
        <StyleViewToggle mode={mode} onChange={setMode} />
        <Button
          variant="ghost"
          disabled={loading}
          onClick={refresh}
          aria-label="刷新当前款采购单"
        >
          <RefreshCw aria-hidden="true" className="size-4" />
          刷新
        </Button>
        </div>
      </header>
      <p className="text-muted-foreground px-4 py-3 text-xs leading-relaxed">
        包含首单及后续补单，按交期排序。本单到货状态暂未提供，显示“—”。
      </p>
      {mode === "cards" && items.length > 0 ? (
        <div className="p-3 sm:p-4">
          <StyleCardGrid label="采购单明细卡片">
            {items.map((item, index) => <StyleListCard
              key={`${page}:${item.po_no}:${item.sku}:${index}`} title={show(item.style_no)}
              subtitle={<>采购单 {show(item.po_no)} · SKU {show(item.sku)}</>}
              fields={[
                ["供应商", show(item.supplier)],
                ["下单日期", showDate(item.order_date)],
                ["交货日期", showDate(item.delivery_date)],
                ["数量", show(item.qty)],
                ["交期剩余（天）", show(item.remain_days)],
                ["本单到货状态", show(item.status)],
              ]} />)}
          </StyleCardGrid>
        </div>
      ) : <div
        className="mobile-records focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset md:overflow-x-auto"
        role="region"
        aria-label="采购单明细"
        tabIndex={0}
      >
        <table
          role="table"
          className="w-full text-sm md:min-w-[58rem]"
        >
          <caption className="sr-only">
            款号 {styleNo} 的全部有效采购明细，不合并不同订单或颜色
          </caption>
          <thead className="table-head-row">
            <tr>
              {[
                "采购单号",
                "款号 / SKU",
                "供应商",
                "下单日期",
                "交货日期",
                "数量",
                "交期剩余（天）",
                "本单到货状态",
              ].map((label) => (
                <th
                  key={label}
                  scope="col"
                  className={`px-3 py-2 font-medium whitespace-nowrap ${["数量", "交期剩余（天）"].includes(label) ? "text-right" : "text-left"}`}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading || error || items.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8">
                  <div className="sticky left-4 w-[calc(100vw-5rem)] max-w-80 space-y-3 text-sm">
                    <p
                      role={error ? "alert" : "status"}
                      className={
                        error ? "text-danger" : "text-muted-foreground"
                      }
                    >
                      {loading
                        ? "正在加载采购单…"
                        : (error ?? "该款暂无采购单")}
                    </p>
                    {error && (
                      <Button variant="outline" onClick={refresh}>
                        重试
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              items.map((item, index) => (
                <tr
                  key={`${page}:${item.po_no}:${item.sku}:${index}`}
                  className="table-row"
                >
                  <td
                    data-label="采购单号"
                    className="px-3 py-3 whitespace-nowrap"
                  >
                    {show(item.po_no)}
                  </td>
                  <td
                    data-label="款号 / SKU"
                    className="px-3 py-3 whitespace-nowrap"
                  >
                    <div>{show(item.style_no)}</div>
                    <div className="text-muted-foreground mt-1 text-xs">
                      SKU：{show(item.sku)}
                    </div>
                  </td>
                  <td
                    data-label="供应商"
                    className="px-3 py-3 whitespace-nowrap"
                  >
                    {show(item.supplier)}
                  </td>
                  <td
                    data-label="下单日期"
                    className="tabular px-3 py-3 whitespace-nowrap"
                  >
                    {showDate(item.order_date)}
                  </td>
                  <td
                    data-label="交货日期"
                    className="tabular px-3 py-3 whitespace-nowrap"
                  >
                    {showDate(item.delivery_date)}
                  </td>
                  <td
                    data-label="数量"
                    className="tabular px-3 py-3 text-right whitespace-nowrap"
                  >
                    {show(item.qty)}
                  </td>
                  <td
                    data-label="交期剩余（天）"
                    className="tabular px-3 py-3 text-right whitespace-nowrap"
                  >
                    {show(item.remain_days)}
                  </td>
                  <td
                    data-label="本单到货状态"
                    className="px-3 py-3 whitespace-nowrap"
                  >
                    {show(item.status)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>}
      <nav
        className="border-border flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs"
        aria-label="当前款采购单分页"
      >
        <span className="text-muted-foreground tabular">
          第 {page}
          {ready ? ` / ${pages}` : ""} 页 · 每页 {PAGE_SIZE} 行
        </span>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={!ready || page <= 1}
            onClick={() => changePage(page - 1)}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            disabled={!ready || page >= pages}
            onClick={() => changePage(page + 1)}
          >
            下一页
          </Button>
        </div>
      </nav>
    </section>
  )
}
