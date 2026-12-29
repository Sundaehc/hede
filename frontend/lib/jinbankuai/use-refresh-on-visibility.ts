"use client"

import { useEffect, useRef } from "react"

const STALE_AFTER_MS = 60_000

export function useRefreshOnVisibility(refresh: () => void) {
  const refreshRef = useRef(refresh)

  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])

  useEffect(() => {
    let lastRefreshAt = Date.now()

    function resume() {
      if (document.visibilityState !== "visible") return
      const now = Date.now()
      if (now - lastRefreshAt < STALE_AFTER_MS) return
      lastRefreshAt = now
      refreshRef.current()
    }

    document.addEventListener("visibilitychange", resume)
    window.addEventListener("focus", resume)
    return () => {
      document.removeEventListener("visibilitychange", resume)
      window.removeEventListener("focus", resume)
    }
  }, [])
}
