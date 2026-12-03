"use client"

import { useEffect, useState } from "react"
import {
  AlertCircle,
  Info,
  LoaderCircle,
  Save,
  SlidersHorizontal,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { getReplenishmentRule, saveReplenishmentRule } from "@/lib/api"
import type { ReplenishmentRuleResponse } from "@/lib/stock-replenishment"

export function ReplenishmentRuleDialog({
  brand,
  brandLabel,
  supplier,
  onClose,
  onSaved,
}: {
  brand: string
  brandLabel: string
  supplier: string
  onClose: () => void
  onSaved: () => void
}) {
  const [result, setResult] = useState<ReplenishmentRuleResponse | null>(null)
  const [lead, setLead] = useState("")
  const [minimum, setMinimum] = useState("")
  const [cover, setCover] = useState("14")
  const [ratios, setRatios] = useState<Record<string, Record<string, string>>>(
    {}
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getReplenishmentRule(brand, supplier, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return
        setResult(response)
        setLead(response.rule ? String(response.rule.lead_days) : "")
        setMinimum(response.rule ? String(response.rule.min_order_qty) : "")
        setCover(String(response.rule?.cover_days ?? 14))
        setRatios(
          Object.fromEntries(
            Object.entries(response.groups).map(([group, sizes]) => [
              group,
              Object.fromEntries(
                sizes.map(({ name }) => [
                  name,
                  String(response.rule?.size_ratios[group]?.[name] ?? ""),
                ])
              ),
            ])
          )
        )
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error ? cause.message : "规则读取失败，请重试"
          )
      })
    return () => controller.abort()
  }, [brand, supplier, retry])

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden rounded-2xl bg-card p-0 text-card-foreground shadow-xl sm:max-w-[44rem]">
        <DialogHeader className="shrink-0 flex-row items-start gap-3 border-b bg-muted/25 px-4 py-5 sm:px-6 sm:py-6">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-foreground">
            <SlidersHorizontal className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-lg leading-6">
              供应商补货规则
            </DialogTitle>
            <DialogDescription className="text-xs leading-5 sm:text-sm">
              <span className="font-medium wrap-anywhere text-foreground">
                {brandLabel} · {supplier}
              </span>
              <span className="block">保存后对所有有查看权限的账户生效。</span>
            </DialogDescription>
          </div>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={async (event) => {
            event.preventDefault()
            if (saving || !result) return
            const values: Record<string, Record<string, number>> = {}
            for (const [group, sizes] of Object.entries(ratios)) {
              if (!Object.values(sizes).some((value) => value !== "")) continue
              const weights = Object.fromEntries(
                Object.entries(sizes).map(([name, value]) => [
                  name,
                  Number(value || 0),
                ])
              )
              if (!Object.values(weights).some((value) => value > 0)) {
                setError(`尺码组“${group}”至少填写一个大于 0 的配比`)
                return
              }
              values[group] = weights
            }
            setSaving(true)
            setError(null)
            try {
              await saveReplenishmentRule({
                brand,
                supplier,
                lead_days: Number(lead),
                min_order_qty: Number(minimum),
                cover_days: Number(cover),
                size_ratios: values,
                version: result.rule?.version ?? 0,
              })
              onSaved()
            } catch (cause) {
              setError(
                cause instanceof Error ? cause.message : "规则保存失败，请重试"
              )
            } finally {
              setSaving(false)
            }
          }}
        >
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5">
            {!result && !error && (
              <p
                role="status"
                className="flex min-h-28 items-center justify-center gap-2 text-sm text-muted-foreground"
              >
                <LoaderCircle
                  className="size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                正在读取供应商规则…
              </p>
            )}
            {result && (
              <>
                <section
                  aria-labelledby="replenishment-parameters"
                  className="space-y-3"
                >
                  <h3
                    id="replenishment-parameters"
                    className="text-sm font-semibold"
                  >
                    采购与备货参数
                  </h3>
                  <div className="grid gap-3 sm:grid-cols-3 sm:gap-4">
                    <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium sm:text-sm">
                      <span>供应商交期（天）</span>
                      <Input
                        aria-label="供应商交期"
                        type="number"
                        min={0}
                        max={365}
                        step={1}
                        required
                        value={lead}
                        disabled={saving}
                        className="h-10 tabular-nums"
                        onChange={(event) => setLead(event.target.value)}
                      />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium sm:text-sm">
                      <span>供应商合计起订量（双）</span>
                      <Input
                        aria-label="供应商合计起订量"
                        type="number"
                        min={1}
                        max={1000000}
                        step={1}
                        required
                        value={minimum}
                        disabled={saving}
                        className="h-10 tabular-nums"
                        onChange={(event) => setMinimum(event.target.value)}
                      />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium sm:text-sm">
                      <span>到货后备货（天）</span>
                      <Input
                        aria-label="到货后备货天数"
                        type="number"
                        min={1}
                        max={365}
                        step={1}
                        required
                        value={cover}
                        disabled={saving}
                        className="h-10 tabular-nums"
                        onChange={(event) => setCover(event.target.value)}
                      />
                    </label>
                  </div>
                  <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs leading-5 text-muted-foreground">
                    <Info
                      className="mt-0.5 size-4 shrink-0"
                      aria-hidden="true"
                    />
                    <p>
                      起订量按当前品牌下该供应商的所有商品合计。未达起订量时只提示差额。
                    </p>
                  </div>
                </section>
                <section
                  aria-labelledby="replenishment-size-ratios"
                  className="space-y-3 border-t pt-4 sm:pt-5"
                >
                  <div>
                    <h3
                      id="replenishment-size-ratios"
                      className="text-sm font-semibold"
                    >
                      尺码需求配比
                    </h3>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      例如 1 : 2 : 3 : 2。填写配比后，留空尺码按 0
                      处理，整个尺码组留空时不生成分码建议。配比用于估算需求，不强制按整包下单。
                    </p>
                  </div>
                  {Object.entries(result.groups).map(([group, sizes]) => (
                    <fieldset
                      key={group}
                      disabled={saving}
                      className="min-w-0 rounded-xl border bg-muted/25 px-3 pt-1.5 pb-3.5 sm:px-4"
                    >
                      <legend className="max-w-full px-1.5 text-xs font-semibold wrap-anywhere sm:text-sm">
                        {group || "未关联尺码组"}
                      </legend>
                      {sizes.length ? (
                        <div className="grid grid-cols-3 gap-x-2.5 gap-y-3 sm:grid-cols-5 sm:gap-x-3">
                          {sizes.map(({ name }) => (
                            <label
                              key={name}
                              className="flex min-w-0 flex-col gap-1 text-xs"
                            >
                              <span className="text-center font-medium tabular-nums">
                                {name}
                              </span>
                              <Input
                                aria-label={`${group} ${name} 配比`}
                                type="number"
                                min={0}
                                max={10000}
                                step={1}
                                placeholder="0"
                                className="h-9 px-1.5 text-center tabular-nums"
                                value={ratios[group]?.[name] ?? ""}
                                onChange={(event) =>
                                  setRatios((current) => ({
                                    ...current,
                                    [group]: {
                                      ...current[group],
                                      [name]: event.target.value,
                                    },
                                  }))
                                }
                              />
                            </label>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-amber-700 dark:text-amber-300">
                          请先在商品档案和尺码组管理中完善尺码。
                        </p>
                      )}
                    </fieldset>
                  ))}
                </section>
              </>
            )}
          </div>
          {error && (
            <p
              role="alert"
              className="mx-4 mb-3 flex max-h-24 shrink-0 items-start gap-2 overflow-auto rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-sm wrap-anywhere text-destructive sm:mx-6"
            >
              <AlertCircle
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              {error}
            </p>
          )}
          <DialogFooter className="shrink-0 border-t px-4 py-3 sm:px-6">
            <Button
              type="button"
              size="lg"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              取消
            </Button>
            {!result && error ? (
              <Button
                type="button"
                size="lg"
                onClick={() => {
                  setError(null)
                  setRetry((value) => value + 1)
                }}
              >
                重新加载
              </Button>
            ) : (
              <Button type="submit" size="lg" disabled={!result || saving}>
                {saving ? (
                  <LoaderCircle
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Save aria-hidden="true" />
                )}
                {saving ? "保存中…" : "保存规则"}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
