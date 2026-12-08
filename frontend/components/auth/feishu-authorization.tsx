"use client"

import { Suspense, useEffect, useId, useState, type FormEvent } from "react"
import { useSearchParams } from "next/navigation"
import { ArrowUpRight, CircleAlert, CircleCheck, Link2, LoaderCircle, LogIn, RotateCw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { getFeishuStatus, startFeishuAuthorization } from "@/lib/api"
import { cn } from "@/lib/utils"

const messages: Record<string, string> = {
  bound: "飞书绑定成功，下次可直接用飞书登录。",
  expired: "本次授权已失效，请重新发起。",
  forbidden: "当前账号没有绑定飞书权限。",
  cancelled: "飞书授权已取消，可以重新授权。",
  failed: "飞书授权未完成，请稍后重试。",
  tenant: "请使用本企业的飞书账号。",
  conflict: "此飞书账号或中台账号已有绑定，请联系管理员核对。",
  unavailable: "此飞书账号尚未绑定或中台账号已停用。首次使用请先通过中台账号登录，再按提示绑定飞书。",
}

function FeishuResultMessage() {
  const result = useSearchParams().get("feishu")
  if (!result || !Object.hasOwn(messages, result)) return null
  const success = result === "bound"
  return <p role={success ? "status" : "alert"} className={success ? "text-sm text-primary" : "text-sm text-destructive"}>{messages[result]}</p>
}

export function FeishuResult() {
  return <Suspense fallback={null}><FeishuResultMessage /></Suspense>
}

function useFeishuAuthorization() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function authorize(payload: Parameters<typeof startFeishuAuthorization>[0]) {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const result = await startFeishuAuthorization(payload)
      window.location.assign(result.authorize_url)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "无法开始飞书授权")
      setBusy(false)
    }
  }

  return { authorize, busy, error }
}

export function FeishuBindingButton() {
  const { authorize, busy, error } = useFeishuAuthorization()

  return (
    <div className="grid gap-3">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" className="h-10 w-full justify-between px-3" disabled={busy} onClick={() => void authorize({ mode: "bind" })}>
        {busy ? "正在前往飞书…" : "绑定飞书"}
        {busy ? <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" /> : <ArrowUpRight aria-hidden="true" className="size-4" />}
      </Button>
    </div>
  )
}

function FeishuBindingForm() {
  const passwordId = useId()
  const { authorize, busy, error } = useFeishuAuthorization()

  function submitBinding(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = String(new FormData(event.currentTarget).get("password") ?? "")
    void authorize({ mode: "bind", password })
  }

  return (
    <form onSubmit={submitBinding} className="grid gap-4">
      <p className="text-sm leading-6 text-muted-foreground">先验证当前账号，再到飞书确认授权。绑定后即可使用飞书登录中台。</p>
      <div className="max-w-sm space-y-1.5">
        <Label htmlFor={passwordId}>登录中台时使用的密码</Label>
        <Input id={passwordId} name="password" type="password" autoComplete="current-password" required disabled={busy} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-fit" disabled={busy}>
        {busy ? "正在前往飞书…" : "绑定飞书"}
        {busy ? <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" /> : <ArrowUpRight aria-hidden="true" className="size-4" />}
      </Button>
    </form>
  )
}

export function FeishuAuthorization({ mode }: { mode: "login" | "bind" }) {
  const [status, setStatus] = useState<{ enabled: boolean; bound: boolean } | "error" | null>(null)
  const [statusRevision, setStatusRevision] = useState(0)
  const { authorize, busy, error } = useFeishuAuthorization()

  useEffect(() => {
    const controller = new AbortController()
    getFeishuStatus(controller.signal).then((result) => {
      if (!controller.signal.aborted) setStatus(result)
    }).catch(() => {
      if (!controller.signal.aborted) setStatus("error")
    })
    return () => controller.abort()
  }, [statusRevision])

  const result = <FeishuResult />
  const enabled = status !== "error" && status?.enabled
  if (mode === "login") {
    return <div className={enabled ? "mt-4 space-y-3 border-t border-border pt-4" : "mt-2 empty:hidden"}>
      {result}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {enabled && <Button type="button" variant="outline" className="h-10 w-full" disabled={busy} onClick={() => void authorize({ mode: "login" })}>
        <LogIn className="size-4" />{busy ? "正在前往飞书…" : "飞书登录"}
      </Button>}
    </div>
  }

  const bound = status !== "error" && status?.bound && enabled
  const statusLabel = bound ? "已绑定" : enabled ? "未绑定" : status === "error" ? "读取失败" : status ? "未启用" : "读取中"
  const StatusIcon = bound ? CircleCheck : status === "error" ? CircleAlert : status === null ? LoaderCircle : null

  return (
    <section aria-labelledby="feishu-binding-title" aria-busy={status === null} className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-indigo-500/10 text-indigo-700 dark:text-indigo-300">
            <Link2 aria-hidden="true" className="size-5" />
          </div>
          <h2 id="feishu-binding-title" className="text-base font-semibold">飞书账号</h2>
        </div>
        <span aria-live="polite" className={cn(
          "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
          bound ? "bg-emerald-500/12 text-emerald-800 dark:text-emerald-300" : "bg-muted text-muted-foreground",
        )}>
          {StatusIcon && <StatusIcon aria-hidden="true" className={cn("size-3.5", status === null && "motion-safe:animate-spin")} />}
          {statusLabel}
        </span>
      </div>
      <div className="grid gap-4 px-5 py-5 sm:px-6">
        {result}
        {status === null ? (
          <p className="text-sm leading-6 text-muted-foreground">正在读取绑定状态…</p>
        ) : status === "error" ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p role="alert" className="text-sm text-muted-foreground">暂时无法读取绑定状态。</p>
            <Button type="button" size="sm" variant="outline" onClick={() => {
              setStatus(null)
              setStatusRevision((value) => value + 1)
            }}><RotateCw aria-hidden="true" className="size-3.5" /> 重试</Button>
          </div>
        ) : !enabled ? (
          <p className="text-sm leading-6 text-muted-foreground">飞书登录暂不可用，请联系管理员。</p>
        ) : bound ? (
          <div className="space-y-1">
            <p className="text-sm font-medium">下次可直接使用飞书登录中台。</p>
            <p className="text-sm leading-6 text-muted-foreground">如需更换绑定的飞书账号，请联系管理员。</p>
          </div>
        ) : <FeishuBindingForm />}
      </div>
    </section>
  )
}
