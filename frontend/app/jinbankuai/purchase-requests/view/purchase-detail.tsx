"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { Suspense, useCallback, useMemo } from "react"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { DemandStatusBadge } from "@/components/jinbankuai/demand-status-badge"
import { Button, buttonClassName } from "@/components/ui/button"
import { useRememberTabQuery, useWorkspaceTabHref } from "@/components/jinbankuai/workspace-tabs"
import {
  ApiError, getPersonByOpenId, getPurchaseDetail, getStockingDetail, type PurchaseDetailKey, type StockingDetail, type StockingSubmissionKey,
} from "@/lib/jinbankuai/api"
import { show } from "@/lib/jinbankuai/fields"
import { isStockingTime } from "@/lib/jinbankuai/stocking-time"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { PURCHASE_REQUESTS, VIEW_PURCHASE_REQUEST } from "@/lib/jinbankuai/workspace-pages"
import { StockingGoodsImage } from "../../stocking-requests/stocking-goods-image"

const metrics = [
  ["预估成本", "estimated_cost"],
  ["总库存", "inventory_quantity"],
  ["在仓库存", "warehouse_inventory_quantity"],
  ["在途库存", "in_transit_inventory_quantity"],
  ["近3日销售数量", "sales_3d"],
  ["近7日销售数量", "sales_7d"],
  ["近15日销售数量", "sales_15d"],
  ["近30日销售数量", "sales_30d"],
] as const
const loadingPanel = <p role="status" className="surface-panel text-muted-foreground p-4 text-sm">正在读取采购需求明细…</p>
const headingClass = "border-border flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3.5 md:px-5"
const fieldClass = "min-w-0 text-sm [overflow-wrap:anywhere] [&_dt]:text-muted-foreground [&_dt]:mb-1 [&_dt]:text-xs"

type PurchaseSelection = PurchaseDetailKey | (StockingSubmissionKey & { source: "stocking_request"; request_id?: string })
type PurchaseView = StockingDetail & { source: PurchaseDetailKey["source"] }
type DisplayPurchaseLine = PurchaseView["lines"][number] & { last_arrival_date: string }

function summarizePurchaseLines(lines: PurchaseView["lines"]): DisplayPurchaseLine[] {
  // The view is a compact presentation. Approval and progress continue to use the original lines.
  const grouped = new Map<string, DisplayPurchaseLine>()
  for (const line of lines) {
    const current = grouped.get(line.goods_no)
    if (!current) {
      grouped.set(line.goods_no, { ...line, last_arrival_date: line.expected_arrival_date })
      continue
    }
    current.quantity += line.quantity
    if (line.expected_arrival_date < current.expected_arrival_date) current.expected_arrival_date = line.expected_arrival_date
    if (line.expected_arrival_date > current.last_arrival_date) current.last_arrival_date = line.expected_arrival_date
  }
  return Array.from(grouped.values())
}

function readPurchaseKey(params: URLSearchParams): PurchaseSelection | null {
  const request_id = params.get("request_id")
  const source = params.get("source")
  const line = params.get("line_no")
  const scope = params.get("scope")
  if (["scope", "request_id", "line_no", "source", "applicant_open_id", "submitted_at"].some(name => params.getAll(name).length > 1) ||
      (request_id !== null && !IDENTITY_UUID.test(request_id))) return null
  if (scope === "request" || scope === "legacy") {
    if (source !== "stocking_request" || line !== null) return null
  } else if (scope !== null || !line || !/^[1-9]\d*$/.test(line) || Number(line) > 200) return null
  if (source === "manual" && request_id) return { request_id, line_no: Number(line), source }
  const applicant_open_id = params.get("applicant_open_id")
  const submitted_at = params.get("submitted_at")
  if (source !== "stocking_request" || !applicant_open_id?.trim() || applicant_open_id.length > 64 || !isStockingTime(submitted_at)) return null
  if (scope === "legacy" && request_id === null) return { source, applicant_open_id, submitted_at }
  if (!request_id) return null
  if (scope === "request" || scope === "legacy") return { request_id, source, applicant_open_id, submitted_at }
  return { request_id, line_no: Number(line), source, applicant_open_id, submitted_at }
}

async function loadPurchase(selection: PurchaseSelection, signal: AbortSignal): Promise<PurchaseView> {
  if ("line_no" in selection) {
    const line = await getPurchaseDetail(selection, signal)
    return { ...line, lines: [line] }
  }
  // 旧详情没有编号时，getStockingDetail 仍会核对申请人和完整提交时间。
  const request = await getStockingDetail(selection, signal)
  if (request.request_id != null && request.request_id !== selection.request_id) {
    throw new ApiError("原申请与采购需求不匹配，请返回列表重新选择。", 409)
  }
  const lines = [...request.lines].sort((a, b) => a.line_no - b.line_no)
  if (lines.length > 200 || lines.some((line, index) => line.line_no !== index + 1 ||
      typeof line.goods_no !== "string" || !line.goods_no.trim() || !Number.isSafeInteger(line.quantity) || line.quantity < 1 ||
      typeof line.expected_arrival_date !== "string" || !isStockingTime(`${line.expected_arrival_date}T00:00:00Z`) ||
      (line.status != null && !["pending", "confirming", "approved", "rejected"].includes(line.status)))) {
    throw new ApiError("原申请明细不完整，请重新读取。", 502)
  }
  return { ...request, source: selection.source, lines }
}

function PurchaseLines({ detail }: { detail: PurchaseView }) {
  const displayLines = useMemo(() => summarizePurchaseLines(detail.lines), [detail.lines])
  const { state: session } = useAuthSession()
  const sessionAvatar = session.status === "authenticated" && session.user.open_id === detail.applicant_open_id
    ? session.user.avatar_url : null
  const loadAvatar = useCallback(async (signal: AbortSignal) => {
    if (sessionAvatar) return sessionAvatar
    const person = await getPersonByOpenId(detail.applicant_open_id, AbortSignal.any([signal, AbortSignal.timeout(6000)]))
    return person?.avatar_url ?? null
  }, [detail.applicant_open_id, sessionAvatar])
  const { result: avatarResult } = useReadResult(loadAvatar)
  const avatarUrl = avatarResult.status === "success" ? avatarResult.data : sessionAvatar
  return (
    <>
      <section className="surface-panel min-w-0" aria-labelledby="purchase-info-title">
        <header className={headingClass}>
          <h2 id="purchase-info-title" className="text-base font-semibold">申请信息</h2>
        </header>
        <dl className={`${fieldClass} grid grid-cols-2 gap-4 p-4 sm:grid-cols-3 md:p-5 lg:grid-cols-[repeat(4,minmax(0,1fr))_minmax(10rem,1.3fr)]`}>
          <div><dt>需求来源</dt><dd>{detail.source === "manual" ? "商品组新增" : "运营备货申请"}</dd></div>
          <div><dt>申请渠道</dt><dd>{show(detail.channel)}</dd></div>
          <div><dt>申请类别</dt><dd>{show(detail.category)}</dd></div>
          <div><dt>申请人</dt><dd><OwnerBadge name={detail.applicant_name} avatarUrl={avatarUrl} /></dd></div>
          <div className="max-lg:col-span-2"><dt>申请时间</dt><dd className="tabular"><time dateTime={detail.submitted_at}>{showRecordTime(detail.submitted_at)}</time></dd></div>
          <div className="border-border col-span-full border-t pt-4"><dt>申请说明</dt><dd className="whitespace-pre-wrap select-text">{show(detail.description)}</dd></div>
        </dl>
      </section>
      <section className="surface-panel min-w-0 overflow-hidden" aria-labelledby="purchase-line-title">
        <header className={headingClass}>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id="purchase-line-title" className="text-base font-semibold">需求明细</h2>
            <span className="text-muted-foreground text-sm">共 {displayLines.length} 项</span>
          </div>
          {detail.status && <DemandStatusBadge status={detail.status} purchase />}
        </header>
        <ol aria-label="采购需求明细" className="divide-border divide-y">
          {displayLines.map((line, index) => (
            <li key={line.goods_no}>
              <div className={`${fieldClass} grid grid-cols-2 items-center gap-4 p-4 sm:grid-cols-[minmax(0,2fr)_1fr_1fr] md:p-5`}>
                <div className="flex min-w-0 items-center gap-3 max-sm:col-span-full">
                  <StockingGoodsImage goodsNo={line.goods_no} loading={index === 0 ? "eager" : "lazy"} />
                  <dl className="min-w-0">
                    <dt>货号</dt>
                    <dd className="font-mono text-base font-semibold">{line.goods_no}</dd>
                  </dl>
                </div>
                <dl><dt>申请数量</dt><dd className="tabular text-base font-semibold">{line.quantity} 双</dd></dl>
                <dl><dt>期望到货日期</dt><dd className="tabular font-medium"><time dateTime={line.expected_arrival_date}>{line.expected_arrival_date}</time>{line.last_arrival_date !== line.expected_arrival_date && <> 至 <time dateTime={line.last_arrival_date}>{line.last_arrival_date}</time></>}</dd></dl>
              </div>
              <dl aria-label="成本、库存与销量" className={`${fieldClass} border-border bg-border grid grid-cols-2 gap-px border-t sm:grid-cols-4 xl:grid-cols-8`}>
                {metrics.map(([label, field]) => (
                  <div key={field} className="bg-card min-w-0 px-4 py-3 text-right">
                    <dt>{label}</dt>
                    <dd className="tabular font-medium">{show(line[field])}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ol>
      </section>
    </>
  )
}

function PurchaseFromUrl() {
  const params = useSearchParams()
  useRememberTabQuery(VIEW_PURCHASE_REQUEST, params.toString())
  const selection = useMemo(() => readPurchaseKey(params), [params])
  if (!selection) {
    return <p role="alert" className="surface-panel text-danger-text p-4 text-sm">采购需求链接无效，请返回待审核采购需求重新选择。</p>
  }
  return <SelectedPurchase selection={selection} />
}

function SelectedPurchase({ selection }: { selection: PurchaseSelection }) {
  const load = useCallback((signal: AbortSignal) => loadPurchase(selection,
    AbortSignal.any([signal, AbortSignal.timeout(15000)])), [selection])
  const { result, refresh } = useReadResult(load)
  if (result.status === "loading") return loadingPanel
  if (result.status === "error") {
    return (
      <div className="surface-panel space-y-3 p-4">
        <p role="alert" className="text-danger-text text-sm [overflow-wrap:anywhere]">{result.message}</p>
        <Button className="min-h-11 md:min-h-9" variant="outline" onClick={refresh}>重新读取</Button>
      </div>
    )
  }
  return <PurchaseLines detail={result.data} />
}

export function PurchaseDetailPage() {
  const returnHref = useWorkspaceTabHref(PURCHASE_REQUESTS)
  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <h1 className="page-title">采购需求-查看</h1>
        <Link href={returnHref} className={`${buttonClassName} border-border bg-card hover:bg-muted min-h-11 border md:min-h-9`}>返回采购需求</Link>
      </header>
      <Suspense fallback={loadingPanel}><PurchaseFromUrl /></Suspense>
    </div>
  )
}
