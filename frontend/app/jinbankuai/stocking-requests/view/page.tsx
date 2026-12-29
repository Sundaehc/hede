"use client"

import Link from "next/link"
import { Fragment, Suspense, useCallback, useEffect, useRef, type ReactNode } from "react"
import { Clock } from "lucide-react"
import { useSearchParams } from "next/navigation"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import { DemandStatusBadge } from "@/components/jinbankuai/demand-status-badge"
import { Button, buttonClassName } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useRememberTabQuery, useWorkspaceTabHref } from "@/components/jinbankuai/workspace-tabs"
import { getPersonByOpenId, getStockingDetail, type StockingDetail, type StockingDetailKey } from "@/lib/jinbankuai/api"
import { show } from "@/lib/jinbankuai/fields"
import { isStockingTime } from "@/lib/jinbankuai/stocking-time"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { STOCKING_REQUESTS, VIEW_STOCKING_REQUEST } from "@/lib/jinbankuai/workspace-pages"
import { StockingApplicationInfo } from "../stocking-application-info"
import { StockingDemandLink } from "../stocking-demand-link"
import { StockingGoodsImage } from "../stocking-goods-image"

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
const columns = ["序号", "图片", "货号", "申请数量", "期望到货日期", ...metrics.map(([label]) => label)]
const loadingPanel = <p role="status" className="surface-panel text-muted-foreground p-4 text-sm">正在读取申请明细…</p>

function DetailCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TableCell role="cell" className="min-w-0 px-2 py-2 whitespace-normal [overflow-wrap:anywhere] max-lg:px-4">
      <span className="text-muted-foreground mb-1 block text-xs lg:hidden" aria-hidden="true">{label}</span>
      {children}
    </TableCell>
  )
}

function SubmissionFooter({ application }: { application: StockingDetail }) {
  const { state: session } = useAuthSession()
  const { applicant_open_id: openId, applicant_name: name, submitted_at: submittedAt } = application
  const sessionAvatar = session.status === "authenticated" && session.user.open_id === openId
    ? session.user.avatar_url : null
  const loadAvatar = useCallback(async (signal: AbortSignal) => {
    if (sessionAvatar) return sessionAvatar
    const person = await getPersonByOpenId(openId, AbortSignal.any([signal, AbortSignal.timeout(6000)]))
    return person?.avatar_url ?? null
  }, [openId, sessionAvatar])
  const { result } = useReadResult(loadAvatar)

  return (
    <footer className="border-border text-muted-foreground flex flex-col gap-3 border-t px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between md:px-5">
      {application.lines.length > 1 && <p className="shrink-0">共 <span className="tabular">{application.lines.length}</span> 条明细</p>}
      <dl className="flex min-w-0 flex-col gap-x-4 gap-y-2 sm:ml-auto sm:flex-row sm:flex-wrap sm:justify-end">
        <div className="flex min-w-0 items-center gap-2">
          <dt className="w-14 shrink-0 text-xs sm:w-auto">提交人</dt>
          <dd className="min-w-0"><OwnerBadge name={name} avatarUrl={result.status === "success" ? result.data : sessionAvatar} /></dd>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <dt className="w-14 shrink-0 text-xs sm:w-auto">提交时间</dt>
          <dd className="bg-muted text-foreground inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs">
            <Clock aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
            <time dateTime={submittedAt} className="tabular">{showRecordTime(submittedAt)}</time>
          </dd>
        </div>
      </dl>
    </footer>
  )
}

function LineReview({ line, highlighted, multiple }: { line: StockingDetail["lines"][number]; highlighted: boolean; multiple: boolean }) {
  if (!line.status && !line.reviewer_name && !line.reviewed_at && !line.review_note && !line.demand_no &&
      line.approved_quantity == null && !line.approved_arrival_date) return null
  return (
    <TableRow role="row" className={`max-lg:block ${highlighted ? "bg-warning/10 hover:bg-warning/10" : "bg-muted/30"}`}>
      <TableCell role="cell" colSpan={multiple ? columns.length : columns.length - 1} className="px-4 py-2.5 whitespace-normal [overflow-wrap:anywhere] max-lg:block">
        <dl aria-label={multiple ? `第 ${line.line_no} 行审核结果` : "审核结果"} className="flex flex-wrap items-baseline gap-x-5 gap-y-2 text-sm [&_dt]:text-muted-foreground [&>div]:flex [&>div]:min-w-0 [&>div]:gap-2 [&_dt]:shrink-0">
          <div className="items-center"><dt>{line.status === "pending" || line.status === "confirming" ? "当前环节" : "审核结果"}</dt><dd><DemandStatusBadge status={line.status} /></dd></div>
          {(line.reviewer_name || line.reviewed_at) && <div><dt>审核人</dt><dd>{show(line.reviewer_name)}</dd></div>}
          {line.reviewed_at && <div><dt>审核时间</dt><dd className="tabular">{showRecordTime(line.reviewed_at)}</dd></div>}
          {line.approved_quantity != null && <div><dt>核准数量</dt><dd className="tabular">{line.approved_quantity}</dd></div>}
          {line.approved_arrival_date && <div><dt>核准到货日期</dt><dd className="tabular">{line.approved_arrival_date}</dd></div>}
          {line.demand_no && <div><dt>需求单</dt><dd className="min-w-0"><StockingDemandLink demandNo={line.demand_no} /></dd></div>}
          {line.review_note && <div className="basis-full"><dt>{line.status === "rejected" ? "驳回原因" : "审核意见"}</dt><dd className="whitespace-pre-wrap">{line.review_note}</dd></div>}
        </dl>
      </TableCell>
    </TableRow>
  )
}

function SubmittedApplication({ request_id, applicant_open_id, submitted_at, lineNo }: StockingDetailKey & { lineNo: number | null }) {
  const load = useCallback((signal: AbortSignal) => getStockingDetail({ request_id, applicant_open_id, submitted_at },
    AbortSignal.any([signal, AbortSignal.timeout(15000)])), [request_id, applicant_open_id, submitted_at])
  const { result, refresh } = useReadResult(load)
  const targetRow = useRef<HTMLTableRowElement>(null)
  useEffect(() => {
    if (result.status !== "success" || !lineNo || !targetRow.current) return
    const frame = requestAnimationFrame(() => {
      const target = targetRow.current
      if (!target) return
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: target.offsetHeight > window.innerHeight * 0.6 ? "start" : "center", inline: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  }, [result.status, lineNo])

  if (result.status === "loading") return loadingPanel
  if (result.status === "error") {
    return (
      <div className="surface-panel space-y-3 p-4">
        <p role="alert" className="text-danger-text text-sm">{result.message}</p>
        <Button variant="outline" onClick={refresh}>重新读取</Button>
      </div>
    )
  }

  const application = result.data
  const multiple = application.lines.length > 1
  const hasSelection = lineNo !== null && application.lines.some((line) => line.line_no === lineNo)
  return (
    <>
      <StockingApplicationInfo application={application} />
      <section className="surface-panel min-w-0 overflow-hidden" aria-labelledby="submitted-details-heading">
        <div className="border-border flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3.5 md:px-5">
          <h2 id="submitted-details-heading" className="text-base font-semibold">申请明细</h2>
          {application.status && <DemandStatusBadge status={application.status} stockingSummary />}
          {application.reviewer_name && <span className="text-muted-foreground min-w-0 text-sm [overflow-wrap:anywhere]">审核人 {application.reviewer_name}</span>}
          {lineNo !== null && !hasSelection && <p role="status" className="text-warning-text text-sm">未找到指定明细，已显示原申请的全部明细。</p>}
        </div>
        <Table aria-label="本次申请的全部明细" role="table" className="max-lg:block lg:[&_tr>:not(:last-child)]:border-r">
          <TableHeader role="rowgroup" className="bg-muted/60 max-lg:sr-only">
            <TableRow role="row" className="border-border hover:bg-transparent">
              {(multiple ? columns : columns.slice(1)).map((column) => (
                <TableHead key={column} role="columnheader" scope="col" className="border-border px-2 text-center text-xs whitespace-normal">{column}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody role="rowgroup" className="max-lg:block">
            {application.lines.map((line) => {
              const highlighted = line.line_no === lineNo
              return (
                <Fragment key={line.line_no}>
                  <TableRow
                    role="row"
                    ref={highlighted ? targetRow : undefined}
                    aria-current={highlighted ? "true" : undefined}
                    tabIndex={highlighted ? -1 : undefined}
                    className={`border-border [&>td]:border-border max-lg:grid max-lg:grid-cols-2 max-lg:[&>td:not(:last-child)]:border-b max-lg:[&>td:nth-child(odd):not(:last-child)]:border-r ${multiple ? "max-lg:[&>td:last-child]:col-span-full" : ""} ${highlighted ? "bg-warning/10 hover:bg-warning/10 focus-visible:outline-ring scroll-mt-32 md:scroll-mt-24 focus-visible:outline-2 focus-visible:-outline-offset-2" : ""}`}
                  >
                    {multiple && <DetailCell label="序号">
                      {line.line_no}
                      {highlighted && <span className="text-warning-text block text-xs font-medium">当前明细</span>}
                    </DetailCell>}
                    <DetailCell label="图片"><StockingGoodsImage goodsNo={line.goods_no} /></DetailCell>
                    <DetailCell label="货号"><span className="font-mono">{line.goods_no}</span></DetailCell>
                    <DetailCell label="申请数量"><span className="tabular block lg:text-right">{line.quantity}</span></DetailCell>
                    <DetailCell label="期望到货日期">{line.expected_arrival_date}</DetailCell>
                    {metrics.map(([label, field]) => (
                      <DetailCell key={field} label={label}><span className="tabular block lg:text-right">{line[field] ?? "—"}</span></DetailCell>
                    ))}
                  </TableRow>
                  <LineReview line={line} highlighted={highlighted} multiple={multiple} />
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
        <SubmissionFooter application={application} />
      </section>
    </>
  )
}

function ApplicationFromUrl() {
  const params = useSearchParams()
  useRememberTabQuery(VIEW_STOCKING_REQUEST, params.toString())
  const requestId = params.get("request_id") ?? undefined
  const applicant = params.get("applicant_open_id")
  const submittedAt = params.get("submitted_at")
  const fromPurchase = params.get("from") === "purchase"
  const purchaseHref = useWorkspaceTabHref("/jinbankuai/purchase-requests")
  const rawLine = params.get("line_no")
  const lineNo = rawLine === null ? null : /^[1-9]\d*$/.test(rawLine) && Number.isSafeInteger(Number(rawLine)) ? Number(rawLine) : 0
  const valid = ["request_id", "applicant_open_id", "submitted_at", "line_no"].every(name => params.getAll(name).length <= 1) &&
    (requestId === undefined || IDENTITY_UUID.test(requestId)) && applicant?.trim() && applicant.length <= 64 && isStockingTime(submittedAt)
  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <h1 className="page-title">运营申请-查看</h1>
        <Link
          href={fromPurchase ? purchaseHref : STOCKING_REQUESTS}
          className={`${buttonClassName} border-border bg-card hover:bg-muted min-h-11 border md:min-h-9`}
        >{fromPurchase ? "返回采购需求" : "返回申请清单"}</Link>
      </header>
      <div className="min-w-0 space-y-5">
        {valid && applicant && submittedAt ? (
          <SubmittedApplication key={`${requestId ?? ""}:${applicant}:${submittedAt}`} request_id={requestId}
            applicant_open_id={applicant} submitted_at={submittedAt} lineNo={lineNo} />
        ) : (
          <p role="alert" className="surface-panel text-muted-foreground p-4 text-sm">申请链接无效，请返回清单重新选择。</p>
        )}
      </div>
    </div>
  )
}

export default function ViewStockingRequestPage() {
  return <Suspense fallback={loadingPanel}><ApplicationFromUrl /></Suspense>
}
