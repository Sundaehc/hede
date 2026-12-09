import { Check, CircleAlert, CircleHelp, CircleMinus, Copy, Edit, Eye, FileCheck2, RefreshCw, Sparkles, Trash2 } from "lucide-react"
import { useState } from "react"
import type { ProductListItem } from "@/lib/types"
import { getProductFieldGroups, getProductFieldLabel, getProductFieldValue, isProductCostField } from "@/lib/fields"
import { cn } from "@/lib/utils"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination"
import { Select } from "@/components/ui/select"

type ProductTableProps = {
  items: ProductListItem[]
  total: number
  page: number
  pageSize: number
  pageSizes: number[]
  isLoading: boolean
  error: string | null
  selectable?: boolean
  showCost?: boolean
  selectedKeys: Set<string>
  selectionDisabled?: boolean
  isSelectingAll?: boolean
  isAllMatchingSelected?: boolean
  onSelectAllMatching?: () => void
  onToggleSelect: (item: ProductListItem) => void
  onToggleSelectAll: () => void
  onBatchDelete?: () => void
  onView?: (item: ProductListItem) => void
  onViewQuality?: (item: ProductListItem) => void
  onCopywriting?: (item: ProductListItem) => void
  onEdit?: (item: ProductListItem) => void
  onDelete?: (item: ProductListItem) => void
  onPreviewImage?: (item: ProductListItem) => void
  onPageChange: (page: number) => void
  onPageSizeChange: (size: number) => void
  onClearSelection?: () => void
}

function getTotalPages(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(total / pageSize))
}

const QUALITY_REPORT_STATUS = {
  available: {
    label: "有质检报告",
    Icon: FileCheck2,
    className: "border-emerald-700/20 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300",
  },
  unavailable: {
    label: "原件缺失",
    Icon: CircleAlert,
    className: "border-amber-700/25 bg-amber-50 text-amber-800 dark:bg-amber-950/35 dark:text-amber-300",
  },
  needs_review: {
    label: "待核对",
    Icon: CircleAlert,
    className: "border-amber-700/25 bg-amber-50 text-amber-800 dark:bg-amber-950/35 dark:text-amber-300",
  },
  none: {
    label: "无质检报告",
    Icon: CircleMinus,
    className: "border-border bg-muted/45 text-muted-foreground",
  },
  unlinked: {
    label: "未关联货号",
    Icon: CircleHelp,
    className: "border-border bg-muted/45 text-muted-foreground",
  },
  unknown: {
    label: "状态未知",
    Icon: CircleHelp,
    className: "border-border bg-muted/45 text-muted-foreground",
  },
} as const

function buildPageRange(current: number, total: number): (number | "ellipsis")[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1)
  }

  const pages: (number | "ellipsis")[] = [1]

  if (current > 3) {
    pages.push("ellipsis")
  }

  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)

  for (let i = start; i <= end; i++) {
    pages.push(i)
  }

  if (current < total - 2) {
    pages.push("ellipsis")
  }

  pages.push(total)
  return pages
}

function ProductImage({ item, onPreviewImage }: { item: ProductListItem; onPreviewImage?: (item: ProductListItem) => void }) {
  const src = item.image_url ? `/api${item.image_url}` : null
  const alt = item.sku || item.original_sku || "商品图片"

  if (!src) {
    return (
      <div className="flex h-32 w-32 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-xs text-muted-foreground">
        暂无图片
      </div>
    )
  }

  if (!onPreviewImage) {
    return (
      <img
        src={src}
        alt={alt}
        className="h-32 w-32 shrink-0 object-contain"
        loading="lazy"
      />
    )
  }

  return (
    <button
      type="button"
      className="inline-flex h-32 w-32 shrink-0 cursor-zoom-in items-center justify-center rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      onClick={(event) => {
        event.stopPropagation()
        onPreviewImage?.(item)
      }}
      aria-label={`查看原图 ${alt}`}
    >
      <img
        src={src}
        alt={alt}
        className="h-32 w-32 object-contain"
        loading="lazy"
      />
    </button>
  )
}

async function copyProductCode(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value)
    return
  }

  const textarea = document.createElement("textarea")
  textarea.value = value
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.opacity = "0"
  document.body.appendChild(textarea)
  textarea.select()
  document.execCommand("copy")
  textarea.remove()
}

function ProductCard({ item, selectable, showCost = true, selectedKeys, selectionDisabled, onToggleSelect, onView, onViewQuality, onCopywriting, onEdit, onDelete, onPreviewImage }: {
  item: ProductListItem
  selectable?: boolean
  showCost?: boolean
  selectedKeys: Set<string>
  selectionDisabled?: boolean
  onToggleSelect: (item: ProductListItem) => void
  onView?: (item: ProductListItem) => void
  onViewQuality?: (item: ProductListItem) => void
  onCopywriting?: (item: ProductListItem) => void
  onEdit?: (item: ProductListItem) => void
  onDelete?: (item: ProductListItem) => void
  onPreviewImage?: (item: ProductListItem) => void
}) {
  const checked = selectedKeys.has(`${item.brand}:${item.id}`)
  const [copiedCode, setCopiedCode] = useState<string | null>(null)
  const qualityStatus = item.quality_report_status
    ? QUALITY_REPORT_STATUS[item.quality_report_status]
    : null
  const handleCopyCode = async (event: React.MouseEvent<HTMLButtonElement>, value: string) => {
    event.stopPropagation()
    if (!value) return
    try {
      await copyProductCode(value)
      setCopiedCode(value)
      window.setTimeout(() => {
        setCopiedCode((current) => current === value ? null : current)
      }, 1600)
    } catch {
      setCopiedCode(null)
    }
  }
  const smileyExtraFields = item.brand === "smiley"
    ? [
        { label: "工厂代码", value: item.factory_code },
        { label: "商品条码", value: item.barcode },
        { label: "配件", value: item.accessories },
      ].filter((field) => field.value !== null && field.value !== undefined && field.value !== "")
    : []

  return (
    <div
      className="surface-panel flex items-center gap-4 p-4 transition-shadow hover:shadow-md"
      role="group"
      aria-label={`商品信息 ${item.sku || item.original_sku || item.id}`}
    >
      {selectable ? (
        <input
          type="checkbox"
          checked={checked}
          disabled={selectionDisabled}
          onClick={(event) => event.stopPropagation()}
          onChange={() => onToggleSelect(item)}
          aria-label={`选择商品 ${item.sku || item.original_sku || item.id}`}
          className="h-4 w-4 shrink-0 cursor-pointer rounded border border-input accent-primary"
        />
      ) : null}
      <ProductImage item={item} onPreviewImage={onPreviewImage} />
      <div className="flex min-w-0 flex-1 cursor-text flex-col gap-2 select-text">
        {/* Header: SKU + actions */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <button
              type="button"
              className="group inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded text-left text-sm font-semibold hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={(event) => handleCopyCode(event, item.sku || item.original_sku || "")}
              title="复制货号"
              aria-label={`复制货号 ${item.sku || item.original_sku || ""}`}
              data-testid={`card-title-${item.id}`}
            >
              <span className="truncate">{item.sku || "-"}</span>
              {copiedCode === (item.sku || item.original_sku || "") ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
              )}
            </button>
            {item.original_sku ? (
              <button
                type="button"
                className="group mt-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded text-left text-xs text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={(event) => handleCopyCode(event, item.original_sku || "")}
                title="复制原始货号"
                aria-label={`复制原始货号 ${item.original_sku}`}
              >
                <span className="truncate">原始货号: {item.original_sku}</span>
                {copiedCode === item.original_sku ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
                )}
              </button>
            ) : null}
          </div>
          {(onView || onViewQuality || onCopywriting || onEdit || onDelete) ? (
            <div className="flex flex-wrap justify-end gap-2">
              {onViewQuality ? (
                <Button type="button" variant="outline" size="sm" onClick={(event) => {
                  event.stopPropagation()
                  onViewQuality(item)
                }} className="cursor-pointer">
                  <FileCheck2 className="h-3.5 w-3.5" />
                  质检报告
                </Button>
              ) : null}
              {onView ? (
                <Button type="button" variant="outline" size="sm" onClick={(event) => {
                  event.stopPropagation()
                  onView(item)
                }} className="cursor-pointer">
                  <Eye className="h-3.5 w-3.5" />
                  查看详情
                </Button>
              ) : null}
              {onCopywriting ? (
                <Button type="button" variant="outline" size="sm" onClick={(event) => {
                  event.stopPropagation()
                  onCopywriting(item)
                }} className="cursor-pointer">
                  <Sparkles className="h-3.5 w-3.5" />
                  生图提示词
                </Button>
              ) : null}
              {onEdit ? (
                <Button type="button" variant="outline" size="sm" onClick={(event) => {
                  event.stopPropagation()
                  onEdit(item)
                }} className="cursor-pointer">
                  <Edit className="h-3.5 w-3.5" />
                  编辑
                </Button>
              ) : null}
              {onDelete ? (
                <Button type="button" variant="outline" size="sm" className="text-destructive hover:text-destructive cursor-pointer" onClick={(event) => {
                  event.stopPropagation()
                  onDelete(item)
                }} >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Key info row */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {item.season_category ? <span><span className="text-muted-foreground">季节:</span> {item.season_category}</span> : null}
          {item.year ? <span><span className="text-muted-foreground">年份:</span> {item.year}</span> : null}
          {item.color ? <span><span className="text-muted-foreground">颜色:</span> {item.color}</span> : null}
          {item.size_range ? <span><span className="text-muted-foreground">尺码段:</span> {item.size_range}</span> : null}
          {qualityStatus ? (
            <span className={cn("inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] leading-4 font-medium", qualityStatus.className)}>
              <qualityStatus.Icon className="size-3.5 shrink-0" aria-hidden="true" />
              {qualityStatus.label}
            </span>
          ) : null}
        </div>

        {smileyExtraFields.length > 0 ? (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {smileyExtraFields.map((field) => (
              <span key={field.label}>
                <span className="text-muted-foreground">{field.label}:</span> {field.value}
              </span>
            ))}
          </div>
        ) : null}

        {/* Grouped fields */}
        <div className="space-y-2 border-t border-border pt-2">
          {getProductFieldGroups(item.brand).map((group) => {
            const visibleFields = group.fields.filter((field) => {
              if (!showCost && isProductCostField(field)) return false
              if (field === "sku" || field === "original_sku") return false
              if (field === "season_category" || field === "year" || field === "color" || field === "size_range") return false
              const value = item[field as keyof ProductListItem]
              return group.label === "物价信息" || (value !== null && value !== undefined && value !== "")
            })
            if (visibleFields.length === 0) return null
            return (
              <div key={group.label}>
                <p className="mb-1 text-[11px] font-medium text-muted-foreground/70">{group.label}</p>
                <div className={cn("grid gap-x-6 gap-y-0.5 text-xs sm:grid-cols-2", group.label !== "物价信息" && "lg:grid-cols-3")}>
                  {visibleFields.map((field) => {
                    const value = getProductFieldValue(item, field)
                    return (
                      <div key={field} className="flex gap-1">
                        <span className="shrink-0 text-muted-foreground">{getProductFieldLabel(field, item.brand)}:</span>
                        <span className="truncate">{value === null || value === undefined || value === "" ? "—" : String(value)}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export function ProductTable({
  items,
  total,
  page,
  pageSize,
  pageSizes,
  isLoading,
  error,
  selectable,
  showCost = true,
  selectedKeys,
  selectionDisabled = false,
  isSelectingAll = false,
  isAllMatchingSelected = false,
  onSelectAllMatching,
  onToggleSelect,
  onToggleSelectAll,
  onBatchDelete,
  onView,
  onViewQuality,
  onCopywriting,
  onEdit,
  onDelete,
  onPreviewImage,
  onPageChange,
  onPageSizeChange,
  onClearSelection,
}: ProductTableProps) {
  const totalPages = getTotalPages(total, pageSize)
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1
  const end = total === 0 ? 0 : Math.min(page * pageSize, total)
  const allSelected = items.length > 0 && items.every((item) => selectedKeys.has(`${item.brand}:${item.id}`))
  const someSelected = items.some((item) => selectedKeys.has(`${item.brand}:${item.id}`))

  if (error) {
    return (
      <Alert className="border-destructive/30 bg-destructive/5">
        <AlertTitle>加载失败</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }

  if (isLoading && items.length === 0) {
    return (
      <div className="surface-panel flex items-center justify-center p-12 text-sm text-muted-foreground">
        <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
        正在加载商品数据...
      </div>
    )
  }

  const pageRange = buildPageRange(page, totalPages)

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          {selectable ? (
            <input
              type="checkbox"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = !allSelected && someSelected
              }}
              onChange={onToggleSelectAll}
              disabled={selectionDisabled || items.length === 0}
              aria-label="选择当前页全部商品"
              className="h-4 w-4 cursor-pointer rounded border border-input accent-primary"
            />
          ) : null}
          <p>
            共 {total} 条，当前显示 {start}-{end}
            {isLoading && items.length > 0 ? <span className="ml-2">加载中...</span> : null}
            {selectedKeys.size > 0 ? <span className="ml-2 text-foreground">已选 {selectedKeys.size} 项{isAllMatchingSelected ? "（全部筛选结果）" : ""}</span> : null}
          </p>
          {selectable && onSelectAllMatching ? (
            <Button type="button" variant="outline" size="sm" onClick={onSelectAllMatching} disabled={selectionDisabled || total === 0 || isAllMatchingSelected} className="h-7 px-2 text-xs">
              {isSelectingAll ? "正在全选..." : "全选筛选结果"}
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span>每页</span>
          <Select
            value={String(pageSize)}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="w-25"
            aria-label="每页条数"
          >
            {pageSizes.map((size) => (
              <option key={size} value={String(size)}>{size} 条</option>
            ))}
          </Select>
        </div>
      </div>

      {selectedKeys.size > 0 ? (
        <div className="sticky top-[calc(var(--page-tabs-height,0px)+0.5rem)] z-20 flex flex-col gap-3 rounded-lg border border-border bg-background/95 p-3 shadow-sm backdrop-blur sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-foreground">已选 {selectedKeys.size} 个商品</p>
            <p className="text-xs text-muted-foreground">翻页及调整每页条数保留选择；切换品牌、年份或重新搜索会清空选择。</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {onClearSelection ? (
              <Button type="button" variant="outline" size="sm" onClick={onClearSelection} disabled={selectionDisabled && !isSelectingAll} className="cursor-pointer">
                清空选择
              </Button>
            ) : null}
            {onBatchDelete ? (
              <Button type="button" variant="destructive" size="sm" className="cursor-pointer" onClick={onBatchDelete} disabled={selectionDisabled}>
                <Trash2 className="h-3.5 w-3.5" />
                批量删除
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="space-y-3">
        {items.length === 0 ? (
          <div className="surface-panel flex items-center justify-center p-12 text-center text-sm text-muted-foreground">
            暂无商品数据
          </div>
        ) : (
          items.map((item) => (
            <ProductCard
              key={`${item.brand}-${item.id}`}
              item={item}
              selectable={selectable}
              showCost={showCost}
              selectedKeys={selectedKeys}
              selectionDisabled={selectionDisabled}
              onToggleSelect={onToggleSelect}
              onView={onView}
              onViewQuality={onViewQuality}
              onCopywriting={onCopywriting}
              onEdit={onEdit}
              onDelete={onDelete}
              onPreviewImage={onPreviewImage}
            />
          ))
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-3">
          <Pagination className="mx-0 w-auto">
            <PaginationContent>
              <PaginationItem>
                <PaginationPrevious
                  text="上一页"
                  onClick={() => onPageChange(page - 1)}
                  className={page <= 1 ? "pointer-events-none opacity-50" : "cursor-pointer"}
                />
              </PaginationItem>
              {pageRange.map((p, i) =>
                p === "ellipsis" ? (
                  <PaginationItem key={`ellipsis-${i}`}>
                    <PaginationEllipsis />
                  </PaginationItem>
                ) : (
                  <PaginationItem key={p}>
                    <PaginationLink
                      isActive={p === page}
                      onClick={() => p !== page && onPageChange(p)}
                      className={p === page ? "cursor-default" : "cursor-pointer"}
                    >
                      {p}
                    </PaginationLink>
                  </PaginationItem>
                ),
              )}
              <PaginationItem>
                <PaginationNext
                  text="下一页"
                  onClick={() => onPageChange(page + 1)}
                  className={page >= totalPages ? "pointer-events-none opacity-50" : "cursor-pointer"}
                />
              </PaginationItem>
            </PaginationContent>
          </Pagination>
          <div className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground whitespace-nowrap">
            <span>跳至</span>
            <input
              type="number"
              min={1}
              max={totalPages}
              className="h-8 w-20 rounded-md border border-input bg-background px-2 text-center text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
              aria-label="跳转页码"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const target = parseInt((e.target as HTMLInputElement).value, 10)
                  if (target >= 1 && target <= totalPages) {
                    onPageChange(target)
                  }
                }
              }}
            />
            <span>页</span>
          </div>
        </div>
      )}
    </div>
  )
}
