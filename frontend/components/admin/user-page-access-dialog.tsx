"use client"

import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select } from "@/components/ui/select"
import { updateAdminUserPageAccess } from "@/lib/api"
import { getVisibleNavigation, NAV_ITEMS } from "@/lib/navigation"
import type { AuthUser, PageAccessSettings } from "@/lib/types"

const EMPTY_SETTINGS: PageAccessSettings = {}
const PAGE_OPTIONS = [
  { value: "", label: "沿用默认" },
  { value: "allow", label: "允许访问" },
  { value: "deny", label: "禁止访问" },
]

export function UserPageAccessDialog({ user, onClose, onSaved }: {
  user: AuthUser
  onClose: () => void
  onSaved: (user: AuthUser) => void
}) {
  const [original] = useState(user.page_access ?? EMPTY_SETTINGS)
  const [settings, setSettings] = useState(original)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const hasPermission = (permission: string) => user.permissions.includes("*") || user.permissions.includes(permission)
  const inherited = new Set(getVisibleNavigation({ ...user, page_access: {} }, hasPermission).flatMap((group) => group.items.map((item) => item.href)))
  const accessible = new Set(getVisibleNavigation({ ...user, page_access: settings }, hasPermission).flatMap((group) => group.items.map((item) => item.href)))
  const changed = Object.keys(settings).length !== Object.keys(original).length
    || Object.entries(settings).some(([page, value]) => value !== original[page])

  async function save() {
    setSaving(true)
    setError("")
    try {
      const { item } = await updateAdminUserPageAccess(user.id, settings, original)
      onSaved(item)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "页面权限保存失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="flex max-h-[88svh] max-w-2xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>页面权限 · {user.display_name || user.username}</DialogTitle>
          <DialogDescription>默认继承{user.role_name}的权限。编辑、导出和部门限制沿用现有规则。</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto px-5 py-4">
          {NAV_ITEMS.map((group) => (
            <section key={group.section} className="mb-4 last:mb-0">
              <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">{group.section}</h3>
              <div className="divide-y divide-border rounded-lg border border-border">
                {group.items.filter((item) => item.href !== "/admin").map((item) => (
                  <label key={item.href} className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-center gap-3 px-3 py-2">
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{item.label}</span>
                      <span className="block text-xs text-muted-foreground">
                        {settings[item.href] === "allow" && !accessible.has(item.href)
                          ? "当前部门不具备访问资格"
                          : inherited.has(item.href) ? "默认可访问" : "默认不可访问"}
                      </span>
                    </span>
                    <Select
                      aria-label={item.label}
                      disabled={saving}
                      value={settings[item.href] ?? ""}
                      onChange={(event) => {
                        const value = event.target.value
                        setSettings((current) => {
                          const next = { ...current }
                          if (value === "allow" || value === "deny") next[item.href] = value
                          else delete next[item.href]
                          return next
                        })
                      }}
                    >
                      {PAGE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </Select>
                  </label>
                ))}
              </div>
            </section>
          ))}
        </div>
        {error ? <p role="alert" className="border-t border-border px-5 py-2 text-sm text-destructive">{error}</p> : null}
        <DialogFooter className="border-t border-border px-5 py-3">
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
          <Button type="button" disabled={saving || !changed} onClick={() => void save()}>{saving ? "保存中…" : "保存权限"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
