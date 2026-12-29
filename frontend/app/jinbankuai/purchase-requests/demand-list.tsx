"use client"

import Link from "next/link"
import { useState, type FormEvent, type ReactNode } from "react"
import { ClipboardCheck, Search } from "lucide-react"
import { Button, buttonClassName } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/jinbankuai/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DemandStatusBadge, purchaseStatusLabels } from "@/components/jinbankuai/demand-status-badge"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import {
  canOpenPurchaseReview, confirmationSubmitter, isDirectConfirmation, pendingPurchaseStatus, type AwaitingConfirmation, type ConfirmationLine, type DemandFilters,
  type PendingDemand, type PendingStockingRequest, type PurchaseAction, type ReadonlyStockingDemand, type ReviewedDemand,
} from "@/lib/jinbankuai/api"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { VIEW_PURCHASE_REQUEST, VIEW_STOCKING_REQUEST } from "@/lib/jinbankuai/workspace-pages"
import { StockingGoodsImage } from "../stocking-requests/stocking-goods-image"
import { DemandProductDetails } from "./confirmation-product-details"
import { useDemandPeople } from "./use-purchase-avatars"

type DemandLine = ReviewedDemand | ConfirmationLine
type PendingRow = PendingDemand | ReadonlyStockingDemand
export type Demand = PendingRow | ReviewedDemand | ConfirmationLine
export type View = "pending" | "confirmations" | "reviews" | "orders"
export const demandKey = (line: Demand) => "legacy" in line ? `${line.applicant_open_id}:${line.submitted_at}`
  : `${line.request_id}:${"scope" in line ? "request" : line.line_no}`
export const sourceLabel = (line: Pick<Demand, "source">) => line.source === "manual" ? "商品新增" : "运营备货申请"
export const showLineNumber = (line: DemandLine, rows: Demand[]) => line.line_no > 1 ||
  rows.some(other => "line_no" in other && other.request_id === line.request_id && other.line_no !== line.line_no)

function ViewPurchaseLine({ line }: { line: PendingRow }) {
  const { request_id, source, applicant_open_id, submitted_at } = line
  const query = source === "stocking_request"
    ? { ...(request_id ? { request_id } : {}), scope: "legacy" in line ? "legacy" : "request", source, applicant_open_id, submitted_at }
    : { request_id, line_no: line.line_no, source }
  return (
    <Link href={{ pathname: VIEW_PURCHASE_REQUEST, query }} prefetch={false}
      className={`${buttonClassName} border-border hover:bg-muted bg-card min-h-11 border px-2.5 whitespace-nowrap md:min-h-9`}>
      查看
    </Link>
  )
}

export function OriginalApplication({ line, children = "查看原申请" }: { line: DemandLine; children?: ReactNode }) {
  return (
    <Link href={{ pathname: VIEW_STOCKING_REQUEST, query: {
      request_id: line.request_id, applicant_open_id: line.applicant_open_id, submitted_at: line.submitted_at,
      line_no: line.line_no, from: "purchase",
    } }} prefetch={false} className={`${buttonClassName} border-border hover:bg-muted bg-card min-h-11 border px-2.5 whitespace-nowrap md:min-h-9`}>
      {children}
    </Link>
  )
}

export function DemandSearch({ filters, view, onChange, locked }: {
  filters: DemandFilters; view: View; onChange: (filters: DemandFilters) => void; locked: boolean
}) {
  const [draft, setDraft] = useState(filters)
  const confirmations = view === "confirmations"
  const control = "h-11 text-base md:h-9 md:text-sm"
  const label = "grid min-w-0 gap-1.5 text-sm font-medium"
  function search(event: FormEvent) {
    event.preventDefault()
    if (!locked) onChange({ ...draft, goods_no: draft.goods_no?.trim() || undefined,
      applicant_name: draft.applicant_name?.trim() || undefined, demand_no: draft.demand_no?.trim() || undefined })
  }
  return (
    <form onSubmit={search} role="search" aria-label="筛选采购需求" onReset={() => { setDraft({}); onChange({}) }}>
      <fieldset disabled={locked} className={`grid min-w-0 grid-cols-2 items-end gap-3 p-4 [&_[data-slot=native-select-wrapper]]:w-full ${
        view !== "pending" ? "lg:grid-cols-[repeat(4,minmax(0,1fr))_auto]" : "lg:grid-cols-[repeat(2,minmax(0,1fr))_auto]"
      }`}>
        {view === "orders" && <label className={label}>需求单号
          <Input autoComplete="off" placeholder="输入需求单号" maxLength={64} className={control} value={draft.demand_no ?? ""}
            onChange={e => setDraft({ ...draft, demand_no: e.target.value })} />
        </label>}
        <label className={label}>货号
          <Input autoComplete="off" placeholder="输入货号" maxLength={64} className={control} value={draft.goods_no ?? ""}
            onChange={e => setDraft({ ...draft, goods_no: e.target.value })} />
        </label>
        {view !== "pending" && <label className={label}>需求来源
          <NativeSelect className={control} value={draft.source ?? ""} onChange={e => setDraft({ ...draft, source: (e.target.value || undefined) as DemandFilters["source"] })}>
            <NativeSelectOption value="">全部</NativeSelectOption>
            <NativeSelectOption value="stocking_request">运营备货申请</NativeSelectOption>
            <NativeSelectOption value="manual">商品新增</NativeSelectOption>
          </NativeSelect>
        </label>}
        <label className={label}>申请人
          <Input autoComplete="off" placeholder="输入申请人姓名" maxLength={128} className={control} value={draft.applicant_name ?? ""}
            onChange={e => setDraft({ ...draft, applicant_name: e.target.value })} />
        </label>
        {(view === "reviews" || confirmations) && <label className={label}>{confirmations ? "状态" : "审核结果"}
          <NativeSelect className={control} value={draft.status ?? ""} onChange={e => setDraft({ ...draft, status: (e.target.value || undefined) as DemandFilters["status"] })}>
            <NativeSelectOption value="">全部</NativeSelectOption>
            {confirmations && <NativeSelectOption value="confirming">{purchaseStatusLabels.confirming}</NativeSelectOption>}
            <NativeSelectOption value="approved">{confirmations ? purchaseStatusLabels.approved : "已通过"}</NativeSelectOption>
            <NativeSelectOption value="rejected">{purchaseStatusLabels.rejected}</NativeSelectOption>
          </NativeSelect>
        </label>}
        <div className="flex gap-2 max-lg:col-span-full">
          <Button type="submit" className="min-h-11 flex-1 whitespace-nowrap md:min-h-9"><Search className="hidden size-4 sm:block" aria-hidden="true" />查询</Button>
          <Button variant="outline" type="reset" className="min-h-11 flex-1 whitespace-nowrap md:min-h-9">清空</Button>
        </div>
      </fieldset>
    </form>
  )
}

type SummaryProps = { line: DemandLine; showLine?: boolean; submitterAvatar?: string | null }

export function DemandSummary({ line, showLine, submitterAvatar }: SummaryProps) {
  const people = useDemandPeople(line, submitterAvatar)
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-center gap-3">
        <StockingGoodsImage key={line.goods_no} goodsNo={line.goods_no} loading="eager" />
        <div className="min-w-0 flex-1">
          <p className="text-muted-foreground text-xs">货号</p>
          <p className="font-mono text-base font-semibold [overflow-wrap:anywhere]">{line.goods_no}</p>
          <p className="text-muted-foreground mt-1 text-xs">{sourceLabel(line)}{showLine && ` · 第 ${line.line_no} 行`}</p>
        </div>
        <DemandStatusBadge status={line.status} purchase />
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm [overflow-wrap:anywhere] sm:grid-cols-4 [&_dt]:mb-1 [&_dt]:text-xs [&_dt]:text-muted-foreground">
        <div><dt>申请数量</dt><dd className="tabular font-semibold">{line.quantity} 双</dd></div>
        <div><dt>期望到货日期</dt><dd className="tabular">{line.expected_arrival_date}</dd></div>
        <div><dt>售卖渠道</dt><dd>{line.channel || "—"}</dd></div>
        <div><dt>申请类别</dt><dd>{line.category || "—"}</dd></div>
        <div className="sm:col-span-2"><dt>申请人</dt><dd><OwnerBadge name={line.applicant_name} avatarUrl={people.applicantAvatar} /></dd></div>
        <div className="sm:col-span-2"><dt>申请时间</dt><dd className="tabular">{showRecordTime(line.submitted_at)}</dd></div>
        <div className="col-span-full"><dt>申请说明</dt><dd className="whitespace-pre-wrap">{line.description || "—"}</dd></div>
        {"confirmation_action" in line && (isDirectConfirmation(line)
          ? <div className="col-span-full"><dt>审批流程</dt><dd>商品新增，免初审，直接进入采购确认</dd></div>
          : <>
            <div className="sm:col-span-2"><dt>提交人</dt><dd><OwnerBadge name={confirmationSubmitter(line).name} avatarUrl={people.submitterAvatar} /></dd></div>
            <div className="sm:col-span-2"><dt>提交时间</dt><dd className="tabular">{showRecordTime(line.forwarded_at)}</dd></div>
            <div className="col-span-full"><dt>初审意见</dt><dd className="whitespace-pre-wrap">{line.forward_note || "—"}</dd></div>
          </>)}
      </dl>
    </div>
  )
}

function DemandDetails({ line, showLine, submitterAvatar, onClose, onOrder, view }: SummaryProps & { view: View; onClose: () => void; onOrder?: (no: string) => void }) {
  const confirmationLine = view !== "orders" && "confirmation_action" in line ? line : null
  return (
    <ConfirmationDialog open title={view === "orders" ? "采购需求单详情" : confirmationLine ? "采购确认详情" : "采购需求详情"} onClose={onClose} stickyHeader>
      <DemandSummary line={line} showLine={showLine} submitterAvatar={submitterAvatar} />
      {view !== "orders" && <DemandProductDetails line={line} />}
      {"confirmation_action" in line && line.confirmation_action && <dl className="border-border mt-5 grid grid-cols-2 gap-4 border-t pt-4 text-sm [overflow-wrap:anywhere] [&_dt]:text-muted-foreground [&_dt]:mb-1 [&_dt]:text-xs">
        <div><dt>采购操作</dt><dd>{line.confirmation_action === "submit" ? "提交" : "驳回"}</dd></div>
        <div><dt>{line.simulated ? "模拟结果" : "确认结果"}</dt><dd>{line.status === "approved" ? "同意" : "拒绝"}</dd></div>
      </dl>}
      {(line.status === "approved" || line.status === "rejected") && (
        <dl className="border-border mt-5 grid grid-cols-2 gap-4 border-t pt-4 text-sm [overflow-wrap:anywhere] [&_dt]:mb-1 [&_dt]:text-xs [&_dt]:text-muted-foreground">
          {line.demand_no && <div className="col-span-full"><dt>需求单号</dt><dd className="font-mono font-semibold">{line.demand_no}</dd></div>}
          {line.status === "approved" && <>
            <div><dt>核准数量</dt><dd className="tabular font-semibold">{line.approved_quantity == null ? "—" : `${line.approved_quantity} 双`}</dd></div>
            <div><dt>核准到货日期</dt><dd className="tabular">{line.approved_arrival_date ?? "—"}</dd></div>
          </>}
          <div><dt>审核人</dt><dd>{line.reviewer_name}</dd></div>
          <div><dt>审核时间</dt><dd>{showRecordTime(line.reviewed_at)}</dd></div>
          <div className="col-span-full"><dt>{"confirmation_action" in line ? "采购确认意见" : line.status === "rejected" ? "驳回原因" : "审核意见"}</dt>
            <dd className="whitespace-pre-wrap">{line.review_note || "—"}</dd></div>
        </dl>
      )}
      <footer className="border-border mt-5 flex flex-wrap justify-end gap-2 border-t pt-4">
        {view === "orders" && line.source === "stocking_request" && <OriginalApplication line={line} />}
        {line.status === "approved" && onOrder && line.demand_no && <Button onClick={() => onOrder(line.demand_no!)}>查看需求单</Button>}
        <Button variant="outline" onClick={onClose}>关闭</Button>
      </footer>
    </ConfirmationDialog>
  )
}

const headings = {
  pending: ["图片", "货号", "补单量", "期望到货时间", "需求来源", "状态", "申请人", "申请时间", "操作"],
  confirmations: ["图片", "货号", "申请数量", "期望到货日期", "提交人", "提交时间", "状态", "操作"],
  reviews: ["图片", "货号", "申请数量", "核准数量", "审核结果", "审核人", "审核时间", "操作"],
  orders: ["需求单号", "图片", "货号", "核准数量", "核准到货日期", "需求来源", "审核人", "审核时间", "操作"],
}

function Cell({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  const compact = ["图片", "货号", "状态", "审核结果", "操作"].includes(label)
  return <TableCell role="cell" className={`min-w-0 px-3 py-2 align-middle whitespace-normal [overflow-wrap:anywhere] max-lg:p-0 ${className}`}>
    {!compact && <span className="text-muted-foreground mb-0.5 block text-xs lg:hidden" aria-hidden="true">{label}</span>}{children}
  </TableCell>
}

function rowSummary(row: Demand, rows: Demand[]) {
  if ("line_no" in row) return { goods: row.goods_no, caption: row.status !== "pending" && showLineNumber(row, rows) ? `第 ${row.line_no} 行` : null, quantity: row.quantity, dates: row.expected_arrival_date }
  const legacy = "legacy" in row
  const items = legacy ? [] : row.lines
  const goods = legacy ? [row.goods_no] : [...new Set(items.map(item => item.goods_no))]
  const dates = legacy ? [row.first_arrival_date, row.last_arrival_date] : items.map(item => item.expected_arrival_date).sort()
  const count = legacy ? row.line_count : items.length
  let caption = (legacy || goods.length > 1) && count > 1 ? `共 ${count} 条明细` : null
  if (count < row.line_count) {
    caption = `原申请 ${row.line_count} 条 · ${count} 条${row.status === "confirming" ? "待确认" : "未初审"}`
  }
  return {
    goods: goods[0],
    more: goods.length > 1 ? `等 ${goods.length} 个货号` : null,
    caption,
    quantity: legacy ? row.total_quantity : items.reduce((total, item) => total + item.quantity, 0),
    dates: dates[0] === dates.at(-1) ? dates[0] : `${dates[0]} 至 ${dates.at(-1)}`,
  }
}

export function DemandTable({ view, rows, personAvatar, onReview, onConfirm, onOrder, locked }: {
  view: View; rows: Demand[]; onReview: (line: PendingStockingRequest) => void
  personAvatar?: (line: Demand) => string | null | undefined
  onConfirm: (line: AwaitingConfirmation, action: PurchaseAction["action"]) => void
  onOrder?: (no: string) => void; locked: boolean
}) {
  const [detail, setDetail] = useState<DemandLine | null>(null)
  return (
    <>
      <Table aria-label={{ pending: "待审核采购需求列表", confirmations: "采购确认列表", reviews: "审核记录", orders: "采购需求单列表" }[view]}
        role="table" className="max-lg:block lg:[&_tr>:not(:last-child)]:border-r">
        <TableHeader role="rowgroup" className="max-lg:sr-only">
          <TableRow role="row" className="table-head-row">
            {headings[view].map(label => <TableHead role="columnheader" scope="col" key={label}
              className={`border-border px-3 py-2 text-xs whitespace-normal ${label.includes("数量") || label === "补单量" ? "text-right" : label === "操作" ? "text-center" : "text-left"}`}>{label}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="max-lg:block">
          {rows.map(line => {
            const summary = rowSummary(line, rows)
            const subtitle = view === "confirmations"
              ? sourceLabel(line)
              : [line.channel, summary.caption].filter(Boolean).join(" · ")
            return (
            <TableRow key={demandKey(line)} role="row" className="border-border [&>td]:border-border max-lg:grid max-lg:grid-cols-12 max-lg:items-center max-lg:gap-x-1.5 max-lg:gap-y-2.5 max-lg:p-4">
              {view === "orders" && line.status === "approved" && <Cell label="需求单号" className="font-mono max-lg:col-span-full lg:max-w-36">{line.demand_no}</Cell>}
              <Cell label="图片" className="max-lg:col-span-3 lg:w-20"><StockingGoodsImage key={summary.goods} goodsNo={summary.goods} /></Cell>
              <Cell label="货号" className={view === "orders" ? "max-lg:col-span-9 lg:max-w-44" : "max-lg:col-span-5 lg:max-w-44"}>
                <span className="font-mono font-medium max-lg:font-semibold">{summary.goods}</span>
                {summary.more && <span className="text-muted-foreground ml-1 text-xs">{summary.more}</span>}
                {subtitle && <span className="text-muted-foreground mt-0.5 block text-xs">{subtitle}</span>}
              </Cell>
              {view === "confirmations" && "confirmation_action" in line ? <>
                <Cell label="申请数量" className="tabular max-lg:order-1 max-lg:col-span-5 lg:text-right">{line.quantity}</Cell>
                <Cell label="期望到货日期" className="tabular max-lg:order-1 max-lg:col-span-7">{line.expected_arrival_date}</Cell>
                <Cell label="提交人" className="max-lg:order-2 max-lg:col-span-5 lg:min-w-24 lg:max-w-32">
                  <OwnerBadge name={confirmationSubmitter(line).name} avatarUrl={personAvatar?.(line)} />
                </Cell>
                <Cell label="提交时间" className="tabular max-lg:order-2 max-lg:col-span-7 lg:max-w-36">
                  <time dateTime={line.forwarded_at ?? line.submitted_at}>{showRecordTime(line.forwarded_at ?? line.submitted_at)}</time>
                </Cell>
                <Cell label="状态" className="max-lg:col-span-4 max-lg:text-right"><DemandStatusBadge status={line.status} purchase /></Cell>
              </> : (line.status === "pending" || "scope" in line) ? <>
                <Cell label="补单量" className="tabular max-lg:col-span-5 max-lg:order-1 lg:text-right">{summary.quantity}</Cell>
                <Cell label="期望到货时间" className="tabular max-lg:col-span-7 max-lg:order-1 lg:max-w-36">{summary.dates}</Cell>
                <Cell label="需求来源" className="max-lg:order-2 max-lg:col-span-5">{sourceLabel(line)}</Cell>
                <Cell label="状态" className="max-lg:col-span-4 max-lg:text-right"><DemandStatusBadge status={"scope" in line ? pendingPurchaseStatus(line) : line.status} purchase /></Cell>
                <Cell label="申请人" className="max-lg:order-2 max-lg:col-span-7 lg:min-w-24 lg:max-w-32">
                  <OwnerBadge name={line.applicant_name} avatarUrl={personAvatar?.(line)} />
                </Cell>
                <Cell label="申请时间" className="tabular max-lg:order-3 max-lg:col-span-6 lg:max-w-36"><time dateTime={line.submitted_at}>{showRecordTime(line.submitted_at)}</time></Cell>
              </> : line.status !== "confirming" && <>
                {view === "reviews" && <Cell label="申请数量" className="tabular max-lg:order-1 max-lg:col-span-5 lg:text-right">{line.quantity}</Cell>}
                <Cell label="核准数量" className={`tabular max-lg:order-1 lg:text-right ${view === "orders" ? "max-lg:col-span-5" : "max-lg:col-span-7"}`}>{line.approved_quantity ?? "—"}</Cell>
                {view === "orders" ? <>
                  <Cell label="核准到货日期" className="tabular max-lg:order-1 max-lg:col-span-7">{line.approved_arrival_date ?? "—"}</Cell>
                  <Cell label="需求来源" className="max-lg:order-2 max-lg:col-span-5">{sourceLabel(line)}</Cell>
                </> : <Cell label="审核结果" className="max-lg:col-span-4 max-lg:text-right"><DemandStatusBadge status={line.status} /></Cell>}
                <Cell label="审核人" className={view === "orders" ? "max-lg:order-2 max-lg:col-span-7 lg:max-w-32" : "max-lg:order-2 max-lg:col-span-5 lg:max-w-32"}>{line.reviewer_name}</Cell>
                <Cell label="审核时间" className={`tabular lg:max-w-36 ${view === "orders" ? "max-lg:order-3 max-lg:col-span-6" : "max-lg:order-2 max-lg:col-span-7"}`}><time dateTime={line.reviewed_at}>{showRecordTime(line.reviewed_at)}</time></Cell>
              </>}
              <Cell label="操作" className={view === "reviews" || view === "confirmations" ? "max-lg:order-3 max-lg:col-span-full" : "max-lg:order-3 max-lg:col-span-6"}>
                <div className="flex flex-wrap items-center justify-end gap-2 lg:justify-center">
                  {line.status === "pending" || "scope" in line ? <ViewPurchaseLine line={line} /> :
                    <Button variant="outline" className="min-h-11 px-2.5 md:min-h-9" onClick={() => setDetail(line)}>查看</Button>}
                  {line.status === "confirming" && "can_confirm" in line && line.can_confirm && <>
                    <Button variant="outline" className="text-danger-text min-h-11 px-2.5 md:min-h-9" aria-haspopup="dialog"
                      disabled={locked} onClick={() => onConfirm(line, "reject")}>驳回</Button>
                    <Button className="min-h-11 px-2.5 md:min-h-9" aria-haspopup="dialog"
                      disabled={locked} onClick={() => onConfirm(line, "submit")}>提交</Button>
                  </>}
                  {"scope" in line && canOpenPurchaseReview(line) && (
                    <Button className="min-h-11 px-2.5 md:min-h-9" aria-haspopup="dialog" disabled={locked} onClick={() => onReview(line)}>
                      <ClipboardCheck className="hidden size-3.5 xl:block" aria-hidden="true" />审核
                    </Button>
                  )}
                </div>
              </Cell>
            </TableRow>
            )
          })}
        </TableBody>
      </Table>
      {detail && <DemandDetails view={view} line={detail} showLine={showLineNumber(detail, rows)}
        submitterAvatar={view === "confirmations" ? personAvatar?.(detail) ?? null : undefined}
        onClose={() => setDetail(null)} onOrder={view === "reviews" || view === "confirmations" ? onOrder : undefined} />}
    </>
  )
}
