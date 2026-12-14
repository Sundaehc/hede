"use client"

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react"
import { Check, ChevronDown, X } from "lucide-react"
import { Input } from "@/components/ui/input"
import { ApiError, searchSuppliers } from "@/lib/jinbankuai/api"
import type { SupplierOption } from "@/lib/jinbankuai/suppliers"

type Options =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; items: SupplierOption[]; total: number }

const SUPPLIER_PAGE_SIZE = 25

export function SupplierPicker({
  value, onChange, disabled, label = "工厂",
}: {
  value: SupplierOption | null
  onChange: (value: SupplierOption | null) => void
  disabled?: boolean
  label?: string
}) {
  const id = useId()
  const listbox = `${id}-choices`
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(-1)
  const [options, setOptions] = useState<Options>({ status: "loading" })
  const [attempt, setAttempt] = useState(0)
  const visible = open && !disabled
  const rows = options.status === "ready" ? options.items : []

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    setOptions({ status: "loading" })
    setActive(-1)
    const timer = window.setTimeout(() => {
      void searchSuppliers(query.trim(), SUPPLIER_PAGE_SIZE, controller.signal).then((response) => {
        if (controller.signal.aborted) return
        setOptions({ status: "ready", items: response.items, total: response.total })
      }).catch((failure: unknown) => {
        if (controller.signal.aborted) return
        setOptions({ status: "error", message: failure instanceof ApiError ? failure.message : "无法读取中台供应商。" })
      })
    }, query.trim() ? 250 : 0)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [visible, query, attempt])

  useEffect(() => {
    if (visible && active >= 0) document.getElementById(`${id}-choice-${active}`)?.scrollIntoView({ block: "nearest" })
  }, [active, id, visible])

  function show() {
    if (disabled || open) return
    setQuery("")
    setOptions({ status: "loading" })
    setActive(-1)
    setOpen(true)
  }

  function pick(option: SupplierOption) {
    onChange(option)
    setOpen(false)
    setActive(-1)
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || disabled) return
    if (event.key === "Escape" && visible) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (!visible) show()
      else if (rows.length) setActive((previous) =>
        event.key === "ArrowDown" ? (previous + 1) % rows.length : (previous < 0 ? rows.length - 1 : (previous - 1 + rows.length) % rows.length))
    } else if (event.key === "Enter" && visible) {
      event.preventDefault()
      if (rows[active]) pick(rows[active])
    }
  }

  return (
    <div className="relative min-w-0" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">{label}</label>
      <div className="relative">
        <Input
          ref={inputRef}
          id={id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={visible}
          aria-controls={visible ? listbox : undefined}
          aria-activedescendant={visible && rows[active] ? `${id}-choice-${active}` : undefined}
          autoComplete="off"
          maxLength={100}
          className="min-h-11 min-w-0 pr-20"
          disabled={disabled}
          value={visible ? query : value?.name ?? ""}
          placeholder={visible && value ? `${value.name}（可重选）` : "搜索工厂名称、代码或拼音"}
          onKeyDown={handleKey}
          onClick={show}
          onFocus={show}
          onChange={(event) => {
            setOpen(true)
            setActive(-1)
            setOptions({ status: "loading" })
            setQuery(event.target.value)
          }}
        />
        <div className="absolute inset-y-0 right-1 flex items-center">
          {value && !disabled && <button type="button" aria-label={`清除${label}`} className="text-muted-foreground grid size-8 place-items-center rounded hover:bg-muted"
            onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(null); setOpen(false) }}>
            <X className="size-4" aria-hidden="true" />
          </button>}
          <button type="button" aria-label={`展开${label}选项`} disabled={disabled} className="text-muted-foreground grid size-8 place-items-center rounded hover:bg-muted"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => { if (visible) setOpen(false); else { inputRef.current?.focus(); show() } }}>
            <ChevronDown className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      {value && <p className="text-muted-foreground mt-1 text-xs [overflow-wrap:anywhere]">已选：{value.name}{value.factory_code ? ` · ${value.factory_code}` : ""}</p>}
      {visible && <div className="border-border bg-card absolute inset-x-0 top-full z-30 mt-1 rounded-lg border p-1 shadow-lg">
        {options.status === "loading" && <p role="status" className="text-muted-foreground px-2 py-2 text-sm">正在查询供应商…</p>}
        {options.status === "error" && <div className="px-2 py-2 text-sm">
          <p role="alert" className="text-danger [overflow-wrap:anywhere]">{options.message}</p>
          <button type="button" className="mt-1 min-h-9 underline underline-offset-4" onClick={() => setAttempt((value) => value + 1)}>重新读取</button>
        </div>}
        {options.status === "ready" && options.items.length === 0 && <p role="status" className="text-muted-foreground px-2 py-2 text-sm">没有匹配的供应商。</p>}
        <ul id={listbox} role="listbox" aria-label={`${label}选项`} className="max-h-56 overflow-y-auto">
          {rows.map((row, index) => <li key={row.id} id={`${id}-choice-${index}`} role="option" aria-selected={row.id === value?.id}
            className={`flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-sm hover:bg-muted ${index === active ? "bg-muted" : ""}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(row)}>
            <span className="min-w-0 [overflow-wrap:anywhere]">{row.name}{row.factory_code && <span className="text-muted-foreground ml-2 text-xs">{row.factory_code}</span>}</span>
            {row.id === value?.id && <Check className="size-4 shrink-0" aria-hidden="true" />}
          </li>)}
        </ul>
        {options.status === "ready" && options.total > options.items.length && <p className="text-muted-foreground px-2 py-1 text-xs">继续输入以缩小范围。</p>}
      </div>}
    </div>
  )
}
