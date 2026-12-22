"use client"

import Link from "next/link"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { FileSpreadsheet, RefreshCw } from "lucide-react"
import { useAuthSession } from "@/components/jinbankuai/auth-session"
import { Button, buttonClassName } from "@/components/ui/button"
import { ConfirmationDialog } from "@/components/jinbankuai/ui/confirmation-dialog"
import { ImagePreviewDialog } from "@/components/jinbankuai/ui/image-preview-dialog"
import { Input } from "@/components/ui/input"
import { MaterialsEntryFields } from "./materials-entry-fields"
import { MaterialsCorrections } from "./materials-corrections"
import { MaterialsFactory } from "./materials-factory"
import type { SupplierOption } from "@/lib/jinbankuai/suppliers"
import { MaterialsFields, MaterialsVariants, MaterialsWorkbook } from "./materials-workbook"
import { StyleImageThumbnail } from "./style-image-thumbnail"
import {
  ApiError, changeMaterialsFactory, getMaterialsFactoryRequest, getMaterialsAttributes, getMaterialsCollection,
  getMaterialsRequest, previewMaterialsCollection,
  submitManualMaterialsCollection, submitMaterialsCollection, validateMaterialsCollection,
} from "@/lib/jinbankuai/api"
import {
  clearPendingFactory, currentFactoryLabel, matchesFactoryResult, readPendingFactory, savePendingFactory,
  type FactoryChangeResult, type PendingFactoryChange,
  clearPendingMaterials, editableMaterialsRow, isMaterialsIssue, MATERIALS_MAX_BYTES, MATERIALS_MAX_FIELD, MATERIALS_MAX_REMARK, MATERIALS_STYLE_NO,
  matchesMaterialsResult, materialsWorkbookHref, readPendingMaterials, savePendingMaterials, workbookEdits,
  type MaterialsIssue, type MaterialsPreview, type MaterialsResult, type MaterialsValidation, type PendingMaterials, type VariantEdits,
} from "@/lib/jinbankuai/materials-collection"
import { newPickingRequestId } from "@/lib/jinbankuai/picking-pending"
import { showRecordTime } from "@/lib/jinbankuai/style-detail"
import { useReadResult } from "@/lib/jinbankuai/use-read-result"

const outlineLink = `${buttonClassName} border-border bg-card hover:bg-muted min-h-11 border`
type EntryMode = "manual" | "workbook"
type PreviewEntry = { file: File; accountId: string; data: MaterialsPreview }
type ValidatedEntry = {
  accountId: string
  revision: number
  source: EntryMode
  workbook: PreviewEntry | null
  factoryNo?: string
  rows: VariantEdits[]
  remark: string
  styleNo: string
  correctionReason?: string
  result: MaterialsValidation
}

function errorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return "请重新登录飞书，再办理或核对本款。"
    if (error.status === 403) return "当前账号或运行环境只读，无法办理。"
    if (error.status === 413) return "文件不能超过 5 MiB，请换一个文件。"
    if (error.status === 422) return `提交资料格式不符：${error.message}`
    return error.message
  }
  return error instanceof Error ? error.message : "操作失败，请重试。"
}

export function MaterialsEditor({ id, onBusy, onDirty, onRecorded }: {
  id: string
  onBusy: (busy: boolean) => void
  onDirty: (dirty: boolean) => void
  onRecorded: () => void
}) {
  const session = useAuthSession()
  const user = session.state.status === "authenticated" ? session.state.user : null
  const userId = user?.open_id
  const canMaintain = user?.allowed_actions?.includes("materials:edit")
  const load = useCallback((signal: AbortSignal) => getMaterialsCollection(id, signal), [id, userId])
  const { result, refresh } = useReadResult(load)
  const detail = result.status === "success" ? result.data : null
  const [mode, setMode] = useState<EntryMode>("manual")
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<PreviewEntry | null>(null)
  const [manualRows, setManualRows] = useState<VariantEdits[]>([{ row_number: 1 }])
  const [workbookRows, setWorkbookRows] = useState<VariantEdits[]>([])
  const [workbookFactoryNo, setWorkbookFactoryNo] = useState<string | null>(null)
  const [remark, setRemark] = useState("")
  const [styleDraft, setStyleDraft] = useState<string | null>(null)
  const [correctionRevision, setCorrectionRevision] = useState<number | null>(null)
  const [correctionReason, setCorrectionReason] = useState("")
  const [validation, setValidation] = useState<ValidatedEntry | null>(null)
  const [issues, setIssues] = useState<MaterialsIssue[]>([])
  const [confirm, setConfirm] = useState(false)
  const [initial] = useState(() => {
    try {
      return { pending: readPendingMaterials(id), factory: readPendingFactory(id) }
    } catch {
      return null
    }
  })
  const storageReady = initial !== null
  const [pending, setPending] = useState<PendingMaterials | null>(initial?.pending ?? null)
  const [pendingFactory, setPendingFactory] = useState<PendingFactoryChange | null>(initial?.factory ?? null)
  const [busy, setBusy] = useState<"preview" | "validate" | "submit" | "check" | "factory" | null>(null)
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(
    storageReady ? null : { error: true, message: "无法读取待核对记录，请联系管理员，暂勿重新提交。" },
  )
  const [photo, setPhoto] = useState<string | null>(null)
  const sending = useRef(false)
  const feedbackRef = useRef<HTMLParagraphElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [draftAccount, setDraftAccount] = useState<string | null>(null)
  const [originalCorrectionRows, setOriginalCorrectionRows] = useState<VariantEdits[] | null>(null)

  useEffect(() => { if (feedback && !confirm) feedbackRef.current?.focus({ preventScroll: true }) }, [feedback, confirm])
  const correcting = correctionRevision !== null
  const savedWorkbookRows = correcting && detail?.collection?.source === "workbook" &&
    detail.upload?.download_url && detail.collection.variants.length ? detail.collection.variants : undefined
  const correctionChanged = correcting && (remark !== (detail?.collection?.remark ?? "") ||
    manualRows !== originalCorrectionRows)
  useLayoutEffect(() => {
    onDirty(!pending && Boolean(file || styleDraft !== null || correctionReason || correctionChanged ||
      (!correcting && (remark || manualRows.length > 1 ||
        manualRows.some((row) => Object.entries(row).some(([field, value]) => field !== "row_number" && value != null && value !== ""))))))
  }, [correctionChanged, correctionReason, correcting, file, manualRows, onDirty, pending, remark, styleDraft])

  const canSubmitMode = correcting
    ? detail?.can_correct === true && detail.revision === correctionRevision
    : detail?.status === "pending" && detail.can_submit && typeof detail.can_edit_style_no === "boolean"
  const canEdit = Boolean(storageReady && !pending && !pendingFactory && canSubmitMode && canMaintain)
  const workbook = canEdit && preview && preview.file === file && preview.accountId === userId &&
    preview.data.revision === detail?.revision ? preview : null
  const factoryIssue = issues.find((issue) => issue.field === "factory_no")
  const factoryNo = mode === "workbook" && workbook ? workbookFactoryNo?.trim() : undefined
  const rows = mode === "manual" ? manualRows : workbookRows
  const draftVisible = !draftAccount || draftAccount === userId
  const allowEditing = canEdit && draftVisible && !busy
  const hasEntry = mode === "manual" || Boolean(workbook)
  const styleNo = styleDraft ?? detail?.style_no ?? ""
  const formalNumber = styleNo.trim().toUpperCase()
  const validNumber = Boolean(formalNumber && (formalNumber === detail?.style_no?.toUpperCase() ||
    (MATERIALS_STYLE_NO.test(styleNo.trim()) && !formalNumber.startsWith("PENDING-"))))
  const allowAttributes = !!canMaintain && canSubmitMode
  const loadAttributes = useCallback((signal: AbortSignal) =>
    allowAttributes && userId ? getMaterialsAttributes(signal) : Promise.resolve(null), [allowAttributes, userId])
  const { result: dictionary, refresh: refreshDictionary } = useReadResult(loadAttributes)
  const attributes = dictionary.status === "success" ? dictionary.data : null
  const ready = canEdit && draftVisible && validation && validation.accountId === userId && validation.revision === detail?.revision &&
    validation.source === mode && validation.rows === rows && validation.remark === remark.trim() &&
    validation.styleNo.toUpperCase() === formalNumber && validation.correctionReason === (correcting ? correctionReason.trim() : undefined) &&
    (mode === "manual" ? !!validation.result.sha256 : workbook && validation.workbook === workbook && validation.factoryNo === factoryNo) &&
    validation.result.can_submit ? validation : null

  function start(action: NonNullable<typeof busy>) {
    if (sending.current) return false
    sending.current = true
    setBusy(action)
    onBusy(true)
    setFeedback(null)
    return true
  }

  function finish() {
    sending.current = false
    setBusy(null)
    onBusy(false)
  }

  function resetWorkbook() {
    setPreview(null)
    setFile(null)
    setWorkbookRows([])
    setWorkbookFactoryNo(null)
    if (inputRef.current) inputRef.current.value = ""
  }

  function resetDraft() {
    setDraftAccount(null)
    resetWorkbook()
    setManualRows([{ row_number: 1 }])
    setRemark("")
    setStyleDraft(null)
    setCorrectionRevision(null)
    setCorrectionReason("")
    setOriginalCorrectionRows(null)
    setValidation(null)
    setIssues([])
    setConfirm(false)
  }

  function beginCorrection() {
    if (!detail?.can_correct || !user) return
    resetDraft()
    setDraftAccount(user.open_id)
    setMode("manual")
    setCorrectionRevision(detail.revision)
    const variants = detail.collection?.variants
    const keepOriginalLines = detail.collection?.source === "workbook" && !!detail.upload?.download_url
    const initialRows = variants?.length ? variants.map((row, index) =>
      editableMaterialsRow({ ...row, row_number: keepOriginalLines ? row.row_number : index + 1 }),
    ) : [{ row_number: 1 }]
    setOriginalCorrectionRows(initialRows)
    setManualRows(initialRows)
    setRemark(detail.collection?.remark ?? "")
    setFeedback(null)
  }

  function changeMode(next: EntryMode) {
    if (!allowEditing || !userId || next === mode) return
    setDraftAccount(userId)
    setMode(next)
    setValidation(null)
    setIssues(next === "workbook" && workbook ? workbook.data.issues.filter((issue) => issue.field === "factory_no"
      ? (workbookFactoryNo?.trim() || null) === issue.value
      : workbookRows.some((row) => row.row_number === issue.row_number && row[issue.field as keyof VariantEdits] === issue.value)) : [])
    setFeedback(null)
  }

  function changeRows(next: VariantEdits[]) {
    if (!allowEditing || !userId) return
    setDraftAccount(userId)
    if (mode === "manual") setManualRows(next)
    else setWorkbookRows(next)
    setIssues((previous) => previous.filter((issue) => {
      if (issue.field === "factory_no") return true
      const before = rows.find((row) => row.row_number === issue.row_number)
      const after = next.find((row) => row.row_number === issue.row_number)
      return !!before && !!after && before[issue.field as keyof VariantEdits] === after[issue.field as keyof VariantEdits]
    }))
    setValidation(null)
    setFeedback(null)
  }

  function changeWorkbookFactoryNo(next: string) {
    if (!allowEditing || !userId || !workbook) return
    setDraftAccount(userId)
    setWorkbookFactoryNo(next)
    setIssues((previous) => previous.filter((issue) => issue.field !== "factory_no"))
    setValidation(null)
    setFeedback(null)
  }

  function showIssues(next: MaterialsIssue[]) {
    setIssues(next)
    if (mode === "workbook" && next.some((issue) => issue.field === "factory_no")) {
      setWorkbookFactoryNo((previous) => previous ?? workbook?.data.factory_no ?? "")
    }
  }

  async function previewFile() {
    if (!allowEditing || !detail || !file || !user || !start("preview")) return
    setValidation(null)
    try {
      const actor = await session.recheck()
      if (actor?.open_id !== user.open_id) throw new Error("账号已切换或失效，请重新登录后预览。")
      const data = await previewMaterialsCollection(id, file, detail.revision, AbortSignal.timeout(25000))
      setDraftAccount(actor.open_id)
      setPreview({ file, accountId: actor.open_id, data })
      if (!formalNumber && detail.can_edit_style_no && data.style_code) setStyleDraft(data.style_code)
      // Re-preview after an independent factory change retains edits bound to these exact bytes and account.
      if (preview?.file !== file || preview.accountId !== actor.open_id || preview.data.sha256 !== data.sha256) {
        setWorkbookRows(data.variants.map(editableMaterialsRow))
        setWorkbookFactoryNo(data.issues.some((issue) => issue.field === "factory_no") ? data.factory_no ?? "" : null)
      }
      setIssues(data.issues)
      if (!data.dictionary_available) setFeedback({ error: false, message: "已读取工作簿。中台材质字典暂不可用，恢复后才能提交。" })
    } catch (error) {
      setFeedback({ error: true, message: errorText(error) })
    } finally { finish() }
  }

  async function validate() {
    if (!allowEditing || !detail || !user || !hasEntry) return
    if (!validNumber) {
      setFeedback({ error: true, message: "请填写有效的正式货号。" })
      return
    }
    if (mode === "workbook" && workbook?.data.style_code && workbook.data.style_code !== formalNumber) {
      setFeedback({ error: true, message: "Excel 表内款号与正式货号不一致，请核对后再提交。" })
      return
    }
    const reason = correcting ? correctionReason.trim() : undefined
    if (correcting && !reason) {
      setFeedback({ error: true, message: "请填写更正原因。" })
      return
    }
    if (!start("validate")) return
    setValidation(null)
    try {
      const actor = await session.recheck()
      if (actor?.open_id !== user.open_id) throw new Error("账号已切换或失效，请重新登录后校验。")
      const trimmedRemark = remark.trim()
      const data = await validateMaterialsCollection(id, {
        expected_revision: detail.revision, style_no: formalNumber, correction_reason: reason,
        variants: rows, remark: trimmedRemark, source: mode, factory_no: factoryNo,
      }, AbortSignal.timeout(25000))
      showIssues(data.issues)
      if (!data.dictionary_available) {
        setFeedback({ error: true, message: "中台材质字典暂不可用。资料已保留，请恢复权限或连接后重试。" })
        return
      }
      if (!data.can_submit || (mode === "manual" && !data.sha256)) {
        setFeedback({ error: true, message: data.issues.length ? "资料校验未通过，请修正标出的字段后再检查。" : "资料暂未通过校验，请核对后重试。" })
        return
      }
      setDraftAccount(actor.open_id)
      setValidation({ accountId: actor.open_id, revision: detail.revision, source: mode, workbook, rows, factoryNo,
        remark: trimmedRemark, styleNo: data.style_no, correctionReason: reason, result: data })
      setConfirm(true)
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
    finally { finish() }
  }

  async function complete(entry: PendingMaterials, response: MaterialsResult) {
    if (!matchesMaterialsResult(response, entry)) throw new Error("回读结果与原请求、款式或资料不一致。")
    const latest = await getMaterialsCollection(id, AbortSignal.timeout(15000))
    const source = entry.source ?? "workbook"
    const digest = latest.collection?.source === source ? latest.collection.sha256
      : source === "workbook" && !latest.collection ? latest.upload?.sha256 : undefined
    if (latest.status !== "completed" || latest.revision < response.revision ||
        (latest.revision === response.revision && (digest !== entry.sha256 || (entry.styleNo && latest.style_no !== entry.styleNo)))) {
      throw new Error("暂无法核实本款的完成状态与原资料，请继续核对。")
    }
    clearPendingMaterials(entry)
    setPending(null)
    resetDraft()
    refresh()
    setFeedback({ error: false, message: entry.correcting ? "更正已保存，已安排下单审批重新核对。" : "资料收集已完成，可前往本款的下单审批。" })
    onRecorded()
  }

  async function submit() {
    const checked = ready
    if (!checked || !user || !confirm || !start("submit")) return
    let entry: PendingMaterials | undefined
    let received = false
    try {
      const actor = await session.recheck()
      if (actor?.open_id !== checked.accountId) throw new Error("账号已切换或失效，请重新校验。")
      const latest = await getMaterialsCollection(id, AbortSignal.timeout(15000))
      if (latest.revision !== checked.revision || (checked.correctionReason
        ? !latest.can_correct || latest.status !== "completed"
        : !latest.can_submit || latest.status !== "pending" || typeof latest.can_edit_style_no !== "boolean")) {
        setValidation(null)
        refresh()
        onRecorded()
        throw new Error(latest.unavailable_reason ?? "本款资料状态或版本已变化，请重新核对。")
      }
      const sourceFile = checked.source === "workbook" ? checked.workbook : null
      const sha256 = sourceFile?.data.sha256 ?? checked.result.sha256
      if (!sha256) throw new Error("缺少本次核验结果，请重新校验。")
      const next: PendingMaterials = { id, accountId: actor.open_id, requestId: newPickingRequestId(), revision: checked.revision,
        sha256, filename: sourceFile?.data.filename ?? (checked.correctionReason ? "更正已提交资料" : "手工填写"),
        source: checked.result.collection_source,
        styleNo: checked.styleNo, correcting: Boolean(checked.correctionReason) }
      savePendingMaterials(next)
      entry = next
      setPending(next)
      const writeSignal = AbortSignal.timeout(30000)
      const common = { style_no: checked.styleNo, correction_reason: checked.correctionReason, remark: checked.remark }
      const response = sourceFile
        ? await submitMaterialsCollection(id, sourceFile.file, sourceFile.data, next.requestId, {
          ...common, edits: workbookEdits(sourceFile.data.variants, checked.rows), factory_no: checked.factoryNo,
        }, writeSignal)
        : await submitManualMaterialsCollection(id, {
          ...common, expected_revision: checked.revision, request_id: next.requestId, variants: checked.rows, sha256,
        }, writeSignal)
      received = true
      await complete(next, response)
    } catch (error) {
      const details = error instanceof ApiError && error.payload && typeof error.payload === "object" ? error.payload : null
      const rejected = !received && error instanceof ApiError &&
        ([400, 401, 403, 404, 405, 409, 413, 422].includes(error.status) ||
          (error.status === 503 && details && "code" in details && details.code === "dictionary_unavailable"))
      if (entry && !rejected) {
        setFeedback({ error: true, message: "结果待核对。已保留原请求，请回读结果，暂勿重复提交。" })
      } else {
        if (entry) {
          try { clearPendingMaterials(entry); setPending(null) }
          catch {
            setFeedback({ error: true, message: "无法更新待核对记录，请联系管理员。" })
            return
          }
        }
        setValidation(null)
        if (details && "issues" in details && Array.isArray(details.issues) && details.issues.every(isMaterialsIssue)) {
          showIssues(details.issues)
        } else if (error instanceof ApiError && error.status === 409) {
          refresh()
          onRecorded()
        }
        setFeedback({ error: true, message: errorText(error) })
      }
    } finally { setConfirm(false); finish() }
  }

  async function check() {
    if (!pending || userId !== pending.accountId || !start("check")) return
    try {
      if ((await session.recheck())?.open_id !== pending.accountId) throw new Error("请使用原提交账号登录后核对。")
      const response = await getMaterialsRequest(pending.requestId, AbortSignal.timeout(15000))
      if (response?.request_id !== pending.requestId || response.retry_allowed !== false) throw new Error("回读结果与原请求不匹配。")
      if (response.state === "recorded" && response.result) await complete(pending, response.result)
      else setFeedback({ error: true, message: "暂未查到本次提交，请稍后继续核对同一请求。" })
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
    finally { finish() }
  }

  async function completeFactory(entry: PendingFactoryChange, response: FactoryChangeResult) {
    if (!matchesFactoryResult(response, entry)) throw new Error("回读结果与原工厂变更请求不一致。")
    const latest = await getMaterialsCollection(id, AbortSignal.timeout(15000))
    if (latest.revision < response.revision || (latest.revision === response.revision &&
      (latest.status !== entry.status || latest.factory_supplier?.id !== entry.supplierId || latest.factory !== response.supplier.name))) {
      throw new Error("暂无法核实本次工厂变更，请继续核对。")
    }
    clearPendingFactory(entry)
    setPendingFactory(null)
    setValidation(null)
    setIssues([])
    refresh()
    onRecorded()
    const message = latest.revision > response.revision ? "工厂变更已记录，后续又有更新，请核对当前资料。" : `工厂已更换为${currentFactoryLabel(latest)}。`
    setFeedback({ error: false, message: message + (preview ? "请重新预览工作簿，原编辑已保留。" : "") })
  }

  async function saveFactory(supplier: SupplierOption, reason: string) {
    if (!userId || !detail?.can_edit_factory || !storageReady || pending || pendingFactory || correcting || !start("factory")) return
    let entry: PendingFactoryChange | undefined
    let received = false
    try {
      if ((await session.recheck())?.open_id !== userId) throw new Error("账号已切换或失效，请重新核对工厂。")
      const next = { id, accountId: userId, requestId: newPickingRequestId(), revision: detail.revision,
        status: detail.status, supplierId: supplier.id }
      savePendingFactory(next)
      entry = next
      setPendingFactory(next)
      const response = await changeMaterialsFactory(id, {
        request_id: next.requestId, expected_actor_open_id: userId, expected_revision: detail.revision,
        expected_factory: detail.factory, expected_supplier_id: detail.factory_supplier?.id ?? null,
        supplier_id: supplier.id, supplier_name: supplier.name, factory_code: supplier.factory_code, reason,
      }, AbortSignal.timeout(30000))
      received = true
      await completeFactory(next, response)
    } catch (error) {
      const rejected = !received && error instanceof ApiError && [400, 401, 403, 404, 405, 409, 413, 422].includes(error.status)
      if (entry && !rejected) {
        setFeedback({ error: true, message: "工厂变更结果待核对。已保留原请求，暂勿重复提交。" })
      } else {
        if (entry) {
          try { clearPendingFactory(entry); setPendingFactory(null) }
          catch { setFeedback({ error: true, message: "无法更新待核对记录，请联系管理员。" }); return }
        }
        if (error instanceof ApiError && error.status === 409) { refresh(); onRecorded() }
        setFeedback({ error: true, message: errorText(error) })
      }
    } finally { finish() }
  }

  async function checkFactory() {
    if (!pendingFactory || userId !== pendingFactory.accountId || !start("factory")) return
    try {
      if ((await session.recheck())?.open_id !== pendingFactory.accountId) throw new Error("请使用原提交账号登录后核对。")
      const response = await getMaterialsFactoryRequest(pendingFactory.requestId, AbortSignal.timeout(15000))
      if (response?.request_id !== pendingFactory.requestId || response.retry_allowed !== false) throw new Error("回读结果与原请求不匹配。")
      if (response.state === "recorded" && response.result) await completeFactory(pendingFactory, response.result)
      else setFeedback({ error: true, message: "暂未查到本次工厂变更，请稍后继续核对同一请求。" })
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
    finally { finish() }
  }

  const title = detail?.style_no ?? "未绑定货号"
  const download = user && materialsWorkbookHref(id, detail?.upload?.download_url)
  return (
    <div className="min-w-0 space-y-4 p-4 sm:p-5" aria-busy={busy !== null}>
      {feedback && <p ref={feedbackRef} tabIndex={-1} role={feedback.error ? "alert" : "status"} className={`text-sm [overflow-wrap:anywhere] ${feedback.error ? "text-danger" : "text-success"}`}>{feedback.message}</p>}
      {pendingFactory && (
        <div className="border-border bg-muted space-y-2 rounded-lg border p-3 text-sm">
          <p className="font-semibold">工厂变更结果待核对</p>
          {userId === pendingFactory.accountId ? <>
            <p className="text-muted-foreground [overflow-wrap:anywhere]">原请求 {pendingFactory.requestId}</p>
            <Button variant="outline" disabled={!!busy} onClick={() => void checkFactory()}>{busy === "factory" ? "正在核对…" : "回读工厂变更结果"}</Button>
          </> : <p>请使用原提交账号登录后核对。</p>}
        </div>
      )}
      {pending && (
        <div className="border-border bg-muted space-y-2 rounded-lg border p-3 text-sm">
          <p className="font-semibold">资料收集结果待核对</p>
          <p className="text-muted-foreground [overflow-wrap:anywhere]">{pending.filename} · 原请求 {pending.requestId}</p>
          {userId === pending.accountId ? <Button variant="outline" disabled={!!busy} onClick={() => void check()}>{busy === "check" ? "正在回读…" : "回读提交结果"}</Button>
            : <p>请使用原提交账号登录后核对。</p>}
        </div>
      )}
      {result.status === "loading" && <p className="text-muted-foreground text-sm" role="status">正在读取本款资料…</p>}
      {result.status === "error" && <div className="space-y-3" role="alert"><p className="text-danger text-sm">{result.message}</p><Button variant="outline" disabled={!!busy} onClick={refresh}>重试本款详情</Button></div>}
      {detail && (
        <>
          <div className="flex items-start gap-3">
            <StyleImageThumbnail image={detail.image} styleNo={title} disabled={!!busy} onPreview={setPhoto} />
            <div className="min-w-0 space-y-1">
              <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{title}</h2>
              <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">永久 UUID：{id}</p>
              <p className={`text-sm ${detail.status === "completed" ? "text-success" : "text-muted-foreground"}`}>{detail.status === "completed" ? "已完成资料收集" : "待收集"}</p>
            </div>
          </div>
          <MaterialsFields fields={[["品牌", detail.brand_name], ["买手", detail.buyer_label], ["当前工厂", currentFactoryLabel(detail)], ["工厂货号", detail.factory_no], ["商品当前环节", detail.current_node]]} />
          {canMaintain && userId && detail.can_edit_factory && storageReady && !pending && !pendingFactory && !correcting && draftVisible && (
            <MaterialsFactory key={`${userId}:${detail.revision}`} detail={detail} disabled={!!busy} hasWorkbook={!!preview}
              onSave={(supplier, reason) => void saveFactory(supplier, reason)} />
          )}
          {detail.status === "pending" && user && detail.factory_supplier && <MaterialsCorrections id={id} />}
          {detail.status === "completed" && !correcting ? (
            <section className="border-border space-y-4 border-t pt-4" aria-label="已收集资料">
              <p className="text-muted-foreground text-sm">完成时间：{showRecordTime(detail.completed_at)}</p>
              {!user ? <p className="text-muted-foreground text-sm">请登录后查看收集的商品资料。</p>
                : detail.upload ? <MaterialsWorkbook workbook={detail.upload} variants={detail.collection?.variants} />
                : detail.collection ? <MaterialsVariants variants={detail.collection.variants} />
                : <p className="text-muted-foreground text-sm">这条记录没有可展示的商品资料。</p>}
              {!!detail.collection?.remark && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">备注：{detail.collection.remark}</p>}
              <div className="flex flex-wrap gap-2">
                {download && <a className={outlineLink} href={download}>下载原始工作簿</a>}
                {canMaintain && detail.can_correct && storageReady && !pending && !pendingFactory && <Button variant="outline" disabled={!!busy} onClick={beginCorrection}>更正已提交资料</Button>}
              </div>
              {user && typeof detail.can_correct === "boolean" && <MaterialsCorrections id={id} />}
            </section>
          ) : user && !canMaintain ? (
            <p className="text-muted-foreground text-sm">当前账号仅可查看资料。</p>
          ) : !pending && !pendingFactory && (
            <section className="border-border space-y-4 border-t pt-4" aria-labelledby="materials-entry-heading">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="materials-entry-heading" className="font-semibold">{correcting ? "更正本款资料" : "填写本款资料"}</h3>
                {correcting && <Button variant="outline" disabled={!!busy} onClick={resetDraft}>放弃更正</Button>}
              </div>
              {!canSubmitMode ? <p className="text-muted-foreground text-sm">{correcting ? "资料版本已更新，请重新打开更正。" :
                detail.unavailable_reason ?? "资料提交功能暂不可用，请刷新后重试。"}</p>
                : session.state.status === "error" ? <div className="space-y-2"><p role="alert" className="text-danger text-sm">{session.state.message}</p><Button variant="outline" onClick={session.retry}>重试账号核对</Button></div>
                : !user ? <p className="text-muted-foreground text-sm">{session.state.status === "loading" ? "正在核对登录账号…" : <><Link className="text-foreground underline underline-offset-4" href="/login">登录飞书</Link>后即可填写或导入 Excel。</>}</p>
                : !draftVisible ? <div className="space-y-2">
                  <p role="alert" className="text-danger text-sm">当前账号与表单的填写账号不同。请切回原账号，或清空表单后重新填写。</p>
                  <Button variant="outline" onClick={resetDraft}>清空表单</Button>
                </div>
                : (
                  <>
                    <div className="space-y-1.5">
                      <label htmlFor="materials-style-no" className="block text-sm font-medium">正式货号（必填）</label>
                      <Input id="materials-style-no" value={styleNo} className="min-h-11" autoComplete="off" maxLength={32}
                        autoCapitalize="characters" readOnly={!detail.can_edit_style_no} disabled={!allowEditing} required
                        aria-describedby="materials-style-no-help" onChange={(event) => {
                          setDraftAccount(user.open_id)
                          setStyleDraft(event.target.value)
                          setValidation(null)
                          setFeedback(null)
                        }} />
                      <p id="materials-style-no-help" className="text-muted-foreground text-xs">
                        {detail.can_edit_style_no ? "填写商品中台使用的整款货号，不是工厂货号。同款各颜色共用。" : "已绑定的正式货号，可更正其他资料。"}
                      </p>
                    </div>
                    <div className="bg-muted grid grid-cols-2 gap-1 rounded-lg p-1" role="group" aria-label="资料填写方式">
                      <Button type="button" className="min-w-0 px-1" variant={mode === "manual" ? "default" : "ghost"} disabled={!allowEditing} aria-pressed={mode === "manual"} onClick={() => changeMode("manual")}>{correcting ? "修改已提交资料" : "手工填写"}</Button>
                      <Button type="button" className="min-w-0 px-1" variant={mode === "workbook" ? "default" : "ghost"} disabled={!allowEditing} aria-pressed={mode === "workbook"} onClick={() => changeMode("workbook")}>导入 Excel</Button>
                    </div>
                    {mode === "workbook" && !workbook && (
                      <div className="space-y-2">
                        <label htmlFor="materials-file" className="block text-sm font-medium">选择 Excel 文件</label>
                        <input ref={inputRef} id="materials-file" type="file" accept=".xlsx" disabled={!allowEditing} aria-describedby="materials-file-help"
                          className="border-border bg-background file:border-border focus-visible:ring-ring block min-h-11 w-full min-w-0 rounded-lg border p-2 text-sm file:mr-2 file:rounded-md file:border file:bg-card file:px-2 file:py-1 focus-visible:ring-2 focus-visible:outline-none"
                          onChange={(event) => {
                            const next = event.target.files?.[0] ?? null
                            setPreview(null); setWorkbookRows([]); setWorkbookFactoryNo(null); setValidation(null); setIssues([]); setFeedback(null)
                            if (next && (!/\.xlsx$/i.test(next.name) || next.size === 0 || next.size > MATERIALS_MAX_BYTES)) {
                              event.target.value = ""
                              setFile(null)
                              setFeedback({ error: true, message: "请选择有效的 .xlsx 文件，大小不超过 5 MiB。" })
                            } else {
                              setDraftAccount(user.open_id)
                              setFile(next)
                            }
                          }} />
                        <p id="materials-file-help" className="text-muted-foreground text-xs leading-relaxed">
                          每次一个款，同款多色可放在同一表内。仅支持 .xlsx，最多 5 MiB；公式请先粘贴为值。
                        </p>
                        {file && <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">已选：{file.name}</p>}
                        <Button type="button" variant="outline" disabled={!file || !allowEditing} onClick={() => void previewFile()}>
                          <FileSpreadsheet aria-hidden="true" className="size-4" />{busy === "preview" ? "正在导入…" : "导入工作簿"}
                        </Button>
                      </div>
                    )}
                    {mode === "workbook" && workbook && (
                      <div className="border-border bg-muted/40 space-y-3 rounded-lg border p-3" aria-label="原始工作簿预览">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-semibold">已导入工作簿</h4>
                          <Button type="button" variant="ghost" disabled={!allowEditing}
                            onClick={() => { resetWorkbook(); setIssues([]); setValidation(null); setFeedback(null) }}>
                            更换工作簿
                          </Button>
                        </div>
                        <MaterialsWorkbook workbook={workbook.data} />
                        <p className="text-muted-foreground text-xs">请在下方核对并修正资料。网页改动会随本款资料保存，原 Excel 不变。</p>
                        {workbook.data.stated_uuid ? <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">表内 UUID：{workbook.data.stated_uuid}</p> : <p className="text-xs">表内没有永久 UUID，请核对货号和各色资料确属当前款。</p>}
                        {workbook.data.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs">{workbook.data.warnings.map((warning, index) => <li key={index} className="[overflow-wrap:anywhere]">{warning}</li>)}</ul>}
                      </div>
                    )}
                    {hasEntry && (
                      <>
                        {workbook && factoryNo !== undefined && (
                          <div className={`space-y-2 rounded-lg border p-3 ${factoryIssue ? "border-danger/40" : "border-border"}`}>
                            <label htmlFor="materials-factory-no" className="block text-sm font-medium">修正工厂货号</label>
                            <p id="materials-factory-no-help" className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                              {workbook?.data.matched_factory_no && <>本款记录的工厂货号：<span className="text-foreground font-medium">{workbook.data.matched_factory_no}</span>。 </>}
                              确认原表确属本款后再修正，修改会应用到本次导入的各颜色。
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Input id="materials-factory-no" value={workbookFactoryNo ?? ""} maxLength={MATERIALS_MAX_FIELD} autoComplete="off"
                                disabled={!allowEditing} aria-invalid={!!factoryIssue}
                                aria-describedby={`materials-factory-no-help${factoryIssue ? " materials-factory-no-issue" : ""}`}
                                className="min-h-11 flex-1 basis-32" onChange={(event) => changeWorkbookFactoryNo(event.target.value)} />
                              {workbook?.data.matched_factory_no && (
                                <Button type="button" variant="outline" disabled={!allowEditing || factoryNo === workbook.data.matched_factory_no}
                                  onClick={() => changeWorkbookFactoryNo(workbook.data.matched_factory_no ?? "")}>
                                  使用本款工厂货号
                                </Button>
                              )}
                            </div>
                            {factoryIssue && <p id="materials-factory-no-issue" role="alert" className="text-danger text-xs [overflow-wrap:anywhere]">{factoryIssue.message}</p>}
                          </div>
                        )}
                        <div className="border-border bg-muted/40 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                          <div className="min-w-0 flex-1 basis-36 space-y-1">
                            <p className="text-sm font-medium">材质选项</p>
                            <p className={`text-xs [overflow-wrap:anywhere] ${dictionary.status === "error" ? "text-danger" : "text-muted-foreground"}`}
                              role={dictionary.status === "error" ? "alert" : "status"}>
                              {dictionary.status === "loading" ? "正在读取中台辅助属性…"
                                : dictionary.status === "error" ? dictionary.message
                                : "取自商品中台「辅助属性管理」。在中台补充后，刷新选项再校验。"}
                            </p>
                          </div>
                          <Button type="button" variant="outline" disabled={!allowEditing || dictionary.status === "loading"}
                            onClick={() => { setValidation(null); refreshDictionary() }}><RefreshCw aria-hidden="true" className="size-4" />刷新选项</Button>
                        </div>
                        {mode === "manual" && !savedWorkbookRows && <p className="text-muted-foreground text-xs">每行须填写颜色并选择至少一种材质。首单和上市日期可以留空。</p>}
                        <MaterialsEntryFields key={mode} rows={rows} originals={mode === "workbook" ? workbook?.data.variants : savedWorkbookRows}
                          attributes={attributes} issues={issues.filter((issue) => issue.field !== "factory_no")} disabled={!allowEditing} onChange={changeRows} />
                        <div className="space-y-1">
                          <label htmlFor="materials-remark" className="block text-sm font-medium">备注（选填）</label>
                          <textarea id="materials-remark" value={remark} maxLength={MATERIALS_MAX_REMARK} rows={3} disabled={!allowEditing}
                            onChange={(event) => { setDraftAccount(user.open_id); setRemark(event.target.value); setValidation(null); setFeedback(null) }}
                            className="border-input bg-background focus-visible:ring-ring w-full min-w-0 resize-y rounded-md border px-3 py-2 text-base focus-visible:ring-2 focus-visible:outline-none md:text-sm" />
                        </div>
                        {correcting && <div className="space-y-1">
                          <label htmlFor="materials-correction-reason" className="block text-sm font-medium">更正原因（必填）</label>
                          <textarea id="materials-correction-reason" value={correctionReason} maxLength={MATERIALS_MAX_REMARK} rows={3}
                            disabled={!allowEditing} required onChange={(event) => {
                              setCorrectionReason(event.target.value); setValidation(null); setFeedback(null)
                            }}
                            className="border-input bg-background focus-visible:ring-ring w-full resize-y rounded-md border px-3 py-2 text-base focus-visible:ring-2 focus-visible:outline-none md:text-sm" />
                        </div>}
                        <Button type="button" className="whitespace-normal" disabled={!allowEditing || dictionary.status === "loading"} onClick={() => void validate()}>
                          {busy === "validate" ? "正在校验资料…" : correcting ? "校验并确认更正" : "校验并确认提交"}
                        </Button>
                      </>
                    )}
                  </>
                )}
            </section>
          )}
        </>
      )}
      {photo && <ImagePreviewDialog url={photo} title={`${title}鞋款图片`} onClose={() => setPhoto(null)} />}
      <ConfirmationDialog open={confirm} title={correcting ? "确认更正本款资料" : "确认提交本款资料"} busy={!!busy} onClose={() => setConfirm(false)}>
        <p className="text-sm leading-relaxed [overflow-wrap:anywhere]">
          将「{validation?.workbook?.data.filename ?? (correcting ? "更正已提交资料" : "手工填写")}」的 {validation?.rows.length ?? 0} 行资料绑定到货号 <strong>{validation?.styleNo}</strong>。
          {correcting ? " 保存后，下单审批需重新核对。" : " 保存后，开启下单审批。"}
        </p>
        {!!validation?.factoryNo && <p className="text-muted-foreground mt-2 text-sm [overflow-wrap:anywhere]">
          工厂货号：{validation.workbook?.data.factory_no ?? "原表未填"} → {validation.factoryNo}
        </p>}
        {!!validation?.remark && <p className="text-muted-foreground mt-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">备注：{validation.remark}</p>}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={!!busy} onClick={() => setConfirm(false)}>返回核对</Button>
          <Button disabled={!!busy || !ready} onClick={() => void submit()}>{busy === "submit" ? <><RefreshCw aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />正在提交…</> : correcting ? "确认更正" : "确认提交"}</Button>
        </div>
      </ConfirmationDialog>
    </div>
  )
}
