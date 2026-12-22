"use client"

import { useSessionQueryState } from "@/lib/session-query-state"

import Link from "next/link"
import { useCallback, useEffect, useMemo, useState } from "react"
import {
  AlertCircle, Building2, ChevronDown, Ellipsis, Eye, EyeOff, History, Info, KeyRound, Link2,
  Loader2, Plus, RefreshCw, Save, Search, ShieldCheck, Undo2, Unlink2, UsersRound, X,
} from "lucide-react"
import { Popover } from "radix-ui"

import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { OperationLogDialog } from "@/components/operation-log-dialog"
import { AccessGroupsDialog } from "./access-groups-dialog"
import { PageAccessFields } from "./page-access-fields"
import { MembershipFields, UserPageAccessDialog } from "@/components/admin/user-page-access-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination"
import { Select } from "@/components/ui/select"
import { createAdminUser, getAuthOptions, listAdminUsers, unbindAdminUserFeishu, updateAdminUser } from "@/lib/api"
import type { AccessBrand, AccessGroup, AuthDepartment, AuthRole, AuthUser, PageAccessSettings } from "@/lib/types"
import { cn } from "@/lib/utils"


type UserDraft = {
  display_name: string
  department_code: string
  role_code: string
  status: string
}

type CreateUserDraft = {
  username: string
  display_name: string
  department_code: string
  role_code: string
  status: string
  password: string
  confirm_password: string
  page_access: PageAccessSettings
  group_ids: number[]
}


const STATUS_OPTIONS = [
  { value: "active", label: "启用" },
  { value: "disabled", label: "禁用" },
]

const PAGE_SIZES = [20, 50, 100]

const STATUS_META = {
  active: {
    label: "启用",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300",
  },
  disabled: {
    label: "禁用",
    className: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300",
  },
} as const

type UserStatusFilter = "all" | keyof typeof STATUS_META


function draftFromUser(user: AuthUser): UserDraft {
  return {
    display_name: user.display_name,
    department_code: user.department_code,
    role_code: user.role_code,
    status: user.status,
  }
}

function defaultRole(roles: AuthRole[], departmentCode: string) {
  const ordinaryRoles = roles.filter(role => role.code !== "super_admin")
  return ordinaryRoles.find(role => role.department_code === departmentCode)?.code ?? ordinaryRoles[0]?.code ?? ""
}

function userInitial(user: AuthUser) {
  return (user.display_name || user.username || "?").trim().slice(0, 1).toUpperCase()
}

function getStatusMeta(status: string) {
  return STATUS_META[status as keyof typeof STATUS_META] ?? STATUS_META.disabled
}

function hasDraftChanges(user: AuthUser, draft: UserDraft) {
  return (
    draft.display_name !== user.display_name
    || draft.department_code !== user.department_code
    || draft.role_code !== user.role_code
    || draft.status !== user.status
  )
}

function buildPageRange(current: number, total: number): (number | "ellipsis")[] {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1)
  const pages: (number | "ellipsis")[] = [1]
  if (current > 3) pages.push("ellipsis")
  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)
  for (let value = start; value <= end; value += 1) pages.push(value)
  if (current < total - 2) pages.push("ellipsis")
  pages.push(total)
  return pages
}

function RoleDescription({ role, username }: { role: AuthRole | undefined; username: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`查看 ${username} 的角色权限`}
          title="查看角色权限"
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-muted data-[state=open]:text-foreground"
        >
          <Info aria-hidden="true" className="size-3.5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="角色权限说明"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-[150] w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-border bg-popover p-3.5 text-popover-foreground shadow-lg outline-none"
        >
          <div className="flex items-center gap-2 text-xs font-semibold">
            <ShieldCheck aria-hidden="true" className="size-3.5 text-muted-foreground" />
            {role?.name || "角色权限"}
          </div>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">{role?.description || "暂无角色说明"}</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function StatusFilter({ value, label, count, selected, disabled, onSelect }: {
  value: UserStatusFilter
  label: string
  count: number
  selected: boolean
  disabled: boolean
  onSelect: (value: UserStatusFilter) => void
}) {
  return (
    <button
      type="button"
      aria-label={`${label} ${count}`}
      aria-pressed={selected}
      aria-controls="admin-user-list"
      disabled={disabled}
      onClick={() => onSelect(value)}
      className={cn(
        "relative inline-flex h-12 shrink-0 cursor-pointer items-center justify-center gap-1.5 px-0.5 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-ring disabled:cursor-wait @3xl:h-15",
        selected && "text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-t-full after:bg-foreground",
      )}
    >
      {value !== "all" && <span aria-hidden className={cn("size-1.5 rounded-full", value === "active" ? "bg-emerald-500" : "bg-rose-500")} />}
      <span>{value === "all" ? "全部账号" : STATUS_META[value].label}</span>
      <span className={cn("rounded-md bg-muted px-1.5 py-0.5 text-[11px] leading-4 tabular-nums", selected && "bg-primary text-primary-foreground")}>
        {count}
      </span>
    </button>
  )
}

function AccountActions({ username, onReset, onUnbind, disabled }: {
  username: string
  onReset?: () => void
  onUnbind?: () => void
  disabled: boolean
}) {
  if (!onReset && !onUnbind) return null
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button type="button" variant="ghost" size="icon" className="shadow-none" aria-label={`${username} 的更多操作`} title="更多操作" disabled={disabled}>
          <Ellipsis aria-hidden />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} collisionPadding={10} aria-label={`${username} 的账号操作`}
          className="z-[130] w-40 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none">
          {onReset && <Popover.Close asChild>
            <Button type="button" variant="ghost" className="h-9 w-full justify-start gap-2 text-[13px] shadow-none" onClick={onReset}>
              <KeyRound aria-hidden />重置密码
            </Button>
          </Popover.Close>}
          {onUnbind && <Popover.Close asChild>
            <Button type="button" variant="ghost" className="h-9 w-full justify-start gap-2 text-[13px] shadow-none text-destructive hover:bg-destructive/5 hover:text-destructive" onClick={onUnbind}>
              <Unlink2 aria-hidden />解除飞书绑定
            </Button>
          </Popover.Close>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function ResetPasswordDialog({ user, onClose, onSaved }: {
  user: AuthUser
  onClose: () => void
  onSaved: () => void
}) {
  const [password, setPassword] = useState("")
  const [visible, setVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  async function save() {
    if (!password.trim() || saving) return
    setSaving(true)
    setError("")
    try {
      await updateAdminUser(user.id, { password })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "重置密码失败")
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose() }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>重置密码</DialogTitle>
          <DialogDescription className="break-all">
            为 {user.display_name || user.username}{user.display_name && user.username !== user.display_name ? `（${user.username}）` : ""} 设置新密码。
          </DialogDescription>
        </DialogHeader>
        <form className="mt-5 space-y-4" onSubmit={event => { event.preventDefault(); void save() }}>
          <div>
            <label htmlFor="admin-reset-password" className="mb-1.5 block text-xs font-medium">新密码</label>
            <div className="relative">
              <Input id="admin-reset-password" type={visible ? "text" : "password"} aria-label={`${user.username}的新密码`}
                value={password} autoComplete="new-password" placeholder="请输入新密码" className="pr-10" required disabled={saving}
                onChange={event => setPassword(event.target.value)} />
              <Button type="button" variant="ghost" size="icon" className="absolute inset-y-0 right-0.5 my-auto text-muted-foreground shadow-none"
                aria-label={`${visible ? "隐藏" : "显示"} ${user.username} 的新密码`} aria-pressed={visible}
                disabled={saving} onClick={() => setVisible(!visible)}>
                {visible ? <EyeOff /> : <Eye />}
              </Button>
            </div>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
            <Button type="submit" disabled={!password.trim() || saving}>{saving ? "保存中…" : "确认重置"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function UserAdminPage() {
  const { user: currentUser, hasPermission } = useAuth()
  const canCreateAccount = canUseFeature(currentUser, "/admin", "create", true)
  const canSetPageAccess = currentUser?.role_code === "super_admin"
  const canEditAccount = canUseFeature(currentUser, "/admin", "edit", true)
  const canUnbindAccount = canUseFeature(currentUser, "/admin", "unbind", true)
  const [groups, setGroups] = useState<AccessGroup[]>([])
  const [brands, setBrands] = useState<AccessBrand[]>([])
  const [groupsOpen, setGroupsOpen] = useState(false)
  const [users, setUsers] = useState<AuthUser[]>([])
  const [departments, setDepartments] = useState<AuthDepartment[]>([])
  const [roles, setRoles] = useState<AuthRole[]>([])
  const [drafts, setDrafts] = useState<Record<number, Partial<UserDraft>>>({})
  const [page, setPage] = useSessionQueryState("users:page", 1)
  const [pageSize, setPageSize] = useSessionQueryState("users:pageSize", PAGE_SIZES[0])
  const [nameInput, setNameInput] = useSessionQueryState("users:nameInput", "")
  const [nameQuery, setNameQuery] = useSessionQueryState("users:nameQuery", "")
  const [statusFilter, setStatusFilter] = useSessionQueryState<UserStatusFilter>("users:statusFilter", "all")
  const [total, setTotal] = useState(0)
  const [userStats, setUserStats] = useState({ total: 0, active: 0, disabled: 0, departmentCount: 0 })
  const [loading, setLoading] = useState(true)
  const [savingId, setSavingId] = useState<number | null>(null)
  const [passwordTarget, setPasswordTarget] = useState<AuthUser | null>(null)
  const [unbindTarget, setUnbindTarget] = useState<AuthUser | null>(null)
  const [unbinding, setUnbinding] = useState(false)
  const [message, setMessage] = useState("")
  const [operationLogOpen, setOperationLogOpen] = useState(false)
  const [pageAccessUser, setPageAccessUser] = useState<AuthUser | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [showCreatePassword, setShowCreatePassword] = useState(false)
  const [showCreateConfirmPassword, setShowCreateConfirmPassword] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState("")
  const [createAccessExpanded, setCreateAccessExpanded] = useState(false)
  const [createDraft, setCreateDraft] = useState<CreateUserDraft>({
    username: "",
    display_name: "",
    department_code: "",
    role_code: "",
    status: "active",
    password: "",
    confirm_password: "",
    page_access: {},
    group_ids: [],
  })

  const rolesByDepartment = useMemo(() => {
    return roles.reduce<Record<string, AuthRole[]>>((acc, role) => {
      const key = role.department_code ?? "all"
      acc[key] = [...(acc[key] ?? []), role]
      return acc
    }, {})
  }, [roles])

  const roleByCode = useMemo(() => {
    return Object.fromEntries(roles.map((role) => [role.code, role]))
  }, [roles])

  const roleOptions = (departmentCode: string, existingRole?: string) => [
    ...(rolesByDepartment.all ?? []),
    ...(rolesByDepartment[departmentCode] ?? []),
  ].filter(role => canSetPageAccess || role.code !== "super_admin" || role.code === existingRole)
  const createRoleOptions = roleOptions(createDraft.department_code)
  const createRole = roleByCode[createDraft.role_code]
  const createAccessCount = Object.keys(createDraft.page_access).length

  const load = useCallback(async (preserveMessage = false) => {
    setLoading(true)
    if (!preserveMessage) setMessage("")
    try {
      const [options, userResponse] = await Promise.all([
        getAuthOptions(),
        listAdminUsers({
          page,
          pageSize,
          nameQuery: nameQuery || undefined,
          ...(statusFilter === "all" ? {} : { status: statusFilter }),
        }),
      ])
      const totalPages = Math.max(1, Math.ceil(userResponse.total / pageSize))
      if (page > totalPages) {
        setPage(totalPages)
        return
      }
      setDepartments(options.departments)
      setRoles(options.roles)
      setGroups(userResponse.access_groups ?? [])
      setBrands(userResponse.access_brands ?? [])
      setUsers(userResponse.items)
      setTotal(userResponse.total)
      setUserStats({
        total: userResponse.stats.total ?? userResponse.total,
        active: userResponse.stats.active,
        disabled: userResponse.stats.disabled,
        departmentCount: userResponse.stats.department_count,
      })
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "加载用户失败")
    } finally {
      setLoading(false)
    }
  }, [nameQuery, page, pageSize, setGroups, setMessage, setPage, setUsers, statusFilter])

  const canManageUsers = hasPermission("system.admin")
  useEffect(() => {
    if (!canManageUsers) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void load(true)
    })
    return () => { cancelled = true }
  }, [canManageUsers, load])

  const filterByStatus = (status: UserStatusFilter) => {
    setStatusFilter(status === statusFilter ? "all" : status)
    setPage(1)
  }

  // Only keep edited fields. Refreshing a saved account must not discard other rows' drafts.
  const updateDraft = (user: AuthUser, patch: Partial<UserDraft>) => {
    setDrafts(current => {
      const row = { ...current[user.id], ...patch }
      for (const field of Object.keys(row) as (keyof UserDraft)[]) {
        if (row[field] === user[field]) delete row[field]
      }
      return { ...current, [user.id]: row }
    })
  }
  const clearDraft = (id: number) => setDrafts(current => {
    const next = { ...current }
    delete next[id]
    return next
  })

  const saveUser = async (user: AuthUser) => {
    const draft = { ...draftFromUser(user), ...drafts[user.id] }
    if (!hasDraftChanges(user, draft) || savingId !== null) return
    setSavingId(user.id)
    setMessage("")
    try {
      const response = await updateAdminUser(user.id, {
        display_name: draft.display_name,
        department_code: draft.department_code,
        role_code: draft.role_code,
        status: draft.status,
      })
      setUsers((current) => current.map((item) => item.id === user.id ? { ...item, ...response.item } : item))
      clearDraft(user.id)
      await load(true)
      setMessage("用户已更新")
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "保存失败")
    } finally {
      setSavingId(null)
    }
  }

  const openCreateDialog = () => {
    const departmentCode = departments[0]?.code ?? ""
    setCreateDraft({
      username: "",
      display_name: "",
      department_code: departmentCode,
      role_code: defaultRole(roleOptions(departmentCode), departmentCode),
      status: "active",
      password: "",
      confirm_password: "",
      page_access: {},
      group_ids: [],
    })
    setCreateError("")
    setCreateAccessExpanded(false)
    setShowCreatePassword(false)
    setShowCreateConfirmPassword(false)
    setCreateOpen(true)
  }

  const updateCreateDraft = (patch: Partial<CreateUserDraft>) => {
    setCreateDraft((current) => ({
      ...current,
      ...patch,
      ...(patch.role_code === "super_admin" ? { page_access: {}, group_ids: [] } : {}),
    }))
  }

  const changeCreateDepartment = (departmentCode: string) => {
    updateCreateDraft({
      department_code: departmentCode,
      role_code: defaultRole(roleOptions(departmentCode), departmentCode),
    })
  }

  const submitCreateUser = async () => {
    const username = createDraft.username.trim()
    const displayName = createDraft.display_name.trim()
    if (username.length < 2) {
      setCreateError("账号至少需要 2 个字符")
      return
    }
    if (/\s/.test(username)) {
      setCreateError("账号不能包含空格")
      return
    }
    if (!displayName) {
      setCreateError("请输入姓名")
      return
    }
    if (!createDraft.department_code || !createDraft.role_code) {
      setCreateError("请选择部门和角色")
      return
    }
    if (createDraft.password.length < 8) {
      setCreateError("密码至少需要 8 个字符")
      return
    }
    if (createDraft.password !== createDraft.confirm_password) {
      setCreateError("两次输入的密码不一致")
      return
    }

    setCreating(true)
    setCreateError("")
    try {
      const response = await createAdminUser({
        username,
        display_name: displayName,
        department_code: createDraft.department_code,
        role_code: createDraft.role_code,
        status: createDraft.status,
        password: createDraft.password,
        ...(createDraft.group_ids.length && createDraft.role_code !== "super_admin" ? { group_ids: createDraft.group_ids } : {}),
        ...(canSetPageAccess && createDraft.role_code !== "super_admin" && createAccessCount > 0
          ? { page_access: createDraft.page_access }
          : {}),
      })
      setCreateOpen(false)
      setNameInput("")
      if (page !== 1 || nameQuery || statusFilter !== "all") {
        setPage(1)
        setNameQuery("")
        setStatusFilter("all")
      } else {
        await load(true)
      }
      setMessage(response.message)
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "创建账号失败")
    } finally {
      setCreating(false)
    }
  }

  async function unbindFeishu(user: AuthUser) {
    if (unbinding) return
    setUnbinding(true)
    setMessage("")
    try {
      const result = await unbindAdminUserFeishu(user.id)
      setUsers((current) => current.map((item) => item.id === user.id ? { ...item, feishu_bound: result.bound } : item))
      setMessage(result.message)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "解除飞书绑定失败")
    } finally {
      setUnbinding(false)
    }
  }

  const showFeishu = users.some(user => user.feishu_bound !== undefined)
  const groupNames = new Map(groups.map(group => [group.id, group.name]))

  const renderUser = (user: AuthUser, card = false) => {
    const draft = { ...draftFromUser(user), ...drafts[user.id] }
    const changed = hasDraftChanges(user, draft)
    const isSaving = savingId === user.id
    const editable = canEditAccount && (canSetPageAccess || user.role_code !== "super_admin")
    const locked = !editable || isSaving
    const canSetPermissions = user.role_code !== "super_admin" && (canSetPageAccess ||
      (canEditAccount && groups.length > 0 && currentUser?.id !== user.id && !user.permissions.includes("system.admin") && !user.permissions.includes("*")))
    const availableRoles = roleOptions(draft.department_code, user.role_code)
    const validationMessage = !draft.display_name.trim() ? "请填写姓名" : !draft.role_code ? "请选择角色" : ""
    const selectedRole = roleByCode[draft.role_code]
    const assigned = (user.group_ids ?? []).map(id => groupNames.get(id)).filter(name => name !== undefined)
    const status = getStatusMeta(draft.status)
    const changeDepartment = (departmentCode: string) => {
      const nextRoles = roleOptions(departmentCode)
      updateDraft(user, {
        department_code: departmentCode,
        role_code: nextRoles.some(role => role.code === draft.role_code) ? draft.role_code : defaultRole(nextRoles, departmentCode),
      })
    }

    const identity = (
      <div className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full border border-border/70 bg-muted text-sm font-medium">
          {userInitial(user)}
        </span>
        <div className="min-w-0 flex-1">
          <Input aria-label={`${user.username}的姓名`} value={draft.display_name} title={editable ? `点击编辑姓名 · ${draft.display_name || user.username}` : draft.display_name || user.username}
            readOnly={!editable} disabled={isSaving} placeholder="填写姓名"
            onChange={event => updateDraft(user, { display_name: event.target.value })}
            className={cn("-ml-1.5 h-8 truncate rounded-md border-transparent bg-transparent px-1.5 text-sm font-semibold shadow-none",
              editable && "hover:border-border hover:bg-background focus:bg-background focus-visible:ring-2",
              draft.display_name !== user.username && "h-6")} />
          {draft.display_name !== user.username && <p className="mt-0.5 truncate text-xs text-muted-foreground" title={user.username}>{user.username}</p>}
        </div>
      </div>
    )
    const fieldStyle = "h-8 min-w-0 appearance-none truncate rounded-md border-transparent bg-transparent py-1 pr-6 pl-1.5 text-[13px] shadow-none hover:border-border hover:bg-background focus-visible:bg-background focus-visible:ring-2 disabled:cursor-default disabled:bg-transparent disabled:opacity-100"
    const arrow = !locked && <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-muted-foreground/65" />
    const department = (
      <div className="relative -ml-1.5 min-w-0 max-w-36">
        <Select aria-label={`${user.username}的部门`} value={draft.department_code} disabled={locked} className={fieldStyle}
          title={departments.find(item => item.code === draft.department_code)?.name ?? user.department_name}
          onChange={event => changeDepartment(event.target.value)}>
          {departments.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
        </Select>
        {arrow}
      </div>
    )
    const role = (
      <div className="-ml-1.5 flex min-w-0 max-w-52 items-center">
        <div className="relative min-w-0 flex-1">
          <Select aria-label={`${user.username}的角色`} value={draft.role_code} disabled={locked}
            className={fieldStyle} title={selectedRole?.name ?? user.role_name}
            onChange={event => updateDraft(user, { role_code: event.target.value })}>
            {!draft.role_code && <option value="" disabled>请选择角色</option>}
            {availableRoles.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
          </Select>
          {arrow}
        </div>
        <RoleDescription role={selectedRole} username={user.username} />
      </div>
    )
    const memberships = assigned.length ? (
      <div className={cn("flex min-w-0 items-center gap-1", card && "flex-wrap")} title={assigned.join("、")}>
        {(card ? assigned : assigned.slice(0, 1)).map(name => (
          <span key={name} className={cn("rounded-md bg-muted px-2 py-1 text-xs", card ? "break-all" : "truncate")}>{name}</span>
        ))}
        {!card && assigned.length > 1 && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">+{assigned.length - 1}</span>}
      </div>
    ) : <span className="text-xs text-muted-foreground">{user.role_code === "super_admin" ? "全部权限" : "未分组"}</span>
    const feishu = user.feishu_bound === undefined ? null : (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
        {user.feishu_bound ? <Link2 aria-hidden className="size-3.5" /> : <Unlink2 aria-hidden className="size-3.5" />}
        {card && "飞书"}{user.feishu_bound ? "已绑定" : "未绑定"}
      </span>
    )
    const statusControl = (
      <div className={cn("relative flex h-7 shrink-0 items-center rounded-full border border-transparent", locked ? "w-[66px]" : "w-[78px]", status.className)}>
        <span aria-hidden className="pointer-events-none absolute left-2.5 size-1.5 rounded-full bg-current" />
        <Select aria-label={`${user.username}的状态`} disabled={locked} value={draft.status}
          onChange={event => updateDraft(user, { status: event.target.value })}
          className="h-full appearance-none rounded-full border-transparent bg-transparent py-0 pr-1 pl-5 text-xs font-medium text-inherit shadow-none focus-visible:ring-2 disabled:cursor-default disabled:bg-transparent disabled:opacity-100">
          {STATUS_OPTIONS.map(item => <option key={item.value} value={item.value} className="bg-card text-foreground">{item.label}</option>)}
        </Select>
        {!locked && <ChevronDown aria-hidden className="pointer-events-none absolute right-2 size-3" />}
      </div>
    )
    const actions = (
      <div className="flex shrink-0 items-center justify-end gap-1">
        {changed ? (
          <>
            <Button type="button" size="icon" variant="ghost" aria-label={`撤销 ${user.username} 的修改`}
              title="撤销本行修改" disabled={isSaving} onClick={() => clearDraft(user.id)}>
              <Undo2 aria-hidden />
            </Button>
            <Button type="button" size="sm" onClick={() => void saveUser(user)} aria-label={`保存账号 ${user.username}`}
              disabled={!editable || !!validationMessage || savingId !== null} className="h-8">
              {isSaving ? <Loader2 className="animate-spin" /> : !validationMessage && <Save />}
              {isSaving ? "保存中" : validationMessage || "保存"}
            </Button>
          </>
        ) : (
          <>
            {canSetPermissions && <Button type="button" size="sm" variant="ghost" className="h-8 gap-1.5 px-2 shadow-none"
              aria-label={`设置 ${user.display_name || user.username} 的${canSetPageAccess ? "页面权限" : "权限分组"}`} onClick={() => setPageAccessUser(user)}>
              {canSetPageAccess ? <><ShieldCheck aria-hidden className="text-muted-foreground" />页面权限</> : <><UsersRound aria-hidden className="text-muted-foreground" />调整分组</>}
            </Button>}
            <AccountActions username={user.username} disabled={unbinding || savingId !== null}
              onReset={editable ? () => setPasswordTarget(user) : undefined}
              onUnbind={canUnbindAccount && user.feishu_bound ? () => setUnbindTarget(user) : undefined} />
          </>
        )}
      </div>
    )
    if (card) return (
      <article key={user.id} className={cn("min-w-0 rounded-xl border bg-card p-3.5", changed && "border-amber-400/75 bg-amber-50/50 dark:bg-amber-950/20")}>
        <div className="flex items-center justify-between gap-2">{identity}{statusControl}</div>
        <div className="mt-3 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1">
          <div className="text-xs text-muted-foreground">所属部门</div>
          <div className="text-xs text-muted-foreground">角色</div>
          {department}{role}
        </div>
        <div className="mt-1 flex min-h-7 items-center gap-2 text-xs">
          <span className="shrink-0 text-muted-foreground">权限分组</span>{memberships}
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-border/70 pt-2">
          {changed ? <span className="text-xs text-amber-700 dark:text-amber-300">待保存</span> : feishu ?? <span />}{actions}
        </div>
      </article>
    )
    return (
      <tr key={user.id} data-dirty={changed || undefined}
        className={cn("group transition-colors hover:bg-muted/35 focus-within:bg-muted/25", changed && "bg-amber-50/60 hover:bg-amber-50/60 focus-within:bg-amber-50/60 dark:bg-amber-950/25")}>
        <td className={cn("relative py-2.5 pr-3 pl-5 align-middle", changed && "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-r before:bg-amber-500")}>{identity}</td>
        <td className="px-3 py-2.5">{department}</td>
        <td className="px-3 py-2.5">{role}</td>
        <td className="px-3 py-2.5">{memberships}</td>
        {showFeishu && <td className="px-3 py-2.5">{feishu ?? "—"}</td>}
        <td className="px-3 py-2.5">{statusControl}</td>
        <td className="sticky right-0 py-2.5 pr-4 pl-1 text-right">{actions}</td>
      </tr>
    )
  }

  if (!canManageUsers) {
    return (
      <div className="app-page">
        <div className="app-content">
          <div className="surface-panel p-8 text-sm text-muted-foreground">当前账号没有用户管理权限。</div>
        </div>
      </div>
    )
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const pageRange = buildPageRange(page, totalPages)
  const changedUserCount = users.filter(user => drafts[user.id] && hasDraftChanges(user, { ...draftFromUser(user), ...drafts[user.id] })).length
  const filterBusy = loading || creating || savingId !== null
  const emptyMessage = statusFilter !== "all"
    ? `未找到符合条件的${STATUS_META[statusFilter].label}账号`
    : nameQuery ? "未找到匹配姓名的用户" : "暂无用户"

  return (
    <div className="app-page">
      <div className="app-content @container min-w-0 max-w-[1440px] gap-4">
        <header className="flex flex-wrap items-center justify-between gap-3 pt-1.5 pb-1">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h1 className="page-title">用户管理</h1>
            {changedUserCount > 0 ? (
              <span role="status" className="inline-flex items-center gap-1.5 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
                当前页有 {changedUserCount} 个账号待保存
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 border-l pl-3 text-xs text-muted-foreground">
                <Building2 aria-hidden className="size-3.5" />{userStats.departmentCount} 个部门
              </span>
            )}
          </div>
          <div className="flex w-full flex-wrap items-center justify-end gap-1.5 @md:w-auto @2xl:gap-2">
            {canSetPageAccess && (
              <Button asChild variant="ghost" className="px-2 text-xs text-muted-foreground shadow-none @2xl:text-[13px]">
                <Link href="/admin/mcp-tokens" scroll={false} aria-label="MCP Token 管理" title="MCP Token 管理">
                  <KeyRound /><span className="hidden @lg:inline">MCP Token 管理</span>
                </Link>
              </Button>
            )}
            {canUseFeature(currentUser, "/admin", "logs", true) &&
              <Button type="button" variant="ghost" className="px-2 text-xs text-muted-foreground shadow-none @2xl:text-[13px]"
                title="操作日志" aria-label="操作日志" onClick={() => setOperationLogOpen(true)}>
                <History /><span className="hidden @lg:inline">操作日志</span>
              </Button>}
            {canSetPageAccess && <Button variant="outline" type="button" className="h-9 flex-1 text-[13px] @md:flex-none" onClick={() => setGroupsOpen(true)}>
              <UsersRound />权限分组
            </Button>}
            {canCreateAccount && <Button type="button" className="h-9 flex-1 text-[13px] @md:flex-none" onClick={openCreateDialog} disabled={loading}>
              <Plus />创建账号
            </Button>}
          </div>
        </header>

        {message && (
          <div aria-live="polite" className="flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm">
            <Info aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">{message}</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭提示" onClick={() => setMessage("")}><X /></Button>
          </div>
        )}

        <section id="admin-user-list" aria-label="系统账号" aria-busy={loading} className="overflow-hidden rounded-2xl border bg-card shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-x-4 border-b px-3 @lg:px-5">
            <div className="flex w-full items-center justify-between gap-1 overflow-x-auto @3xl:w-auto @3xl:gap-6">
              <StatusFilter label="账号总数" value="all" count={userStats.total} selected={statusFilter === "all"} onSelect={filterByStatus} disabled={filterBusy} />
              <StatusFilter label="启用账号" value="active" count={userStats.active} selected={statusFilter === "active"} onSelect={filterByStatus} disabled={filterBusy} />
              <StatusFilter label="禁用账号" value="disabled" count={userStats.disabled} selected={statusFilter === "disabled"} onSelect={filterByStatus} disabled={filterBusy} />
            </div>
            <form className="flex w-full items-center gap-2 border-t py-2.5 @3xl:w-auto @3xl:border-0"
              onSubmit={event => {
                event.preventDefault()
                setPage(1)
                setNameQuery(nameInput.trim())
              }}>
              <div className="relative min-w-0 flex-1 @3xl:w-56 @3xl:flex-none @5xl:w-64">
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input id="user-name-filter" aria-label="姓名筛选" value={nameInput} onChange={event => setNameInput(event.target.value)}
                  placeholder="搜索姓名" className="h-8 bg-background pr-8 pl-9 text-[13px] shadow-none" />
                {(nameInput || nameQuery) && <button type="button" title="清空" aria-label="清空" disabled={loading}
                  className="absolute inset-y-0 right-0 grid w-8 cursor-pointer place-items-center text-muted-foreground hover:text-foreground"
                  onClick={() => { setNameInput(""); setNameQuery(""); setPage(1) }}>
                  <X className="size-3.5" />
                </button>}
              </div>
              <Button type="submit" variant="outline" className="px-3 text-[13px] shadow-none" disabled={loading}>查询</Button>
              <Button type="button" size="icon" variant="ghost" title="刷新" aria-label="刷新" className="shadow-none"
                onClick={() => void load()} disabled={filterBusy}>
                <RefreshCw className={cn("text-muted-foreground", loading && "animate-spin")} />
              </Button>
            </form>
          </div>
          <div className="hidden @4xl:block">
            <table aria-label="系统账号列表" className="w-full table-fixed border-collapse text-sm">
              <colgroup>
                <col />
                <col className="w-[11%] @6xl:w-[13%]" />
                <col className="w-[19%]" />
                <col className="w-[13%] @6xl:w-[16%]" />
                {showFeishu && <col className="w-[100px] @6xl:w-[12%]" />}
                <col className="w-[104px] @6xl:w-[11%]" />
                <col className="w-[158px] @6xl:w-[170px]" />
              </colgroup>
              <thead className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="py-3 pr-3 pl-5 font-medium">姓名 / 登录账号</th>
                  <th scope="col" className="px-3 py-3 font-medium">所属部门</th>
                  <th scope="col" className="px-3 py-3 font-medium">角色</th>
                  <th scope="col" className="px-3 py-3 font-medium">权限分组</th>
                  {showFeishu && <th scope="col" className="px-3 py-3 font-medium">飞书绑定</th>}
                  <th scope="col" className="px-3 py-3 font-medium">账号状态</th>
                  <th scope="col" className="sticky right-0 py-3 pr-6 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/75">
                {!users.length && <tr><td className="py-14 text-center text-muted-foreground" colSpan={showFeishu ? 7 : 6}>
                  {loading ? "正在加载用户…" : emptyMessage}
                </td></tr>}
                {users.map(user => renderUser(user))}
              </tbody>
            </table>
          </div>
          <div role="group" aria-label="账号卡片" className="grid gap-3 bg-muted/30 p-2.5 @xl:grid-cols-2 @4xl:hidden">
            {!users.length && <div className="col-span-full py-12 text-center text-sm text-muted-foreground">
              {loading ? "正在加载用户…" : emptyMessage}
            </div>}
            {users.map(user => renderUser(user, true))}
          </div>

          {total > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>第 {total === 0 ? 0 : (page - 1) * pageSize + 1}-{Math.min(page * pageSize, total)} 条，共 {total} 条</span>
                <Select
                  aria-label="每页显示条数"
                  value={String(pageSize)}
                  onChange={(event) => {
                    setPageSize(Number(event.target.value))
                    setPage(1)
                  }}
                  className="h-8 w-20 bg-background text-xs"
                >
                  {PAGE_SIZES.map((size) => <option key={size} value={String(size)}>{size} 条</option>)}
                </Select>
              </div>
              {totalPages > 1 ? (
                <Pagination className="mx-0 w-auto">
                  <PaginationContent>
                    <PaginationItem>
                      <PaginationPrevious
                        text="上一页"
                        onClick={() => setPage((current) => Math.max(1, current - 1))}
                        className={page <= 1 ? "pointer-events-none opacity-50" : "cursor-pointer"}
                      />
                    </PaginationItem>
                    {pageRange.map((item, index) => item === "ellipsis" ? (
                      <PaginationItem key={`ellipsis-${index}`}><PaginationEllipsis /></PaginationItem>
                    ) : (
                      <PaginationItem key={item}>
                        <PaginationLink
                          isActive={item === page}
                          onClick={() => item !== page && setPage(item)}
                          className={item === page ? "cursor-default" : "cursor-pointer"}
                        >
                          {item}
                        </PaginationLink>
                      </PaginationItem>
                    ))}
                    <PaginationItem>
                      <PaginationNext
                        text="下一页"
                        onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                        className={page >= totalPages ? "pointer-events-none opacity-50" : "cursor-pointer"}
                      />
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>
              ) : null}
            </div>
          ) : null}
        </section>
        <Dialog
          open={canCreateAccount && createOpen}
          onOpenChange={(open) => {
            if (!creating) setCreateOpen(open)
          }}
        >
          <DialogContent className="flex max-h-[88svh] max-w-xl flex-col gap-0 overflow-hidden p-0">
            <DialogHeader className="shrink-0 border-b border-border px-4 py-4 sm:px-6">
              <DialogTitle>创建账号</DialogTitle>
              <DialogDescription>选择部门和角色，确定新账号的默认权限。</DialogDescription>
            </DialogHeader>
            <form
              className="flex min-h-0 flex-col"
              onSubmit={(event) => {
                event.preventDefault()
                if (!creating) void submitCreateUser()
              }}
            >
              <div className="min-h-0 space-y-5 overflow-y-auto px-4 py-5 sm:px-6">
                <fieldset disabled={creating} className="grid min-w-0 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground" htmlFor="create-username">登录账号</label>
                    <Input
                      id="create-username"
                      value={createDraft.username}
                      onChange={(event) => updateCreateDraft({ username: event.target.value })}
                      placeholder="请输入登录账号"
                      autoComplete="off"
                      autoFocus
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground" htmlFor="create-display-name">姓名</label>
                    <Input
                      id="create-display-name"
                      value={createDraft.display_name}
                      onChange={(event) => updateCreateDraft({ display_name: event.target.value })}
                      placeholder="请输入姓名"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground" htmlFor="create-department">部门</label>
                    <Select
                      id="create-department"
                      value={createDraft.department_code}
                      onChange={(event) => changeCreateDepartment(event.target.value)}
                    >
                      {departments.map((department) => (
                        <option key={department.code} value={department.code}>{department.name}</option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground" htmlFor="create-role">角色</label>
                    <Select
                      id="create-role"
                      value={createDraft.role_code}
                      onChange={(event) => updateCreateDraft({ role_code: event.target.value })}
                    >
                      {!createDraft.role_code && <option value="" disabled>请选择角色</option>}
                      {createRoleOptions.map((role) => (
                        <option key={role.code} value={role.code}>{role.name}</option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground" htmlFor="create-password">初始密码</label>
                    <div className="relative">
                      <Input
                        id="create-password"
                        className="pr-10"
                        type={showCreatePassword ? "text" : "password"}
                        value={createDraft.password}
                        onChange={(event) => updateCreateDraft({ password: event.target.value })}
                        placeholder="至少 8 个字符"
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        className="absolute inset-y-0 right-0 flex w-10 cursor-pointer items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        aria-label={showCreatePassword ? "隐藏初始密码" : "显示初始密码"}
                        aria-pressed={showCreatePassword}
                        aria-controls="create-password"
                        onClick={() => setShowCreatePassword((visible) => !visible)}
                      >
                        {showCreatePassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground" htmlFor="create-confirm-password">确认密码</label>
                    <div className="relative">
                      <Input
                        id="create-confirm-password"
                        className="pr-10"
                        type={showCreateConfirmPassword ? "text" : "password"}
                        value={createDraft.confirm_password}
                        onChange={(event) => updateCreateDraft({ confirm_password: event.target.value })}
                        placeholder="再次输入密码"
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        className="absolute inset-y-0 right-0 flex w-10 cursor-pointer items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        aria-label={showCreateConfirmPassword ? "隐藏确认密码" : "显示确认密码"}
                        aria-pressed={showCreateConfirmPassword}
                        aria-controls="create-confirm-password"
                        onClick={() => setShowCreateConfirmPassword((visible) => !visible)}
                      >
                        {showCreateConfirmPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground" htmlFor="create-status">账号状态</label>
                    <Select
                      id="create-status"
                      value={createDraft.status}
                      onChange={(event) => updateCreateDraft({ status: event.target.value })}
                    >
                      {STATUS_OPTIONS.map((status) => (
                        <option key={status.value} value={status.value}>{status.label}</option>
                      ))}
                    </Select>
                  </div>
                </fieldset>

                {createRole && createRole.code !== "super_admin" && <MembershipFields
                  groups={groups} ids={createDraft.group_ids} onChange={group_ids => updateCreateDraft({ group_ids })} disabled={creating}
                />}
                {canSetPageAccess && createRole && (
                  <section className="rounded-lg border border-border">
                    {createRole.code === "super_admin" ? (
                      <div className="flex items-center gap-3 px-3 py-3">
                        <ShieldCheck aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                        <div>
                          <h3 className="text-sm font-medium">页面权限</h3>
                          <p className="text-xs text-muted-foreground">超级管理员拥有全部页面和功能权限</p>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          aria-expanded={createAccessExpanded}
                          aria-controls="create-page-access-fields"
                          onClick={() => setCreateAccessExpanded((expanded) => !expanded)}
                          className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-3 text-left hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <ShieldCheck aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                          <span className="flex-1">
                            <span className="block text-sm font-medium">页面权限</span>
                            <span className="block text-xs text-muted-foreground">
                              {createAccessCount ? `已单独设置 ${createAccessCount} 项` : createDraft.group_ids.length ? `继承 ${createDraft.group_ids.length} 个分组的权限` : `沿用${createRole.name}的默认权限`}
                            </span>
                          </span>
                          <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform", createAccessExpanded && "rotate-180")} />
                        </button>
                        {createAccessExpanded && (
                          <div id="create-page-access-fields" className="space-y-3 border-t border-border p-1.5 sm:p-3">
                            <p className="text-xs text-muted-foreground">每行勾选一项，取消即恢复默认。点页面名可设置品牌和功能。</p>
                            <PageAccessFields
                              user={{ role_code: createRole.code, department_code: createDraft.department_code, permissions: createRole.permissions }}
                              groups={groups.filter(group => createDraft.group_ids.includes(group.id))}
                              brands={brands}
                              className="max-h-[55svh]"
                              settings={createDraft.page_access}
                              onChange={(page_access) => updateCreateDraft({ page_access })}
                              disabled={creating}
                            />
                          </div>
                        )}
                      </>
                    )}
                  </section>
                )}
              </div>

              {createError ? (
                <div role="alert" className="mx-4 mb-3 flex shrink-0 items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-sm text-destructive sm:mx-6">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{createError}</span>
                </div>
              ) : null}

              <DialogFooter className="shrink-0 border-t border-border px-4 py-3 sm:px-6">
                <Button type="button" variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>取消</Button>
                <Button type="submit" disabled={creating}>
                  {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  {creating ? "创建中" : "创建账号"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        <OperationLogDialog
          module="user"
          title="用户管理操作日志"
          open={operationLogOpen}
          onOpenChange={setOperationLogOpen}
        />
        {canSetPageAccess && groupsOpen && <AccessGroupsDialog groups={groups} brands={brands}
          onClose={() => setGroupsOpen(false)} reload={() => load(true)} />}
        {pageAccessUser && (
          <UserPageAccessDialog
            key={pageAccessUser.id}
            user={pageAccessUser}
            groups={groups}
            brands={brands}
            membershipOnly={!canSetPageAccess}
            onClose={() => setPageAccessUser(null)}
            onSaved={(updated) => {
              setUsers((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item))
              setGroups(current => current.map(group => ({
                ...group,
                member_count: group.member_count + Number(!!updated.group_ids?.includes(group.id)) - Number(!!pageAccessUser.group_ids?.includes(group.id)),
              })))
              setPageAccessUser(null)
              setMessage("页面权限已保存")
            }}
          />
        )}
        {passwordTarget && canEditAccount && <ResetPasswordDialog user={passwordTarget}
          onClose={() => setPasswordTarget(null)}
          onSaved={() => {
            setMessage(`${passwordTarget.display_name || passwordTarget.username} 的密码已重置`)
            setPasswordTarget(null)
          }} />}
        <ConfirmDialog
          open={canUnbindAccount && unbindTarget !== null}
          title="解除飞书绑定"
          description={`解除 ${unbindTarget?.display_name || unbindTarget?.username || "该账号"} 的飞书绑定并退出该账号的所有中台会话。用户可用中台密码重新登录并绑定。`}
          confirmLabel="解除绑定"
          variant="destructive"
          onCancel={() => setUnbindTarget(null)}
          onConfirm={() => {
            if (unbindTarget) void unbindFeishu(unbindTarget)
            setUnbindTarget(null)
          }}
        />
      </div>
    </div>
  )
}
