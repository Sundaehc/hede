"use client"

import { useRef, useState } from "react"
import { Badge } from "@/components/jinbankuai/ui/badge"
import { Button } from "@/components/ui/button"
import { ApiError, getBuyerSource, getCurrentUser, savePickingOperationsMark } from "@/lib/jinbankuai/api"
import { hasCurrentPickingDecision } from "@/lib/jinbankuai/buyer-picking"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import type { BuyerSourceDetail, PickingOperationsKind, PickingOperationsMark } from "@/lib/jinbankuai/types"

const labels = { demand: "需求", exclusive: "专供" } satisfies Record<PickingOperationsKind, string>
const kinds = ["demand", "exclusive"] as const

type MarkInput = { kind: PickingOperationsKind; remark: string | null }

export function PickingOperations({ source, preview, canMark, actorOpenId, previewMark, onPreview, onSaved }: {
  source: BuyerSourceDetail
  preview: boolean
  canMark: boolean
  actorOpenId?: string
  previewMark?: PickingOperationsMark
  onPreview?: (input: MarkInput) => void
  onSaved: () => void
}) {
  const records = source.operations_marks
  const ownMark = preview ? previewMark : records?.find((mark) => mark.actor_open_id === actorOpenId)
  const [kind, setKind] = useState<PickingOperationsKind | null>(ownMark?.kind ?? null)
  const [remark, setRemark] = useState(ownMark?.remark ?? "")
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, setPending] = useState<MarkInput | null>(null)
  const busy = useRef(false)
  const normalizedRemark = remark.trim() || null
  const alreadyConfirmed = ownMark?.kind === kind && ownMark.remark === normalizedRemark
  const blocked = !source.active
    ? "该来源已失效"
    : hasCurrentPickingDecision(source)
      ? "本版本已同意选款，运营标记已锁定"
      : !preview && !records
        ? "暂时无法读取运营标记，请刷新"
        : null
  const editable = canMark && !blocked && !pending && !saving && Boolean(actorOpenId)

  async function verify(input: MarkInput) {
    const latest = await getBuyerSource(source.source_record_uuid)
    if (latest.source_key !== source.source_key || latest.source_revision !== source.source_revision) {
      throw new Error("来源版本已变化，请刷新后核对当前记录")
    }
    const savedMark = latest.operations_marks?.find((mark) => mark.actor_open_id === actorOpenId)
    if (savedMark?.kind !== input.kind || savedMark.remark !== input.remark || !savedMark.confirmed_at) {
      throw new Error("还未核对到本次标记，请继续回读")
    }
    setPending(null)
    onSaved()
  }

  async function confirm(input: MarkInput) {
    if (busy.current || !editable) return
    if (preview) {
      onPreview?.(input)
      return
    }
    busy.current = true
    setSaving(true)
    setMessage(null)
    let sent = false
    let responded = false
    try {
      const current = await getCurrentUser()
      if (current.open_id !== actorOpenId || current.picking_role !== "operations") {
        throw new Error("账号或运营权限已变化，请刷新后核对")
      }
      sent = true
      await savePickingOperationsMark(source.source_record_uuid, {
        ...input,
        expected_revision: source.source_revision,
        expected_confirmed_at: ownMark?.confirmed_at ?? null,
      })
      responded = true
      await verify(input)
    } catch (error) {
      const rejected = error instanceof ApiError && [400, 401, 403, 404, 409, 422, 429].includes(error.status)
      if (sent && (responded || !rejected)) {
        setPending(input)
        setMessage("保存结果待核对，请回读确认")
      } else {
        setMessage(error instanceof Error ? error.message : "标记提交失败")
      }
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  async function reconcile() {
    if (busy.current || !pending) return
    busy.current = true
    setSaving(true)
    setMessage(null)
    try {
      await verify(pending)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "标记回读失败，请稍后核对")
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  return (
    <section className="border-border mt-5 border-t pt-4" aria-label="运营">
      <h3 className="font-semibold">运营</h3>
      {canMark && (
        <form className="mt-3 space-y-3" onSubmit={(event) => {
          event.preventDefault()
          if (editable && kind !== null && !alreadyConfirmed) void confirm({ kind, remark: normalizedRemark })
        }}>
          <fieldset disabled={!editable} className="space-y-3 disabled:opacity-60">
            <legend className="sr-only">标记类型</legend>
            <div className="flex flex-wrap gap-2">
              {kinds.map((value) => (
                <Button key={value} variant={kind === value ? "default" : "outline"}
                  className="min-h-11 min-w-20 sm:min-h-9" aria-pressed={kind === value}
                  onClick={() => setKind(value)}>
                  {labels[value]}
                </Button>
              ))}
            </div>
            <label className="block space-y-1.5 text-sm font-medium">
              <span>备注 <span className="text-muted-foreground text-xs font-normal">（选填）</span></span>
              <textarea value={remark} rows={3} maxLength={2000}
                onChange={(event) => setRemark(event.target.value)}
                className="border-border bg-card focus-visible:ring-ring block w-full resize-y rounded-lg border px-3 py-2 text-base font-normal focus-visible:ring-2 focus-visible:outline-none sm:text-sm" />
            </label>
          </fieldset>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="submit" className="min-h-11 sm:min-h-9" disabled={!editable || kind === null || alreadyConfirmed}>
              {saving ? "正在核对…" : "确认标记"}
            </Button>
            {pending && <Button variant="outline" disabled={saving} onClick={() => void reconcile()}>核对保存结果</Button>}
            {(blocked || preview) && <p className="text-muted-foreground text-xs">{blocked ?? "本机预览，刷新后清除"}</p>}
          </div>
          {message && <p role="alert" className="text-danger text-sm">{message}</p>}
        </form>
      )}
      <div className="mt-3 space-y-2" aria-live="polite">
        {previewMark && (
          <MarkRecord mark={previewMark} preview />
        )}
        {records?.map((mark) => <MarkRecord key={mark.actor_open_id} mark={mark} />)}
        {!previewMark && !records?.length && (
          <p className="text-muted-foreground text-sm">
            {preview || records ? "无运营选择" : "暂无可查看的运营标记"}
          </p>
        )}
      </div>
    </section>
  )
}

function MarkRecord({ mark, preview }: { mark: PickingOperationsMark; preview?: boolean }) {
  return (
    <div className="border-border space-y-1.5 border-t pt-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{labels[mark.kind]}</Badge>
        {mark.actor_name && <span className="font-medium break-all">{mark.actor_name}</span>}
        {preview && <span className="text-muted-foreground text-xs">本机预览</span>}
      </div>
      <p className="text-muted-foreground break-all text-xs">确认人 ID <span className="font-mono">{mark.actor_open_id}</span></p>
      {mark.confirmed_at && <p className="text-muted-foreground text-xs">{showRecordTime(mark.confirmed_at)}</p>}
      <p className="break-words whitespace-pre-wrap">{mark.remark ?? "无备注"}</p>
    </div>
  )
}
