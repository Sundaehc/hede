"use client"

import { ZoomableImage } from "@/components/jinbankuai/ui/zoomable-image"

import Link from "next/link"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { ImageOff, RefreshCw } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import {
  ApiError,
  getPricingProduct,
  getPricingRequestResult,
  submitPricing,
} from "@/lib/jinbankuai/api"
import { show } from "@/lib/jinbankuai/fields"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import {
  normalizePricingAmount,
  pricingUnavailableReason,
  PRICING_PENDING_CHANGED,
  readPendingPricing,
  removePendingPricing,
  savePendingPricing,
  type PendingPricing,
  type PricingResult,
} from "@/lib/jinbankuai/pricing"
import { displayStyleNo, showRecordTime } from "@/lib/jinbankuai/style-detail"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { registerWorkspaceNavigationGuard } from "@/lib/jinbankuai/workspace-history-guard"

export function PricingEditor({
  reference,
  onBusyChange,
  onUpdated,
  closeButton,
}: {
  reference: string
  onBusyChange: (value: boolean) => void
  onUpdated?: () => void
  closeButton: ReactNode
}) {
  const load = useCallback(
    (signal: AbortSignal) => getPricingProduct(reference, { signal }),
    [reference],
  )
  const { result, refresh } = useReadResult(load)
  const { state: session, recheck } = useAuthSession()
  const [amount, setAmount] = useState("")
  const [evidence, setEvidence] = useState("")
  const [correctionRevision, setCorrectionRevision] = useState<number | null>(null)
  const [correctionReason, setCorrectionReason] = useState("")
  const [confirmation, setConfirmation] = useState(false)
  const [leave, setLeave] = useState<{ proceed: () => void } | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingPricing | null>(null)
  const [pendingReady, setPendingReady] = useState(false)
  const [saved, setSaved] = useState<{
    result: PricingResult
    price: string
  } | null>(null)
  const [failedImage, setFailedImage] = useState(false)
  const product = result.status === "success" ? result.data : null
  const pricing = product?.workflow.nodes.find((node) => node.node === "定价")
  const archive = product?.workflow.nodes.find((node) => node.node === "建档")
  const permanentId = product?.style.permanent_style_id
  const price = normalizePricingAmount(amount)
  const correcting = correctionRevision !== null
  const reason = product ? pricingUnavailableReason(product, correcting) : null
  const readyToPrice =
    !!product && !reason && !pending && pendingReady && !storageError && !saved &&
    (!correcting || pricing?.revision === correctionRevision)
  const existingPrice =
    typeof pricing?.data?.price === "string" ? pricing.data.price : null
  const existingEvidence =
    typeof pricing?.data?.evidence === "string" ? pricing.data.evidence : null

  useEffect(() => registerWorkspaceNavigationGuard((proceed) => {
    if (inFlight.current) return
    if (!saved && !pending && (amount || evidence || correctionReason)) setLeave({ proceed })
    else proceed()
  }), [amount, evidence, correctionReason, pending, saved])

  useEffect(() => {
    function read() {
      try {
        const request = readPendingPricing().find(
          (entry) =>
            entry.permanentId === permanentId ||
            entry.permanentId === reference ||
            entry.styleNo === reference,
        )
        setPending(request ?? null)
        setStorageError(null)
      } catch (cause) {
        setStorageError(
          cause instanceof Error ? cause.message : "无法读取待核对请求。",
        )
      }
      setPendingReady(true)
    }
    read()
    window.addEventListener(PRICING_PENDING_CHANGED, read)
    return () => window.removeEventListener(PRICING_PENDING_CHANGED, read)
  }, [permanentId, reference])

  function begin() {
    inFlight.current = true
    setBusy(true)
    onBusyChange(true)
    setError(null)
  }
  function end() {
    inFlight.current = false
    setBusy(false)
    onBusyChange(false)
  }
  function clearForm() {
    setCorrectionRevision(null)
    setCorrectionReason("")
    setAmount("")
    setEvidence("")
    setConfirmation(false)
  }
  function startCorrection() {
    if (!pricing?.can_correct || pricing.revision == null) return
    setSaved(null)
    setError(null)
    setAmount(existingPrice ?? "")
    setEvidence(existingEvidence ?? "")
    setCorrectionRevision(pricing.revision)
  }
  async function success(record: PricingResult, request: PendingPricing) {
    const expected = request.body
    if (record.revision !== expected.expected_revision + 1 || record.evidence !== expected.payload.evidence ||
        record.correction_reason !== expected.payload.correction_reason ||
        ((record.price !== undefined || expected.payload.correction_reason) &&
          normalizePricingAmount(record.price ?? "") !== expected.payload.price)) {
      throw new Error("定价结果与原请求不一致，请继续核对。")
    }
    const latest = await getPricingProduct(request.permanentId, { signal: AbortSignal.timeout(15000) })
    const savedNode = latest.workflow.nodes.find((node) => node.node === "定价")
    if (savedNode?.status !== "passed" || savedNode.revision == null || savedNode.revision < record.revision ||
        (savedNode.revision === record.revision && normalizePricingAmount(String(savedNode.data?.price ?? "")) !== expected.payload.price)) {
      throw new Error("定价已记录，当前价格仍待核对。")
    }
    setSaved({ result: record, price: request.body.payload.price })
    removePendingPricing(request.body.request_id)
    clearForm()
    refresh()
    onUpdated?.()
  }

  async function verifyResult() {
    if (!pending || inFlight.current) return
    begin()
    try {
      const record = await getPricingRequestResult(
        pending.permanentId,
        pending.body.request_id,
        { signal: AbortSignal.timeout(15000) },
      )
      await success(record, pending)
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 404
          ? "暂未查到已保存的定价，请稍后按原请求继续核对。"
          : cause instanceof Error
            ? cause.message
            : "回读失败，请重新核对。",
      )
    } finally {
      end()
    }
  }

  async function save() {
    if (
      !readyToPrice ||
      !permanentId ||
      !price ||
      !pricing ||
      pricing.revision == null ||
      !evidence.trim() ||
      (correcting && !correctionReason.trim()) ||
      evidence.trim().length > 2000 ||
      inFlight.current
    )
      return
    begin()
    let sent: PendingPricing | null = null
    let recorded = false
    try {
      const user = await recheck()
      if (
        !user ||
        session.status !== "authenticated" ||
        session.user.open_id !== user.open_id
      ) {
        setError("请确认当前飞书登录账号后再提交。")
        setConfirmation(false)
        return
      }
      const latest = await getPricingProduct(permanentId, {
        signal: AbortSignal.timeout(15000),
      })
      const latestNode = latest.workflow.nodes.find(
        (node) => node.node === "定价",
      )
      if (
        pricingUnavailableReason(latest, correcting) ||
        latestNode?.revision !== pricing.revision
      ) {
        setError("定价状态已变化，请读取最新记录后重新核对。")
        setConfirmation(false)
        refresh()
        onUpdated?.()
        return
      }
      const request: PendingPricing = {
        permanentId,
        styleNo: product.style.style_no,
        body: {
          request_id: newPickingRequestId(),
          expected_revision: pricing.revision,
          event_type: "price_confirmed",
          payload: { price, evidence: evidence.trim(), correction_reason: correcting ? correctionReason.trim() : undefined },
        },
      }
      savePendingPricing(request)
      sent = request
      const record = await submitPricing(permanentId, request.body, {
        signal: AbortSignal.timeout(20000),
      })
      recorded = true
      await success(record, request)
    } catch (cause) {
      const definitive =
        !recorded && cause instanceof ApiError &&
        [400, 401, 403, 404, 409, 422].includes(cause.status)
      if (sent && definitive) {
        removePendingPricing(sent.body.request_id)
        if (cause instanceof ApiError && cause.status === 409) {
          refresh()
          onUpdated?.()
        }
      }
      setError(
        sent && !definitive
          ? "定价提交结果待核对，请使用原请求回读。"
          : cause instanceof Error
            ? cause.message
            : "定价保存失败，请重新核对。",
      )
      setConfirmation(false)
    } finally {
      end()
    }
  }

  return (
    <section
      className="surface-panel min-w-0 overflow-hidden"
      aria-labelledby="pricing-product-heading"
      aria-busy={busy || result.status === "loading"}
    >
      <ConfirmationDialog open={leave !== null} title="离开定价办理？" onClose={() => setLeave(null)}>
        <p className="text-sm">离开后当前填写的价格和依据将丢失。</p>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setLeave(null)}>继续填写</Button>
          <Button onClick={() => leave?.proceed()}>离开</Button>
        </div>
      </ConfirmationDialog>
      <header className="bg-card sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-2 border-b px-[18px] py-1.5">
        <h2 id="pricing-product-heading" className="text-sm font-semibold">
          定价办理
        </h2>
        <div className="ml-auto flex gap-1">
          <Button
            variant="ghost"
            disabled={busy}
            aria-label="读取最新记录"
            title="读取最新记录"
            onClick={() => {
              setConfirmation(false)
              refresh()
            }}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
          </Button>
          {closeButton}
        </div>
      </header>
      <div className="space-y-5 p-[18px]">
        {storageError && (
          <p role="alert" className="text-danger-text text-sm">
            {storageError}
          </p>
        )}
        {error && (
          <p role="alert" className="text-danger-text text-sm">
            {error}
          </p>
        )}
        {pending && (
          <div className="border-warning/35 bg-warning/8 space-y-2 rounded-lg border p-4 text-sm">
            <p className="text-warning-text font-medium">
              该款有一笔定价提交待核对
            </p>
            <p className="text-muted-foreground text-xs break-all">
              请求号 {pending.body.request_id}
            </p>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void verifyResult()}
            >
              核对定价结果
            </Button>
          </div>
        )}
        {saved && (
          <p
            role="status"
            className="border-success/35 bg-success/8 text-success-text rounded-lg border p-3 text-sm"
          >
            {saved.result.correction_reason ? "定价已更正" : "定价已保存"}，金额 {saved.price} ·{" "}
            {showRecordTime(saved.result.occurred_at)}
          </p>
        )}
        {result.status === "loading" ? (
          <p
            role="status"
            className="text-muted-foreground py-8 text-center text-sm"
          >
            正在读取产品和定价记录…
          </p>
        ) : result.status === "error" ? (
          <p role="alert" className="text-danger-text text-sm">
            {result.message}
          </p>
        ) : (
          product && (
            <div className="min-w-0 space-y-5">
              <div className="min-w-0 space-y-4">
                <div className="flex min-w-0 items-start gap-4">
                  <div className="bg-media flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg">
                    {product.style.image && !failedImage ? (
                      <ZoomableImage
                        src={
                          product.style.image.thumbnail_url ||
                          product.style.image.url
                        }
                        alt="当前款式鞋图"
                        className="size-full object-contain"
                        onError={() => setFailedImage(true)}
                      />
                    ) : (
                      <ImageOff
                        className="text-muted-foreground size-6"
                        aria-label="暂无可用鞋图"
                      />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-mono text-base font-semibold break-all">
                      {displayStyleNo(
                        product.style.style_no,
                        product.style.is_archived,
                      )}
                    </h3>
                    <p className="text-muted-foreground mt-1 text-xs">
                      {show(product.style.brand_name)}
                    </p>
                  </div>
                </div>
                <dl className="bg-muted/65 grid min-w-0 grid-cols-2 gap-3 rounded-lg p-3 text-sm wrap-anywhere">
                  <div className="min-w-0">
                    <dt className="text-muted-foreground text-xs">工厂</dt>
                    <dd className="mt-1 break-words">
                      {show(product.style.factory)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-xs">成本</dt>
                    <dd className="tabular mt-1">{show(product.style.cost)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-xs">
                      建档通过时间
                    </dt>
                    <dd className="tabular mt-1">
                      {showRecordTime(archive?.completed_at)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-xs">定价状态</dt>
                    <dd className="mt-1">
                      {pricing?.status === "passed"
                        ? "已定价"
                        : readyToPrice
                          ? "待定价"
                          : "待核对"}
                    </dd>
                  </div>
                </dl>
                {permanentId && (
                  <p className="text-muted-foreground font-mono text-xs break-all">
                    永久身份 {permanentId}
                  </p>
                )}
              </div>
              <div className="min-w-0 border-t pt-5">
                {pricing?.status === "passed" && !correcting ? (
                  <div className="space-y-4">
                    <h3 className="text-sm font-semibold">已保存的定价</h3>
                    <p className="tabular text-3xl font-semibold break-all">
                      {existingPrice == null
                        ? "金额未返回"
                        : `¥${existingPrice}`}
                    </p>
                    <p className="text-muted-foreground text-sm break-words whitespace-pre-wrap">
                      {existingEvidence ?? "暂无定价依据"}
                    </p>
                    <dl className="grid gap-4 text-sm sm:grid-cols-2">
                      <div>
                        <dt className="text-muted-foreground text-xs">
                          定价人
                        </dt>
                        <dd className="mt-1 break-words">
                          {show(pricing.actor?.name || pricing.actor?.id)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground text-xs">
                          定价时间
                        </dt>
                        <dd className="tabular mt-1">
                          {showRecordTime(pricing.completed_at)}
                        </dd>
                      </div>
                    </dl>
                    {pricing.can_correct && !pending && pendingReady && !storageError && session.status === "authenticated" &&
                      <Button variant="outline" disabled={busy} onClick={startCorrection}>更正定价</Button>}
                    {!!product.workflow.pricing_corrections?.length && (
                      <details className="space-y-2 text-sm">
                        <summary className="cursor-pointer font-medium">定价更正记录</summary>
                        <ol className="divide-border divide-y">
                          {product.workflow.pricing_corrections.map((change) => (
                            <li key={change.request_id} className="space-y-1 py-2 [overflow-wrap:anywhere]">
                              <p>{show(change.before)} → {show(change.after)}</p>
                              <p className="text-muted-foreground text-xs">{change.actor.name || change.actor.id} · {showRecordTime(change.occurred_at)}</p>
                              <p className="whitespace-pre-wrap">{change.reason}</p>
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                  </div>
                ) : readyToPrice ? (
                  <form
                    className="space-y-4"
                    onSubmit={(event) => {
                      event.preventDefault()
                      if (!price) {
                        setError("请输入大于 0、最多两位小数的价格。")
                        return
                      }
                      if (!evidence.trim()) {
                        setError("请填写定价依据。")
                        return
                      }
                      if (correcting && !correctionReason.trim()) {
                        setError("请填写更正原因。")
                        return
                      }
                      setError(null)
                      setConfirmation(true)
                    }}
                  >
                    <div>
                      <label
                        htmlFor="pricing-amount"
                        className="mb-2 block text-sm font-medium"
                      >
                        定价金额
                      </label>
                      <div className="relative">
                        <span
                          aria-hidden="true"
                          className="text-muted-foreground pointer-events-none absolute inset-y-0 left-3 flex items-center text-lg"
                        >
                          ¥
                        </span>
                        <Input
                          id="pricing-amount"
                          className="tabular h-12 rounded-lg pl-8 text-[22px]"
                          inputMode="decimal"
                          value={amount}
                          maxLength={18}
                          placeholder="例如 399.00"
                          disabled={busy}
                          onChange={(event) => setAmount(event.target.value)}
                          aria-describedby="pricing-amount-help"
                        />
                      </div>
                      <p
                        id="pricing-amount-help"
                        className="text-muted-foreground mt-2 text-xs"
                      >
                        大于 0，最多保留两位小数
                      </p>
                    </div>
                    <div className="space-y-2 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="pricing-evidence"
                          className="block font-medium"
                        >
                          定价依据
                        </label>
                        <span className="text-muted-foreground tabular text-xs">
                          {evidence.length} / 2000
                        </span>
                      </div>
                      <textarea
                        id="pricing-evidence"
                        className="border-border bg-card focus-visible:ring-ring min-h-24 w-full rounded-lg border px-3 py-2 focus-visible:ring-2 focus-visible:outline-none"
                        value={evidence}
                        maxLength={2000}
                        disabled={busy}
                        placeholder="填写本次定价的依据"
                        onChange={(event) => setEvidence(event.target.value)}
                        required
                      />
                    </div>
                    {correcting && <label className="block space-y-2 text-sm">
                      <span className="font-medium">更正原因</span>
                      <textarea required maxLength={2000} value={correctionReason} disabled={busy}
                        onChange={(event) => setCorrectionReason(event.target.value)}
                        className="border-border bg-card focus-visible:ring-ring min-h-20 w-full rounded-lg border px-3 py-2 focus-visible:ring-2 focus-visible:outline-none" />
                    </label>}
                    <div className="bg-card -mx-[18px] -mb-[18px] flex flex-wrap items-center gap-3 border-t px-[18px] py-3">
                      <Button
                        type="submit"
                        disabled={busy || session.status !== "authenticated"}
                      >
                        {correcting ? "核对并更正" : "核对并保存"}
                      </Button>
                      {correcting && <Button type="button" variant="outline" disabled={busy} onClick={clearForm}>放弃更正</Button>}
                      {session.status === "anonymous" && (
                        <Link
                          className="text-primary text-sm underline underline-offset-4"
                          href="/login"
                        >
                          登录飞书后保存
                        </Link>
                      )}
                      {session.status === "error" && (
                        <Button
                          variant="outline"
                          onClick={() => void recheck()}
                        >
                          重试登录状态
                        </Button>
                      )}
                    </div>
                  </form>
                ) : (
                  <p role="status" className="text-muted-foreground text-sm">
                    {saved
                      ? "正在核对已保存的定价。"
                      : (reason ?? (correcting ? "定价版本已变化，请重新打开更正。" : "请先核对待提交的定价结果。"))}
                  </p>
                )}
                {correcting && !readyToPrice && !pending && <Button variant="outline" disabled={busy} onClick={clearForm}>返回定价记录</Button>}
              </div>
            </div>
          )
        )}
      </div>
      {confirmation && product && (
        <ConfirmationDialog
          open
          title={correcting ? "确认更正定价" : "确认定价"}
          busy={busy}
          onClose={() => setConfirmation(false)}
        >
          <dl className="space-y-4 text-sm">
            <div>
              <dt className="text-muted-foreground">款号</dt>
              <dd className="mt-1 font-mono break-all">
                {product.style.style_no}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">定价金额</dt>
              <dd className="tabular mt-1 text-3xl font-semibold break-all">
                ¥{price}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">定价依据</dt>
              <dd className="mt-1 break-words whitespace-pre-wrap">
                {evidence.trim()}
              </dd>
            </div>
            {correcting && <div>
              <dt className="text-muted-foreground">更正原因</dt>
              <dd className="mt-1 break-words whitespace-pre-wrap">{correctionReason.trim()}</dd>
            </div>}
          </dl>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmation(false)}
            >
              返回修改
            </Button>
            <Button disabled={busy} onClick={() => void save()}>
              {busy ? "正在保存…" : "确认保存定价"}
            </Button>
          </div>
        </ConfirmationDialog>
      )}
    </section>
  )
}
