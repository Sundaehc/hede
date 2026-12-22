"use client"

import { useRef, useState } from "react"
import { Badge } from "@/components/jinbankuai/ui/badge"
import { Button } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { ApiError, cancelPickingOperationsMark, getBuyerSource, getCurrentUser, savePickingOperationsMark } from "@/lib/jinbankuai/api"
import { hasCurrentPickingDecision, samePickingDecisionTime } from "@/lib/jinbankuai/buyer-picking"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import type { BuyerSourceDetail, PickingOperationsKind, PickingOperationsMark, PickingOperationsSummary } from "@/lib/jinbankuai/types"

const labels = { demand: "需求", exclusive: "专供" } satisfies Record<PickingOperationsKind, string>
const kinds = ["demand", "exclusive"] as const

type MarkInput = { kind: PickingOperationsKind; remark: string | null; platform: string | null }

type MarkChange = MarkInput | { cancel: true; cancelledAt?: string }

function markLabel(mark: PickingOperationsSummary) {
  return `${mark.platform ?? ""}${labels[mark.kind]}`
}

export function PickingOperationTags({ marks, previewMark }: {
  marks?: PickingOperationsSummary[] | null
  previewMark?: PickingOperationsMark
}) {
  if (!marks?.length && !previewMark) return null
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="运营标记">
      {marks?.map((mark, index) => (
        <li key={index} className="min-w-0 max-w-full">
          <Badge variant="outline" className={`max-w-full whitespace-normal wrap-anywhere ${
            mark.kind === "exclusive" ? "border-warning/50 bg-warning/10 text-warning-text" : "border-success/40 bg-success/10 text-success-text"
          }`}>
            {markLabel(mark)}{mark.actor_name ? ` · ${mark.actor_name}` : ""}
          </Badge>
        </li>
      ))}
      {previewMark && <li className="text-muted-foreground text-xs wrap-anywhere">
        本机预览 · {markLabel(previewMark)} · {previewMark.actor_name}
      </li>}
    </ul>
  )
}

export function PickingOperations({ source, preview, canMark, actorOpenId, previewMark, onPreview, onSaved }: {
  source: BuyerSourceDetail
  preview: boolean
  canMark: boolean
  actorOpenId?: string
  previewMark?: PickingOperationsMark
  onPreview?: (input: MarkInput | null) => void
  onSaved: () => void
}) {
  const records = source.operations_marks
  const ownMark = preview ? previewMark : records?.find((mark) => mark.actor_open_id === actorOpenId)
  const [kind, setKind] = useState<PickingOperationsKind | null>(ownMark?.kind ?? null)
  const [remark, setRemark] = useState(ownMark?.remark ?? "")
  const [platform, setPlatform] = useState(source.own_platform ?? ownMark?.platform ?? null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, setPending] = useState<MarkChange | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const busy = useRef(false)
  const normalizedRemark = remark.trim() || null
  const needsPlatform = Boolean(source.platform_options?.length && !platform)
  const alreadyConfirmed = ownMark?.kind === kind && ownMark.remark === normalizedRemark &&
    (ownMark.platform ?? null) === platform
  const blocked = !source.active
    ? "该来源已失效"
    : hasCurrentPickingDecision(source)
      ? "本版本已同意选款，运营标记已锁定"
      : !preview && !records
        ? "暂时无法读取运营标记，请刷新"
        : null
  const editable = canMark && !blocked && !pending && !saving && Boolean(actorOpenId)

  async function verify(input: MarkChange) {
    const latest = await getBuyerSource(source.source_record_uuid)
    if (latest.source_record_uuid !== source.source_record_uuid || latest.source_key !== source.source_key || latest.source_revision !== source.source_revision) {
      throw new Error("来源版本已变化，请刷新后核对当前记录")
    }
    if (!latest.operations_marks) throw new Error("未返回运营标记，请刷新后核对")
    const savedMark = latest.operations_marks.find((mark) => mark.actor_open_id === actorOpenId)
    if ("cancel" in input) {
      if (savedMark || !latest.own_mark_cancelled_at ||
          (input.cancelledAt && !samePickingDecisionTime(input.cancelledAt, latest.own_mark_cancelled_at))) {
        throw new Error("还未核对到本次取消，请继续回读")
      }
    } else if (savedMark?.kind !== input.kind || savedMark.remark !== input.remark || !savedMark.confirmed_at ||
               (input.platform && savedMark.platform !== input.platform)) {
      throw new Error("还未核对到本次标记，请继续回读")
    }
    setPending(null)
    onSaved()
  }

  async function confirm(input: MarkChange) {
    if (busy.current || !editable || !actorOpenId) return
    setCancelOpen(false)
    if (preview) {
      if ("cancel" in input) {
        onPreview?.(null)
        setKind(null)
        setRemark("")
      } else onPreview?.(input)
      return
    }
    busy.current = true
    setSaving(true)
    setMessage(null)
    let sent = false
    let responded = false
    let change = input
    try {
      const current = await getCurrentUser()
      if (current.open_id !== actorOpenId || current.picking_role !== "operations") {
        throw new Error("账号或运营权限已变化，请刷新后核对")
      }
      const context = { expected_actor_open_id: actorOpenId, expected_revision: source.source_revision }
      if ("cancel" in input) {
        if (!ownMark?.confirmed_at) throw new Error("无法核对原标记，请刷新后重试")
        sent = true
        const receipt = await cancelPickingOperationsMark(source.source_record_uuid, {
          ...context,
          expected_confirmed_at: ownMark.confirmed_at,
        })
        if (!receipt.cancelled || !receipt.cancelled_at || receipt.source_record_uuid !== source.source_record_uuid ||
            receipt.source_revision !== source.source_revision) throw new Error("未返回本次取消回执")
        change = { cancel: true, cancelledAt: receipt.cancelled_at }
      } else {
        sent = true
        await savePickingOperationsMark(source.source_record_uuid, {
          ...input,
          ...context,
          expected_confirmed_at: ownMark?.confirmed_at ?? null,
          expected_cancelled_at: source.own_mark_cancelled_at ?? null,
        })
      }
      responded = true
      await verify(change)
    } catch (error) {
      const rejected = error instanceof ApiError && [400, 401, 403, 404, 409, 422, 429].includes(error.status)
      if (sent && (responded || !rejected)) {
        setPending(change)
        setMessage("cancel" in change ? "取消结果待核对，请回读确认" : "保存结果待核对，请回读确认")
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
          if (editable && kind !== null && !needsPlatform && !alreadyConfirmed) void confirm({ kind, remark: normalizedRemark, platform })
        }}>
          <fieldset disabled={!editable} className="space-y-3 disabled:opacity-60">
            <legend className="sr-only">标记类型</legend>
            {source.own_platform ? (
              <p className="text-muted-foreground text-sm">平台 <span className="text-foreground font-medium">{source.own_platform}</span></p>
            ) : source.platform_options?.length ? (
              <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
                平台
                <select required value={platform ?? ""} onChange={(event) => setPlatform(event.target.value || null)}
                  className="border-border bg-card focus-visible:ring-ring min-h-11 min-w-0 flex-1 rounded-lg border px-2 py-1 focus-visible:ring-2 sm:min-h-9">
                  <option value="" disabled>请选择所属平台（必选）</option>
                  {source.platform_options.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
              </label>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {kinds.map((value) => (
                <Button key={value} variant={kind === value ? "default" : "outline"}
                  className="min-h-11 min-w-20 sm:min-h-9" aria-pressed={kind === value}
                  onClick={() => {
                    if (kind === value && ownMark?.kind === value) setCancelOpen(true)
                    else setKind(kind === value ? ownMark?.kind ?? null : value)
                  }}>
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
            <Button type="submit" className="min-h-11 sm:min-h-9" disabled={!editable || kind === null || needsPlatform || alreadyConfirmed}>
              {saving ? "正在核对…" : "确认标记"}
            </Button>
            {ownMark && !blocked && !pending && (
              <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={!editable} onClick={() => setCancelOpen(true)}>
                取消{labels[ownMark.kind]}
              </Button>
            )}
            {pending && <Button variant="outline" disabled={saving} onClick={() => void reconcile()}>
              {"cancel" in pending ? "核对取消结果" : "核对保存结果"}
            </Button>}
            {(blocked || preview) && <p className="text-muted-foreground text-xs">{blocked ?? "本机预览，刷新后清除"}</p>}
          </div>
          {message && <p role="alert" className="text-danger text-sm">{message}</p>}
        </form>
      )}
      {canMark && ownMark && cancelOpen && (
        <ConfirmationDialog open title={`取消${markLabel(ownMark)}`} onClose={() => setCancelOpen(false)}>
          <p className="text-sm">确认取消你对这款的{markLabel(ownMark)}吗？其他人的标记会保留。</p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setCancelOpen(false)}>保留标记</Button>
            <Button disabled={!editable} onClick={() => void confirm({ cancel: true })}>确认取消</Button>
          </div>
        </ConfirmationDialog>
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
        <Badge variant="secondary">{markLabel(mark)}</Badge>
        {mark.actor_name && <span className="font-medium break-all">{mark.actor_name}</span>}
        {preview && <span className="text-muted-foreground text-xs">本机预览</span>}
      </div>
      <p className="text-muted-foreground break-all text-xs">确认人 ID <span className="font-mono">{mark.actor_open_id}</span></p>
      {mark.confirmed_at && <p className="text-muted-foreground text-xs">{showRecordTime(mark.confirmed_at)}</p>}
      <p className="break-words whitespace-pre-wrap">{mark.remark ?? "无备注"}</p>
    </div>
  )
}
