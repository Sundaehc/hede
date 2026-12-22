"use client"

import { canViewBrand } from "@/lib/access-groups"
import { FeatureAccessContext, useFeatureAccess } from "@/components/auth/feature-access-context"

import { useSessionQueryState } from "@/lib/session-query-state"

import { type DragEvent, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { ChevronDown, ChevronRight, Edit, GripVertical, History, PauseCircle, Plus, RotateCcw, Search, Trash2, X } from "lucide-react"

import { ConfirmDialog, MessageDialog } from "@/components/confirm-dialog"
import { CounterpartyLedgerDialog } from "@/components/inventory-admin/counterparty-ledger-dialog"
import { OperationLogDialog } from "@/components/operation-log-dialog"
import { Button } from "@/components/ui/button"
import { DateRangeControl } from "@/components/ui/date-range-control"
import { defaultLedgerQuery, type LedgerQueryState } from "@/lib/supplier-ledger-tabs"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  ApiError,
  createGeneralCustomerBrand,
  createGeneralCustomerShop,
  createGeneralCustomerUnit,
  deleteGeneralCustomerBrand,
  deleteGeneralCustomerShop,
  deleteGeneralCustomerUnit,
  listGeneralCustomerBrands,
  getGeneralCustomerBalances,
  listGeneralCustomerShops,
  listGeneralCustomerUnits,
  reorderGeneralCustomerBrands,
  reorderGeneralCustomerShops,
  reorderGeneralCustomerUnits,
  setGeneralCustomerShopStatus,
  updateGeneralCustomerBrand,
  updateGeneralCustomerShop,
  updateGeneralCustomerUnit,
} from "@/lib/api"
import type {
  GeneralCustomerBrandItem,
  GeneralCustomerShopItem,
  GeneralCustomerUnitItem,
} from "@/lib/types"

type GeneralCustomerShopsTabProps = { standalone?: boolean }
type DropPlacement = "before" | "after"
type DropTarget = { id: number; placement: DropPlacement }

function formatBalanceTotal(values: (string | undefined)[]) {
  const parts = values.map((value) => {
    const match = typeof value === "string" ? /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value.trim()) : null
    if (!match) return null
    const exponent = Number(match[4] || 0)
    if (Math.abs(exponent) > 30) return null
    return { amount: BigInt(`${match[1] === "-" ? "-" : ""}${match[2]}${match[3] || ""}`), scale: (match[3]?.length || 0) - exponent }
  })
  if (parts.some((part) => part === null)) return "—"
  const scale = Math.max(2, ...parts.map((part) => part!.scale))
  const total = parts.reduce((sum, part) => sum + part!.amount * BigInt(10) ** BigInt(scale - part!.scale), BigInt(0))
  const divisor = BigInt(10) ** BigInt(scale - 2)
  const absolute = total < BigInt(0) ? -total : total
  const cents = (absolute + divisor / BigInt(2)) / divisor
  return `${total < BigInt(0) && cents !== BigInt(0) ? "-" : ""}${(cents / BigInt(100)).toLocaleString("zh-CN")}.${String(cents % BigInt(100)).padStart(2, "0")}`
}

function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message || `请求失败（${error.status}）`
  if (error instanceof Error) return error.message
  return "发生未知错误"
}

function dropPlacement(event: DragEvent<HTMLElement>): DropPlacement {
  const bounds = event.currentTarget.getBoundingClientRect()
  return event.clientY < bounds.top + bounds.height / 2 ? "before" : "after"
}

function moveById<T extends { id: number }>(items: T[], sourceId: number, targetId: number, placement: DropPlacement) {
  const sourceIndex = items.findIndex((item) => item.id === sourceId)
  if (sourceIndex < 0 || sourceId === targetId) return items
  const next = [...items]
  const [source] = next.splice(sourceIndex, 1)
  const targetIndex = next.findIndex((item) => item.id === targetId)
  if (targetIndex < 0) return items
  next.splice(placement === "after" ? targetIndex + 1 : targetIndex, 0, source)
  return next
}

export function GeneralCustomerShopsTab({ standalone = false }: GeneralCustomerShopsTabProps) {
  const canUse = useFeatureAccess("/general-customer-shops")
  const fullDirectory = canViewBrand(useContext(FeatureAccessContext), "/general-customer-shops", "all")
  const canCreate = canUse("create")
  const canEdit = canUse("edit")
  const canDelete = canUse("delete")
  const canViewLedger = canUse("ledger")
  const [brands, setBrands] = useState<GeneralCustomerBrandItem[]>([])
  const [shops, setShops] = useState<GeneralCustomerShopItem[]>([])
  const [units, setUnits] = useState<GeneralCustomerUnitItem[]>([])
  const [isDirectoryLoading, setIsDirectoryLoading] = useState(true)
  const [queryInput, setQueryInput] = useSessionQueryState("general-customer-shops:queryInput", "")
  const [query, setQuery] = useSessionQueryState("general-customer-shops:query", "")
  const [dateRange, setDateRange] = useSessionQueryState("general-customer-shops:dateRange", () => {
    const defaults = defaultLedgerQuery()
    return { start: defaults.dateStart, end: defaults.dateEnd }
  })
  const [dateStartInput, setDateStartInput] = useSessionQueryState("general-customer-shops:dateStartInput", dateRange.start)
  const [dateEndInput, setDateEndInput] = useSessionQueryState("general-customer-shops:dateEndInput", dateRange.end)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [balances, setBalances] = useState<Map<string, string>>(new Map())
  const [isBalanceLoading, setIsBalanceLoading] = useState(true)
  const [balanceError, setBalanceError] = useState("")
  const [directoryError, setDirectoryError] = useState("")
  const [dateError, setDateError] = useState("")
  const directoryRequestRef = useRef<AbortController | null>(null)
  const [selectedBrandId, setSelectedBrandId] = useSessionQueryState<number | null>("general-customer-shops:selectedBrandId", null)

  const [brandFormOpen, setBrandFormOpen] = useState(false)
  const [brandFormMode, setBrandFormMode] = useState<"create" | "edit">("create")
  const [brandName, setBrandName] = useState("")
  const [editingBrandId, setEditingBrandId] = useState<number | null>(null)
  const [isSavingBrand, setIsSavingBrand] = useState(false)
  const [deleteBrandTarget, setDeleteBrandTarget] = useState<GeneralCustomerBrandItem | null>(null)
  const [isDeletingBrand, setIsDeletingBrand] = useState(false)

  const [shopFormOpen, setShopFormOpen] = useState(false)
  const [shopFormMode, setShopFormMode] = useState<"create" | "edit">("create")
  const [shopForm, setShopForm] = useState({ customer_name: "", shop_name: "" })
  const [editingShopId, setEditingShopId] = useState<number | null>(null)
  const [isSavingShop, setIsSavingShop] = useState(false)
  const [deleteShopTarget, setDeleteShopTarget] = useState<GeneralCustomerShopItem | null>(null)
  const [isDeletingShop, setIsDeletingShop] = useState(false)
  const [enableShopTarget, setEnableShopTarget] = useState<GeneralCustomerShopItem | null>(null)
  const [isEnablingShop, setIsEnablingShop] = useState(false)

  const [unitFormOpen, setUnitFormOpen] = useState(false)
  const [unitFormMode, setUnitFormMode] = useState<"create" | "edit">("create")
  const [unitForm, setUnitForm] = useState({ shop_id: 0, unit_name: "" })
  const [editingUnitId, setEditingUnitId] = useState<number | null>(null)
  const [isSavingUnit, setIsSavingUnit] = useState(false)
  const [deleteUnitTarget, setDeleteUnitTarget] = useState<GeneralCustomerUnitItem | null>(null)
  const [isDeletingUnit, setIsDeletingUnit] = useState(false)
  const [draggedBrandId, setDraggedBrandId] = useState<number | null>(null)
  const [draggedShopId, setDraggedShopId] = useState<number | null>(null)
  const [draggedUnitId, setDraggedUnitId] = useState<number | null>(null)
  const [brandDropTarget, setBrandDropTarget] = useState<DropTarget | null>(null)
  const [shopDropTarget, setShopDropTarget] = useState<DropTarget | null>(null)
  const [unitDropTarget, setUnitDropTarget] = useState<DropTarget | null>(null)
  const [isReordering, setIsReordering] = useState(false)
  const [collapsedShopIds, setCollapsedShopIds] = useState<Set<number>>(() => new Set())
  const [ledgerTargetName, setLedgerTargetName] = useState<string | null>(null)
  const [ledgerQuery, setLedgerQuery] = useState<LedgerQueryState>(defaultLedgerQuery)

  const [operationLogOpen, setOperationLogOpen] = useState(false)
  const [messageOpen, setMessageOpen] = useState(false)
  const [messageContent, setMessageContent] = useState({ title: "", description: "" })

  const loadDirectory = useCallback(async () => {
    directoryRequestRef.current?.abort()
    const controller = new AbortController()
    directoryRequestRef.current = controller
    setIsDirectoryLoading(true)
    setDirectoryError("")
    try {
      const [brandResponse, shopResponse, unitResponse] = await Promise.all([
        listGeneralCustomerBrands(controller.signal),
        listGeneralCustomerShops(controller.signal),
        listGeneralCustomerUnits(controller.signal),
      ])
      if (controller.signal.aborted) return
      setBrands(brandResponse.items)
      setShops(shopResponse.items)
      setUnits(unitResponse.items)
    } catch (error) {
      if (controller.signal.aborted) return
      setDirectoryError(getErrorMessage(error))
    } finally {
      if (!controller.signal.aborted) setIsDirectoryLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    queueMicrotask(() => { if (active) void loadDirectory() })
    return () => { active = false; directoryRequestRef.current?.abort() }
  }, [loadDirectory])

  useEffect(() => {
    const controller = new AbortController()
    queueMicrotask(async () => {
      if (controller.signal.aborted) return
      setIsBalanceLoading(true)
      setBalanceError("")
      try {
        const response = await getGeneralCustomerBalances(
          { dateStart: dateRange.start, dateEnd: dateRange.end }, controller.signal,
        )
        if (!controller.signal.aborted) {
          setBalances(new Map(response.items.map((item) => [item.name, item.ending_balance])))
          setIsBalanceLoading(false)
        }
      } catch (error) {
        if (controller.signal.aborted) return
        setBalances(new Map())
        setBalanceError(getErrorMessage(error))
        setIsBalanceLoading(false)
      }
    })
    return () => controller.abort()
  }, [dateRange.start, dateRange.end, refreshVersion])

  const refreshBalances = () => {
    setIsBalanceLoading(true)
    setBalanceError("")
    setRefreshVersion((value) => value + 1)
  }

  const reload = async () => {
    refreshBalances()
    await loadDirectory()
  }

  const submitQuery = () => {
    if (dateStartInput && dateEndInput && dateStartInput > dateEndInput) {
      setDateError("起始日期不能晚于截止日期")
      return
    }
    const sameDates = dateStartInput === dateRange.start && dateEndInput === dateRange.end
    setDateError("")
    setQuery(queryInput.trim())
    setDateRange({ start: dateStartInput, end: dateEndInput })
    refreshBalances()
    if (directoryError || (sameDates && !balanceError)) void loadDirectory()
  }

  const openLedger = (name: string) => {
    setLedgerQuery({ ...defaultLedgerQuery(), dateStartInput: dateRange.start, dateEndInput: dateRange.end, dateStart: dateRange.start, dateEnd: dateRange.end })
    setLedgerTargetName(name)
  }
  const balanceText = (...names: string[]) => {
    if (isBalanceLoading) return "加载中…"
    return formatBalanceTotal([...new Set(names)].map((name) => balances.get(name)))
  }

  const shopsByBrand = useMemo(() => {
    const groups = new Map<string, GeneralCustomerShopItem[]>()
    for (const shop of shops) {
      const group = groups.get(shop.customer_name)
      if (group) group.push(shop)
      else groups.set(shop.customer_name, [shop])
    }
    return groups
  }, [shops])

  const unitsByShop = useMemo(() => {
    const groups = new Map<number, GeneralCustomerUnitItem[]>()
    for (const unit of units) {
      const group = groups.get(unit.shop_id)
      if (group) group.push(unit)
      else groups.set(unit.shop_id, [unit])
    }
    return groups
  }, [units])

  const filteredBrands = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return brands
    return brands.filter((brand) =>
      brand.name.toLowerCase().includes(term) ||
      shopsByBrand.get(brand.name)?.some((shop) =>
        shop.shop_name.toLowerCase().includes(term) ||
        unitsByShop.get(shop.id)?.some((unit) => unit.unit_name.toLowerCase().includes(term)),
      ),
    )
  }, [brands, query, shopsByBrand, unitsByShop])
  const activeBrand = useMemo(() => (
    filteredBrands.find((brand) => brand.id === selectedBrandId) ?? filteredBrands[0] ?? null
  ), [filteredBrands, selectedBrandId])
  const visibleShops = (activeBrand && shopsByBrand.get(activeBrand.name)) || []

  useEffect(() => {
    if (isDirectoryLoading || directoryError) return
    if (activeBrand && activeBrand.id !== selectedBrandId) setSelectedBrandId(activeBrand.id)
    if (!activeBrand && selectedBrandId !== null) setSelectedBrandId(null)
  }, [activeBrand, directoryError, isDirectoryLoading, selectedBrandId, setSelectedBrandId])

  const showMessage = (title: string, description: string) => {
    setMessageContent({ title, description })
    setMessageOpen(true)
  }
  const save = async (action: () => Promise<void>, setSaving: (value: boolean) => void, close: () => void) => {
    setSaving(true)
    try { await action(); close(); await reload() } catch (error) { showMessage("保存失败", getErrorMessage(error)) } finally { setSaving(false) }
  }
  const openBrand = (item?: GeneralCustomerBrandItem) => {
    setBrandFormMode(item ? "edit" : "create")
    setBrandName(item?.name || "")
    setEditingBrandId(item?.id ?? null)
    setBrandFormOpen(true)
  }
  const openShop = (item?: GeneralCustomerShopItem) => {
    setShopFormMode(item ? "edit" : "create")
    setShopForm({ customer_name: item?.customer_name || activeBrand?.name || "", shop_name: item?.shop_name || "" })
    setEditingShopId(item?.id ?? null)
    setShopFormOpen(true)
  }
  const handleShopRemoval = async () => {
    if (!deleteShopTarget || isDeletingShop) return
    setIsDeletingShop(true)
    try {
      const result = await deleteGeneralCustomerShop(deleteShopTarget.id)
      await reload()
      setDeleteShopTarget(null)
      showMessage("操作成功", result.message)
    } catch (error) {
      showMessage("操作失败", getErrorMessage(error))
    } finally {
      setIsDeletingShop(false)
    }
  }
  const openUnit = (shop: GeneralCustomerShopItem, item?: GeneralCustomerUnitItem) => {
    setCollapsedShopIds((current) => {
      if (!current.has(shop.id)) return current
      const next = new Set(current)
      next.delete(shop.id)
      return next
    })
    setUnitFormMode(item ? "edit" : "create")
    setUnitForm({ shop_id: item?.shop_id || shop.id, unit_name: item?.unit_name || "" })
    setEditingUnitId(item?.id ?? null)
    setUnitFormOpen(true)
  }

  const handleBrandDrop = async (targetId: number, placement: DropPlacement) => {
    if (isReordering || draggedBrandId === null || draggedBrandId === targetId) return
    const nextBrands = moveById(brands, draggedBrandId, targetId, placement)
    setDraggedBrandId(null)
    setBrandDropTarget(null)
    if (nextBrands === brands) return
    setBrands(nextBrands)
    setIsReordering(true)
    try {
      await reorderGeneralCustomerBrands(nextBrands.map((brand) => brand.id))
    } catch (error) {
      setBrands(brands)
      showMessage("排序保存失败", getErrorMessage(error))
    } finally {
      setIsReordering(false)
    }
  }

  const handleShopDrop = async (targetId: number, placement: DropPlacement) => {
    if (isReordering || !activeBrand || draggedShopId === null || draggedShopId === targetId) return
    const nextGroup = moveById(visibleShops, draggedShopId, targetId, placement)
    setDraggedShopId(null)
    setShopDropTarget(null)
    if (nextGroup === visibleShops) return
    const groupIds = new Set(nextGroup.map((shop) => shop.id))
    let groupIndex = 0
    const nextShops = shops.map((shop) => (groupIds.has(shop.id) ? nextGroup[groupIndex++] : shop))
    setShops(nextShops)
    setIsReordering(true)
    try {
      await reorderGeneralCustomerShops(activeBrand.name, nextGroup.map((shop) => shop.id))
    } catch (error) {
      setShops(shops)
      showMessage("排序保存失败", getErrorMessage(error))
    } finally {
      setIsReordering(false)
    }
  }

  const handleUnitDrop = async (shop: GeneralCustomerShopItem, targetId: number, placement: DropPlacement) => {
    if (isReordering || draggedUnitId === null || draggedUnitId === targetId) return
    const shopUnits = unitsByShop.get(shop.id) ?? []
    const nextGroup = moveById(shopUnits, draggedUnitId, targetId, placement)
    setDraggedUnitId(null)
    setUnitDropTarget(null)
    if (nextGroup === shopUnits) return
    const groupIds = new Set(nextGroup.map((unit) => unit.id))
    let groupIndex = 0
    const nextUnits = units.map((unit) => (groupIds.has(unit.id) ? nextGroup[groupIndex++] : unit))
    setUnits(nextUnits)
    setIsReordering(true)
    try {
      await reorderGeneralCustomerUnits(shop.id, nextGroup.map((unit) => unit.id))
    } catch (error) {
      setUnits(units)
      showMessage("排序保存失败", getErrorMessage(error))
    } finally {
      setIsReordering(false)
    }
  }

  return (
    <div className={standalone ? "app-page" : "surface-panel p-4"}>
      <div className={standalone ? "app-content" : ""}>
        <div className={standalone ? "page-header" : "mb-4 flex items-center justify-between gap-3"}>
          <div className="flex items-center gap-3"><h1 className={standalone ? "page-title" : "text-sm font-medium text-foreground"}>一般客户</h1><span className="rounded-full border border-border bg-muted/45 px-3 py-1 text-sm text-muted-foreground tabular-nums">{units.length} 个单位</span></div>
          {canUse("logs") && <Button size="sm" variant="outline" onClick={() => setOperationLogOpen(true)} className="cursor-pointer"><History className="h-4 w-4" /><span className="ml-1.5">操作日志</span></Button>}
        </div>
        <form className="surface-panel mb-4 space-y-2 p-3" onSubmit={(event) => { event.preventDefault(); submitQuery() }}>
          <DateRangeControl
            start={dateStartInput}
            end={dateEndInput}
            onStartChange={setDateStartInput}
            onEndChange={setDateEndInput}
            actions={<>
              <Button type="submit" size="lg" disabled={isBalanceLoading && !directoryError} className="cursor-pointer"><Search className="size-4" /><span>{isBalanceLoading && !directoryError ? "查询中…" : "查询"}</span></Button>
              <Button type="button" size="lg" variant="outline" disabled={isBalanceLoading && !directoryError} className="cursor-pointer" onClick={() => {
                setDateStartInput(""); setDateEndInput(""); setDateError(""); setDateRange({ start: "", end: "" }); refreshBalances()
              }}><X className="size-4" /><span>清空日期</span></Button>
            </>}
          />
          <p className="text-xs text-muted-foreground">期末余额包含期初余额；店铺行汇总自身及下属单位余额，同名只计一次。点击店铺名称查看店铺自身账本，点击单位名称查看对应单位账本。</p>
          {dateError && <p role="alert" className="text-sm text-destructive">{dateError}</p>}
          {directoryError && <p role="alert" className="text-sm text-destructive">客户档案读取失败：{directoryError}</p>}
          {balanceError && <p role="alert" className="text-sm text-destructive">期末余额读取失败：{balanceError}</p>}
        </form>
        <div className="grid gap-4 xl:grid-cols-[280px_minmax(0,1fr)]">
          <section className="surface-panel p-4">
            <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">品牌</p><Button size="sm" onClick={() => openBrand()} disabled={!canCreate || !fullDirectory} className="cursor-pointer"><Plus className="h-4 w-4" /><span className="ml-1">新增</span></Button></div>
            <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); submitQuery() }}><div className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input value={queryInput} onChange={(event) => setQueryInput(event.target.value)} placeholder="搜索品牌、店铺或单位" className="pl-9" /></div>{(query || queryInput) && <Button type="button" variant="outline" size="icon" className="cursor-pointer" onClick={() => { setQuery(""); setQueryInput("") }}><X className="h-4 w-4" /></Button>}</form>
            <div className="mt-3 space-y-1.5">
              {isDirectoryLoading && filteredBrands.length === 0 && <div className="py-10 text-center text-sm text-muted-foreground">加载中...</div>}
              {!isDirectoryLoading && !directoryError && filteredBrands.length === 0 && <div className="py-10 text-center text-sm text-muted-foreground">暂无品牌</div>}
              {filteredBrands.map((brand) => (
                <div key={brand.id} onDragOver={(event) => { if (draggedBrandId === null || draggedBrandId === brand.id) return; event.preventDefault(); const nextTarget = { id: brand.id, placement: dropPlacement(event) }; setBrandDropTarget((current) => current?.id === nextTarget.id && current.placement === nextTarget.placement ? current : nextTarget) }} onDrop={(event) => { event.preventDefault(); void handleBrandDrop(brand.id, brandDropTarget?.id === brand.id ? brandDropTarget.placement : "before") }} className={`group relative flex items-center gap-1 overflow-hidden rounded-xl border p-2 transition-all duration-150 ${brand.id === activeBrand?.id ? "border-foreground bg-muted/70" : "border-border bg-card"} ${draggedBrandId === brand.id ? "scale-[0.98] opacity-45" : ""} ${brandDropTarget?.id === brand.id && draggedBrandId !== brand.id ? brandDropTarget.placement === "before" ? "translate-y-2" : "-translate-y-2" : ""}`}>
                  {brandDropTarget?.id === brand.id && draggedBrandId !== brand.id && <span aria-hidden="true" className={`pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary shadow-sm ${brandDropTarget.placement === "before" ? "top-0" : "bottom-0"}`} />}
                  <button type="button" draggable={fullDirectory && canEdit && !isReordering} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; setBrandDropTarget(null); setDraggedBrandId(brand.id) }} onDragEnd={() => { setDraggedBrandId(null); setBrandDropTarget(null) }} className="flex size-8 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing" aria-label={`拖拽排序品牌 ${brand.name}`} title="拖拽排序"><GripVertical className="h-4 w-4" /></button>
                  <button type="button" onClick={() => setSelectedBrandId(brand.id)} className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 text-left text-sm"><span className="truncate font-medium">{brand.name}</span><span className="flex items-center gap-1 text-xs text-muted-foreground">{brand.shop_count}<ChevronRight className="h-4 w-4" /></span></button>
                  <Button size="icon" variant="ghost" className="h-8 w-8 cursor-pointer" onClick={() => openBrand(brand)} disabled={!canEdit}><Edit className="h-4 w-4" /></Button><Button size="icon" variant="ghost" className="h-8 w-8 cursor-pointer" onClick={() => setDeleteBrandTarget(brand)} disabled={!canDelete}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                </div>
              ))}
            </div>
          </section>
          <section className="surface-panel p-4">
            <div className="flex items-start justify-between gap-3"><div><p className="text-sm font-medium">{activeBrand?.name || "店铺与单位"}</p><p className="mt-1 text-xs text-muted-foreground">店铺下可维护实际往来单位</p></div><Button size="sm" disabled={!activeBrand || !canCreate} onClick={() => openShop()} className="cursor-pointer"><Plus className="h-4 w-4" /><span className="ml-1.5">新增店铺</span></Button></div>
            <div className="mt-3 space-y-3">
              {!isDirectoryLoading && !directoryError && !activeBrand && <div className="py-10 text-center text-sm text-muted-foreground">请选择品牌</div>}
              {!isDirectoryLoading && !directoryError && activeBrand && visibleShops.length === 0 && <div className="py-10 text-center text-sm text-muted-foreground">该品牌暂无店铺</div>}
              {visibleShops.map((shop) => {
                const shopUnits = unitsByShop.get(shop.id) ?? []
                const isShopUnitsCollapsed = collapsedShopIds.has(shop.id)
                return (
                  <div key={shop.id} onDragOver={(event) => { if (draggedShopId === null || draggedShopId === shop.id) return; event.preventDefault(); const nextTarget = { id: shop.id, placement: dropPlacement(event) }; setShopDropTarget((current) => current?.id === nextTarget.id && current.placement === nextTarget.placement ? current : nextTarget) }} onDrop={(event) => { event.preventDefault(); void handleShopDrop(shop.id, shopDropTarget?.id === shop.id ? shopDropTarget.placement : "before") }} className={`relative overflow-hidden rounded-lg border bg-card transition-all duration-150 ${draggedShopId === shop.id ? "scale-[0.99] opacity-45" : "border-border"} ${shopDropTarget?.id === shop.id && draggedShopId !== shop.id ? shopDropTarget.placement === "before" ? "translate-y-2 border-t-2 border-t-primary" : "-translate-y-2 border-b-2 border-b-primary" : ""}`}>
                    {shopDropTarget?.id === shop.id && draggedShopId !== shop.id && <span aria-hidden="true" className={`pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary shadow-sm ${shopDropTarget.placement === "before" ? "top-0" : "bottom-0"}`} />}
                    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5"><button type="button" draggable={canEdit && !isReordering} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; setShopDropTarget(null); setDraggedShopId(shop.id) }} onDragEnd={() => { setDraggedShopId(null); setShopDropTarget(null) }} className="flex size-8 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing" aria-label={`拖拽排序店铺 ${shop.shop_name}`} title="拖拽排序"><GripVertical className="h-4 w-4" /></button><div className="flex min-w-40 flex-1 items-center gap-1"><button type="button" onClick={() => openLedger(shop.shop_name)} disabled={!canViewLedger} className="min-w-0 flex-1 cursor-pointer rounded-md px-1 py-0.5 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" title="查看应收款明细账"><div className="flex items-center gap-2"><p className="truncate text-sm font-medium">{shop.shop_name}</p>{shop.is_active === false && <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">已停用</span>}</div><p className="mt-0.5 text-xs text-muted-foreground">{shopUnits.length} 个单位</p></button>{shopUnits.length > 0 && <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0 cursor-pointer" onClick={() => setCollapsedShopIds((current) => { const next = new Set(current); if (next.has(shop.id)) next.delete(shop.id); else next.add(shop.id); return next })} aria-label={isShopUnitsCollapsed ? `展开单位 ${shop.shop_name}` : `收起单位 ${shop.shop_name}`} title={isShopUnitsCollapsed ? "展开单位" : "收起单位"} aria-expanded={!isShopUnitsCollapsed}>{isShopUnitsCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</Button>}</div><div className="w-28 shrink-0 text-right"><p className="text-xs text-muted-foreground">期末余额（含单位）</p><span aria-label={`店铺 ${shop.shop_name}期末余额`} className="mt-1 block whitespace-nowrap font-mono text-sm tabular-nums">{balanceText(shop.shop_name, ...shopUnits.map((unit) => unit.unit_name))}</span></div><Button size="sm" variant="outline" onClick={() => openUnit(shop)} disabled={!canCreate || shop.is_active === false} className="cursor-pointer"><Plus className="h-3.5 w-3.5" /><span className="ml-1">新增单位</span></Button><Button size="icon" variant="ghost" className="h-8 w-8 cursor-pointer" onClick={() => openShop(shop)} disabled={!canEdit || shop.is_active === false} aria-label={`编辑店铺 ${shop.shop_name}`}><Edit className="h-4 w-4" /></Button>{shop.is_active === false && <Button size="sm" variant="outline" className="cursor-pointer" onClick={() => setEnableShopTarget(shop)} disabled={!canEdit} aria-label={`启用店铺 ${shop.shop_name}`}><RotateCcw className="h-3.5 w-3.5" /><span className="ml-1">启用</span></Button>}{(shop.is_active !== false || !shop.has_history) && <Button size="icon" variant="ghost" className="h-8 w-8 cursor-pointer" onClick={() => setDeleteShopTarget(shop)} disabled={!canDelete} aria-label={`${shop.has_history ? "停用" : "删除"}店铺 ${shop.shop_name}`} title={shop.has_history ? "停用店铺，保留历史业务" : "删除无历史业务的店铺"}>{shop.has_history ? <PauseCircle className="h-4 w-4 text-muted-foreground" /> : <Trash2 className="h-4 w-4 text-destructive" />}</Button>}</div>
                    {shopUnits.length > 0 && !isShopUnitsCollapsed && <div className="overflow-x-auto"><div className="min-w-[520px]"><div className="flex items-center gap-2 bg-muted/35 px-3 py-2 text-xs font-medium text-muted-foreground"><span className="w-8 shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1">单位名称</span><span className="w-28 shrink-0 text-right">期末余额</span><span className="w-[72px] shrink-0 text-center">操作</span></div><div className="divide-y divide-border">{shopUnits.map((unit) => <div key={unit.id} onDragOver={(event) => { if (draggedUnitId === null || draggedUnitId === unit.id) return; event.preventDefault(); const nextTarget = { id: unit.id, placement: dropPlacement(event) }; setUnitDropTarget((current) => current?.id === nextTarget.id && current.placement === nextTarget.placement ? current : nextTarget) }} onDrop={(event) => { event.preventDefault(); void handleUnitDrop(shop, unit.id, unitDropTarget?.id === unit.id ? unitDropTarget.placement : "before") }} className={`relative flex items-center gap-2 px-3 py-2 transition-all duration-150 ${draggedUnitId === unit.id ? "scale-[0.99] opacity-40" : ""} ${unitDropTarget?.id === unit.id && draggedUnitId !== unit.id ? unitDropTarget.placement === "before" ? "translate-y-2 bg-primary/5" : "-translate-y-2 bg-primary/5" : ""}`}>{unitDropTarget?.id === unit.id && draggedUnitId !== unit.id && <span aria-hidden="true" className={`pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary shadow-sm ${unitDropTarget.placement === "before" ? "top-0" : "bottom-0"}`} />}<button type="button" draggable={canEdit && !isReordering} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; setUnitDropTarget(null); setDraggedUnitId(unit.id) }} onDragEnd={() => { setDraggedUnitId(null); setUnitDropTarget(null) }} className="flex size-8 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing" aria-label={`拖拽排序单位 ${unit.unit_name}`} title="拖拽排序"><GripVertical className="h-4 w-4" /></button><button type="button" onClick={() => openLedger(unit.unit_name)} disabled={!canViewLedger} className="min-w-0 flex-1 cursor-pointer rounded-md px-1 py-0.5 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" title="查看应收款明细账"><span className="block truncate">{unit.unit_name}</span></button><span aria-label={`单位 ${unit.unit_name}期末余额`} className="w-28 shrink-0 whitespace-nowrap text-right font-mono text-sm tabular-nums">{balanceText(unit.unit_name)}</span><Button size="icon" variant="ghost" className="h-8 w-8 cursor-pointer" onClick={() => openUnit(shop, unit)} disabled={!canEdit || shop.is_active === false}><Edit className="h-4 w-4" /></Button><Button size="icon" variant="ghost" className="h-8 w-8 cursor-pointer" onClick={() => setDeleteUnitTarget(unit)} disabled={!canDelete || shop.is_active === false}><Trash2 className="h-4 w-4 text-destructive" /></Button></div>)}</div></div></div>}
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      </div>

      <Dialog open={brandFormOpen && (brandFormMode === "create" ? canCreate : canEdit)} onOpenChange={setBrandFormOpen}><DialogContent className="max-w-md"><DialogHeader><DialogTitle>{brandFormMode === "create" ? "新增品牌" : "编辑品牌"}</DialogTitle></DialogHeader><div className="space-y-1.5 py-2"><Label>品牌名称 *</Label><Input value={brandName} onChange={(event) => setBrandName(event.target.value)} /></div><DialogFooter><Button variant="outline" className="cursor-pointer" onClick={() => setBrandFormOpen(false)} disabled={isSavingBrand}>取消</Button><Button className="cursor-pointer" disabled={isSavingBrand} onClick={() => { const name = brandName.trim(); if (!name) return showMessage("保存失败", "品牌名称不能为空"); void save(async () => { if (brandFormMode === "create") await createGeneralCustomerBrand({ name }); else if (editingBrandId !== null) await updateGeneralCustomerBrand(editingBrandId, { name }) }, setIsSavingBrand, () => setBrandFormOpen(false)) }}>{isSavingBrand ? "保存中..." : "保存"}</Button></DialogFooter></DialogContent></Dialog>
      <Dialog open={shopFormOpen && (shopFormMode === "create" ? canCreate : canEdit)} onOpenChange={setShopFormOpen}><DialogContent className="max-w-md"><DialogHeader><DialogTitle>{shopFormMode === "create" ? "新增店铺" : "编辑店铺"}</DialogTitle></DialogHeader><div className="space-y-4 py-2"><div className="space-y-1.5"><Label>所属品牌 *</Label><Input value={shopForm.customer_name} disabled /></div><div className="space-y-1.5"><Label>店铺名称 *</Label><Input value={shopForm.shop_name} onChange={(event) => setShopForm((current) => ({ ...current, shop_name: event.target.value }))} /></div></div><DialogFooter><Button variant="outline" className="cursor-pointer" onClick={() => setShopFormOpen(false)} disabled={isSavingShop}>取消</Button><Button className="cursor-pointer" disabled={isSavingShop} onClick={() => { const shop_name = shopForm.shop_name.trim(); if (!shop_name) return showMessage("保存失败", "店铺名称不能为空"); void save(async () => { const payload = { ...shopForm, shop_name }; if (shopFormMode === "create") await createGeneralCustomerShop(payload); else if (editingShopId !== null) await updateGeneralCustomerShop(editingShopId, payload) }, setIsSavingShop, () => setShopFormOpen(false)) }}>{isSavingShop ? "保存中..." : "保存"}</Button></DialogFooter></DialogContent></Dialog>
      <Dialog open={unitFormOpen && (unitFormMode === "create" ? canCreate : canEdit)} onOpenChange={setUnitFormOpen}><DialogContent className="max-w-md"><DialogHeader><DialogTitle>{unitFormMode === "create" ? "新增单位" : "编辑单位"}</DialogTitle></DialogHeader><div className="space-y-4 py-2"><div className="space-y-1.5"><Label>单位名称 *</Label><Input value={unitForm.unit_name} onChange={(event) => setUnitForm((current) => ({ ...current, unit_name: event.target.value }))} /></div></div><DialogFooter><Button variant="outline" className="cursor-pointer" onClick={() => setUnitFormOpen(false)} disabled={isSavingUnit}>取消</Button><Button className="cursor-pointer" disabled={isSavingUnit} onClick={() => { const unit_name = unitForm.unit_name.trim(); if (!unit_name) return showMessage("保存失败", "单位名称不能为空"); void save(async () => { const payload = { ...unitForm, unit_name }; if (unitFormMode === "create") await createGeneralCustomerUnit(payload); else if (editingUnitId !== null) await updateGeneralCustomerUnit(editingUnitId, payload) }, setIsSavingUnit, () => setUnitFormOpen(false)) }}>{isSavingUnit ? "保存中..." : "保存"}</Button></DialogFooter></DialogContent></Dialog>
      <ConfirmDialog open={canDelete && deleteBrandTarget !== null} title="确认删除" description={`确定删除品牌 ${deleteBrandTarget?.name}？`} confirmLabel={isDeletingBrand ? "删除中..." : "删除"} variant="destructive" onConfirm={() => { if (!deleteBrandTarget) return; setIsDeletingBrand(true); void deleteGeneralCustomerBrand(deleteBrandTarget.id).then(reload).then(() => setDeleteBrandTarget(null)).catch((error) => showMessage("删除失败", getErrorMessage(error))).finally(() => setIsDeletingBrand(false)) }} onCancel={() => setDeleteBrandTarget(null)} />
      <ConfirmDialog open={canDelete && deleteShopTarget !== null} title={deleteShopTarget?.has_history ? "确认停用" : "确认删除"} description={deleteShopTarget?.has_history ? `店铺 ${deleteShopTarget.shop_name} 已有历史业务。停用后保留店铺、下属单位、历史单据和查账入口，但不能再用于新增业务。` : `确定删除店铺 ${deleteShopTarget?.shop_name}？其下单位会一起删除；如果已有历史业务，系统会改为停用并保留查账入口。`} confirmLabel={isDeletingShop ? "处理中..." : deleteShopTarget?.has_history ? "停用" : "删除"} variant={deleteShopTarget?.has_history ? "default" : "destructive"} onConfirm={() => { void handleShopRemoval() }} onCancel={() => setDeleteShopTarget(null)} />
      <ConfirmDialog open={canEdit && enableShopTarget !== null} title="确认启用" description={`启用店铺 ${enableShopTarget?.shop_name} 后，该店铺及下属单位可以重新用于新增业务。`} confirmLabel={isEnablingShop ? "启用中..." : "启用"} onConfirm={() => { if (!enableShopTarget) return; setIsEnablingShop(true); void setGeneralCustomerShopStatus(enableShopTarget.id, true).then(reload).then(() => setEnableShopTarget(null)).catch((error) => showMessage("启用失败", getErrorMessage(error))).finally(() => setIsEnablingShop(false)) }} onCancel={() => setEnableShopTarget(null)} />
      <ConfirmDialog open={canDelete && deleteUnitTarget !== null} title="确认删除" description={`确定删除单位 ${deleteUnitTarget?.unit_name}？此操作不可撤销。`} confirmLabel={isDeletingUnit ? "删除中..." : "删除"} variant="destructive" onConfirm={() => { if (!deleteUnitTarget) return; setIsDeletingUnit(true); void deleteGeneralCustomerUnit(deleteUnitTarget.id).then(reload).then(() => setDeleteUnitTarget(null)).catch((error) => showMessage("删除失败", getErrorMessage(error))).finally(() => setIsDeletingUnit(false)) }} onCancel={() => setDeleteUnitTarget(null)} />
      <MessageDialog open={messageOpen} title={messageContent.title} description={messageContent.description} onClose={() => setMessageOpen(false)} />
      <CounterpartyLedgerDialog key={ledgerTargetName || "closed"} queryState={ledgerQuery} onQueryChange={setLedgerQuery} open={ledgerTargetName !== null} counterpartyType="customer" name={ledgerTargetName || ""} onOpenChange={(open) => { if (!open) setLedgerTargetName(null) }} />
      <OperationLogDialog module="general_customer" title="一般客户操作日志" open={operationLogOpen} onOpenChange={setOperationLogOpen} />
    </div>
  )
}
