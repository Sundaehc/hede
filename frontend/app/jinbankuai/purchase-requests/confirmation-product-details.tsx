"use client"

import { useCallback } from "react"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { getPurchaseConfirmationDetail, type ConfirmationLine, type ReviewedDemand } from "@/lib/jinbankuai/api"
import { show } from "@/lib/jinbankuai/fields"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"
import { PurchaseFields } from "./review-attachments"

export function useConfirmationProductDetails(line: ConfirmationLine | ReviewedDemand) {
  const load = useCallback((signal: AbortSignal) => getPurchaseConfirmationDetail(line,
    AbortSignal.any([signal, AbortSignal.timeout(15000)])), [line])
  return useReadResult(load)
}

export function ConfirmationProductDetails({ result, refresh }: ReturnType<typeof useConfirmationProductDetails>) {
  return (
    <section aria-label="款号与配码" className="border-border mt-5 space-y-3 border-t pt-4 text-sm [overflow-wrap:anywhere]">
      {result.status === "loading" && <p role="status" className="text-muted-foreground">正在读取商品资料…</p>}
      {result.status === "error" && <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="alert" className="text-danger-text">{result.message}</p>
        <Button variant="outline" className="min-h-11 md:min-h-9" onClick={refresh}>重新读取</Button>
      </div>}
      {result.status === "success" && <>
        <dl className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <dt className="text-muted-foreground text-xs">款号</dt>
          <dd className="min-w-0 font-mono font-semibold [overflow-wrap:anywhere]">{show(result.data.style_no)}</dd>
        </dl>
        <dl className="border-border bg-muted/40 grid grid-cols-3 gap-3 rounded-lg border px-4 py-3">
          {([["总库存", result.data.inventory_quantity], ["近 7 天销量", result.data.sales_7d], ["近 30 天销量", result.data.sales_30d]] as const).map(([label, value]) => (
            <div key={label} className="min-w-0"><dt className="text-muted-foreground text-xs">{label}</dt><dd className="tabular mt-1 font-semibold">{show(value)}</dd></div>
          ))}
        </dl>
        {result.data.size_breakdown?.length ? (
          <Table aria-label="申请配码明细" className="table-fixed" containerClassName="border-border rounded-lg border">
            <TableHeader><TableRow className="table-head-row">
              <TableHead scope="col" className="px-3 text-xs">尺码</TableHead>
              <TableHead scope="col" className="px-3 text-right text-xs">配码比</TableHead>
              <TableHead scope="col" className="w-2/5 px-3 text-right text-xs whitespace-normal">申请数量（双）</TableHead>
            </TableRow></TableHeader>
            <TableBody>{result.data.size_breakdown.map((row, index) => (
              <TableRow key={index}>
                <TableCell className="px-3 font-medium whitespace-normal [overflow-wrap:anywhere]">{row.size}</TableCell>
                <TableCell className="tabular px-3 text-right whitespace-normal [overflow-wrap:anywhere]">{show(row.ratio)}</TableCell>
                <TableCell className="tabular px-3 text-right">{show(row.quantity)}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        ) : <p className="text-muted-foreground">本条申请暂无配码明细。</p>}
        {!!result.data.confirmation_fields?.length && <PurchaseFields fields={result.data.confirmation_fields} />}
      </>}
    </section>
  )
}

export function DemandProductDetails({ line }: { line: ConfirmationLine | ReviewedDemand }) {
  const details = useConfirmationProductDetails(line)
  return <ConfirmationProductDetails {...details} />
}
