import type { StyleWorkflowVersion } from "@/lib/jinbankuai/types"

export function StyleWorkflowToggle({ value, onChange }: {
  value: StyleWorkflowVersion
  onChange: (version: StyleWorkflowVersion) => void
}) {
  return (
    <div role="group" aria-label="流程范围" className="border-border bg-card inline-flex rounded-lg border p-0.5">
      {([[2, "新流程"], [1, "历史查询"]] as const).map(([version, label]) => (
        <button
          key={version}
          type="button"
          aria-pressed={version === value}
          onClick={() => { if (version !== value) onChange(version) }}
          className={`focus-visible:ring-ring min-h-11 rounded-md px-3 text-sm font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none md:min-h-9 ${
            value === version ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
