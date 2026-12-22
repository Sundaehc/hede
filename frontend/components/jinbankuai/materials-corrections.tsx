"use client"

import { useCallback, useState } from "react"
import { Button } from "@/components/ui/button"
import { listMaterialsCorrections } from "@/lib/jinbankuai/api"
import type { MaterialsVersion } from "@/lib/jinbankuai/materials-collection"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { MaterialsFields, MaterialsVariants, MaterialsWorkbook } from "./materials-workbook"

export function MaterialsCorrections({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="border-border rounded-lg border p-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium">更正记录</summary>
      {open && <CorrectionList id={id} />}
    </details>
  )
}

function CorrectionList({ id }: { id: string }) {
  const [page, setPage] = useState(1)
  const load = useCallback((signal: AbortSignal) => listMaterialsCorrections(id, page, signal), [id, page])
  const { result, refresh } = useReadResult(load)
  if (result.status === "loading") return <p className="text-muted-foreground mt-2 text-sm" role="status">正在读取更正记录…</p>
  if (result.status === "error") return (
    <div className="mt-2 space-y-2 text-sm" role="alert">
      <p className="text-danger">{result.message}</p>
      <Button variant="outline" onClick={refresh}>重新读取</Button>
    </div>
  )
  const { items, total, page_size } = result.data
  return (
    <div className="mt-2 space-y-3 text-sm">
      {!items.length && <p className="text-muted-foreground">暂无更正记录。</p>}
      {items.map((entry) => (
        <details key={entry.request_id} className="border-border min-w-0 rounded-md border p-3">
          <summary className="cursor-pointer [overflow-wrap:anywhere]">{entry.event_type === "materials_factory_changed" ? "变更工厂" : "更正资料"} · {entry.actor.name || entry.actor.id} · {showRecordTime(entry.occurred_at)}</summary>
          <p className="my-2 whitespace-pre-wrap [overflow-wrap:anywhere]">更正原因 {entry.reason}</p>
          <div className="grid min-w-0 gap-4 lg:grid-cols-2">
            <Version title="更正前" value={entry.before} />
            <Version title="更正后" value={entry.after} />
          </div>
        </details>
      ))}
      {(page > 1 || total > page_size) && <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
        <Button variant="outline" disabled={page * page_size >= total} onClick={() => setPage(page + 1)}>下一页</Button>
      </div>}
    </div>
  )
}

function Version({ title, value }: { title: string; value: MaterialsVersion }) {
  const variants = value.collection?.variants
  const legacyFields: [string, string | number][] = []
  for (const [key, label] of [["material", "材质"], ["cost", "含包单价"], ["factory", "工厂"], ["factory_code", "工厂代码"], ["factory_no", "工厂货号"]]) {
    const field = value.fields?.[key]
    if (typeof field === "string" || typeof field === "number") legacyFields.push([label, field])
    else if (key === "factory" && field === null) legacyFields.push([label, "未设置"])
  }
  return (
    <div className="min-w-0 space-y-2">
      <h4 className="font-medium">{title}</h4>
      <MaterialsFields fields={[["正式货号", value.style_no], ...legacyFields]} />
      {value.upload ? <MaterialsWorkbook workbook={value.upload} variants={variants} />
        : variants?.length ? <MaterialsVariants variants={variants} /> : null}
      {value.collection?.remark && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">备注 {value.collection.remark}</p>}
    </div>
  )
}
