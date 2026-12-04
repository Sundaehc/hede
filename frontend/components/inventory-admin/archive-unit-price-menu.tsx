"use client"

import { useEffect, useState } from "react"
import { ChevronDown } from "lucide-react"
import { DropdownMenu } from "radix-ui"

import { Button } from "@/components/ui/button"
import { ApiError, listInventoryDetailArchivePriceOptions, type InventoryDetailArchivePriceOption } from "@/lib/api"

type Props = {
  documentId: number
  detailId: number
  productCode: string
  disabled: boolean
  onSelect: (price: string) => void
}

type PriceOptions = { items: InventoryDetailArchivePriceOption[]; message?: string }

const menuItemClass = "flex min-h-8 cursor-pointer items-center justify-between gap-5 rounded-md px-2.5 py-1.5 outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"

export function ArchiveUnitPriceMenu({ documentId, detailId, productCode, disabled, onSelect }: Props) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<PriceOptions | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void listInventoryDetailArchivePriceOptions(documentId, detailId, productCode, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setResult(response)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause : new Error("读取失败"))
        }
      })
    return () => controller.abort()
  }, [open, documentId, detailId, productCode, retry])

  return (
    <DropdownMenu.Root
      modal={false}
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setResult(null)
          setError(null)
        }
        setOpen(nextOpen)
      }}
    >
      <DropdownMenu.Trigger asChild>
        <Button type="button" variant="outline" size="lg" disabled={disabled}>
          档案价格 <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        align="end"
        sideOffset={5}
        collisionPadding={12}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.stopPropagation()
        }}
        className="z-20 min-w-48 rounded-lg border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
      >
        {result?.items.map((price) => (
          <DropdownMenu.Item
            key={price.id}
            aria-label={`${price.label} ${price.value}`}
            onSelect={() => onSelect(price.value)}
            className={menuItemClass}
          >
            <span>{price.label}</span>
            <span className="font-medium tabular-nums">{price.value}</span>
          </DropdownMenu.Item>
        ))}
        {error instanceof ApiError && error.status === 403 ? (
          <DropdownMenu.Label className="px-2.5 py-2 text-muted-foreground">没有查看档案价格的权限</DropdownMenu.Label>
        ) : error ? (
          <DropdownMenu.Item
            className={menuItemClass}
            onSelect={(event) => {
              event.preventDefault()
              setError(null)
              setRetry((previous) => previous + 1)
            }}
          >
            读取失败，重试
          </DropdownMenu.Item>
        ) : !result || result.items.length === 0 ? (
          <DropdownMenu.Label role="status" className="px-2.5 py-2 text-muted-foreground">
            {result ? result.message || "商品档案暂无可选价格" : "正在读取档案价格…"}
          </DropdownMenu.Label>
        ) : null}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
