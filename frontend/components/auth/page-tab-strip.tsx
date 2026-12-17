"use client"

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ChevronDown, ChevronLeft, ChevronRight, Pin, Search, X, type LucideIcon } from "lucide-react"
import { Popover } from "radix-ui"

import { cn } from "@/lib/utils"

export type PageTab = {
  href: string
  label: string
  icon: LucideIcon
  documentNumber?: string
  pinned: boolean
}

type SwitcherProps = {
  tabs: PageTab[]
  pathname: string
  savingPath: string | null
  onSelect: (path: string) => void
  onClose: (path: string) => void
  onCloseOthers: () => void
}

const controlClass = "inline-flex h-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30"

function TabSwitcher({ tabs, pathname, savingPath, onSelect, onClose, onCloseOthers }: SwitcherProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const keyword = query.trim().toLowerCase()
  const matches = tabs.filter(({ label, documentNumber }) =>
    `${label} ${documentNumber ?? ""}`.toLowerCase().includes(keyword)
  )

  function select(path: string) {
    setOpen(false)
    onSelect(path)
  }

  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      if (next) setQuery("")
      setOpen(next)
    }}>
      <Popover.Trigger asChild>
        <button type="button" aria-label="全部标签" title="查看和搜索全部标签"
          className={cn(controlClass, "gap-1 px-1.5 text-xs font-medium tabular-nums data-[state=open]:bg-muted")}>
          {tabs.length}<ChevronDown className="size-3.5" aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} collisionPadding={8} aria-label="全部标签"
          className="z-[75] flex max-h-[min(28rem,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none">
          <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2.5 focus-within:border-sky-400/60">
            <Search aria-hidden="true" className="size-4 text-muted-foreground" />
            <input aria-label="搜索标签" placeholder="搜索标题或采购单号" value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && matches[0]) select(matches[0].href)
              }}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
            <span className="text-xs tabular-nums text-muted-foreground">{matches.length} 项</span>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain p-1.5">
            {matches.map(({ href, label, icon: Icon, pinned, documentNumber }) => (
              <div key={href} className={cn("flex items-center rounded-lg pr-1 hover:bg-muted",
                href === pathname && "bg-sky-50 text-sky-700 dark:bg-sky-400/10 dark:text-sky-300")}>
                <button type="button" onClick={() => select(href)} aria-current={href === pathname ? "page" : undefined}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.7} />
                  <span className="min-w-0 break-all">
                    {label}
                    {documentNumber && documentNumber !== label && (
                      <span className="block text-xs text-muted-foreground">{documentNumber}</span>
                    )}
                  </span>
                </button>
                {pinned ? (
                  <span className="grid size-7 place-items-center text-sky-600 dark:text-sky-300" title="已固定">
                    <Pin aria-hidden="true" className="size-3.5" />
                  </span>
                ) : (
                  <button type="button" aria-label={`关闭${label}`} disabled={savingPath === href}
                    onClick={() => onClose(href)} className={cn(controlClass, "w-7 hover:bg-destructive/10 hover:text-destructive")}>
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                )}
              </div>
            ))}
            {!matches.length && <p className="py-6 text-center text-sm text-muted-foreground">没有匹配的标签</p>}
          </div>
          {!keyword && tabs.some((tab) => tab.href === pathname) && (
            <div className="shrink-0 border-t p-1.5">
              <button type="button" className={cn(controlClass, "w-full text-xs")}
                disabled={!!savingPath || !tabs.some((tab) => !tab.pinned && tab.href !== pathname)}
                onClick={() => { setOpen(false); onCloseOthers() }}>
                关闭其他未固定标签
              </button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function revealActive(nav: HTMLElement) {
  const active = nav.querySelector('[aria-current="page"]')?.parentElement
  if (!active) return
  const bounds = nav.getBoundingClientRect()
  const tab = active.getBoundingClientRect()
  if (tab.right - bounds.left + nav.scrollLeft <= nav.clientWidth) nav.scrollLeft = 0
  else if (tab.left < bounds.left) nav.scrollLeft += tab.left - bounds.left
  else if (tab.right > bounds.right) nav.scrollLeft += tab.right - bounds.right
}

export function PageTabStrip({ children, ...props }: SwitcherProps & { children: ReactNode }) {
  const navigationRef = useRef<HTMLElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [edges, setEdges] = useState({ left: false, right: false })
  const layoutKey = props.tabs.map((tab) => `${tab.href}:${tab.label}:${tab.pinned}`).join("|")

  useLayoutEffect(() => {
    const nav = navigationRef.current!
    const container = nav.parentElement!
    const track = nav.firstElementChild!
    function updateEdges() {
      const left = nav.scrollLeft > 1
      const right = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1
      setEdges((current) => current.left === left && current.right === right ? current : { left, right })
    }
    function measure() {
      // Include the controls' space when deciding if the row can fit without them.
      setOverflow(nav.scrollWidth > container.clientWidth + 1)
      revealActive(nav)
      updateEdges()
    }
    measure()
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure)
    observer?.observe(container)
    observer?.observe(nav)
    observer?.observe(track)
    nav.addEventListener("scroll", updateEdges)
    return () => {
      observer?.disconnect()
      nav.removeEventListener("scroll", updateEdges)
    }
  }, [props.pathname, layoutKey, overflow])

  useEffect(() => {
    if (!overflow) return
    const nav = navigationRef.current!
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? nav.clientWidth : 1
      const start = nav.scrollLeft
      nav.scrollLeft += event.deltaY * scale
      if (nav.scrollLeft !== start) event.preventDefault()
    }
    nav.addEventListener("wheel", wheel, { passive: false })
    return () => nav.removeEventListener("wheel", wheel)
  }, [overflow])

  function scroll(direction: number) {
    const nav = navigationRef.current!
    nav.scrollLeft += direction * Math.max(100, nav.clientWidth * 0.8)
  }

  return (
    <div className="flex h-full min-w-0 flex-1 items-center">
      <nav ref={navigationRef} aria-label="页面标签" className="flex h-full min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="flex w-max shrink-0 items-center gap-1.5">{children}</div>
      </nav>
      {overflow && (
        <div className="ml-1.5 flex shrink-0 items-center gap-0.5 border-l pl-1.5">
          <button type="button" aria-label="向左滚动标签" title="向左滚动标签" disabled={!edges.left}
            className={cn(controlClass, "hidden w-7 sm:inline-flex")} onClick={() => scroll(-1)}>
            <ChevronLeft className="size-4" aria-hidden="true" />
          </button>
          <button type="button" aria-label="向右滚动标签" title="向右滚动标签" disabled={!edges.right}
            className={cn(controlClass, "hidden w-7 sm:inline-flex")} onClick={() => scroll(1)}>
            <ChevronRight className="size-4" aria-hidden="true" />
          </button>
          <TabSwitcher {...props} onSelect={(path) => {
            if (path === props.pathname) revealActive(navigationRef.current!)
            else props.onSelect(path)
          }} />
        </div>
      )}
    </div>
  )
}
