import { describe, expect, it } from "vitest"

import { ALL_PRODUCT_FIELDS, getProductFieldGroups, getProductFieldLabel } from "@/lib/fields"


describe("product archive field groups", () => {
  it.each(["cbanner_mens", "cbanner_womens", "smiley", "ni", "custom"])("separates prices from basic information for %s", (brand) => {
    const groups = getProductFieldGroups(brand)
    expect(groups.slice(0, 3).map((group) => group.label)).toEqual(["基础信息", "物价信息", "材质信息"])
    const shippingPriceFields = brand === "ni" ? ["female_cost", "male_cost"] : ["cost"]
    const otherPriceFields = brand === "smiley" || brand === "ni" ? ["cost_price", "market_price"] : ["cost_price"]
    expect(groups[1].fields).toEqual([...shippingPriceFields, ...otherPriceFields])
    expect(groups[0].fields).not.toContain("cost")
    expect(groups[0].fields).not.toContain("cost_price")
    expect(getProductFieldLabel("cost", brand)).toBe("工厂出货价")
    expect(getProductFieldLabel("cost_price", brand)).toBe("成本价")
  })

  it.each(["smiley", "ni"])("includes market price exactly once in the price group for %s", (brand) => {
    const groups = getProductFieldGroups(brand)
    expect(groups.find((group) => group.label === "物价信息")?.fields).toContain("market_price")
    expect(groups.flatMap((group) => group.fields).filter((field) => field === "market_price")).toHaveLength(1)
    expect(ALL_PRODUCT_FIELDS.filter((field) => field === "market_price")).toHaveLength(1)
    expect(getProductFieldLabel("market_price", brand)).toBe("市场价")
  })

  it.each([undefined, null, "", "all", "cbanner_mens", "cbanner_womens", "supplier_brand_33aa8a0c3b6a", "yandou", "eblan", "ns", "custom"])("omits market price from other brand groups: %s", (brand) => {
    expect(getProductFieldGroups(brand).flatMap((group) => group.fields)).not.toContain("market_price")
  })

  it.each(["cbanner_womens", "supplier_brand_33aa8a0c3b6a"])("shows the complete style group for %s", (brand) => {
    const groups = getProductFieldGroups(brand)
    const styleGroup = groups.find((group) => group.label === "女鞋款式信息")

    expect(styleGroup?.fields).toEqual([
      "sole_style",
      "fashion_elements",
      "rear_heel_height",
      "upper_height",
      "opening_depth",
      "boot_shaft",
      "closure_type",
      "mesh_upper_type",
    ])
    expect(getProductFieldLabel("heel_height", brand)).toBe("跟高")
    expect(getProductFieldLabel("rear_heel_height", brand)).toBe("后跟高")
    expect(getProductFieldLabel("upper_height", brand)).toBe("鞋帮高度")
    const fields = groups.flatMap((group) => group.fields)
    expect(fields.filter((field) => field === "upper_height")).toHaveLength(1)
    expect(fields.filter((field) => field === "closure_type")).toHaveLength(1)
    expect(fields).toContain("toe_shape")
  })

  it("keeps women's-only fields out of other brand groups", () => {
    const fields = getProductFieldGroups("cbanner_mens").flatMap((group) => group.fields)

    expect(fields).not.toContain("sole_style")
    expect(fields).not.toContain("fashion_elements")
    expect(fields).not.toContain("opening_depth")
    expect(fields).not.toContain("boot_shaft")
    expect(fields).not.toContain("mesh_upper_type")
  })
})
