"use client"

import { useEffect, useId, useRef, useState } from "react"
import { ImageOff, RefreshCw, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "./skeleton"

/** 预览保留图片比例；原生 dialog 提供 Escape、焦点圈定及返回入口。 */
export function ImagePreviewDialog({
  url,
  title,
  onClose,
}: {
  url: string
  title: string
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading")
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const overflow = document.body.style.overflow
    element.showModal()
    document.body.style.overflow = "hidden"
    return () => {
      element.close()
      document.body.style.overflow = overflow
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      className="border-border bg-card text-foreground backdrop:bg-foreground/60 fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-5xl overflow-y-auto rounded-2xl border p-0 shadow-lg"
    >
      <header className="border-border flex items-center justify-between gap-4 border-b px-4 py-3 sm:px-5">
        <h2 id={titleId} className="min-w-0 text-sm font-semibold break-words">
          {title}
        </h2>
        <Button
          variant="ghost"
          className="shrink-0"
          aria-label="关闭图片预览"
          onClick={onClose}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </header>
      <div className="p-3 sm:p-5">
        <div
          className="bg-muted/40 relative flex min-h-56 items-center justify-center rounded-lg"
          aria-busy={state === "loading"}
        >
          {state === "loading" && (
            <div className="absolute inset-0" role="status">
              <Skeleton className="size-full rounded-lg" />
              <span className="sr-only">正在加载鞋图…</span>
            </div>
          )}
          {state === "failed" ? (
            <div
              role="alert"
              className="flex flex-col items-center gap-3 px-4 py-12 text-center text-sm"
            >
              <ImageOff
                aria-hidden="true"
                className="text-muted-foreground size-8"
              />
              <p>鞋图加载失败，请重试</p>
              <Button
                variant="outline"
                onClick={() => {
                  setState("loading")
                  setAttempt((value) => value + 1)
                }}
              >
                <RefreshCw aria-hidden="true" className="size-4" />
                重新加载图片
              </Button>
            </div>
          ) : (
            <img
              key={attempt}
              src={url}
              alt={title}
              decoding="async"
              className="max-h-[calc(92dvh-9rem)] max-w-full rounded-lg object-contain"
              onLoad={() => setState("loaded")}
              onError={() => setState("failed")}
            />
          )}
        </div>
        <p className="text-muted-foreground mt-3 text-xs">
          按 Esc、点击空白区域或右上角关闭
        </p>
      </div>
    </dialog>
  )
}
