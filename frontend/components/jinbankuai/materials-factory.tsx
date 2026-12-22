"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { currentFactoryLabel, MATERIALS_MAX_REMARK, type MaterialsItem } from "@/lib/jinbankuai/materials-collection"
import type { SupplierOption } from "@/lib/jinbankuai/suppliers"
import { SupplierPicker } from "./supplier-picker"

export function MaterialsFactory({ detail, disabled, hasWorkbook, onSave }: {
  detail: MaterialsItem
  disabled: boolean
  hasWorkbook: boolean
  onSave: (supplier: SupplierOption, reason: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [supplier, setSupplier] = useState<SupplierOption | null>(null)
  const [reason, setReason] = useState("")
  const [confirm, setConfirm] = useState(false)
  const old = detail.factory_supplier
  const same = supplier && supplier.name === detail.factory && (!old ||
    (supplier.id === old.id && supplier.factory_code === old.factory_code))
  const ready = supplier && !same && reason.trim() && !disabled
  function close() {
    setOpen(false)
    setConfirm(false)
    setSupplier(null)
    setReason("")
  }
  return (
    <>
      <Button type="button" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>更换工厂</Button>
      <ConfirmationDialog open={open} title={confirm ? "确认更换工厂" : "更换工厂"} onClose={close}>
        <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
          <p>本款 {detail.style_no ?? detail.factory_no ?? detail.permanent_style_id} · 原工厂 <strong>{currentFactoryLabel(detail)}</strong></p>
          {confirm && supplier ? (
            <>
              <p>新工厂 <strong>{supplier.name}{supplier.factory_code && ` · ${supplier.factory_code}`}</strong></p>
              <p className="whitespace-pre-wrap">变更原因 {reason.trim()}</p>
            </>
          ) : (
            <>
              <SupplierPicker label="新工厂" value={supplier} onChange={setSupplier} disabled={disabled} />
              {same && <p className="text-danger" role="alert">新旧工厂相同，请选择其他工厂。</p>}
              <label className="block font-medium">变更原因（必填）
                <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={MATERIALS_MAX_REMARK}
                  disabled={disabled} required rows={3} className="border-input bg-background mt-1.5 block w-full resize-y rounded-md border p-3 font-normal" />
              </label>
            </>
          )}
          <p className="text-muted-foreground text-xs leading-relaxed">
            仅更换本款工厂。工厂货号、原提报、资料收集进度和审批状态保持不变，中台和已有采购单不会同步变更。
            {hasWorkbook && "已导入的工作簿需要重新预览。"}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => confirm ? setConfirm(false) : close()}>{confirm ? "返回修改" : "取消"}</Button>
            <Button type="button" disabled={!ready} onClick={() => {
              if (!supplier || !ready) return
              if (!confirm) { setConfirm(true); return }
              onSave(supplier, reason.trim())
              close()
            }}>{confirm ? "确认更换" : "核对变更"}</Button>
          </div>
        </div>
      </ConfirmationDialog>
    </>
  )
}
