"use client"

import { ActivityLogButton } from "@/components/jinbankuai/activity-log"
import "../mobile-records.css"

import { displayStyleNo, showDate } from "@/lib/jinbankuai/style-detail"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { RefreshCw } from "lucide-react"

import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button } from "@/components/ui/button"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"
import { StyleImageThumbnail } from "@/components/jinbankuai/style-image-thumbnail"
import { ProductCardImage, ProductCardStatus, StyleCardGrid, StyleListCard, StyleViewToggle, type StyleListMode } from "@/components/jinbankuai/style-list-view"
import { OwnerBadges } from "@/components/jinbankuai/owner-badges"
import { OverdueHours } from "@/components/jinbankuai/overdue-hours"
import { TaskBusinessLink } from "@/components/jinbankuai/task-business-link"
import { TaskStepLinkDialog } from "@/components/jinbankuai/task-step-link-dialog"
import { TaskFlowSteps } from "@/components/jinbankuai/task-flow-steps"
import { TaskNodeDecisionDialog } from "@/components/jinbankuai/task-node-decision-dialog"
import { TaskApprovalDialog } from "@/components/jinbankuai/task-approval-dialog"
import {
  canCompleteTask,
  TaskCompleteDialog,
} from "@/components/jinbankuai/task-complete-dialog"
import { ApiError, listTaskAssignees, listTaskSteps } from "@/lib/jinbankuai/api"
import { isArchiveNode, show, showNodeName } from "@/lib/jinbankuai/fields"
import { showHours } from "@/lib/jinbankuai/flow-timing"
import { getTaskBusinessEntry, isMaterialsCollectionTask } from "@/lib/jinbankuai/task-business-entry"
import { isProcurementWork } from "@/lib/jinbankuai/procurement-work"
import { getApprovalNode, getTaskApprovalTarget, readPendingTaskApproval, type PendingTaskApproval, type TaskApprovalTarget } from "@/lib/jinbankuai/task-approval"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import type {
  TaskItem,
  TaskScope,
  TaskStepItem,
  TaskStepPage,
  TaskStepView,
} from "@/lib/jinbankuai/types"

const PAGE_SIZE = 20
const inputClassName =
  "border-border bg-background focus-visible:ring-ring h-9 rounded-lg border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"

type TaskView = TaskStepView | "all"
const TASK_VIEWS: { key: TaskView; label: string }[] = [
  { key: "active", label: "进行中" },
  { key: "overdue", label: "超期" },
  { key: "review", label: "待核对" },
  { key: "all", label: "全部状态" },
]

interface TaskQuery {
  view: TaskView
  style_no: string
  page: number
  node_no?: string
  scope: TaskScope
  assignee_open_id?: string
}

// Keep list state in this tab while returning from a product or business page.
const taskPageStates = new Map<string, { query: TaskQuery; draft: string; mode: StyleListMode }>()

function requestQuery(query: TaskQuery) {
  return {
    ...query,
    view: query.view === "all" ? undefined : query.view,
    style_no: query.style_no || undefined,
    page_size: PAGE_SIZE,
  }
}

function taskStyleHref(task: TaskStepItem, returnTo: string) {
  const key = task.is_archived === false && task.permanent_style_id ? task.permanent_style_id : task.style_no
  return `/jinbankuai/styles/${encodeURIComponent(key)}?${new URLSearchParams({ returnTo })}`
}

export default function TasksPage() {
  return (
    <Suspense
      fallback={
        <p role="status" className="text-muted-foreground p-5 text-sm">
          正在加载待办…
        </p>
      }
    >
      <TasksRoute />
    </Suspense>
  )
}

function TasksRoute() {
  const searchParams = useSearchParams()
  const { state: session } = useAuthSession()
  const requestedStyle = searchParams.get("style_no")?.trim() ?? ""
  const requestedView = searchParams.get("view") === "review" ? "review" : "active"
  const lastAccount = useRef<string | null>(null)
  if (session.status === "authenticated") lastAccount.current = session.user.open_id
  if (!lastAccount.current) return null
  const stateKey = JSON.stringify([lastAccount.current, requestedStyle, requestedView])
  return <TasksContent key={stateKey} stateKey={stateKey} requestedStyle={requestedStyle} requestedView={requestedView} />
}

function TaskPerspectiveSelect({ openId, value, disabled, onChange }: {
  openId: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const load = useCallback((signal: AbortSignal) => listTaskAssignees({ signal }), [])
  const { result, refresh } = useReadResult(load)
  return (
    <div className="flex min-w-36 max-w-full flex-col gap-1">
      <label htmlFor="task-perspective" className="text-muted-foreground text-xs">待办视角</label>
      <select id="task-perspective" className={inputClassName} disabled={disabled}
        value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="mine">我的待办</option>
        <option value="all">全员待办</option>
        {result.status === "loading" && <option disabled>正在加载人员…</option>}
        {result.status === "success" && (
          <optgroup label="按负责人查看">
            {result.data.filter((person) => person.open_id !== openId).map((person) => (
              <option key={person.open_id} value={person.open_id}>
                {person.name}{person.department_name && ` · ${person.department_name}`}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {result.status === "error" && (
        <Button variant="ghost" disabled={disabled} onClick={refresh}>重新加载人员</Button>
      )}
    </div>
  )
}

function TasksContent({ stateKey, requestedStyle, requestedView }: {
  stateKey: string
  requestedStyle: string
  requestedView: TaskView
}) {
  const { state: session } = useAuthSession()
  const [saved] = useState(() => taskPageStates.get(stateKey))
  const [draft, setDraft] = useState(saved?.draft ?? requestedStyle)
  const [query, setQuery] = useState<TaskQuery>(() => saved?.query ?? {
    view: requestedView, style_no: requestedStyle, page: 1, scope: "mine",
  })
  const [mode, setMode] = useState<StyleListMode>(saved?.mode ?? "table")
  const [data, setData] = useState<TaskStepPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [imagePreview, setImagePreview] = useState<{ styleNo: string; url: string } | null>(null)
  const [taskToLink, setTaskToLink] = useState<TaskStepItem | null>(null)
  const [taskToComplete, setTaskToComplete] = useState<TaskItem | null>(null)
  const [nodeDecision, setNodeDecision] = useState<{
    task: TaskStepItem
    action: "advance" | "rollback"
  } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [approvalDialog, setApprovalDialog] = useState<{ task: TaskStepItem; target: TaskApprovalTarget } | "check" | null>(null)
  const [pendingApproval, setPendingApproval] = useState<PendingTaskApproval | null>(null)
  const [approvalStorage, setApprovalStorage] = useState<"loading" | "ready" | "error">("loading")
  const sequenceRef = useRef(0)
  const lastLoadedAt = useRef(0)
  const operationTrigger = useRef<HTMLButtonElement | null>(null)
  const locked =
    nodeDecision !== null ||
    taskToComplete !== null ||
    taskToLink !== null ||
    approvalDialog !== null

  const taskSupervisor = session.status === "authenticated" && session.user.can_view_all_tasks === true
    ? session.user
    : null
  const accountId = session.status === "authenticated" ? session.user.open_id : null
  const actions = session.status === "authenticated" ? session.user.allowed_actions : undefined
  const canAssign = actions?.includes("tasks:assign")
  const canComplete = canAssign || actions?.includes("tasks:complete")
  const canApprove = session.status === "authenticated" && session.user.can_approve_tasks
  const scopeAllowed = query.scope === "mine" || taskSupervisor !== null

  useEffect(() => {
    try {
      const pending = readPendingTaskApproval()
      setPendingApproval(pending?.accountId === accountId ? pending : null)
      setApprovalStorage(pending && pending.accountId !== accountId ? "error" : "ready")
    } catch {
      setApprovalStorage("error")
    }
  }, [accountId])

  useEffect(() => {
    if (!accountId) return
    if (!scopeAllowed) {
      setQuery((current) => ({ ...current, scope: "mine", assignee_open_id: undefined, page: 1 }))
      return
    }
    taskPageStates.set(stateKey, { query, draft, mode })
  }, [accountId, scopeAllowed, stateKey, query, draft, mode])

  function closeOperation() {
    setTaskToLink(null)
    setNodeDecision(null)
    setTaskToComplete(null)
    setApprovalDialog(null)
    requestAnimationFrame(() => {
      const trigger = operationTrigger.current
      if (trigger?.isConnected && !trigger.disabled) {
        trigger.focus({ preventScroll: true })
      } else {
        document.getElementById("task-style-no")?.focus({ preventScroll: true })
      }
    })
  }

  useEffect(() => {
    if (!accountId || !scopeAllowed) return
    const controller = new AbortController()
    const sequence = ++sequenceRef.current
    setLoading(true)
    setData(null)
    setError(null)

    void listTaskSteps(requestQuery(query), { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted || sequence !== sequenceRef.current)
          return
        const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE))
        if (query.page > lastPage) {
          setQuery((current) => ({ ...current, page: lastPage }))
          return
        }
        lastLoadedAt.current = Date.now()
        setData(result)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || sequence !== sequenceRef.current)
          return
        setError(
          cause instanceof ApiError ? cause.message : "任务加载失败，请重试",
        )
      })
      .finally(() => {
        if (!controller.signal.aborted && sequence === sequenceRef.current) {
          setLoading(false)
        }
      })

    return () => {
      controller.abort()
      sequenceRef.current += 1
    }
  }, [accountId, scopeAllowed, query, refreshVersion])

  function changeQuery(nextQuery: TaskQuery) {
    if (locked) return
    sequenceRef.current += 1
    setLoading(true)
    setData(null)
    setError(null)
    setQuery(nextQuery)
  }

  const refresh = useCallback(() => {
    if (locked) return
    sequenceRef.current += 1
    setLoading(true)
    setData(null)
    setError(null)
    setRefreshVersion((version) => version + 1)
  }, [locked])

  useEffect(() => {
    function refreshOnReturn() {
      if (accountId && scopeAllowed && !loading && document.visibilityState === "visible" &&
        Date.now() - lastLoadedAt.current >= 60_000) refresh()
    }
    document.addEventListener("visibilitychange", refreshOnReturn)
    window.addEventListener("focus", refreshOnReturn)
    return () => {
      document.removeEventListener("visibilitychange", refreshOnReturn)
      window.removeEventListener("focus", refreshOnReturn)
    }
  }, [accountId, scopeAllowed, loading, refresh])

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked) return
    changeQuery({ ...query, style_no: draft.trim(), page: 1 })
  }

  function reset() {
    if (locked) return
    setDraft("")
    changeQuery({ ...query, style_no: "", node_no: undefined, page: 1 })
  }

  function changePerspective(value: string) {
    const scope = value === "mine" || value === "all" ? value : "person"
    changeQuery({ ...query, scope, assignee_open_id: scope === "person" ? value : undefined, page: 1 })
  }

  const currentData = scopeAllowed ? data : null
  const items = loading || error ? [] : (currentData?.items ?? [])
  const total = currentData?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const hasResult = !loading && error === null && currentData !== null
  const rangeStart = items.length === 0 ? 0 : (query.page - 1) * PAGE_SIZE + 1
  const rangeEnd = items.length === 0 ? 0 : rangeStart + items.length - 1
  const counts = currentData?.node_counts
  const allCount = counts?.reduce((sum, node) => sum + node.count, 0)
  const hasFilters = Boolean(query.style_no || query.node_no)
  const viewLabel = TASK_VIEWS.find((view) => view.key === query.view)?.label
  const routeParams = new URLSearchParams()
  if (requestedStyle) routeParams.set("style_no", requestedStyle)
  if (requestedView === "review") routeParams.set("view", "review")
  const returnTo = routeParams.size ? `/jinbankuai/tasks?${routeParams}` : "/jinbankuai/tasks"

  async function refreshAfterWrite() {
    const sequence = ++sequenceRef.current
    const result = await listTaskSteps(requestQuery(query))
    if (sequence !== sequenceRef.current) return
    const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE))
    if (query.page > lastPage) {
      setLoading(true)
      setData(null)
      setError(null)
      setQuery({ ...query, page: lastPage })
      return
    }
    lastLoadedAt.current = Date.now()
    setData(result)
    setError(null)
  }

  function taskActions(task: TaskStepItem, styleNo: string) {
    if (task.business_status === "待核对")
      return <div className="flex flex-col items-start gap-1 md:items-end">
        <p className="text-muted-foreground max-w-64 text-xs whitespace-normal">{task.business?.waiting_reason}</p>
        <Link prefetch={false} href={taskStyleHref(task, returnTo)} className="text-primary text-sm underline-offset-4 hover:underline">查看款详情</Link>
      </div>
    if (query.scope !== "mine")
      return <span className="text-muted-foreground text-xs">仅供查看</span>
    if (task.business?.capability === "historical")
      return <span className="text-muted-foreground text-xs">历史记录 · 仅供查看</span>
    if (!task.is_actionable) return <span className="text-muted-foreground">—</span>
    const approvalTarget = getTaskApprovalTarget(task)
    return <>
      {isArchiveNode(task.node) ? (
      <span className="text-muted-foreground text-xs">由外部系统办理</span>
    ) : isProcurementWork(task.node) ? (
      <span className="text-muted-foreground text-xs">等待系统核验采购单</span>
    ) : task.node === "拍照样" ? (
      <span className="text-muted-foreground text-xs">{task.business?.waiting_reason ?? "等待样品表登记拍照样到样日期"}</span>
    ) : task.workflow_version === 2 && task.node === "条码预打" ? (
      <span className="text-muted-foreground text-xs">{task.business?.waiting_reason ?? "等待核验采购首单的摘要修改记录"}</span>
    ) : isMaterialsCollectionTask(task) ? (
      getTaskBusinessEntry(task) ? (
        <TaskBusinessLink task={task} disabled={locked} />
      ) : (
        <span className="text-muted-foreground text-xs">
          {task.status === "已完成" || task.status === "已取消" ? "—" : "当前不可办理"}
        </span>
      )
    ) : task.workflow_version === 2 && (
      (task.node === "登记QC" && task.link_status === "node_level") ||
      (task.node === "定价" && ["linked", "node_level"].includes(task.link_status ?? "")) ||
      (getTaskBusinessEntry(task) && task.link_status === "node_level" && task.business?.capability === "review_decision")
    ) ? (
      <TaskBusinessLink task={task} disabled={locked} />
    ) : approvalTarget && !canApprove ? (
      <span className="text-muted-foreground text-xs">仅供查看</span>
    ) : approvalTarget ? (
      approvalStorage === "error" ? (
        <span className="text-muted-foreground text-xs">无法读取待核对记录</span>
      ) : (
        <Button variant="outline" disabled={locked || Boolean(pendingApproval) || approvalStorage !== "ready"}
          onClick={(event) => {
            operationTrigger.current = event.currentTarget
            setNotice(null)
            setApprovalDialog({ task, target: approvalTarget })
          }}
          aria-label={`查看 ${styleNo} 的${showNodeName(task.node)}详情`}>
          查看详情
        </Button>
      )
    ) : task.node_no === "03A" || task.node === "三方审版" ||
      (task.workflow_version === 2 && (["07A", "07B", "11", "12"].includes(task.node_no ?? "") || task.business?.capability === "task_approval")) ? (
      <span className="text-muted-foreground text-xs">{task.workflow_version === 2 ? "待核对任务记录" : "历史流程待核对"}</span>
    ) : (task.workflow_version === 2 && ["import_materials", "review_decision", "record_evidence", "await_source"].includes(task.business?.capability ?? "")) || (["视觉制作", "质检"].includes(task.node) && task.link_status === "linked") || task.node_no === "03" || task.node === "审版" || task.node === "初次审核" ? (
      <span className="text-muted-foreground text-xs">{task.workflow_version === 2 ? (task.business?.capability === "await_source" ? "等待真实业务结果" : "业务办理入口待接入") : "历史流程待核对接入"}</span>
    ) : task.link_status === "unlinked" ? (
      <div className="flex flex-col items-end gap-1">
        <Button
          variant="outline"
          disabled={locked || !canAssign}
          onClick={(event) => {
            operationTrigger.current = event.currentTarget
            setTaskToLink(task)
          }}
          aria-label={`核对 ${styleNo} 的历史任务 ${task.task_id} 并关联步骤`}
        >
          核对关联步骤
        </Button>
        <span className="text-muted-foreground text-xs">
          未关联，暂不可办理
        </span>
      </div>
    ) : getTaskBusinessEntry(task) ? (
      <TaskBusinessLink task={task} disabled={locked} />
    ) : canCompleteTask(task) && !canComplete ? (
      <span className="text-muted-foreground text-xs">仅供查看</span>
    ) : canCompleteTask(task) ? (
      <div className="flex flex-wrap items-center gap-2 md:justify-end">
        {actions?.includes("styles:edit") && !(task.node_no === "03" && task.link_status === "linked") && <Button
          variant="outline"
          disabled={locked}
          onClick={(event) => {
            if (locked) return
            operationTrigger.current = event.currentTarget
            setNotice(null)
            setNodeDecision({ task, action: "advance" })
          }}
          aria-label={`查看 ${styleNo} 的${showNodeName(task.node)}详情`}
        >
          查看详情
        </Button>}
        {actions?.includes("styles:edit") && !(task.node_no === "03" && task.link_status === "linked") && <Button
          variant="ghost"
          disabled={locked}
          onClick={(event) => {
            if (locked) return
            operationTrigger.current = event.currentTarget
            setNotice(null)
            setNodeDecision({ task, action: "rollback" })
          }}
          aria-label={`拒绝 ${styleNo} 的节点`}
        >
          拒绝
        </Button>}
        <Button
          variant="ghost"
          disabled={locked}
          onClick={(event) => {
            if (locked) return
            operationTrigger.current = event.currentTarget
            setNotice(null)
            setTaskToComplete(task)
          }}
          aria-label={`完成 ${styleNo} 的${showNodeName(task.node)}任务`}
        >
          完成任务
        </Button>
      </div>
    ) : (
      <span className="text-muted-foreground">—</span>
    )}
    </>
  }

  return (
    <div className="app-content-wide min-w-0" aria-busy={loading}>
      <header className="page-header">
        <div className="min-w-0">
          <h1 className="page-title">我的待办</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <ActivityLogButton module="tasks" title="待办操作记录" />
          <Button variant="outline" disabled={locked || loading} onClick={refresh}>
            <RefreshCw aria-hidden="true" className="size-4" />刷新
          </Button>
        </div>
      </header>

      <section className="surface-panel p-4" aria-label="任务查询条件">
        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="任务状态">
          {TASK_VIEWS.map(({ key, label }) => (
            <Button key={key} variant={query.view === key ? "default" : "outline"}
              aria-pressed={query.view === key} disabled={locked}
              onClick={() => {
                if (query.view !== key) changeQuery({ ...query, view: key, node_no: undefined, page: 1 })
              }}>
              {label}
            </Button>
          ))}
        </div>
        <form onSubmit={search} className="task-search-form flex flex-wrap items-end gap-3">
          {taskSupervisor && (
            <TaskPerspectiveSelect
              openId={taskSupervisor.open_id}
              value={query.assignee_open_id ?? query.scope}
              disabled={locked}
              onChange={changePerspective}
            />
          )}
          <div className="flex min-w-44 flex-1 flex-col gap-1 sm:max-w-72">
            <label
              htmlFor="task-style-no"
              className="text-muted-foreground text-xs"
            >
              款号或永久身份号
            </label>
            <input
              id="task-style-no"
              disabled={locked}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              className={inputClassName}
            />
          </div>
          <div className="flex gap-2 sm:ml-auto">
            <Button type="submit" disabled={locked}>
              查询
            </Button>
            <Button variant="outline" disabled={locked || (!hasFilters && !draft)} onClick={reset}>
              清除筛选
            </Button>
          </div>
        </form>
      </section>

      <section className="surface-panel px-4 py-3 text-sm" aria-live="polite">
        {loading || !scopeAllowed ? (
          <p className="text-muted-foreground">正在加载任务…</p>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <p className="text-danger">待办加载失败。{error}</p>
            <Button variant="outline" disabled={locked} onClick={refresh}>
              重试
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
            <p>
              {query.view === "active" ? "进行中（含超期）" : viewLabel}，共{" "}
              <strong className="tabular">{total}</strong> 条任务
              {query.style_no && <span className="text-muted-foreground ml-2 break-all">款号或身份号 {query.style_no}</span>}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <StyleViewToggle mode={mode} onChange={setMode} disabled={locked} />
              <Button variant="outline" disabled title="批量审批暂未开放">批量审批</Button>
            </div>
          </div>
        )}
      </section>

      {counts && allCount !== undefined && allCount > 0 && (
        <section className="surface-panel space-y-3 px-4 py-3" aria-labelledby="task-count-heading">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id="task-count-heading" className="text-sm font-semibold">各环节待办</h2>
            <p className="text-muted-foreground text-xs">按当前视角和查询条件统计，点击查看该环节</p>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5 2xl:grid-cols-7">
            {[{ node_no: "", node_name: "全部环节", count: allCount }, ...counts.filter((node) => node.count > 0 || node.node_no === query.node_no)].map((node) => {
              const active = (query.node_no ?? "") === node.node_no
              return <button key={node.node_no} type="button" aria-pressed={active} disabled={locked}
                onClick={() => { if (!active) changeQuery({ ...query, page: 1, node_no: node.node_no || undefined }) }}
                className={`focus-visible:ring-ring flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 ${active ? "border-primary bg-primary/10" : "border-border bg-card hover:bg-muted"}`}>
                <span className="min-w-0 [overflow-wrap:anywhere]">{showNodeName(node.node_name)}</span>
                <strong className="tabular shrink-0">{node.count}</strong>
              </button>
            })}
          </div>
        </section>
      )}

      {notice && (
        <p role="status" className="text-success text-sm">
          {notice}
        </p>
      )}
      {pendingApproval && (
        <div className="surface-panel flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
          <p>有一条{showNodeName(getApprovalNode(pendingApproval.nodeNo).name)}提交待核对。</p>
          <Button variant="outline" disabled={locked} onClick={(event) => {
            operationTrigger.current = event.currentTarget
            setNotice(null)
            setApprovalDialog("check")
          }}>核对提交结果</Button>
        </div>
      )}

      {hasResult && items.length === 0 && (
        <section className="surface-panel px-5 py-9 text-center text-sm" role="status">
          <h2 className="font-semibold">{hasFilters ? "没有符合筛选条件的任务" : query.scope === "mine" ? `你暂时没有${viewLabel === "全部状态" ? "" : viewLabel}的任务` : "这个视角暂时没有任务"}</h2>
          {hasFilters && <Button variant="outline" className="mt-3" disabled={locked} onClick={reset}>清除筛选</Button>}
          {!hasFilters && query.view === "active" && (
            <Button variant="outline" className="mt-3" disabled={locked}
              onClick={() => changeQuery({ ...query, view: "review", page: 1 })}>查看待核对</Button>
          )}
        </section>
      )}

      {items.length > 0 && (mode === "cards" ? (
        <StyleCardGrid label="待办款式卡片">
          {items.map((task, index) => {
            const styleNo = displayStyleNo(task.style_no, task.is_archived)
            return <StyleListCard key={task.task_id ?? `missing-id:${query.page}:${index}`}
              title={<Link prefetch={false} className="hover:underline" href={taskStyleHref(task, returnTo)}>{styleNo}</Link>}
              media={<ProductCardImage label={`${styleNo} 的鞋图`} image={task.image} disabled={locked} onPreview={(url) => setImagePreview({ styleNo, url })} />}
              subtitle={<TaskFlowSteps task={task} />}
              status={<TaskStatusBadge task={task} />}
              fields={[
                ["负责人", task.owner || task.owners?.length ? <OwnerBadges owner={task.owner} owners={task.owners} align="start" /> : "未分配"],
                ["进入日期", showDate(task.enter_at)],
                ["已停留", showHours(task.stay_hours)],
                ["标准时长", showHours(isProcurementWork(task.node) ? null : task.standard_hours)],
                ["超期时长", <OverdueHours hours={isProcurementWork(task.node) ? null : task.overdue_hours} />],
              ]}
              actions={taskActions(task, styleNo)} />
          })}
        </StyleCardGrid>
      ) : <section className="table-panel">
        <div
          className="mobile-records focus-visible:ring-ring md:overflow-x-auto focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
          role="region"
          aria-label="任务列表"
          tabIndex={0}
        >
          <table role="table" className="w-full text-sm md:min-w-[72rem]">
            <caption className="sr-only">
              当前视角下符合筛选条件的任务
            </caption>
            <thead className="table-head-row">
              <tr>
                {["款号", "图片", "环节", "负责人", "状态", "进入日期"].map(
                  (heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="px-3 py-2 text-left font-medium"
                    >
                      {heading}
                    </th>
                  ),
                )}
                {["已停留", "标准时长", "超期时长"].map((heading) => (
                  <th
                    key={heading}
                    scope="col"
                    className="px-3 py-2 text-right font-medium"
                  >
                    {heading}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  办理入口 / 操作
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((task, index) => {
                  const styleNo = displayStyleNo(task.style_no, task.is_archived)
                  return (
                  <tr
                    key={task.task_id ?? `missing-id:${query.page}:${index}`}
                    className="border-border table-row border-t"
                  >
                    <td data-label="款号" className="px-3 py-2 font-mono text-xs whitespace-nowrap">
                      <Link
                        prefetch={false}
                        href={taskStyleHref(task, returnTo)}
                        className="focus-visible:ring-ring rounded underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none"
                      >
                        {styleNo}
                      </Link>
                    </td>
                    <td data-label="图片" className="px-3 py-2 md:w-20">
                      <StyleImageThumbnail
                        styleNo={styleNo}
                        image={task.image}
                        disabled={locked}
                        onPreview={(url) => setImagePreview({ styleNo, url })}
                      />
                    </td>
                    <td data-label="环节" className="px-3 py-2">
                      <TaskFlowSteps task={task} />
                    </td>
                    <td data-label="负责人" className="max-w-56 min-w-28 px-3 py-2 break-words">
                      {!task.owner && !task.owners?.length ? (
                        <span className="text-muted-foreground text-xs">未分配</span>
                      ) : (
                        <OwnerBadges owner={task.owner} owners={task.owners} align="start" />
                      )}
                    </td>
                    <td data-label="状态" className="px-3 py-2 whitespace-nowrap">
                      <TaskStatusBadge task={task} />
                    </td>
                    <td data-label="进入日期" className="tabular px-3 py-2 whitespace-nowrap">
                      <span
                        title={
                          task.enter_source === "log"
                            ? "来源：环节日志"
                            : task.enter_source === "node_current"
                              ? "来源：当前环节进入时间"
                              : task.enter_source === "branch_started"
                                ? "来源：本环节业务启动、签收或收图记录"
                                : task.enter_at
                                  ? "时间来源未返回"
                                  : "暂无可信进入时间"
                        }
                      >
                        {showDate(task.enter_at)}
                      </span>
                    </td>
                    <td data-label="已停留" className="tabular px-3 py-2 text-right whitespace-nowrap">
                      {showHours(task.stay_hours)}
                    </td>
                    <td data-label="标准时长" className="tabular px-3 py-2 text-right whitespace-nowrap">
                      {showHours(
                        isProcurementWork(task.node)
                          ? null
                          : task.standard_hours,
                      )}
                    </td>
                    <td data-label="超期时长" className="tabular px-3 py-2 text-right whitespace-nowrap">
                      <OverdueHours
                        hours={
                          isProcurementWork(task.node)
                            ? null
                            : task.overdue_hours
                        }
                      />
                    </td>
                    <td data-label="办理入口 / 操作" className="mobile-record-actions px-3 py-2 text-right whitespace-nowrap">
                      {taskActions(task, styleNo)}
                    </td>
                  </tr>
                  )
                })}
            </tbody>
          </table>
        </div>
      </section>)}

      {hasResult && total > 0 && <nav
        className="task-pagination flex flex-wrap items-center justify-between gap-3 text-sm"
        aria-label="任务分页"
      >
        <p className="tabular text-muted-foreground">
          第 {rangeStart}–{rangeEnd} 条，共 {total} 条 · 第 {query.page} / {totalPages} 页
          <span className="ml-2">每页 {PAGE_SIZE} 条</span>
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={locked || !hasResult || query.page <= 1}
            onClick={() => changeQuery({ ...query, page: query.page - 1 })}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            disabled={locked || !hasResult || query.page >= totalPages}
            onClick={() => changeQuery({ ...query, page: query.page + 1 })}
          >
            下一页
          </Button>
        </div>
      </nav>}
      {imagePreview && (
        <ImagePreviewDialog
          url={imagePreview.url}
          title={`${imagePreview.styleNo} · 鞋图`}
          onClose={() => setImagePreview(null)}
        />
      )}
      {taskToLink && (
        <TaskStepLinkDialog
          task={taskToLink}
          onClose={closeOperation}
          onSaved={refreshAfterWrite}
        />
      )}
      {approvalDialog && (
        <TaskApprovalDialog
          task={approvalDialog === "check" ? null : approvalDialog.task}
          target={approvalDialog === "check" ? null : approvalDialog.target}
          pending={pendingApproval}
          onPendingChange={setPendingApproval}
          onClose={closeOperation}
          onRefresh={refreshAfterWrite}
          onRecorded={(styleNo, node) => {
            setNotice(`${displayStyleNo(styleNo)} 的${node}已通过`)
            closeOperation()
          }}
        />
      )}
      {nodeDecision && (
        <TaskNodeDecisionDialog
          key={`${nodeDecision.task.task_id}:${nodeDecision.action}`}
          task={nodeDecision.task}
          action={nodeDecision.action}
          onClose={closeOperation}
          onSaved={refreshAfterWrite}
        />
      )}
      {taskToComplete && (
        <TaskCompleteDialog
          key={taskToComplete.task_id}
          task={taskToComplete}
          onClose={closeOperation}
          onReview={refreshAfterWrite}
          onCompleted={async (task) => {
            await refreshAfterWrite()
            setNotice(
              `${displayStyleNo(task.style_no)} 的「${showNodeName(task.node)}」任务已完成`,
            )
          }}
        />
      )}
    </div>
  )
}

function TaskStatusBadge({ task }: { task: TaskStepItem }) {
  const status = task.business_status
  return (
    <ProductCardStatus tone={status === "超期" ? "danger" : status === "进行中" || status === "待核对" ? "warning" : "neutral"}
      pulse={status === "进行中" || status === "超期"}>
      {status ?? show(task.status)}
    </ProductCardStatus>
  )
}
