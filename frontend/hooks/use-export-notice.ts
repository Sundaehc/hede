"use client"

import { useEffect, useState } from "react"

export const EXPORT_CANCELLED_NOTICE = "已取消导出"

export function useExportNotice() {
  const [notice, setNotice] = useState("")

  useEffect(() => {
    if (notice !== EXPORT_CANCELLED_NOTICE) return
    const timer = window.setTimeout(() => {
      setNotice((current) => current === EXPORT_CANCELLED_NOTICE ? "" : current)
    }, 3_000)
    return () => window.clearTimeout(timer)
  }, [notice])

  return [notice, setNotice] as const
}
