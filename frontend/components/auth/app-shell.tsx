"use client"

import { useEffect, useRef } from "react"
import { usePathname, useRouter } from "next/navigation"

import { SidebarNav } from "@/components/sidebar-nav"
import { useAuth } from "@/components/auth/auth-provider"
import { FeishuBindingDialog } from "@/components/auth/feishu-binding-dialog"
import { PageTabs } from "@/components/auth/page-tabs"
import { SessionQueryProvider } from "@/lib/session-query-state"
import { SessionScrollRestoration } from "@/lib/session-scroll-restoration"
import { SessionPageStateBoundary } from "@/lib/session-page-state"
import { getDefaultPage, isPageAccessDenied } from "@/lib/navigation"
import { reportActivity } from "@/lib/access-audit"


const AUTH_PATHS = new Set(["/login"])


export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const { loading, user } = useAuth()
  const isAuthPage = AUTH_PATHS.has(pathname)
  const pageDenied = user ? isPageAccessDenied(user, pathname) : false
  const viewed = useRef<string | null>(null)

  useEffect(() => {
    if (loading) return
    if (!user || isAuthPage || user.feishu_binding || pageDenied || ["/", "/jinbankuai", "/stock-alerts"].includes(pathname)) {
      viewed.current = null
      return
    }
    const key = `${user.id}:${pathname}`
    if (viewed.current === key) return
    viewed.current = key
    void reportActivity({ event: "page_view", page_path: pathname })
  }, [isAuthPage, loading, pageDenied, pathname, user])

  useEffect(() => {
    document.body.style.pointerEvents = ""
    document.body.style.overflow = ""
    document.body.removeAttribute("data-scroll-locked")
  }, [pathname, user?.id])

  useEffect(() => {
    if (loading) return
    if (!user && !isAuthPage) {
      router.replace("/login")
      return
    }
    if (user && isAuthPage && !user.feishu_binding) {
      router.replace(getDefaultPage(user))
    }
  }, [isAuthPage, loading, router, user])

  useEffect(() => {
    if (user && !user.feishu_binding && pathname === "/products" && pageDenied) router.replace(getDefaultPage(user))
  }, [pageDenied, pathname, router, user])

  if (loading && !isAuthPage) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-background text-sm text-muted-foreground">
        正在验证登录状态...
      </div>
    )
  }

  if (user?.feishu_binding) {
    return <main className="min-h-svh bg-muted/40"><FeishuBindingDialog key={user.id} binding={user.feishu_binding} /></main>
  }

  if (isAuthPage) {
    return <main className="min-h-svh">{children}</main>
  }

  if (!user) return null

  return (
    <div className="flex min-h-svh">
      <SidebarNav key={user.id} />
      <main className="min-w-0 flex-1 [--page-tabs-height:2.75rem] md:pl-56 md:peer-data-[compact=true]/sidebar:pl-16">
        <SessionPageStateBoundary>
          <SessionQueryProvider key={JSON.stringify([user.id, user.page_access])} userId={user.id}>
            <PageTabs key={user.id} />
            <SessionScrollRestoration pathname={pathname} userId={user.id}>
              {pageDenied ? (
                <div className="app-content"><p role="status" className="surface-panel p-8 text-sm text-muted-foreground">没有此页面的访问权限</p></div>
              ) : children}
            </SessionScrollRestoration>
          </SessionQueryProvider>
        </SessionPageStateBoundary>
      </main>
    </div>
  )
}
