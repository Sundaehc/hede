"use client"

import { useRef, useState } from "react"
import {
  AlertCircle,
  ChevronRight,
  Factory,
  LoaderCircle,
  Search,
  X,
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

export function ReplenishmentSupplierPicker({
  brandLabel,
  suppliers,
  loading,
  error,
  onSelect,
  onClose,
}: {
  brandLabel: string
  suppliers: string[]
  loading: boolean
  error: string | null
  onSelect: (supplier: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState("")
  const searchInput = useRef<HTMLInputElement>(null)
  const search = query.trim().toLocaleLowerCase()
  const matches = suppliers.filter((supplier) =>
    supplier.toLocaleLowerCase().includes(search)
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex max-h-[min(85dvh,48rem)] flex-col overflow-hidden rounded-2xl bg-card p-0 text-card-foreground shadow-xl sm:max-w-xl">
        <div className="shrink-0 space-y-4 border-b bg-muted/25 px-4 pt-5 pb-3.5 sm:px-6 sm:pt-6">
          <DialogHeader className="flex-row items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-foreground">
              <Factory className="size-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-1">
              <DialogTitle className="text-lg leading-6">
                选择供应商设置规则
              </DialogTitle>
              <DialogDescription className="text-xs leading-5 sm:text-sm">
                <span className="font-medium text-foreground">
                  {brandLabel}
                </span>{" "}
                · 为供应商设置交期、合计起订量和尺码配比。
              </DialogDescription>
            </div>
          </DialogHeader>
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              ref={searchInput}
              aria-label="搜索规则供应商"
              placeholder="输入供应商名称搜索"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-10 pr-10 pl-9 focus-visible:ring-2"
            />
            {query && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="清空搜索"
                className="absolute top-1/2 right-1.5 -translate-y-1/2"
                onClick={() => {
                  setQuery("")
                  searchInput.current?.focus()
                }}
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
          <p
            className="text-xs leading-5 text-muted-foreground tabular-nums"
            role="status"
          >
            {loading
              ? "正在加载供应商…"
              : `当前品牌共 ${suppliers.length} 家供应商${search ? ` · 匹配 ${matches.length} 家` : ""}`}
          </p>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-2 py-2 sm:px-3">
          {loading || error || !matches.length ? (
            <div
              role={error ? "alert" : undefined}
              className="grid min-h-40 place-content-center justify-items-center gap-2 px-4 py-6 text-center text-sm text-muted-foreground"
            >
              {loading ? (
                <LoaderCircle
                  className="size-5 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : error ? (
                <AlertCircle
                  className="size-5 text-destructive"
                  aria-hidden="true"
                />
              ) : (
                <Search className="size-5" aria-hidden="true" />
              )}
              <p>
                {loading
                  ? "正在读取供应商，请稍候…"
                  : error
                    ? `供应商读取失败：${error}。请关闭后刷新重试。`
                    : suppliers.length
                      ? "未找到匹配的供应商，请更换关键词。"
                      : "当前品牌暂无可配置的供应商，请先在商品信息档案中填写供应商。"}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-border/65">
              {matches.map((supplier) => (
                <li key={supplier} className="py-0.5">
                  <button
                    type="button"
                    aria-label={`${supplier}，设置规则`}
                    className="group flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors outline-none hover:bg-muted/70 focus-visible:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    onClick={() => onSelect(supplier)}
                  >
                    <span className="min-w-0 font-medium wrap-anywhere">
                      {supplier}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs font-medium text-muted-foreground transition-colors group-hover:bg-foreground/10 group-hover:text-foreground group-focus-visible:bg-foreground/10 group-focus-visible:text-foreground">
                      设置规则
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <DialogFooter className="shrink-0 border-t px-4 py-3 sm:px-6">
          <Button type="button" size="lg" variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
