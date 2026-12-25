"use client"

import { useState } from "react"
import { Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { saveReplenishmentAllocation } from "@/lib/api"
import type {
  ReplenishmentAllocationRecord,
  ReplenishmentItem,
} from "@/lib/stock-replenishment"
import { cn } from "@/lib/utils"

export type AllocationEditor = {
  stockDate: string
  salesEnd: string
  windowDays: number
  disabled: boolean
  onSaved: () => void
}

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 })
const sum = (quantities: number[]) =>
  quantities.reduce((total, value) => total + value, 0)

export function SizeAllocation({
  item,
  brand,
  editor,
}: {
  item: ReplenishmentItem
  brand: string
  editor?: AllocationEditor
}) {
  const rows = item.size_details
  const automatic = item.allocation ?? item.preview_allocation
  if (!item.suggested_quantity || item.blocked_reason) {
    const pending =
      brand === "smiley" &&
      item.suggested_quantity == null &&
      !item.blocked_reason &&
      item.pending_reasons.length > 0
    return (
      <span className="text-muted-foreground">
        {pending ? "配码待确认" : "—"}
      </span>
    )
  }
  if (
    (!automatic && brand !== "smiley") ||
    sum(rows.map((row) => row.suggested_quantity)) !== item.suggested_quantity
  ) {
    return (
      <div className="space-y-1 text-muted-foreground">
        <p className="font-medium text-foreground">配码待确认</p>
        <p>
          {item.pending_reasons.find((reason) =>
            /库存|在仓|尺码|分码|发货|模板|样本|核心码|订单占用/.test(reason)
          ) ?? "请核对分码库存、配比及补量"}
        </p>
      </div>
    )
  }

  return (
    <AllocationGrid
      key={JSON.stringify([
        brand,
        item.id,
        editor?.stockDate,
        editor?.salesEnd,
        editor?.windowDays,
        item.suggested_quantity,
        rows.map((row) => row.name),
      ])}
      item={item}
      brand={brand}
      editor={editor}
      total={item.suggested_quantity}
    />
  )
}

function AllocationGrid({
  item,
  brand,
  editor,
  total,
}: {
  item: ReplenishmentItem
  brand: string
  editor?: AllocationEditor
  total: number
}) {
  const [draft, setDraft] = useState<{
    values: Record<string, string>
    version: number
  } | null>(null)
  const [saved, setSaved] = useState<ReplenishmentAllocationRecord | null>(null)
  const [verified, setVerified] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const serverVersion = item.allocation_version ?? 0
  const latest = saved && saved.version > serverVersion ? saved : null
  const manual = latest ? latest.sizes : item.manual_allocation
  const version = latest?.version ?? serverVersion
  const rows = item.size_details
  const sizes = rows.map((row) => row.name)
  const held = rows.filter((row) => row.order_shortage)
  const missing =
    brand === "cbanner_mens" ? rows.filter((row) => row.ratio === 0) : []
  const editing = Boolean(editor && draft)
  const quantities = Object.fromEntries(
    rows.map((row) => [row.name, manual?.[row.name] ?? row.suggested_quantity])
  )
  const adjusted = rows.map((row) => {
    const value = editing
      ? (draft?.values[row.name] ?? "")
      : String(quantities[row.name])
    return /^\d{1,7}$/.test(value) &&
      Number(value) <= 1_000_000 &&
      Number(value) >= (row.order_shortage ?? 0)
      ? Number(value)
      : null
  })
  const valid = adjusted.every((value) => value !== null)
  const adjustedTotal = valid ? sum(adjusted as number[]) : null
  const needsVerification = Boolean(item.preview_allocation && !item.allocation)
  const cell = "border-t border-border/70 px-1 py-1 text-center"
  const rowHeader =
    "border-t border-border/70 px-2 py-1 text-left whitespace-nowrap"

  const save = async (sizes: Record<string, number> | null) => {
    if (!editor || saving || editor.disabled) return
    setSaving(true)
    setError("")
    setNotice("")
    try {
      const result = await saveReplenishmentAllocation({
        brand,
        product_id: item.id,
        stock_date: editor.stockDate,
        sales_end: editor.salesEnd,
        window_days: editor.windowDays,
        version: draft?.version ?? version,
        sizes,
        verified,
      })
      setSaved(result)
      setDraft(null)
      setNotice(sizes ? "配码已保存" : "已恢复系统配码")
      editor.onSaved()
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "配码保存失败，请重试。"
      )
    } finally {
      setSaving(false)
    }
  }

  const available = rows.map(
    (row) =>
      Number(item.stock_by_size?.[row.name] ?? row.available_quantity) +
      Number(item.purchase_warehouse_by_size?.[row.name] ?? 0)
  )
  const transit = rows.map((row) =>
    Number(item.transit_by_size?.[row.name] ?? row.purchase_in_transit)
  )
  const projected = adjusted.map((value, i) =>
    value === null ? null : available[i] + transit[i] + value
  )
  return (
    <form
      aria-label={item.sku + " 建议配码"}
      className="min-w-0 space-y-1.5 tabular-nums"
      onSubmit={(event) => {
        event.preventDefault()
        if (
          editing &&
          adjustedTotal === total &&
          (!needsVerification || verified)
        ) {
          void save(
            Object.fromEntries(
              sizes.map((size, index) => [size, adjusted[index] as number])
            )
          )
        }
      }}
    >
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-[11px] leading-4">
          <thead className="bg-muted/70 text-muted-foreground">
            <tr>
              <th scope="col" className="px-2 py-1 text-left font-medium">
                尺码
              </th>
              {sizes.map((size) => (
                <th
                  scope="col"
                  key={size}
                  className="min-w-8 px-1 py-1 text-center font-medium"
                >
                  {size}
                </th>
              ))}
              <th
                scope="col"
                className="min-w-12 px-2 py-1 text-center font-medium"
              >
                合计
              </th>
            </tr>
          </thead>
          <tbody>
            <tr className="bg-card">
              <th scope="row" className={rowHeader}>
                补单
              </th>
              {rows.map((row) => (
                <td
                  key={row.name}
                  className={cn(
                    cell,
                    "font-semibold",
                    quantities[row.name]
                      ? "text-primary"
                      : "text-muted-foreground"
                  )}
                >
                  {editing ? (
                    <Input
                      aria-label={`补单 ${row.name} 码`}
                      className="h-7 w-full min-w-9 px-1 text-center text-xs"
                      type="text"
                      inputMode="numeric"
                      maxLength={7}
                      disabled={saving}
                      value={draft?.values[row.name] ?? ""}
                      onChange={(event) => {
                        const value = event.target.value
                        setDraft(
                          (current) =>
                            current && {
                              ...current,
                              values: { ...current.values, [row.name]: value },
                            }
                        )
                      }}
                    />
                  ) : (
                    number.format(quantities[row.name])
                  )}
                </td>
              ))}
              <td className={cn(cell, "font-semibold")}>
                {adjustedTotal === null ? "—" : number.format(adjustedTotal)}
              </td>
            </tr>
            {[
              {
                label: "可用＋进货仓",
                values: available,
                className: "bg-card text-muted-foreground",
              },
              {
                label: "采购在途",
                values: transit,
                className: "bg-card text-muted-foreground",
              },
              {
                label: "补后汇总",
                values: projected,
                className: "bg-primary/5 font-semibold",
              },
            ].map(({ label, values, className }) => (
              <tr key={label} className={className}>
                <th scope="row" className={cn(rowHeader, "font-medium")}>
                  {label}
                </th>
                {values.map((value, i) => (
                  <td key={sizes[i]} className={cell}>
                    {value === null ? "—" : number.format(value)}
                  </td>
                ))}
                <td className={cell}>
                  {values.some((value) => value === null)
                    ? "—"
                    : number.format(sum(values as number[]))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span>
          {manual
            ? "已人工调整"
            : (item.allocation_basis ??
              (brand === "smiley" ? "笑脸固定配比" : "按整款建议量预配"))}
        </span>
        {editor && !editing && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="inline-flex items-center gap-1 font-medium text-primary enabled:cursor-pointer enabled:hover:underline disabled:opacity-50"
              disabled={editor.disabled || saving}
              onClick={() => {
                setError("")
                setNotice("")
                setVerified(false)
                setDraft({
                  values: Object.fromEntries(
                    sizes.map((size) => [size, String(quantities[size])])
                  ),
                  version,
                })
              }}
            >
              <Pencil className="size-3" aria-hidden="true" />
              修改配码
            </button>
            {manual && (
              <button
                type="button"
                className="enabled:cursor-pointer enabled:hover:underline disabled:opacity-50"
                disabled={editor.disabled || saving}
                onClick={() => void save(null)}
              >
                恢复系统配码
              </button>
            )}
          </div>
        )}
      </div>
      {editing && (
        <div className="flex flex-wrap items-center gap-2">
          <p
            className={cn(
              "mr-auto text-[11px]",
              adjustedTotal !== total && "text-destructive"
            )}
          >
            补单合计{" "}
            {adjustedTotal === null ? "—" : number.format(adjustedTotal)} /{" "}
            {number.format(total)} 双
          </p>
          {needsVerification && (
            <label className="flex items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={verified}
                onChange={(event) => setVerified(event.target.checked)}
              />
              已核实正常齐码销售日
            </label>
          )}
          <Button
            type="submit"
            size="xs"
            disabled={
              saving ||
              editor?.disabled ||
              adjustedTotal !== total ||
              (needsVerification && !verified)
            }
          >
            {saving ? "保存中…" : "保存配码"}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={saving}
            onClick={() => {
              setDraft(null)
              setError("")
            }}
          >
            取消
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-[11px] text-muted-foreground">
          {notice}
        </p>
      )}
      {held.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          已含订单欠货{" "}
          {held
            .map((row) => `${row.name} 码 ${row.order_shortage} 双`)
            .join("、")}
        </p>
      )}
      {missing.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {missing.map((row) => row.name).join("、")}{" "}
          码无发货记录，需核对应售尺码
        </p>
      )}
    </form>
  )
}
