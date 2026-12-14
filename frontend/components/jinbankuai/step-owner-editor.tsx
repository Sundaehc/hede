"use client"

import { useCallback, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import {
  ApiError,
  FEISHU_LOGIN_URL,
  getCurrentUser,
  saveStepOwners,
  saveNodeOwners,
} from "@/lib/jinbankuai/api"
import {
  readStepOwners,
  sameStepOwners,
  type StepOwnerState,
} from "@/lib/jinbankuai/step-owners"
import type { FeishuOwner, PersonItem } from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { showNodeName } from "@/lib/jinbankuai/fields"
import { FlowOwnerContactPicker } from "./flow-owner-contact-picker"
import { OwnerBadge } from "./owner-badges"
import { StepOwners } from "./step-owners"

export function StepOwnerEditor({
  code,
  name,
  styleNo,
  disabled = false,
  onSaved,
  onBusyChange,
  configured = false,
  nodeMode = false,
  standaloneNode = false,
}: {
  code: string
  name: string
  styleNo?: string
  disabled?: boolean
  onSaved: () => void | Promise<void>
  onBusyChange?: (busy: boolean) => void
  configured?: boolean
  nodeMode?: boolean
  standaloneNode?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const action = configured ? "修改" : "设置"

  function close() {
    if (blocked) return
    setOpen(false)
    onBusyChange?.(false)
  }
  return (
    <>
      <Button
        variant="outline"
        className="min-h-8 px-2 text-xs"
        disabled={disabled && !open}
        aria-label={`${action}${name}的${styleNo ? "单款" : "默认"}负责人`}
        onClick={() => {
          setOpen(true)
          onBusyChange?.(true)
        }}
      >
        {action}负责人
      </Button>
      {open &&
        // 桌面和手机的触发区会按屏宽隐藏，弹窗独立挂载以保持可见。
        createPortal(
          <ConfirmationDialog
            open
            title="从飞书通讯录选择负责人"
            busy={blocked}
            onClose={close}
          >
            <StepOwnerEditorLoader
              code={code}
              name={name}
              styleNo={styleNo}
              nodeMode={nodeMode}
              standaloneNode={standaloneNode}
              onClose={close}
              onSaved={onSaved}
              onBlockedChange={setBlocked}
            />
          </ConfirmationDialog>,
          document.body,
        )}
    </>
  )
}

function StepOwnerEditorLoader({
  nodeMode,
  standaloneNode,
  code,
  name,
  styleNo,
  onClose,
  onSaved,
  onBlockedChange,
}: {
  nodeMode: boolean
  standaloneNode: boolean
  code: string
  name: string
  styleNo?: string
  onClose: () => void
  onSaved: () => void | Promise<void>
  onBlockedChange: (value: boolean) => void
}) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const user = await getCurrentUser({ signal }).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) return null
        throw error
      })
      if (!user) return { kind: "login_required" } as const
      if (!user.open_id?.trim())
        throw new ApiError("登录信息不完整，请重新登录", 502)
      const current = await readStepOwners(code, styleNo, signal, nodeMode)
      return { kind: "ready", current, operatorId: user.open_id } as const
    },
    [code, styleNo, nodeMode],
  )
  const { result, refresh } = useReadResult(load)
  return (
    <div className="space-y-4">
      <p className="text-sm font-medium break-words">
        {name} · {code}
        {styleNo ? ` · 款号 ${styleNo}` : " · 全部沿用默认的款"}
      </p>
      {result.status === "loading" ? (
        <p role="status" className="text-muted-foreground text-sm">
          正在核对登录和当前负责人…
        </p>
      ) : result.status === "error" ? (
        <div role="alert" className="space-y-3 text-sm">
          <p>{result.message}</p>
          <Button variant="outline" onClick={refresh}>
            重新核对
          </Button>
        </div>
      ) : result.data.kind === "login_required" ? (
        <div role="alert" className="space-y-3 text-sm">
          <p>当前未登录。请先用飞书登录，再从通讯录选人。</p>
          <a
            href={FEISHU_LOGIN_URL}
            className="text-sm underline underline-offset-4"
          >
            前往飞书登录
          </a>
        </div>
      ) : (
        <StepOwnerForm
          current={result.data.current}
          operatorId={result.data.operatorId}
          code={code}
          name={name}
          styleNo={styleNo}
          nodeMode={nodeMode}
          standaloneNode={standaloneNode}
          onClose={onClose}
          onSaved={onSaved}
          onBlockedChange={onBlockedChange}
        />
      )}
    </div>
  )
}

function StepOwnerForm({
  nodeMode,
  standaloneNode,
  current,
  operatorId,
  code,
  name,
  styleNo,
  onClose,
  onSaved,
  onBlockedChange,
}: {
  nodeMode: boolean
  standaloneNode: boolean
  current: StepOwnerState
  operatorId: string
  code: string
  name: string
  styleNo?: string
  onClose: () => void
  onSaved: () => void | Promise<void>
  onBlockedChange: (value: boolean) => void
}) {
  const [baseline, setBaseline] = useState(current)
  const [selected, setSelected] = useState<FeishuOwner[]>(current.owners)
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [finished, setFinished] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const lock = useRef(false)
  const valid = selected.every(
    (person) => person.id && person.id_type === "open_id",
  )
  const changed = !sameStepOwners(baseline, { ...baseline, owners: selected })
  const locked = busy || uncertain || finished

  function toggleContact(person: PersonItem, checked: boolean) {
    setSelected((value) => {
      if (!checked) return value.filter((item) => item.id !== person.open_id)
      if (value.some((item) => item.id === person.open_id)) return value
      return [
        ...value,
        {
          id: person.open_id,
          id_type: "open_id",
          name: person.name ?? "",
          avatar_url: person.avatar_url,
        },
      ]
    })
  }

  async function verify() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError(null)
    try {
      const latest = await readStepOwners(code, styleNo, undefined, nodeMode)
      await onSaved()
      setBaseline(latest)
      setSelected(latest.owners)
      setNotice("已回读当前负责人。请按显示结果核对；本次不会重发原提交。")
      setUncertain(false)
      setFinished(true)
      onBlockedChange(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "回读失败，请重试核对")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  async function submit() {
    if (lock.current || locked || !valid || !changed) return
    lock.current = true
    setBusy(true)
    onBlockedChange(true)
    setError(null)
    let sent = false
    let written = false
    let unknown = false
    try {
      const user = await getCurrentUser()
      if (user?.open_id !== operatorId)
        throw new ApiError("登录账号已变化，请关闭窗口后重新选择", 409)
      const latest = await readStepOwners(code, styleNo, undefined, nodeMode)
      if (!sameStepOwners(latest, baseline)) {
        setBaseline(latest)
        setSelected(latest.owners)
        throw new ApiError(
          "负责人已被修改，已显示最新值，请重新选择后核对",
          409,
        )
      }
      sent = true
      const saved = nodeMode
        ? await saveNodeOwners(
            code,
            selected.map((person) => person.id!),
          )
        : await saveStepOwners(
            code,
            selected.map((person) => person.id!),
            styleNo,
          )
      written = true
      if (
        saved.scope !== (styleNo ? "style" : "default") ||
        saved.style_no !== (styleNo ?? null) ||
        ("step_code" in saved && saved.step_code !== code) ||
        (nodeMode && (!("node" in saved) || showNodeName(saved.node) !== name))
      )
        throw new ApiError("保存返回的配置范围不一致", 502)
      const actual = await readStepOwners(code, styleNo, undefined, nodeMode)
      if (
        ((!styleNo || selected.length > 0) &&
          !sameStepOwners(actual, { ...actual, owners: selected })) ||
        !sameStepOwners(actual, {
          code,
          owners: saved.owners,
          source:
            "source" in saved
              ? saved.source
              : saved.owners.length
                ? "default"
                : "none",
        })
      )
        throw new ApiError("保存后的负责人已变化，请回读核对", 502)
      await onSaved()
      setBaseline(actual)
      setSelected(actual.owners)
      setNotice("已保存并回读负责人配置。")
      setFinished(true)
    } catch (cause) {
      unknown =
        written ||
        (sent &&
          (!(cause instanceof ApiError) ||
            cause.status === 0 ||
            cause.status >= 500))
      setUncertain(unknown)
      setError(
        `${cause instanceof Error ? cause.message : "保存失败"}${unknown ? "。结果未确认，请先回读核对，勿重复提交。" : ""}`,
      )
    } finally {
      lock.current = false
      setBusy(false)
      onBlockedChange(unknown)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        {nodeMode
          ? standaloneNode
            ? "节点负责人只用于状态抄送；实际办理账号另行记录，飞书通知尚未启用。"
            : "节点负责人用于接收状态抄送；小环节待办仍由各自负责人处理。飞书抄送功能尚未启用。"
          : styleNo
            ? "选择人员只影响这一款；清空后保存将恢复该小环节的默认负责人。"
            : "默认配置影响所有沿用默认的款，已有单款指定不受影响；清空后保存将取消默认负责人。"}
      </p>
      <div className="bg-muted rounded-lg p-3 text-sm">
        <StepOwners
          owners={baseline.owners}
          source={baseline.source}
          defaultScope={!styleNo}
        />
      </div>
      {!finished && (
        <>
          <FlowOwnerContactPicker
            selected={selected}
            onToggle={toggleContact}
            disabled={locked}
          />
          <fieldset disabled={locked} className="space-y-3">
            <legend className="text-sm">已选 {selected.length} 人</legend>
            {selected.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {selected.map((person, index) => (
                  <button
                    key={person.id ?? index}
                    type="button"
                    className="focus-visible:ring-ring inline-flex items-center gap-1 rounded-md text-xs focus-visible:ring-2 focus-visible:outline-none"
                    aria-label={`移除 ${person.name || "姓名待补充"}`}
                    onClick={() =>
                      setSelected((value) =>
                        value.filter((_, i) => i !== index),
                      )
                    }
                  >
                    <OwnerBadge
                      name={person.name || "姓名待补充"}
                      avatarUrl={person.avatar_url}
                    />
                    <span>移除</span>
                  </button>
                ))}
              </div>
            )}
            <Button
              variant="ghost"
              onClick={() => setSelected([])}
              disabled={selected.length === 0}
            >
              {styleNo ? "清空选择，恢复默认" : "清空选择"}
            </Button>
          </fieldset>
        </>
      )}
      {!valid && (
        <p role="alert" className="text-danger text-sm">
          现有人员缺少有效飞书 ID，请移除该项后重新选择。
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {uncertain ? (
          <Button onClick={() => void verify()} disabled={busy}>
            回读核对结果
          </Button>
        ) : (
          !finished && (
            <Button
              onClick={() => void submit()}
              disabled={busy || !valid || !changed}
            >
              确认保存{selected.length === 0 && styleNo ? "并恢复默认" : ""}
            </Button>
          )
        )}
        <Button
          variant="outline"
          onClick={onClose}
          disabled={busy || uncertain}
        >
          {finished ? "完成" : "取消"}
        </Button>
      </div>
    </div>
  )
}
