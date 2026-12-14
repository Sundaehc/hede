import Link from "next/link"
import { ArrowUpRight } from "lucide-react"
import { buttonClassName } from "@/components/ui/button"
import { getTaskBusinessEntry } from "@/lib/jinbankuai/task-business-entry"
import type { TaskItem } from "@/lib/jinbankuai/types"

export function TaskBusinessLink({
  task,
  disabled = false,
}: {
  task: TaskItem
  disabled?: boolean
}) {
  const entry = getTaskBusinessEntry(task)
  if (!entry) return null
  const label =
    task.status === "已完成" || task.status === "已取消"
      ? "查看业务页面"
      : entry.label
  return (
    <div className="flex flex-col items-end gap-1">
      <Link
        href={entry.href}
        aria-label={`${label}：${task.style_no}`}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : undefined}
        onClick={(event) => {
          if (disabled) event.preventDefault()
        }}
        className={`${buttonClassName} border-border bg-card hover:bg-muted border aria-disabled:pointer-events-none aria-disabled:opacity-50`}
      >
        {label}
        <ArrowUpRight aria-hidden="true" className="size-4" />
      </Link>
      <span className="text-muted-foreground max-w-52 text-xs whitespace-normal">
        {entry.hint}
      </span>
    </div>
  )
}
