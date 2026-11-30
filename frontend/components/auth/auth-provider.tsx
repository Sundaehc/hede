"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"

import { ApiError, getCurrentUser, logout as logoutRequest } from "@/lib/api"
import { subscribeSessionChecks } from "@/lib/auth-session-events"
import type { AuthUser } from "@/lib/types"
import { clearSessionQueryStates } from "@/lib/session-query-state"
import { clearSessionScrollPositions } from "@/lib/session-scroll-restoration"
import { clearStockModuleQueries } from "@/lib/stock-module-cache"


type AuthContextValue = {
  user: AuthUser | null
  loading: boolean
  refresh: () => Promise<void>
  setUser: (user: AuthUser | null) => void
  logout: () => Promise<void>
  hasPermission: (permission: string) => boolean
}

const AuthContext = createContext<AuthContextValue | null>(null)
const SESSION_CHECK_INTERVAL_MS = 30_000


export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const refreshTokenRef = useRef(0)

  const refresh = useCallback(async () => {
    const refreshToken = refreshTokenRef.current + 1
    refreshTokenRef.current = refreshToken
    setLoading(true)
    try {
      const response = await getCurrentUser()
      if (refreshTokenRef.current === refreshToken) {
        setUser(response.user)
      }
    } catch {
      if (refreshTokenRef.current === refreshToken) {
        setUser(null)
      }
    } finally {
      if (refreshTokenRef.current === refreshToken) {
        setLoading(false)
      }
    }
  }, [])

  const setAuthenticatedUser = useCallback((nextUser: AuthUser | null) => {
    if (!nextUser) {
      clearSessionQueryStates()
      clearSessionScrollPositions()
    }
    clearStockModuleQueries()
    refreshTokenRef.current += 1
    setUser(nextUser)
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const userId = user?.id
  useEffect(() => {
    if (userId === undefined) return
    let pending: AbortController | null = null
    let recheck = false

    async function checkSession() {
      if (pending) return
      const controller = new AbortController()
      pending = controller
      const generation = refreshTokenRef.current
      try {
        await getCurrentUser(controller.signal)
      } catch (error) {
        if (!controller.signal.aborted && refreshTokenRef.current === generation
          && error instanceof ApiError && error.status === 401) {
          setAuthenticatedUser(null)
        }
      } finally {
        pending = null
        if (recheck && !controller.signal.aborted && refreshTokenRef.current === generation) {
          recheck = false
          void checkSession()
        }
      }
    }

    function checkVisibleSession() {
      if (document.visibilityState === "visible") void checkSession()
    }

    const unsubscribe = subscribeSessionChecks(userId, () => {
      if (pending) recheck = true
      else void checkSession()
    })
    const interval = window.setInterval(checkVisibleSession, SESSION_CHECK_INTERVAL_MS)
    document.addEventListener("visibilitychange", checkVisibleSession)
    window.addEventListener("focus", checkVisibleSession)
    return () => {
      unsubscribe()
      pending?.abort()
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", checkVisibleSession)
      window.removeEventListener("focus", checkVisibleSession)
    }
  }, [setAuthenticatedUser, userId])

  const logout = useCallback(async () => {
    try {
      await logoutRequest()
    } finally {
      setAuthenticatedUser(null)
    }
  }, [setAuthenticatedUser])

  const value = useMemo<AuthContextValue>(() => ({
    user,
    loading,
    refresh,
    setUser: setAuthenticatedUser,
    logout,
    hasPermission: (permission: string) => {
      const permissions = user?.permissions ?? []
      return permissions.includes("*") || permissions.includes(permission)
    },
  }), [loading, logout, refresh, setAuthenticatedUser, user])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}


export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider")
  }
  return context
}
