"use client"

import { useContext, useEffect, useState } from "react"
import { FeatureAccessContext } from "@/components/auth/feature-access-context"
import { canViewBrand } from "@/lib/access-groups"
import Link from "next/link"
import {
  Archive,
  ArrowLeft,
  CheckCheck,
  LockKeyhole,
  RefreshCw,
  RotateCcw,
  Save,
  Undo2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { getBrandRules, getStockAlertOptions, saveBrandRules } from "@/lib/api"
import { useStockModuleOptions } from "@/lib/stock-module-query"
import type {
  BrandRuleField,
  BrandRuleRecord,
  BrandRuleValues,
} from "@/lib/stock-replenishment"
import { cn } from "@/lib/utils"

const supported = ["smiley", "cbanner_mens", "cbanner_womens", "eblan"]
type Draft = Record<string, string[]>

function fieldsOf(record: BrandRuleRecord) {
  return record.groups.flatMap((group) => group.fields)
}

function toDraft(record: BrandRuleRecord, defaults = false): Draft {
  return Object.fromEntries(
    fieldsOf(record).map((field) => {
      const value = defaults ? field.default : record.values[field.key]
      return [field.key, (Array.isArray(value) ? value : [value]).map(String)]
    })
  )
}

function checkRow(field: BrandRuleField, row: string[]) {
  const values = row.map(Number)
  if (
    row.some((n) => !n.trim()) ||
    values.some(
      (n) =>
        !Number.isFinite(n) ||
        n < field.min ||
        n > field.max ||
        Math.abs(n / field.step - Math.round(n / field.step)) > 1e-8
    )
  ) {
    return `请输入 ${field.min}–${field.max} ${field.unit}，步长 ${field.step}`
  }
  if (field.total && values.reduce((a, b) => a + b, 0) !== field.total)
    return `合计须为 ${field.total}${field.unit}`
  if (
    field.order &&
    values.some(
      (v, i) =>
        i > 0 &&
        (field.order === "asc" ? v <= values[i - 1] : v >= values[i - 1])
    )
  )
    return field.order === "asc" ? "各项须从左到右递增" : "各项须从左到右递减"
  return ""
}

function RuleEditor({
  field,
  row,
  initial,
  readOnly,
  change,
}: {
  field: BrandRuleField
  row: string[]
  initial: string[]
  readOnly: boolean
  change: (row: string[]) => void
}) {
  const error = checkRow(field, row)
  const total = row.reduce((sum, value) => sum + Number(value), 0)
  const label = (index: number) => {
    const name = field.columns?.[index]
    return name && /^\d+$/.test(name) ? name + " 码" : name
  }
  const input = (value: string, index: number) => (
    <Input
      aria-label={[field.label, label(index)].filter(Boolean).join(" ")}
      aria-invalid={Boolean(error)}
      aria-describedby={error ? field.key + "-error" : undefined}
      readOnly={readOnly}
      type="number"
      inputMode={field.step < 1 ? "decimal" : "numeric"}
      value={value}
      step={field.step}
      min={field.min}
      max={field.max}
      onChange={(event) =>
        change(row.map((v, i) => (i === index ? event.target.value : v)))
      }
      className={cn(
        "min-w-0 [appearance:textfield] px-2 text-center tabular-nums [&::-webkit-inner-spin-button]:appearance-none",
        readOnly && "border-transparent bg-muted/50 shadow-none",
        value !== initial[index] && !error && "border-primary/50 bg-primary/5"
      )}
    />
  )
  return (
    <div className={cn("min-w-0", field.columns && "col-span-full")}>
      <div className="mb-2 flex items-center justify-between gap-2 text-sm font-medium">
        <span>{field.label}</span>
        {field.columns && (
          <span
            className={cn(
              "text-xs text-muted-foreground tabular-nums",
              error && "text-destructive"
            )}
          >
            {field.total
              ? `合计 ${total} / ${field.total} ${field.unit}`
              : `单位（${field.unit}）`}
          </span>
        )}
      </div>
      {field.columns ? (
        <div
          className={cn(
            "grid gap-2",
            row.length === 10
              ? "grid-cols-5 lg:grid-cols-10"
              : row.length === 7
                ? "grid-cols-4 md:grid-cols-7"
                : row.length === 6
                  ? "grid-cols-3 md:grid-cols-6"
                  : row.length === 4
                    ? "grid-cols-4"
                    : "grid-cols-3"
          )}
        >
          {row.map((value, i) => (
            <label
              key={i}
              className="flex min-w-0 flex-col justify-end gap-1.5 text-center text-xs text-muted-foreground [&_input]:text-foreground"
            >
              {label(i)}
              {input(value, i)}
            </label>
          ))}
        </div>
      ) : (
        <div className="relative [&_input]:pr-16 [&_input]:pl-3 [&_input]:text-left">
          {input(row[0], 0)}
          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
            {field.unit}
          </span>
        </div>
      )}
      {error && (
        <p id={field.key + "-error"} className="mt-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export function BrandRulesPage({ initialBrand }: { initialBrand?: string }) {
  const user = useContext(FeatureAccessContext)
  const options = useStockModuleOptions(getStockAlertOptions)
  const brands = (options.data?.brands ?? []).filter((b) =>
    supported.includes(b.value) && canViewBrand(user, "/stock-alerts/replenishment", b.value)
  )
  const [selected, setSelected] = useState(initialBrand)
  const brand =
    brands.find((b) => b.value === selected)?.value ?? brands[0]?.value
  const [record, setRecord] = useState<BrandRuleRecord | null>(null)
  const [section, setSection] = useState("")
  const [draft, setDraft] = useState<Draft>({})
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!brand) return
    const controller = new AbortController()
    getBrandRules(brand, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setRecord(result)
        setDraft(toDraft(result))
        setSection(result.groups[0].section)
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "规则加载失败")
      })
    return () => controller.abort()
  }, [brand, revision])

  const current = record?.brand === brand ? record : null
  const fields = current ? fieldsOf(current) : []
  const initial = current ? toDraft(current) : {}
  const sections = [...new Set(current?.groups.map((group) => group.section))]
  const changed = fields.filter((f) =>
    draft[f.key].some((v, i) => v !== initial[f.key][i])
  )
  const invalid = fields.filter((f) => checkRow(f, draft[f.key]))
  const dirty = changed.length > 0
  useEffect(() => {
    if (!dirty) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])

  function allowDiscard() {
    return !saving && (!dirty || window.confirm("放弃当前品牌未保存的修改？"))
  }

  function load(next: string | undefined) {
    if (!allowDiscard()) return
    setRecord(null)
    setSelected(next)
    setError("")
    setNotice("")
    setRevision((v) => v + 1)
  }

  async function save() {
    if (!current?.can_edit || !dirty || invalid.length || saving) return
    const values: BrandRuleValues = {}
    for (const field of fields) {
      const row = draft[field.key].map(Number)
      values[field.key] = field.columns ? row : row[0]
    }
    setSaving(true)
    setError("")
    setNotice("")
    try {
      const result = await saveBrandRules({
        brand: current.brand,
        version: current.version,
        values,
      })
      setRecord(result)
      setDraft(toDraft(result))
      setNotice(`${result.label}规则已保存，版本 ${result.version} 已生效`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "规则保存失败，请重试")
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="mx-auto max-w-[1160px] space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Archive className="size-3.5" />存 / 补货计划
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">规则管理</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            按品牌维护商品分级、补货条件与配码比例。保存后用于补货建议、经营总览和单款试算。
          </p>
        </div>
        <Button asChild variant="outline" size="lg">
          <Link
            href="/stock-alerts/replenishment"
            onClick={(event) => {
              if (!allowDiscard()) event.preventDefault()
            }}
          >
            <ArrowLeft />
            补货建议
          </Link>
        </Button>
      </header>
      <div className="flex flex-wrap gap-2" role="group" aria-label="品牌">
        {brands.map((b) => (
          <Button
            key={b.value}
            aria-pressed={brand === b.value}
            variant={brand === b.value ? "default" : "outline"}
            size="lg"
            className="px-4"
            disabled={saving}
            onClick={() => {
              if (brand !== b.value) load(b.value)
            }}
          >
            {b.label}
          </Button>
        ))}
      </div>
      {options.error ? (
        <p role="alert">{options.error}</p>
      ) : (
        !current &&
        !error && (
          <div
            role="status"
            className="rounded-2xl border bg-card p-10 text-center text-sm text-muted-foreground"
          >
            {options.loading || brand
              ? "正在读取品牌规则…"
              : "商品档案中暂无支持规则管理的品牌"}
          </div>
        )
      )}
      {current && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b">
            <div
              className="flex gap-4 sm:gap-7"
              role="group"
              aria-label="规则分类"
            >
              {sections.map((name) => {
                const keys = current.groups
                  .filter((g) => g.section === name)
                  .flatMap((g) => g.fields.map((f) => f.key))
                const hasError = invalid.some((f) => keys.includes(f.key))
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={section === name}
                    className={cn(
                      "flex cursor-pointer items-center gap-1.5 border-b-2 border-transparent py-3 text-sm font-medium text-muted-foreground hover:text-foreground",
                      section === name && "border-primary text-foreground"
                    )}
                    onClick={() => setSection(name)}
                  >
                    {name}
                    {changed.some((f) => keys.includes(f.key)) && (
                      <span
                        aria-label={hasError ? "有误" : "已修改"}
                        className={cn(
                          "size-1.5 rounded-full bg-primary",
                          hasError && "bg-destructive"
                        )}
                      />
                    )}
                  </button>
                )
              })}
            </div>
            <div className="flex items-center gap-2 pb-2 text-xs text-muted-foreground sm:pb-0">
              {!current.can_edit && (
                <>
                  <LockKeyhole className="size-3.5" />
                  只读 ·{" "}
                </>
              )}
              版本 {current.version}
              {current.updated_at && (
                <time dateTime={current.updated_at}>
                  {new Date(current.updated_at).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </time>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="重新加载"
                disabled={saving}
                onClick={() => load(brand)}
              >
                <RefreshCw />
              </Button>
            </div>
          </div>
          {current.groups
            .filter((g) => g.section === section)
            .map((group) => (
              <section
                key={group.title}
                aria-label={group.title}
                className="rounded-2xl border bg-card shadow-xs"
              >
                <div className="border-b px-4 py-4 sm:px-6">
                  <h2 className="font-semibold">{group.title}</h2>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {group.hint}
                  </p>
                </div>
                <fieldset
                  disabled={saving}
                  className="grid min-w-0 gap-x-5 gap-y-5 p-4 sm:grid-cols-2 sm:p-6 lg:grid-cols-3"
                >
                  {group.fields.map((f) => (
                    <RuleEditor
                      key={f.key}
                      field={f}
                      row={draft[f.key]}
                      initial={initial[f.key]}
                      readOnly={!current.can_edit}
                      change={(row) => {
                        setDraft((prev) => ({ ...prev, [f.key]: row }))
                        setError("")
                        setNotice("")
                      }}
                    />
                  ))}
                </fieldset>
              </section>
            ))}
        </>
      )}
      {(current?.can_edit || error) && (
        <footer className="sticky bottom-2 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-3 shadow-md sm:px-5">
          {error ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 text-sm text-destructive"
            >
              {error}
              <Button variant="outline" size="sm" onClick={() => load(brand)}>
                加载最新版本
              </Button>
            </div>
          ) : (
            <div
              role="status"
              className="flex items-center gap-2 text-xs text-muted-foreground"
            >
              {invalid.length ? (
                <span className="text-destructive">
                  {invalid[0].label} ·{" "}
                  {checkRow(invalid[0], draft[invalid[0].key])}
                </span>
              ) : (
                notice ||
                (dirty ? (
                  `已修改 ${changed.length} 项，保存后生效`
                ) : (
                  <>
                    <CheckCheck className="size-4" />
                    当前为已保存版本
                  </>
                ))
              )}
            </div>
          )}
          {current?.can_edit && (
            <div className="flex flex-wrap gap-1.5">
              <Button
                disabled={saving}
                variant="ghost"
                onClick={() => {
                  if (dirty && !allowDiscard()) return
                  setDraft(toDraft(current, true))
                  setError("")
                  setNotice("已填入默认值，保存后生效")
                }}
              >
                <RotateCcw />
                恢复默认
              </Button>
              <Button
                disabled={saving || !dirty}
                variant="outline"
                onClick={() => {
                  setDraft(initial)
                  setError("")
                  setNotice("")
                }}
              >
                <Undo2 />
                撤销
              </Button>
              <Button
                disabled={saving || !dirty || !!invalid.length}
                onClick={save}
              >
                <Save />
                {saving ? "保存中…" : "保存规则"}
              </Button>
            </div>
          )}
        </footer>
      )}
    </main>
  )
}
