"use client"

import { canViewBrand } from "@/lib/access-groups"
import { useSessionQueryState } from "@/lib/session-query-state"
import { getBusinessDataChangeToken } from "@/lib/business-data-sync"
import { useCrossTabRefresh } from "@/lib/use-cross-tab-refresh"

import { type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ChevronRight, Edit, Eye, GripVertical, History, Plus, Search, Trash2, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { DateRangeControl } from "@/components/ui/date-range-control"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ConfirmDialog, MessageDialog } from "@/components/confirm-dialog"
import { OperationLogDialog } from "@/components/operation-log-dialog"
import { WarehouseInventoryDialog } from "@/components/inventory-admin/warehouse-inventory-dialog"
import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import {
  ApiError,
  createWarehouse,
  createWarehouseBrand,
  deleteWarehouse,
  deleteWarehouseBrand,
  listWarehouseBrands,
  listWarehouseInventorySummary,
  listWarehouses,
  reorderWarehouseBrands,
  reorderWarehouses,
  updateWarehouse,
  updateWarehouseBrand,
  type WarehouseBrandItem,
  type WarehouseItem,
  type WarehouseInventorySummaryItem,
} from "@/lib/api"

type WarehouseForm = {
  brand: string
  name: string
  address: string
  notes: string
}

type DropPlacement = "before" | "after"
type DropTarget = { id: number; placement: DropPlacement }
type DateRange = { start: string; end: string }
type InventorySummaryCache = {
  key: string
  items: WarehouseInventorySummaryItem[]
  savedAt: number
}
const SUMMARY_MAX_AGE_MS = 5 * 60 * 1000
const SUMMARY_RESOURCES = ["inventory", "products", "reference-data"] as const
const EMPTY_SUMMARY: InventorySummaryCache = { key: "", items: [], savedAt: 0 }

function defaultDateRange(): DateRange {
  const now = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
  return { start: `${month}-01`, end: `${month}-${String(now.getDate()).padStart(2, "0")}` }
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

export default function WarehousesPage() {
  const { hasPermission, user } = useAuth()
  const canCreate = canUseFeature(user, "/warehouses", "create", true)
  const canEdit = canUseFeature(user, "/warehouses", "edit", true)
  const canDelete = canUseFeature(user, "/warehouses", "delete", true)
  const canViewInventory = canUseFeature(user, "/warehouses", "inventory", true)
  const fullDirectory = canViewBrand(user, "/warehouses", "all")
  const scope = fullDirectory ? "" : JSON.stringify(Object.entries(user?.page_access ?? {}).filter(([key]) => key.startsWith("/warehouses:brand")))
  const [brands, setBrands] = useSessionQueryState<WarehouseBrandItem[]>("warehouses:brands:v1" + scope, [])
  const [warehouses, setWarehouses] = useSessionQueryState<WarehouseItem[]>("warehouses:items:v1" + scope, [])
  const [directoryLoaded, setDirectoryLoaded] = useSessionQueryState("warehouses:directoryLoaded:v1" + scope, false)
  const [isLoading, setIsLoading] = useState(!directoryLoaded)
  const directoryRequest = useRef(0)
  const [queryInput, setQueryInput] = useSessionQueryState("warehouses:queryInput", "")
  const [query, setQuery] = useSessionQueryState("warehouses:query", "")
  const [selectedBrandId, setSelectedBrandId] = useSessionQueryState<number | null>("warehouses:selectedBrandId", null)
  const [dateRange, setDateRange] = useSessionQueryState<DateRange>("warehouses:dateRange", defaultDateRange)
  const [dateStart, setDateStart] = useSessionQueryState("warehouses:dateStart", dateRange.start)
  const [dateEnd, setDateEnd] = useSessionQueryState("warehouses:dateEnd", dateRange.end)
  const [summaryRevision, setSummaryRevision] = useState(0)
  const [cacheCheckedAt] = useState(() => Date.now())
  const [summary, setSummary] = useSessionQueryState<InventorySummaryCache>("warehouses:inventorySummary:v1" + scope, EMPTY_SUMMARY)
  const [summaryFailure, setSummaryFailure] = useState<{
    key: string
    error: string
  }>({ key: "", error: "" })
  const summaryKey = JSON.stringify([dateRange.start, dateRange.end, getBusinessDataChangeToken(SUMMARY_RESOURCES)])
  const requestKey = `${summaryKey}:${summaryRevision}`
  const summaryFresh = summary.key === summaryKey && summary.savedAt + SUMMARY_MAX_AGE_MS > cacheCheckedAt
  const summaryLoading = canViewInventory && !summaryFresh && summaryFailure.key !== requestKey
  const summaryError = canViewInventory && summaryFailure.key === requestKey ? summaryFailure.error : ""
  const inventoryByWarehouse = useMemo(() => new Map(
    canViewInventory && summaryFresh ? summary.items.map((item) => [item.warehouse_id, item]) : [],
  ), [canViewInventory, summary, summaryFresh])
  const refreshSummary = useCallback(() => {
    setSummary(EMPTY_SUMMARY)
    setSummaryRevision((value) => value + 1)
  }, [setSummary])

  const [brandFormOpen, setBrandFormOpen] = useState(false)
  const [brandFormMode, setBrandFormMode] = useState<"create" | "edit">("create")
  const [brandName, setBrandName] = useState("")
  const [editingBrandId, setEditingBrandId] = useState<number | null>(null)
  const [isSavingBrand, setIsSavingBrand] = useState(false)
  const [deleteBrandTarget, setDeleteBrandTarget] = useState<WarehouseBrandItem | null>(null)
  const [isDeletingBrand, setIsDeletingBrand] = useState(false)

  const [warehouseFormOpen, setWarehouseFormOpen] = useState(false)
  const [warehouseFormMode, setWarehouseFormMode] = useState<"create" | "edit">("create")
  const [warehouseForm, setWarehouseForm] = useState<WarehouseForm>({ brand: "", name: "", address: "", notes: "" })
  const [editingWarehouseId, setEditingWarehouseId] = useState<number | null>(null)
  const [isSavingWarehouse, setIsSavingWarehouse] = useState(false)
  const [deleteWarehouseTarget, setDeleteWarehouseTarget] = useState<WarehouseItem | null>(null)
  const [inventoryWarehouse, setInventoryWarehouse] = useState<WarehouseItem | null>(null)
  const [isDeletingWarehouse, setIsDeletingWarehouse] = useState(false)
  const [draggedBrandId, setDraggedBrandId] = useState<number | null>(null)
  const [draggedWarehouseId, setDraggedWarehouseId] = useState<number | null>(null)
  const [brandDropTarget, setBrandDropTarget] = useState<DropTarget | null>(null)
  const [warehouseDropTarget, setWarehouseDropTarget] = useState<DropTarget | null>(null)
  const [isReordering, setIsReordering] = useState(false)

  const [operationLogOpen, setOperationLogOpen] = useState(false)
  const [messageOpen, setMessageOpen] = useState(false)
  const [messageContent, setMessageContent] = useState({ title: "", description: "" })

  const load = useCallback((refreshInventory = true) => {
    const requestId = ++directoryRequest.current
    return Promise.all([listWarehouseBrands(), listWarehouses()]).then(([brandResponse, warehouseResponse]) => {
      if (directoryRequest.current !== requestId) return
      setBrands(brandResponse.items)
      setWarehouses(warehouseResponse.items)
      setDirectoryLoaded(true)
      if (refreshInventory) {
        setSummary(EMPTY_SUMMARY)
        setSummaryRevision((value) => value + 1)
      }
    }).catch((error: unknown) => {
      if (directoryRequest.current !== requestId) return
      setBrands([])
      setWarehouses([])
      setMessageContent({ title: "加载失败", description: getErrorMessage(error) })
      setMessageOpen(true)
    }).finally(() => {
      if (directoryRequest.current === requestId) setIsLoading(false)
    })
  }, [setBrands, setDirectoryLoaded, setSummary, setWarehouses])

  useCrossTabRefresh(SUMMARY_RESOURCES, () => {
    refreshSummary()
    void load(false)
  }, brandFormOpen || warehouseFormOpen || deleteBrandTarget !== null || deleteWarehouseTarget !== null || inventoryWarehouse !== null)

  useEffect(() => {
    void load(false)
    return () => { directoryRequest.current += 1 }
  }, [load])

  useEffect(() => {
    if (!canViewInventory || summaryFresh) return
    const controller = new AbortController()
    let cancelled = false
    void listWarehouseInventorySummary({
      date_start: dateRange.start || undefined,
      date_end: dateRange.end || undefined,
    }, controller.signal).then((response) => {
      if (!cancelled) {
        setSummary({ key: summaryKey, items: response.items, savedAt: Date.now() })
        setSummaryFailure({ key: "", error: "" })
      }
    }).catch((error: unknown) => {
      if (!cancelled) setSummaryFailure({ key: requestKey, error: getErrorMessage(error) })
    })
    return () => { cancelled = true; controller.abort() }
  }, [canViewInventory, dateRange.start, dateRange.end, requestKey, setSummary, summaryFresh, summaryKey])

  const submitDates = () => {
    setDateRange({ start: dateStart, end: dateEnd })
    refreshSummary()
  }

  const clearDates = () => {
    setDateStart("")
    setDateEnd("")
    setDateRange({ start: "", end: "" })
    refreshSummary()
  }

  const filteredBrands = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return brands
    return brands.filter((brand) => [brand.name, ...warehouses.filter((warehouse) => warehouse.brand === brand.name).map((warehouse) => warehouse.name)]
      .some((value) => value.toLowerCase().includes(term)))
  }, [brands, query, warehouses])

  const activeBrand = useMemo(() => {
    if (filteredBrands.length === 0) return null
    return filteredBrands.find((brand) => brand.id === selectedBrandId) ?? filteredBrands[0]
  }, [filteredBrands, selectedBrandId])

  useEffect(() => {
    if (isLoading) return
    if (filteredBrands.length === 0) {
      if (selectedBrandId !== null) setSelectedBrandId(null)
      return
    }
    if (!selectedBrandId || !filteredBrands.some((brand) => brand.id === selectedBrandId)) {
      setSelectedBrandId(filteredBrands[0].id)
    }
  }, [filteredBrands, isLoading, selectedBrandId, setSelectedBrandId])

  const visibleWarehouses = useMemo(() => (
    activeBrand ? warehouses.filter((warehouse) => warehouse.brand === activeBrand.name) : []
  ), [activeBrand, warehouses])

  const showMessage = (title: string, description: string) => {
    setMessageContent({ title, description })
    setMessageOpen(true)
  }

  const openCreateBrand = () => {
    setBrandFormMode("create")
    setBrandName("")
    setEditingBrandId(null)
    setBrandFormOpen(true)
  }

  const openEditBrand = (brand: WarehouseBrandItem) => {
    setBrandFormMode("edit")
    setBrandName(brand.name)
    setEditingBrandId(brand.id)
    setBrandFormOpen(true)
  }

  const openCreateWarehouse = () => {
    if (!activeBrand) return
    setWarehouseFormMode("create")
    setWarehouseForm({ brand: activeBrand.name, name: "", address: "", notes: "" })
    setEditingWarehouseId(null)
    setWarehouseFormOpen(true)
  }

  const openEditWarehouse = (warehouse: WarehouseItem) => {
    setWarehouseFormMode("edit")
    setWarehouseForm({
      brand: warehouse.brand || activeBrand?.name || "",
      name: warehouse.name,
      address: warehouse.address || "",
      notes: warehouse.notes || "",
    })
    setEditingWarehouseId(warehouse.id)
    setWarehouseFormOpen(true)
  }

  const handleSaveBrand = async () => {
    const name = brandName.trim()
    if (!name) return showMessage("保存失败", "品牌名称不能为空")
    setIsSavingBrand(true)
    try {
      const result = brandFormMode === "create"
        ? await createWarehouseBrand({ name })
        : editingBrandId !== null
          ? await updateWarehouseBrand(editingBrandId, { name })
          : null
      if (result) setSelectedBrandId(result.item.id)
      setBrandFormOpen(false)
      setIsLoading(true)
      await load()
    } catch (error) {
      showMessage("保存失败", getErrorMessage(error))
    } finally {
      setIsSavingBrand(false)
    }
  }

  const handleSaveWarehouse = async () => {
    const name = warehouseForm.name.trim()
    const brand = warehouseForm.brand.trim()
    if (!brand) return showMessage("保存失败", "请先选择所属品牌")
    if (!name) return showMessage("保存失败", "仓库名称不能为空")
    setIsSavingWarehouse(true)
    try {
      const payload = { ...warehouseForm, brand, name }
      if (warehouseFormMode === "create") {
        await createWarehouse(payload)
      } else if (editingWarehouseId !== null) {
        await updateWarehouse(editingWarehouseId, payload)
      }
      setWarehouseFormOpen(false)
      setIsLoading(true)
      await load()
    } catch (error) {
      showMessage("保存失败", getErrorMessage(error))
    } finally {
      setIsSavingWarehouse(false)
    }
  }

  const handleDeleteBrand = async () => {
    if (!deleteBrandTarget) return
    setIsDeletingBrand(true)
    try {
      await deleteWarehouseBrand(deleteBrandTarget.id)
      setDeleteBrandTarget(null)
      setIsLoading(true)
      await load()
    } catch (error) {
      showMessage("删除失败", getErrorMessage(error))
    } finally {
      setIsDeletingBrand(false)
    }
  }

  const handleDeleteWarehouse = async () => {
    if (!deleteWarehouseTarget) return
    setIsDeletingWarehouse(true)
    try {
      await deleteWarehouse(deleteWarehouseTarget.id)
      setDeleteWarehouseTarget(null)
      setIsLoading(true)
      await load()
    } catch (error) {
      showMessage("删除失败", getErrorMessage(error))
    } finally {
      setIsDeletingWarehouse(false)
    }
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
      await reorderWarehouseBrands(nextBrands.map((brand) => brand.id))
    } catch (error) {
      setBrands(brands)
      showMessage("排序保存失败", getErrorMessage(error))
    } finally {
      setIsReordering(false)
    }
  }

  const handleWarehouseDrop = async (targetId: number, placement: DropPlacement) => {
    if (isReordering || !activeBrand || draggedWarehouseId === null || draggedWarehouseId === targetId) return
    const nextGroup = moveById(visibleWarehouses, draggedWarehouseId, targetId, placement)
    setDraggedWarehouseId(null)
    setWarehouseDropTarget(null)
    if (nextGroup === visibleWarehouses) return
    const groupIds = new Set(nextGroup.map((warehouse) => warehouse.id))
    let groupIndex = 0
    const nextWarehouses = warehouses.map((warehouse) => (
      groupIds.has(warehouse.id) ? nextGroup[groupIndex++] : warehouse
    ))
    setWarehouses(nextWarehouses)
    setIsReordering(true)
    try {
      await reorderWarehouses(activeBrand.name, nextGroup.map((warehouse) => warehouse.id))
    } catch (error) {
      setWarehouses(warehouses)
      showMessage("排序保存失败", getErrorMessage(error))
    } finally {
      setIsReordering(false)
    }
  }

  return (
    <div className="app-page">
      <div className="app-content">
        <div className="page-header">
          <div className="flex items-center gap-3">
            <h1 className="page-title">仓库管理</h1>
            <span className="rounded-full border border-border bg-muted/45 px-3 py-1 text-sm text-muted-foreground tabular-nums">{warehouses.length} 个仓库</span>
          </div>
          {canUseFeature(user, "/warehouses", "logs", true) && <Button size="sm" variant="outline" onClick={() => setOperationLogOpen(true)} className="cursor-pointer">
            <History className="h-4 w-4" />
            <span className="ml-1.5">操作日志</span>
          </Button>}
          <div className="flex w-full flex-wrap items-end gap-3 border-t border-border pt-4">
            <DateRangeControl label="日期范围" size="sm" start={dateStart} end={dateEnd} onStartChange={setDateStart} onEndChange={setDateEnd} />
            <Button type="button" size="sm" className="cursor-pointer" onClick={submitDates}><Search className="size-4" /><span className="ml-1.5">查询</span></Button>
            <Button type="button" size="sm" variant="outline" className="cursor-pointer" onClick={clearDates}><X className="size-4" /><span className="ml-1.5">清空</span></Button>
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <section className="surface-panel p-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-medium text-foreground">品牌</p>
              <Button size="sm" onClick={openCreateBrand} disabled={!canCreate || !fullDirectory} className="cursor-pointer">
                <Plus className="h-4 w-4" />
                <span className="ml-1.5">新增品牌</span>
              </Button>
            </div>
            <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); setQuery(queryInput.trim()) }}>
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={queryInput} onChange={(event) => setQueryInput(event.target.value)} placeholder="搜索品牌或仓库" className="pl-9" />
              </div>
              {(query || queryInput) && <Button type="button" size="icon" variant="outline" className="cursor-pointer" aria-label="清空搜索" onClick={() => { setQuery(""); setQueryInput("") }}><X className="h-4 w-4" /></Button>}
            </form>
            <div className="mt-3 space-y-1.5">
              {isLoading && <div className="rounded-xl border border-border bg-card px-3 py-10 text-center text-sm text-muted-foreground">加载中...</div>}
              {!isLoading && filteredBrands.length === 0 && <div className="rounded-xl border border-border bg-card px-3 py-10 text-center text-sm text-muted-foreground">{query ? "暂无匹配品牌" : "暂无品牌数据"}</div>}
              {!isLoading && filteredBrands.map((brand) => {
                const selected = brand.id === activeBrand?.id
                return (
                  <div
                    key={brand.id}
                    onDragOver={(event) => {
                      if (draggedBrandId === null || draggedBrandId === brand.id) return
                      event.preventDefault()
                      const nextTarget = { id: brand.id, placement: dropPlacement(event) }
                      setBrandDropTarget((current) => current?.id === nextTarget.id && current.placement === nextTarget.placement ? current : nextTarget)
                    }}
                    onDrop={(event) => { event.preventDefault(); void handleBrandDrop(brand.id, brandDropTarget?.id === brand.id ? brandDropTarget.placement : "before") }}
                    onDragEnd={() => { setDraggedBrandId(null); setBrandDropTarget(null) }}
                    className={`group relative flex items-center gap-1 overflow-hidden rounded-xl border px-2 py-2 shadow-xs transition-all duration-150 ${selected ? "border-foreground bg-muted/70 shadow-sm ring-1 ring-foreground/10" : "border-border bg-card hover:-translate-y-px hover:border-foreground/25 hover:bg-muted/45 hover:shadow-sm"} ${draggedBrandId === brand.id ? "scale-[0.98] opacity-45" : ""} ${brandDropTarget?.id === brand.id && draggedBrandId !== brand.id ? brandDropTarget.placement === "before" ? "translate-y-2" : "-translate-y-2" : ""}`}
                  >
                    <span aria-hidden="true" className={`absolute inset-y-2 left-0 w-1 rounded-r-full bg-foreground ${selected ? "opacity-100" : "opacity-0 group-hover:opacity-25"}`} />
                    {brandDropTarget?.id === brand.id && draggedBrandId !== brand.id && <span aria-hidden="true" className={`pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary shadow-sm ${brandDropTarget.placement === "before" ? "top-0" : "bottom-0"}`} />}
                    <button
                      type="button"
                      draggable={fullDirectory && canEdit && !isReordering}
                      onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; setBrandDropTarget(null); setDraggedBrandId(brand.id) }}
                      className="relative flex size-8 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing"
                      aria-label={`拖拽排序品牌 ${brand.name}`}
                      title="拖拽排序"
                    >
                      <GripVertical className="h-4 w-4" />
                    </button>
                    <button type="button" aria-pressed={selected} onClick={() => setSelectedBrandId(brand.id)} className="relative flex min-h-8 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-lg px-1.5 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/35">
                      <span className="truncate font-medium text-foreground">{brand.name}</span>
                      <span className={`flex shrink-0 items-center gap-1.5 rounded-full px-1.5 py-0.5 text-xs ${selected ? "bg-background text-foreground shadow-xs" : "text-muted-foreground"}`}>
                        <span>{brand.warehouse_count} 个</span>
                        <ChevronRight className="h-4 w-4" />
                      </span>
                    </button>
                    <Button variant="ghost" size="icon" onClick={() => openEditBrand(brand)} disabled={!canEdit} className="relative h-8 w-8 cursor-pointer" aria-label={`编辑品牌 ${brand.name}`}><Edit className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" onClick={() => setDeleteBrandTarget(brand)} disabled={!canDelete} className="relative h-8 w-8 cursor-pointer" aria-label={`删除品牌 ${brand.name}`}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  </div>
                )
              })}
            </div>
          </section>

          <section className="surface-panel p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium text-foreground">{activeBrand?.name || "请选择品牌"}</p>
                  {activeBrand && <span className="rounded-full border border-border bg-muted/45 px-2.5 py-0.5 text-xs text-muted-foreground tabular-nums">{visibleWarehouses.length} 个仓库</span>}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">库存期间：{dateRange.start || "最早"} 至 {dateRange.end || "当前"}</p>
              </div>
              <Button size="sm" onClick={openCreateWarehouse} disabled={!canCreate || !activeBrand} className="cursor-pointer"><Plus className="h-4 w-4" /><span className="ml-1.5">新增仓库</span></Button>
            </div>
            {summaryError && <p role="alert" className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">库存汇总加载失败：{summaryError}，请点击查询重试。</p>}
            <div className="mt-3 table-panel overflow-hidden">
              <div className="overflow-x-auto">
                <table className="min-w-[560px] w-full text-sm" aria-busy={isLoading || summaryLoading}>
                  <thead><tr className="table-head-row"><th className="w-12 px-2 py-3 font-medium"><span className="sr-only">排序</span></th><th className="px-4 py-3 text-left font-medium">仓库名称</th><th className="px-4 py-3 text-right font-medium">期初库存</th><th className="px-4 py-3 text-right font-medium">期末库存</th><th className="w-32 px-4 py-3 font-medium">操作</th></tr></thead>
                  <tbody className="divide-y divide-border">
                    {isLoading && <tr><td colSpan={5} className="px-4 py-12 text-center text-muted-foreground">加载中...</td></tr>}
                    {!isLoading && !activeBrand && <tr><td colSpan={5} className="px-4 py-12 text-center text-muted-foreground">请先新增或选择品牌</td></tr>}
                    {!isLoading && activeBrand && visibleWarehouses.length === 0 && <tr><td colSpan={5} className="px-4 py-12 text-center text-muted-foreground">该品牌暂无仓库</td></tr>}
                    {!isLoading && visibleWarehouses.map((warehouse) => (
                      <tr
                        key={warehouse.id}
                        onDragOver={(event) => {
                          if (draggedWarehouseId === null || draggedWarehouseId === warehouse.id) return
                          event.preventDefault()
                          const nextTarget = { id: warehouse.id, placement: dropPlacement(event) }
                          setWarehouseDropTarget((current) => current?.id === nextTarget.id && current.placement === nextTarget.placement ? current : nextTarget)
                        }}
                        onDrop={(event) => { event.preventDefault(); void handleWarehouseDrop(warehouse.id, warehouseDropTarget?.id === warehouse.id ? warehouseDropTarget.placement : "before") }}
                        onDragEnd={() => { setDraggedWarehouseId(null); setWarehouseDropTarget(null) }}
                        className={`table-row transition-all duration-150 ${draggedWarehouseId === warehouse.id ? "opacity-40" : ""} ${warehouseDropTarget?.id === warehouse.id && draggedWarehouseId !== warehouse.id ? warehouseDropTarget.placement === "before" ? "border-t-2 border-primary bg-primary/5 translate-y-2" : "border-b-2 border-primary bg-primary/5 -translate-y-2" : ""}`}
                      >
                        <td className="px-2 py-2.5"><button type="button" draggable={canEdit && !isReordering} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; setWarehouseDropTarget(null); setDraggedWarehouseId(warehouse.id) }} className="flex size-8 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing" aria-label={`拖拽排序仓库 ${warehouse.name}`} title="拖拽排序"><GripVertical className="h-4 w-4" /></button></td>
                        <td className="px-4 py-2.5 font-medium">{warehouse.name}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{summaryLoading ? <span className="text-muted-foreground">加载中…</span> : inventoryByWarehouse.get(warehouse.id)?.beginning_qty ?? "—"}</td>
                        <td className="px-4 py-2.5 text-right font-medium tabular-nums">{summaryLoading ? <span className="text-muted-foreground">加载中…</span> : inventoryByWarehouse.get(warehouse.id)?.ending_qty ?? "—"}</td>
                        <td className="px-4 py-2.5"><div className="flex items-center gap-0.5"><Button variant="ghost" size="icon" onClick={() => setInventoryWarehouse(warehouse)} disabled={!canViewInventory} className="cursor-pointer" aria-label={`查看仓库 ${warehouse.name} 库存`} title="查看库存"><Eye className="h-4 w-4" /></Button><Button variant="ghost" size="icon" onClick={() => openEditWarehouse(warehouse)} disabled={!canEdit} className="cursor-pointer" aria-label={`编辑仓库 ${warehouse.name}`}><Edit className="h-4 w-4" /></Button><Button variant="ghost" size="icon" onClick={() => setDeleteWarehouseTarget(warehouse)} disabled={!canDelete} className="cursor-pointer" aria-label={`删除仓库 ${warehouse.name}`}><Trash2 className="h-4 w-4 text-destructive" /></Button></div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      </div>

      <Dialog open={brandFormOpen && (brandFormMode === "create" ? canCreate : canEdit)} onOpenChange={setBrandFormOpen}><DialogContent className="max-w-md"><DialogHeader><DialogTitle>{brandFormMode === "create" ? "新增品牌" : "编辑品牌"}</DialogTitle></DialogHeader><div className="space-y-1.5 py-2"><Label htmlFor="warehouse-brand-name">品牌 *</Label><Input id="warehouse-brand-name" value={brandName} onChange={(event) => setBrandName(event.target.value)} placeholder="例如：千百度" /></div><DialogFooter><Button variant="outline" onClick={() => setBrandFormOpen(false)} disabled={isSavingBrand} className="cursor-pointer">取消</Button><Button onClick={handleSaveBrand} disabled={isSavingBrand} className="cursor-pointer">{isSavingBrand ? "保存中..." : "保存"}</Button></DialogFooter></DialogContent></Dialog>
      <Dialog open={warehouseFormOpen && (warehouseFormMode === "create" ? canCreate : canEdit)} onOpenChange={setWarehouseFormOpen}><DialogContent className="max-w-md"><DialogHeader><DialogTitle>{warehouseFormMode === "create" ? "新增仓库" : "编辑仓库"}</DialogTitle></DialogHeader><div className="space-y-4 py-2"><div className="space-y-1.5"><Label htmlFor="warehouse-brand">所属品牌 *</Label><Input id="warehouse-brand" value={warehouseForm.brand} disabled /></div><div className="space-y-1.5"><Label htmlFor="warehouse-name">仓库名称 *</Label><Input id="warehouse-name" value={warehouseForm.name} onChange={(event) => setWarehouseForm((current) => ({ ...current, name: event.target.value }))} placeholder="仓库名称" /></div><div className="space-y-1.5"><Label htmlFor="warehouse-address">地址</Label><Input id="warehouse-address" value={warehouseForm.address} onChange={(event) => setWarehouseForm((current) => ({ ...current, address: event.target.value }))} placeholder="仓库地址" /></div><div className="space-y-1.5"><Label htmlFor="warehouse-notes">备注</Label><Input id="warehouse-notes" value={warehouseForm.notes} onChange={(event) => setWarehouseForm((current) => ({ ...current, notes: event.target.value }))} placeholder="备注" /></div></div><DialogFooter><Button variant="outline" onClick={() => setWarehouseFormOpen(false)} disabled={isSavingWarehouse} className="cursor-pointer">取消</Button><Button onClick={handleSaveWarehouse} disabled={isSavingWarehouse} className="cursor-pointer">{isSavingWarehouse ? "保存中..." : "保存"}</Button></DialogFooter></DialogContent></Dialog>

      <ConfirmDialog open={canDelete && deleteBrandTarget !== null} title="确认删除" description={`确定删除品牌 ${deleteBrandTarget?.name}？该品牌下的仓库需要先调整或删除。`} confirmLabel={isDeletingBrand ? "删除中..." : "删除"} variant="destructive" onConfirm={handleDeleteBrand} onCancel={() => setDeleteBrandTarget(null)} />
      <ConfirmDialog open={canDelete && deleteWarehouseTarget !== null} title="确认删除" description={`确定删除仓库 ${deleteWarehouseTarget?.name}？此操作不可撤销。`} confirmLabel={isDeletingWarehouse ? "删除中..." : "删除"} variant="destructive" onConfirm={handleDeleteWarehouse} onCancel={() => setDeleteWarehouseTarget(null)} />
      {canViewInventory && inventoryWarehouse && <WarehouseInventoryDialog key={`${inventoryWarehouse.id}:${dateRange.start}:${dateRange.end}`} warehouse={inventoryWarehouse} open initialDateRange={dateRange} canExport={canUseFeature(user, "/warehouses", "export", hasPermission("inventory.export"))} onOpenChange={(nextOpen) => { if (!nextOpen) { setInventoryWarehouse(null); refreshSummary() } }} />}
      <MessageDialog open={messageOpen} title={messageContent.title} description={messageContent.description} onClose={() => setMessageOpen(false)} />
      <OperationLogDialog module="warehouse" title="仓库管理操作日志" open={operationLogOpen} onOpenChange={setOperationLogOpen} />
    </div>
  )
}
