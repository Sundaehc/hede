import { Calculator, X } from "lucide-react"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import type { ReplenishmentItem } from "@/lib/stock-replenishment"
import { cn } from "@/lib/utils"

export function SizeTargets({ item }: { item: ReplenishmentItem }) {
  const supplierRule = item.size_details.some(
    (size) => size.target_demand != null
  )
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-xs leading-6 whitespace-nowrap tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            {[
              "尺码",
              "配比",
              supplierRule ? "目标需求" : "目标",
              "现货",
              "在途",
              "建议补",
            ].map((label) => (
              <th key={label} className="px-1 font-normal">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {item.size_details.map((size) => (
            <tr key={size.name}>
              <td className="px-1">{size.name}</td>
              <td className="px-1">
                {size.ratio}
                {supplierRule ? "" : "%"}
              </td>
              <td className="px-1">
                {size.target_demand ?? size.target_quantity ?? "—"}
              </td>
              <td
                className={cn(
                  "px-1",
                  size.at_risk &&
                    "font-semibold text-amber-700 dark:text-amber-300"
                )}
              >
                {size.available_quantity}
              </td>
              <td className="px-1">{size.purchase_in_transit}</td>
              <td
                className={cn(
                  "px-1",
                  size.suggested_quantity > 0 && "font-semibold text-primary"
                )}
              >
                {size.suggested_quantity}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ReplenishmentBasis({ item }: { item: ReplenishmentItem }) {
  if (item.blocked_reason) return <span>{item.blocked_reason}</span>

  const quantity = item.suggested_quantity
  const steps = Object.entries(item.calculation_basis ?? {})
  const reason =
    item.replenishment_reason ||
    item.pending_reasons[0] ||
    (quantity ? "按当前规则试算" : quantity === 0 ? "暂无补货缺口" : "待核对")
  const notes = item.rule_notes ?? []
  const pending = item.pending_reasons.filter((text) => !reason.includes(text))
  const showTargets = item.size_details.some(
    (size) => size.target_demand != null || size.target_quantity != null
  )
  const hasDetails =
    steps.length > 0 || notes.length > 0 || pending.length > 0 || showTargets

  return (
    <>
      <p className="wrap-anywhere">{reason}</p>
      {hasDetails && (
        <Dialog>
          <DialogTrigger
            aria-label={`${item.sku} 查看补货依据`}
            className="mt-1 inline-flex min-h-7 cursor-pointer items-center gap-1 rounded font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Calculator aria-hidden="true" className="size-3.5" />
            查看依据
          </DialogTrigger>
          <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden rounded-2xl bg-card p-0 text-card-foreground sm:max-w-[38rem]">
            <DialogHeader className="shrink-0 flex-row items-start justify-between gap-3 border-b px-4 py-4 sm:px-6">
              <div className="min-w-0 space-y-1">
                <DialogTitle>补货依据</DialogTitle>
                <DialogDescription className="text-xs leading-5 wrap-anywhere">
                  {[item.sku, item.product_name, item.color, item.supplier]
                    .filter(Boolean)
                    .join(" · ")}
                </DialogDescription>
              </div>
              <DialogClose
                aria-label="关闭"
                className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X aria-hidden="true" className="size-4" />
              </DialogClose>
            </DialogHeader>
            <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-4 text-sm leading-6 wrap-anywhere tabular-nums sm:px-6">
              <div className="rounded-xl bg-muted/50 px-4 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong className="text-base">
                    {quantity == null
                      ? "待核对"
                      : quantity === 0
                        ? "暂不补货"
                        : `建议补 ${quantity.toLocaleString("zh-CN")} 双`}
                  </strong>
                  {item.grade && (
                    <span className="text-xs text-muted-foreground">
                      {item.brand === "cbanner_mens"
                        ? `原 ${item.original_grade || "待核"} · 试评 `
                        : "商品分级 "}
                      {item.grade}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[13px]">{reason}</p>
                {quantity != null && quantity > 0 && pending.length > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    此数量为试算结果，采购前请先核对下方列出的问题。
                  </p>
                )}
              </div>
              {steps.length > 0 && (
                <dl className="divide-y">
                  {steps.map(([label, detail]) => (
                    <div
                      className="grid gap-x-3 py-2.5 first:pt-0 last:pb-0 sm:grid-cols-[6rem_1fr]"
                      key={label}
                    >
                      <dt className="font-medium text-muted-foreground">
                        {label}
                      </dt>
                      <dd>{detail}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {showTargets && (
                <div className="space-y-1 rounded-xl border p-3">
                  <h3 className="text-xs font-medium">分码明细（双）</h3>
                  <SizeTargets item={item} />
                </div>
              )}
              {pending.length > 0 && (
                <div className="rounded-lg border px-3 py-2 text-[13px]">
                  <h3 className="font-medium">待核对</h3>
                  <ul className="list-disc pl-4 text-muted-foreground">
                    {pending.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                </div>
              )}
              {notes.length > 0 && (
                <details
                  open={!steps.length}
                  className="border-t pt-3 text-[13px]"
                >
                  <summary className="cursor-pointer font-medium">
                    分级与配码说明
                  </summary>
                  <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                    {notes.map((text, index) => (
                      <li key={index}>{text}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
