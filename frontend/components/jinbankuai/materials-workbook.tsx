import { MATERIALS_FIELD_GROUPS, type MaterialsVariant, type WorkbookInfo } from "@/lib/jinbankuai/materials-collection"

export function MaterialsFields({ fields }: { fields: [string, string | number | null | undefined][] }) {
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3">
      {fields.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-muted-foreground text-xs">{label}</dt>
          <dd className="mt-1 text-sm [overflow-wrap:anywhere]">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  )
}

export function MaterialsVariants({ variants, fromWorkbook = false }: { variants: MaterialsVariant[]; fromWorkbook?: boolean }) {
  if (!variants.length) return null
  return (
    <ul className="space-y-2" aria-label="各色商品资料">
      {variants.map((row) => {
        const fields: [string, string | number | null | undefined][] = []
        if (row.sku != null) fields.push(["原表商品货号", row.sku])
        for (const group of MATERIALS_FIELD_GROUPS) {
          for (const field of group.fields) {
            if (row[field.key] != null && row[field.key] !== "") fields.push([field.label, row[field.key]])
          }
        }
        if (row.material != null && !row.upper_material && !row.lining_material && !row.outsole_material && !row.insole_material && !row.shaft_material) {
          fields.push(["材质", row.material])
        }
        if (row.factory_no != null) fields.push(["工厂货号", row.factory_no])
        if (row.factory != null) fields.push([fromWorkbook ? "原表工厂" : "提交时工厂", row.factory])
        return (
          <li key={row.row_number} className="border-border bg-background space-y-2 rounded-lg border p-3">
            <p className="text-sm font-medium [overflow-wrap:anywhere]">
              {row.color_name ?? "颜色未填"} <span className="text-muted-foreground text-xs font-normal">
                · {fromWorkbook ? `Excel 第 ${row.row_number} 行` : `颜色 ${row.row_number}`}
              </span>
            </p>
            <MaterialsFields fields={fields} />
          </li>
        )
      })}
    </ul>
  )
}

export function MaterialsWorkbook({ workbook, variants }: { workbook: WorkbookInfo; variants?: MaterialsVariant[] }) {
  return (
    <div className="min-w-0 space-y-4">
      <p className="font-medium [overflow-wrap:anywhere]">{workbook.filename}</p>
      <MaterialsFields fields={[
        ["工作表", workbook.sheet_name], ["表内款号", workbook.style_code],
        ["表内工厂货号", workbook.factory_no], ["颜色行数", workbook.variant_count],
      ]} />
      {variants && <MaterialsVariants variants={variants} fromWorkbook />}
    </div>
  )
}
