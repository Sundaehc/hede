"use client"

import Link from "next/link"
import { useCallback, useState, type FormEvent, type ReactNode } from "react"
import { Plus } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { OwnerBadge } from "@/components/jinbankuai/owner-badges"
import { Button, buttonClassName } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/jinbankuai/ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { getPersonByOpenId, listStockingRequests, type StockingRequestFilters, type StockingSummary } from "@/lib/jinbankuai/api"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { NEW_STOCKING_REQUEST, VIEW_STOCKING_REQUEST } from "@/lib/jinbankuai/workspace-pages"
import { StockingGoodsImage } from "./stocking-goods-image"
import { categoryOptions, channelOptions } from "./stocking-request-options"

const PAGE_SIZE = 20
const columns = ["图片", "货号", "售卖渠道", "申请类别", "申请总量", "期望到货日期", "状态", "申请人", "申请时间", "审核人", "操作"]
const filterFieldClass = "grid min-w-0 gap-1.5 text-sm font-medium"
const filterSelectClass = "h-11 text-base md:h-9 md:text-sm"

function RequestCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TableCell role="cell" className="min-w-0 px-2 py-2 whitespace-normal [overflow-wrap:anywhere] max-lg:p-0">
      <span className="text-muted-foreground mb-1 block text-xs lg:hidden" aria-hidden="true">{label}</span>
      {children}
    </TableCell>
  )
}

export default function StockingRequestsPage() {
  const { state: session } = useAuthSession()
  const signedInUser = session.status === "authenticated" ? session.user : null
  const sessionAvatarId = signedInUser?.avatar_url ? signedInUser.open_id : null
  const [page, setPage] = useState(1)
  const [filters, setFilters] = useState<StockingRequestFilters>({})
  const [progressRequest, setProgressRequest] = useState<StockingSummary | null>(null)
  const load = useCallback((signal: AbortSignal) => listStockingRequests(page, PAGE_SIZE, filters,
    AbortSignal.any([signal, AbortSignal.timeout(15000)])), [page, filters])
  const { result, refresh } = useReadResult(load)
  const data = result.status === "success" ? result.data : null
  const items = data?.items

  const loadAvatars = useCallback(async (signal: AbortSignal) => {
    const avatars = new Map<string, string>()
    const ids = new Set(items?.map((item) => item.applicant_open_id))
    if (sessionAvatarId) ids.delete(sessionAvatarId)
    const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)])
    await Promise.allSettled(Array.from(ids, async (id) => {
      if (!id) return
      const person = await getPersonByOpenId(id, lookupSignal)
      if (person?.avatar_url) avatars.set(id, person.avatar_url)
    }))
    return avatars
  }, [items, sessionAvatarId])
  const { result: avatarResult } = useReadResult(loadAvatars)
  const avatars = avatarResult.status === "success" ? avatarResult.data : null

  function applyFilters(next: StockingRequestFilters) {
    setPage(1)
    setFilters(next)
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const draft = new FormData(event.currentTarget)
    applyFilters({
      goods_no: String(draft.get("goods_no") ?? "").trim() || undefined,
      channel: String(draft.get("channel") ?? "") || undefined,
      category: String(draft.get("category") ?? "") || undefined,
      applicant_name: String(draft.get("applicant_name") ?? "").trim() || undefined,
    })
  }

  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <h1 className="page-title">运营备货申请</h1>
        {signedInUser?.allowed_actions?.includes("stocking-requests:submit") && <Link href={NEW_STOCKING_REQUEST} className={`${buttonClassName} bg-primary text-primary-foreground min-h-11 self-start hover:opacity-90 md:min-h-9`}>
          <Plus aria-hidden="true" className="size-4" />
          新增申请
        </Link>}
      </header>

      <form
        aria-label="查询运营备货申请"
        role="search"
        className="surface-panel grid grid-cols-2 items-end gap-x-3 gap-y-4 p-4 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto] [&_[data-slot=native-select-wrapper]]:w-full"
        onSubmit={search}
        onReset={() => applyFilters({})}
      >
        <label className={filterFieldClass}>
          货号
          <Input name="goods_no" placeholder="输入货号" autoComplete="off" maxLength={64} className="h-11 md:h-9" />
        </label>
        <label className={filterFieldClass}>
          售卖渠道
          <NativeSelect name="channel" className={filterSelectClass} defaultValue="">
            <NativeSelectOption value="">全部</NativeSelectOption>
            {channelOptions.map((option) => <NativeSelectOption key={option}>{option}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label className={filterFieldClass}>
          申请类别
          <NativeSelect name="category" className={filterSelectClass} defaultValue="">
            <NativeSelectOption value="">全部</NativeSelectOption>
            {categoryOptions.map((option) => <NativeSelectOption key={option}>{option}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label className={filterFieldClass}>
          申请人
          <Input name="applicant_name" placeholder="输入申请人姓名" autoComplete="off" maxLength={128} className="h-11 md:h-9" />
        </label>
        <div className="flex gap-2 max-lg:col-span-full">
          <Button type="submit" className="min-h-11 md:min-h-9">查询</Button>
          <Button type="reset" variant="outline" className="min-h-11 md:min-h-9">清空</Button>
        </div>
      </form>

      <section className="surface-panel overflow-hidden" aria-label="运营备货申请列表" aria-busy={result.status === "loading"}>
        <Table aria-label="运营备货申请记录" role="table" className="max-lg:block lg:[&_tr>:not(:last-child)]:border-r">
          <TableHeader role="rowgroup" className="bg-muted/60 max-lg:sr-only">
            <TableRow role="row" className="border-border hover:bg-transparent">
              {columns.map((column) => <TableHead key={column} scope="col" className="border-border px-2 text-center text-xs whitespace-normal">{column}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody role="rowgroup" className="max-lg:block">
            {data?.items.map((item) => (
              <TableRow
                key={`${item.submitted_at}:${item.applicant_open_id}`}
                role="row"
                className="border-border [&>td]:border-border max-lg:grid max-lg:grid-cols-2 max-lg:[&>td]:px-4 max-lg:[&>td]:py-2.5 max-lg:[&>td:not(:last-child)]:border-b max-lg:[&>td:nth-child(odd):not(:last-child)]:border-r max-lg:[&>td:last-child]:col-span-full"
              >
                <RequestCell label="图片"><StockingGoodsImage goodsNo={item.goods_no} /></RequestCell>
                <RequestCell label="货号">
                  <span className="font-mono">{item.goods_no}</span>
                  {item.line_count > 1 && <span className="text-muted-foreground mt-1 block text-xs">共 {item.line_count} 条明细</span>}
                </RequestCell>
                <RequestCell label="售卖渠道">{item.channel}</RequestCell>
                <RequestCell label="申请类别">{item.category}</RequestCell>
                <RequestCell label="申请总量"><span className="tabular block lg:text-right">{item.total_quantity}</span></RequestCell>
                <RequestCell label="期望到货日期">
                  {item.first_arrival_date}{item.first_arrival_date !== item.last_arrival_date && <><br />至 {item.last_arrival_date}</>}
                </RequestCell>
                <RequestCell label="状态">—</RequestCell>
                <RequestCell label="申请人">
                  <OwnerBadge
                    name={item.applicant_name}
                    avatarUrl={item.applicant_open_id === sessionAvatarId ? signedInUser?.avatar_url : avatars?.get(item.applicant_open_id)}
                  />
                </RequestCell>
                <RequestCell label="申请时间">{showRecordTime(item.submitted_at)}</RequestCell>
                <RequestCell label="审核人">—</RequestCell>
                <RequestCell label="操作">
                  <div className="flex flex-wrap gap-1.5 lg:justify-center">
                    <Link
                      href={{ pathname: VIEW_STOCKING_REQUEST, query: { submitted_at: item.submitted_at, applicant_open_id: item.applicant_open_id } }}
                      prefetch={false}
                      className={`${buttonClassName} border-border bg-card hover:bg-muted min-h-11 whitespace-nowrap border lg:min-h-9 lg:px-2`}
                    >查看</Link>
                    <Button variant="outline" className="min-h-11 whitespace-nowrap lg:min-h-9 lg:px-2" onClick={() => setProgressRequest(item)}>进度</Button>
                  </div>
                </RequestCell>
              </TableRow>
            ))}
            {!data?.items.length && (
              <TableRow role="row" className="hover:bg-transparent max-lg:block">
                <TableCell role="cell" colSpan={columns.length} className="text-muted-foreground px-4 py-10 text-center whitespace-normal max-lg:block">
                  {result.status === "loading" && <p role="status">正在加载申请记录…</p>}
                  {result.status === "error" && (
                    <div className="space-y-3">
                      <p role="alert">{result.message === "Not Found" ? "当前后端尚未加载备货申请清单。" : result.message}</p>
                      <Button variant="outline" onClick={refresh}>重新加载</Button>
                    </div>
                  )}
                  {data && <p>{Object.values(filters).some(Boolean) ? "没有符合查询条件的申请" : "暂无申请记录"}</p>}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        {data && data.total > 0 && (
          <footer className="border-border flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
            <p className="text-muted-foreground text-sm">共 {data.total} 次申请 · 第 {page} 页</p>
            <div className="flex gap-2">
              <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
              <Button variant="outline" disabled={page * PAGE_SIZE >= data.total} onClick={() => setPage(page + 1)}>下一页</Button>
            </div>
          </footer>
        )}
      </section>
      {progressRequest && (
        <ConfirmationDialog open title="备货申请进度" onClose={() => setProgressRequest(null)}>
          <div className="space-y-3 text-sm">
            <p className="[overflow-wrap:anywhere]">{progressRequest.applicant_name} · {showRecordTime(progressRequest.submitted_at)} 提交</p>
            <p className="text-muted-foreground">进度明细待接入</p>
          </div>
        </ConfirmationDialog>
      )}
    </div>
  )
}
