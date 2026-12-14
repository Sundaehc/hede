"use client"

import { useId, useState } from "react"
import { Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  MATERIALS_FIELD_GROUPS, MATERIALS_MAX_FIELD, MATERIALS_MAX_ROWS, materialsFieldLabel,
  type MaterialsAttributes, type MaterialsField, type MaterialsIssue, type MaterialsVariant, type VariantEdits,
} from "@/lib/jinbankuai/materials-collection"

const fieldClass = "border-input bg-background focus-visible:ring-ring w-full min-w-0 rounded-md border px-3 py-2 text-base focus-visible:ring-2 focus-visible:outline-none md:text-sm"

export function MaterialsEntryFields({
  rows, originals, attributes, issues, disabled, onChange,
}: {
  rows: VariantEdits[]
  originals?: MaterialsVariant[]
  attributes: MaterialsAttributes | null
  issues: MaterialsIssue[]
  disabled: boolean
  onChange: (rows: VariantEdits[]) => void
}) {
  const uid = useId()
  const [selected, setSelected] = useState(rows[0]?.row_number ?? 1)
  const row = rows.find((item) => item.row_number === selected) ?? rows[0]
  if (!row) return null

  const original = originals?.find((item) => item.row_number === row.row_number)
  const issuesByRow = new Set(issues.map((issue) => issue.row_number))
  function displayRow(item: VariantEdits) {
    const color = item.color_name?.trim() || item.color_code?.trim() || "颜色未填"
    return originals ? `Excel 第 ${item.row_number} 行 · ${color}` : `颜色 ${item.row_number} · ${color}`
  }

  function change(field: MaterialsField, value: string) {
    onChange(rows.map((item) => item === row ? { ...item, [field]: value === "" ? null : value } : item))
  }

  function add() {
    const row_number = rows.length + 1
    onChange([...rows, { row_number }])
    setSelected(row_number)
  }

  function remove() {
    onChange(rows.filter((item) => item !== row).map((item, index) => ({ ...item, row_number: index + 1 })))
    setSelected(Math.min(row.row_number, rows.length - 1))
  }

  return (
    <div className="min-w-0 space-y-3">
      {issues.length > 0 && (
        <div className="border-danger/40 rounded-lg border p-3" role="alert">
          <p className="text-danger text-sm font-medium">有 {issues.length} 处资料需要修正</p>
          <p className="text-muted-foreground mt-1 text-xs">可在网页修改；需要新材质时，请先在商品中台「辅助属性管理」登记，再刷新选项并校验。</p>
          <ul className="mt-1 max-h-40 list-disc space-y-1 overflow-y-auto pl-4 text-sm">
            {issues.map((issue, index) => (
              <li key={`${issue.row_number}-${issue.field}-${index}`} className="[overflow-wrap:anywhere]">
                {rows.some((item) => item.row_number === issue.row_number)
                  ? <button className="text-left underline underline-offset-2" type="button" disabled={disabled}
                      onClick={() => setSelected(issue.row_number)}>{originals ? "Excel 第" : "颜色"} {issue.row_number}{originals && " 行"} · {materialsFieldLabel(issue.field)}</button>
                  : <span>{materialsFieldLabel(issue.field)}</span>}
                ：{issue.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 basis-40 space-y-1 text-sm font-medium" htmlFor={`${uid}-row`}>
          <span className="block">颜色明细（共 {rows.length} 行）</span>
          <select id={`${uid}-row`} value={row.row_number} disabled={disabled} onChange={(event) => setSelected(Number(event.target.value))}
            className={`${fieldClass} min-h-11`}>
            {rows.map((item) => <option key={item.row_number} value={item.row_number}>{displayRow(item)}{issuesByRow.has(item.row_number) ? " · 待修正" : ""}</option>)}
          </select>
        </label>
        {!originals && <>
          <Button type="button" variant="outline" disabled={disabled || rows.length >= MATERIALS_MAX_ROWS} onClick={add}><Plus aria-hidden="true" className="size-4" />添加颜色</Button>
          {rows.length > 1 && <Button type="button" variant="ghost" disabled={disabled} onClick={remove}><X aria-hidden="true" className="size-4" />删除当前颜色</Button>}
        </>}
      </div>
      {original && (
        <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">原表商品货号：{original.sku ?? "—"} · 工厂货号：{original.factory_no ?? "—"}</p>
      )}
      {MATERIALS_FIELD_GROUPS.map((group) => {
        const groupIssues = issues.filter((issue) =>
          issue.row_number === row.row_number && group.fields.some((field) => field.key === issue.field))
        return (
          <details key={`${row.row_number}-${group.title}`} open={group.title === "基础信息" || group.title === "材质信息" || groupIssues.length > 0}
            className="border-border bg-background min-w-0 rounded-lg border">
            <summary className="cursor-pointer rounded-lg px-3 py-2.5 text-sm font-medium">
              {group.title}{groupIssues.length > 0 && <span className="text-danger ml-2 text-xs">{groupIssues.length} 处待修正</span>}
            </summary>
            <fieldset disabled={disabled} className="border-border grid min-w-0 gap-3 border-t p-3 sm:grid-cols-2" aria-label={group.title}>
              {group.fields.map((field) => {
                const { key, label } = field
                const kind = "kind" in field ? field.kind : undefined
                const inputId = `${uid}-${key}`
                const helpId = `${inputId}-help`
                const issue = groupIssues.find((problem) => problem.field === key)
                const value = row[key] ?? ""
                const dictionary = attributes?.fields[key]
                const usesDictionary = kind === "attribute" || Boolean(dictionary)
                const options = dictionary?.options ?? []
                const unmatched = Boolean(usesDictionary && value && !options.some((option) => option.value === value))
                const feedback = issue?.message ?? (usesDictionary && !attributes ? "选项暂不可用。"
                  : unmatched ? "原值与选项写法不同。可选已有值，或校验后按结果处理。" : null)
                return (
                  <div key={key} className={`min-w-0 space-y-1 ${kind === "memo" ? "sm:col-span-2" : ""}`}>
                    <label className="block text-xs font-medium" htmlFor={inputId}>{label}</label>
                    {usesDictionary ? (
                      <select id={inputId} value={value} onChange={(event) => change(key, event.target.value)}
                        disabled={!attributes || (!dictionary && !value)} aria-invalid={Boolean(issue || (attributes && unmatched))}
                        aria-describedby={feedback ? helpId : undefined} className={`${fieldClass} min-h-11`} >
                        <option value="" disabled={Boolean(original?.[key])}>未填写</option>
                        {unmatched && <option value={value} disabled>{attributes ? `原值：${value}` : value}</option>}
                        {options.map((option) => <option value={option.value} key={option.id}>{option.value}</option>)}
                      </select>
                    ) : kind === "memo" ? (
                      <textarea id={inputId} value={value} onChange={(event) => change(key, event.target.value)}
                        aria-invalid={Boolean(issue)} aria-describedby={feedback ? helpId : undefined}
                        rows={2} maxLength={MATERIALS_MAX_FIELD} className={`${fieldClass} resize-y`} />
                    ) : (
                      <Input id={inputId} value={value} onChange={(event) => change(key, event.target.value)}
                        aria-invalid={Boolean(issue)} aria-describedby={feedback ? helpId : undefined} autoComplete="off"
                        maxLength={key === "color_code" ? 32 : MATERIALS_MAX_FIELD}
                        inputMode={kind === "amount" ? "decimal" : undefined} className="min-h-11" />
                    )}
                    {feedback && <p id={helpId} className={`text-xs [overflow-wrap:anywhere] ${issue || (attributes && unmatched) ? "text-danger" : "text-muted-foreground"}`}>{feedback}</p>}
                  </div>
                )
              })}
            </fieldset>
          </details>
        )
      })}
    </div>
  )
}
