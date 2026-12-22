"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import {
  Archive,
  ArrowRight,
  Boxes,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Database,
  PackageSearch,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  Truck,
} from "lucide-react"
import { canViewBrand } from "@/lib/access-groups"
import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { getReplenishment, getStockAlertOptions } from "@/lib/api"
import { subscribeBusinessDataChanges } from "@/lib/business-data-sync"
import { useSessionQueryState } from "@/lib/session-query-state"
import {
  STOCK_FACT_RESOURCES,
  STOCK_SOURCE_RESOURCES,
  useStockModuleOptions,
  useStockModuleQuery,
} from "@/lib/stock-module-query"
import type {
  BrandRuleValues,
  ReplenishmentFilters,
  ReplenishmentItem,
  SupplierReplenishmentSummary,
} from "@/lib/stock-replenishment"
import { cn } from "@/lib/utils"
import { ReplenishmentRuleDialog } from "./replenishment-rule-dialog"
import { ReplenishmentSupplierPicker } from "./replenishment-supplier-picker"
import { StockListState, StockStatusCard } from "./workspace-ui"
import { StockProductPhoto } from "./stock-product-photo"
import { StockPortfolioDetail } from "./stock-portfolio-panel"
import { BrandCells, BrandRules, SizeAllocation } from "./brand-rules"

const DEFAULT_FILTERS: ReplenishmentFilters = {
  brand: "cbanner_mens",
  supplier: "",
  query: "",
  window_days: 30,
  deduct_transit: false,
  status: "suggested",
  page: 1,
}
const formatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 })
const number = (value: string | number) => formatter.format(Number(value))
const filterField =
  "flex min-w-0 flex-col gap-2 text-xs leading-4 text-muted-foreground focus-within:text-foreground [&>span]:font-medium"

const smileyColumns = [
  "商品 / 供应商",
  "可售现货 / 采购在途",
  "近 180 / 365 天净销",
  "商品分级",
  "补单依据",
  "建议补单",
  "建议配码（双）",
]

function SmileyRules({ values }: { values: BrandRuleValues }) {
  const ratios = values.ratios as number[]
  return (
    <section
      aria-label="笑脸补单规则"
      className="rounded-2xl border bg-card/75 px-5 py-4 text-xs leading-5"
    >
      <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-sm font-semibold">笑脸商品分级与补单规则</h2>
        <p className="text-muted-foreground">
          每款只归一档。切货优先于滞销，爆款优先于动销。库存按可售现货计算，不含采购在途。
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          [
            "切货",
            `近 365 天净销 ≤ ${values.slow_sales} 且库存＞${values.clear_stock}`,
            "不补单",
          ],
          ["滞销", `近 365 天净销 ≤ ${values.slow_sales}`, "不补单"],
          [
            "动销",
            `近 180 天净销 ≥ ${values.active_sales}`,
            `现货总数＜${values.active_target} 或任一配码现货＜${values.low_size} 时补单`,
          ],
          [
            "爆款",
            `近 180 天净销 ≥ ${values.hot_sales}`,
            `现货总数＜${values.hot_target} 时补单`,
          ],
        ].map(([grade, condition, action]) => (
          <div key={grade}>
            <strong className="mr-2 text-sm">{grade}</strong>
            {condition}
            <p className="mt-1 text-muted-foreground">{action}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 border-t pt-3 text-muted-foreground">
        <strong className="mr-3 font-medium text-foreground">目标配比</strong>
        {ratios.map((ratio, i) => `${35 + i} 码 ${ratio}%`).join(" · ")}
        <span className="mt-1 block">
          动销按 {values.active_target} 双、爆款按 {values.hot_target}{" "}
          双分码，分别扣除同码现货和采购在途，只补有缺口的尺码。
        </span>
      </p>
    </section>
  )
}

function SmileyCells({
  item,
  open,
}: {
  item: ReplenishmentItem
  open?: () => void
}) {
  const pending = item.pending_reasons.length > 0
  return (
    <>
      <td className="p-3 text-right tabular-nums">
        <p>{item.sales_180 == null ? "—" : number(item.sales_180)}</p>
        <p className="mt-1 text-muted-foreground">
          {item.sales_365 == null ? "—" : number(item.sales_365)}
        </p>
      </td>
      <td className="p-3">
        <span
          className={cn(
            "inline-block rounded-md bg-muted px-2 py-1 font-medium",
            item.grade === "爆款" &&
              "bg-orange-500/10 text-orange-800 dark:text-orange-300",
            item.grade === "动销" &&
              "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
          )}
        >
          {item.grade ?? "待核对"}
        </span>
      </td>
      <td
        className={cn(
          "p-3 leading-5",
          pending && "text-amber-800 dark:text-amber-300"
        )}
      >
        {item.blocked_reason || item.replenishment_reason}
      </td>
      <td className="p-3 text-right tabular-nums">
        <strong className="text-base">
          {item.suggested_quantity == null
            ? "—"
            : `${number(item.suggested_quantity)} 双`}
        </strong>
        {!!item.target_quantity && !item.blocked_reason && (
          <p className="mt-1 text-muted-foreground">
            目标 {item.target_quantity} 双
          </p>
        )}
        {open && (
          <button
            type="button"
            className="mt-1 block w-full text-right text-primary hover:underline"
            onClick={open}
          >
            复核与配码
          </button>
        )}
      </td>
      <td className="p-3">
        <SizeAllocation item={item} brand="smiley" />
        {item.size_details.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer font-medium text-primary">
              查看 {item.size_details.length} 个尺码
            </summary>
            <table className="mt-2 w-full text-right leading-6 tabular-nums">
              <thead className="text-muted-foreground">
                <tr>
                  {["尺码", "配比", "目标", "现货", "在途", "建议补"].map(
                    (label) => (
                      <th key={label} className="font-normal">
                        {label}
                      </th>
                    )
                  )}
                </tr>
              </thead>
              <tbody className="divide-y">
                {item.size_details.map((size) => (
                  <tr key={size.name}>
                    <td>{size.name}</td>
                    <td>{size.ratio}%</td>
                    <td>{size.target_quantity ?? "—"}</td>
                    <td
                      className={cn(
                        size.at_risk &&
                          "font-semibold text-amber-700 dark:text-amber-300"
                      )}
                    >
                      {size.available_quantity}
                    </td>
                    <td>{size.purchase_in_transit}</td>
                    <td
                      className={cn(
                        size.suggested_quantity > 0 &&
                          "font-semibold text-primary"
                      )}
                    >
                      {size.suggested_quantity}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </td>
    </>
  )
}

function MinimumLabel({ summary }: { summary: SupplierReplenishmentSummary }) {
  if (summary.min_order_qty === null)
    return <span className="text-muted-foreground">未设置起订量</span>
  return (
    <span
      className={
        summary.meets_moq
          ? "text-emerald-700 dark:text-emerald-300"
          : "text-amber-800 dark:text-amber-300"
      }
    >
      {summary.meets_moq
        ? "已达起订量"
        : `未达起订量，还差 ${number(summary.moq_gap ?? 0)} 双`}
    </span>
  )
}

export function ReplenishmentPage() {
  const { hasPermission, user } = useAuth()
  const canViewDetail = canUseFeature(
    user,
    "/stock-alerts/overview",
    "detail",
    true
  )
  const options = useStockModuleOptions(getStockAlertOptions)
  const visible = (code: string) => canViewBrand(user, "/stock-alerts/replenishment", code)
  const brands = (options.data?.brands ?? []).filter(b => visible(b.value))
  const [storedFilters, setFilters] = useSessionQueryState<ReplenishmentFilters>(
    "stock-alerts:replenishment:filters",
    DEFAULT_FILTERS
  )
  const filters = visible(storedFilters.brand) ? storedFilters : { ...DEFAULT_FILTERS, brand: brands[0]?.value ?? "" }
  const [storedDraft, setDraft] = useState(filters)
  const draft = visible(storedDraft.brand) ? storedDraft : filters
  const smiley = filters.brand === "smiley"
  const canManageSupplier =
    !smiley &&
    canUseFeature(
      user,
      "/stock-alerts/replenishment",
      "rules",
      hasPermission("product.manage")
    )
  const optionsError = Boolean(options.error)
  const [revision, setRevision] = useState(0)
  const [editingSupplier, setEditingSupplier] = useState<string | null>(null)
  const [rulePickerOpen, setRulePickerOpen] = useState(false)
  const [portfolioItem, setPortfolioItem] = useState<number | null>(null)
  const bypassCache = useRef(false)
  const { data, error, loading, refreshing } = useStockModuleQuery({
    group: "replenishment",
    previousDataKey: filters.brand,
    enabled: Boolean(filters.brand),
    queryKey: JSON.stringify(filters),
    revision,
    resources: STOCK_FACT_RESOURCES,
    factResources: STOCK_SOURCE_RESOURCES,
    load: (signal, refreshFacts) => {
      const refresh = bypassCache.current || refreshFacts
      bypassCache.current = false
      return getReplenishment(filters, { signal, refresh })
    },
  })
  const branded = Boolean(data?.brand_grades?.length)
  const brandGrades =
    draft.brand === filters.brand ? data?.brand_grades : undefined
  const canManage = canManageSupplier && !branded
  const brandLabel =
    brands.find(({ value }) => value === filters.brand)?.label ?? filters.brand
  const page = data?.page ?? filters.page
  const pages = Math.max(
    1,
    Math.ceil((data?.total ?? 0) / (data?.page_size ?? 25))
  )

  useEffect(
    () =>
      subscribeBusinessDataChanges((resources) => {
        if (resources.some((resource) => resource !== "stock-alert-tasks")) {
          bypassCache.current = !resources.every(
            (resource) => resource === "stock-alert-rules"
          )
          setRevision((value) => value + 1)
        }
      }),
    []
  )

  const metric = (value: number) =>
    loading || !data?.ready ? "—" : number(value)
  const edit = (supplier: string) => {
    if (canManage && supplier) setEditingSupplier(supplier)
  }
  const openRules = () => {
    if (!canManage) return
    if (filters.supplier) edit(filters.supplier)
    else setRulePickerOpen(true)
  }
  const refresh = () => {
    bypassCache.current = true
    setRevision((value) => value + 1)
  }
  const resetSearch = () => {
    const next = { ...filters, supplier: "", query: "", page: 1 }
    setDraft(next)
    setFilters(next)
  }
  const resetFilters = () => {
    const next = { ...DEFAULT_FILTERS, brand: filters.brand }
    setDraft(next)
    setFilters(next)
  }
  const hasRows = Boolean(data?.items.length)
  if (!filters.brand) return <div className="app-content"><p role="status" className="surface-panel p-8 text-sm text-muted-foreground">{optionsError ? "品牌加载失败" : options.data ? "此页面没有可见品牌，请联系管理员。" : "加载品牌中…"}</p></div>
  const hasSearch = Boolean(filters.supplier || filters.query)

  return (
    <div className="mx-auto max-w-[1600px] space-y-4 p-4 sm:space-y-5 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Archive className="size-3.5" aria-hidden="true" />存 / 补货计划
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">补货建议</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {branded || smiley
              ? "清单按品牌规则预配各码。点击「复核与配码」，按采购审核量重新分配、调整并复制。"
              : "估算现有库存可售天数与尺码缺口，按供应商合计核对起订量。"}
          </p>
        </div>
        <div className="flex gap-2">
          {(smiley || branded) && (
            <Button asChild size="lg" variant="outline">
              <Link
                href={{
                  pathname: "/stock-alerts/brand-rules",
                  query: { brand: filters.brand },
                }}
              >
                <Settings2 />
                规则管理
              </Link>
            </Button>
          )}
          <Button
            variant="outline"
            className="h-9 bg-card/70"
            disabled={refreshing}
            onClick={refresh}
          >
            <RefreshCw
              className={cn(
                "size-4",
                refreshing && "animate-spin motion-reduce:animate-none"
              )}
              aria-hidden="true"
            />
            刷新
          </Button>
        </div>
      </header>

      <div
        className="grid grid-cols-2 gap-3 xl:grid-cols-4"
        aria-label="补货状态筛选"
      >
        {(
          [
            [
              "suggested",
              branded ? "有试算缺口" : "需要补货",
              branded ? "部分商品仍需核实参数" : "已满足计算条件的补货商品",
              Truck,
            ],
            [
              "pending",
              "数据或规则待完善",
              smiley
                ? "核对日销覆盖、档案与分码库存"
                : "核对商品资料、交期与尺码配比",
              SlidersHorizontal,
            ],
            ["all", "全部相关商品", "查看当前筛选范围内的商品", Boxes],
          ] as const
        ).map(([status, label, description, icon]) => (
          <StockStatusCard
            key={status}
            label={label}
            description={description}
            icon={icon}
            value={metric(data?.counts[status] ?? 0)}
            active={filters.status === status}
            tone="warning"
            onClick={() =>
              setFilters((current) => ({ ...current, status, page: 1 }))
            }
          >
            {status === "pending" && canManage && (
              <button
                type="button"
                onClick={openRules}
                className="flex min-h-9 items-center justify-between gap-2 border-t border-border/60 px-4 py-2 text-xs font-medium text-primary outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5"
              >
                去完善规则
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </StockStatusCard>
        ))}
        <div className="flex flex-col rounded-2xl border border-primary/15 bg-primary/[0.06] p-4 shadow-xs backdrop-blur-xl sm:px-5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground sm:text-sm">
            <p>{branded ? "整款试算合计" : "建议补货合计"}</p>
            <ClipboardList className="size-4 shrink-0" aria-hidden="true" />
          </div>
          <p className="mt-3 text-3xl leading-none font-semibold tracking-tight tabular-nums">
            {metric(data?.suggested_quantity ?? 0)}
            <span className="ml-1 text-xs font-normal text-muted-foreground">
              双
            </span>
          </p>
          <p className="mt-2.5 text-xs leading-5 text-muted-foreground">
            {branded
              ? "含待核实商品，不代表采购审批量"
              : "当前供应商及搜索范围的有效建议"}
          </p>
        </div>
      </div>

      {smiley && data?.brand_rules && <SmileyRules values={data.brand_rules} />}
      {branded && data?.brand_rules && (
        <BrandRules
          brand={filters.brand}
          label={brandLabel}
          values={data.brand_rules}
        />
      )}
      {canManage && (
        <section
          aria-label="供应商规则设置"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-500/20 bg-amber-500/[0.04] p-4 backdrop-blur-xl sm:px-5"
        >
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/20 bg-card/75 text-amber-700 dark:text-amber-400">
              <Settings2 className="size-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">供应商规则设置</h2>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                补货前先填写供应商交期、合计起订量及尺码配比。规则按品牌和供应商分别保存。
              </p>
            </div>
          </div>
          <Button className="h-9 w-full sm:w-auto" onClick={openRules}>
            <Settings2 className="size-4" aria-hidden="true" />
            设置供应商规则
            <ArrowRight className="size-4" aria-hidden="true" />
          </Button>
        </section>
      )}

      <form
        className="@container space-y-4 rounded-2xl border border-border/80 bg-card/75 p-4 shadow-xs backdrop-blur-xl"
        onSubmit={(event) => {
          event.preventDefault()
          setFilters({
            ...draft,
            query: draft.query.trim(),
            status:
              draft.grade && draft.grade !== filters.grade
                ? "all"
                : filters.status,
            page: 1,
          })
        }}
      >
        <div className="grid grid-cols-1 items-end gap-x-3 gap-y-4 @xs:grid-cols-2 @xl:grid-cols-3 @4xl:grid-cols-[11rem_13rem_8rem_minmax(0,1fr)_auto]">
          <label className={filterField}>
            <span>品牌</span>
            <Select
              aria-label="品牌"
              value={draft.brand}
              disabled={loading}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  brand: event.target.value,
                  supplier: "",
                  grade: "",
                }))
              }
            >
              {!brands.length && (
                <option value={draft.brand}>{draft.brand}</option>
              )}
              {brands.map((brand) => (
                <option key={brand.value} value={brand.value}>
                  {brand.label}
                </option>
              ))}
            </Select>
          </label>
          <label className={filterField}>
            <span>供应商</span>
            <Select
              aria-label="供应商"
              value={draft.supplier}
              disabled={loading || draft.brand !== filters.brand}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  supplier: event.target.value,
                }))
              }
            >
              <option value="">全部供应商</option>
              {Object.keys(data?.supplier_options ?? {}).map((supplier) => (
                <option key={supplier} value={supplier}>
                  {supplier}
                </option>
              ))}
            </Select>
          </label>
          {draft.brand === "smiley" || brandGrades ? (
            <label className={filterField}>
              <span>商品分级</span>
              <Select
                aria-label="商品分级"
                value={draft.grade ?? ""}
                disabled={loading}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    grade: event.target.value,
                  }))
                }
              >
                <option value="">全部分级</option>
                {(
                  brandGrades ?? [
                    "爆款",
                    "动销",
                    "切货",
                    "滞销",
                    "未分级",
                    "待核对",
                  ]
                ).map((grade) => (
                  <option key={grade} value={grade}>
                    {grade}
                  </option>
                ))}
              </Select>
            </label>
          ) : (
            <label className={filterField}>
              <span>销量统计</span>
              <Select
                aria-label="销量统计天数"
                value={draft.window_days}
                disabled={loading}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    window_days: Number(event.target.value),
                  }))
                }
              >
                {[7, 15, 30].map((days) => (
                  <option key={days} value={days}>
                    近 {days} 天
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label className={cn(filterField, "@xl:col-span-2 @4xl:col-span-1")}>
            <span>商品搜索</span>
            <Input
              aria-label="商品搜索"
              placeholder="货号、原始货号、品名、颜色"
              value={draft.query}
              disabled={loading}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  query: event.target.value,
                }))
              }
            />
          </label>
          <div className="col-span-full flex justify-end gap-2 @xl:col-span-1">
            <Button type="submit" size="lg" disabled={loading}>
              <Search className="size-4" aria-hidden="true" />
              查询
            </Button>
            <Button
              type="button"
              size="lg"
              variant="ghost"
              disabled={loading}
              onClick={resetFilters}
            >
              重置
            </Button>
          </div>
        </div>
        {draft.brand !== "smiley" && !brandGrades && (
          <label className="flex items-start gap-2 border-t border-border/60 pt-3 text-xs leading-5 text-muted-foreground">
            <input
              type="checkbox"
              checked={draft.deduct_transit}
              disabled={loading}
              className="mt-0.5 size-4 shrink-0 accent-primary"
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  deduct_transit: event.target.checked,
                }))
              }
            />
            抵扣采购在途（假设全部能按时到货，勾选后点击查询）
          </label>
        )}
        {draft.brand !== filters.brand && (
          <p className="text-xs text-muted-foreground">
            切换品牌后请先查询，再选择该品牌的供应商。
          </p>
        )}
      </form>
      {optionsError && (
        <p role="alert" className="text-sm text-destructive">
          品牌选项加载失败，请刷新页面重试。
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/25 p-3 text-sm text-destructive"
        >
          <span>
            {error}
            {data ? "；当前仍显示上次加载的记录。" : ""}
          </span>
          <Button variant="outline" size="sm" onClick={refresh}>
            重试
          </Button>
        </div>
      )}

      {!branded && (
        <details
          className="overflow-hidden rounded-2xl border border-border/80 bg-card/75 shadow-xs backdrop-blur-xl"
          open={filters.supplier ? true : undefined}
          aria-busy={refreshing}
        >
          <summary className="cursor-pointer px-4 py-3.5 text-sm font-medium sm:px-5">
            供应商起订汇总
            <span className="ml-2 rounded-md bg-muted/70 px-2 py-1 text-xs tabular-nums">
              {loading ? "—" : (data?.supplier_summaries.length ?? 0)} 家
            </span>
            <span className="mt-1 block text-xs font-normal text-muted-foreground sm:mt-0 sm:ml-3 sm:inline">
              按当前品牌全部商品汇总，搜索及分页不改变起订进度
            </span>
          </summary>
          <div className="h-44 overflow-auto border-t">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead className="sticky top-0 bg-muted text-muted-foreground">
                <tr>
                  {[
                    "供应商",
                    "有效建议合计",
                    "合计起订量",
                    "起订进度",
                    "待完善商品",
                    "规则",
                  ].map((label) => (
                    <th key={label} className="px-4 py-2 font-medium">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {data?.supplier_summaries.map((summary) => (
                  <tr key={summary.supplier}>
                    <td className="px-4 py-2 font-medium">
                      {summary.supplier}
                    </td>
                    <td className="px-4 py-2 tabular-nums">
                      {number(summary.suggested_quantity)} 双 /{" "}
                      {summary.suggested_products} 项
                    </td>
                    <td className="px-4 py-2 tabular-nums">
                      {summary.min_order_qty === null
                        ? "未填写"
                        : `${number(summary.min_order_qty)} 双`}
                    </td>
                    <td className="px-4 py-2">
                      <MinimumLabel summary={summary} />
                    </td>
                    <td className="px-4 py-2">{summary.pending_products} 项</td>
                    <td className="px-4 py-2">
                      {smiley ? (
                        "笑脸分级"
                      ) : canManage ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => edit(summary.supplier)}
                        >
                          设置规则
                        </Button>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data?.supplier_summaries.length && (
              <p className="p-4 text-sm text-muted-foreground">
                {loading ? "正在汇总供应商补货量…" : "暂无相关供应商。"}
              </p>
            )}
          </div>
        </details>
      )}

      <section
        className="overflow-hidden rounded-2xl border border-border/80 bg-card/80 shadow-xs backdrop-blur-xl"
        aria-label="补货建议列表"
        aria-busy={refreshing}
      >
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5">
            <PackageSearch
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
            <h2 className="text-sm font-semibold">补货清单</h2>
            <span className="rounded-md bg-muted/70 px-2 py-1 text-xs text-muted-foreground">
              {brandLabel}
            </span>
          </div>
          <span role="status" className="text-xs text-muted-foreground">
            {refreshing
              ? "正在计算补货建议…"
              : error
                ? "加载失败"
                : `共 ${number(data?.total ?? 0)} 项 · 按建议补货量降序`}
          </span>
        </div>
        <div
          className="flex flex-wrap gap-x-6 gap-y-2 border-b bg-muted/15 px-4 py-3 text-xs text-muted-foreground sm:px-5"
          aria-label="数据时间"
        >
          <span className="flex items-center gap-2">
            <Database className="size-3.5 shrink-0" aria-hidden="true" />
            库存快照{" "}
            <span className="font-medium text-foreground tabular-nums">
              {data?.stock_date ?? "—"}
            </span>
          </span>
          <span className="flex flex-wrap items-center gap-2">
            <CalendarDays className="size-3.5 shrink-0" aria-hidden="true" />
            {branded
              ? "品牌销量"
              : smiley
                ? "近 180 / 365 天净销"
                : "日销范围"}{" "}
            <span className="font-medium text-foreground tabular-nums">
              {smiley || branded ? "截至" : `${data?.sales_start ?? "—"} 至`}{" "}
              {data?.sales_end ?? "—"}
            </span>
          </span>
          <span className="sm:ml-auto">
            {branded
              ? filters.brand === "eblan"
                ? "扣除采购在途"
                : "仅抵扣已确认到货"
              : smiley || filters.deduct_transit
                ? "已抵扣采购在途"
                : "未抵扣采购在途"}
          </span>
        </div>
        {hasRows ? (
          <div className="h-[min(55vh,580px)] min-h-80 overflow-auto [scrollbar-gutter:stable]">
            <table
              className={cn(
                "w-full table-fixed text-left text-xs",
                smiley ? "min-w-[1200px]" : "min-w-[1400px]"
              )}
            >
              <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
                <tr>
                  {(branded
                    ? [
                        "商品 / 供应商",
                        "在仓 / 采购在途",
                        "日销 / 周转",
                        filters.brand === "cbanner_mens"
                          ? "试评等级"
                          : "商品分级",
                        "补单依据",
                        "整款试算",
                        "建议配码（双）",
                        "待核事项",
                      ]
                    : smiley
                      ? smileyColumns
                      : [
                          "商品 / 供应商",
                          "可售库存 / 采购在途",
                          "近期净销 / 日均净销",
                          "预计可售天数",
                          "交期内可能缺货尺码",
                          "建议补货",
                          "供应商起订进度",
                          "尺码补货明细（配比估算）",
                        ]
                  ).map((label, index) => (
                    <th
                      key={label}
                      className={cn(
                        "px-3 py-3 font-medium",
                        branded
                          ? [
                              "w-52",
                              "w-28",
                              "w-28",
                              "w-20",
                              "w-44",
                              "w-24",
                              "w-96",
                              "w-56",
                            ][index]
                          : smiley
                            ? [
                                "w-56",
                                "w-36",
                                "w-36",
                                "w-24",
                                "w-48",
                                "w-28",
                                "w-96",
                              ][index]
                            : index === 0 || index === 7
                              ? "w-56"
                              : "w-40",
                        ([1, 2, 5].includes(index) ||
                          (!smiley && !branded && index === 3)) &&
                          "text-right"
                      )}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {data?.items.map((item) => (
                  <tr key={item.id} className="align-top hover:bg-muted/30">
                    <td className="px-3 py-3">
                      <div className="flex items-start gap-2.5">
                        <StockProductPhoto item={item} />
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            className="font-mono font-medium break-all text-primary hover:underline"
                            onClick={() => setPortfolioItem(item.id)}
                            disabled={!canViewDetail}
                          >
                            {item.sku}
                          </button>
                          {item.blocked_reason && (
                            <p className="mt-1 text-xs text-destructive">
                              {item.blocked_reason} · 停止补货
                            </p>
                          )}
                          <p className="mt-1 text-muted-foreground">
                            {[item.product_name, item.color]
                              .filter(Boolean)
                              .join(" · ") || "—"}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {item.supplier || "未填写供应商"} ·{" "}
                            {item.size_group || "未填尺码组"}
                          </p>
                          {canManage && item.supplier && (
                            <button
                              type="button"
                              className="mt-2 text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                              onClick={() => edit(item.supplier)}
                            >
                              设置补货规则
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      <p className="text-sm font-semibold">
                        {number(
                          item.warehouse_stock ?? item.available_quantity
                        )}
                      </p>
                      <p className="mt-1 text-muted-foreground">
                        在途 {number(item.purchase_in_transit)}
                        {branded &&
                          filters.brand !== "eblan" &&
                          item.confirmed_transit != null && (
                            <span className="block">
                              已确认 {number(item.confirmed_transit)}
                            </span>
                          )}
                      </p>
                    </td>
                    {branded ? (
                      <BrandCells
                        item={item}
                        brand={filters.brand}
                        open={
                          canViewDetail
                            ? () => setPortfolioItem(item.id)
                            : undefined
                        }
                      />
                    ) : smiley ? (
                      <SmileyCells
                        item={item}
                        open={
                          canViewDetail
                            ? () => setPortfolioItem(item.id)
                            : undefined
                        }
                      />
                    ) : (
                      <>
                        <td className="px-3 py-3 text-right tabular-nums">
                          <p>
                            {number(item.net_sales)} /{" "}
                            {item.daily_sales === null
                              ? "—"
                              : number(item.daily_sales)}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            统计 {item.observation_days} 天 · 退回{" "}
                            {number(item.sales_returns)}
                          </p>
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums">
                          <p className="text-sm font-semibold">
                            {item.stock_days === null
                              ? item.daily_sales !== null &&
                                Number(item.daily_sales) === 0
                                ? "无正净销"
                                : "待核对"
                              : `${number(item.stock_days)} 天`}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            交期{" "}
                            {item.lead_days === null
                              ? "未填"
                              : `${item.lead_days} 天`}
                          </p>
                        </td>
                        <td className="px-3 py-3 leading-6">
                          {item.pending_reasons.length ? (
                            "待完善后估算"
                          ) : item.size_details.some((size) => size.at_risk) ? (
                            <span className="font-medium text-amber-800 dark:text-amber-300">
                              {item.size_details
                                .filter((size) => size.at_risk)
                                .map((size) => size.name)
                                .join("、")}
                            </span>
                          ) : (
                            "暂无"
                          )}
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums">
                          <p className="text-base font-semibold">
                            {item.suggested_quantity === null
                              ? "—"
                              : `${number(item.suggested_quantity)} 双`}
                          </p>
                          {item.cover_days !== null && (
                            <p className="mt-1 text-muted-foreground">
                              到货后备货 {item.cover_days} 天
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-3 leading-6">
                          {item.supplier_summary ? (
                            <>
                              <MinimumLabel summary={item.supplier_summary} />
                              <p className="mt-1 text-muted-foreground">
                                供应商合计{" "}
                                {number(
                                  item.supplier_summary.suggested_quantity
                                )}{" "}
                                双
                              </p>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-3 leading-5">
                          {item.blocked_reason ? (
                            <span className="text-muted-foreground">
                              已停推
                            </span>
                          ) : item.pending_reasons.length ? (
                            <p className="text-amber-800 dark:text-amber-300">
                              {item.pending_reasons.join("；")}
                            </p>
                          ) : (
                            <details>
                              <summary className="cursor-pointer font-medium">
                                查看 {item.size_details.length} 个尺码
                              </summary>
                              <div className="mt-2 space-y-2">
                                {item.size_details.map((size) => (
                                  <div
                                    key={size.name}
                                    className="border-l-2 pl-2"
                                  >
                                    <p>
                                      <span className="font-medium">
                                        {size.name}
                                      </span>{" "}
                                      · 建议 {number(size.suggested_quantity)}{" "}
                                      双
                                    </p>
                                    <p className="text-muted-foreground">
                                      库存 {number(size.available_quantity)} /
                                      在途 {number(size.purchase_in_transit)} /
                                      配比 {size.ratio}
                                    </p>
                                    <p
                                      className={
                                        size.at_risk
                                          ? "text-amber-800 dark:text-amber-300"
                                          : "text-muted-foreground"
                                      }
                                    >
                                      {size.stock_days === null
                                        ? "无分配需求"
                                        : `预计可售 ${number(size.stock_days)} 天`}
                                      {size.at_risk && " · 交期内可能缺货"}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </details>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <StockListState
            icon={PackageSearch}
            loading={loading}
            title={
              loading
                ? "正在计算补货建议…"
                : error
                  ? "暂时无法读取补货建议"
                  : !data?.ready
                    ? "数据源未就绪，请先补齐库存及日销"
                    : filters.status === "suggested"
                      ? "暂无有效补货建议"
                      : "当前筛选下没有相关商品"
            }
            description={
              loading
                ? smiley
                  ? "正在核对分级、现货和采购在途。"
                  : "正在核对可售库存、近期净销及供应商规则。"
                : error
                  ? "请稍后重试，或检查网络连接。"
                  : !data?.ready
                    ? smiley || branded
                      ? "请核对库存快照和日销覆盖日期。"
                      : "库存和日销就绪后，将结合交期、起订量及尺码配比计算建议。"
                    : hasSearch
                      ? "试试清除供应商或商品搜索条件，查看更大范围。"
                      : filters.status === "suggested"
                        ? smiley || branded
                          ? "可切换到全部相关商品，查看分级及未补单原因。"
                          : "先核对待完善商品，再补充供应商交期、合计起订量与尺码配比。"
                        : "可切换“全部相关商品”，或调整品牌和商品筛选条件。"
            }
          >
            {!loading && !error && data?.ready && (
              <>
                {hasSearch && (
                  <Button variant="outline" onClick={resetSearch}>
                    清除搜索条件
                  </Button>
                )}
                {filters.status === "suggested" ? (
                  <>
                    <Button
                      variant="outline"
                      onClick={() =>
                        setFilters((current) => ({
                          ...current,
                          status: "pending",
                          page: 1,
                        }))
                      }
                    >
                      查看待完善商品
                    </Button>
                    {canManage && (
                      <Button onClick={openRules}>
                        <Settings2 className="size-4" aria-hidden="true" />
                        去设置规则
                      </Button>
                    )}
                  </>
                ) : (
                  filters.status !== "all" && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        setFilters((current) => ({
                          ...current,
                          status: "all",
                          page: 1,
                        }))
                      }
                    >
                      查看全部相关商品
                    </Button>
                  )
                )}
              </>
            )}
          </StockListState>
        )}
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground">
          <span>
            {branded || smiley ? "配码为试算结果" : "分码需求按配比估算"}
            ，仅供采购核对，不自动生成采购单。
          </span>
          {(data?.total ?? 0) > 0 && (
            <div className="flex items-center gap-3">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="上一页"
                disabled={refreshing || page <= 1}
                onClick={() =>
                  setFilters((current) => ({ ...current, page: page - 1 }))
                }
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="tabular-nums">
                {page} / {pages}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="下一页"
                disabled={refreshing || page >= pages}
                onClick={() =>
                  setFilters((current) => ({ ...current, page: page + 1 }))
                }
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
          )}
        </footer>
      </section>
      <details className="rounded-2xl border border-border/80 bg-card/60 px-4 py-3 text-xs backdrop-blur-xl sm:px-5">
        <summary className="cursor-pointer font-medium text-muted-foreground">
          数据来源与计算口径
        </summary>
        <div className="mt-2 space-y-1 leading-6 text-muted-foreground">
          {data?.source_issues.map((notice) => (
            <p key={notice}>{notice}</p>
          ))}
          {data?.unmatched_stock_rows ? (
            <p>
              全品牌库存中有 {number(data?.unmatched_stock_rows ?? 0)}{" "}
              组编码无法唯一匹配，未计入建议，请核对商品档案。
            </p>
          ) : null}
          <p>
            事实缓存最长 2 分钟，手动刷新立即重新查询；规则每次读取最新保存值。
          </p>
        </div>
      </details>
      {canViewDetail && portfolioItem !== null && (
        <StockPortfolioDetail
          key={`${filters.brand}/${portfolioItem}`}
          brand={filters.brand}
          productId={portfolioItem}
          initialTab={smiley || branded ? "planning" : "stock"}
          manager={canUseFeature(
            user,
            "/stock-alerts/overview",
            "edit",
            hasPermission("product.manage")
          )}
          onClose={() => setPortfolioItem(null)}
          onChanged={() => setRevision((value) => value + 1)}
        />
      )}
      {canManage && rulePickerOpen && (
        <ReplenishmentSupplierPicker
          key={filters.brand}
          brandLabel={brandLabel}
          suppliers={Object.keys(data?.supplier_options ?? {})}
          loading={loading}
          error={error}
          onClose={() => setRulePickerOpen(false)}
          onSelect={(supplier) => {
            setRulePickerOpen(false)
            edit(supplier)
          }}
        />
      )}
      {canManage && editingSupplier && (
        <ReplenishmentRuleDialog
          key={`${filters.brand}:${editingSupplier}`}
          brand={filters.brand}
          brandLabel={brandLabel}
          supplier={editingSupplier}
          onClose={() => setEditingSupplier(null)}
          onSaved={() => {
            setEditingSupplier(null)
            setRevision((value) => value + 1)
          }}
        />
      )}
    </div>
  )
}
