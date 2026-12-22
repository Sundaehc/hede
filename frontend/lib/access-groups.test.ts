import { describe, expect, it } from "vitest"
import { canViewBrand, pageBrands, previewAccess } from "./access-groups"
import type { AccessGroup } from "./types"

const groups: AccessGroup[] = [
  { id: 1, name: "销售", version: 1, member_count: 2, settings: { "/products": "ro", "/products:brand:smiley": "allow" } },
  { id: 2, name: "商品", version: 1, member_count: 1, settings: { "/products": "rw", "/products:delete": "deny" } },
]

describe("权限分组", () => {
  it("合并多组与个人设置，页面只读限制写操作", () => {
    const single = previewAccess({ "/products:edit": "allow" }, [groups[0]])
    expect(single.featureLevel("/products", "edit")).toBe("deny")
    expect(single.featureLevel("/products", "quality")).toBe("allow")
    expect(single.pageLevel("/suppliers")).toBe("deny")
    for (const list of [groups, [...groups].reverse()]) {
      const both = previewAccess({ "/products": "ro", "/products:delete": "allow" }, list)
      expect(both.pageLevel("/products")).toBe("rw")
      expect(both.featureLevel("/products", "delete")).toBe("deny")
      expect(both.sources["/products"]).toBe("商品")
      expect(previewAccess({ "/products": "deny" }, list).pageLevel("/products")).toBe("deny")
    }
    expect(previewAccess({}, []).pageLevel("/products")).toBeUndefined()
  })

  it("仅可见列表被个人禁止后也不能显示其他品牌或跨品牌总览", () => {
    const user = { role_code: "product_user", page_access: previewAccess({ "/products:brand:smiley": "deny" }, groups).values }
    for (const code of ["smiley", "all", "eblan"]) expect(canViewBrand(user, "/products", code)).toBe(false)
    expect(canViewBrand(user, "/fine-table", "smiley")).toBe(true)
    expect(canViewBrand({ ...user, role_code: "super_admin" }, "/products", "all")).toBe(true)
  })

  it("动态品牌、仓库和一般客户分开加载", () => {
    const data = [
      { code: "supplier_brand_01", name: "Lee Cooper", archive: true },
      { code: "3", name: "客户", archive: false, page: "/general-customer-shops" },
      { code: "old", name: "历史颜色", archive: false, page: "/color-barcodes" },
      { code: "3", name: "仓库", archive: false, page: "/warehouses" },
    ]
    expect(pageBrands("/products", data).some(b => b.key === "supplier_brand_01")).toBe(true)
    expect(pageBrands("/suppliers", data)).toHaveLength(1)
    expect(pageBrands("/color-barcodes", data)).toEqual([{ key: "old", label: "历史颜色" }])
    expect(pageBrands("/warehouses", data)).toEqual([{ key: "3", label: "仓库" }])
  })
})
