"use client"

import { useId } from "react"
import { ChevronDown } from "lucide-react"
import type { StockingRequestBody } from "@/lib/jinbankuai/api"
import { show } from "@/lib/jinbankuai/fields"
import { categoryOptions, channelOptions } from "./stocking-request-options"

const fieldClass = "grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-1.5 text-sm font-medium"
const selectClass = "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 min-h-11 w-full min-w-0 appearance-none rounded-md border px-3 pr-9 text-sm outline-none focus-visible:ring-[3px] md:min-h-9"
const fields = [
  { name: "channel", label: "申请渠道", options: channelOptions },
  { name: "category", label: "申请类别", options: categoryOptions },
] as const

function RequiredMark() {
  return <span aria-hidden="true" className="text-danger-text ml-0.5">*</span>
}

type ApplicationFields = Pick<StockingRequestBody, "channel" | "category" | "description">

type ApplicationInfoProps =
  | { application: ApplicationFields; value?: never; onChange?: never }
  | { application?: never; value: ApplicationFields; onChange: (value: ApplicationFields) => void }

export function StockingApplicationInfo({ application, value, onChange }: ApplicationInfoProps) {
  const headingId = useId()

  return (
    <section className="surface-panel overflow-hidden" aria-labelledby={headingId}>
      <div className="border-border border-b px-4 py-3.5 md:px-5">
        <h2 id={headingId} className="text-base font-semibold">申请信息</h2>
      </div>
      <div className="grid gap-x-4 gap-y-4 p-4 md:p-5 lg:grid-cols-2">
        {fields.map(({ name, label, options }) => (
          <label key={name} className={fieldClass}>
            <span>{label}{!application && <RequiredMark />}</span>
            <span className="relative block min-w-0">
              <select
                className={selectClass}
                name={name}
                value={(application ?? value)[name]}
                onChange={(event) => onChange?.({ ...value, [name]: event.currentTarget.value })}
                disabled={!!application}
                required={!application}
              >
                {application ? <option value={application[name]}>{application[name]}</option> : (
                  <>
                    <option value="" disabled>请选择{label}</option>
                    {options.map((option) => <option key={option} value={option}>{option}</option>)}
                  </>
                )}
              </select>
              <ChevronDown aria-hidden="true" className="text-muted-foreground pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2" />
            </span>
          </label>
        ))}
        {application ? (
          <dl className={`${fieldClass} items-start lg:col-span-2`}>
            <dt className="pt-2">申请说明</dt>
            <dd className="border-input bg-muted/40 min-h-20 min-w-0 rounded-md border px-3 py-2 text-base font-normal whitespace-pre-wrap [overflow-wrap:anywhere] select-text md:text-sm">
              {show(application.description)}
            </dd>
          </dl>
        ) : (
          <label className={`${fieldClass} items-start lg:col-span-2`}>
            <span className="pt-2">申请说明<RequiredMark /></span>
            <textarea
              name="description"
              value={value.description}
              required
              maxLength={2000}
              rows={3}
              placeholder="请输入申请说明"
              onChange={(event) => {
                const field = event.currentTarget
                onChange({ ...value, description: field.value })
                field.setCustomValidity(!field.value || field.value.trim() ? "" : "请输入申请说明。")
              }}
              className="border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 w-full min-w-0 resize-y rounded-md border bg-transparent px-3 py-2 text-base outline-none focus-visible:ring-[3px] md:text-sm"
            />
          </label>
        )}
      </div>
    </section>
  )
}
