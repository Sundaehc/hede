"use client"

import { Check, ChevronDown } from "lucide-react"
import { Select } from "radix-ui"

import { cn } from "@/lib/utils"

export function OptionSelect({
  label,
  value,
  options,
  onValueChange,
  className,
}: {
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  onValueChange: (value: string) => void
  className?: string
}) {
  return (
    <Select.Root value={value} onValueChange={onValueChange}>
      <Select.Trigger
        aria-label={label}
        className={cn(
          "group flex h-9 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 text-left text-sm text-foreground shadow-xs outline-none transition-colors hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/40 data-[state=open]:border-ring [&>span:first-child]:truncate",
          className,
        )}
      >
        <Select.Value />
        <Select.Icon asChild>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={label}
          className="z-[100] w-[var(--radix-select-trigger-width)] min-w-28 max-w-[var(--radix-select-content-available-width)] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none"
        >
          <Select.Viewport className="max-h-[min(17rem,var(--radix-select-content-available-height))] p-1">
            {options.map((option) => (
              <Select.Item
                key={option.value}
                value={option.value}
                className="relative flex min-h-9 cursor-pointer select-none items-center rounded-md py-1.5 pl-2.5 pr-8 text-sm outline-none data-[state=checked]:bg-muted data-[state=checked]:font-medium data-highlighted:bg-accent data-highlighted:text-accent-foreground"
              >
                <Select.ItemText>{option.label}</Select.ItemText>
                <Select.ItemIndicator className="absolute right-2.5 flex items-center text-primary">
                  <Check aria-hidden="true" className="size-4" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  )
}
