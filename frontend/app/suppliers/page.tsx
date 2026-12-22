"use client"

import { useSessionQueryState } from "@/lib/session-query-state"
import { useRouter } from "next/navigation"
import { supplierLedgerPath, useSupplierLedgerTabs } from "@/lib/supplier-ledger-tabs"
import { canReviewSupplierChanges, canUseFeature } from "@/lib/feature-access"

import { useCallback, useEffect, useRef, useState } from "react"
import dynamic from "next/dynamic"
import { ChevronLeft, ChevronRight, ClipboardCheck, Download, Edit, History, Plus, Search, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { CancelExportButton } from "@/components/ui/cancel-export-button"
import { useCancelableExport } from "@/hooks/use-cancelable-export"
import { DateRangeControl } from "@/components/ui/date-range-control"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ConfirmDialog, MessageDialog } from "@/components/confirm-dialog"
import { canViewBrand } from "@/lib/access-groups"
import { useAuth } from "@/components/auth/auth-provider"
import { OperationLogDialog } from "@/components/operation-log-dialog"
import {
  listSuppliers,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  downloadBlob,
  exportSuppliers,
  listSupplierBrands,
  ApiError,
  type SupplierBrandItem,
  type SupplierItem,
} from "@/lib/api"

const SupplierChangeReviewDialog = dynamic(() =>
  import("@/components/inventory-admin/supplier-change-review-dialog").then((module) => module.SupplierChangeReviewDialog)
)

const PAGE_SIZE = 30
type PageToken = number | "start-ellipsis" | "end-ellipsis"
type SupplierBrand = string
type SupplierFormData = { brand: SupplierBrand; name: string; factory_code: string }
const DEFAULT_SUPPLIER_BRAND = "cbanner_mens"
const DEFAULT_SUPPLIER_TAB = "all"
const SUPPLIER_BRAND_SUFFIX_NAMES: Record<string, string> = {
  cbanner_mens: "千百度",
  eblan: "伊伴",
}

function supplierBrandSuffix(brand: SupplierBrandItem | undefined) {
  if (!brand) return ""
  const name = SUPPLIER_BRAND_SUFFIX_NAMES[brand.code] ?? brand.name
  return `（${name.replaceAll("(", "（").replaceAll(")", "）")}）`
}

function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message || `请求失败（${error.status}）`
  if (error instanceof Error) return error.message
  return "发生未知错误"
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("zh-CN").format(value)
}

function formatBalance(value: string | undefined) {
  const amount = Number(value || 0)
  return Number.isFinite(amount) ? new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount) : "-"
}

function getPageTokens(currentPage: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1)
  }

  const start = Math.max(2, currentPage - 1)
  const end = Math.min(totalPages - 1, currentPage + 1)
  const tokens: PageToken[] = [1]

  if (start > 2) {
    tokens.push("start-ellipsis")
  } else {
    for (let page = 2; page < start; page += 1) tokens.push(page)
  }

  for (let page = start; page <= end; page += 1) {
    tokens.push(page)
  }

  if (end < totalPages - 1) {
    tokens.push("end-ellipsis")
  } else {
    for (let page = end + 1; page < totalPages; page += 1) tokens.push(page)
  }

  tokens.push(totalPages)
  return tokens
}

export default function SuppliersPage() {
  const router = useRouter()
  const { openLedger } = useSupplierLedgerTabs()
  const { hasPermission, user } = useAuth()
  const [brands, setBrands] = useState<SupplierBrandItem[]>([])
  const [items, setItems] = useState<SupplierItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useSessionQueryState("suppliers:page", 1)
  const [preferredBrand, setBrand] = useSessionQueryState<SupplierBrand | "all">("suppliers:brand", DEFAULT_SUPPLIER_TAB)
  const supplierBrandOptions = canViewBrand(user, "/suppliers", "all") ? [{ code: "all", name: "总览" }, ...brands] : brands
  const brand = supplierBrandOptions.find(item => item.code === preferredBrand)?.code ?? supplierBrandOptions[0]?.code ?? ""
  const [queryInput, setQueryInput] = useSessionQueryState("suppliers:queryInput", "")
  const [query, setQuery] = useSessionQueryState("suppliers:query", "")
  const [dateStartInput, setDateStartInput] = useSessionQueryState("suppliers:dateStartInput", "")
  const [dateEndInput, setDateEndInput] = useSessionQueryState("suppliers:dateEndInput", "")
  const [dateStart, setDateStart] = useSessionQueryState("suppliers:dateStart", "")
  const [dateEnd, setDateEnd] = useSessionQueryState("suppliers:dateEnd", "")
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState("")
  const { isExporting, run: runExport, cancel: cancelExport, cancelled: exportCancelled } = useCancelableExport()

  const [formOpen, setFormOpen] = useState(false)
  const [formMode, setFormMode] = useState<"create" | "edit">("create")
  const supplierNameInput = useRef<HTMLInputElement>(null)
  const [formData, setFormData] = useState<SupplierFormData>({
    brand: DEFAULT_SUPPLIER_BRAND,
    name: "",
    factory_code: "",
  })
  const [editingSupplier, setEditingSupplier] = useState<SupplierItem | null>(null)
  const [changeConfirmOpen, setChangeConfirmOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [codeConflict, setCodeConflict] = useState<{ payload: SupplierFormData; description: string } | null>(null)

  const [deleteTarget, setDeleteTarget] = useState<SupplierItem | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [operationLogOpen, setOperationLogOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [messageOpen, setMessageOpen] = useState(false)
  const [messageContent, setMessageContent] = useState({ title: "", description: "" })
  const selectedBrand = brands.find((item) => item.code === formData.brand)
  const nextName = formData.name.trim()
  const hasSupplierName = Boolean(nextName) && (formMode !== "create" || nextName !== supplierBrandSuffix(selectedBrand))
  const nextFactoryCode = formData.factory_code.trim()
  const nameChanged = editingSupplier !== null && nextName !== editingSupplier.name.trim()
  const originalFactoryCode = editingSupplier?.factory_code?.trim() ?? ""
  const factoryCodeChanged = editingSupplier !== null && nextFactoryCode !== originalFactoryCode
  const changedFields = [nameChanged ? "供应商名称" : "", factoryCodeChanged ? "工厂代码" : ""].filter(Boolean)
  const changeDescription = [
    nameChanged && `供应商名称将由「${editingSupplier.name}」改为「${nextName}」。`,
    factoryCodeChanged && `工厂代码将由「${originalFactoryCode || "空"}」改为「${nextFactoryCode || "空"}」。`,
    editingSupplier?.brand !== formData.brand && `保存品牌为「${brands.find((item) => item.code === formData.brand)?.name ?? formData.brand}」。`,
    "若已有费用单据，本次修改将在有审批权限的账号审核通过后生效。",
  ].filter(Boolean).join("")

  const showMessage = useCallback((title: string, description: string) => {
    setMessageContent({ title, description })
    setMessageOpen(true)
  }, [])

  const load = useCallback(async () => {
    if (!brand) { setIsLoading(false); return }
    setIsLoading(true)
    setLoadError("")
    try {
      const res = await listSuppliers({ page, pageSize: PAGE_SIZE, query, brand, includeBalances: true, dateStart, dateEnd })
      const nextTotalPages = Math.max(1, Math.ceil(res.total / PAGE_SIZE))
      if (page > nextTotalPages) {
        setPage(nextTotalPages)
        return
      }
      setItems(res.items)
      setTotal(res.total)
    } catch (error) {
      setItems([])
      setTotal(0)
      setLoadError(getErrorMessage(error))
    } finally {
      setIsLoading(false)
    }
  }, [brand, page, query, dateStart, dateEnd, setPage])

  const loadBrands = useCallback(async () => {
    try {
      const response = await listSupplierBrands()
      setBrands(response.items.filter(item => canViewBrand(user, "/suppliers", item.code)))
      setBrand((current) => {
        if (current === "all" || response.items.some((item) => item.code === current)) return current
        return DEFAULT_SUPPLIER_TAB
      })
    } catch (error) {
      setBrands([])
      showMessage("加载失败", getErrorMessage(error))
    }
  }, [setBrand, showMessage, user])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [load])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadBrands() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadBrands])

  useEffect(() => {
    if (formOpen && formMode === "create") {
      supplierNameInput.current?.focus()
      supplierNameInput.current?.setSelectionRange(0, 0)
    }
  }, [formOpen, formMode])

  const openCreate = () => {
    const initialBrand = brands.find((item) => item.code === brand) ?? brands[0]
    if (!initialBrand) return
    setCodeConflict(null)
    setFormMode("create")
    setFormData({
      brand: initialBrand.code,
      name: supplierBrandSuffix(initialBrand),
      factory_code: "",
    })
    setEditingSupplier(null)
    setFormOpen(true)
  }

  const openEdit = (item: SupplierItem) => {
    setCodeConflict(null)
    setFormMode("edit")
    setEditingSupplier(item)
    setFormData({
      brand: item.brand,
      name: item.name,
      factory_code: item.factory_code || "",
    })
    setFormOpen(true)
  }

  const saveSupplier = async (confirmCrossBrandCode = false, source = formData) => {
    if (isSaving) return
    const payload = { ...source, name: source.name.trim(), factory_code: source.factory_code.trim() }
    setIsSaving(true)
    try {
      if (formMode === "create") {
        await createSupplier(payload, confirmCrossBrandCode)
      } else if (editingSupplier !== null) {
        const result = await updateSupplier(editingSupplier.id, payload)
        if (result.review) {
          setFormOpen(false)
          showMessage("已提交审核", result.message)
          return
        }
        if (result.history_sync_skipped) showMessage("供应商已更新", result.message)
      }
      setFormOpen(false)
      if (formMode === "create" && page !== 1) {
        setPage(1)
      } else {
        await load()
      }
    } catch (e) {
      if (formMode === "create" && !confirmCrossBrandCode && e instanceof ApiError && e.status === 409) {
        setCodeConflict({ payload, description: e.message })
      } else {
        showMessage("保存失败", getErrorMessage(e))
      }
    } finally {
      setIsSaving(false)
    }
  }

  const handleSave = () => {
    if (!hasSupplierName) {
      showMessage("保存失败", "供应商名称不能为空")
      return
    }
    if (changedFields.length) {
      setChangeConfirmOpen(true)
      return
    }
    void saveSupplier()
  }

  const handleConfirmChange = () => {
    setChangeConfirmOpen(false)
    void saveSupplier()
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    setIsDeleting(true)
    try {
      await deleteSupplier(deleteTarget.id)
      setDeleteTarget(null)
      await load()
    } catch (e) {
      showMessage("删除失败", getErrorMessage(e))
    } finally {
      setIsDeleting(false)
    }
  }

  const handleExport = async () => {
    await runExport(async (signal) => {
      const blob = await exportSuppliers({ query, brand, dateStart, dateEnd }, signal)
      signal.throwIfAborted()
      const brandLabel = brand === "all" ? "总览" : brands.find((item) => item.code === brand)?.name || "供应商"
      downloadBlob(blob, `供应商管理_${brandLabel}.xlsx`)
    }, (error) => {
      showMessage("导出失败", getErrorMessage(error))
    })
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const start = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const end = total === 0 ? 0 : Math.min(page * PAGE_SIZE, total)
  const pageTokens = getPageTokens(page, totalPages)
  const hasRows = items.length > 0
  const canCreateSupplier = canUseFeature(user, "/suppliers", "create", hasPermission("supplier.create") || hasPermission("inventory.manage"))
  const canManageSuppliers = hasPermission("supplier.manage") || hasPermission("inventory.manage")
  const canEditSupplier = canUseFeature(user, "/suppliers", "edit", canManageSuppliers)
  const canDeleteSupplier = canUseFeature(user, "/suppliers", "delete", canManageSuppliers)
  const canViewLedger = canUseFeature(user, "/suppliers", "ledger", true)
  const canExportSuppliers = canUseFeature(user, "/suppliers", "export", true)
  const canOpenSupplierChanges = canManageSuppliers || canReviewSupplierChanges(user)

  return (
    <div className="app-page">
      <div className="app-content-wide">
        <div className="page-header">
          <div className="flex items-center gap-3">
            <div>
              <h1 className="page-title">供应商管理</h1>
            </div>
            <span className="min-w-20 rounded-full border border-border bg-muted/45 px-3 py-1 text-center text-sm text-muted-foreground tabular-nums">{formatNumber(total)} 个</span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {canExportSuppliers && <Button size="sm" variant="outline" onClick={handleExport} disabled={isExporting || !brand} className="cursor-pointer">
              <Download className="h-4 w-4" />
              <span className="ml-1.5">{isExporting ? "导出中..." : "导出"}</span>
            </Button>}
            {isExporting ? <CancelExportButton onCancel={cancelExport} /> : null}
            {exportCancelled ? <span role="status" className="text-xs text-muted-foreground">已取消导出</span> : null}
            {canUseFeature(user, "/suppliers", "logs", true) && <Button size="sm" variant="outline" onClick={() => setOperationLogOpen(true)} className="cursor-pointer">
              <History className="h-4 w-4" />
              <span className="ml-1.5">操作日志</span>
            </Button>}
            {canOpenSupplierChanges && user && (
              <Button size="sm" variant="outline" onClick={() => setReviewOpen(true)} className="cursor-pointer">
                <ClipboardCheck aria-hidden="true" className="size-4" />
                <span className="ml-1.5">变更审核</span>
              </Button>
            )}
            {canCreateSupplier ? (
              <Button size="sm" onClick={openCreate} disabled={brands.length === 0} className="cursor-pointer">
                <Plus className="h-4 w-4" />
                <span className="ml-1.5">新增供应商</span>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="surface-panel mb-3 p-1.5">
          <Tabs defaultValue={DEFAULT_SUPPLIER_TAB} value={brand} onValueChange={(value) => { setBrand(value); setPage(1) }}>
            {!brand && !isLoading && <p role="status" className="text-sm text-muted-foreground">暂无可见品牌</p>}
            <TabsList className="flex flex-wrap justify-start gap-1 bg-transparent p-0">
              {supplierBrandOptions.map((item) => (
                <TabsTrigger key={item.code} value={item.code} className="cursor-pointer">
                  {item.name}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        <form
          className="surface-panel mb-3 flex flex-col gap-3 p-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (dateStartInput && dateEndInput && dateStartInput > dateEndInput) {
              setLoadError("起始日期不能晚于截止日期")
              return
            }
            setLoadError("")
            setPage(1)
            setQuery(queryInput.trim())
            setDateStart(dateStartInput)
            setDateEnd(dateEndInput)
          }}
        >
          <div className="relative min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="搜索名称或工厂代码"
              className="pl-9"
              aria-label="搜索供应商名称或工厂代码"
            />
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <DateRangeControl start={dateStartInput} end={dateEndInput} onStartChange={setDateStartInput} onEndChange={setDateEndInput} />
            <Button type="submit" disabled={isLoading}>
              查询
            </Button>
            {(queryInput || query || dateStartInput || dateEndInput || dateStart || dateEnd) && (
              <Button
                type="button"
                variant="outline"
                size="icon"
                disabled={isLoading}
                onClick={() => {
                  setQueryInput("")
                  setQuery("")
                  setDateStartInput("")
                  setDateEndInput("")
                  setDateStart("")
                  setDateEnd("")
                  setLoadError("")
                  setPage(1)
                }}
                aria-label="清空搜索"
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
          {loadError && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
        </form>

        <div className="table-panel relative overflow-hidden">
          {isLoading && hasRows && (
            <div className="absolute right-4 top-3 z-10 rounded-full border border-border bg-card/95 px-3 py-1 text-xs text-muted-foreground shadow-sm">
              更新中...
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] table-fixed text-sm">
              <colgroup>
                <col className="w-[25%]" />
                <col className="w-[12%]" />
                <col className="w-[17%]" />
                <col className="w-[17%]" />
                <col className="w-[17%]" />
                <col className="w-[12%]" />
              </colgroup>
              <thead>
                <tr className="table-head-row">
                  <th className="px-4 py-3 font-medium">名称</th>
                  <th className="px-4 py-3 font-medium">工厂代码</th>
                  <th className="px-3 py-3 text-right font-medium">期初余额</th>
                  <th className="px-3 py-3 text-right font-medium">本期发生额</th>
                  <th className="px-3 py-3 text-right font-medium">期末余额</th>
                  <th className="sticky right-0 z-20 w-32 border-l border-border bg-muted px-4 py-3 text-center font-medium shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)]">操作</th>
                </tr>
              </thead>
              <tbody className={`divide-y divide-border transition-opacity ${isLoading && hasRows ? "opacity-55" : "opacity-100"}`}>
                {isLoading && !hasRows && (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">加载中...</td>
                  </tr>
                )}
                {!isLoading && !hasRows && (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                      {query ? "暂无匹配供应商" : "暂无供应商数据"}
                    </td>
                  </tr>
                )}
                {hasRows && items.map((item) => (
                  <tr
                    key={item.id}
                    className={canViewLedger ? "table-row cursor-pointer" : "table-row"}
                    onClick={canViewLedger ? () => {
                      openLedger(item.id, item.name, dateStart, dateEnd)
                      router.push(supplierLedgerPath(item.id), { scroll: false })
                    } : undefined}
                    title={canViewLedger ? "点击查看单据" : undefined}
                  >
                    <td className="truncate px-4 py-2.5 font-medium" title={item.name}>{item.name}</td>
                    <td className="truncate px-4 py-2.5 tabular-nums" title={item.factory_code || ""}>{item.factory_code || "-"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono tabular-nums">{formatBalance(item.beginning_balance)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono tabular-nums">{formatBalance(item.period_amount)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-medium tabular-nums">{formatBalance(item.ending_balance)}</td>
                    <td className="sticky right-0 z-10 border-l border-border bg-card px-4 py-2.5 shadow-[-5px_0_10px_-9px_rgb(0_0_0_/_0.45)]">
                      {(canEditSupplier || canDeleteSupplier) ? (
                        <div className="flex items-center gap-0.5">
                          {canEditSupplier && <Button
                            variant="ghost"
                            size="icon"
                            onClick={(event) => {
                              event.stopPropagation()
                              openEdit(item)
                            }}
                            className="cursor-pointer"
                            aria-label={`编辑 ${item.name}`}
                          >
                            <Edit className="h-4 w-4" />
                          </Button>}
                          {canDeleteSupplier && <Button
                            variant="ghost"
                            size="icon"
                            onClick={(event) => {
                              event.stopPropagation()
                              setDeleteTarget(item)
                            }}
                            className="cursor-pointer"
                            aria-label={`删除 ${item.name}`}
                          >
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
            <p className="text-sm text-muted-foreground">
              共 {formatNumber(total)} 条 · 第 {formatNumber(start)}-{formatNumber(end)} 条 · 第 {page} / {totalPages} 页
            </p>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                disabled={page <= 1 || isLoading}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                aria-label="上一页"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              {pageTokens.map((token) => (
                typeof token === "number" ? (
                  <Button
                    key={token}
                    type="button"
                    variant={token === page ? "default" : "outline"}
                    size="icon"
                    disabled={isLoading}
                    onClick={() => setPage(token)}
                    aria-label={`第 ${token} 页`}
                  >
                    {token}
                  </Button>
                ) : (
                  <span key={token} className="flex h-9 w-9 items-center justify-center text-muted-foreground">...</span>
                )
              ))}
              <Button
                type="button"
                variant="outline"
                size="icon"
                disabled={page >= totalPages || isLoading}
                onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                aria-label="下一页"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      </div>

      <Dialog open={formOpen && codeConflict === null && !messageOpen && !changeConfirmOpen} onOpenChange={(open) => { if (!isSaving) setFormOpen(open) }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{formMode === "create" ? "新增供应商" : "编辑供应商"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="supplier-brand">品牌 *</Label>
              <select
                id="supplier-brand"
                value={formData.brand}
                disabled={isSaving}
                onChange={(event) => {
                  const nextBrand = event.target.value
                  const previousSuffix = supplierBrandSuffix(selectedBrand)
                  const nextSuffix = supplierBrandSuffix(brands.find((item) => item.code === nextBrand))
                  setFormData((previous) => {
                    if (formMode !== "create") return { ...previous, brand: nextBrand }
                    const name = previous.name.trimEnd()
                    const nameWithBrand = !name ? nextSuffix
                      : previousSuffix && name.endsWith(previousSuffix)
                        ? name.slice(0, -previousSuffix.length).trimEnd() + nextSuffix
                        : previous.name
                    return { ...previous, brand: nextBrand, name: nameWithBrand }
                  })
                }}
                className="flex h-9 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35"
              >
                {brands.map((item) => (
                  <option key={item.code} value={item.code}>{item.name}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="supplier-name">名称 *</Label>
              <Input ref={supplierNameInput} id="supplier-name" value={formData.name} disabled={isSaving} onChange={(event) => setFormData((previous) => ({ ...previous, name: event.target.value }))} placeholder="供应商名称" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="supplier-factory-code">工厂代码</Label>
              <Input id="supplier-factory-code" value={formData.factory_code} disabled={isSaving} onChange={(e) => setFormData((prev) => ({ ...prev, factory_code: e.target.value }))} placeholder="单位编号" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={isSaving} className="cursor-pointer">取消</Button>
            <Button onClick={handleSave} disabled={isSaving || (formMode === "create" && (!hasSupplierName || !selectedBrand))} className="cursor-pointer">{isSaving ? "保存中..." : "保存"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={codeConflict !== null}
        title="工厂代码已在其他品牌中存在"
        description={codeConflict?.description || ""}
        confirmLabel="继续创建"
        cancelLabel="取消创建"
        onConfirm={() => {
          if (!codeConflict) return
          const payload = codeConflict.payload
          setCodeConflict(null)
          void saveSupplier(true, payload)
        }}
        onCancel={() => setCodeConflict(null)}
      />

      <ConfirmDialog
        open={changeConfirmOpen}
        title={`确认修改${changedFields.join("和")}`}
        description={changeDescription}
        confirmLabel={isSaving ? "修改中..." : "确认修改"}
        onConfirm={handleConfirmChange}
        onCancel={() => setChangeConfirmOpen(false)}
      />

      <ConfirmDialog
        open={canDeleteSupplier && deleteTarget !== null}
        title="确认删除"
        description={`确定删除供应商 ${deleteTarget?.name}？此操作不可撤销。`}
        confirmLabel={isDeleting ? "删除中..." : "删除"}
        variant="destructive"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <MessageDialog open={messageOpen} title={messageContent.title} description={messageContent.description} onClose={() => setMessageOpen(false)} />


      {canOpenSupplierChanges && reviewOpen && user && (
        <SupplierChangeReviewDialog
          key={String(canReviewSupplierChanges(user))}
          brands={brands}
          onClose={() => setReviewOpen(false)}
          onApproved={() => void load()}
        />
      )}

      <OperationLogDialog
        module="supplier"
        title="供应商管理操作日志"
        open={operationLogOpen}
        onOpenChange={setOperationLogOpen}
      />
    </div>
  )
}
