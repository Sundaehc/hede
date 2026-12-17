import type { InventoryPrintLabel, PurchasePrintTemplateElement, PurchasePrintTemplateField } from "@/lib/api"
import { getPurchasePrintToday } from "@/lib/purchase-print-date"
import { formatPurchaseSize } from "@/lib/purchase-size"

export const PURCHASE_PRINT_FIELD_OPTIONS: Array<{
  value: PurchasePrintTemplateField
  label: string
}> = [
  { value: "product_code", label: "货号" },
  { value: "size_name", label: "尺码" },
  { value: "brand_name", label: "品牌" },
  { value: "product_level", label: "等级" },
  { value: "color_name", label: "颜色" },
  { value: "upper_material", label: "帮面材质" },
  { value: "product_name", label: "品名" },
  { value: "execution_standard", label: "执行标准" },
  { value: "origin", label: "产地" },
  { value: "production_date", label: "生产日期" },
  { value: "barcode", label: "条形码" },
  { value: "international_code", label: "国际码（EAN-13）" },
]

export const FIELD_LABELS = Object.fromEntries(
  PURCHASE_PRINT_FIELD_OPTIONS.map((option) => [option.value, option.label]),
) as Record<PurchasePrintTemplateField, string>

// In v6 a bound text element can store a field-specific display option in text.
export const HIDE_SMILEY_COLOR_SUFFIX = "hide_smiley_suffix"

function getFieldValue(element: PurchasePrintTemplateElement, data: InventoryPrintLabel) {
  const { field, text } = element
  if (!field) return text
  const value = String(data[field] ?? "")
  switch (field) {
    case "size_name":
      return formatPurchaseSize(value, text)
    case "color_name":
      return text === HIDE_SMILEY_COLOR_SUFFIX && data.brand === "smiley"
        ? value.replace(/\s*[（(]笑脸[）)]\s*$/, "")
        : value
    case "product_level":
      return text.trim() || value
    case "production_date":
      return value || getPurchasePrintToday()
    default:
      return value
  }
}

export function resolvePurchasePrintElementText(
  element: PurchasePrintTemplateElement,
  data: InventoryPrintLabel,
) {
  const value = getFieldValue(element, data) || "-"
  if (!element.field || !element.show_label) return value
  return `${element.label || FIELD_LABELS[element.field]}：${value}`
}
