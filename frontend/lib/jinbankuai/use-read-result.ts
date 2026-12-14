"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError } from "./api"

type Result<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "success"; data: T }

/** Keep rendered data tied to its loader when query parameters change. */
export function useReadResult<T>(load: (signal: AbortSignal) => Promise<T>) {
  const sequence = useRef(0)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ load: typeof load; value: Result<T> }>(
    {
      load,
      value: { status: "loading" },
    },
  )
  useEffect(() => {
    const controller = new AbortController()
    const current = ++sequence.current
    let active = true
    setResult({ load, value: { status: "loading" } })
    void load(controller.signal)
      .then((data) => {
        if (active && current === sequence.current)
          setResult({ load, value: { status: "success", data } })
      })
      .catch((error: unknown) => {
        if (
          !active ||
          controller.signal.aborted ||
          current !== sequence.current
        )
          return
        setResult({
          load,
          value: {
            status: "error",
            message:
              error instanceof ApiError ? error.message : "加载失败，请重试",
          },
        })
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [load, attempt])
  const refresh = useCallback(() => {
    sequence.current += 1
    setResult({ load, value: { status: "loading" } })
    setAttempt((value) => value + 1)
  }, [load])
  return {
    result:
      result.load === load ? result.value : { status: "loading" as const },
    refresh,
  }
}
