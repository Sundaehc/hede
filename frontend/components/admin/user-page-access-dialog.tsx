"use client"

import { useState } from "react"
import { PageAccessFields } from "./page-access-fields"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { updateAdminUserPageAccess } from "@/lib/api"
import type { AccessBrand, AccessGroup, AuthUser, PageAccessSettings } from "@/lib/types"
import { cn } from "@/lib/utils"

const EMPTY_SETTINGS: PageAccessSettings = {}

export function MembershipFields({ groups, ids, onChange, disabled }: {
  groups: AccessGroup[]
  ids: number[]
  onChange: (ids: number[]) => void
  disabled?: boolean
}) {
  if (!groups.length) return null
  return <fieldset disabled={disabled} className="shrink-0 space-y-2">
    <legend className="text-sm font-medium">权限分组 <span className="ml-1 text-xs text-muted-foreground">已选 {ids.length} 个</span></legend>
    <div className="flex max-h-24 flex-wrap gap-2 overflow-y-auto">
      {groups.map(group => {
        const active = ids.includes(group.id)
        return <label key={group.id} className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs", active && "border-primary/50 bg-primary/5 font-medium text-primary")}>
          <input type="checkbox" className="accent-primary" checked={active}
            onChange={() => onChange(active ? ids.filter(id => id !== group.id) : [...ids, group.id])} />
          {group.name}
        </label>
      })}
    </div>
    <p className="text-xs leading-5 text-muted-foreground">{ids.length
      ? "仅开放分组或个人授权的业务页面。移出全部组后恢复角色默认权限。"
      : "可多选，未入组时沿用角色权限。"}</p>
  </fieldset>
}

export function UserPageAccessDialog({ user, onClose, onSaved, groups = [], brands = [], membershipOnly }: {
  groups?: AccessGroup[]
  brands?: AccessBrand[]
  membershipOnly?: boolean
  user: AuthUser
  onClose: () => void
  onSaved: (user: AuthUser) => void
}) {
  const [original] = useState(user.personal_access ?? user.page_access ?? EMPTY_SETTINGS)
  const [ids, setIds] = useState(user.group_ids ?? [])
  const moved = ids.length !== (user.group_ids ?? []).length || ids.some(id => !user.group_ids?.includes(id))
  const [settings, setSettings] = useState(original)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const changed = moved || Object.keys(settings).length !== Object.keys(original).length
    || Object.entries(settings).some(([page, value]) => value !== original[page])

  async function save() {
    setSaving(true)
    setError("")
    try {
      const { item } = moved
        ? await updateAdminUserPageAccess(user.id, settings, original, { group_ids: ids, expected_group_ids: user.group_ids ?? [] })
        : await updateAdminUserPageAccess(user.id, settings, original)
      onSaved(item)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "页面权限保存失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="flex h-[min(90svh,54rem)] max-w-3xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 gap-1 border-b border-border px-3 py-3 sm:gap-2 sm:px-5 sm:py-4">
          <DialogTitle>页面权限 · {user.display_name || user.username}</DialogTitle>
          <DialogDescription className="text-xs leading-5 sm:text-sm">
            {user.role_name} · {membershipOnly ? "仅可调整分组，个人权限由超级管理员维护。" : "每行勾选一项，取消即恢复默认。点页面名可设置品牌和功能。"}
          </DialogDescription>
        </DialogHeader>
        {groups.length > 0 && <div className="shrink-0 border-b px-3 py-2 sm:px-5 sm:py-3"><MembershipFields groups={groups} ids={ids} onChange={setIds} disabled={saving} /></div>}
        <PageAccessFields user={user} settings={settings} groups={groups.filter(group => ids.includes(group.id))} brands={brands}
          onChange={setSettings} disabled={saving || membershipOnly} className="flex-1 px-2.5 py-3 sm:px-5 sm:py-4" />
        {error ? <p role="alert" className="border-t border-border px-5 py-2 text-sm text-destructive">{error}</p> : null}
        <DialogFooter className="shrink-0 border-t border-border px-5 py-3">
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
          <Button type="button" disabled={saving || !changed} onClick={() => void save()}>{saving ? "保存中…" : "保存权限"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
