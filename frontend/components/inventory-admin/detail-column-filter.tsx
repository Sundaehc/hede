"use client"

import { useEffect, useRef, useState } from "react"
import { Filter, LoaderCircle, Search, X } from "lucide-react"
import { Popover } from "radix-ui"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { InventoryDetailColumnOption } from "@/lib/api"

type FilterValue = string | null
type FilterOptions = { items: InventoryDetailColumnOption[]; truncated?: boolean }
type Props = {
  label: string
  columnTitle?: string
  documentId: number
  values: FilterValue[] | null
  align?: "start" | "end"
  open: boolean
  onOpenChange: (open: boolean) => void
  loadOptions: (documentId: number, signal: AbortSignal) => Promise<FilterOptions>
  onApply: (values: FilterValue[] | null) => void
}

function optionLabel(value: FilterValue) {
  return value ?? "（空白）"
}

export function DetailColumnFilter(props: Props) {
  const { label, columnTitle = label, align = "start", values, open, onOpenChange } = props
  const active = values !== null
  const triggerLabel = active ? `${label}已筛选` : `筛选${label}`

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <div className={`flex items-center gap-1 ${align === "end" ? "justify-end" : ""}`}>
        <span className={`min-w-0 truncate ${active ? "font-semibold text-foreground" : ""}`} title={columnTitle}>{columnTitle}</span>
        <Popover.Trigger asChild>
          <Button type="button" variant="ghost" size="icon"
            className={`size-6 shrink-0 cursor-pointer rounded-md ${active ? "bg-primary/10 text-primary" : ""}`}
            aria-label={triggerLabel} title={triggerLabel}>
            <Filter aria-hidden="true" className={`size-3.5 ${active ? "fill-current" : ""}`} />
          </Button>
        </Popover.Trigger>
      </div>
      {open && <DetailColumnFilterContent {...props} />}
    </Popover.Root>
  )
}

function DetailColumnFilterContent({ label, documentId, values, align, onOpenChange, loadOptions, onApply }: Props) {
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const [result, setResult] = useState<FilterOptions | null>(null)
  const [error, setError] = useState("")
  const [draft, setDraft] = useState<Set<FilterValue>>(new Set())
  const options = result?.items ?? []
  const isLoading = result === null && !error
  const search = query.trim().toLocaleLowerCase("zh-CN")
  const matching = options.filter(({ value }) => optionLabel(value).toLocaleLowerCase("zh-CN").includes(search))
  const selected = matching.filter(({ value }) => draft.has(value)).map(({ value }) => value)
  const allMatchingSelected = matching.length > 0 && selected.length === matching.length

  useEffect(() => {
    const controller = new AbortController()
    void loadOptions(documentId, controller.signal).then((response) => {
      if (controller.signal.aborted) return
      setDraft(new Set(values ?? response.items.map(({ value }) => value)))
      setResult(response)
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error && failure.message ? failure.message : `${label}选项读取失败`)
      }
    })
    return () => controller.abort()
  }, [documentId, label, loadOptions, values])

  function changeSelection(changed: InventoryDetailColumnOption[], change: (checked: boolean) => boolean) {
    setDraft((current) => {
      const next = new Set(current)
      for (const { value } of changed) {
        if (change(current.has(value))) next.add(value)
        else next.delete(value)
      }
      return next
    })
    setError("")
  }

  function submit(next: FilterValue[] | null) {
    onApply(next)
    onOpenChange(false)
  }

  function apply() {
    if (!result) return
    if (options.length > 0 && selected.length === 0) {
      setError(`请至少选择一个${label}`)
      return
    }
    submit(!result.truncated && selected.length === options.length ? null : selected)
  }

  return (
    <Popover.Portal>
      <Popover.Content aria-label={`${label}筛选`} align={align} sideOffset={10} collisionPadding={8}
        className="z-[100] flex max-h-[var(--radix-popover-content-available-height)] w-[340px] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-lg border border-border bg-popover text-left text-popover-foreground shadow-xl outline-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          searchRef.current?.focus()
        }}>
        <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
          <div>
            <p className="text-sm font-medium">{label}筛选</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">勾选具体{label}筛选整张单据</p>
          </div>
          <Popover.Close asChild>
            <Button type="button" variant="ghost" size="icon" className="size-7 cursor-pointer rounded-md" aria-label={`关闭${label}筛选`} title="关闭">
              <X className="size-4" />
            </Button>
          </Popover.Close>
        </div>
        <div className="shrink-0 border-b border-border px-3 py-2">
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  apply()
                }
              }}
              className="h-8 rounded-md pl-8 text-xs" placeholder={`搜索${label}`} aria-label={`搜索${label}`} />
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-between border-b border-border bg-muted/20 px-3 py-2 text-xs">
          <div className="flex items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={allMatchingSelected} disabled={!matching.length}
                onChange={(event) => {
                  const checked = event.target.checked
                  changeSelection(matching, () => checked)
                }} className="size-4 cursor-pointer rounded border-border" />
              <span>全选</span>
            </label>
            <button type="button" disabled={!matching.length} onClick={() => changeSelection(matching, (checked) => !checked)}
              className="cursor-pointer text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50">反选</button>
          </div>
          <span className="text-muted-foreground">已选 {selected.length} / {options.length}</span>
        </div>
        <div className="max-h-56 min-h-0 flex-auto basis-40 overflow-y-auto px-2 py-1.5">
          {isLoading && (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />正在读取{label}...
            </div>
          )}
          {result?.truncated && <p className="mx-1 mb-1.5 rounded-md border border-border bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">{label}选项较多，当前展示前 {options.length} 项</p>}
          {result && matching.length === 0 && <p className="py-12 text-center text-xs text-muted-foreground">没有匹配的{label}</p>}
          {matching.map((option) => (
            <label key={JSON.stringify(option.value)} className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-xs hover:bg-muted/70">
              <input type="checkbox" aria-label={`选择${optionLabel(option.value)}`} checked={draft.has(option.value)}
                onChange={() => changeSelection([option], (checked) => !checked)} className="size-4 cursor-pointer rounded border-border" />
              <span className="min-w-0 flex-1 truncate tabular-nums text-foreground" title={optionLabel(option.value)}>{optionLabel(option.value)}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{option.count.toLocaleString("zh-CN")}</span>
            </label>
          ))}
        </div>
        {error && <p role="alert" className="shrink-0 border-t border-border bg-destructive/5 px-3 py-2 text-xs text-destructive">{error}</p>}
        <div className="flex shrink-0 items-center justify-between border-t border-border px-3 py-2">
          <Button type="button" variant="ghost" size="sm" className="h-8 cursor-pointer px-2 text-xs" onClick={() => submit(null)}>清除此列</Button>
          <div className="flex gap-2">
            <Popover.Close asChild>
              <Button type="button" variant="outline" size="sm" className="h-8 cursor-pointer px-2 text-xs">取消</Button>
            </Popover.Close>
            <Button type="button" size="sm" className="h-8 cursor-pointer" disabled={!result} onClick={apply}>确定</Button>
          </div>
        </div>
      </Popover.Content>
    </Popover.Portal>
  )
}
