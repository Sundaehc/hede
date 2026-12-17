import type { PurchasePrintTemplateConfig, PurchasePrintTemplateElement } from "@/lib/api"
import { HIDE_SMILEY_COLOR_SUFFIX } from "@/lib/purchase-label-text"

// Coordinates are in mm. Keep the two layouts on the same 80 mm horizontal grid.
function element(
  id: string, field: PurchasePrintTemplateElement["field"], label: string,
  x: number, y: number, width: number, height: number, fontSize: number,
  options: Partial<PurchasePrintTemplateElement> = {},
): PurchasePrintTemplateElement {
  return {
    id, kind: "text", field, label, text: "", x, y, width, height, font_size: fontSize,
    bold: false, underline: false, align: "left", show_label: Boolean(label),
    border: false, wrap: false, ...options,
  }
}

export function createSmileyLabelTemplate(height: 50 | 60): PurchasePrintTemplateConfig {
  const tall = height === 60
  const top = 1.5
  const firstRow = tall ? 7 : 6
  const secondRow = tall ? 6.5 : 5.25
  const divider = top + firstRow
  const body = divider + secondRow
  const row = tall ? 6.25 : 5.25
  const font = tall ? 9 : 8
  const barcodeY = body + row * 4 + 0.75
  const barcodeHeight = tall ? 10 : 7.5
  const captionY = barcodeY + barcodeHeight
  const captionHeight = height - captionY - 1.75
  const sizeCells = (["EUR", "CHN"] as const).flatMap((unit, index) => {
    const x = 49.5 + index * 14.5
    const cell = { text: unit, border: true, align: "center" } as const
    return [
      element(`heading-${unit}`, null, "", x, top, 14.5, firstRow, font + 0.5, cell),
      element(`size-${unit}`, "size_name", "", x, divider, 14.5, secondRow, font + 1, { ...cell, bold: true }),
    ]
  })

  return {
    version: 6,
    paper_width_mm: 80,
    paper_height_mm: height,
    show_outer_border: true,
    outer_border: { x: 1.5, y: top, width: 77, height: height - 3, line_width: 0.25 },
    elements: [
      element("brand", "brand_name", "品牌", 2.75, top, 46, firstRow, tall ? 12 : 10.5, { bold: true }),
      element("product-code", "product_code", "货　　号", 2.75, divider, 46, secondRow, font, { bold: true }),
      ...sizeCells,
      element("header-divider", null, "", 1.5, divider - 0.13, 48, 0.25, 8, { kind: "line" }),
      element("header-bottom", null, "", 1.5, body - 0.13, 77, 0.25, 8, { kind: "line" }),
      element("color", "color_name", "颜　　色", 2.75, body + 0.25, 74, row, font, { text: HIDE_SMILEY_COLOR_SUFFIX }),
      element("upper-material", "upper_material", "帮面材质", 2.75, body + row + 0.25, 74, row, font),
      element("product-name", "product_name", "品　　名", 2.75, body + 2 * row + 0.25, 52, row, font),
      element("origin", "origin", "产地", 55.5, body + 2 * row + 0.25, 22, row, font),
      element("standard", "execution_standard", "执行标准", 2.75, body + 3 * row + 0.25, 52, row, font),
      element("level", "product_level", "等级", 55.5, body + 3 * row + 0.25, 22, row, font),
      element("barcode", "barcode", "", 1.75, barcodeY, 60, barcodeHeight, font, { kind: "barcode" }),
      element("barcode-value", "barcode", "", 4.5, captionY, 54.5, captionHeight, font + 1.5, { bold: true, align: "center" }),
      element("barcode-note", null, "", 59, captionY, 18.5, captionHeight, tall ? 7.5 : 6.75, { text: "（内部使用）", align: "center" }),
    ],
  }
}
