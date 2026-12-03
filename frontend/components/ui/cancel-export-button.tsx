"use client"

import { X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function CancelExportButton({
  onCancel,
  cancelling = false,
  className,
}: {
  onCancel: () => void
  cancelling?: boolean
  className?: string
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn("cursor-pointer whitespace-nowrap", className)}
      disabled={cancelling}
      onClick={onCancel}
    >
      <X aria-hidden="true" />
      {cancelling ? "正在取消…" : "取消导出"}
    </Button>
  )
}
