"use client"

import "../mobile-records.css"

import { useSearchParams } from "next/navigation"
import {
  Suspense,
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from "react"
import { ClipboardList, RefreshCw, Search } from "lucide-react"
import { ProductCardImage, ProductCardStatus, StyleCardGrid, StyleListCard, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"

import {
  QcPendingAssignments,
  QcRegistrationDetail,
} from "@/components/jinbankuai/qc-registration-detail"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { MobilePageHeader } from "@/components/jinbankuai/ui/mobile-page-header"
import { listQcRegistrations } from "@/lib/jinbankuai/api"
import { IDENTITY_UUID } from "@/lib/jinbankuai/style-identity"
import { show } from "@/lib/jinbankuai/fields"
import { qcRegistrationReason } from "@/lib/jinbankuai/qc-registration"
import type { QcRegistrationSort, QcRegistrationStatus } from "@/lib/jinbankuai/qc-registration-types"
import { displayStyleNo, showRecordTime } from "@/lib/jinbankuai/style-detail"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { ActivityLogButton } from "@/components/jinbankuai/activity-log"

const PAGE_SIZE = 20
const DEFAULT_SORT: QcRegistrationSort = "procurement_completed_at_asc"

interface QueueFilter {
  reference: string
  sort: QcRegistrationSort
}

export default function QcRegistrationPage() {
  return (
    <Suspense
      fallback={
        <p className="text-muted-foreground p-5 text-sm" role="status">
          正在加载待登记清单…
        </p>
      }
    >
      <QcRegistrationRoute />
    </Suspense>
  )
}

function QcRegistrationRoute() {
  const params = useSearchParams()
  const identity = params.get("permanent_style_id")?.trim() ?? ""
  const styleNo = params.get("style_no")?.trim() ?? ""
  const reference = IDENTITY_UUID.test(identity)
    ? identity.toLowerCase()
    : styleNo
  return <QcRegistrationQueue key={reference} requestedReference={reference} />
}

function QcRegistrationQueue({
  requestedReference,
}: {
  requestedReference: string
}) {
  const [draft, setDraft] = useState<QueueFilter>({
    reference: requestedReference,
    sort: DEFAULT_SORT,
  })
  const [query, setQuery] = useState(draft)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string | null>(null)
  const [mode, setMode] = useState<StyleListMode>("table")
  const [registrationStatus, setRegistrationStatus] = useState<QcRegistrationStatus>("pending")
  const [photo, setPhoto] = useState<{ styleNo: string; url: string } | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const isIdentity = IDENTITY_UUID.test(query.reference)
  const load = useCallback(
    (signal: AbortSignal) =>
      listQcRegistrations(
        {
          page,
          page_size: PAGE_SIZE,
          sort: query.sort,
          registration_status: registrationStatus === "assigned" ? "assigned" : undefined,
          ...(isIdentity
            ? { permanent_style_id: query.reference.toLowerCase() }
            : { style_no: query.reference || undefined }),
        },
        { signal },
      ),
    [isIdentity, page, query, registrationStatus],
  )
  const { result, refresh } = useReadResult(load)
  const loading = result.status === "loading"
  const data = result.status === "success" ? result.data : null
  const lastPage = data
    ? Math.max(1, Math.ceil(data.total / data.page_size))
    : null
  const adjustingPage = lastPage != null && page > lastPage
  const listTitle = registrationStatus === "assigned" ? "已登记清单" : "待登记清单"

  useEffect(() => {
    if (lastPage != null && page > lastPage) setPage(lastPage)
  }, [lastPage, page])

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reference = draft.reference.trim()
    if (reference.length > 32 && !IDENTITY_UUID.test(reference)) {
      setSearchError("请输入不超过 32 个字符的完整款号，或有效的永久 UUID。")
      return
    }
    setSearchError(null)
    setPage(1)
    if (
      reference === query.reference &&
      draft.sort === query.sort &&
      page === 1
    ) {
      refresh()
    } else {
      setQuery({ reference, sort: draft.sort })
    }
  }

  function clear() {
    setSearchError(null)
    const initial = { reference: "", sort: DEFAULT_SORT }
    setDraft(initial)
    setQuery(initial)
    setPage(1)
  }

  return (
    <div className="app-content-wide min-w-0">
      <MobilePageHeader>
        <div>
          <h1 className="page-title">登记 QC</h1>
          <p className="page-subtitle mt-1">
            采购通过后，核对采购信息与工厂，再分配 QC 人员
          </p>
        </div>
        <ActivityLogButton module="qc" title="登记 QC 操作记录" />
      </MobilePageHeader>
      <QcPendingAssignments onOpen={setSelected} />
      <section
        className="surface-panel p-4 sm:p-5"
        aria-label="登记 QC 查询条件"
      >
        <form onSubmit={search} className="flex flex-wrap items-end gap-3">
          <div className="w-full min-w-0 sm:max-w-sm">
            <label
              htmlFor="qc-style-reference"
              className="mb-2 block text-xs font-medium"
            >
              款号或永久身份
            </label>
            <Input
              id="qc-style-reference"
              value={draft.reference}
              onChange={(event) => {
                setDraft({ ...draft, reference: event.target.value })
                setSearchError(null)
              }}
              placeholder="输入完整款号或永久 UUID"
              autoComplete="off"
              maxLength={64}
              aria-invalid={searchError ? true : undefined}
              aria-describedby={searchError ? "qc-search-error" : undefined}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor="qc-order" className="text-xs font-medium">
              采购完成时间
            </label>
            <select
              id="qc-order"
              value={draft.sort}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  sort: event.target.value as QcRegistrationSort,
                })
              }
              className="border-border bg-background focus-visible:ring-ring h-9 rounded-lg border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none"
            >
              <option value="procurement_completed_at_asc">较早优先</option>
              <option value="procurement_completed_at_desc">较晚优先</option>
            </select>
          </div>
          <div className="flex gap-2">
            <Button type="submit">
              <Search aria-hidden="true" className="size-4" />
              查询
            </Button>
            <Button variant="outline" onClick={clear}>
              清空
            </Button>
          </div>
        </form>
        {searchError && (
          <p
            id="qc-search-error"
            role="alert"
            className="text-danger mt-3 text-sm"
          >
            {searchError}
          </p>
        )}
      </section>
      <section
        className="table-panel min-w-0"
        aria-labelledby="qc-list-heading"
        aria-busy={loading || adjustingPage}
      >
        <header className="border-border flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4 sm:px-5">
          <div>
            <h2 id="qc-list-heading" className="text-sm font-semibold">
              {listTitle}
            </h2>
            <p
              className="text-muted-foreground mt-1 text-xs"
              aria-live="polite"
            >
              {registrationStatus === "assigned" ? "已分配 QC" : "采购已通过 · 等待登记 QC"}
              {data && <> · 共 {data.total} 款</>}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
          <div className="workspace-segmented" role="group" aria-label="QC 登记状态">
            {(["pending", "assigned"] as const).map((value) => (
              <Button key={value} type="button" variant={registrationStatus === value ? "default" : "ghost"}
                aria-pressed={registrationStatus === value} disabled={Boolean(selected)}
                onClick={() => { setPage(1); setRegistrationStatus(value) }}>
                {value === "pending" ? "待登记" : "已登记"}
              </Button>
            ))}
          </div>
          <StyleViewToggle mode={mode} onChange={setMode} disabled={Boolean(selected)} />
          <Button
            variant="outline"
            disabled={loading || adjustingPage}
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            刷新
          </Button>
          </div>
        </header>
        {loading || adjustingPage ? (
          <p
            role="status"
            className="text-muted-foreground px-5 py-12 text-center text-sm"
          >
            正在加载{listTitle}…
          </p>
        ) : result.status === "error" ? (
          <div className="space-y-3 px-5 py-10 text-center text-sm">
            <p role="alert" className="text-danger">
              {result.message}
            </p>
            <Button variant="outline" onClick={refresh}>
              重新加载
            </Button>
          </div>
        ) : !data?.items.length ? (
          <div className="px-5 py-12 text-center text-sm" role="status">
            <ClipboardList
              aria-hidden="true"
              className="text-muted-foreground mx-auto mb-3 size-6"
            />
            <p className="font-medium">
              {query.reference
                ? "未找到符合条件的款式"
                : registrationStatus === "assigned" ? "暂无已登记款式" : "暂无待登记款式"}
            </p>
            {isIdentity && (
              <Button
                variant="outline"
                className="mt-4"
                onClick={() => setSelected(query.reference.toLowerCase())}
              >
                查看该款登记记录
              </Button>
            )}
          </div>
        ) : mode === "cards" ? (
          <div className="p-3 sm:p-4">
            <StyleCardGrid label="登记 QC 款式卡片">
              {data.items.map((candidate) => {
                const id = candidate.permanent_style_id
                const title = displayStyleNo(candidate.style_no)
                const assigned = candidate.registration.status === "passed"
                const unavailable = assigned ? null : candidate.unavailable_reasons[0]
                return <StyleListCard key={id ?? candidate.style_no} title={title}
                  media={<ProductCardImage label={`${title} 的鞋图`} image={candidate.image} disabled={Boolean(selected)}
                    onPreview={(url) => setPhoto({ styleNo: title, url })} />}
                  status={<ProductCardStatus tone={assigned ? "success" : "warning"}>
                    {assigned ? "已登记" : candidate.can_assign && id ? "待分配" : "待核实"}
                  </ProductCardStatus>}
                  fields={[
                    ["工厂", show(candidate.factory)],
                    ["工厂货号", show(candidate.factory_no)],
                    ["采购完成", showRecordTime(candidate.procurement.completed_at)],
                    ...(assigned ? [["QC 负责人", show(candidate.assigned_person?.name)] as const] : []),
                    ...(unavailable ? [["待核实原因", qcRegistrationReason(unavailable)] as const] : []),
                  ]}
                  actions={<Button variant="outline" disabled={!id} onClick={() => setSelected(id)}>
                    {assigned ? "查看登记详情" : candidate.can_assign && id ? "查看采购与分配" : "查看采购详情"}
                  </Button>} />
              })}
            </StyleCardGrid>
          </div>
        ) : (
          <div
            className="mobile-records qc-mobile-cards focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset md:overflow-x-auto"
            role="region"
            aria-label="登记 QC 款式"
            tabIndex={0}
          >
            <table role="table" className="w-full text-sm md:min-w-[46rem]">
              <thead>
                <tr className="table-head-row">
                  <th scope="col" className="px-4 py-3 text-left font-medium">
                    款号
                  </th>
                  <th scope="col" className="px-4 py-3 text-left font-medium">
                    工厂
                  </th>
                  <th scope="col" className="px-4 py-3 text-left font-medium">
                    采购完成时间
                  </th>
                  <th scope="col" className="px-4 py-3 text-left font-medium">
                    登记 QC
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((candidate) => {
                  const identity = candidate.permanent_style_id
                  const assigned = candidate.registration.status === "passed"
                  const reason = candidate.unavailable_reasons[0]
                  const canAssign = !!identity && candidate.can_assign
                  return (
                    <tr
                      key={identity ?? candidate.style_no}
                      className="border-border table-row border-t"
                    >
                      <td data-label="款号" className="px-4 py-4 font-mono">
                        {identity ? (
                          <button
                            type="button"
                            className="text-primary focus-visible:ring-ring rounded text-left underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
                            onClick={() => setSelected(identity)}
                          >
                            {displayStyleNo(candidate.style_no)}
                          </button>
                        ) : (
                          displayStyleNo(candidate.style_no)
                        )}
                      </td>
                      <td data-label="工厂" className="px-4 py-4">
                        <div>{show(candidate.factory)}</div>
                        {candidate.factory_no && (
                          <p className="text-muted-foreground mt-1 text-xs">
                            工厂货号 {candidate.factory_no}
                          </p>
                        )}
                      </td>
                      <td
                        data-label="采购完成时间"
                        className="tabular px-4 py-4 whitespace-nowrap"
                      >
                        {showRecordTime(candidate.procurement.completed_at)}
                      </td>
                      <td data-label="登记 QC" className="px-4 py-4">
                        {assigned ? (
                          <div className="space-y-1">
                            <ProductCardStatus tone="success">已登记</ProductCardStatus>
                            <p className="text-muted-foreground text-xs">{show(candidate.assigned_person?.name)}</p>
                          </div>
                        ) : canAssign ? (
                          <span className="border-warning/25 bg-warning/10 inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium whitespace-nowrap">
                            <span
                              aria-hidden="true"
                              className="bg-warning size-1.5 rounded-full motion-safe:animate-pulse"
                            />
                            待分配
                          </span>
                        ) : (
                          <div className="max-w-60">
                            <span className="bg-muted inline-flex rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap">
                              待核实
                            </span>
                            <p className="text-muted-foreground mt-1 text-xs">
                              {reason
                                ? qcRegistrationReason(reason)
                                : !identity
                                  ? "缺少永久身份"
                                  : "当前不可分配"}
                            </p>
                          </div>
                        )}
                      </td>
                      <td
                        data-label="操作"
                        data-mobile-wide=""
                        className="px-4 py-4 text-right whitespace-nowrap"
                      >
                        <Button
                          variant="outline"
                          disabled={!identity}
                          onClick={() => setSelected(identity)}
                        >
                          {assigned ? "查看登记详情" : canAssign ? "查看采购与分配" : "查看采购详情"}
                        </Button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > 0 && !adjustingPage && (
          <nav
            className="border-border flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs sm:px-5"
            aria-label="登记 QC 分页"
          >
            <p className="text-muted-foreground tabular">
              第 {data.page} / {lastPage} 页 · 每页 {data.page_size} 款
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                上一页
              </Button>
              <Button
                variant="outline"
                disabled={lastPage == null || page >= lastPage}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </Button>
            </div>
          </nav>
        )}
      </section>
      {photo && <ImagePreviewDialog url={photo.url} title={`${photo.styleNo}鞋图`} onClose={() => setPhoto(null)} />}
      {selected && (
        <QcRegistrationDetail
          key={selected}
          reference={selected}
          onAssigned={refresh}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  )
}
