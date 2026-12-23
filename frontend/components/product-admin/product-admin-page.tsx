"use client"

import { useSessionQueryState } from "@/lib/session-query-state"
import { useCrossTabRefresh } from "@/lib/use-cross-tab-refresh"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import { RotateCcw, Trash2, X } from "lucide-react"

import { canViewBrand } from "@/lib/access-groups"
import { useAuth } from "@/components/auth/auth-provider"
import { canUseFeature } from "@/lib/feature-access"
import { ConfirmDialog, MessageDialog } from "@/components/confirm-dialog"
import { OperationLogDialog } from "@/components/operation-log-dialog"
import { RecycleBinPagination } from "@/components/recycle-bin-page-jump"
import { ProductDetailDialog } from "@/components/product-admin/product-detail-dialog"
import { ProductCopywritingDialog } from "@/components/product-admin/product-copywriting-dialog"
import { ProductFormDialog } from "@/components/product-admin/product-form-dialog"
import { ProductTable } from "@/components/product-admin/product-table"
import { ProductTabs } from "@/components/product-admin/product-tabs"
import { ProductToolbar } from "@/components/product-admin/product-toolbar"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Tabs, TabsContent } from "@/components/ui/tabs"

import { PRODUCT_ARCHIVE_BRANDS, resolveProductArchiveBrands, type ProductArchiveBrandKey, type ProductArchiveRecordBrandKey } from "@/lib/brands"
import { ApiError, batchDeleteProducts, deleteProduct, getProductSearchOptions, listProductArchiveBrands, listProductRecycleBin, listProductSelectionIds, listProducts, permanentlyDeleteProduct, restoreProductFromRecycleBin, type ProductDeleteTarget, type ProductSearchOptions, type SupplierBrandItem } from "@/lib/api"
import type { ProductListItem, ProductRecycleItem } from "@/lib/types"
import { productAttributeFilter, productAttributeValues } from "@/lib/product-attribute-filters"

const DEFAULT_BRAND = "all"
const PAGE_SIZES = [10, 50, 100]
const EMPTY_SEARCH_OPTIONS: ProductSearchOptions = { years: [], seasons: [], product_names: [] }
const ProductBarcodeSearchDialog = dynamic(() => import("@/components/product-admin/product-barcode-search-dialog").then((module) => module.ProductBarcodeSearchDialog))

const isAllBrand = (b: ProductArchiveBrandKey) => b === "all"

function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) {
    return error.message || `请求失败（${error.status}）`
  }

  if (error instanceof Error) {
    return error.message
  }

  return "加载商品数据时发生未知错误"
}

export function ProductAdminPage() {
  const { hasPermission, user } = useAuth()
  const [preferredBrand, setBrand] = useSessionQueryState<ProductArchiveBrandKey>("products:brand", DEFAULT_BRAND)
  const [managedBrands, setManagedBrands] = useState<SupplierBrandItem[]>([])
  const productArchiveBrands = resolveProductArchiveBrands(managedBrands).filter(item => canViewBrand(user, "/products", item.key))
  const brand = productArchiveBrands.find(item => item.key === preferredBrand)?.key ?? productArchiveBrands[0]?.key ?? ""
  const [appliedRouteContext, setAppliedRouteContext] = useSessionQueryState("products:routeContext", "")
  const routeContextInitializedRef = useRef(false)
  const [routeContextReady, setRouteContextReady] = useState(false)
  const [year, setYear] = useSessionQueryState("products:year", "")
  const [yearInput, setYearInput] = useSessionQueryState("products:yearInput", "")
  const [seasonInput, setSeasonInput] = useSessionQueryState("products:seasonInput", "")
  const [season, setSeason] = useSessionQueryState("products:season", "")
  const [productNameInput, setProductNameInput] = useSessionQueryState("products:productNameInput", "")
  const [productName, setProductName] = useSessionQueryState("products:productName", "")
  const [supplierNameInput, setSupplierNameInput] = useSessionQueryState("products:supplierNameInput", "")
  const [supplierName, setSupplierName] = useSessionQueryState("products:supplierName", "")
  const [supplierNameValues, setSupplierNameValues] = useSessionQueryState<string[]>("products:supplierNameValues", () => productAttributeValues(supplierName))
  const [yearValues, setYearValues] = useSessionQueryState<string[]>("products:yearValues", () => productAttributeValues(year))
  const [seasonValues, setSeasonValues] = useSessionQueryState<string[]>("products:seasonValues", () => productAttributeValues(season))
  const [productNameValues, setProductNameValues] = useSessionQueryState<string[]>("products:productNameValues", () => productAttributeValues(productName))
  const [searchOptions, setSearchOptions] = useState<{ brand: string; values: ProductSearchOptions } | null>(null)
  const attributeOptions = searchOptions?.brand === brand ? searchOptions.values : EMPTY_SEARCH_OPTIONS
  const availableYears = useMemo(() => [...new Set(attributeOptions.years.flatMap((value) => {
    const prefix = value.match(/^\d+/)?.[0]
    return prefix ? [prefix.length === 2 ? `20${prefix}` : prefix] : []
  }))].sort(), [attributeOptions.years])
  const [searchInput, setSearchInput] = useSessionQueryState("products:searchInput", "")
  const [submittedQuery, setSubmittedQuery] = useSessionQueryState("products:submittedQuery", "")
  const [skuPrefixInput, setSkuPrefixInput] = useSessionQueryState("products:skuPrefixInput", "")
  const [submittedSkuPrefix, setSubmittedSkuPrefix] = useSessionQueryState("products:submittedSkuPrefix", "")
  const [page, setPage] = useSessionQueryState("products:page", 1)
  const [pageSize, setPageSize] = useSessionQueryState("products:pageSize", PAGE_SIZES[0])
  const [reloadToken, setReloadToken] = useState(0)
  const [items, setItems] = useState<ProductListItem[]>([])
  const [total, setTotal] = useState(0)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<"create" | "edit">("create")
  const [selectedItem, setSelectedItem] = useState<ProductListItem | null>(null)
  const [detailItem, setDetailItem] = useState<ProductListItem | null>(null)
  const [detailTab, setDetailTab] = useState<"details" | "quality">("details")
  const [copywritingItem, setCopywritingItem] = useState<ProductListItem | null>(null)
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null)
  const [operationLogOpen, setOperationLogOpen] = useState(false)
  const [barcodeSearchOpen, setBarcodeSearchOpen] = useState(false)
  const [archiveBrandsReady, setArchiveBrandsReady] = useState(false)
  const [recycleOpen, setRecycleOpen] = useState(false)
  const [recycleBrand, setRecycleBrand] = useState<ProductArchiveBrandKey | "all">("all")
  const [recycleItems, setRecycleItems] = useState<ProductRecycleItem[]>([])
  const [recycleTotal, setRecycleTotal] = useState(0)
  const [recyclePage, setRecyclePage] = useState(1)
  const [isRecycleLoading, setIsRecycleLoading] = useState(false)
  const [recycleActionItem, setRecycleActionItem] = useState<ProductRecycleItem | null>(null)
  const [recycleAction, setRecycleAction] = useState<"restore" | "permanent_delete" | null>(null)
  const [isRecycleActioning, setIsRecycleActioning] = useState(false)

  // Selection state
  const [selectedProducts, setSelectedProducts] = useState<Map<string, ProductDeleteTarget>>(() => new Map())
  const [isSelectingAll, setIsSelectingAll] = useState(false)
  const [isAllMatchingSelected, setIsAllMatchingSelected] = useState(false)
  const selectionRequestRef = useRef(0)

  // ConfirmDialog state
  const [deleteTarget, setDeleteTarget] = useState<ProductListItem | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)

  // Batch delete confirm state
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [isBatchDeleting, setIsBatchDeleting] = useState(false)
  const [batchDeleteTargets, setBatchDeleteTargets] = useState<ProductDeleteTarget[]>([])
  const batchDeleteInFlightRef = useRef(false)
  const selectionFilters = useMemo(() => ({
    brand,
    year: year || undefined,
    query: submittedQuery || undefined,
    skuPrefix: submittedSkuPrefix || undefined,
    season: season || undefined,
    productName: productName || undefined,
    supplierName: supplierName || undefined,
  }), [brand, year, submittedQuery, submittedSkuPrefix, season, productName, supplierName])

  const clearSelection = useCallback(() => {
    selectionRequestRef.current += 1
    setSelectedProducts(new Map())
    setIsAllMatchingSelected(false)
    setIsSelectingAll(false)
    setBatchDeleteOpen(false)
    setBatchDeleteTargets([])
  }, [])

  // MessageDialog state
  const [messageOpen, setMessageOpen] = useState(false)
  const [messageContent, setMessageContent] = useState({ title: "", description: "" })

  useCrossTabRefresh(["products", "reference-data"], () => {
    setReloadToken((current) => current + 1)
  }, isDialogOpen || isDeleting || isBatchDeleting || batchDeleteOpen || deleteTarget !== null)

  useEffect(() => {
    if (routeContextInitializedRef.current) return
    const params = new URLSearchParams(window.location.search)
    const nextBrand = params.get("brand")
    if (nextBrand && !PRODUCT_ARCHIVE_BRANDS.some((item) => item.key === nextBrand) && !archiveBrandsReady) return
    routeContextInitializedRef.current = true
    if (window.location.search && appliedRouteContext === window.location.search) {
      setRouteContextReady(true)
      return
    }
    setAppliedRouteContext(window.location.search)
    const nextQuery = params.get("query") || ""
    if (nextBrand && (PRODUCT_ARCHIVE_BRANDS.some((item) => item.key === nextBrand) || managedBrands.some((item) => item.code === nextBrand))) {
      setBrand(nextBrand)
    }
    if (nextQuery) {
      setSearchInput(nextQuery)
      setSubmittedQuery(nextQuery)
    }
    if (nextBrand || nextQuery) setPage(1)
    setRouteContextReady(true)
  }, [appliedRouteContext, archiveBrandsReady, managedBrands, setAppliedRouteContext, setBrand, setPage, setSearchInput, setSubmittedQuery])

  useEffect(() => {
    if (!routeContextReady || !brand) return
    let cancelled = false
    async function loadSearchOptions() {
      try {
        const values = await getProductSearchOptions(brand)
        if (!cancelled) setSearchOptions({ brand, values })
      } catch {
        if (!cancelled) setSearchOptions({ brand, values: EMPTY_SEARCH_OPTIONS })
      }
    }
    void loadSearchOptions()
    return () => { cancelled = true }
  }, [brand, reloadToken, routeContextReady])

  useEffect(() => {
    let cancelled = false

    void listProductArchiveBrands()
      .then((response) => {
        if (!cancelled) setManagedBrands(response.items)
      })
      .catch(() => {
        if (!cancelled) setManagedBrands([])
      })
      .finally(() => {
        if (!cancelled) setArchiveBrandsReady(true)
      })

    return () => {
      cancelled = true
    }
  }, [reloadToken])

  useEffect(() => {
    let cancelled = false

    async function loadProducts() {
      if (!routeContextReady || !brand) return
      setIsLoading(true)
      setError(null)

      try {
        const response = await listProducts({
          brand,
          page,
          pageSize: pageSize,
          query: submittedQuery || undefined,
          skuPrefix: submittedSkuPrefix || undefined,
          year: year || undefined,
          season: season || undefined,
          productName: productName || undefined,
          supplierName: supplierName || undefined,
        })

        if (cancelled) {
          return
        }

        setItems(response.items)
        setTotal(response.total)
        setDetailItem((current) => current
          ? response.items.find((item) => item.brand === current.brand && item.id === current.id) ?? current
          : null)
      } catch (loadError) {
        if (cancelled) {
          return
        }

        setItems([])
        setTotal(0)
        setError(getErrorMessage(loadError))
      } finally {
        if (!cancelled) {
          setIsLoading(false)
        }
      }
    }

    void loadProducts()

    return () => {
      cancelled = true
    }
  }, [brand, year, season, productName, supplierName, page, pageSize, reloadToken, routeContextReady, submittedQuery, submittedSkuPrefix])

  useEffect(() => () => { selectionRequestRef.current += 1 }, [selectionFilters])

  const handleSaved = async () => {
    setReloadToken((current) => current + 1)
  }

  const handleDeleteRequest = useCallback((item: ProductListItem) => {
    setDeleteTarget(item)
  }, [])

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return

    setIsDeleting(true)
    try {
      await deleteProduct(deleteTarget.brand as ProductArchiveRecordBrandKey, deleteTarget.id)
      setIsAllMatchingSelected(false)
      setSelectedProducts((prev) => {
        const next = new Map(prev)
        next.delete(`${deleteTarget.brand}:${deleteTarget.id}`)
        return next
      })
      setReloadToken((current) => current + 1)
    } catch (deleteError) {
      setMessageContent({ title: "删除失败", description: getErrorMessage(deleteError) })
      setMessageOpen(true)
    } finally {
      setIsDeleting(false)
      setDeleteTarget(null)
    }
  }

  const showMessage = useCallback((title: string, description: string) => {
    setMessageContent({ title, description })
    setMessageOpen(true)
  }, [])

  const loadRecycleBin = useCallback(async () => {
    setIsRecycleLoading(true)
    try {
      const response = await listProductRecycleBin({
        brand: recycleBrand === "all" ? undefined : recycleBrand,
        page: recyclePage,
        pageSize: 20,
      })
      setRecycleItems(response.items)
      setRecycleTotal(response.total)
    } catch (loadError) {
      setRecycleItems([])
      setRecycleTotal(0)
      showMessage("回收站加载失败", getErrorMessage(loadError))
    } finally {
      setIsRecycleLoading(false)
    }
  }, [recycleBrand, recyclePage, showMessage])

  useEffect(() => {
    if (recycleOpen) void loadRecycleBin()
  }, [loadRecycleBin, recycleOpen])

  const requestRecycleAction = (item: ProductRecycleItem, action: "restore" | "permanent_delete") => {
    setRecycleActionItem(item)
    setRecycleAction(action)
  }

  const handleRecycleAction = async () => {
    if (!recycleActionItem || !recycleAction) return
    setIsRecycleActioning(true)
    try {
      const brandKey = recycleActionItem.brand as ProductArchiveRecordBrandKey
      if (recycleAction === "restore") {
        await restoreProductFromRecycleBin(brandKey, recycleActionItem.id)
      } else {
        await permanentlyDeleteProduct(brandKey, recycleActionItem.id)
      }
      setRecycleActionItem(null)
      setRecycleAction(null)
      setReloadToken((current) => current + 1)
      await loadRecycleBin()
    } catch (actionError) {
      showMessage(recycleAction === "restore" ? "恢复失败" : "彻底删除失败", getErrorMessage(actionError))
    } finally {
      setIsRecycleActioning(false)
    }
  }

  const handleToggleSelect = useCallback((item: ProductListItem) => {
    setIsAllMatchingSelected(false)
    const key = `${item.brand}:${item.id}`
    setSelectedProducts((prev) => {
      const next = new Map(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.set(key, { brand: item.brand as ProductArchiveRecordBrandKey, id: item.id })
      }
      return next
    })
  }, [])

  const handleToggleSelectAll = useCallback(() => {
    setIsAllMatchingSelected(false)
    setSelectedProducts((prev) => {
      const allSelected = items.every((item) => prev.has(`${item.brand}:${item.id}`))
      if (allSelected) {
        const next = new Map(prev)
        for (const item of items) {
          next.delete(`${item.brand}:${item.id}`)
        }
        return next
      }
      const next = new Map(prev)
      for (const item of items) {
        next.set(`${item.brand}:${item.id}`, {
          brand: item.brand as ProductArchiveRecordBrandKey,
          id: item.id,
        })
      }
      return next
    })
  }, [items])

  const handleSelectAllMatching = async () => {
    const requestId = ++selectionRequestRef.current
    setIsSelectingAll(true)
    try {
      const result = await listProductSelectionIds(selectionFilters)
      if (requestId !== selectionRequestRef.current) return
      setSelectedProducts(new Map(result.items.map((target) => [`${target.brand}:${target.id}`, target])))
      setIsAllMatchingSelected(true)
    } catch (selectionError) {
      if (requestId === selectionRequestRef.current) showMessage("全选失败", getErrorMessage(selectionError))
    } finally {
      if (requestId === selectionRequestRef.current) setIsSelectingAll(false)
    }
  }

  const handleBatchDeleteRequest = () => {
    if (!selectedProducts.size || isSelectingAll || isBatchDeleting) return
    setBatchDeleteTargets(Array.from(selectedProducts.values(), (target) => ({ ...target })))
    setBatchDeleteOpen(true)
  }

  const handleBatchDeleteConfirm = async () => {
    if (batchDeleteInFlightRef.current || batchDeleteTargets.length === 0) return
    batchDeleteInFlightRef.current = true
    setIsBatchDeleting(true)
    try {
      const result = await batchDeleteProducts(batchDeleteTargets)
      clearSelection()
      setPage(1)
      setReloadToken((current) => current + 1)
      showMessage("已移入回收站", result.message)
    } catch (deleteError) {
      setMessageContent({ title: "批量删除失败", description: getErrorMessage(deleteError) })
      setMessageOpen(true)
    } finally {
      batchDeleteInFlightRef.current = false
      setIsBatchDeleting(false)
      setBatchDeleteOpen(false)
      setBatchDeleteTargets([])
    }
  }

  const showBatchDelete = selectedProducts.size > 0
  const canViewProducts = hasPermission("product.view") || user?.page_access?.["/products"] === "allow"
  const canManageProducts = hasPermission("product.manage")
  const canCreateProducts = canUseFeature(user, "/products", "create", canManageProducts)
  const canDeleteProducts = canUseFeature(user, "/products", "delete", canManageProducts)
  const canEditProducts = canUseFeature(user, "/products", "edit", canManageProducts || hasPermission("product.edit"))
  const canExportProducts = canUseFeature(user, "/products", "export", hasPermission("product.export"))
  const canImportProducts = canUseFeature(user, "/products", "import", hasPermission("product.import"))
  const canViewProductCost = user?.role_code === "super_admin" || !["客服部", "美工部"].includes(user?.department_code ?? "")
  const canExportPrices = canUseFeature(user, "/products", "price_export", hasPermission("product.export") || hasPermission("product.price_export")) && canViewProductCost
  const canViewQualityReports = canViewProducts && canUseFeature(user, "/products", "quality", true)
  const canSelectProducts = canDeleteProducts || canExportProducts || canExportPrices
  const canGenerateCopywriting = canViewProducts && (["美工部", "财务部"].includes(user?.department_code ?? "") || user?.role_code === "super_admin")
    && canUseFeature(user, "/products", "copywriting", true)
  const recycleTotalPages = Math.max(1, Math.ceil(recycleTotal / 20))
  if (!brand) return <div className="app-content"><p role="status" className="surface-panel p-8 text-sm text-muted-foreground">
    {archiveBrandsReady ? "此页面没有可见品牌，请联系管理员。" : "加载品牌中…"}
  </p></div>

  return (
    <div className="app-page">
      <div className="app-content">
        <div className="page-header">
          <div>
            <h1 className="page-title">商品信息档案</h1>
            <p className="page-subtitle">
              管理品牌商品基础资料、图片匹配和批量导入导出
            </p>
          </div>
          <div className="flex h-9 items-center rounded-full border border-border bg-muted/45 px-3 text-sm text-muted-foreground">
            共 {total} 条
          </div>
        </div>

        <Tabs
          value={brand}
          defaultValue={DEFAULT_BRAND}
          onValueChange={(value) => {
            clearSelection()
            setBrand(value as ProductArchiveBrandKey)
            setYear("")
            setYearInput("")
            setYearValues([])
            setPage(1)
          }}
        >
          <div className="sticky top-[var(--page-tabs-height,0px)] z-30 -mx-5 bg-background/95 px-5 py-3 shadow-[0_8px_18px_-18px_rgb(0_0_0_/_0.65)] backdrop-blur">
            <div className="surface-panel p-1.5">
              <ProductTabs brands={productArchiveBrands} />
            </div>

            <TabsContent value={brand} className="mt-4 space-y-4">
              {!isAllBrand(brand) && (
                <div className="flex min-h-8 items-center gap-1.5">
                  {availableYears.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {["", ...availableYears].map((y) => (
                        <button
                          key={y}
                          onClick={() => { clearSelection(); setYear(y); setYearValues(y ? [y] : []); setYearInput(""); setPage(1) }}
                          className={`cursor-pointer rounded-lg px-3 py-1.5 text-sm font-medium transition-all duration-150 ${year === y
                              ? "bg-primary text-primary-foreground shadow-sm"
                              : "bg-muted text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground"
                            }`}
                        >
                          {y || "全部"}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

            <ProductToolbar
                brand={brand}
                brands={productArchiveBrands}
                year={year}
                supplierSearch={{
                  query: supplierNameInput, values: supplierNameValues, applied: supplierName,
                  options: attributeOptions.supplier_names ?? [],
                  onQueryChange: setSupplierNameInput, onValuesChange: setSupplierNameValues,
                }}
                attributes={{
                  yearInput, seasonInput, productNameInput, yearValues, seasonValues, productNameValues, season, productName,
                  availableYears: attributeOptions.years, availableSeasons: attributeOptions.seasons, availableProductNames: attributeOptions.product_names,
                  onYearChange: setYearInput, onSeasonChange: setSeasonInput, onProductNameChange: setProductNameInput,
                  onYearValuesChange: setYearValues, onSeasonValuesChange: setSeasonValues, onProductNameValuesChange: setProductNameValues,
                }}
                value={searchInput}
                query={submittedQuery}
                prefixValue={skuPrefixInput}
                skuPrefix={submittedSkuPrefix}
                isLoading={isLoading}
                selectedProducts={selectedProducts}
                isSelectingAll={isSelectingAll}
                canExport={canExportProducts}
                canExportPrices={canExportPrices}
                canImport={canImportProducts}
                canRefreshImages={canUseFeature(user, "/products", "refresh_images", canManageProducts)}
                onValueChange={setSearchInput}
                onPrefixValueChange={setSkuPrefixInput}
                onSearch={(attributes) => {
                  clearSelection()
                  setPage(1)
                  setSubmittedQuery(searchInput.trim())
                  setSubmittedSkuPrefix(skuPrefixInput.trim())
                  const nextYear = attributes?.year ?? productAttributeFilter(yearValues, yearInput)
                  const nextSeason = attributes?.season ?? productAttributeFilter(seasonValues, seasonInput)
                  const nextProductName = attributes?.productName ?? productAttributeFilter(productNameValues, productNameInput)
                  const nextSupplierName = attributes?.supplierName ?? productAttributeFilter(supplierNameValues, supplierNameInput)
                  setYear(nextYear)
                  setSeason(nextSeason)
                  setProductName(nextProductName)
                  setSupplierName(nextSupplierName)
                  setYearValues(productAttributeValues(nextYear))
                  setSeasonValues(productAttributeValues(nextSeason))
                  setProductNameValues(productAttributeValues(nextProductName))
                  setSupplierNameValues(productAttributeValues(nextSupplierName))
                  setYearInput("")
                  setSeasonInput("")
                  setProductNameInput("")
                  setSupplierNameInput("")
                }}
                onClear={() => {
                  clearSelection()
                  setSearchInput("")
                  setSkuPrefixInput("")
                  setPage(1)
                  setSubmittedQuery("")
                  setSubmittedSkuPrefix("")
                  setYear("")
                  setYearInput("")
                  setSeason("")
                  setSeasonInput("")
                  setProductName("")
                  setProductNameInput("")
                  setYearValues([])
                  setSeasonValues([])
                  setProductNameValues([])
                  setSupplierName("")
                  setSupplierNameInput("")
                  setSupplierNameValues([])
                }}
                onRefresh={() => {
                  setReloadToken((current) => current + 1)
                }}
                onOpenLogs={canUseFeature(user, "/products", "logs", true) ? () => setOperationLogOpen(true) : undefined}
                onOpenRecycleBin={canDeleteProducts ? () => {
                  setRecycleBrand(isAllBrand(brand) ? "all" : brand)
                  setRecyclePage(1)
                  setRecycleOpen(true)
                } : undefined}
                onOpenBarcodeSearch={() => setBarcodeSearchOpen(true)}
                onImportComplete={(skus, importedBrand) => {
                  clearSelection()
                  setBrand(importedBrand)
                  setReloadToken((current) => current + 1)
                  const query = skus.join(",")
                  setSearchInput(query)
                  setSubmittedQuery(query)
                  setSkuPrefixInput("")
                  setSubmittedSkuPrefix("")
                  setYear("")
                  setYearInput("")
                  setSeason("")
                  setSeasonInput("")
                  setProductName("")
                  setProductNameInput("")
                  setYearValues([])
                  setSeasonValues([])
                  setProductNameValues([])
                  setSupplierName("")
                  setSupplierNameInput("")
                  setSupplierNameValues([])
                  setPage(1)
                }}
                onCreate={isAllBrand(brand) || !canCreateProducts ? undefined : () => {
                  setDialogMode("create")
                  setSelectedItem(null)
                  setIsDialogOpen(true)
                }}
                onMessage={showMessage}
              />
            </TabsContent>
          </div>

          <TabsContent value={brand} className="mt-4">
            <ProductTable
              items={items}
              total={total}
              page={page}
              pageSize={pageSize}
              pageSizes={PAGE_SIZES}
              isLoading={isLoading}
              error={error}
              selectable={isAllBrand(brand) ? canDeleteProducts : canSelectProducts}
              showCost={canViewProductCost}
              selectedKeys={new Set(selectedProducts.keys())}
              selectionDisabled={isLoading || isSelectingAll || isBatchDeleting}
              isSelectingAll={isSelectingAll}
              isAllMatchingSelected={isAllMatchingSelected}
              onSelectAllMatching={canSelectProducts ? handleSelectAllMatching : undefined}
              onToggleSelect={handleToggleSelect}
              onToggleSelectAll={handleToggleSelectAll}
              onBatchDelete={showBatchDelete && canDeleteProducts ? handleBatchDeleteRequest : undefined}
              onView={canViewProducts ? (item) => {
                setDetailTab("details")
                setDetailItem(item)
              } : undefined}
              onViewQuality={canViewQualityReports ? (item) => {
                setDetailTab("quality")
                setDetailItem(item)
              } : undefined}
              onCopywriting={canGenerateCopywriting ? setCopywritingItem : undefined}
              onEdit={!canEditProducts ? undefined : (item) => {
                setDialogMode("edit")
                setSelectedItem(item)
                setIsDialogOpen(true)
              }}
              onDelete={canDeleteProducts ? handleDeleteRequest : undefined}
              onPreviewImage={(item) => {
                if (!item.image_url) return
                setPreviewImage({
                  src: `/api${item.image_url}`,
                  alt: item.sku || item.original_sku || "商品图片",
                })
              }}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size)
                setPage(1)
              }}
              onClearSelection={clearSelection}
            />
          </TabsContent>
        </Tabs>

        {barcodeSearchOpen && canViewProducts && (
          <ProductBarcodeSearchDialog
            key={brand}
            brand={brand}
            brands={productArchiveBrands}
            initialQuery={searchInput}
            canExport={canExportProducts}
            onClose={() => setBarcodeSearchOpen(false)}
          />
        )}

        {detailItem && canViewProducts ? (
          <ProductDetailDialog
            key={`${detailItem.brand}:${detailItem.id}`}
            item={detailItem}
            brands={productArchiveBrands}
            showCost={canViewProductCost}
            initialTab={detailTab}
            onClose={() => {
              setDetailItem(null)
              setDetailTab("details")
            }}
          />
        ) : null}

        {copywritingItem && canGenerateCopywriting ? (
          <ProductCopywritingDialog
            key={`${copywritingItem.brand}:${copywritingItem.id}`}
            item={copywritingItem}
            onClose={() => setCopywritingItem(null)}
          />
        ) : null}

        <ProductFormDialog
          key={dialogMode === "edit" && selectedItem ? `edit-${selectedItem.brand}-${selectedItem.id}` : `create-${brand}-${isDialogOpen ? "open" : "closed"}`}
          open={isDialogOpen && (dialogMode === "edit" ? canEditProducts : canCreateProducts)}
          mode={dialogMode}
          item={selectedItem}
          onOpenChange={(open) => {
            setIsDialogOpen(open)
            if (!open) {
              setSelectedItem(null)
            }
          }}
          onSaved={handleSaved}
          brands={productArchiveBrands}
          showCost={canViewProductCost}
        />

        <OperationLogDialog
          module="product"
          title="商品信息档案操作日志"
          open={operationLogOpen}
          onOpenChange={setOperationLogOpen}
        />

        <ConfirmDialog
          open={deleteTarget !== null}
          title="确认删除"
          description={`确定将商品 ${deleteTarget?.original_sku || deleteTarget?.sku || deleteTarget?.id} 移入回收站吗？可在回收站中恢复或彻底删除。`}
          confirmLabel={isDeleting ? "处理中..." : "移入回收站"}
          variant="destructive"
          onConfirm={handleDeleteConfirm}
          onCancel={() => setDeleteTarget(null)}
        />

        <ConfirmDialog
          open={batchDeleteOpen}
          title="确认批量删除"
          description={`确定将跨页选中的 ${batchDeleteTargets.length} 条商品移入回收站吗？包含其他页面已选择的商品，不仅是当前页。只处理本次确认的商品，10 天内可在回收站中恢复。`}
          confirmLabel={isBatchDeleting ? "处理中..." : "移入回收站"}
          variant="destructive"
          onConfirm={handleBatchDeleteConfirm}
          onCancel={() => setBatchDeleteOpen(false)}
        />

        <MessageDialog
          open={messageOpen}
          title={messageContent.title}
          description={messageContent.description}
          onClose={() => setMessageOpen(false)}
        />
        <Dialog open={canDeleteProducts && recycleOpen} onOpenChange={setRecycleOpen}>
          <DialogContent className="max-h-[88svh] max-w-[min(96vw,1100px)] overflow-hidden p-0">
            <DialogHeader className="flex flex-row items-center justify-between gap-4 border-b border-border px-5 py-4">
              <DialogTitle>商品信息档案回收站</DialogTitle>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0 cursor-pointer"
                onClick={() => setRecycleOpen(false)}
                aria-label="关闭商品信息档案回收站"
                title="关闭"
              >
                <X className="h-4 w-4" />
              </Button>
            </DialogHeader>
            <div className="space-y-4 overflow-y-auto p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                  {productArchiveBrands.map((item) => (
                    <Button
                      key={item.key}
                      type="button"
                      size="sm"
                      variant={recycleBrand === item.key ? "default" : "outline"}
                      className="cursor-pointer"
                      onClick={() => { setRecycleBrand(item.key); setRecyclePage(1) }}
                    >
                      {item.key === "all" ? "全部品牌" : item.label}
                    </Button>
                  ))}
                </div>
                <span className="text-sm text-muted-foreground">共 {recycleTotal} 条</span>
              </div>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full min-w-[780px] text-sm">
                  <thead><tr className="table-head-row"><th className="px-3 py-2 text-left font-medium">品牌</th><th className="px-3 py-2 text-left font-medium">货号</th><th className="px-3 py-2 text-left font-medium">品名</th><th className="px-3 py-2 text-left font-medium">颜色</th><th className="px-3 py-2 text-left font-medium">删除时间</th><th className="px-3 py-2 text-center font-medium">操作</th></tr></thead>
                  <tbody className="divide-y divide-border">
                    {isRecycleLoading && <tr><td colSpan={6} className="px-3 py-12 text-center text-muted-foreground">加载中...</td></tr>}
                    {!isRecycleLoading && recycleItems.length === 0 && <tr><td colSpan={6} className="px-3 py-12 text-center text-muted-foreground">回收站暂无商品</td></tr>}
                    {!isRecycleLoading && recycleItems.map((item) => <tr key={`${item.brand}-${item.id}`} className="table-row"><td className="px-3 py-2">{productArchiveBrands.find((brandItem) => brandItem.key === item.brand)?.label || item.brand}</td><td className="px-3 py-2 font-medium">{item.original_sku || item.sku || "-"}</td><td className="px-3 py-2">{item.product_name || "-"}</td><td className="px-3 py-2">{item.color || "-"}</td><td className="px-3 py-2 whitespace-nowrap text-xs text-muted-foreground">{item.deleted_at ? new Date(item.deleted_at).toLocaleString("zh-CN", { hour12: false }) : "-"}</td><td className="px-3 py-2"><div className="flex justify-center gap-1"><Button type="button" variant="ghost" size="sm" className="cursor-pointer" onClick={() => requestRecycleAction(item, "restore")}><RotateCcw className="mr-1 h-3.5 w-3.5" />恢复</Button><Button type="button" variant="ghost" size="sm" className="cursor-pointer text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => requestRecycleAction(item, "permanent_delete")}><Trash2 className="mr-1 h-3.5 w-3.5" />彻底删除</Button></div></td></tr>)}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <RecycleBinPagination
                  key={String(recycleOpen) + ":" + recycleBrand}
                  page={recyclePage}
                  totalPages={recycleTotalPages}
                  onPageChange={setRecyclePage}
                  disabled={isRecycleLoading || isRecycleActioning || recycleTotal === 0}
                />
              </div>
            </div>
          </DialogContent>
        </Dialog>
        <ConfirmDialog
          open={recycleActionItem !== null}
          title={recycleAction === "restore" ? "确认恢复商品" : "确认彻底删除商品"}
          description={recycleAction === "restore" ? `确定恢复商品 ${recycleActionItem?.original_sku || recycleActionItem?.sku || recycleActionItem?.id} 吗？` : `确定彻底删除商品 ${recycleActionItem?.original_sku || recycleActionItem?.sku || recycleActionItem?.id} 吗？此操作不可恢复。`}
          confirmLabel={isRecycleActioning ? "处理中..." : recycleAction === "restore" ? "恢复" : "彻底删除"}
          variant={recycleAction === "permanent_delete" ? "destructive" : "default"}
          onConfirm={() => void handleRecycleAction()}
          onCancel={() => !isRecycleActioning && (setRecycleActionItem(null), setRecycleAction(null))}
        />
        <Dialog open={previewImage !== null} onOpenChange={(open) => !open && setPreviewImage(null)}>
          <DialogContent className="max-h-[92svh] max-w-[min(94vw,1120px)] overflow-hidden bg-background p-0 shadow-2xl">
            <DialogHeader className="flex flex-row items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-5">
              <DialogTitle className="text-base font-semibold">原图预览</DialogTitle>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
                onClick={() => setPreviewImage(null)}
                aria-label="关闭原图预览"
              >
                <X className="h-4 w-4" />
              </Button>
            </DialogHeader>
            {previewImage ? (
              <div className="flex h-[min(78svh,760px)] items-center justify-center bg-muted/20 p-4 sm:p-6">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewImage.src}
                  alt={previewImage.alt}
                  className="max-h-full w-auto max-w-full rounded-md object-contain shadow-sm"
                />
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}
