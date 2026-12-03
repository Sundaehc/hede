"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { EXPORT_CANCELLED_NOTICE, useExportNotice } from "@/hooks/use-export-notice"

export function useCancelableExport() {
  const controllerRef = useRef<AbortController | null>(null)
  const [isExporting, setIsExporting] = useState(false)
  const [notice, setNotice] = useExportNotice()

  const abort = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
  }, [])
  useEffect(() => abort, [abort])

  function cancel() {
    if (!controllerRef.current) return
    abort()
    setIsExporting(false)
    setNotice(EXPORT_CANCELLED_NOTICE)
  }

  async function run(task: (signal: AbortSignal) => Promise<void>, onError: (error: unknown) => void) {
    if (controllerRef.current) return
    const controller = new AbortController()
    controllerRef.current = controller
    setIsExporting(true)
    setNotice("")
    try {
      await task(controller.signal)
    } catch (error) {
      if (!controller.signal.aborted) onError(error)
    } finally {
      if (controllerRef.current === controller) {
        abort()
        setIsExporting(false)
      }
    }
  }

  return { run, cancel, isExporting, cancelled: notice === EXPORT_CANCELLED_NOTICE }
}
