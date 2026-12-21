"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { Accordion, Dialog, Popover } from "radix-ui"
import { cn } from "@/lib/utils"
import { listProductGoods } from "@/lib/api"
import { STOCKING_REQUESTS } from "@/lib/jinbankuai/workspace-pages"
import { getVisibleNavigation, isPageAccessDenied } from "@/lib/navigation"
import { useAuth } from "@/components/auth/auth-provider"
import { UserAvatar } from "@/components/auth/user-avatar"
import { ThemeToggle } from "@/components/theme-toggle"
import {
  Box, ChevronDown, ChevronsDownUp, ChevronsUpDown, LogOut, Menu,
  PanelLeftClose, PanelLeftOpen, Search, SearchX, Settings, X,
} from "lucide-react"

const HIDDEN_SIDEBAR_PATHS = new Set([
  STOCKING_REQUESTS,
  "/jinbankuai/purchase-requests",
])

let productGoodsPrefetchStarted = false

function prefetchDefaultProductGoodsPage() {
  if (productGoodsPrefetchStarted) return
  productGoodsPrefetchStarted = true
  void listProductGoods({
    brand: "cbanner_mens",
    page: 1,
    pageSize: 50,
  }).catch(() => {
    // A later page request remains available when this optional warm-up fails.
    productGoodsPrefetchStarted = false
  })
}

type NavGroup = ReturnType<typeof getVisibleNavigation>[number]

const iconButton = "grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg text-sidebar-foreground/75 outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset md:size-8"
const selected = "bg-sidebar-accent text-sidebar-accent-foreground shadow-sm shadow-black/10"

function readSections(key: string) {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
    if (Array.isArray(saved)) return saved.filter((value): value is string => typeof value === "string")
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return []
}

function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Navigation stays usable without persistent preferences.
  }
}

export function SidebarNav() {
  const { user } = useAuth()
  const storageKey = `hede:sidebar:${user?.id}:compact`
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "true"
    } catch {
      return false
    }
  })

  return (
    <aside
      data-compact={compact}
      className="peer/sidebar fixed inset-y-0 left-0 z-40 hidden w-56 flex-col overflow-hidden rounded-r-4xl border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex data-[compact=true]:w-16 data-[compact=true]:rounded-r-2xl"
    >
      <SidebarContent compact={compact} onCompactChange={(next) => {
        setCompact(next)
        savePreference(storageKey, String(next))
      }} />
    </aside>
  )
}

export function MobileNavigation() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open || !window.matchMedia) return
    const desktop = window.matchMedia("(min-width: 48rem)")
    const closeOnDesktop = () => {
      if (desktop.matches) setOpen(false)
    }
    desktop.addEventListener("change", closeOnDesktop)
    return () => desktop.removeEventListener("change", closeOnDesktop)
  }, [open])

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        aria-label="打开主菜单"
        className="grid size-11 shrink-0 place-items-center rounded-lg text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:bg-muted md:hidden"
      >
        <Menu aria-hidden="true" className="size-5" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/50 data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none" />
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (event.target instanceof HTMLInputElement && (event.target.value || event.isComposing)) {
              event.preventDefault()
            }
          }}
          className="fixed top-0 left-0 z-[101] flex h-dvh w-[min(21rem,calc(100vw-2.75rem))] flex-col overflow-hidden rounded-r-3xl border-r border-sidebar-border bg-sidebar pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-sidebar-foreground shadow-2xl duration-200 outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-left motion-reduce:animate-none"
        >
          <Dialog.Title className="sr-only">主菜单</Dialog.Title>
          <SidebarContent onNavigate={() => setOpen(false)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function SectionLinks({ group, pathname, onNavigate, nested = false }: {
  group: NavGroup
  pathname: string
  onNavigate?: () => void
  nested?: boolean
}) {
  return (
    <ul className={cn("space-y-0.5", nested && "ml-[18px] border-l border-sidebar-border pl-2")}>
      {group.items.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(href + "/")
        const prefetch = href === "/product-goods" ? prefetchDefaultProductGoodsPage : undefined
        return (
          <li key={href}>
            <Link
              href={href}
              scroll={false}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              onMouseEnter={prefetch}
              onFocus={prefetch}
              title={label}
              className={cn(
                "group relative flex min-h-11 scroll-my-2 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset md:min-h-9",
                active ? cn(selected, "font-semibold") : "text-sidebar-foreground/75 hover:bg-sidebar-accent/55 hover:text-sidebar-accent-foreground"
              )}
            >
              {active && <span aria-hidden="true" className={cn(
                "absolute h-4 w-[3px] rounded-full bg-sidebar-primary", nested ? "-left-2.5" : "left-0"
              )} />}
              <Icon aria-hidden="true" strokeWidth={active ? 2 : 1.7}
                className={cn("size-[18px] shrink-0 md:size-4", active ? "text-sidebar-primary" : "text-sidebar-foreground/55 group-hover:text-sidebar-accent-foreground")} />
              <span className="truncate">{label}</span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

function SectionTrigger({ group, active }: { group: NavGroup; active: boolean }) {
  return (
    <Accordion.Header asChild>
      <h3>
        <Accordion.Trigger className={cn(
          "group flex min-h-12 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm font-semibold outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-inset md:min-h-10",
          active ? "text-sidebar-primary" : "text-sidebar-foreground/95"
        )}>
          <group.icon aria-hidden="true" strokeWidth={1.8} className={cn("size-[18px] shrink-0", !active && "text-sidebar-foreground/70")} />
          {group.section}
          {active && <span aria-hidden="true" className="size-1.5 rounded-full bg-sidebar-primary group-data-[state=open]:hidden" />}
          <span aria-hidden="true" className="ml-auto text-xs font-normal text-sidebar-foreground/55 tabular-nums">
            {group.items.length}
          </span>
          <ChevronDown aria-hidden="true" className="size-3.5 text-sidebar-foreground/60 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
        </Accordion.Trigger>
      </h3>
    </Accordion.Header>
  )
}

function CompactGroup({ group, pathname, active }: { group: NavGroup; pathname: string; active: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={group.section}
        aria-current={active ? "true" : undefined}
        title={group.section}
        className={cn(
          "flex min-h-14 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-medium outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[state=open]:bg-sidebar-accent",
          active ? selected : "text-sidebar-foreground/75"
        )}
      >
        <group.icon aria-hidden="true" className="size-[19px]" strokeWidth={1.8} />
        {group.shortLabel}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="right" align="start" sideOffset={14} collisionPadding={10}
          aria-label={group.section}
          className="z-[80] hidden max-h-[var(--radix-popover-content-available-height)] w-52 flex-col rounded-xl border border-sidebar-border bg-sidebar p-2 text-sidebar-foreground shadow-xl outline-none md:flex">
          <h3 className="mx-2 mb-1.5 border-b border-sidebar-border pt-1.5 pb-2.5 text-sm font-semibold">{group.section}</h3>
          <div className="sidebar-scroll-area min-h-0 overflow-y-auto overscroll-contain">
            <SectionLinks group={group} pathname={pathname} onNavigate={() => setOpen(false)} />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function SidebarContent({ compact = false, onCompactChange, onNavigate }: {
  compact?: boolean
  onCompactChange?: (compact: boolean) => void
  onNavigate?: () => void
}) {
  const mobile = !!onNavigate
  const pathname = usePathname()
  const navRef = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const { hasPermission, logout, user } = useAuth()
  const userName = user?.display_name || user?.username || "未登录用户"
  const userInitial = userName.trim().slice(0, 1).toUpperCase() || "U"
  const visibleGroups = getVisibleNavigation(user, hasPermission)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !HIDDEN_SIDEBAR_PATHS.has(item.href)),
    }))
    .filter((group) => group.items.length > 0)

  const activeSection = visibleGroups.find((group) =>
    group.items.some(({ href }) => pathname === href || pathname.startsWith(href + "/"))
  )?.section
  const storageKey = `hede:sidebar:${user?.id}:sections`
  const [expanded, setExpanded] = useState(() => mobile ? [] : readSections(storageKey))
  const [previousPath, setPreviousPath] = useState(pathname)
  const [currentClosed, setCurrentClosed] = useState(false)
  const [query, setQuery] = useState("")
  // Switching workspace tabs should reveal the destination even after a search or "collapse all".
  if (previousPath !== pathname) {
    setPreviousPath(pathname)
    setQuery("")
    setCurrentClosed(false)
  }
  const keyword = query.trim().toLowerCase()
  const parts = keyword.split(/\s+/)
  const firstSection = activeSection ?? visibleGroups[0]?.section
  const openSections = visibleGroups.map(({ section }) => section).filter((section) =>
    expanded.includes(section) || (section === firstSection && !currentClosed)
  )
  const allOpen = openSections.length === visibleGroups.length
  const results = keyword ? visibleGroups.map((group) => ({
    ...group,
    items: group.items.filter(({ label }) => parts.every((part) =>
      (group.section + " " + label).toLowerCase().includes(part)
    )),
  })).filter((group) => group.items.length > 0) : []

  function revealSection(section: string) {
    if (!section) return
    requestAnimationFrame(() => {
      const nav = navRef.current
      const group = nav?.querySelector<HTMLElement>(`[data-section="${section}"]`)
      if (group && nav) {
        group.scrollIntoView?.({ block: mobile || group.offsetHeight > nav.clientHeight ? "start" : "nearest" })
      }
    })
  }

  function changeSections(sections: string[]) {
    setExpanded(sections)
    setCurrentClosed(!sections.includes(firstSection))
    savePreference(storageKey, JSON.stringify(sections))
  }

  function navigate() {
    setQuery("")
    onNavigate?.()
  }

  const focusSearch = useCallback(() => {
    if (compact) onCompactChange?.(false)
    requestAnimationFrame(() => searchRef.current?.focus())
  }, [compact, onCompactChange])

  useEffect(() => {
    if (mobile) return
    function shortcut(event: KeyboardEvent) {
      if (event.key !== "/" || event.defaultPrevented || event.isComposing || event.repeat ||
          event.metaKey || event.ctrlKey || event.altKey || !window.matchMedia?.("(min-width: 48rem)").matches) return
      if (event.target instanceof HTMLElement &&
          (event.target.isContentEditable || event.target.closest("input, textarea, select, [role=textbox], [role=combobox]"))) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return
      event.preventDefault()
      focusSearch()
    }
    window.addEventListener("keydown", shortcut)
    return () => window.removeEventListener("keydown", shortcut)
  }, [focusSearch, mobile])

  useEffect(() => {
    if (keyword) {
      if (navRef.current) navRef.current.scrollTop = 0
      return
    }
    navRef.current?.querySelector("[aria-current]")?.scrollIntoView?.({ block: "nearest" })
  }, [pathname, keyword, compact, activeSection])

  const sections = visibleGroups.map((group) => (
    <Accordion.Item key={group.section} value={group.section} data-section={group.section} className="py-0.5">
      <SectionTrigger group={group} active={activeSection === group.section} />
      <Accordion.Content className="pt-0.5 pb-1.5">
        <SectionLinks group={group} pathname={pathname} onNavigate={navigate} nested />
      </Accordion.Content>
    </Accordion.Item>
  ))

  return (
    <>
      <div className={cn("flex h-16 shrink-0 items-center gap-2.5", compact ? "justify-center" : "pr-3 pl-4")}>
        {!compact && (
          <>
            <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-sidebar-primary text-sidebar-primary-foreground">
              <Box className="size-[21px]" strokeWidth={1.9} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1 leading-tight">
              <div className="text-base font-semibold tracking-wider">赫德</div>
              <div className="mt-0.5 text-[11px] tracking-wide text-sidebar-foreground/55">商品运营中台</div>
            </div>
          </>
        )}
        {mobile ? (
          <Dialog.Close aria-label="关闭主菜单" className={iconButton}>
            <X className="size-5" aria-hidden="true" />
          </Dialog.Close>
        ) : (
          <button type="button" className={iconButton} onClick={() => onCompactChange?.(!compact)}
            title={compact ? "展开侧栏" : "收起侧栏"} aria-label={compact ? "展开侧栏" : "收起侧栏"}>
            {compact ? <PanelLeftOpen aria-hidden="true" className="size-[18px]" /> : <PanelLeftClose aria-hidden="true" className="size-[18px]" />}
          </button>
        )}
      </div>

      {compact ? (
        <button type="button" className={cn(iconButton, "mx-auto mb-2 md:size-10")} aria-label="搜索菜单" title="搜索菜单 (/)" onClick={focusSearch}>
          <Search className="size-[18px]" aria-hidden="true" />
        </button>
      ) : (
        <div className="mx-3 mt-1 flex h-11 shrink-0 items-center gap-2 rounded-lg border border-sidebar-border bg-sidebar-accent/55 pr-1 pl-2.5 text-sidebar-foreground/60 transition-colors focus-within:border-sidebar-ring focus-within:bg-sidebar-accent md:h-9">
          <Search className="size-4 shrink-0" aria-hidden="true" />
          <input
            ref={searchRef}
            type="text"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            aria-label="搜索菜单"
            placeholder="搜索菜单"
            className="h-full min-w-0 flex-1 bg-transparent text-base text-sidebar-foreground outline-none placeholder:text-sidebar-foreground/55 md:text-[13px]"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === "Escape" && query) {
                event.preventDefault()
                setQuery("")
              }
              if (!keyword || (event.key !== "Enter" && event.key !== "ArrowDown")) return
              event.preventDefault()
              const first = navRef.current?.querySelector("a")
              if (event.key === "Enter") first?.click()
              else first?.focus()
            }}
          />
          {query ? (
            <button type="button" aria-label="清空搜索" className={iconButton} onClick={() => {
              setQuery("")
              searchRef.current?.focus()
            }}>
              <X className="size-4" aria-hidden="true" />
            </button>
          ) : !mobile && (
            <kbd aria-hidden="true" className="mr-1 grid size-5 place-items-center rounded border border-sidebar-border font-mono text-xs">/</kbd>
          )}
        </div>
      )}

      {!compact && (
        <div className="flex h-10 shrink-0 items-center justify-between px-4 pt-1.5 text-xs text-sidebar-foreground/60">
          {keyword ? (
            <span role="status">找到 {results.reduce((count, group) => count + group.items.length, 0)} 个功能</span>
          ) : (
            <>
              <span className="font-medium tracking-wide">功能导航</span>
              {!mobile && visibleGroups.length > 1 && (
                <button type="button"
                  onClick={() => changeSections(allOpen ? [] : visibleGroups.map(({ section }) => section))}
                  className="-mr-1 inline-flex h-7 cursor-pointer items-center gap-1 rounded px-1 outline-none hover:text-sidebar-primary focus-visible:ring-2 focus-visible:ring-sidebar-ring">
                  {allOpen ? <ChevronsDownUp aria-hidden="true" className="size-3.5" /> : <ChevronsUpDown aria-hidden="true" className="size-3.5" />}
                  {allOpen ? "收起全部" : "展开全部"}
                </button>
              )}
            </>
          )}
        </div>
      )}

      <nav
        ref={navRef}
        aria-label="功能导航"
        className="sidebar-scroll-area min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-3"
      >
        {compact ? (
          <div className="space-y-1 border-t border-sidebar-border pt-2">
            {visibleGroups.map((group) => (
              <CompactGroup key={group.section} group={group} active={activeSection === group.section} pathname={pathname} />
            ))}
          </div>
        ) : keyword ? (
          results.length ? results.map((group) => (
            <div key={group.section} className="mb-3">
              <h3 className="px-2.5 py-1 text-xs font-medium text-sidebar-primary">{group.section}</h3>
              <SectionLinks group={group} pathname={pathname} onNavigate={navigate} />
            </div>
          )) : (
            <div className="flex flex-col items-center gap-2 py-8 text-sm text-sidebar-foreground/65">
              <SearchX className="size-6" aria-hidden="true" />
              没有匹配的菜单
              <button type="button" onClick={() => { setQuery(""); focusSearch() }}
                className="cursor-pointer rounded p-1 text-sidebar-primary outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
                查看全部菜单
              </button>
            </div>
          )
        ) : mobile ? (
          <Accordion.Root type="single" collapsible defaultValue={firstSection} onValueChange={revealSection}>
            {sections}
          </Accordion.Root>
        ) : (
          <Accordion.Root type="multiple" value={openSections} onValueChange={(next) => {
            const opened = next.find((section) => !openSections.includes(section))
            changeSections(next)
            if (opened) revealSection(opened)
          }}>
            {sections}
          </Accordion.Root>
        )}
      </nav>

      <div className={cn(
        "flex shrink-0 items-center gap-1 border-t border-sidebar-border/80 bg-sidebar/80 px-3 py-3",
        compact && "flex-col px-1"
      )}>
        <div title={userName} className="relative grid size-8 shrink-0 place-items-center rounded-full border border-sidebar-border bg-sidebar-accent text-xs font-semibold">
          <UserAvatar url={user?.avatar_url} fallback={userInitial} />
          <span aria-hidden="true" className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full border-2 border-sidebar bg-emerald-400" />
        </div>
        {!compact && (
          <div className="ml-1 min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold" title={userName}>{userName}</p>
            <p className="truncate text-[11px] text-sidebar-foreground/55">{user?.department_name || "未分配部门"}</p>
          </div>
        )}
        <ThemeToggle className={cn(iconButton, "border-sidebar-border bg-sidebar-accent text-sidebar-foreground shadow-none hover:bg-sidebar-primary hover:text-sidebar-primary-foreground")} />
        {user && !isPageAccessDenied(user, "/account-settings") && (
          <Link href="/account-settings" onClick={navigate} title="个人设置" aria-label="个人设置"
            aria-current={pathname === "/account-settings" ? "page" : undefined}
            className={cn(iconButton, "text-sidebar-foreground/55", pathname === "/account-settings" && selected)}>
            <Settings aria-hidden="true" className="size-[18px] md:size-4" />
          </Link>
        )}
        <button type="button" title="退出登录" aria-label="退出登录"
          className={cn(iconButton, "text-sidebar-foreground/55 hover:bg-destructive/15 hover:text-destructive")}
          onClick={() => { onNavigate?.(); void logout() }}>
          <LogOut aria-hidden="true" className="size-[18px] md:size-4" />
        </button>
      </div>
    </>
  )
}
