"use client"

import { memo, useId, useRef, useState } from "react"
import { Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  checkSizeDraft, defaultSizes, MAX_SIZES, normalizeSize, sizeDraftKey, type SizeDraft, type SizeQuantity,
} from "@/lib/jinbankuai/purchase-sizes"

export const ReviewSizes = memo(function ReviewSizes({ line, draft = defaultSizes, disabled, onChange }: {
  line: { line_no: number; revision: number; quantity: number }
  draft?: SizeDraft
  disabled: boolean
  onChange: (key: string, value: SizeDraft) => void
}) {
  const id = useId()
  const customField = useRef<HTMLInputElement>(null)
  const [custom, setCustom] = useState("")
  const [message, setMessage] = useState("")
  const { total, error, invalidSize } = checkSizeDraft(draft, line.quantity)
  const label = `第 ${line.line_no} 行`
  const key = sizeDraftKey(line)

  function add() {
    if (disabled) return
    const size = normalizeSize(custom)
    if (!size) setMessage("请输入 1 至 16 位数字、小数或英文字母，如 35.5、XL。")
    else if (draft.some(row => row.size === size)) setMessage(`${size} 码已存在，请在原格填写。`)
    else if (draft.length - defaultSizes.length >= MAX_SIZES) setMessage(`最多添加 ${MAX_SIZES} 个其他尺码。`)
    else {
      onChange(key, [...draft, { size, value: "" }])
      setCustom("")
      setMessage("")
      requestAnimationFrame(() => document.getElementById(`${id}-${size}`)?.focus())
      return
    }
    customField.current?.focus()
  }

  function quantityInput({ size, value }: SizeDraft[number]) {
    return <Input id={`${id}-${size}`} aria-label={`${label} ${size} 码双数`} aria-describedby={`${id}-progress`}
      aria-invalid={invalidSize === size} inputMode="numeric" autoComplete="off" value={value}
      className="bg-background tabular min-h-11 px-1 text-right md:min-h-9"
      onChange={event => onChange(key, draft.map(row => row.size === size ? { ...row, value: event.target.value } : row))} />
  }

  return (
    <fieldset id={`review-sizes-${line.line_no}`} className="bg-muted/40 min-w-0 space-y-3 rounded-lg p-3" disabled={disabled}>
      <legend className="sr-only">{label}配码</legend>
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <span className="font-medium">配码（双）</span>
        <span id={`${id}-progress`} role="status" className={`tabular text-xs ${!error ? "text-success-text"
          : invalidSize || total > line.quantity ? "text-danger-text" : "text-muted-foreground"}`}>
          已配 {total} 双 · {error || "已配齐"}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-1.5 min-[450px]:grid-cols-7">
        {draft.slice(0, defaultSizes.length).map(row => <label key={row.size} className="grid min-w-0 gap-1 text-center text-xs">
          {row.size} 码{quantityInput(row)}
        </label>)}
      </div>
      {draft.slice(defaultSizes.length).map(row => <div key={row.size} className="flex min-w-0 items-center gap-2">
        <label className="grid min-w-0 flex-1 grid-cols-2 items-center gap-2 text-sm">
          <span>{row.size} 码</span>{quantityInput(row)}
        </label>
        <Button type="button" variant="ghost" className="size-11 shrink-0 px-2 md:size-9"
          aria-label={`${label}移除 ${row.size} 码`} onClick={() => {
            onChange(key, draft.filter(entry => entry.size !== row.size))
            setMessage("")
            customField.current?.focus()
          }}><X aria-hidden="true" className="size-4" /></Button>
      </div>)}
      <div className="flex items-center gap-2">
        <Input ref={customField} value={custom} aria-label={`${label}新增尺码`} placeholder="其他尺码，如 35.5"
          autoComplete="off" className="bg-background min-h-11 md:min-h-9" aria-invalid={!!message}
          aria-describedby={message ? `${id}-error` : undefined} onChange={event => { setCustom(event.target.value); setMessage("") }}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add() } }} />
        <Button variant="outline" type="button" className="min-h-11 shrink-0 px-2 md:min-h-9" aria-label={`${label}添加尺码`}
          disabled={!custom.trim()} onClick={add}><Plus className="size-4" aria-hidden="true" />添加尺码</Button>
      </div>
      {message && <p id={`${id}-error`} role="alert" className="text-danger-text text-xs">{message}</p>}
    </fieldset>
  )
})

export function SizePreview({ rows }: { rows: {
  line_no: number; goods_no?: string; quantity?: number; style_no?: string | null; size_breakdown?: SizeQuantity[]
}[] }) {
  if (!rows[0]?.size_breakdown) return null
  return (
    <ol aria-label="逐行配码核对" className="border-border divide-border max-h-[34dvh] divide-y overflow-y-auto rounded-lg border px-3 text-sm [overflow-wrap:anywhere]">
      {rows.map(row => <li key={row.line_no} className="space-y-1 py-2">
        <p className="font-medium">{[rows.length > 1 || !row.goods_no ? `第 ${row.line_no} 行` : null,
          row.goods_no, row.quantity != null ? `${row.quantity} 双` : null].filter(Boolean).join(" · ")}</p>
        {"style_no" in row && <p className="text-muted-foreground text-xs">款号 {row.style_no ?? "—"}</p>}
        <p className="tabular text-muted-foreground">{row.size_breakdown?.map(entry => `${entry.size} 码 ${entry.quantity} 双`).join("、")}</p>
      </li>)}
    </ol>
  )
}
