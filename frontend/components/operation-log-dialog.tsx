"use client"

import { Fragment, useEffect, useId, useState } from "react"
import { ChevronDown, History, RefreshCw, Search, X } from "lucide-react"
import { useFeatureAccess } from "@/components/auth/feature-access-context"
import { LOG_PAGES } from "@/lib/feature-catalog"
import { SortableColumnLabel } from "@/components/inventory-admin/sortable-column-label"
import {
  SearchableMultiFilterInput,
  type SearchableFilterOption,
} from "@/components/inventory-admin/searchable-filter-input"

import { Button } from "@/components/ui/button"
import { DateRangeControl } from "@/components/ui/date-range-control"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { listOperationLogs } from "@/lib/api"
import { NI_COST_FIELDS } from "@/lib/fields"
import {
  areOperationLogValuesEqual,
  formatOperationLogPrimitive,
  formatOperationLogSummary,
  getOperationLogFieldLabel,
  getOperationLogRecordChanges,
  isOperationLogRecord,
  isOperationLogStructuredValue,
} from "@/lib/operation-log-format"
import type { OperationLogChange, OperationLogItem } from "@/lib/types"

type OperationLogModule =
  | "product"
  | "size_group"
  | "color_barcode"
  | "product_auxiliary_attribute"
  | "product_tag"
  | "product_goods"
  | "fine_table"
  | "inventory"
  | "purchase"
  | "purchase_inbound_detail"
  | "sales_detail"
  | "purchase_order_detail"
  | "supplier"
  | "supplier_brand"
  | "warehouse"
  | "account_subject"
  | "general_customer"
  | "user"

type OperationLogDialogProps = {
  module: OperationLogModule
  open: boolean
  title: string
  onOpenChange: (open: boolean) => void
  warehouseOptions?: SearchableFilterOption[]
}

const PAGE_SIZE = 20
const noWarehouseOptions: SearchableFilterOption[] = []
const emptyLogFilters = {
  query: "",
  documentDateStart: "",
  documentDateEnd: "",
  warehouses: [] as string[],
}
const batchPriceQuantityFormat = new Intl.NumberFormat("zh-CN", {
  useGrouping: false,
  maximumFractionDigits: 20,
})

const ACTION_LABELS: Record<string, string> = {
  mcp_token_issue: "签发凭证",
  mcp_token_revoke: "撤销凭证",
  create: "新增",
  update: "编辑",
  reorder: "调整排序",
  delete: "删除",
  batch_delete: "批量删除",
  restore: "恢复",
  batch_restore: "批量恢复",
  permanent_delete: "彻底删除",
  batch_permanent_delete: "彻底删除",
  import: "导入",
  export: "导出",
  create_brand: "新增品牌",
  update_brand: "编辑品牌",
  delete_brand: "删除品牌",
  import_purchase: "导入",
  detail_create: "新增明细",
  detail_update: "编辑明细",
  detail_delete: "删除明细",
  detail_batch_delete: "批量删除明细",
  replace_details_import: "覆盖明细",
  merge_details_import: "重新导入明细",
  batch_update_costs: "批量改价",
  auto_fill_purchase_cost: "自动补价",
  update_requirement: "订单要求",
  refresh_images: "刷新图片",
  rebuild: "重建标签",
}

function formatDateTime(value: string | null) {
  if (!value) return "-"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.toLocaleDateString("zh-CN")}\n${date.toLocaleTimeString("zh-CN", { hour12: false })}`
}

function recordEntries(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return []
  return Object.entries(value as Record<string, unknown>)
}

function OperationLogValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    if (value.length === 0) return <span>空</span>
    return (
      <div className="space-y-1">
        {value.map((item, index) => (
          <div
            key={index}
            className="rounded border border-border/70 bg-background px-1.5 py-1"
          >
            <OperationLogValue value={item} />
          </div>
        ))}
      </div>
    )
  }

  const entries = recordEntries(value)
  if (entries.length > 0) {
    return (
      <dl className="space-y-1.5 rounded border border-border/70 bg-background px-2 py-1.5">
        {entries.map(([key, item]) => (
          <div
            key={key}
            className="min-w-0 border-b border-border/50 pb-1.5 last:border-b-0 last:pb-0"
          >
            <dt className="text-[11px] leading-4 text-muted-foreground">
              {getOperationLogFieldLabel(key)}
            </dt>
            <dd className="mt-0.5 min-w-0 break-words leading-5 text-foreground">
              <OperationLogValue value={item} />
            </dd>
          </div>
        ))}
      </dl>
    )
  }

  if (isOperationLogStructuredValue(value)) return <span>空</span>
  return (
    <span className="[overflow-wrap:anywhere]">
      {formatOperationLogPrimitive(value)}
    </span>
  )
}

function ChangeValue({
  before,
  after,
}: Pick<OperationLogChange, "before" | "after">) {
  if (isOperationLogRecord(before) || isOperationLogRecord(after)) {
    const nestedChanges = getOperationLogRecordChanges(before, after)
    if (nestedChanges.length === 0) {
      return <p className="mt-0.5 text-muted-foreground">无变化</p>
    }
    return (
      <dl className="mt-1.5 space-y-1.5 rounded border border-border/70 bg-background px-2 py-1.5">
        {nestedChanges.map((change) => (
          <div
            key={change.key}
            className="min-w-0 border-b border-border/50 pb-1.5 last:border-b-0 last:pb-0"
          >
            <dt className="text-[11px] leading-4 text-muted-foreground">
              {getOperationLogFieldLabel(change.key)}
            </dt>
            <dd className="min-w-0">
              <ChangeValue before={change.before} after={change.after} />
            </dd>
          </div>
        ))}
      </dl>
    )
  }

  if (
    !isOperationLogStructuredValue(before) &&
    !isOperationLogStructuredValue(after)
  ) {
    return (
      <p className="mt-0.5 break-all text-muted-foreground">
        {formatOperationLogPrimitive(before)} →{" "}
        {formatOperationLogPrimitive(after)}
      </p>
    )
  }

  return (
    <div className="mt-1.5 space-y-1.5 text-muted-foreground">
      <div>
        <p className="mb-1 text-[11px]">修改前</p>
        <OperationLogValue value={before} />
      </div>
      <div>
        <p className="mb-1 text-[11px]">修改后</p>
        <OperationLogValue value={after} />
      </div>
    </div>
  )
}

function ChangeList({ changes }: { changes: OperationLogChange[] | null }) {
  if (!changes || changes.length === 0) {
    return <span className="text-muted-foreground">-</span>
  }

  return (
    <details className="group">
      <summary className="cursor-pointer text-xs font-medium text-foreground outline-none hover:underline">
        {changes.length} 个字段
      </summary>
      <div className="mt-2 space-y-1.5">
        {changes.slice(0, 12).map((change) => (
          <div
            key={`${change.field}-${change.label}`}
            className="rounded-md bg-muted/55 px-2 py-1.5 text-xs"
          >
            <p className="font-medium text-foreground">
              {getOperationLogFieldLabel(change.field, change.label)}
            </p>
            <ChangeValue before={change.before} after={change.after} />
          </div>
        ))}
        {changes.length > 12 ? (
          <p className="text-xs text-muted-foreground">
            还有 {changes.length - 12} 个字段未展开显示
          </p>
        ) : null}
      </div>
    </details>
  )
}

type ProductLogEntry = {
  sku: string
  originalSku: string
  productName: string
  fieldChanges?: { field: string; before: unknown; after: unknown }[]
}

function recordValue(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function productEntries(value: unknown): ProductLogEntry[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (typeof item === "string" || typeof item === "number") {
      const sku = String(item).trim()
      return sku ? [{ sku, originalSku: "", productName: "" }] : []
    }
    const record = recordValue(item)
    if (!record) return []
    const sku = String(record.sku || "").trim()
    const originalSku = String(record.original_sku || "").trim()
    const productName = String(record.product_name || "").trim()
    if (!sku && !originalSku) return []
    const fieldChanges = ["supplier_name", ...NI_COST_FIELDS].flatMap((field) => {
      const change = recordValue(record[field])
      return change && !areOperationLogValuesEqual(change.before, change.after)
        ? [{ field, before: change.before, after: change.after }]
        : []
    })
    return [{ sku: sku || originalSku, originalSku, productName, fieldChanges }]
  })
}

function numberValue(value: unknown, fallback: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function ProductEntryList({
  items,
  count,
}: {
  items: ProductLogEntry[]
  count: number
}) {
  return (
    <div className="max-h-52 overflow-y-auto rounded-md border border-border bg-background">
      {items.map((entry, index) => (
        <div
          key={`${entry.sku}-${index}`}
          className="grid grid-cols-[minmax(110px,1fr)_minmax(0,1fr)] gap-3 border-b border-border/70 px-2.5 py-2 text-xs last:border-b-0"
        >
          <div className="min-w-0">
            <p
              className="truncate font-medium text-foreground"
              title={entry.sku}
            >
              {entry.sku}
            </p>
            {entry.originalSku && entry.originalSku !== entry.sku ? (
              <p
                className="mt-0.5 truncate text-muted-foreground"
                title={`原始货号：${entry.originalSku}`}
              >
                原始货号：{entry.originalSku}
              </p>
            ) : null}
          </div>
          <p
            className="min-w-0 truncate text-muted-foreground"
            title={entry.productName || "未填写品名"}
          >
            {entry.productName || "未填写品名"}
          </p>
          {entry.fieldChanges?.length ? (
            <div className="col-span-2 space-y-1">
              {entry.fieldChanges.map((change) => (
                <div key={change.field} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{getOperationLogFieldLabel(change.field)}</span>
                  <ChangeValue before={change.before} after={change.after} />
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ))}
      {items.length < count ? (
        <p className="px-2.5 py-2 text-xs text-muted-foreground">
          当前日志保存了前 {items.length} 条，共 {count} 条
        </p>
      ) : null}
    </div>
  )
}

function ProductImportDetails({ item }: { item: OperationLogItem }) {
  if (item.action !== "import" || item.entity_type !== "product_import") {
    return null
  }

  const data = recordValue(item.after_data)
  if (!data) return null

  const hasGroupedItems =
    Array.isArray(data.created_items) || Array.isArray(data.updated_items)
  const createdItems = productEntries(data.created_items)
  const updatedItems = productEntries(data.updated_items)
  const fallbackItems = hasGroupedItems ? [] : productEntries(data.skus)
  const sections = (
    hasGroupedItems
      ? [
          {
            key: "created",
            label: "新增商品",
            count: numberValue(
              data.created_item_count ?? data.created,
              createdItems.length
            ),
            items: createdItems,
            badgeClass: "bg-emerald-50 text-emerald-700 ring-emerald-200",
          },
          {
            key: "updated",
            label: "更新商品",
            count: numberValue(
              data.updated_item_count ?? data.updated,
              updatedItems.length
            ),
            items: updatedItems,
            badgeClass: "bg-amber-50 text-amber-700 ring-amber-200",
          },
        ]
      : [
          {
            key: "legacy",
            label: "导入货号",
            count: numberValue(data.sku_count, fallbackItems.length),
            items: fallbackItems,
            badgeClass: "bg-muted text-foreground ring-border",
          },
        ]
  ).filter((section) => section.count > 0 || section.items.length > 0)

  if (sections.length === 0) return null
  const total = sections.reduce((sum, section) => sum + section.count, 0)

  return (
    <details className="group/import">
      <summary className="cursor-pointer text-xs font-medium text-foreground outline-none hover:underline">
        查看导入明细（{total}）
      </summary>
      <div className="mt-2 w-[min(440px,calc(100vw-3rem))] space-y-3 border-l-2 border-border pl-3">
        {sections.map((section) => (
          <section key={section.key}>
            <div className="mb-1.5 flex items-center gap-2 text-xs">
              <span
                className={`rounded px-1.5 py-0.5 font-medium ring-1 ring-inset ${section.badgeClass}`}
              >
                {section.label}
              </span>
              <span className="text-muted-foreground">{section.count} 条</span>
            </div>
            <ProductEntryList items={section.items} count={section.count} />
          </section>
        ))}
      </div>
    </details>
  )
}

function ProductBatchDeleteDetails({ item }: { item: OperationLogItem }) {
  if (item.action !== "batch_delete" || item.entity_type !== "product") {
    return null
  }

  const data = recordValue(item.before_data)
  if (!data) return null
  const detailedItems = productEntries(data.items)
  const labelItems = detailedItems.length > 0 ? [] : productEntries(data.labels)
  const items = detailedItems.length > 0 ? detailedItems : labelItems
  const labelCount = Number.parseInt(String(item.entity_label || ""), 10)
  const count = numberValue(
    data.item_count,
    Number.isFinite(labelCount) ? labelCount : items.length
  )
  if (count === 0 && items.length === 0) return null

  return (
    <details className="group/delete">
      <summary className="cursor-pointer text-xs font-medium text-foreground outline-none hover:underline">
        查看删除明细（{count}）
      </summary>
      <div className="mt-2 w-[min(440px,calc(100vw-3rem))] border-l-2 border-rose-200 pl-3">
        <div className="mb-1.5 flex items-center gap-2 text-xs">
          <span className="rounded bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700 ring-1 ring-rose-200 ring-inset">
            移入回收站
          </span>
          <span className="text-muted-foreground">{count} 条</span>
        </div>
        <ProductEntryList items={items} count={count} />
      </div>
    </details>
  )
}

function PriceChangeTable({ rows, automatic, legacy }: { rows: Record<string, unknown>[]; automatic: boolean; legacy: boolean }) {
  const title = automatic ? "自动补价明细" : "批量改价明细"
  return (
    <div tabIndex={0} role="region" aria-label={title} className="max-h-72 overflow-auto rounded-lg border border-border bg-background focus-visible:outline-ring">
      {legacy && <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
        历史日志未完整保存明细。单据信息和可匹配的明细字段参考现存记录，缺失字段显示为「—」。
      </p>}
      <table aria-label={title} className="w-full min-w-[640px] text-left text-xs">
        <thead className="sticky top-0 bg-muted text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">单据编号</th>
            <th scope="col" className="px-3 py-2 font-medium">货号</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">数量</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">原单价</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">{automatic ? "补入单价" : "新单价"}</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">{automatic ? "补价后金额" : "改后金额"}</th>
            {automatic && <th scope="col" className="px-3 py-2 font-medium">取价来源</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row, index) => {
            const documentLabel = [row.date, row.document_type].filter(Boolean).join(" · ")
            const quantity = row.quantity == null && legacy ? "—" : formatOperationLogPrimitive(row.quantity)
            const displayedQuantity = /^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(quantity)
              ? batchPriceQuantityFormat.format(quantity as `${number}`)
              : quantity
            return (
              <tr key={row.detail_id != null ? `detail-${row.detail_id}` : `row-${index}`} className="hover:bg-muted/35">
                <th scope="row" className="px-3 py-2 text-left font-medium">
                  {formatOperationLogPrimitive(row.document_number)}
                  {documentLabel ? (
                    <p className="mt-0.5 font-normal text-muted-foreground">{documentLabel}</p>
                  ) : null}
                </th>
                <td className="px-3 py-2 font-medium">{row.product_code == null && legacy ? "—" : formatOperationLogPrimitive(row.product_code)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{displayedQuantity}</td>
                <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{legacy ? "—" : formatOperationLogPrimitive(row.old_unit_price)}</td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatOperationLogPrimitive(row.new_unit_price)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{row.new_amount == null && legacy ? "—" : formatOperationLogPrimitive(row.new_amount)}</td>
                {automatic && <td className="px-3 py-2">{row.price_source ? formatOperationLogPrimitive(row.price_source) : "—"}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function LogDetails({ item }: { item: OperationLogItem }) {
  if (item.action === "import" && item.entity_type === "product_import") {
    return <ProductImportDetails item={item} />
  }
  if (item.action === "batch_delete" && item.entity_type === "product") {
    return <ProductBatchDeleteDetails item={item} />
  }
  return <ChangeList changes={item.changed_fields} />
}

function actorName(item: OperationLogItem) {
  return item.display_name || item.username || "未知用户"
}

export function OperationLogDialog(props: OperationLogDialogProps) {
  const canUse = useFeatureAccess(LOG_PAGES[props.module])
  if (!props.open || !canUse("logs")) return null
  return <OpenOperationLogDialog key={props.module} {...props} />
}

function OpenOperationLogDialog({
  module,
  title,
  onOpenChange,
  warehouseOptions = noWarehouseOptions,
}: OperationLogDialogProps) {
  const documentFilters = module === "inventory"
  const warehouseInputId = useId()
  const [items, setItems] = useState<OperationLogItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [draft, setDraft] = useState(emptyLogFilters)
  const [filters, setFilters] = useState(emptyLogFilters)
  const [timeSort, setTimeSort] = useState<"asc" | "desc">("desc")
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [resetVersion, setResetVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [expandedPriceLogId, setExpandedPriceLogId] = useState<number | null>(
    null
  )
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const invalidDateRange = Boolean(
    draft.documentDateStart &&
    draft.documentDateEnd &&
    draft.documentDateStart > draft.documentDateEnd
  )

  useEffect(() => {
    const controller = new AbortController()
    void listOperationLogs({
      module,
      page,
      pageSize: PAGE_SIZE,
      query: filters.query || undefined,
      signal: controller.signal,
      ...(documentFilters
        ? {
            documentDateStart: filters.documentDateStart || undefined,
            documentDateEnd: filters.documentDateEnd || undefined,
            warehouses: filters.warehouses,
            timeSort,
          }
        : {}),
    })
      .then((response) => {
        if (controller.signal.aborted) return
        setItems(response.items)
        setTotal(response.total)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setItems([])
        setTotal(0)
        setError(err instanceof Error ? err.message : "操作日志加载失败")
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [module, documentFilters, page, filters, timeSort, refreshVersion])

  function prepareRequest() {
    setLoading(true)
    setError("")
  }

  function applyFilters(next: typeof emptyLogFilters) {
    prepareRequest()
    setPage(1)
    setExpandedPriceLogId(null)
    setFilters({
      ...next,
      query: next.query.trim(),
    })
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88svh] max-w-[min(96vw,1180px)] flex-col overflow-hidden p-0">
        <DialogHeader className="flex flex-row items-center justify-between gap-4 border-b border-border px-5 py-4">
          <div className="flex min-w-0 items-center gap-2">
            <History className="h-4 w-4 shrink-0 text-muted-foreground" />
            <DialogTitle className="truncate text-base">{title}</DialogTitle>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => onOpenChange(false)}
            aria-label="关闭操作日志"
            className="cursor-pointer"
          >
            <X className="h-4 w-4" />
          </Button>
        </DialogHeader>

        <form
          className="@container/log-filters shrink-0 border-b border-border px-4 py-3 sm:px-5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!invalidDateRange) applyFilters(draft)
          }}
        >
          <div
            className={
              documentFilters
                ? "grid grid-cols-1 items-start gap-x-3 gap-y-3 @min-[30rem]/log-filters:grid-cols-2 @min-[45rem]/log-filters:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] @min-[62rem]/log-filters:grid-cols-[max-content_minmax(0,1fr)_minmax(0,1fr)_auto]"
                : "flex items-center gap-2"
            }
          >
            {documentFilters && (
              <DateRangeControl
                key={resetVersion}
                label="单据日期"
                start={draft.documentDateStart}
                end={draft.documentDateEnd}
                onStartChange={(documentDateStart) =>
                  setDraft((current) => ({ ...current, documentDateStart }))
                }
                onEndChange={(documentDateEnd) =>
                  setDraft((current) => ({ ...current, documentDateEnd }))
                }
                className="col-span-full @min-[62rem]/log-filters:col-span-1"
              />
            )}
            <label className="block min-w-0 flex-1">
              {documentFilters && (
                <span className="mb-1.5 block text-xs font-medium text-muted-foreground">
                  关键词
                </span>
              )}
              <span className="relative block">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  aria-label="关键词"
                  value={draft.query}
                  onChange={(event) =>
                    setDraft({ ...draft, query: event.target.value })
                  }
                  placeholder="搜索操作内容、对象或操作人"
                  className="pl-9"
                />
              </span>
            </label>
            {documentFilters && (
              <div className="min-w-0 space-y-1.5">
                <label
                  htmlFor={warehouseInputId}
                  className="block text-xs font-medium text-muted-foreground"
                >
                  仓库
                </label>
                <SearchableMultiFilterInput
                  key={resetVersion}
                  id={warehouseInputId}
                  values={draft.warehouses}
                  options={warehouseOptions}
                  onChange={(warehouses) =>
                    setDraft((current) => ({ ...current, warehouses }))
                  }
                  onSubmit={() => {
                    if (!invalidDateRange) applyFilters(draft)
                  }}
                  placeholder="选择仓库"
                />
              </div>
            )}
            <div
              className={`flex items-center gap-2 ${documentFilters ? "col-span-full justify-end @min-[45rem]/log-filters:col-span-1 @min-[45rem]/log-filters:mt-5.5" : ""}`}
            >
              <Button
                type="submit"
                variant={documentFilters ? "default" : "outline"}
                className="h-9"
                disabled={invalidDateRange}
              >
                搜索
              </Button>
              {documentFilters && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-9"
                  onClick={() => {
                    setDraft(emptyLogFilters)
                    applyFilters(emptyLogFilters)
                    setResetVersion((version) => version + 1)
                  }}
                >
                  重置
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="icon-lg"
                onClick={() => {
                  prepareRequest()
                  setRefreshVersion((version) => version + 1)
                }}
                disabled={loading}
                aria-label="刷新操作日志"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={loading ? "size-4 animate-spin" : "size-4"}
                />
              </Button>
            </div>
          </div>
          {invalidDateRange && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              单据开始日期不能晚于结束日期
            </p>
          )}
        </form>

        <div className="min-h-0 flex-1 overflow-auto" aria-busy={loading}>
          <table className="w-full min-w-[900px] table-fixed text-sm">
            <colgroup>
              <col className="w-[120px]" />
              <col className="w-[112px]" />
              <col className="w-[132px]" />
              <col className="w-[170px]" />
              <col />
              <col className="w-[240px]" />
            </colgroup>
            <thead className="sticky top-0 z-10 border-b border-border bg-muted text-xs text-muted-foreground">
              <tr>
                <th
                  className="px-4 py-3 text-left font-medium"
                  aria-sort={documentFilters ? (timeSort === "asc" ? "ascending" : "descending") : undefined}
                >
                  {documentFilters ? (
                    <SortableColumnLabel
                      label="时间"
                      accessibleLabel="操作时间"
                      mode="toggle"
                      sortRule={{ direction: timeSort, index: 1, total: 1 }}
                      onClick={() => {
                        prepareRequest()
                        setPage(1)
                        setExpandedPriceLogId(null)
                        setTimeSort((direction) => direction === "asc" ? "desc" : "asc")
                      }}
                    />
                  ) : "时间"}
                </th>
                <th className="px-4 py-3 text-left font-medium">操作人</th>
                <th className="px-4 py-3 text-left font-medium whitespace-nowrap">
                  动作
                </th>
                <th className="px-4 py-3 text-left font-medium">对象</th>
                <th className="px-4 py-3 text-left font-medium">修改内容</th>
                <th className="px-4 py-3 text-left font-medium">详情</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading && items.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-12 text-center text-muted-foreground"
                  >
                    正在加载操作日志...
                  </td>
                </tr>
              ) : null}
              {!loading && error ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-12 text-center text-destructive"
                  >
                    {error}
                  </td>
                </tr>
              ) : null}
              {!loading && !error && items.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-12 text-center text-muted-foreground"
                  >
                    暂无操作日志
                  </td>
                </tr>
              ) : null}
              {items.map((item) => {
                const isBatchPriceChange = item.module === "inventory" && item.action === "batch_update_costs"
                const isAutoPriceChange = item.module === "inventory" && item.action === "auto_fill_purchase_cost"
                const data = isBatchPriceChange || isAutoPriceChange ? recordValue(item.after_data) : null
                const priceResult = isBatchPriceChange ? recordValue(data?.result) : null
                const savedRows = isAutoPriceChange ? data?.details : priceResult?.items
                const priceRows = Array.isArray(savedRows) ? savedRows.filter(isOperationLogRecord) : []
                const priceLogExpanded = expandedPriceLogId === item.id && priceRows.length > 0
                return (
                  <Fragment key={item.id}>
                    <tr className="align-top hover:bg-muted/35">
                      <td className="px-4 py-3 text-xs leading-5 whitespace-pre-line text-muted-foreground">
                        {formatDateTime(item.created_at)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <p className="truncate font-medium" title={actorName(item)}>
                          {actorName(item)}
                        </p>
                        {item.department_name ? (
                          <p
                            className="mt-0.5 truncate text-xs text-muted-foreground"
                            title={item.department_name}
                          >
                            {item.department_name}
                          </p>
                        ) : null}
                      </td>
                      <td className="overflow-hidden px-4 py-3 whitespace-nowrap">
                        <span
                          className="inline-block max-w-full overflow-hidden rounded-md border border-border bg-background px-2 py-1 align-top text-xs text-ellipsis whitespace-nowrap"
                          title={ACTION_LABELS[item.action] || item.action}
                        >
                          {ACTION_LABELS[item.action] || item.action}
                        </span>
                      </td>
                      <td className="min-w-0 overflow-hidden px-4 py-3">
                        <p
                          className="truncate font-medium"
                          title={item.entity_label || "-"}
                        >
                          {item.entity_label || "-"}
                        </p>
                      </td>
                      <td className="px-4 py-3 leading-6">
                        <p className="[overflow-wrap:anywhere]">{formatOperationLogSummary(item.summary, item.changed_fields)}</p>
                      </td>
                      <td className="px-4 py-3 [overflow-wrap:anywhere]">
                        {priceRows.length > 0 ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-expanded={priceLogExpanded}
                            aria-controls={`batch-price-log-${item.id}`}
                            onClick={() => setExpandedPriceLogId(priceLogExpanded ? null : item.id)}
                            className="group/price"
                          >
                            {isAutoPriceChange ? "查看补价明细" : "查看改价明细"}（{priceRows.length}）
                            <ChevronDown aria-hidden="true" className="transition-transform group-aria-expanded/price:rotate-180" />
                          </Button>
                        ) : isBatchPriceChange || isAutoPriceChange ? (
                          <span className="text-xs text-muted-foreground">
                            {priceResult?.updated_details === 0 ? "没有更新明细" : isAutoPriceChange ? "该日志未保存补价明细" : "该日志未保存改价明细"}
                          </span>
                        ) : (
                          <LogDetails item={item} />
                        )}
                      </td>
                    </tr>
                    {priceRows.length > 0 ? (
                      <tr id={`batch-price-log-${item.id}`} hidden={!priceLogExpanded}>
                        <td colSpan={6} className="bg-muted/25 px-4 py-3">
                          {priceLogExpanded ? <PriceChangeTable rows={priceRows} automatic={isAutoPriceChange} legacy={data?.legacy_details === true} /> : null}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-border px-5 py-3 text-sm text-muted-foreground">
          <span>共 {total} 条</span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                prepareRequest()
                setPage((current) => Math.max(1, current - 1))
              }}
              disabled={page <= 1 || loading}
              className="cursor-pointer disabled:cursor-not-allowed"
            >
              上一页
            </Button>
            <span className="min-w-20 text-center">
              第 {page} / {totalPages} 页
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                prepareRequest()
                setPage((current) => Math.min(totalPages, current + 1))
              }}
              disabled={page >= totalPages || loading}
              className="cursor-pointer disabled:cursor-not-allowed"
            >
              下一页
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
