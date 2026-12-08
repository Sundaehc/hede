"use client"

import { useMemo, useState } from "react"
import { ChevronDown } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select } from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import { updateAdminUserPageAccess } from "@/lib/api"
import { PAGE_FEATURES } from "@/lib/feature-catalog"
import { getVisibleNavigation, NAV_ITEMS } from "@/lib/navigation"
import type { AuthUser, PageAccessSettings } from "@/lib/types"
import { cn } from "@/lib/utils"

const EMPTY_SETTINGS: PageAccessSettings = {}
const PAGE_OPTIONS = [
  { value: "", label: "沿用默认" },
  { value: "allow", label: "允许访问" },
  { value: "deny", label: "禁止访问" },
]
const FEATURE_OPTIONS = [
  { value: "", label: "沿用默认" },
  { value: "allow", label: "允许使用" },
  { value: "deny", label: "禁止使用" },
]
const PERMISSION_GROUPS = [...NAV_ITEMS, {
  section: "个人设置",
  items: [{ href: "/account-settings", label: "个人设置" }],
}]

function PagePermissionStatus({ value, available, inherited }: {
  value: PageAccessSettings[string] | undefined
  available: boolean
  inherited: boolean
}) {
  const text = value === "allow" ? (available ? "已允许访问" : "账号不具备访问资格")
    : value === "deny" ? "已禁止访问" : inherited ? "默认可访问" : "默认不可访问"
  return <span className="block text-xs text-muted-foreground">{text}</span>
}

export function PageAccessFields({ user, settings, onChange, disabled, className }: {
  user: Pick<AuthUser, "role_code" | "department_code" | "permissions">
  settings: PageAccessSettings
  onChange: (settings: PageAccessSettings) => void
  disabled?: boolean
  className?: string
}) {
  const [query, setQuery] = useState("")
  const hasPermission = (permission: string) => user.permissions.includes("*") || user.permissions.includes(permission)
  const inherited = new Set(getVisibleNavigation({ ...user, page_access: EMPTY_SETTINGS }, hasPermission).flatMap((group) => group.items.map((item) => item.href)))
  const accessible = new Set(getVisibleNavigation({ ...user, page_access: settings }, hasPermission).flatMap((group) => group.items.map((item) => item.href)))
  const visibleGroups = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    if (!search) return PERMISSION_GROUPS
    return PERMISSION_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter((item) => [group.section, item.label, ...Object.values(PAGE_FEATURES[item.href] ?? {})]
        .some((label) => label.toLocaleLowerCase().includes(search))),
    })).filter((group) => group.items.length > 0)
  }, [query])

  function setAccess(key: string, value: string) {
    const next = { ...settings }
    if (value === "allow" || value === "deny") next[key] = value
    else delete next[key]
    onChange(next)
  }

  return (
    <div className={cn("flex min-h-0 flex-col gap-3", className)}>
      <Input
        className="shrink-0"
        aria-label="搜索页面或功能"
        placeholder="搜索页面或功能"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault() }}
      />
      <div className="min-h-0 overflow-y-auto">
        {visibleGroups.length === 0 && <p className="py-4 text-sm text-muted-foreground">没有匹配的页面或功能</p>}
        {visibleGroups.map((group) => (
          <section key={group.section} className="mb-4 last:mb-0">
            <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">{group.section}</h3>
            <div className="divide-y divide-border rounded-lg border border-border">
              {group.items.map((item) => {
                const actions = Object.entries(PAGE_FEATURES[item.href] ?? {})
                const isAccountSettings = item.href === "/account-settings"
                const pageAvailable = isAccountSettings ? settings[item.href] !== "deny" : accessible.has(item.href)
                const configured = actions.filter(([action]) => settings[`${item.href}:${action}`]).length
                return (
                  <div key={item.href}>
                    <label className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-center gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{item.label}</span>
                        <PagePermissionStatus value={settings[item.href]} available={pageAvailable}
                          inherited={isAccountSettings || inherited.has(item.href)} />
                      </span>
                      <Select
                        aria-label={item.label}
                        disabled={disabled}
                        value={settings[item.href] ?? ""}
                        onChange={(event) => setAccess(item.href, event.target.value)}
                      >
                        {PAGE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </Select>
                    </label>
                    {actions.length > 0 && (
                      <details className="group border-t border-border/70 bg-muted/25 px-3 last:rounded-b-lg">
                        <summary aria-label={`${item.label}功能权限`} className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                          <ChevronDown aria-hidden className="size-3.5 -rotate-90 transition-transform group-open:rotate-0" />
                          功能权限
                          {configured > 0 && <span className="ml-auto tabular-nums">已单独设置 {configured} 项</span>}
                        </summary>
                        <div className="divide-y divide-border/70 pb-1 pl-5">
                          {actions.map(([action, label]) => {
                            const key = `${item.href}:${action}`
                            return (
                              <label key={key} className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-center gap-3 py-2">
                                <span className="min-w-0 text-sm">
                                  {label}
                                  {!pageAvailable && <span className="block text-xs text-muted-foreground sm:ml-2 sm:inline">页面未开放</span>}
                                </span>
                                <Select
                                  aria-label={`${item.label} · ${label}`}
                                  className="h-8 text-xs"
                                  disabled={disabled}
                                  value={settings[key] ?? ""}
                                  onChange={(event) => setAccess(key, event.target.value)}
                                >
                                  {FEATURE_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                  ))}
                                </Select>
                              </label>
                            )
                          })}
                        </div>
                      </details>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

export function UserPageAccessDialog({ user, onClose, onSaved }: {
  user: AuthUser
  onClose: () => void
  onSaved: (user: AuthUser) => void
}) {
  const [original] = useState(user.page_access ?? EMPTY_SETTINGS)
  const [settings, setSettings] = useState(original)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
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
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4">
          <DialogTitle>页面权限 · {user.display_name || user.username}</DialogTitle>
          <DialogDescription>默认继承{user.role_name}的权限。展开「功能权限」可单独设置操作。页面可访问时，功能授权才会生效。</DialogDescription>
        </DialogHeader>
        <PageAccessFields user={user} settings={settings} onChange={setSettings} disabled={saving} className="px-4 py-4 sm:px-5" />
        {error ? <p role="alert" className="border-t border-border px-5 py-2 text-sm text-destructive">{error}</p> : null}
        <DialogFooter className="shrink-0 border-t border-border px-5 py-3">
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
          <Button type="button" disabled={saving || !changed} onClick={() => void save()}>{saving ? "保存中…" : "保存权限"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
