"use client"

import { Fragment, useEffect, useState } from "react"
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react"
import { useAuth } from "@/components/auth/auth-provider"
import { Button } from "@/components/ui/button"
import { DatePicker } from "@/components/ui/date-picker"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import {
  listAccessLogs,
  type AccessLogItem,
  type AccessLogPage,
  type AccessLogSnapshot,
} from "@/lib/api"
import { getProductArchiveBrandLabel } from "@/lib/brands"
import { canViewAccessLogs, NAV_ITEMS } from "@/lib/navigation"
import { beijingDate } from "@/lib/stock-alert-tasks"
import { cn } from "@/lib/utils"

const events: Record<string, string> = {
  login: "账号登录",
  logout: "退出登录",
  feishu_start: "发起飞书授权",
  feishu_login: "飞书登录",
  feishu_bind: "飞书绑定",
  page_view: "页面访问",
  view: "数据查看",
  search: "搜索查询",
  supplier_search: "供应商搜索",
  write: "数据操作",
  export: "数据导出",
}
const outcomes: Record<string, string> = {
  success: "成功",
  failed: "失败",
  denied: "权限拒绝",
  rate_limited: "请求限流",
  skipped: "已跳过",
}
const taskStates: Record<string, string> = {
  succeeded: "已完成",
  ready: "可下载",
  cancelled: "已取消",
  failed: "失败",
}
const feishuResults: Record<string, string> = {
  signed_in: "飞书登录成功",
  bound: "飞书账号已绑定",
  already_signed_in: "已有登录会话",
  expired: "授权已过期",
  cancelled: "授权已取消",
  forbidden: "不允许绑定飞书",
  tenant: "飞书企业不匹配",
  conflict: "账号绑定冲突",
  unavailable: "账号不可用",
  failed: "飞书授权失败",
}
const labels: Record<string, string> = {
  filters: "筛选条件",
  columns: "列筛选",
  count: "数量",
  query: "关键词",
  q: "关键词",
  name_query: "姓名",
  page_path: "页面",
  brand: "品牌",
  brands: "品牌",
  supplier_id: "供应商编号",
  supplier: "供应商",
  suppliers: "供应商",
  product_code: "货号",
  product_code_values: "选中货号",
  product_code_count: "货号数",
  product_name: "商品名称",
  document_number: "单据编号",
  document_type: "单据类型",
  document_types: "单据类型",
  date_start: "开始日期",
  date_end: "结束日期",
  page: "页码",
  page_size: "每页条数",
  record_id: "单据 ID",
  detail_id: "明细 ID",
  product_id: "商品 ID",
  name: "名称",
  operation_log_ids: "业务日志编号",
  attempted_username: "尝试登录账号",
  result: "授权结果",
  mode: "授权方式",
  sort_direction: "排序方向",
  sort_by: "排序字段",
  style_no: "款号",
  sku: "货号",
  original_sku: "原始货号",
  warehouse: "仓库",
  warehouses: "仓库",
  counterparty_type: "往来单位类型",
  grade: "商品分级",
  keyword: "关键词",
  search: "搜索内容",
  sku_prefix: "货号前缀",
  supplier_name: "供应商名称",
  factory_code: "工厂代码",
  barcode: "条码",
  color_barcode: "颜色代码",
  style_code: "款式编码",
  size_name: "尺码",
  color_name: "颜色",
  product_level: "商品等级",
  group_name: "组名",
  season_category: "季节分类",
  brand_scope: "品牌范围",
  year: "年份",
  season: "季节",
  snapshot_date: "快照日期",
  platform: "平台",
  kind: "类型",
  status: "状态",
  task_status: "任务状态",
  view: "视图",
  module: "模块",
}
const pages = new Map<string, string>(
  NAV_ITEMS.flatMap((group) =>
    group.items.map((item) => [item.href, item.label] as const)
  )
)
pages.set("/access-logs", "访问审计日志")
pages.set("/auth/admin/access-logs", "访问审计日志")
pages.set("/auth/admin/users", "用户管理")
pages.set("/account-settings", "个人设置")
pages.set("/admin/mcp-tokens", "MCP 令牌管理")
pages.set("/stock-alerts/brand-rules", "规则管理")
pages.set("/inventory/import-template/tasks/{task_id}", "经营历程导入")
pages.set("/inventory/import-purchase/tasks/{task_id}", "采购单导入")
pages.set("/inventory/export/jobs/{job_id}", "库存导出任务")
pages.set("/inventory/export/jobs/{job_id}/download", "下载库存导出文件")
pages.set("/export", "商品信息档案导出")

const beijing = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})

type BrandLabel = (code: string) => string

function describe(value: unknown, brandLabel?: BrandLabel, field = ""): string {
  if (value == null || value === "") return "—"
  if (value === "[redacted]") return "已脱敏"
  if (field === "task_status" && typeof value === "string")
    return taskStates[value] ?? value
  if (Array.isArray(value))
    return value.map((item) => describe(item, brandLabel, field)).join("、")
  if (field === "brand_scope" && value === "other") return "其他品牌"
  if (
    brandLabel &&
    typeof value === "string" &&
    ["brand", "brands", "brand_scope"].includes(field)
  )
    return brandLabel(value)
  if (typeof value !== "object") return String(value)
  return Object.entries(value)
    .map(([key, item]) => {
      const text = describe(item, brandLabel, key)
      if ((key === "brand" || key === "brands") && item === "all") return text
      return `${labels[key] ?? key} ${text}`
    })
    .join(" · ")
}

function summary(row: AccessLogItem, brandLabel: BrandLabel) {
  const { details, route } = row
  const path = String(details.page_path ?? route)
  const page = pages.get(path)
  if (row.event_type === "page_view") {
    if (/^\/suppliers\/\d+\/ledger$/.test(path))
      return `应付款明细账本 · 供应商 #${path.split("/")[2]}`
    if (path.startsWith("/purchase-orders/"))
      return `采购单明细 #${path.split("/")[2]}`
    return page ?? path
  }
  if (row.event_type === "login")
    return details.attempted_username ? "未通过账号验证" : "用户名和密码登录"
  if (row.event_type === "logout") return "退出系统"
  if (row.event_type === "feishu_start")
    return details.mode === "bind" ? "申请绑定飞书账号" : "申请飞书登录"
  if (details.result)
    return feishuResults[String(details.result)] ?? describe(details.result)
  const fields =
    details.filters && typeof details.filters === "object"
      ? details.filters
      : details
  const important = Object.fromEntries(
    Object.entries(fields).filter(
      ([key]) =>
        ![
          "page",
          "page_size",
          "sort_by",
          "sort_direction",
          "operation_log_ids",
        ].includes(key)
    )
  )
  const target =
    row.event_type === "supplier_search" ? "应付款明细账本" : (page ?? route)
  return [target, describe(important, brandLabel)].filter(Boolean).join(" · ")
}

function LogRow({
  row,
  brands,
}: {
  row: AccessLogItem
  brands: AccessLogPage["brand_labels"]
}) {
  const [expanded, setExpanded] = useState(false)
  const attempted = row.details.attempted_username
  const identity =
    row.display_name ||
    row.username ||
    (attempted ? describe(attempted) : "身份未确认")
  const subtitle = attempted
    ? "尝试登录"
    : row.display_name
      ? row.username
      : null
  function brandLabel(code: string) {
    if (code === "all") return "全部品牌"
    const name = Object.hasOwn(brands, code)
      ? brands[code]
      : code.startsWith("supplier_brand_")
        ? "未识别品牌"
        : code
    return row.route === "/products" || row.route.startsWith("/products/")
      ? getProductArchiveBrandLabel(code, name)
      : name
  }
  const description = summary(row, brandLabel)
  const time = beijing.format(new Date(row.created_at)).replaceAll("/", "-")
  return (
    <Fragment>
      <tr
        className={cn(
          "border-b hover:bg-muted/40 max-xl:grid max-xl:grid-cols-[minmax(0,1fr)_auto] max-xl:items-center max-xl:gap-2 max-xl:p-3 xl:[&>td]:px-3 xl:[&>td]:py-2.5",
          expanded && "bg-muted/40"
        )}
      >
        <td className="col-start-2 row-start-2 text-xs whitespace-nowrap tabular-nums max-xl:text-right max-xl:text-muted-foreground">
          {time}
        </td>
        <td className="col-start-1 row-start-1 min-w-0">
          <div className="truncate font-medium" title={identity}>
            {identity}
          </div>
          {subtitle && (
            <div
              className="truncate text-xs text-muted-foreground"
              title={subtitle}
            >
              {subtitle}
            </div>
          )}
        </td>
        <td className="col-start-1 row-start-4 font-mono text-xs break-all">
          <span className="text-muted-foreground xl:hidden">IP </span>
          {row.client_ip || "—"}
        </td>
        <td className="col-start-1 row-start-2 whitespace-nowrap max-xl:text-xs">
          {events[row.event_type] ?? row.event_type}
        </td>
        <td
          className="col-span-2 row-start-3 text-muted-foreground max-xl:line-clamp-2 max-xl:break-all xl:truncate"
          title={description}
        >
          {description}
        </td>
        <td className="col-start-2 row-start-1 max-xl:text-right">
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap",
              row.outcome === "success"
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : row.outcome === "failed"
                  ? "bg-destructive/10 text-destructive"
                  : row.outcome === "skipped"
                    ? "bg-muted text-muted-foreground"
                    : "bg-amber-500/10 text-amber-800 dark:text-amber-300"
            )}
          >
            {outcomes[row.outcome] ?? row.outcome}
          </span>
        </td>
        <td className="col-start-2 row-start-4 text-right xl:sticky xl:right-0 xl:bg-card">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            aria-label={`${expanded ? "收起" : "查看"}日志 #${row.id} 详情`}
            onClick={() => setExpanded(!expanded)}
          >
            详情
            <ChevronDown
              className={cn(
                "size-3.5 transition-transform",
                expanded && "rotate-180"
              )}
            />
          </Button>
        </td>
      </tr>
      {expanded && (
        <tr className="border-b bg-muted/20 max-xl:block">
          <td colSpan={7} className="px-4 py-3 max-xl:block">
            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs leading-5">
              {Object.entries({
                日志编号: row.id,
                "账号 ID": row.user_id,
                部门: row.department_code,
                角色: row.role_code,
                请求: `${row.method} ${row.route}`,
                状态码: row.status_code,
                耗时: `${row.duration_ms} ms`,
                ...row.details,
              }).map(([field, value]) => (
                <div key={field} className="max-w-full min-w-0">
                  <dt className="text-muted-foreground">
                    {labels[field] ?? field}
                  </dt>
                  <dd className="break-all">
                    {field === "result"
                      ? (feishuResults[String(value)] ?? describe(value))
                      : describe(value, brandLabel, field)}
                  </dd>
                </div>
              ))}
            </dl>
          </td>
        </tr>
      )}
    </Fragment>
  )
}

function recentWeek() {
  return { date_start: beijingDate(-6), date_end: beijingDate() }
}

function initialFilters() {
  return { query: "", event_type: "", outcome: "", ...recentWeek() }
}

function storageSize(bytes: number | null) {
  if (bytes == null) return "暂不可用"
  const units = ["B", "KiB", "MiB", "GiB", "TiB"]
  const index = Math.min(
    units.length - 1,
    Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024))
  )
  return `${(bytes / 1024 ** index).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} ${units[index]}`
}

function AuditGrowth({ snapshot }: { snapshot: AccessLogSnapshot }) {
  const days = snapshot.daily_counts
  if (!days?.length) return null
  const sum = days.reduce((total, day) => total + day.count, 0)
  const max = Math.max(1, ...days.map((day) => day.count))
  return (
    <details
      className="group/growth border-b bg-muted/20 text-xs"
      aria-label="日志增长统计"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-5 gap-y-2 px-3 py-2.5 text-muted-foreground select-none sm:px-4 [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center gap-1 font-medium text-foreground">
          <ChevronDown className="size-3.5 transition-transform group-open/growth:rotate-180" />
          全系统日志
        </span>
        <span>
          今日新增{" "}
          <strong className="text-foreground tabular-nums">
            {days[days.length - 1].count.toLocaleString("zh-CN")}
          </strong>{" "}
          条
        </span>
        <span>
          近 7 天{" "}
          <strong className="text-foreground tabular-nums">
            {sum.toLocaleString("zh-CN")}
          </strong>{" "}
          条
        </span>
        <span>
          全表占用（含索引）{" "}
          <strong className="text-foreground tabular-nums">
            {storageSize(snapshot.storage_bytes)}
          </strong>
        </span>
      </summary>
      <div className="px-3 pt-1 pb-3 sm:px-4">
        <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-4">
          {days.map((day) => (
            <div
              key={day.date}
              className="flex items-center gap-2 tabular-nums"
            >
              <time dateTime={day.date} className="text-muted-foreground">
                {day.date.slice(5)}
              </time>
              <div
                aria-hidden="true"
                className="h-1.5 grow overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-primary/65"
                  style={{ width: `${(day.count / max) * 100}%` }}
                />
              </div>
              <span>{day.count.toLocaleString("zh-CN")} 条</span>
            </div>
          ))}
        </div>
        <p className="mt-3 text-muted-foreground">
          按北京时间统计每日新增，包含今天，不受列表筛选影响。全表占用包含全部历史日志及索引。
        </p>
      </div>
    </details>
  )
}
type Params = Parameters<typeof listAccessLogs>[0]

function AccessLogList() {
  const [draft, setDraft] = useState(initialFilters)
  const [params, setParams] = useState<Params>({
    ...draft,
    page: 1,
    page_size: 50,
  })
  const [result, setResult] = useState<{
    params: Params
    data?: AccessLogPage
    error?: string
  }>()
  const [validation, setValidation] = useState("")
  const [rollingWeek, setRollingWeek] = useState(true)
  const current = result?.params === params ? result : undefined
  const data = current?.data
  const snapshot = result?.data
  const totalPages = Math.max(
    1,
    Math.ceil((data?.total ?? 0) / params.page_size)
  )

  useEffect(() => {
    const controller = new AbortController()
    listAccessLogs(params, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult({ params, data })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            params,
            error: error instanceof Error ? error.message : "日志加载失败",
          })
      })
    return () => controller.abort()
  }, [params])

  function apply(filters: ReturnType<typeof initialFilters>) {
    if (
      filters.date_start &&
      filters.date_end &&
      filters.date_start > filters.date_end
    ) {
      setValidation("开始日期不能晚于结束日期")
      return
    }
    setValidation("")
    const week = recentWeek()
    setRollingWeek(
      filters.date_start === week.date_start &&
        filters.date_end === week.date_end
    )
    setParams({
      ...filters,
      query: filters.query.trim(),
      page: 1,
      page_size: params.page_size,
    })
  }

  function navigate(page: number, pageSize = params.page_size) {
    if (!data) return
    const { snapshot_id, total, daily_counts, storage_bytes, brand_labels } =
      data
    setParams({
      ...params,
      page,
      page_size: pageSize,
      snapshot: {
        snapshot_id,
        total,
        daily_counts,
        storage_bytes,
        brand_labels,
      },
    })
  }

  function refresh() {
    const dates = rollingWeek ? recentWeek() : {}
    if (
      draft.date_start === params.date_start &&
      draft.date_end === params.date_end
    ) {
      setDraft({ ...draft, ...dates })
    }
    setParams({ ...params, ...dates, snapshot: undefined, page: 1 })
  }

  return (
    <div className="app-page">
      <div className="app-content-wide min-w-0 gap-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
            <h1 className="page-title">访问审计日志</h1>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-4" />
              仅超级管理员可见
            </span>
          </div>
          <Button
            variant="outline"
            type="button"
            disabled={!current}
            onClick={refresh}
          >
            <RefreshCw className={cn(!current && "animate-spin")} />
            刷新
          </Button>
        </header>
        <section className="surface-panel min-w-0 overflow-hidden">
          {snapshot && <AuditGrowth snapshot={snapshot} />}
          <form
            className="grid grid-cols-2 items-end gap-3 border-b p-3 sm:grid-cols-[minmax(0,1fr)_minmax(8rem,0.5fr)_minmax(9rem,0.5fr)] sm:p-4 xl:grid-cols-[minmax(13rem,2fr)_minmax(8rem,1fr)_minmax(7rem,1fr)_minmax(20rem,2fr)_auto]"
            onSubmit={(event) => {
              event.preventDefault()
              apply(draft)
            }}
          >
            <label className="col-span-2 grid min-w-0 gap-1.5 text-xs font-medium sm:col-span-1">
              关键词
              <Input
                type="search"
                maxLength={128}
                placeholder="账号、姓名、IP、路径或搜索内容"
                value={draft.query}
                onChange={(event) =>
                  setDraft({ ...draft, query: event.target.value })
                }
              />
            </label>
            <label className="grid min-w-0 gap-1.5 text-xs font-medium">
              事件类型
              <Select
                value={draft.event_type}
                onChange={(event) =>
                  setDraft({ ...draft, event_type: event.target.value })
                }
              >
                <option value="">全部事件</option>
                {Object.entries(events).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>
            </label>
            <label className="grid min-w-0 gap-1.5 text-xs font-medium">
              操作结果
              <Select
                value={draft.outcome}
                onChange={(event) =>
                  setDraft({ ...draft, outcome: event.target.value })
                }
              >
                <option value="">全部结果</option>
                {Object.entries(outcomes).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>
            </label>
            <div className="col-span-2 grid min-w-0 gap-1.5 text-xs font-medium xl:col-span-1">
              <div className="flex flex-wrap items-center justify-between gap-1">
                日期范围（北京时间）
                <div className="flex gap-2 text-muted-foreground">
                  <button
                    type="button"
                    className="cursor-pointer hover:text-foreground hover:underline"
                    onClick={() => {
                      const filters = { ...draft, ...recentWeek() }
                      setDraft(filters)
                      apply(filters)
                    }}
                  >
                    近 7 天
                  </button>
                  <button
                    type="button"
                    className="cursor-pointer hover:text-foreground hover:underline"
                    onClick={() => {
                      const filters = { ...draft, date_start: "", date_end: "" }
                      setDraft(filters)
                      apply(filters)
                    }}
                  >
                    全部日期
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5 max-[370px]:grid-cols-1">
                <DatePicker
                  className="pl-2 text-xs"
                  aria-label="开始日期"
                  min="1970-01-01"
                  value={draft.date_start}
                  onValueChange={(date_start) =>
                    setDraft({ ...draft, date_start })
                  }
                />
                <span className="text-muted-foreground max-[370px]:hidden">
                  至
                </span>
                <DatePicker
                  className="pl-2 text-xs"
                  aria-label="结束日期"
                  min="1970-01-01"
                  value={draft.date_end}
                  onValueChange={(date_end) => setDraft({ ...draft, date_end })}
                />
              </div>
            </div>
            <div className="col-span-2 flex justify-end gap-2 sm:col-span-1 max-sm:[&>button]:flex-1">
              <Button size="lg" type="submit">
                <Search />
                查询
              </Button>
              <Button
                size="lg"
                type="button"
                variant="outline"
                onClick={() => {
                  const filters = initialFilters()
                  setDraft(filters)
                  apply(filters)
                }}
              >
                重置
              </Button>
            </div>
          </form>
          {validation && (
            <p role="alert" className="px-4 py-2 text-sm text-destructive">
              {validation}
            </p>
          )}
          {!current ? (
            <p
              role="status"
              className="py-16 text-center text-sm text-muted-foreground"
            >
              正在加载审计日志…
            </p>
          ) : !data ? (
            <div
              role="alert"
              className="flex items-center justify-center gap-3 px-4 py-14 text-sm"
            >
              {current.error}
              <Button
                variant="outline"
                onClick={() => setParams({ ...params })}
              >
                重试
              </Button>
            </div>
          ) : (
            <>
              <div className="max-h-[max(22rem,calc(100dvh-22rem))] overflow-auto">
                <table
                  className="w-full table-fixed text-left text-sm max-xl:block"
                  aria-label="访问审计日志列表"
                >
                  <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground max-xl:sr-only">
                    <tr className="[&>th]:px-3 [&>th]:py-3 [&>th]:font-medium">
                      <th className="w-44">时间（北京时间）</th>
                      <th className="w-36">姓名 / 账号</th>
                      <th className="w-36">来源 IP</th>
                      <th className="w-28">事件类型</th>
                      <th>访问内容</th>
                      <th className="w-24">操作结果</th>
                      <th className="sticky right-0 w-24 bg-muted text-right">
                        详情
                      </th>
                    </tr>
                  </thead>
                  <tbody className="max-xl:block">
                    {data.items.map((row) => (
                      <LogRow
                        key={row.id}
                        row={row}
                        brands={data.brand_labels ?? {}}
                      />
                    ))}
                    {!data.items.length && (
                      <tr className="max-xl:block">
                        <td
                          colSpan={7}
                          className="py-16 text-center text-muted-foreground max-xl:block"
                        >
                          没有符合条件的审计日志
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <footer className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground">
                <div className="flex items-center gap-3 max-sm:w-full max-sm:justify-between">
                  <span>共 {data.total.toLocaleString("zh-CN")} 条</span>
                  <Select
                    aria-label="每页条数"
                    className="h-8 w-auto py-0 text-xs"
                    value={params.page_size}
                    onChange={(event) =>
                      navigate(1, Number(event.target.value))
                    }
                  >
                    {[20, 50, 100].map((size) => (
                      <option value={size} key={size}>
                        每页 {size} 条
                      </option>
                    ))}
                  </Select>
                </div>
                <nav
                  aria-label="日志分页"
                  className="flex items-center gap-3 max-sm:w-full max-sm:justify-between"
                >
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={params.page <= 1}
                    onClick={() => navigate(params.page - 1)}
                  >
                    <ChevronLeft />
                    上一页
                  </Button>
                  <span className="tabular-nums">
                    {params.page} / {totalPages}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={params.page >= totalPages}
                    onClick={() => navigate(params.page + 1)}
                  >
                    下一页
                    <ChevronRight />
                  </Button>
                </nav>
              </footer>
            </>
          )}
        </section>
      </div>
    </div>
  )
}

export function AccessLogsPage() {
  const { user, loading, hasPermission } = useAuth()
  if (loading)
    return (
      <p role="status" className="p-6">
        正在确认管理权限…
      </p>
    )
  if (!user || !canViewAccessLogs(user) || !hasPermission("system.admin")) {
    return (
      <p role="alert" className="p-6 text-muted-foreground">
        仅超级管理员可以查看访问审计日志
      </p>
    )
  }
  return <AccessLogList key={user.id} />
}
