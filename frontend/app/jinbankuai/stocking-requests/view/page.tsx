"use client"

import { Suspense, useCallback, type ReactNode } from "react"
import { Clock } from "lucide-react"
import { useSearchParams } from "next/navigation"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { getPersonByOpenId, getStockingDetail, type StockingDetail, type StockingSubmissionKey } from "@/lib/jinbankuai/api"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { StockingApplicationInfo } from "../stocking-application-info"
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
      <p className="shrink-0">共 <span className="tabular">{application.lines.length}</span> 条明细</p>
      <dl className="flex min-w-0 flex-col gap-x-4 gap-y-2 sm:flex-row sm:flex-wrap sm:justify-end">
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

function SubmittedApplication({ applicant_open_id, submitted_at }: StockingSubmissionKey) {
  const load = useCallback((signal: AbortSignal) => getStockingDetail({ applicant_open_id, submitted_at },
    AbortSignal.any([signal, AbortSignal.timeout(15000)])), [applicant_open_id, submitted_at])
  const { result, refresh } = useReadResult(load)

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
  return (
    <>
      <StockingApplicationInfo application={application} />
      <section className="surface-panel min-w-0 overflow-hidden" aria-labelledby="submitted-details-heading">
        <div className="border-border border-b px-4 py-3.5 md:px-5">
          <h2 id="submitted-details-heading" className="text-base font-semibold">申请明细</h2>
        </div>
        <Table aria-label="本次申请的全部明细" role="table" className="max-lg:block lg:[&_tr>:not(:last-child)]:border-r">
          <TableHeader role="rowgroup" className="bg-muted/60 max-lg:sr-only">
            <TableRow role="row" className="border-border hover:bg-transparent">
              {columns.map((column) => (
                <TableHead key={column} role="columnheader" scope="col" className="border-border px-2 text-center text-xs whitespace-normal">{column}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody role="rowgroup" className="max-lg:block">
            {application.lines.map((line) => (
              <TableRow key={line.line_no} role="row" className="border-border [&>td]:border-border max-lg:grid max-lg:grid-cols-2 max-lg:[&>td:not(:last-child)]:border-b max-lg:[&>td:nth-child(odd):not(:last-child)]:border-r max-lg:[&>td:last-child]:col-span-full">
                <DetailCell label="序号">{line.line_no}</DetailCell>
                <DetailCell label="图片"><StockingGoodsImage goodsNo={line.goods_no} /></DetailCell>
                <DetailCell label="货号"><span className="font-mono">{line.goods_no}</span></DetailCell>
                <DetailCell label="申请数量"><span className="tabular block lg:text-right">{line.quantity}</span></DetailCell>
                <DetailCell label="期望到货日期">{line.expected_arrival_date}</DetailCell>
                {metrics.map(([label, field]) => (
                  <DetailCell key={field} label={label}><span className="tabular block lg:text-right">{line[field] ?? "—"}</span></DetailCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <SubmissionFooter application={application} />
      </section>
    </>
  )
}

function ApplicationFromUrl() {
  const params = useSearchParams()
  const applicant = params.get("applicant_open_id")
  const submittedAt = params.get("submitted_at")
  // Keep the server timestamp verbatim so JavaScript does not truncate its microseconds.
  if (!applicant?.trim() || applicant.length > 64 || !submittedAt ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(submittedAt) || !Number.isFinite(Date.parse(submittedAt))) {
    return <p role="alert" className="surface-panel text-muted-foreground p-4 text-sm">请从运营备货申请清单选择要查看的申请。</p>
  }
  return <SubmittedApplication key={`${applicant}:${submittedAt}`} applicant_open_id={applicant} submitted_at={submittedAt} />
}

export default function ViewStockingRequestPage() {
  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <h1 className="page-title">运营申请-查看</h1>
      </header>
      <div className="min-w-0 space-y-5">
        <Suspense fallback={loadingPanel}><ApplicationFromUrl /></Suspense>
      </div>
    </div>
  )
}
