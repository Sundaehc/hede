"use client"

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"

import { useAuth } from "@/components/auth/auth-provider"
import { ApiError, getCurrentUser } from "@/lib/jinbankuai/api"
import type { CurrentUser } from "@/lib/jinbankuai/types"
import { guardWorkspaceHistory } from "@/lib/jinbankuai/workspace-history-guard"

type SessionState =
  | { status: "loading" | "anonymous" | "switching" }
  | { status: "authenticated"; user: CurrentUser }
  | { status: "error"; message: string }

const SessionContext = createContext<{
  state: SessionState
  recheck: () => Promise<CurrentUser | null>
  retry: () => void
}>({ state: { status: "loading" }, recheck: async () => null, retry: () => undefined })

export function useAuthSession() {
  return useContext(SessionContext)
}

export function JinbankuaiSession({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  return <ModuleIdentity key={user?.id ?? "anonymous"}>{children}</ModuleIdentity>
}

function ModuleIdentity({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading" })
  const active = useRef<AbortController | null>(null)
  const recheck = useCallback(async () => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    try {
      const actor = await getCurrentUser({ signal: controller.signal })
      if (controller.signal.aborted) return null
      setState({ status: "authenticated", user: actor })
      return actor
    } catch (error) {
      if (!controller.signal.aborted) {
        setState(error instanceof ApiError && error.status === 401
          ? { status: "anonymous" }
          : { status: "error", message: error instanceof Error ? error.message : "无法核对进板块账号" })
      }
      return null
    }
  }, [])

  useEffect(() => {
    void recheck()
    window.addEventListener("popstate", guardWorkspaceHistory, true)
    return () => {
      active.current?.abort()
      window.removeEventListener("popstate", guardWorkspaceHistory, true)
    }
  }, [recheck])

  return <SessionContext.Provider value={{ state, recheck, retry: () => void recheck() }}>{children}</SessionContext.Provider>
}
