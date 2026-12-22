"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { FileText, LayoutGrid, LoaderCircle, Pin, X } from "lucide-react"

import { useAuth } from "@/components/auth/auth-provider"
import { MobileNavigation } from "@/components/sidebar-nav"
import { PageTabStrip, type PageTab } from "@/components/auth/page-tab-strip"
import { getPinnedPageTabs, setPageTabPinned } from "@/lib/api"
import { getVisibleNavigation } from "@/lib/navigation"
import { useSessionQueryState } from "@/lib/session-query-state"
import { purchaseDetailId, purchaseDetailPath, usePurchaseDetailTabs } from "@/lib/purchase-detail-tabs"
import { supplierLedgerId, supplierLedgerPath, useSupplierLedgerTabs } from "@/lib/supplier-ledger-tabs"
import { cn } from "@/lib/utils"
import { useJinbankuaiTabTitles, useWorkspaceTabHref } from "@/components/jinbankuai/workspace-tabs"
import {
  NEW_STOCKING_REQUEST, PURCHASE_REQUESTS, STOCKING_REQUESTS, VIEW_PURCHASE_REQUEST, VIEW_STOCKING_REQUEST,
} from "@/lib/jinbankuai/workspace-pages"

const requestTabs = [
  { path: VIEW_PURCHASE_REQUEST, parent: PURCHASE_REQUESTS, label: "采购需求-查看" },
  { path: NEW_STOCKING_REQUEST, parent: STOCKING_REQUESTS, label: "运营申请" },
  { path: VIEW_STOCKING_REQUEST, parent: STOCKING_REQUESTS, label: "运营申请-查看" },
]

export function PageTabs() {
  const { user, hasPermission } = useAuth()
  const pathname = usePathname()
  const router = useRouter()
  const [openPaths, setOpenPaths] = useSessionQueryState<string[]>("workspace:manual-tabs", [])
  const [jinbankuaiTitles, setJinbankuaiTitles] = useJinbankuaiTabTitles()
  const { tabs: detailTabs, restoreDetails, forgetDetails } = usePurchaseDetailTabs()
  const { tabs: ledgerTabs, forgetLedgers } = useSupplierLedgerTabs()
  const [pinnedPaths, setPinnedPaths] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [savingPath, setSavingPath] = useState<string | null>(null)
  const [error, setError] = useState("")
  const previousPathnameRef = useRef(pathname)
  const entries: (Omit<PageTab, "pinned"> & { permission: string })[] =
    getVisibleNavigation(user, hasPermission).flatMap((group) => group.items)
  if (hasPermission("system.admin")) {
    entries.push({ href: "/admin/mcp-tokens", label: "MCP 令牌管理", icon: Pin, permission: "system.admin" })
  }
  const currentDetailId = purchaseDetailId(pathname)
  if (entries.some((entry) => entry.href === "/purchase-orders")) {
    const details = new Map(detailTabs.map((tab) => [tab.id, tab]))
    for (const path of [...pinnedPaths, pathname]) {
      const id = purchaseDetailId(path)
      if (id !== null && !details.has(id)) details.set(id, { id, documentNumber: String(id) })
    }
    entries.push(...Array.from(details.values(), (tab) => ({
      href: purchaseDetailPath(tab.id), label: tab.summary?.trim() || tab.documentNumber,
      documentNumber: tab.documentNumber, icon: FileText, permission: "purchase.view",
    })))
  }
  const currentLedgerId = supplierLedgerId(pathname)
  if (entries.some((entry) => entry.href === "/suppliers")) {
    entries.push(...ledgerTabs.map((tab) => ({
      href: supplierLedgerPath(tab.id), label: `${tab.name} · 应付款`, icon: FileText, permission: "inventory.view",
    })))
    if (currentLedgerId !== null && !ledgerTabs.some((tab) => tab.id === currentLedgerId)) {
      entries.push({ href: pathname, label: "供应商应付款明细账", icon: FileText, permission: "inventory.view" })
    }
  }
  const jinbankuaiParent = entries.find((entry) => entry.href === "/jinbankuai/styles")
  const isJinbankuaiDetail = Boolean(jinbankuaiParent && pathname.startsWith("/jinbankuai/styles/"))
  if (jinbankuaiParent) {
    const stylePaths = new Set([...openPaths.filter((path) => path.startsWith("/jinbankuai/styles/")),
      ...(isJinbankuaiDetail ? [pathname] : [])])
    entries.push(...[...stylePaths].map((path) => ({
      ...jinbankuaiParent, href: path, label: jinbankuaiTitles[path] || "款详情",
    })))
  }
  const requestHrefs = new Map([
    [PURCHASE_REQUESTS, useWorkspaceTabHref(PURCHASE_REQUESTS)],
    [VIEW_PURCHASE_REQUEST, useWorkspaceTabHref(VIEW_PURCHASE_REQUEST)],
    [VIEW_STOCKING_REQUEST, useWorkspaceTabHref(VIEW_STOCKING_REQUEST)],
  ])
  const tabHref = (path: string) => requestHrefs.get(path) ?? path
  for (const { path, parent, label } of requestTabs) {
    const list = entries.find((entry) => entry.href === parent)
      ?? (path === VIEW_STOCKING_REQUEST ? entries.find((entry) => entry.href === PURCHASE_REQUESTS) : undefined)
    if (list && (pathname === path || path === NEW_STOCKING_REQUEST || tabHref(path) !== path)) {
      entries.push({ ...list, href: path, label })
    }
  }
  const byPath = new Map(entries.map((entry) => [entry.href, entry]))
  const currentPath = byPath.get(pathname)?.href
  const pinnedSet = new Set(pinnedPaths)
  const paths = [...new Set([...pinnedPaths, ...openPaths, ...(currentDetailId !== null || currentLedgerId !== null || isJinbankuaiDetail || requestTabs.some((tab) => tab.path === pathname) ? [pathname] : [])])]
    .filter((path) => byPath.has(path))
  const tabs = paths.map((path) => ({ ...byPath.get(path)!, pinned: pinnedSet.has(path) }))

  useEffect(() => {
    let cancelled = false
    getPinnedPageTabs().then((response) => {
      if (!cancelled) {
        restoreDetails(response.purchase_details)
        setPinnedPaths(response.pinned_paths)
        setLoaded(true)
        setError("")
      }
    }).catch(() => {
      if (!cancelled) setError("固定标签加载失败，请刷新重试")
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [user?.id, restoreDetails])

  useEffect(() => {
    if (previousPathnameRef.current === pathname) return
    previousPathnameRef.current = pathname
    if (!currentPath) return
    setOpenPaths((previous) => previous.includes(currentPath) ? previous : [...previous, currentPath])
  }, [pathname, currentPath, setOpenPaths])

  async function togglePin(path: string) {
    if (!loaded || loading || savingPath) return
    setSavingPath(path)
    setError("")
    try {
      const response = await setPageTabPinned(path, !pinnedPaths.includes(path))
      restoreDetails(response.purchase_details)
      setOpenPaths((previous) => previous.includes(path) ? previous : [...previous, path])
      setPinnedPaths(response.pinned_paths)
    } catch (reason) {
      const status = reason instanceof Error && "status" in reason ? reason.status : null
      if (purchaseDetailId(path) !== null && status === 404) {
        setError("这张采购单不存在或已移入回收站，无法固定")
      } else if (purchaseDetailId(path) !== null && status === 403) {
        setError("当前账户没有这张采购单的查看权限，无法固定")
      } else {
        setError("固定标签保存失败，请重试")
      }
    } finally {
      setSavingPath(null)
    }
  }

  function removeTabs(closing: Set<string>) {
    if (!closing.size) return
    if (detailTabs.some((tab) => closing.has(purchaseDetailPath(tab.id)))) forgetDetails(closing)
    if (ledgerTabs.some((tab) => closing.has(supplierLedgerPath(tab.id)))) forgetLedgers(closing)
    if (Object.keys(jinbankuaiTitles).some((path) => closing.has(path))) {
      setJinbankuaiTitles((titles) => Object.fromEntries(Object.entries(titles).filter(([path]) => !closing.has(path))))
    }
    setOpenPaths((previous) => previous.filter((path) => !closing.has(path)))
  }

  function closeTab(path: string) {
    if (pinnedSet.has(path) || path === savingPath) return
    const index = paths.indexOf(path)
    const remaining = paths.filter((item) => item !== path)
    const destination = remaining[Math.max(0, index - 1)]
    const detailId = purchaseDetailId(path)
    const ledgerId = supplierLedgerId(path)
    removeTabs(new Set([path]))
    const parent = requestTabs.find((tab) => tab.path === path)?.parent
    if (path === pathname && (destination || parent || detailId !== null || ledgerId !== null)) {
      const fallback = parent && byPath.has(parent) ? parent : parent ? PURCHASE_REQUESTS
        : ledgerId !== null ? "/suppliers" : "/purchase-orders"
      router.push(tabHref(destination ?? fallback), { scroll: false })
    }
  }

  return (
    <header className="sticky top-0 z-[70] h-[var(--page-tabs-height,2.75rem)] border-b border-border/70 bg-card/95 shadow-[0_1px_0_0_rgb(0_0_0_/0.02)] backdrop-blur-sm">
      <div className="flex h-full items-center gap-2 pr-2 pl-1 md:gap-3 md:px-4">
        <MobileNavigation key={pathname} />
        <div className="hidden shrink-0 items-center gap-2 border-r border-border/70 pr-3 text-[11px] font-medium text-muted-foreground md:flex">
          <LayoutGrid aria-hidden="true" className="size-3.5 text-muted-foreground/65" strokeWidth={1.7} />
          <span>赫德欢迎您</span>
        </div>
        {!tabs.length && <span className="max-w-[70vw] truncate text-sm font-medium md:hidden">
          {byPath.get(pathname)?.label ?? "赫德商品运营中台"}
        </span>}
        <PageTabStrip
          tabs={tabs}
          pathname={pathname}
          savingPath={savingPath}
          onSelect={(path) => router.push(tabHref(path), { scroll: false })}
          onClose={closeTab}
          onCloseOthers={() => removeTabs(new Set(paths.filter((path) => path !== pathname && !pinnedSet.has(path) && path !== savingPath)))}
        >
          {tabs.map((entry) => {
            const { href: path, pinned } = entry
            const active = path === pathname
            const canPin = supplierLedgerId(path) === null && !path.startsWith("/jinbankuai/styles/")
              && !requestTabs.some((tab) => tab.path === path)
            return (
              <div
                key={path}
                className={cn(
                  "group relative flex h-8 max-w-[calc(100vw-10rem)] shrink-0 items-center rounded-lg border transition-[background-color,border-color,box-shadow] duration-150 motion-reduce:transition-none sm:max-w-none",
                  active
                    ? "border-sky-200/80 bg-sky-50 text-sky-700 shadow-xs dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300"
                    : "border-transparent text-muted-foreground hover:border-border/60 hover:bg-muted/70 hover:text-foreground"
                )}
              >
                <Link
                  href={tabHref(path)}
                  scroll={false}
                  prefetch={false}
                  aria-current={active ? "page" : undefined}
                  title={entry.label}
                  className={cn("flex h-full min-w-0 items-center gap-1.5 rounded-l-lg pl-2.5 pr-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", active ? "font-semibold" : "font-medium")}
                >
                  <entry.icon aria-hidden="true" className={cn("size-3.5 shrink-0", active ? "text-sky-600 dark:text-sky-300" : "text-muted-foreground/65")} strokeWidth={1.7} />
                  <span className="max-w-36 truncate">{entry.label}</span>
                </Link>
                <div className="flex shrink-0 items-center gap-0.5 pr-1">
                  {canPin && <button
                    type="button"
                    aria-label={`${pinned ? "取消固定" : "固定"}${entry.label}`}
                    aria-pressed={pinned}
                    title={pinned ? "已固定到当前账户，点击取消固定" : "固定标签到当前账户"}
                    disabled={!loaded || loading || savingPath !== null}
                    onClick={() => void togglePin(path)}
                    className={cn(
                      "flex size-6 items-center justify-center rounded-md outline-none transition-[color,background-color,opacity] duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-30 motion-reduce:transition-none",
                      pinned
                        ? "bg-sky-100/70 text-sky-600 hover:bg-sky-200/70 dark:bg-sky-400/15 dark:text-sky-300 dark:hover:bg-sky-400/25"
                        : "text-muted-foreground/65 hover:bg-sky-100/80 hover:text-sky-600 dark:hover:bg-sky-400/15 dark:hover:text-sky-300",
                      !active && !pinned && savingPath !== path && "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                    )}
                  >
                    {savingPath === path ? <LoaderCircle aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" /> : <Pin aria-hidden="true" className={cn("size-3 transition-transform motion-reduce:transition-none", !pinned && "-rotate-45")} strokeWidth={pinned ? 2 : 1.7} />}
                  </button>}
                  {!pinned && (
                    <button
                      type="button"
                      aria-label={`关闭${entry.label}`}
                      title="关闭标签"
                      disabled={savingPath === path}
                      onClick={() => closeTab(path)}
                      className="flex size-6 items-center justify-center rounded-md text-muted-foreground/60 outline-none transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-30 motion-reduce:transition-none"
                    >
                      <X aria-hidden="true" className="size-3" strokeWidth={1.7} />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </PageTabStrip>
      </div>
      {error && (
        <div role="alert" className="absolute inset-x-0 top-full flex items-center justify-between border-b border-destructive/20 bg-background px-4 py-2 text-xs text-destructive shadow-sm">
          {error}
          <button type="button" aria-label="关闭提示" onClick={() => setError("")} className="rounded p-1 hover:bg-destructive/10">
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </header>
  )
}
