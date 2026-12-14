"use client"

import { useEffect, useId, useRef, type ReactNode } from "react"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"

/** 原生 modal dialog 管理键盘焦点；有未确认写入时阻止关闭。 */
export function ConfirmationDialog({
  open,
  title,
  busy = false,
  size = "default",
  stickyHeader = false,
  bodyClassName = "p-5",
  onClose,
  children,
}: {
  open: boolean
  title: string
  busy?: boolean
  size?: "default" | "wide"
  stickyHeader?: boolean
  bodyClassName?: string
  onClose: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const element = dialog.current
    if (!open || !element) return
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    element.showModal()
    return () => {
      element.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [open])
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-busy={busy}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        if (!busy) onClose()
      }}
      className={`border-border bg-card text-foreground backdrop:bg-foreground/30 fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] ${size === "wide" ? "max-w-5xl" : "max-w-xl"} overflow-y-auto rounded-2xl border p-0 shadow-lg`}
    >
      <div
        className={`border-border flex items-center justify-between gap-4 border-b px-5 py-4 ${stickyHeader ? "bg-card sticky top-0 z-10" : ""}`}
      >
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        <Button
          variant="ghost"
          disabled={busy}
          aria-label="关闭操作窗口"
          onClick={onClose}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
      <div className={bodyClassName}>{children}</div>
    </dialog>
  )
}
