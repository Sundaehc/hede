"use client"

import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import Link from "next/link"
import { ClipboardCheck, ClipboardList, FileText, Plus } from "lucide-react"
import { useAuth } from "@/components/auth/auth-provider"
import { Button, buttonClassName } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { canUseFeature } from "@/lib/feature-access"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { listPurchaseDemand, reviewPurchaseDemand, type PurchaseDemandLine } from "@/lib/jinbankuai/api"
import { NEW_STOCKING_REQUEST, VIEW_STOCKING_REQUEST } from "@/lib/jinbankuai/workspace-pages"
import { StockingGoodsImage } from "../stocking-requests/stocking-goods-image"

const tabs = [
  { id: "pending", label: "待审核采购需求", Icon: ClipboardList },
  { id: "reviewed", label: "审核采购需求", Icon: ClipboardCheck },
  { id: "approved", label: "采购需求单", Icon: FileText },
] as const

const pendingColumns = ["图片", "货号", "补单量", "期望到货时间", "需求来源", "状态", "申请人", "申请时间", "操作"]

const labels = { pending: "待审核", approved: "已通过", rejected: "已拒绝" } as const

function PurchaseDemandTable({ status }: { status: (typeof tabs)[number]["id"] }) {
  const { user, hasPermission } = useAuth()
  const canReview = canUseFeature(user, "/jinbankuai/purchase-requests", "review", hasPermission("jinbankuai.manage"))
  const [page, setPage] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ items: PurchaseDemandLine[]; total: number; page_size: number }>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [selection, setSelection] = useState<{ line: PurchaseDemandLine; decision: "approved" | "rejected" }>()
  const [remark, setRemark] = useState("")
  const [reviewError, setReviewError] = useState("")
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    listPurchaseDemand(status, page, controller.signal).then((next) => {
      if (controller.signal.aborted) return
      if (page > 1 && !next.items.length) {
        setPage(Math.max(1, Math.ceil(next.total / next.page_size)))
      } else {
        setResult(next)
        setError("")
        setLoading(false)
      }
    }).catch((failure) => {
      if (controller.signal.aborted) return
      setError(failure instanceof Error ? failure.message : "读取采购需求失败")
      setLoading(false)
    })
    return () => controller.abort()
  }, [status, page, attempt])

  function choose(line: PurchaseDemandLine, decision: "approved" | "rejected") {
    setRemark("")
    setReviewError("")
    setSelection({ line, decision })
  }

  async function submitReview() {
    if (!selection || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      await reviewPurchaseDemand(selection.line, selection.decision, remark.trim())
      setSelection(undefined)
      setLoading(true)
      setAttempt((value) => value + 1)
    } catch (failure) {
      setReviewError(failure instanceof Error ? failure.message : "提交失败，请重试")
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const rows = result?.items ?? []
  const maxPage = Math.max(1, Math.ceil((result?.total ?? 0) / (result?.page_size ?? 20)))
  return (
    <>
    <Table aria-label="采购需求列表" className="min-w-[880px] [&_tr>:not(:last-child)]:border-r">
      <TableHeader className="bg-muted/60">
        <TableRow className="border-border hover:bg-transparent">
          {pendingColumns.map((column) => (
            <TableHead
              key={column}
              scope="col"
              className="border-border px-0.5 py-2 text-center text-xs whitespace-normal sm:px-2"
            >
              {column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {loading || error || !rows.length ? <TableRow className="hover:bg-transparent">
          <TableCell colSpan={pendingColumns.length} className="text-muted-foreground px-4 py-10 text-center">
            {loading ? "加载中…" : error ? (
              <span role="alert">{error} <button type="button" className="underline" onClick={() => {
                setLoading(true)
                setAttempt((value) => value + 1)
              }}>重试</button></span>
            ) : "暂无采购需求"}
          </TableCell>
        </TableRow> : rows.map((line) => (
          <TableRow key={`${line.request_id}:${line.line_no}`}>
            <TableCell><StockingGoodsImage goodsNo={line.goods_no} /></TableCell>
            <TableCell>{line.goods_no}</TableCell>
            <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
            <TableCell>{line.expected_arrival_date}</TableCell>
            <TableCell>运营备货申请</TableCell>
            <TableCell title={[line.reviewer_name, line.remark].filter(Boolean).join(" · ")}>{labels[line.status]}</TableCell>
            <TableCell>{line.applicant_name}</TableCell>
            <TableCell>{new Intl.DateTimeFormat("zh-CN", {
              timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "medium", hour12: false,
            }).format(new Date(line.submitted_at))}</TableCell>
            <TableCell className="space-x-2">
              <Link className="underline underline-offset-2" href={{ pathname: VIEW_STOCKING_REQUEST,
                query: { submitted_at: line.submitted_at, applicant_open_id: line.applicant_open_id } }}>查看申请</Link>
              {line.status === "pending" && canReview && (
                <>
                  <Button size="sm" onClick={() => choose(line, "approved")}>通过</Button>
                  <Button size="sm" variant="outline" onClick={() => choose(line, "rejected")}>拒绝</Button>
                </>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
    <div className="flex items-center justify-between gap-3 p-3 text-sm">
      <span>共 {result?.total ?? 0} 条</span>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={loading || page === 1}
          onClick={() => { setLoading(true); setPage((value) => value - 1) }}>上一页</Button>
        <span>{page} / {maxPage}</span>
        <Button size="sm" variant="outline" disabled={loading || page >= maxPage}
          onClick={() => { setLoading(true); setPage((value) => value + 1) }}>下一页</Button>
      </div>
    </div>
    <ConfirmationDialog open={Boolean(selection)} title={selection?.decision === "rejected" ? "拒绝采购需求" : "通过采购需求"}
      onClose={() => { if (!savingRef.current) setSelection(undefined) }}>
      {selection && (
        <div className="space-y-3">
          <p>{selection.line.goods_no} · {selection.line.quantity} 双</p>
          <label className="block text-sm">
            {selection.decision === "rejected" ? "拒绝原因" : "审核备注（选填）"}
            <textarea className="mt-1 w-full rounded-md border p-2" maxLength={1000} value={remark}
              onChange={(event) => setRemark(event.target.value)} />
          </label>
          {reviewError && <p role="alert" className="text-destructive">{reviewError}</p>}
          <Button disabled={saving || (selection.decision === "rejected" && !remark.trim())}
            onClick={() => void submitReview()}>{saving ? "提交中…" : "确认"}</Button>
        </div>
      )}
    </ConfirmationDialog>
    </>
  )
}

export default function PurchaseRequestsPage() {
  const [activeIndex, setActiveIndex] = useState(0)
  const { state: session } = useAuthSession()

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    let nextIndex
    switch (event.key) {
      case "ArrowLeft":
        nextIndex = (activeIndex + tabs.length - 1) % tabs.length
        break
      case "ArrowRight":
        nextIndex = (activeIndex + 1) % tabs.length
        break
      case "Home":
        nextIndex = 0
        break
      case "End":
        nextIndex = tabs.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    setActiveIndex(nextIndex)
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[nextIndex]?.focus()
  }

  return (
    <div className="app-content-wide min-w-0">
      <header className="page-header">
        <h1 className="page-title">采购需求</h1>
        {session.status === "authenticated" && session.user.allowed_actions?.includes("stocking-requests:submit") &&
          <Link href={NEW_STOCKING_REQUEST} className={`${buttonClassName} ml-auto min-h-11 shrink-0 md:min-h-9`}>
          <Plus aria-hidden="true" className="size-4" />
          新增需求
          </Link>}
      </header>

      <div className="surface-panel min-w-0">
        <div
          role="tablist"
          aria-label="采购需求分类"
          className="border-border grid grid-cols-3 gap-1 border-b px-2 pt-2 sm:flex sm:gap-1.5 sm:px-4 sm:pt-3"
          onKeyDown={navigateTabs}
        >
          {tabs.map(({ id, label, Icon }, index) => (
            <button
              key={id}
              id={`purchase-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={index === activeIndex}
              aria-controls={`purchase-panel-${id}`}
              tabIndex={index === activeIndex ? 0 : -1}
              className="text-foreground hover:bg-muted focus-visible:outline-ring -mb-px inline-flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-t-md border border-transparent px-1 py-2 text-center text-xs leading-snug font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 aria-selected:border-[var(--workspace-tab-selected-border)] aria-selected:bg-[var(--workspace-tab-selected-bg)] aria-selected:font-semibold aria-selected:text-[var(--workspace-tab-selected-ink)] sm:min-h-9 sm:gap-2 sm:px-3 sm:text-sm"
              onClick={() => setActiveIndex(index)}
            >
              <Icon aria-hidden="true" className="hidden size-4 shrink-0 sm:block" />
              {label}
            </button>
          ))}
        </div>

        {tabs.map(({ id }, index) => (
          <div
            key={id}
            id={`purchase-panel-${id}`}
            role="tabpanel"
            aria-labelledby={`purchase-tab-${id}`}
            hidden={index !== activeIndex}
            tabIndex={0}
            className="focus-visible:outline-ring rounded-b-2xl focus-visible:outline-2 focus-visible:-outline-offset-2"
          >
            {index === activeIndex && <PurchaseDemandTable status={id} />}
          </div>
        ))}
      </div>

    </div>
  )
}
