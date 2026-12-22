"use client"

import { useCallback, useRef, useState } from "react"
import { ClipboardList, UserRoundPen } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"
import { Input } from "@/components/ui/input"
import { ApiError, listFlowOwnerContacts } from "@/lib/jinbankuai/api"
import {
  clearOwnerChange, confirmOwnerChange, listSubmittedBuyerStyles, newOwnerChange, readOwnerChange, saveOwnerChange,
  type OwnerChange, type SubmittedBuyerStyle,
} from "@/lib/jinbankuai/buyer-owners"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import type { PersonItem } from "@/lib/jinbankuai/types"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { OwnerBadge } from "./owner-badges"

function Search({ placeholder, search }: { placeholder: string; search: (q: string) => void }) {
  const [draft, setDraft] = useState("")
  return (
    <form className="flex gap-2" onSubmit={event => { event.preventDefault(); search(draft.trim()) }}>
      <Input type="search" className="min-w-0 flex-1" maxLength={64} aria-label={placeholder}
        placeholder={placeholder} value={draft} onChange={event => setDraft(event.target.value)} />
      <Button type="submit" variant="outline">查询</Button>
    </form>
  )
}

function Pages({ total, page, page_size, move }: {
  total: number; page: number; page_size: number; move: (page: number) => void
}) {
  const count = Math.max(1, Math.ceil(total / page_size))
  if (count === 1 && page === 1) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <Button variant="outline" disabled={page <= 1} onClick={() => move(page - 1)}>上一页</Button>
      <span className="text-muted-foreground tabular">第 {page} / {count} 页</span>
      <Button variant="outline" disabled={page >= count} onClick={() => move(page + 1)}>下一页</Button>
    </div>
  )
}

function StyleSummary({ row }: { row: SubmittedBuyerStyle }) {
  const [preview, setPreview] = useState(false)
  const label = row.title || row.remark || row.supplier_name || "未命名鞋款"
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      {row.cover && (
        <button type="button" className="bg-muted size-16 shrink-0 overflow-hidden rounded-lg" onClick={() => setPreview(true)}>
          <img className="size-full object-contain" alt={`预览${label}`} src={row.cover} loading="lazy" />
        </button>
      )}
      {preview && row.cover && <ImagePreviewDialog url={row.cover} title={label} onClose={() => setPreview(false)} />}
      <div className="min-w-0 space-y-1 break-words">
        <p className="line-clamp-2 text-sm font-medium">{label}</p>
        <p className="text-muted-foreground text-xs">
          {row.supplier_name && label !== row.supplier_name && `${row.supplier_name} · `}{showRecordTime(row.submitted_at)}
        </p>
        <p className="text-muted-foreground text-xs">上传人 {row.uploader_name ?? "—"}</p>
      </div>
    </div>
  )
}

function AssignmentEditor({ row, busy, onClose, save }: {
  row: SubmittedBuyerStyle; busy: boolean; onClose: () => void; save: (owner: string) => void
}) {
  const [query, setQuery] = useState({ q: "", page: 1 })
  const { q, page } = query
  const [person, setPerson] = useState<PersonItem | null>(null)
  const load = useCallback((signal: AbortSignal) => listFlowOwnerContacts({ q, page, page_size: 10 }, { signal }), [q, page])
  const { result, refresh } = useReadResult(load)
  function changePage(nextQuery: string, nextPage: number) {
    setPerson(null)
    if (q === nextQuery && page === nextPage) refresh()
    else setQuery({ q: nextQuery, page: nextPage })
  }
  return (
    <ConfirmationDialog open title="修改提报负责人" busy={busy} onClose={onClose} stickyHeader>
      <div className="space-y-4">
        <StyleSummary row={row} />
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <legend className="mb-2 text-sm">从在职飞书联系人中选择一人</legend>
          <Search placeholder="姓名、拼音、职务或部门" search={value => changePage(value, 1)} />
          {result.status === "loading" ? <p role="status">正在读取通讯录…</p> : result.status === "error" ? (
            <p role="alert" className="text-danger text-sm">{result.message} 请重新查询。</p>
          ) : (
            <>
              {result.data.items.length === 0 && <p role="status" className="text-muted-foreground text-sm">没有匹配的在职联系人</p>}
              <ul className="divide-border max-h-52 divide-y overflow-y-auto">
                {result.data.items.map(item => (
                  <li key={item.open_id}>
                    <label className="hover:bg-muted flex min-h-11 cursor-pointer flex-wrap items-center gap-2 rounded-lg px-2 py-1 text-xs">
                      <input type="radio" name="buyer-owner" className="accent-primary size-4"
                        disabled={!item.name?.trim() || item.open_id === row.owner.open_id}
                        checked={item.open_id === person?.open_id} onChange={() => setPerson(item)} />
                      <OwnerBadge name={item.name || "姓名待补充"} avatarUrl={item.avatar_url} />
                      <span className="text-muted-foreground">{[item.primary_department_name, item.job_title].filter(Boolean).join(" · ")}</span>
                      {item.open_id === row.owner.open_id && <span>当前负责人</span>}
                    </label>
                  </li>
                ))}
              </ul>
              <Pages {...result.data} move={next => changePage(q, next)} />
            </>
          )}
        </fieldset>
        <div className="bg-muted space-y-1 rounded-lg p-3 text-sm" aria-live="polite">
          <p>负责人　{row.owner.name ?? "—"} → <strong>{person?.name ?? "请选择"}</strong></p>
          <p className="text-muted-foreground text-xs">只修改这款的买手归属，保留原上传人和审批记录。</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button disabled={busy || !person} onClick={() => person && save(person.open_id)}>{busy ? "正在保存…" : "确认修改"}</Button>
        </div>
      </div>
    </ConfirmationDialog>
  )
}

function SubmittedDialog({ accountId, scope, close }: { accountId: string; scope: string; close: () => void }) {
  const { recheck } = useAuthSession()
  const [query, setQuery] = useState({ q: "", page: 1 })
  const { q, page } = query
  const load = useCallback((signal: AbortSignal) => listSubmittedBuyerStyles(q, page, 12, signal), [q, page])
  const { result, refresh } = useReadResult(load)
  const [editing, setEditing] = useState<SubmittedBuyerStyle | null>(null)
  const key = `jinbankuai:buyer-owner:${scope}:${accountId}`
  const [pending, setPending] = useState<OwnerChange | "unreadable" | null>(() => {
    try { return readOwnerChange(key, accountId) } catch { return "unreadable" }
  })
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)

  async function submit(row?: SubmittedBuyerStyle, owner?: string) {
    if (writing.current || pending === "unreadable" || (row && pending)) return
    writing.current = true
    setBusy(true)
    setError("")
    setNotice("")
    try {
      if ((await recheck())?.open_id !== accountId) {
        setError("账号状态已变化，请重新登录后核对。")
        return
      }
      const change = pending ?? (row && owner && newOwnerChange(row, accountId, owner))
      if (!change) return
      if (!pending) {
        saveOwnerChange(key, change)
        setPending(change)
      }
      try {
        const receipt = await confirmOwnerChange(change, Boolean(pending))
        clearOwnerChange(key, change)
        setPending(null)
        setNotice(`已确认本次修改，提报负责人为${receipt.owner.name}。`)
      } catch (failure) {
        const api = failure instanceof ApiError ? failure : null
        const absent = api?.status === 404 && (api.payload as { code?: string } | undefined)?.code === "buyer_owner_not_found"
        if ((!pending && api && [400, 401, 403, 404, 409, 422].includes(api.status)) || absent) {
          clearOwnerChange(key, change)
          setPending(null)
        }
        setError(api?.message ?? "修改结果尚未确认，请核对上次操作。")
      }
    } catch {
      setError("本机无法保存或读取请求记录，请核对已提报清单和操作记录。")
    } finally {
      setEditing(null)
      refresh()
      writing.current = false
      setBusy(false)
    }
  }

  return (
    <>
      <ConfirmationDialog open title="已提报款式" size="wide" stickyHeader busy={busy} onClose={close}>
        <div className="space-y-3">
          <Search placeholder="上传人、负责人、工厂、备注或永久身份号" search={value => {
            if (value === q && page === 1) refresh()
            else setQuery({ q: value, page: 1 })
          }} />
          {error && <p role="alert" className="text-danger text-sm">{error}</p>}
          {notice && <p role="status" className="text-success text-sm">{notice}</p>}
          {pending === "unreadable" ? (
            <p role="alert" className="text-warning text-sm">上次请求读取失败，请先核对操作记录。</p>
          ) : pending && (
            <Button disabled={busy} variant="outline" onClick={() => void submit()}>{busy ? "正在核对…" : "核对上次修改结果"}</Button>
          )}
          {result.status === "loading" ? <p role="status">正在读取提报…</p> : result.status === "error" ? (
            <div className="space-y-2">
              <p role="alert" className="text-danger text-sm">{result.message}</p>
              <Button variant="outline" onClick={refresh}>重新加载</Button>
            </div>
          ) : (
            <>
              <p className="text-muted-foreground text-sm">共 {result.data.total} 款 · 默认由上传人负责</p>
              {!result.data.items.length && <p role="status" className="py-6 text-center text-sm">暂无符合条件的提报</p>}
              <ul className="divide-border divide-y">
                {result.data.items.map(row => (
                  <li key={row.draft_uuid} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
                    <StyleSummary row={row} />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm sm:w-72">
                      <p className="flex items-center gap-2">负责人 <OwnerBadge name={row.owner.name ?? "—"} /></p>
                      {result.data.can_assign && (
                        <Button variant="outline" disabled={busy || Boolean(pending) || !row.permanent_style_id} onClick={() => setEditing(row)}>
                          <UserRoundPen aria-hidden="true" className="size-4" />修改负责人
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              <Pages {...result.data} move={next => setQuery({ q, page: next })} />
            </>
          )}
        </div>
      </ConfirmationDialog>
      {editing && <AssignmentEditor row={editing} busy={busy} onClose={() => setEditing(null)} save={owner => void submit(editing, owner)} />}
    </>
  )
}

export function SubmittedBuyerStyles({ accountId, scope, disabled }: { accountId: string; scope: string; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
        <ClipboardList aria-hidden="true" className="size-4" />已提报
      </Button>
      {open && <SubmittedDialog scope={scope} accountId={accountId} close={() => setOpen(false)} />}
    </>
  )
}
