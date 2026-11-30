"use client"

import { useRef, useState } from "react"
import { flushSync } from "react-dom"
import { ArrowDown, ArrowUp, GripVertical, RotateCcw, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DEFAULT_PURCHASE_DETAIL_COLUMN_ORDER,
  PURCHASE_DETAIL_COLUMNS,
  movePurchaseDetailColumn,
  type PurchaseDetailColumnKey,
} from "@/lib/purchase-detail-columns"
import { cn } from "@/lib/utils"

const moveButtonClass =
  "size-8 rounded-md text-muted-foreground shadow-none disabled:opacity-30"

export function PurchaseDetailColumnSettings({
  order,
  onApply,
  onClose,
}: {
  order: PurchaseDetailColumnKey[]
  onApply: (order: PurchaseDetailColumnKey[]) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(order)
  const [dragging, setDragging] = useState<PurchaseDetailColumnKey | null>(null)
  const [over, setOver] = useState<PurchaseDetailColumnKey | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const hasChanges = draft.some((key, index) => key !== order[index])
  const isDefault = draft.every(
    (key, index) => key === DEFAULT_PURCHASE_DETAIL_COLUMN_ORDER[index]
  )
  const draggingIndex = dragging === null ? -1 : draft.indexOf(dragging)

  function moveWithButton(
    key: PurchaseDetailColumnKey,
    index: number,
    step: -1 | 1
  ) {
    const target = draft[index + step]
    if (!target) return

    // The keyed row moves in the DOM. Restore focus within that row, even at the list boundary.
    flushSync(() => setDraft(movePurchaseDetailColumn(draft, key, target)))
    const row = scrollRef.current?.querySelector(`[data-column-key="${key}"]`)
    const buttons = row?.querySelectorAll<HTMLButtonElement>("button")
    const button = buttons?.[step === -1 ? 0 : 1]
    const nextFocus = button?.disabled ? buttons?.[step === -1 ? 1 : 0] : button
    nextFocus?.focus({ preventScroll: true })
    row?.scrollIntoView?.({ block: "nearest" })
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col overflow-hidden rounded-2xl bg-card p-0 shadow-xl sm:max-h-[min(44rem,calc(100dvh-3rem))] sm:max-w-xl">
        <DialogHeader className="relative shrink-0 gap-1.5 px-4 py-4 pr-14 sm:px-6 sm:py-5 sm:pr-16">
          <DialogTitle className="text-lg font-semibold tracking-tight sm:text-xl">
            明细字段位置
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed sm:text-sm">
            拖动字段或点击箭头，调整表格列顺序。
            <span className="inline-block">尺码数量整组移动。</span>
          </DialogDescription>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute top-3 right-3 text-muted-foreground shadow-none sm:top-4 sm:right-4"
            aria-label="关闭明细字段位置"
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </DialogHeader>
        <div className="mx-4 flex min-h-0 flex-col overflow-hidden rounded-xl border border-border sm:mx-6">
          <div
            aria-hidden="true"
            className="flex shrink-0 items-center justify-between border-b border-border bg-muted/65 py-2 pr-4 pl-4 text-xs font-medium text-muted-foreground sm:pr-5"
          >
            <span>字段顺序</span>
            <span className="w-16 text-center">上移 / 下移</span>
          </div>
          <div
            ref={scrollRef}
            className="min-h-0 overflow-y-auto overscroll-contain [scrollbar-gutter:stable] [scrollbar-width:thin]"
          >
            <ol
              aria-label="明细字段顺序"
              className="divide-y divide-border/70 px-1.5 py-1"
            >
              {draft.map((key, index) => {
                const label = PURCHASE_DETAIL_COLUMNS.find(
                  (column) => column.key === key
                )!.label
                const dropHere = over === key && draggingIndex !== index
                return (
                  <li
                    key={key}
                    draggable
                    data-column-key={key}
                    onDragStart={(event) => {
                      setDragging(key)
                      event.dataTransfer.effectAllowed = "move"
                      event.dataTransfer.setData("text/plain", key)
                    }}
                    onDragOver={(event) => {
                      if (!dragging) return
                      event.preventDefault()
                      setOver(key)
                      const container = scrollRef.current
                      if (container) {
                        const bounds = container.getBoundingClientRect()
                        if (event.clientY < bounds.top + 40)
                          container.scrollTop -= 24
                        if (event.clientY > bounds.bottom - 40)
                          container.scrollTop += 24
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault()
                      if (dragging)
                        setDraft((current) =>
                          movePurchaseDetailColumn(current, dragging, key)
                        )
                      setDragging(null)
                      setOver(null)
                    }}
                    onDragEnd={() => {
                      setDragging(null)
                      setOver(null)
                    }}
                    className={cn(
                      "relative grid min-h-10 cursor-grab grid-cols-[1rem_1.5rem_minmax(0,1fr)_auto] items-center gap-2 px-2.5 transition-colors focus-within:bg-muted/70 hover:bg-muted/70 active:cursor-grabbing sm:gap-3 sm:px-3",
                      dragging === key && "opacity-40",
                      dropHere &&
                        "bg-primary/8 after:pointer-events-none after:absolute after:inset-x-0 after:z-10 after:h-0.5 after:rounded-full after:bg-primary",
                      dropHere &&
                        (draggingIndex < index
                          ? "after:bottom-0"
                          : "after:top-0")
                    )}
                  >
                    <GripVertical
                      className="size-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="text-center text-xs text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <span
                      className="min-w-0 truncate text-sm font-medium"
                      title={label}
                    >
                      {label}
                    </span>
                    <div className="flex">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className={moveButtonClass}
                        disabled={index === 0}
                        aria-label={`上移${label}`}
                        title={`上移${label}`}
                        onClick={() => moveWithButton(key, index, -1)}
                      >
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className={moveButtonClass}
                        disabled={index === draft.length - 1}
                        aria-label={`下移${label}`}
                        title={`下移${label}`}
                        onClick={() => moveWithButton(key, index, 1)}
                      >
                        <ArrowDown aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ol>
          </div>
        </div>
        <DialogFooter className="shrink-0 justify-between gap-2 px-4 py-3.5 sm:px-6 sm:py-4">
          <Button
            type="button"
            variant="ghost"
            className="px-1.5 text-xs text-muted-foreground shadow-none sm:px-2.5 sm:text-sm"
            disabled={isDefault}
            onClick={() => setDraft(DEFAULT_PURCHASE_DETAIL_COLUMN_ORDER)}
          >
            <RotateCcw className="size-4" aria-hidden="true" />
            恢复默认
          </Button>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="px-3 sm:px-4"
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="button"
              size="lg"
              className="px-3 sm:px-4"
              disabled={!hasChanges}
              onClick={() => onApply(draft)}
            >
              应用顺序
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
