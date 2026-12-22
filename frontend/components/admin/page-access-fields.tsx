"use client"

import { useRef, useState } from "react"
import { Check, ChevronRight, CircleHelp, Search, UserRound, X } from "lucide-react"

import { Input } from "@/components/ui/input"
import { canViewBrand, levelLabels, pageBrands, previewAccess } from "@/lib/access-groups"
import { PAGE_FEATURES } from "@/lib/feature-catalog"
import { getVisibleNavigation, NAV_ITEMS } from "@/lib/navigation"
import type { AccessBrand, AccessGroup, AccessLevel, AuthUser, PageAccessSettings } from "@/lib/types"
import { cn } from "@/lib/utils"

const SECTIONS = [...NAV_ITEMS, {
  section: "个人设置",
  icon: UserRound,
  items: [{ href: "/account-settings", label: "个人设置" }],
}]
const PAGE_OPTIONS = [["allow", "按角色"], ["ro", "只读"], ["rw", "读写"], ["deny", "禁止"]] as const
const BRAND_OPTIONS = [["allow", "可见"], ["deny", "隐藏"]] as const
const ACTION_OPTIONS = [["allow", "允许"], ["deny", "禁止"]] as const
const PAGE_ROW = "grid grid-cols-4 @xs:grid-cols-[minmax(0,1fr)_repeat(4,2.5rem)] @md:grid-cols-[minmax(0,1fr)_repeat(4,3.5rem)] @2xl:grid-cols-[minmax(0,1fr)_repeat(4,4.75rem)]"
const DETAIL_ROW = "grid grid-cols-[minmax(0,1fr)_repeat(2,2.75rem)]"

type Editor = {
  settings: PageAccessSettings
  disabled?: boolean
  onChange: (settings: PageAccessSettings) => void
}

type Options = readonly (readonly [AccessLevel, string])[]

function Checks({ editor, name, field, options }: {
  editor: Editor
  name: string
  field: string
  options: Options
}) {
  function toggle(value: AccessLevel) {
    const next = { ...editor.settings }
    if (next[field] === value) delete next[field]
    else next[field] = value
    editor.onChange(next)
  }

  return options.map(([value, label]) => {
    const checked = editor.settings[field] === value
    return (
      <label key={value} title={name + " · " + label}
        className={cn("relative flex min-h-10 items-center justify-center gap-1",
          editor.disabled
          ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-muted/70")}>
        <span className="relative grid place-items-center">
          <input type="checkbox" aria-label={name + " · " + label}
            checked={checked} disabled={editor.disabled} onChange={() => toggle(value)}
            className={cn("size-[17px] cursor-inherit appearance-none rounded-[4px] border border-foreground/30 bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              value === "deny" ? "checked:border-destructive checked:bg-destructive" : "checked:border-primary checked:bg-primary")} />
          {checked && <Check aria-hidden strokeWidth={3} className={cn("pointer-events-none absolute size-3.5",
            value === "deny" ? "text-white" : "text-primary-foreground")} />}
        </span>
        {options === PAGE_OPTIONS && <span className="text-[11px] @xs:hidden">{label}</span>}
      </label>
    )
  })
}

type Detail = { field: string; label: string; status: string; conflict: boolean }

function Details({ editor, page, brand, rows }: {
  editor: Editor
  page: string
  brand?: boolean
  rows: Detail[]
}) {
  const options = brand ? BRAND_OPTIONS : ACTION_OPTIONS
  return (
    <section className="min-w-0 overflow-clip rounded-lg border bg-card">
      <div className={cn(DETAIL_ROW, "sticky top-9 z-10 items-center border-b bg-muted py-2 text-center text-xs font-medium")}>
        <h4 className="pl-3 text-left">{brand ? "品牌可见性" : "功能权限"}</h4>
        {options.map(([value, label]) => <span key={value}>{label}</span>)}
      </div>
      <div className="divide-y divide-border/60">
        {rows.map(({ field, label, status, conflict }) => (
          <div className={cn(DETAIL_ROW, "hover:bg-muted/30")} key={field}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 py-1.5 pr-1 pl-3 text-[13px]">
              <span className="max-w-full break-words">{label}</span>
              <span className={cn("truncate text-xs text-muted-foreground", conflict && "text-destructive")} title={status}>{status}</span>
            </div>
            <Checks editor={editor} field={field} name={page + (brand ? " · 品牌 · " : " · ") + label} options={options} />
          </div>
        ))}
      </div>
    </section>
  )
}

type PageAccessProps = Editor & {
  groups?: AccessGroup[]
  brands?: AccessBrand[]
  groupMode?: boolean
  user: Pick<AuthUser, "role_code" | "department_code" | "permissions">
  className?: string
}

export function PageAccessFields({ user, className, groups = [], brands = [], groupMode, ...editor }: PageAccessProps) {
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState("")
  const [onlySet, setOnlySet] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const { settings } = editor
  const search = query.trim().toLocaleLowerCase()
  const preview = previewAccess(settings, groups)
  const decisions = { ...preview.values }
  for (const section of SECTIONS) {
    for (const { href } of section.items) {
      const mode = preview.pageLevel(href)
      if (mode) decisions[href] = mode === "deny" ? "deny" : "allow"
    }
  }
  const viewer = { ...user, page_access: decisions }
  const hasPermission = (permission: string) => user.permissions.includes("*") || user.permissions.includes(permission)
  const accessible = new Set(getVisibleNavigation(viewer, hasPermission).flatMap(group => group.items.map(item => item.href)))
  const overrides = Object.keys(settings)
  const configured = new Set(overrides.map(key => key.split(":")[0]))

  // Keep old brand codes editable even if they have left the current directory.
  const matches = (label: string) => label.toLocaleLowerCase().includes(search)
  const keys = Object.keys(preview.values)
  const sections = SECTIONS.map(({ section, icon, items }) => ({
    section, icon,
    pages: items.flatMap(({ href, label }) => {
      if (onlySet && !configured.has(href)) return []
      const title = href === "/stock-alerts/replenishment" ? label + " / 规则管理" : label
      const actions = Object.entries(PAGE_FEATURES[href] ?? {})
      const choices = pageBrands(href, brands)
      const prefix = href + ":brand:"
      for (const key of keys) {
        if (!key.startsWith(prefix)) continue
        const code = key.slice(prefix.length)
        if (!choices.some(b => b.key === code)) choices.push({ key: code, label: code })
      }
      const detailMatch = !matches(title) && !matches(section)
      const brandsShown = detailMatch ? choices.filter(b => matches(b.label)) : choices
      const actionsShown = detailMatch ? actions.filter(([, text]) => matches(text)) : actions
      if (detailMatch && !brandsShown.length && !actionsShown.length) return []
      return [{ href, label, title, detailMatch, choices, brandsShown, actionsShown, prefix }]
    }),
  })).filter(group => group.pages.length > 0)

  function source(field: string) {
    const name = preview.sources[field]
    return name && !groupMode ? " · " + name : ""
  }

  function renderPage(page: (typeof sections)[number]["pages"][number]) {
    const { href, label, title, choices, prefix, brandsShown, actionsShown, detailMatch } = page
    const level = preview.pageLevel(href)
    const available = groupMode ? !!level && level !== "deny"
      : href === "/account-settings" ? level !== "deny" : accessible.has(href)
    const restricted = !!level && level !== "deny" && !available
    const explicit = preview.values[href]
    let status = available ? "默认可访问" : "默认不可访问"
    if (groupMode || level === "deny") status = "未授权"
    if (explicit) status = (explicit === "allow" ? "按角色" : levelLabels[explicit]) + source(href)
    if (restricted) status = "受部门或角色限制"
    const extra = overrides.filter(key => key.startsWith(href + ":")).length
    const expandable = brandsShown.length > 0 || actionsShown.length > 0
    const expandKey = detailMatch ? search + ":" + href : href
    const open = expandable && (expanded[expandKey] ?? detailMatch)
    const visible = (code: string) => available && canViewBrand(viewer, href, code)
    const count = choices.filter(b => visible(b.key)).length
    const summary = (
      <>
        {expandable ? <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} /> : <span className="w-3.5 shrink-0" />}
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 @xs:block">
          <span className="block text-[13px] leading-5 font-medium @md:text-sm">{title}</span>
          <span title={status} className={cn("block max-w-full break-words text-xs leading-4 text-muted-foreground",
            (restricted || (!!settings[href] && settings[href] !== level)) && "text-destructive")}>{status}</span>
        </span>
        {extra > 0 ? <span className="hidden shrink-0 rounded bg-secondary px-1.5 py-0.5 text-xs tabular-nums @md:inline">已设 {extra} 项</span>
          : choices.length > 0 && available && <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums @md:inline">品牌 {count}/{choices.length}</span>}
      </>
    )
    const summaryStyle = "col-span-4 flex min-w-0 items-center gap-1 pt-2 pr-1 pl-1.5 text-left @xs:col-span-1 @xs:pb-2 @md:gap-2 @md:py-2.5 @md:pr-3 @md:pl-3"
    return (
      <div key={href}>
        <div className={cn(PAGE_ROW, "scroll-mt-10 hover:bg-muted/35", open && "bg-muted/40")}>
          {expandable ? (
            <button type="button" aria-label={label + " · 详细设置"} aria-expanded={open}
              className={cn(summaryStyle, "cursor-pointer focus-visible:outline-offset-[-3px]")}
              onClick={() => setExpanded(current => ({ ...current, [expandKey]: !open }))}>{summary}</button>
          ) : <div className={summaryStyle}>{summary}</div>}
          <Checks editor={editor} name={label} field={href} options={PAGE_OPTIONS} />
        </div>
        {open && <div className="space-y-2 border-t border-border/70 bg-muted/40 p-2 @md:p-3">
          {!available && <p className="text-xs text-muted-foreground">当前页面未开放，以下设置将在页面开放后生效。</p>}
          {brandsShown.length > 0 && <p className="text-xs leading-5 text-muted-foreground">
            可见 {count}/{choices.length} · 勾选「可见」只显示所选品牌，仅勾选「隐藏」则显示其余品牌。设置后关闭跨品牌总览。
          </p>}
          <div className={cn("grid items-start gap-3", !!brandsShown.length && !!actionsShown.length && "@2xl:grid-cols-2")}>
            {brandsShown.length > 0 && <Details editor={editor} page={label} brand rows={brandsShown.map(({ key, label }) => {
              const field = prefix + key
              const allowed = visible(key)
              return { field, label, status: available ? (allowed ? "可见" : "隐藏") + source(field) : "",
                conflict: settings[field] === "allow" && !allowed }
            })} />}
            {actionsShown.length > 0 && <Details editor={editor} page={label} rows={actionsShown.map(([action, label]) => {
              const field = href + ":" + action
              const effective = preview.featureLevel(href, action)
              const text = effective ? levelLabels[effective] + (effective === preview.values[field] ? source(field) : "") : "按角色"
              return { field, label, status: available ? text : "",
                conflict: !!settings[field] && effective !== settings[field] }
            })} />}
          </div>
        </div>}
      </div>
    )
  }

  return (
    <div className={cn("@container flex min-h-0 flex-col gap-3", className)}>
      <div className="flex shrink-0 items-center gap-2 @md:gap-4">
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input className="pr-8 pl-9 text-xs placeholder:text-transparent @xs:placeholder:text-muted-foreground @md:text-sm"
            aria-label="搜索页面或功能" placeholder="搜索页面、品牌或功能"
            value={query} onChange={event => {
              setQuery(event.target.value)
              if (list.current) list.current.scrollTop = 0
            }}
            onKeyDown={event => { if (event.key === "Enter") event.preventDefault() }} />
          {!query && <span aria-hidden className="pointer-events-none absolute top-2.5 left-9 text-xs text-muted-foreground @xs:hidden">搜索权限</span>}
          {query && <button type="button" aria-label="清空搜索" onClick={() => setQuery("")}
            className="absolute inset-y-0 right-0 grid w-9 cursor-pointer place-items-center text-muted-foreground hover:text-foreground"><X className="size-4" /></button>}
        </div>
        <label className="flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 text-xs">
          <input type="checkbox" checked={onlySet} onChange={event => setOnlySet(event.target.checked)}
            className="size-3.5 cursor-pointer accent-primary" />
          仅看已设置<span aria-hidden className="hidden text-muted-foreground tabular-nums @md:inline">({configured.size})</span>
        </label>
        <button type="button" aria-label="权限说明" aria-expanded={showHelp} onClick={() => {
          if (!showHelp && list.current) list.current.scrollTop = 0
          setShowHelp(!showHelp)
        }}
          className="flex min-h-9 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <CircleHelp className="size-4" /><span className="hidden @md:inline">权限说明</span>
        </button>
      </div>
      <div ref={list} className="min-h-0 space-y-3 overflow-y-auto scroll-pt-10 overscroll-contain rounded-lg">
        {showHelp && <div className="space-y-1 rounded-lg border bg-card px-3 py-2.5 text-xs leading-5 text-muted-foreground">
          <p>勾选「按角色」开放页面，操作权限由角色决定。只读不能修改、导出或打印。</p>
          <p>个人和分组设置冲突时，按 <strong className="text-foreground">禁止 NA ＞ 读写 RW ＞ 只读 RO ＞ 按角色</strong> 生效。</p>
          <p>勾选框表示当前设置，名称下方显示生效结果。展开页面可单独设置品牌和功能。</p>
        </div>}
        {sections.length === 0 && <div className="py-10 text-center text-sm text-muted-foreground">
          {onlySet && !configured.size ? "还没有单独设置权限" : "没有匹配的页面、品牌或功能"}
          <button type="button" onClick={() => { setOnlySet(false); setQuery("") }}
            className="mx-auto mt-2 block cursor-pointer text-xs text-foreground underline underline-offset-4">查看全部页面</button>
        </div>}
        {sections.map(({ section, icon: Icon, pages }) => (
          <section key={section} className="overflow-clip rounded-lg border border-border bg-card">
            <div className={cn(PAGE_ROW, "sticky top-0 z-20 h-9 items-center border-b bg-muted text-center text-xs font-medium")}>
              <h3 className="col-span-4 flex items-center gap-2 pl-2.5 text-left font-semibold @xs:col-span-1 @md:pl-3">
                <Icon aria-hidden className="hidden size-4 text-muted-foreground @md:block" />{section}
              </h3>
              {PAGE_OPTIONS.map(([value, text]) => <span key={value} className="hidden @xs:inline">{text}</span>)}
            </div>
            <div className="divide-y divide-border/70">
              {pages.map(renderPage)}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
