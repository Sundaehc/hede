"use client"

import { useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Columns3,
  Download,
  Eye,
  Info,
  PackageCheck,
  PackageSearch,
  RefreshCw,
  Store,
  Warehouse,
  X,
} from "lucide-react"
import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import { Button } from "@/components/ui/button"
import { CancelExportButton } from "@/components/ui/cancel-export-button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { useCancelableExport } from "@/hooks/use-cancelable-export"
import { downloadExcelExport, getNewProductStocking, newProductStockingExportUrl } from "@/lib/api"
import {
  stockingGroups,
  type StockingGroup,
  type StockingItem,
  type StockingReport,
} from "@/lib/new-product-stocking"
import {
  STOCK_SOURCE_RESOURCES,
  useStockModuleQuery,
} from "@/lib/stock-module-query"
import { cn } from "@/lib/utils"
import { StockProductPhoto } from "./stock-product-photo"
import { StockListState } from "./workspace-ui"

const formatter = new Intl.NumberFormat("zh-CN")
const sizeOrder = new Intl.Collator("zh-CN", { numeric: true })
const number = (value: number | null) =>
  value == null ? "—" : formatter.format(value)
const tones: Record<StockingGroup, { text: string; tint: string }> = {
  stocking: { text: "text-primary", tint: "bg-primary/8" },
  size_risk: {
    text: "text-rose-800 dark:text-rose-300",
    tint: "bg-rose-500/10 dark:bg-rose-400/10",
  },
  watch: {
    text: "text-amber-900 dark:text-amber-200",
    tint: "bg-amber-500/12 dark:bg-amber-400/10",
  },
}
const groupIcons = {
  stocking: PackageCheck,
  size_risk: CircleAlert,
  watch: Eye,
}
const headerCell =
  "px-3 py-3 text-left text-xs font-medium whitespace-nowrap text-muted-foreground"
const numberCell = "px-3 py-3 text-right tabular-nums"
const identityCell =
  "bg-card px-3 py-3 lg:sticky lg:left-0 lg:z-10 lg:border-r lg:border-border/65"
const firstColumns = ["商品等级", "补单类型", "销售阶段", "季节", "主款式"]
const metricColumns = ["近7天净销", "可售", "在途"]
const sizeDetailColumns = ["尺码", "近7天净销", "可售", "在途", "建议备货"]

function StockingDailySales({ sales }: { sales: StockingItem["daily_sales"] }) {
  const scale = Math.max(
    1,
    ...sales.map(({ quantity }) => Math.abs(quantity ?? 0))
  )
  const hasNegativeSales = sales.some(({ quantity }) => (quantity ?? 0) < 0)

  return (
    <table className="w-full table-fixed text-center text-sm tabular-nums">
      <caption className="pb-2.5 text-left text-sm font-semibold">
        每日净销量（双）
      </caption>
      <thead className="text-xs text-muted-foreground">
        <tr>
          {sales.map(({ day }) => (
            <th key={day} scope="col" className="px-0.5 pb-1 font-medium">
              <time dateTime={day} title={day}>
                {day.slice(5)}
              </time>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          {sales.map(({ day, quantity }) => {
            const value = quantity ?? 0
            const height = `${(Math.abs(value) / scale) * 100}%`
            return (
              <td
                key={day}
                className={cn(
                  "px-0.5 pt-0.5 font-semibold",
                  value < 0 && tones.size_risk.text,
                  quantity == null && "text-muted-foreground"
                )}
              >
                {number(quantity)}
                <div aria-hidden="true" className="mt-1 px-1 sm:px-2">
                  <div className="flex h-7 items-end justify-center border-b border-border">
                    {value > 0 && (
                      <span
                        className="w-full max-w-9 rounded-t-sm bg-primary/55"
                        style={{ height }}
                      />
                    )}
                  </div>
                  {hasNegativeSales && (
                    <div className="flex h-7 justify-center">
                      {value < 0 && (
                        <span
                          className="w-full max-w-9 rounded-b-sm bg-rose-500/75"
                          style={{ height }}
                        />
                      )}
                    </div>
                  )}
                </div>
              </td>
            )
          })}
        </tr>
      </tbody>
    </table>
  )
}

function StockingDetail({
  item,
  close,
}: {
  item: StockingItem
  close: () => void
}) {
  const label = stockingGroups.find(([group]) => group === item.group)?.[1]
  const tone = tones[item.group]
  const StatusIcon = groupIcons[item.group]
  const metrics = [
    { label: "销售阶段", value: item.lifecycle || "—", quantity: false },
    { label: "备货需求", value: item.demand, quantity: true },
    { label: "可售 + 在途", value: item.coverage, quantity: true },
    { label: "需求缺口", value: item.shortage, quantity: true },
  ] as const
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] max-w-3xl flex-col overflow-hidden rounded-2xl bg-card p-0 shadow-2xl sm:max-h-[calc(100dvh-3rem)]">
        <header className="relative flex shrink-0 items-center gap-3 border-b px-4 py-4 pr-14 sm:gap-4 sm:px-6 sm:pr-16">
          <DialogClose
            aria-label="关闭备货明细"
            className="absolute top-3 right-3 inline-flex size-9 cursor-pointer items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:top-4 sm:right-4"
          >
            <X className="size-4" aria-hidden="true" />
          </DialogClose>
          <StockProductPhoto item={item} detail />
          <div className="min-w-0">
            <DialogTitle className="font-mono text-lg leading-tight tracking-tight wrap-anywhere sm:text-xl">
              {item.sku}
            </DialogTitle>
            <DialogDescription className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 sm:text-sm">
              {(item.product_name || item.color) && (
                <span>
                  {[item.product_name, item.color].filter(Boolean).join(" · ")}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums">
                <CalendarDays className="size-3.5" aria-hidden="true" />
                上市 <time dateTime={item.launch_date}>{item.launch_date}</time>
              </span>
            </DialogDescription>
          </div>
        </header>
        <div
          tabIndex={0}
          role="region"
          aria-label="备货明细"
          className="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-4 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-6 sm:py-5"
        >
          <section
            className={cn("rounded-xl px-3.5 py-3 sm:px-4", tone.tint)}
            aria-label="判断依据"
          >
            <h3
              className={cn(
                "flex items-center gap-2 text-sm font-semibold",
                tone.text
              )}
            >
              <StatusIcon className="size-4 shrink-0" aria-hidden="true" />
              {label}
            </h3>
            <p className="mt-1.5 text-sm leading-6">{item.reason}</p>
          </section>
          <dl className="grid grid-cols-2 overflow-hidden rounded-xl border bg-background sm:grid-cols-4">
            {metrics.map((metric, index) => (
              <div
                key={metric.label}
                className={cn(
                  "min-w-0 border-border px-3 py-2.5 odd:border-r sm:border-r sm:px-4 sm:last:border-r-0",
                  index < 2 && "border-b sm:border-b-0"
                )}
              >
                <dt className="text-xs leading-5 text-muted-foreground">
                  {metric.label}
                </dt>
                <dd
                  className={cn(
                    "mt-0.5 text-base leading-6 font-semibold tabular-nums sm:text-lg",
                    index === 3 &&
                      (item.shortage ?? 0) > 0 &&
                      tones.size_risk.text
                  )}
                >
                  {metric.quantity && metric.value != null
                    ? `${number(metric.value)} 双`
                    : (metric.value ?? "—")}
                </dd>
              </div>
            ))}
          </dl>
          <StockingDailySales sales={item.daily_sales} />
          {item.sizes.length > 0 && (
            <section aria-label="分码备货明细">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <h3 className="text-sm font-semibold">分码备货明细（双）</h3>
                {item.suggested_quantity == null ? (
                  <span className="text-xs text-muted-foreground">
                    暂无建议量
                  </span>
                ) : (
                  <span className="text-xs font-semibold text-primary tabular-nums">
                    建议合计 {number(item.suggested_quantity)} 双
                  </span>
                )}
              </div>
              <div className="overflow-x-auto rounded-xl border">
                <table
                  aria-label="分码备货明细（双）"
                  className="w-full text-right text-sm tabular-nums"
                >
                  <thead className="border-b bg-muted/60 text-xs text-muted-foreground">
                    <tr>
                      {sizeDetailColumns.map((column, index) => (
                        <th
                          key={column}
                          scope="col"
                          className={cn(
                            "px-2 py-2 font-medium sm:px-3",
                            index === 0 && "text-left",
                            index === 4 && "bg-muted/75"
                          )}
                        >
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {item.sizes.map((size) => {
                      const broken = item.broken_sizes.includes(size.name)
                      const suggested =
                        item.suggested_by_size[size.name] ?? null
                      return (
                        <tr
                          key={size.name}
                          className={
                            broken ? tones.size_risk.tint : "even:bg-muted/20"
                          }
                        >
                          <th
                            scope="row"
                            className="px-2 py-1.5 text-left font-medium sm:px-3"
                          >
                            {size.name}
                          </th>
                          <td className="px-2 py-1.5 sm:px-3">
                            {number(size.sales)}
                          </td>
                          <td
                            className={cn(
                              "px-2 py-1.5 sm:px-3",
                              broken && "font-semibold",
                              broken && tones.size_risk.text
                            )}
                          >
                            {number(size.available)}
                          </td>
                          <td className="px-2 py-1.5 sm:px-3">
                            {number(size.in_transit)}
                          </td>
                          <td
                            className={cn(
                              "bg-muted/35 px-2 py-1.5 sm:px-3",
                              suggested == null
                                ? "text-muted-foreground"
                                : "font-semibold text-primary"
                            )}
                          >
                            {number(suggested)}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
        {item.shops.length > 0 && (
          <footer className="flex shrink-0 items-start gap-2 border-t bg-muted/25 px-4 py-2.5 text-xs leading-5 sm:px-6">
            <Store
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5">
              <span className="shrink-0 text-muted-foreground">
                销售渠道 / 店铺
              </span>
              <span className="wrap-anywhere">{item.shops.join("、")}</span>
            </div>
          </footer>
        )}
      </DialogContent>
    </Dialog>
  )
}

function StockingRules({ rules }: { rules: StockingReport["rules"] }) {
  const principles = [
    [
      "新品需求基准",
      "近 7 天色号净销",
      `档案上市 ${rules.new_product_days} 天内，近 7 天至少 ${rules.weekly_minimum} 双，且近 3 天至少 ${rules.three_day_minimum} 双。`,
    ],
    [
      "库存覆盖",
      "可售 + 采购在途",
      "覆盖需求后停止推荐，已断码的尺码仍显示预警。",
    ],
    [
      "短期放量确认",
      `至少 ${rules.recent_positive_days} 天确认`,
      `近 3 天需有至少 ${rules.recent_positive_days} 天正净销。单日净销达到此前日均 ${rules.spike_multiple} 倍且至少高 ${rules.spike_extra_pairs} 双时，次日需达到首日 ${rules.next_day_ratio}% 且高于放量前日均。`,
    ],
    [
      "采购档位",
      rules.stocking_lots.join(" / "),
      "按缺口向上选档，再按本色号分码销量和缺口分配。超过最高档的余量单独核对。",
    ],
  ]
  const lifecycle = [
    ["启动期", "上一周没有正净销，本周开始起量。"],
    [
      "加速期",
      `近 3 天和近 7 天分别达到前一对应周期的 ${rules.growth_percent}%。`,
    ],
    [
      "热销期",
      `近 7 天净销至少 ${rules.hot_weekly_sales} 双，且至少 ${rules.hot_selling_days} 天有正净销。`,
    ],
    ["平销期", "其余动销商品按近 7 天净销估算需求。"],
    [
      "控量期",
      `距默认季末不足 ${rules.season_control_days} 天，需求按近 7 天净销的一半向上取整。`,
    ],
    [
      "衰退期",
      `近 3 天和近 7 天均降至前一对应周期的 ${rules.decline_percent}% 或以下，需求减半。`,
    ],
    ["结束期", "超过默认季末，停止常规备货。"],
  ]
  return (
    <details className="group rounded-xl border border-border/80 bg-card text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-4 py-3 font-medium outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring sm:px-5 [&::-webkit-details-marker]:hidden">
        <Info className="size-4 text-muted-foreground" aria-hidden="true" />
        新品备货判断逻辑
        <ChevronDown
          className="ml-auto size-4 text-muted-foreground group-open:rotate-180 motion-safe:transition-transform"
          aria-hidden="true"
        />
      </summary>
      <div className="space-y-5 border-t p-4 sm:p-5">
        <dl className="grid overflow-hidden rounded-lg border border-border/80 sm:grid-cols-2">
          {principles.map(([label, value, description]) => (
            <div
              key={label}
              className="space-y-1 border-b border-border/75 p-3 last:border-b-0 sm:odd:border-r sm:nth-[3]:border-b-0"
            >
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-base font-semibold tabular-nums">{value}</dd>
              <dd className="text-xs leading-5 text-muted-foreground">
                {description}
              </dd>
            </div>
          ))}
        </dl>
        <section aria-label="销售生命周期">
          <h3 className="mb-2 text-sm font-semibold">销售生命周期</h3>
          <dl className="divide-y border-y text-xs leading-5">
            {lifecycle.map(([label, description]) => (
              <div
                key={label}
                className="grid grid-cols-[4.5rem_1fr] gap-2 py-2"
              >
                <dt className="font-semibold text-foreground">
                  {label}
                </dt>
                <dd>{description}</dd>
              </div>
            ))}
          </dl>
        </section>
        <div className="space-y-1 text-xs leading-5 text-muted-foreground">
          <p>
            默认季末为春 5 月底、夏 8 月底、秋 11 月底、冬次年 2
            月底。春夏、秋冬取后一季末。四季款或档案季节、年份不明时，按销量判断。
          </p>
          <p>
            按完整色号独立计算。聚水潭与唯品均使用扣除退货后的净销，唯品重叠数据按色号及日期去重。
          </p>
        </div>
      </div>
    </details>
  )
}

export function NewProductStockingPage() {
  const { isExporting, run: runExport, cancel: cancelExport, cancelled: exportCancelled } = useCancelableExport()
  const [exportError, setExportError] = useState("")
  const { hasPermission, user } = useAuth()
  const [revision, setRevision] = useState(0)
  const [detail, setDetail] = useState<StockingItem | null>(null)
  const [selectedGroup, setSelectedGroup] = useState<StockingGroup | null>(null)
  const [showSizes, setShowSizes] = useState(true)
  const bypassCache = useRef(false)
  const { data, error, loading, refreshing } = useStockModuleQuery({
    group: "new-product-stocking",
    queryKey: "eblan",
    revision,
    resources: STOCK_SOURCE_RESOURCES,
    factResources: STOCK_SOURCE_RESOURCES,
    load: (signal, refreshFacts) => {
      const refresh = bypassCache.current || refreshFacts
      bypassCache.current = false
      return getNewProductStocking(signal, refresh)
    },
  })
  const groups = useMemo(
    () =>
      stockingGroups.map(([group, label, summary]) => {
        const items = data?.items.filter((item) => item.group === group) ?? []
        return {
          group,
          label,
          summary,
          items,
          quantity: items.reduce(
            (sum, item) => sum + (item.suggested_quantity ?? 0),
            0
          ),
        }
      }),
    [data]
  )
  const activeGroup =
    selectedGroup &&
    groups.some(({ group, items }) => group === selectedGroup && items.length)
      ? selectedGroup
      : null
  const visibleGroups = groups.filter(
    ({ group, items }) =>
      items.length && (!activeGroup || group === activeGroup)
  )
  const sizeColumns = useMemo(() => {
    const sizes = new Set<string>()
    for (const { group, items } of groups) {
      if (activeGroup && group !== activeGroup) continue
      for (const item of items) {
        for (const size of Object.keys(item.suggested_by_size)) sizes.add(size)
      }
    }
    return [...sizes].sort(sizeOrder.compare)
  }, [groups, activeGroup])
  const columns = showSizes ? sizeColumns : []
  const rules = data?.rules

  return (
    <div className="mx-auto max-w-[1800px] min-w-0 space-y-4 p-3 sm:p-6">
      <header className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4 px-4 pt-5 pb-4 sm:px-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
                新品提前备货分析
              </h1>
              <span className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs font-semibold text-foreground">
                伊伴
              </span>
            </div>
            {(data?.sales_end || data?.stock_date) && (
              <dl className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums">
                {data.sales_end && (
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <dt className="flex items-center gap-1.5 text-muted-foreground">
                      <CalendarDays className="size-3.5" aria-hidden="true" />
                      日销区间
                    </dt>
                    <dd>
                      {data.sales_start} 至 {data.sales_end}
                    </dd>
                  </div>
                )}
                {data.stock_date && (
                  <div className="flex items-center gap-1.5">
                    <dt className="flex items-center gap-1.5 text-muted-foreground">
                      <Warehouse className="size-3.5" aria-hidden="true" />
                      库存快照
                    </dt>
                    <dd>{data.stock_date}</dd>
                  </div>
                )}
              </dl>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={refreshing}
              onClick={() => {
                bypassCache.current = true
                setRevision((value) => value + 1)
              }}
            >
              <RefreshCw
                aria-hidden="true"
                className={cn(
                  refreshing && "animate-spin motion-reduce:animate-none"
                )}
              />{" "}
              刷新
            </Button>
            {canUseFeature(user, "/stock-alerts/new-product-stocking", "export", hasPermission("product.export")) && data?.ready && (
              <Button type="button" className="cursor-pointer" disabled={isExporting} onClick={() => void runExport(async (signal) => {
                setExportError("")
                await downloadExcelExport(newProductStockingExportUrl, "新品备货.xlsx", signal)
              }, (error) => setExportError(error instanceof Error ? error.message : "导出失败，请重试"))}>
                <Download aria-hidden="true" /> {isExporting ? "导出中…" : "导出新品备货"}
              </Button>
            )}
            {isExporting ? <CancelExportButton className="h-8" onCancel={cancelExport} /> : null}
            {exportCancelled ? <span role="status" className="text-xs text-muted-foreground">已取消导出</span> : null}
            {exportError ? <span role="alert" className="text-xs text-destructive">{exportError}</span> : null}
          </div>
        </div>

        {data?.ready && (
          <div
            className="grid grid-cols-2 gap-2 px-4 pb-4 sm:grid-cols-4 sm:px-5"
            aria-label="备货分析汇总"
          >
            {groups.map(({ group, summary }) => {
              const Icon = groupIcons[group]
              const active = activeGroup === group
              const count = data.counts[group]
              return (
                <button
                  key={group}
                  type="button"
                  aria-pressed={active}
                  disabled={!count}
                  onClick={() => setSelectedGroup(active ? null : group)}
                  className={cn(
                    "flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring enabled:cursor-pointer enabled:hover:border-foreground/30 sm:gap-3",
                    active
                      ? cn("border-current/35", tones[group].tint, tones[group].text)
                      : "border-border bg-card enabled:hover:bg-muted/40"
                  )}
                >
                  <span
                    className={cn(
                      "hidden shrink-0 rounded-md p-1.5 sm:block",
                      count
                        ? cn(tones[group].tint, tones[group].text)
                        : "bg-muted text-muted-foreground"
                    )}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-medium">{summary}</span>
                    <span className="mt-0.5 block text-lg leading-6 font-semibold tabular-nums">
                      {number(count)}{" "}
                      <span className="text-xs font-normal text-muted-foreground">
                        款
                      </span>
                    </span>
                  </span>
                </button>
              )
            })}
            <div className="flex items-center gap-2.5 rounded-lg border border-primary/15 bg-primary/5 px-3 py-2.5 sm:gap-3">
              <span className="hidden rounded-md bg-primary/10 p-1.5 text-primary sm:block">
                <Warehouse className="size-4" aria-hidden="true" />
              </span>
              <div>
                <p className="text-xs font-medium">建议备货合计</p>
                <p className="mt-0.5 text-lg leading-6 font-semibold tabular-nums">
                  {number(data.suggested_quantity)}{" "}
                  <span className="text-xs font-normal text-muted-foreground">
                    双
                  </span>
                </p>
              </div>
            </div>
          </div>
        )}
      </header>

      {(error || Boolean(data?.notices.length)) && (
        <div
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/25 bg-amber-500/7 px-3.5 py-2.5 text-sm leading-5 text-amber-950 dark:text-amber-200"
          role="status"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1 wrap-anywhere">
            {error && (
              <p>
                {data ? "刷新失败，当前显示上次结果。" : "加载失败。"}
                {error}
              </p>
            )}
            {data?.notices.map((notice) => (
              <p key={notice}>{notice}</p>
            ))}
          </div>
        </div>
      )}

      <section
        aria-labelledby="stocking-list-title"
        className="min-w-0 overflow-hidden rounded-xl border border-border/80 bg-card shadow-xs"
      >
        <div className="flex min-h-13 flex-wrap items-center justify-between gap-2 border-b px-4 py-2 sm:px-5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 id="stocking-list-title" className="text-sm font-semibold">
              备货清单
            </h2>
            {activeGroup && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSelectedGroup(null)}
              >
                显示全部
              </Button>
            )}
            {Boolean(data?.items.length) && (
              <span className="text-xs text-muted-foreground lg:hidden">
                左右滑动查看完整清单
              </span>
            )}
          </div>
          {sizeColumns.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              aria-pressed={showSizes}
              onClick={() => setShowSizes((visible) => !visible)}
            >
              <Columns3 aria-hidden="true" />
              {showSizes ? "收起分码" : "展开分码"}
            </Button>
          )}
        </div>
        {data?.items.length ? (
          <div
            role="region"
            aria-label="新品备货清单"
            tabIndex={0}
            className="max-h-[min(68dvh,54rem)] overflow-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
          >
            <table className="w-full min-w-max border-separate border-spacing-0 text-sm">
              <thead className="sticky top-0 z-20 bg-muted [&_th]:border-b">
                <tr>
                  <th
                    scope="col"
                    className={cn(headerCell, identityCell, "bg-muted")}
                  >
                    商品 / 完整色号
                  </th>
                  {firstColumns.map((label) => (
                    <th key={label} scope="col" className={headerCell}>
                      {label}
                    </th>
                  ))}
                  {metricColumns.map((label) => (
                    <th
                      key={label}
                      scope="col"
                      className={cn(headerCell, "text-right")}
                    >
                      {label}
                    </th>
                  ))}
                  <th
                    scope="col"
                    className={cn(
                      headerCell,
                      "border-l border-border/65 bg-primary/6 text-right font-semibold text-foreground"
                    )}
                  >
                    建议备货
                  </th>
                  {columns.map((size) => (
                    <th
                      key={size}
                      scope="col"
                      className={cn(headerCell, "bg-primary/6 text-right text-foreground")}
                      aria-label={`${size} 码建议备货`}
                    >
                      {size}
                    </th>
                  ))}
                  <th scope="col" className={headerCell}>
                    判断依据
                  </th>
                  <th scope="col" className={headerCell}>
                    <span className="sr-only">详情</span>
                  </th>
                </tr>
              </thead>
              {visibleGroups.map(({ group, label, items, quantity }) => (
                <tbody
                  key={group}
                  className="[&:last-child>tr:last-child>*]:border-b-0"
                >
                  <tr>
                    <th
                      scope="rowgroup"
                      colSpan={
                        firstColumns.length +
                        metricColumns.length +
                        columns.length +
                        4
                      }
                      className="border-b border-border/65 bg-muted/45 px-3 py-2.5 text-left text-xs"
                    >
                      <span className={cn("sticky left-3 inline-flex items-center gap-2", tones[group].text)}>
                        <span
                          className="size-1.5 rounded-full bg-current"
                          aria-hidden="true"
                        />
                        <span>
                          {label}{" "}
                          <span className="ml-1.5 font-normal text-muted-foreground">
                            {items.length} 款
                            {quantity > 0 && ` · 建议 ${number(quantity)} 双`}
                          </span>
                        </span>
                      </span>
                    </th>
                  </tr>
                  {items.map((item) => {
                    const identity = [
                      item.original_sku === item.sku ? null : item.original_sku,
                      item.color,
                      ...item.shops,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                    return (
                      <tr
                        key={item.id}
                        className="group hover:bg-muted/35 [&>*]:border-b [&>*]:border-border/65"
                      >
                        <th
                          scope="row"
                          className={cn(
                            identityCell,
                            "text-left font-normal group-hover:bg-muted"
                          )}
                        >
                          <div className="flex items-center gap-2.5">
                            <StockProductPhoto item={item} />
                            <div className="w-32 min-w-0 sm:w-40">
                              <button
                                type="button"
                                className="cursor-pointer rounded-sm text-left font-mono text-sm font-semibold wrap-anywhere underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                                onClick={() => setDetail(item)}
                              >
                                {item.sku}
                              </button>
                              {identity && (
                                <p
                                  className="mt-0.5 line-clamp-2 text-xs leading-4 text-muted-foreground"
                                  title={identity}
                                >
                                  {identity}
                                </p>
                              )}
                              <p
                                className="mt-1 text-xs leading-4 text-muted-foreground tabular-nums lg:hidden"
                                aria-hidden="true"
                              >
                                净销 {number(item.sales_7)} · 可售{" "}
                                {number(item.available)}
                              </p>
                            </div>
                          </div>
                        </th>
                        <td className="px-3 text-muted-foreground">
                          {item.level || "—"}
                        </td>
                        <td className="px-3">
                          <span
                            className={cn(
                              "rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap",
                              tones[group].tint,
                              tones[group].text
                            )}
                          >
                            {group === "watch" ? "次日观察" : label}
                          </span>
                        </td>
                        <td className="px-3 text-xs whitespace-nowrap text-muted-foreground">
                          {item.lifecycle || "—"}
                        </td>
                        <td className="px-3 text-xs whitespace-nowrap">
                          {[item.year, item.season]
                            .filter(Boolean)
                            .join(" · ") || "—"}
                        </td>
                        <td className="px-3 text-xs whitespace-nowrap">
                          {item.main_style || "—"}
                        </td>
                        <td className={cn(numberCell, "font-semibold")}>
                          {number(item.sales_7)}
                        </td>
                        <td className={numberCell}>{number(item.available)}</td>
                        <td className={numberCell}>
                          {number(item.in_transit)}
                        </td>
                        <td
                          className={cn(
                            numberCell,
                            "border-l bg-primary/4 font-semibold",
                            item.suggested_quantity == null
                              ? "text-muted-foreground"
                              : "text-foreground"
                          )}
                        >
                          {number(item.suggested_quantity)}
                        </td>
                        {columns.map((size) => (
                          <td
                            key={size}
                            className={cn(
                              numberCell,
                              "min-w-10 bg-primary/4 text-xs font-medium text-foreground"
                            )}
                          >
                            {item.suggested_by_size[size] ?? ""}
                          </td>
                        ))}
                        <td className="px-3 py-3">
                          <p className="w-52 text-xs leading-5 wrap-anywhere text-muted-foreground xl:w-64 2xl:w-72">
                            {item.reason}
                          </p>
                        </td>
                        <td className="pr-3">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setDetail(item)}
                            aria-label={`查看 ${item.sku} 的判断依据`}
                          >
                            详情
                            <ChevronRight aria-hidden="true" />
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              ))}
            </table>
          </div>
        ) : (
          <StockListState
            icon={PackageSearch}
            loading={loading}
            title={
              loading
                ? "正在计算伊伴新品备货"
                : error || !data?.ready
                  ? "暂无法生成新品备货清单"
                  : "暂无符合规则的伊伴新品"
            }
            description={
              loading
                ? "正在对齐日销、档案和分码库存。"
                : error || !data?.ready
                  ? "请查看上方提示，数据更新后可刷新重试。"
                  : "日销更新后会重新判断备货、断码和观察状态。"
            }
          />
        )}
      </section>

      {rules?.stocking_lots?.length ? <StockingRules rules={rules} /> : null}
      {detail && <StockingDetail item={detail} close={() => setDetail(null)} />}
    </div>
  )
}
