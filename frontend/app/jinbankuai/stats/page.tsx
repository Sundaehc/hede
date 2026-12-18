"use client"

import { useEffect, useState, type ReactNode } from "react"
import { RefreshCw } from "lucide-react"

import { Skeleton } from "@/components/jinbankuai/ui/skeleton"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ApiError, statsBuyerSelection, statsNodes } from "@/lib/jinbankuai/api"

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 })
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 })

function useStats<T>(load: (options: { signal: AbortSignal }) => Promise<T[]>) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ rows: T[]; error?: string } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void load({ signal }).then((rows) => {
      if (!Array.isArray(rows)) throw new Error()
      if (!signal.aborted) setResult({ rows })
    }).catch((error: unknown) => {
      if (!signal.aborted) {
        setResult({ rows: [], error: error instanceof ApiError ? error.message : "统计数据加载失败，请重试" })
      }
    })
    return () => controller.abort()
  }, [attempt, load])

  function refresh() {
    setResult(null)
    setAttempt((current) => current + 1)
  }

  return { rows: result?.rows ?? [], loading: !result, error: result?.error, refresh }
}

function StatsTable({ title, description, columns, stats, children }: {
  title: string
  description: string
  columns: string[]
  stats: ReturnType<typeof useStats>
  children: ReactNode
}) {
  return (
    <section className="table-panel min-w-0" aria-label={title} aria-busy={stats.loading}>
      <header className="border-b px-5 py-4">
        <h2 className="font-semibold">{title}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </header>
      {stats.loading ? (
        <div role="status" className="space-y-3 p-5">
          <span className="sr-only">正在加载{title}</span>
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-4/5" />
          <Skeleton className="h-5 w-3/5" />
        </div>
      ) : stats.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-3 px-5 py-8 text-sm">
          <span className="text-destructive">{stats.error}</span>
          <Button variant="outline" onClick={stats.refresh}>重新加载</Button>
        </div>
      ) : !stats.rows.length ? (
        <p className="py-10 text-center text-sm text-muted-foreground">暂无{title}数据</p>
      ) : (
        <Table aria-label={title} containerClassName="max-h-[28rem]" className="tabular whitespace-nowrap">
          <TableHeader className="sticky top-0 z-10 bg-muted">
            <TableRow>
              {columns.map((label) => (
                <TableHead key={label} scope="col" className="px-5 text-right text-xs first:sticky first:left-0 first:bg-muted first:text-left">
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody className="[&_td]:px-5 [&_td]:py-3 [&_td]:text-right [&_th]:sticky [&_th]:left-0 [&_th]:bg-card [&_th]:px-5 [&_th]:text-left [&_th]:font-medium">
            {children}
          </TableBody>
        </Table>
      )}
    </section>
  )
}

function MetricBar({ fraction, children }: { fraction: number; children: ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-3">
      <span aria-hidden="true" className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-muted sm:block">
        <span className="block h-full rounded-full bg-sky-600 dark:bg-sky-400" style={{ width: `${fraction * 100}%` }} />
      </span>
      <span className="min-w-16 font-medium">{children}</span>
    </div>
  )
}

export default function StatsPage() {
  const nodes = useStats(statsNodes)
  const buyers = useStats(statsBuyerSelection)
  const maxStyles = Math.max(1, ...nodes.rows.map((row) => row.count))

  return (
    <div className="app-content min-w-0">
      <header className="page-header">
        <div>
          <h1 className="page-title">进板块统计</h1>
          <p className="page-subtitle">查看各环节累计处理的款数、耗时和买手选款转化情况</p>
        </div>
        <Button variant="outline" onClick={() => { nodes.refresh(); buyers.refresh() }} disabled={nodes.loading && buyers.loading}>
          <RefreshCw aria-hidden="true" className={nodes.loading || buyers.loading ? "motion-safe:animate-spin" : ""} />
          刷新
        </Button>
      </header>

      <StatsTable
        title="流程节点统计"
        description="同一款多次流经同一节点只计一款，任务按实际记录数统计。"
        columns={["节点", "流经款数", "任务数", "平均耗时（天）", "最长耗时（整天）"]}
        stats={nodes}
      >
        {nodes.rows.map((row) => (
          <TableRow key={row.node_name}>
            <th scope="row">{row.node_name}</th>
            <TableCell><MetricBar fraction={row.count / maxStyles}>{number.format(row.count)}</MetricBar></TableCell>
            <TableCell>{row.task_rows == null ? "—" : number.format(row.task_rows)}</TableCell>
            <TableCell>{row.avg_days == null ? "—" : number.format(Number(row.avg_days))}</TableCell>
            <TableCell>{row.max_days == null ? "—" : number.format(row.max_days)}</TableCell>
          </TableRow>
        ))}
      </StatsTable>

      <StatsTable
        title="买手选款转化"
        description="按选款表中的买手汇总。下单确认率为确认下单数占提交数的比例。"
        columns={["买手", "提交数", "一级通过", "二级通过", "确认下单", "下单确认率"]}
        stats={buyers}
      >
        {buyers.rows.map((row) => (
          <TableRow key={row.buyer}>
            <th scope="row">{row.buyer || "未填写"}</th>
            <TableCell>{number.format(row.submitted)}</TableCell>
            <TableCell>{number.format(row.passed_1)}</TableCell>
            <TableCell>{number.format(row.passed_2)}</TableCell>
            <TableCell>{number.format(row.ordered)}</TableCell>
            <TableCell>{row.order_rate == null ? "—" : (
              <MetricBar fraction={row.order_rate}>{percent.format(row.order_rate)}</MetricBar>
            )}</TableCell>
          </TableRow>
        ))}
      </StatsTable>
    </div>
  )
}
