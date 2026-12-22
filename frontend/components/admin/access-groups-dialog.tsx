"use client"

import { useState } from "react"
import { ArrowLeft, ChevronRight, Plus, UsersRound } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { deleteAccessGroup, saveAccessGroup } from "@/lib/api"
import type { AccessBrand, AccessGroup, PageAccessSettings } from "@/lib/types"
import { PageAccessFields } from "./page-access-fields"

export function AccessGroupsDialog({ groups, brands, onClose, reload }: {
  groups: AccessGroup[]
  brands: AccessBrand[]
  onClose: () => void
  reload: () => Promise<void>
}) {
  const [editing, setEditing] = useState<AccessGroup | "new" | null>(null)
  const [name, setName] = useState("")
  const [settings, setSettings] = useState<PageAccessSettings>({})
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState("")
  const original = editing && editing !== "new" ? editing : undefined
  function select(group: AccessGroup | "new" | null) {
    setEditing(group)
    setName(group && group !== "new" ? group.name : "")
    setSettings(group && group !== "new" ? group.settings : {})
    setConfirm(false)
    setError("")
  }
  async function submit(remove = false) {
    setBusy(true)
    setError("")
    try {
      if (remove && original) await deleteAccessGroup(original)
      else await saveAccessGroup(name.trim(), settings, original)
      await reload()
      select(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法保存分组")
    } finally {
      setBusy(false)
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className={`flex max-h-[90svh] max-w-3xl flex-col gap-0 overflow-hidden p-0 ${editing ? "h-[min(90svh,54rem)]" : ""}`}>
      <DialogHeader className="shrink-0 gap-1 border-b px-3 py-3 sm:gap-2 sm:px-5 sm:py-4">
        <DialogTitle>{editing ? original ? "编辑分组" : "新建分组" : "权限分组"}</DialogTitle>
        <DialogDescription className="text-xs leading-5 sm:text-sm">{editing
          ? `组内 ${original?.member_count ?? 0} 人 · 每行勾选一项，留空则本组不授权。点页面名可设置品牌和功能。`
          : "在创建账号或用户的「页面权限」中添加成员。点击分组可以维护页面、操作和品牌权限。"}</DialogDescription>
      </DialogHeader>
      {editing ? <>
        <label className="flex shrink-0 items-center gap-3 px-5 pt-4 text-sm font-medium">
          <span className="shrink-0">分组名称</span>
          <Input autoFocus maxLength={50} placeholder="例如 千百度女鞋运营组" value={name} disabled={busy} onChange={event => setName(event.target.value)} />
        </label>
        <PageAccessFields groupMode user={{ role_code: "", department_code: "", permissions: [] }} brands={brands}
          settings={settings} onChange={setSettings} disabled={busy} className="flex-1 px-2.5 py-3 sm:px-5 sm:py-4" />
      </> : <div className="min-h-0 divide-y overflow-y-auto px-5">
        {!groups.length && <div className="py-12 text-center text-sm text-muted-foreground"><UsersRound className="mx-auto mb-3 size-8" />尚未创建权限分组</div>}
        {groups.map(group => <button key={group.id} type="button" className="flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-4 text-left hover:bg-muted/60" onClick={() => select(group)}>
          <UsersRound className="size-5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{group.name}</span>
          <span className="text-xs tabular-nums text-muted-foreground">{Object.keys(group.settings).filter(k => !k.includes(":") && group.settings[k] !== "deny").length} 个页面 · {group.member_count} 名成员</span>
          <ChevronRight className="size-4 text-muted-foreground" />
        </button>)}
      </div>}
      {error && <p role="alert" className="px-5 py-2 text-sm text-destructive">{error}</p>}
      <DialogFooter className="shrink-0 flex-wrap gap-2 border-t px-5 py-3">
        {editing ? <>
          {original && <Button variant="ghost" className="text-destructive sm:mr-auto" disabled={busy || !!original.member_count}
            title={original.member_count ? "请先移出所有成员" : "删除空分组"} onClick={() => confirm ? void submit(true) : setConfirm(true)}>
            {confirm ? "确认删除此分组" : "删除分组"}
          </Button>}
          <Button variant="outline" disabled={busy} onClick={() => select(null)}><ArrowLeft />返回</Button>
          <Button disabled={busy || !name.trim()} onClick={() => void submit()}>{busy ? "处理中…" : "保存分组"}</Button>
        </> : <>
          <Button autoFocus variant="outline" onClick={onClose}>关闭</Button>
          <Button onClick={() => select("new")}><Plus />新建分组</Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
