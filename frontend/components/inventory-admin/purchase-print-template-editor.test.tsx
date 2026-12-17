import { describe, expect, it } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"

import {
  applyOuterBorderDrag,
  DEFAULT_PURCHASE_PRINT_TEMPLATE,
  PurchasePrintTemplateContent,
  resolvePurchasePrintElementText,
} from "@/components/inventory-admin/purchase-print-template-editor"
import type {
  InventoryPrintLabel,
  PurchasePrintTemplateElement,
} from "@/lib/api"

const label: InventoryPrintLabel = {
  detail_id: 1,
  product_code: "TEST-01",
  size_name: "230",
  size_barcode: "230",
  barcode: "TEST-01230",
  copies: 1,
  brand: "cbanner_womens",
  brand_name: "C°BANNER",
  product_level: "合格品",
  color_name: "黑色",
  upper_material: "牛皮",
  product_name: "女鞋",
  execution_standard: "TEST",
  origin: "中国",
}

const levelElement: PurchasePrintTemplateElement = {
  id: "level",
  kind: "text",
  field: "product_level",
  label: "等级",
  text: "",
  x: 0,
  y: 0,
  width: 20,
  height: 5,
  font_size: 9,
  bold: false,
  underline: false,
  align: "left",
  show_label: true,
  border: false,
  wrap: false,
}

describe("resolvePurchasePrintElementText", () => {
  it.each([
    ["36", "36", "230"], ["230", "36", "230"], ["35-36", "35-36", "225-230"],
    ["245/250", "39-40", "245-250"], ["", "-", "-"], ["均码", "-", "-"], ["34-XS", "-", "-"],
  ])("formats %s for the EUR and CHN cells while preserving original sizes", (size, eur, chn) => {
    const data = { ...label, size_name: size }
    const element = { ...levelElement, field: "size_name" as const, show_label: false }
    expect(resolvePurchasePrintElementText({ ...element, text: "EUR" }, data)).toBe(eur)
    expect(resolvePurchasePrintElementText({ ...element, text: "CHN" }, data)).toBe(chn)
    expect(resolvePurchasePrintElementText(element, data)).toBe(size || "-")
  })

  it("keeps the original color on existing templates and other brands", () => {
    const data = { ...label, color_name: "米色（笑脸）" }
    const element = { ...levelElement, field: "color_name" as const, show_label: false }
    expect(resolvePurchasePrintElementText(element, { ...data, brand: "smiley" })).toBe(data.color_name)
    expect(resolvePurchasePrintElementText({ ...element, text: "hide_smiley_suffix" }, data)).toBe(data.color_name)
  })

  it("uses the template's custom product level", () => {
    expect(
      resolvePurchasePrintElementText(
        { ...levelElement, text: "一等品" },
        label,
      ),
    ).toBe("等级：一等品")
  })

  it("falls back to the label data when the custom level is empty", () => {
    expect(resolvePurchasePrintElementText(levelElement, label)).toBe("等级：合格品")
  })
})

describe("purchase barcode preview", () => {
  it("renders the international code as EAN-13 alongside the existing Code128 barcode", () => {
    const config = {
      ...DEFAULT_PURCHASE_PRINT_TEMPLATE,
      elements: [
        ...DEFAULT_PURCHASE_PRINT_TEMPLATE.elements.filter((element) => element.kind === "barcode"),
        { ...levelElement, id: "international", kind: "barcode" as const, field: "international_code" as const, width: 34, height: 20 },
      ],
    }
    try {
      render(<PurchasePrintTemplateContent config={config} data={{ ...label, international_code: "0123456789012" }} />)
      const international = screen.getByRole("img", { name: "国际码 EAN-13 0123456789012" })
      expect(international).toHaveAttribute("data-barcode-format", "EAN13")
      expect(Array.from(international.querySelectorAll("text")).map((text) => text.textContent).join("")).toBe("0123456789012")
      expect(screen.getByRole("img", { name: `条码 ${label.barcode}` })).toHaveAttribute("data-barcode-format", "CODE128")
    } finally {
      cleanup()
    }
  })

  it("shows a missing international code instead of substituting the internal barcode", () => {
    const config = {
      ...DEFAULT_PURCHASE_PRINT_TEMPLATE,
      elements: [{ ...levelElement, id: "international", kind: "barcode" as const, field: "international_code" as const, width: 34, height: 20 }],
    }
    try {
      render(<PurchasePrintTemplateContent config={config} data={label} />)
      expect(screen.getByRole("alert")).toHaveTextContent("未填写国际码")
      expect(screen.queryByRole("img")).not.toBeInTheDocument()
    } finally {
      cleanup()
    }
  })

  it("shows an actionable error when the barcode area is too narrow", () => {
    const config = {
      ...DEFAULT_PURCHASE_PRINT_TEMPLATE,
      elements: DEFAULT_PURCHASE_PRINT_TEMPLATE.elements
        .filter((element) => element.kind === "barcode")
        .map((element) => ({ ...element, width: 10 })),
    }
    try {
      render(<PurchasePrintTemplateContent config={config} data={label} />)
      expect(screen.getByRole("alert")).toHaveTextContent("打印区域不足")
      expect(screen.queryByRole("img")).not.toBeInTheDocument()
    } finally {
      cleanup()
    }
  })
})

describe("applyOuterBorderDrag", () => {
  const border = { x: 2, y: 3, width: 74, height: 54, line_width: 0.25 }

  it("moves the border without leaving the paper", () => {
    expect(applyOuterBorderDrag(border, "move", 20, 20, 80, 60)).toEqual({
      ...border,
      x: 6,
      y: 6,
    })
  })

  it("resizes from the northwest corner while keeping the opposite corner fixed", () => {
    expect(applyOuterBorderDrag(border, "nw", 3, 2, 80, 60)).toEqual({
      ...border,
      x: 5,
      y: 5,
      width: 71,
      height: 52,
    })
  })

  it("clamps southeast resizing to the paper boundary", () => {
    expect(applyOuterBorderDrag(border, "se", 20, 20, 80, 60)).toEqual({
      ...border,
      width: 78,
      height: 57,
    })
  })
})
