"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import { Check, ChevronDown, Search } from "lucide-react"
import { Popover } from "radix-ui"
import { useAuth } from "@/components/auth/auth-provider"
import { Button } from "@/components/ui/button"
import { Select } from "@/components/ui/select"
import { canViewBrand } from "@/lib/access-groups"
import { reportActivity } from "@/lib/access-audit"
import { listSupplierBrands, listSuppliers, type SupplierItem } from "@/lib/api"
import { cn } from "@/lib/utils"

type SwitcherProps = {
  supplier: SupplierItem
  onSelect: (supplier: SupplierItem) => void
}

export function SupplierLedgerSwitcher({ supplier, onSelect }: SwitcherProps) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label={`切换供应商，当前为${supplier.name}`}
          title={supplier.name}
          className="group max-w-sm min-w-0 shrink justify-between gap-2 text-foreground"
        >
          <span className="truncate">{supplier.name}</span>
          <ChevronDown className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="切换供应商"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-[100] flex max-h-[var(--radix-popover-content-available-height)] w-88 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl border bg-popover text-sm text-popover-foreground shadow-lg"
        >
          <SupplierOptions
            supplier={supplier}
            onSelect={(next) => {
              setOpen(false)
              if (next.id !== supplier.id) onSelect(next)
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function SupplierOptions({ supplier, onSelect }: SwitcherProps) {
  const { user } = useAuth()
  const [items, setItems] = useState<SupplierItem[] | null>(null)
  const [brands, setBrands] = useState(() => new Map<string, string>())
  const [brand, setBrand] = useState(supplier.brand)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(-1)
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    // The unpaginated directory applies brand permissions and omits balances.
    Promise.all([
      listSuppliers(),
      listSupplierBrands().catch(() => ({ items: [] })),
    ])
      .then(([directory, labels]) => {
        if (cancelled) return
        setItems(directory.items)
        setBrands(new Map(labels.items.map(({ code, name }) => [code, name])))
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [retry])

  const visible = useMemo(
    () =>
      (items ?? [])
        .filter((item) => canViewBrand(user, "/suppliers", item.brand))
        .sort(
          (a, b) =>
            Number(b.brand === supplier.brand) -
            Number(a.brand === supplier.brand)
        ),
    [items, user, supplier.brand]
  )
  const brandCodes = useMemo(() => {
    const codes = new Set(visible.map((item) => item.brand))
    // Keep management's display order and include suppliers missing from the brand directory.
    return [...new Set([...brands.keys(), ...codes])].filter((code) =>
      codes.has(code)
    )
  }, [brands, visible])
  const canViewAll = canViewBrand(user, "/suppliers", "all")
  const selectedBrand =
    brandCodes.includes(brand) || (brand === "all" && canViewAll)
      ? brand
      : brandCodes[0]
  const term = query.trim().toLowerCase()
  const matches = visible.filter(
    (item) =>
      (selectedBrand === "all" || item.brand === selectedBrand) &&
      (!term ||
        `${item.name} ${item.factory_code ?? ""}`.toLowerCase().includes(term))
  )
  const highlight = matches[active] ? active : term && matches.length ? 0 : -1
  function choose(item: SupplierItem) {
    if (term || selectedBrand !== supplier.brand) {
      void reportActivity({
        event: "supplier_search",
        supplier_id: item.id,
        brand: selectedBrand,
        query: query.trim().slice(0, 128),
      })
    }
    onSelect(item)
  }

  useEffect(() => {
    if (highlight >= 0)
      document
        .getElementById(`${listId}-${highlight}`)
        ?.scrollIntoView({ block: "nearest" })
  }, [highlight, listId, term, selectedBrand])

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b px-3 focus-within:border-ring">
        <Search
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          role="combobox"
          aria-label="搜索供应商"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={
            highlight >= 0 ? `${listId}-${highlight}` : undefined
          }
          placeholder="搜索供应商名称或工厂代码"
          className="h-10 min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(-1)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || !matches.length) return
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault()
              const last = matches.length - 1
              if (event.key === "ArrowDown")
                setActive(Math.min(last, highlight + 1))
              else setActive(highlight < 0 ? last : Math.max(0, highlight - 1))
            } else if (event.key === "Enter" && matches[highlight]) {
              event.preventDefault()
              choose(matches[highlight])
            }
          }}
        />
      </div>
      {brandCodes.length > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b bg-muted/25 px-3 py-2">
          <label
            htmlFor={`${listId}-brand`}
            className="shrink-0 text-xs text-muted-foreground"
          >
            品牌
          </label>
          <Select
            id={`${listId}-brand`}
            aria-label="供应商品牌"
            className="h-8 min-w-0 flex-1 truncate px-2 py-0"
            value={selectedBrand}
            onChange={(event) => {
              setBrand(event.target.value)
              setActive(-1)
            }}
          >
            {canViewAll && <option value="all">全部品牌</option>}
            {brandCodes.map((code) => (
              <option key={code} value={code}>
                {brands.get(code) || code}
              </option>
            ))}
          </Select>
          <span
            className="shrink-0 text-xs text-muted-foreground tabular-nums"
            aria-live="polite"
          >
            共 {matches.length} 家
          </span>
        </div>
      )}
      <div
        key={selectedBrand}
        id={listId}
        role="listbox"
        aria-label="供应商列表"
        className="max-h-72 min-h-0 overflow-y-auto overscroll-contain p-1"
      >
        {matches.map((item, index) => (
          <button
            key={item.id}
            id={`${listId}-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={item.id === supplier.id}
            onClick={() => choose(item)}
            className={cn(
              "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-accent aria-selected:font-medium",
              index === highlight && "bg-accent text-accent-foreground"
            )}
          >
            <span className="min-w-0 flex-1 break-words">{item.name}</span>
            {item.factory_code && (
              <span className="font-mono text-xs text-muted-foreground">
                {item.factory_code}
              </span>
            )}
            {item.id === supplier.id && (
              <Check
                className="size-4 shrink-0 text-primary"
                aria-hidden="true"
              />
            )}
          </button>
        ))}
      </div>
      {failed ? (
        <div
          role="alert"
          className="flex items-center justify-center gap-2 px-3 pb-3"
        >
          供应商加载失败
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setFailed(false)
              setRetry((value) => value + 1)
              inputRef.current?.focus()
            }}
          >
            重试
          </Button>
        </div>
      ) : (
        !matches.length && (
          <p
            role="status"
            className="px-3 pt-1 pb-3 text-center text-muted-foreground"
          >
            {items ? "没有匹配的供应商" : "正在加载供应商…"}
          </p>
        )
      )}
    </>
  )
}
