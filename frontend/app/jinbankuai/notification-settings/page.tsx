"use client"

import { useSearchParams } from "next/navigation"
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react"
import { Bell, CalendarClock, ListTodo, Timer } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { NotificationWatches } from "@/components/jinbankuai/notification-watches"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiError, getFlowDefinition, getNotificationSettings, saveNotificationSettings } from "@/lib/jinbankuai/api"
import type { FlowNodeDefinition, NotificationPreferences, NotificationSettings } from "@/lib/jinbankuai/types"

type Draft = Omit<NotificationPreferences, "daily_time" | "due_before_hours"> & {
  daily: boolean
  time: string
  due: boolean
  lead: string
}

function toDraft(prefs: NotificationPreferences): Draft {
  return {
    enabled: prefs.enabled,
    daily: prefs.daily_time !== null,
    time: prefs.daily_time ?? "09:00",
    new_tasks: prefs.new_tasks,
    due: prefs.due_before_hours !== null,
    lead: String(prefs.due_before_hours ?? 24),
    watches: prefs.watches,
  }
}

function samePreferences(left: NotificationPreferences, right: NotificationPreferences) {
  return left.enabled === right.enabled && left.daily_time === right.daily_time
    && left.new_tasks === right.new_tasks && left.due_before_hours === right.due_before_hours
    && JSON.stringify(left.watches) === JSON.stringify(right.watches)
}

function Switch({ checked, disabled, onChange, children }: {
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
}) {
  return (
    <label className="flex min-h-9 w-fit cursor-pointer items-center gap-3 text-sm font-medium">
      <input type="checkbox" role="switch" className="peer sr-only" checked={checked} disabled={disabled}
        onChange={(event) => onChange(event.target.checked)} />
      <span aria-hidden="true" className="bg-muted border-border peer-checked:bg-primary peer-focus-visible:ring-ring peer-focus-visible:ring-offset-background relative h-6 w-11 shrink-0 rounded-full border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2">
        <span className={`bg-card absolute top-0.5 left-0.5 size-[18px] rounded-full border shadow-sm transition-transform ${checked ? "translate-x-5" : ""}`} />
      </span>
      {children}
    </label>
  )
}

function SettingsForm({ initial, nodes, initialStyle, reload }: {
  initial: NotificationSettings
  nodes: FlowNodeDefinition[]
  initialStyle: string
  reload: () => void
}) {
  const { state: session } = useAuthSession()
  const canEdit = session.status === "authenticated" && session.user.allowed_actions?.includes("notification-settings:edit")
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(() => toDraft(initial.preferences))
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState("")
  const [notice, setNotice] = useState("")
  const [conflict, setConflict] = useState(false)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => pending.current?.abort(), [])

  function edit(changes: Partial<Draft>) {
    setDraft((old) => ({ ...old, ...changes }))
    setNotice("")
    if (!conflict) setFailure("")
  }

  const prefs: NotificationPreferences = {
    enabled: draft.enabled,
    daily_time: draft.daily ? draft.time : null,
    new_tasks: draft.new_tasks,
    due_before_hours: draft.due ? Number(draft.lead) : null,
    watches: draft.watches,
  }
  const changed = !samePreferences(prefs, saved.preferences)
  const hasRule = draft.daily || draft.new_tasks || draft.due || draft.watches.length > 0

  async function persist(wanted: NotificationPreferences, unsubscribe = false) {
    if (!canEdit || pending.current || session.status !== "authenticated" || conflict) return
    setNotice("")
    setFailure("")
    if (wanted.enabled && !(wanted.daily_time || wanted.new_tasks || wanted.due_before_hours || wanted.watches.length)) {
      setFailure("开启通知时请至少选择一项订阅")
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    const timeout = window.setTimeout(() => controller.abort("timeout"), 15000)
    try {
      let updated: NotificationSettings
      try {
        // A successful response contains the committed preferences and current labels from the server.
        updated = await saveNotificationSettings(session.user.open_id, saved.revision, wanted, controller.signal)
      } catch (error) {
        if (controller.signal.aborted && controller.signal.reason !== "timeout") return
        if (error instanceof ApiError && error.status > 0 && error.status < 500) throw error
        const readback = await getNotificationSettings({ signal: AbortSignal.timeout(10000) })
        if (!samePreferences(readback.preferences, wanted)) {
          throw new ApiError(readback.revision !== saved.revision
            ? "通知设置已更新，请重新加载"
            : "暂未确认保存，请检查网络后重试", readback.revision !== saved.revision ? 409 : 0)
        }
        updated = readback
      }
      if (pending.current !== controller || (controller.signal.aborted && controller.signal.reason !== "timeout")) return
      setSaved(updated)
      if (unsubscribe) setDraft((old) => ({ ...old, enabled: false }))
      else setDraft(toDraft(updated.preferences))
      setNotice(updated.preferences.enabled ? "通知订阅已保存" : "通知已关闭，订阅设置已保存")
    } catch (error) {
      if (controller.signal.aborted && controller.signal.reason !== "timeout") return
      setFailure(error instanceof Error ? error.message : "保存失败，请重试")
      setConflict(error instanceof ApiError && error.status === 409)
    } finally {
      window.clearTimeout(timeout)
      if (pending.current === controller) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  function save() {
    if (draft.daily && !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(draft.time)) {
      setFailure("请填写有效的通知时间")
    } else if (draft.due && (!Number.isInteger(prefs.due_before_hours) || (prefs.due_before_hours ?? 0) < 1
      || (prefs.due_before_hours ?? 0) > 720)) {
      setFailure("截止提醒请填写 1 至 720 之间的整数小时")
    } else {
      void persist(prefs)
    }
  }

  return (
    <fieldset className="min-w-0 space-y-4" aria-busy={busy} disabled={!canEdit}>
      {session.status === "authenticated" && !canEdit && <p className="text-muted-foreground text-sm">当前账号仅可查看个人飞书通知设置。</p>}
      <section className="surface-panel flex flex-wrap items-start justify-between gap-4 p-4 sm:p-5" aria-label="订阅状态">
        <div className="space-y-1">
          <Switch checked={draft.enabled} disabled={busy} onChange={(enabled) => edit({ enabled })}>启用个人飞书通知</Switch>
          <span className="text-muted-foreground block text-sm">当前{saved.preferences.enabled ? "已订阅" : "未订阅"}</span>
          {saved.delivery_mode !== "live" && (
            <p className="text-muted-foreground text-sm">
              {saved.delivery_mode === "test" ? "测试环境支持保存设置，飞书投递已停用。" : "飞书投递暂时暂停，设置仍可保存。"}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {saved.preferences.enabled && <Button variant="outline" disabled={busy || conflict}
            onClick={() => void persist({ ...saved.preferences, enabled: false }, true)}>退订全部</Button>}
          <Button variant="outline" disabled={busy} onClick={() => edit({ ...toDraft(saved.preset), watches: draft.watches })}>
            使用推荐预设
          </Button>
        </div>
        <p className="text-muted-foreground basis-full text-sm">
          推荐预设为每天北京时间 {saved.preset.daily_time} 汇总、新待办提醒、截止前 {saved.preset.due_before_hours} 小时提醒。
        </p>
      </section>

      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <section className="surface-panel divide-border divide-y px-4 sm:px-5" aria-label="待办提醒">
          <div className="grid gap-2 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="flex items-start gap-3">
              <CalendarClock className="text-muted-foreground mt-2 size-5 shrink-0" aria-hidden="true" />
              <div>
                <Switch checked={draft.daily} onChange={(daily) => edit({ daily })}>每日待办汇总</Switch>
                <p className="text-muted-foreground text-sm">每天按设定时间发送本人待办和超期情况。</p>
              </div>
            </div>
            <label className="text-muted-foreground flex flex-wrap items-center gap-2 pl-8 text-sm sm:pl-0">
              <span>北京时间</span>
              <Input type="time" value={draft.time} disabled={!draft.daily} className="w-32"
                onChange={(event) => edit({ time: event.target.value })} />
            </label>
          </div>
          <div className="flex items-start gap-3 py-4">
            <ListTodo className="text-muted-foreground mt-2 size-5 shrink-0" aria-hidden="true" />
            <div>
              <Switch checked={draft.new_tasks} onChange={(new_tasks) => edit({ new_tasks })}>新待办</Switch>
              <p className="text-muted-foreground text-sm">待办新分配到本人且可以办理时提醒。</p>
            </div>
          </div>
          <div className="grid gap-2 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="flex items-start gap-3">
              <Timer className="text-muted-foreground mt-2 size-5 shrink-0" aria-hidden="true" />
              <div>
                <Switch checked={draft.due} onChange={(due) => edit({ due })}>待办临近截止</Switch>
                <p className="text-muted-foreground text-sm">根据流程时限提醒，定价等无时限的待办只参加新待办提醒和每日汇总。</p>
              </div>
            </div>
            <label className="text-muted-foreground flex flex-wrap items-center gap-2 pl-8 text-sm sm:pl-0">
              <span>提前</span>
              <Input type="number" min={1} max={720} step={1} value={draft.lead} disabled={!draft.due} className="w-20"
                aria-label="截止前提前几小时" onChange={(event) => edit({ lead: event.target.value })} />
              <span>小时</span>
            </label>
          </div>
        </section>

        <section className="surface-panel p-4 sm:p-5">
          <NotificationWatches key={initialStyle} watches={draft.watches} savedStyles={saved.watched_styles}
            nodes={nodes} initialStyle={initialStyle} onChange={(watches) => edit({ watches })} />
        </section>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!changed || busy || conflict} onClick={save}><Bell aria-hidden="true" className="size-4" />
          {busy ? "保存中…" : "保存设置"}
        </Button>
        {changed && !failure && <span className="text-muted-foreground text-sm">
          {draft.enabled && !hasRule ? "请至少选择一项订阅" : "有未保存的更改"}
        </span>}
        {notice && <span className="text-success text-sm" role="status">{notice}</span>}
        {conflict && <Button variant="outline" onClick={reload}>重新加载设置</Button>}
        {failure && <span className="text-danger min-w-0 text-sm break-words" role="alert">{failure}</span>}
      </div>
    </fieldset>
  )
}

type LoadState = { status: "loading" } | { status: "error"; message: string }
  | { status: "ready"; settings: NotificationSettings; nodes: FlowNodeDefinition[] }

function NotificationContent() {
  const initialStyle = useSearchParams().get("style")?.slice(0, 64).trim() ?? ""
  const [attempt, setAttempt] = useState(0)
  const [load, setLoad] = useState<LoadState>({ status: "loading" })

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    Promise.all([getNotificationSettings(options), getFlowDefinition(options)])
      .then(([settings, flow]) => {
        if (!controller.signal.aborted) setLoad({ status: "ready", settings, nodes: flow.nodes })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoad({
          status: "error",
          message: error instanceof Error ? error.message : "通知设置加载失败，请重试",
        })
      })
    return () => controller.abort()
  }, [attempt])

  function reload() {
    setLoad({ status: "loading" })
    setAttempt((value) => value + 1)
  }

  if (load.status === "loading") return <p className="surface-panel text-muted-foreground p-5 text-sm" role="status">正在加载通知设置…</p>
  if (load.status === "error") return (
    <div className="surface-panel space-y-3 p-5">
      <p className="text-danger text-sm" role="alert">{load.message}</p>
      <Button variant="outline" onClick={reload}>重新加载</Button>
    </div>
  )
  return <SettingsForm initial={load.settings} nodes={load.nodes} initialStyle={initialStyle} reload={reload} />
}

export default function NotificationSettingsPage() {
  return (
    <div className="app-content-narrow min-w-0">
      <header className="page-header">
        <div>
          <h1 className="page-title">飞书通知</h1>
          <p className="page-subtitle mt-1">按个人需要订阅，由飞书机器人发给你。</p>
        </div>
      </header>
      <Suspense fallback={<p className="surface-panel p-5 text-sm">正在加载通知设置…</p>}>
        <NotificationContent />
      </Suspense>
    </div>
  )
}
