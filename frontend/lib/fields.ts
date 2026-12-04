import { hasWomensProductStyleFields } from "@/lib/brands"
import type { ProductListItem } from "@/lib/types"

export const NI_COST_FIELDS = ["female_cost", "male_cost"] as const
const PRODUCT_COST_FIELDS = new Set<string>(["cost", "cost_price", ...NI_COST_FIELDS])

export function isProductCostField(field: string) {
  return PRODUCT_COST_FIELDS.has(field)
}

export function getProductFieldValue(item: ProductListItem, field: keyof ProductListItem) {
  if (field === "female_cost") {
    return item.female_cost !== undefined ? item.female_cost : item.gender_costs?.female ?? item.cost
  }
  if (field === "male_cost") {
    return item.male_cost !== undefined ? item.male_cost : item.gender_costs?.male ?? item.cost
  }
  if (field === "cost" && item.gender_costs?.female && item.gender_costs.male) {
    return `女码 ${item.gender_costs.female} / 男码 ${item.gender_costs.male}`
  }
  return item[field]
}

export const SEASON_OPTIONS = ["春季", "夏季", "秋季", "冬季", "春夏", "春秋", "秋冬"] as const
export const BARCODE_BUILD_RULE_OPTIONS = ["货号+颜色代码+尺码", "货号+尺码"] as const

export const FIELD_LABELS: Record<string, string> = {
  image_path: "图片路径",
  sku: "商品货号",
  original_sku: "原始货号",
  international_code: "国际码",
  remark: "备注",
  product_name: "品名",
  group_name: "组别",
  category: "分类",
  product_level: "商品等级",
  cost: "工厂出货价",
  female_cost: "女码出货价",
  male_cost: "男码出货价",
  cost_price: "成本价",
  market_price: "市场价",
  factory_sku: "工厂货号",
  color: "颜色",
  season_category: "季节分类",
  year: "年份",
  upper_material: "鞋面材质",
  lining_material: "内里材质",
  outsole_material: "大底材质",
  insole_material: "鞋垫材质",
  execution_standard: "执行标准",
  heel_height: "跟高",
  rear_heel_height: "后跟高",
  sole_style: "跟底款式",
  fashion_elements: "流行元素",
  shoe_width: "鞋宽",
  shoe_length: "鞋长",
  shaft_circumference: "筒围",
  shaft_height: "筒高",
  internal_height_increase: "内增高",
  internal_height_note: "内增高备注",
  upper_height: "鞋帮",
  opening_depth: "开口深度",
  boot_shaft: "靴筒",
  toe_shape: "鞋头款式",
  closure_type: "闭合方式",
  mesh_upper_type: "鞋网面类型",
  shoe_box_spec: "鞋盒规格",
  shoe_box_type: "鞋盒类型",
  selling_points: "卖点",
  first_order_time: "首单时间",
  size_range: "尺码段",
  product_model: "产品型号",
  supplier_name: "供应商名",
  color_code: "颜色代码",
  barcode_build_rule: "条码构成逻辑",
  launch_date: "上市时间",
}

export const FIELD_GROUPS = [
  {
    label: "基础信息",
    fields: ["original_sku", "sku", "international_code", "product_name", "group_name", "category", "product_level", "factory_sku", "color", "color_code", "barcode_build_rule", "season_category", "year"],
  },
  {
    label: "物价信息",
    fields: ["cost", "cost_price", "market_price"],
  },
  {
    label: "材质信息",
    fields: ["upper_material", "lining_material", "outsole_material", "insole_material"],
  },
  {
    label: "尺寸信息",
    fields: [
      "heel_height",
      "shoe_width",
      "shoe_length",
      "shaft_circumference",
      "shaft_height",
      "internal_height_increase",
      "internal_height_note",
      "upper_height",
    ],
  },
  {
    label: "其他",
    fields: ["toe_shape", "closure_type", "shoe_box_spec", "shoe_box_type", "selling_points", "execution_standard", "first_order_time", "size_range", "product_model", "supplier_name", "launch_date", "remark"],
  },
] as const

const CBANNER_WOMENS_STYLE_GROUP = {
  label: "女鞋款式信息",
  fields: [
    "sole_style",
    "fashion_elements",
    "rear_heel_height",
    "upper_height",
    "opening_depth",
    "boot_shaft",
    "closure_type",
    "mesh_upper_type",
  ],
} as const

const CBANNER_WOMENS_RELOCATED_FIELDS = new Set<string>([
  "upper_height",
  "closure_type",
])

export function getProductFieldGroups(brand?: string | null) {
  const hasWomensStyleFields = hasWomensProductStyleFields(brand)
  const baseGroups = FIELD_GROUPS.map((group) => ({
    ...group,
    fields: group.fields
      .filter((field) =>
        (field !== "market_price" || brand === "smiley" || brand === "ni") &&
        (!hasWomensStyleFields || !CBANNER_WOMENS_RELOCATED_FIELDS.has(field)),
      )
      .flatMap((field) => field === "cost" && brand === "ni" ? NI_COST_FIELDS : [field]),
  }))
  if (!hasWomensStyleFields) return baseGroups

  const materialGroupIndex = baseGroups.findIndex((group) => group.label === "材质信息")
  return [...baseGroups.slice(0, materialGroupIndex + 1), CBANNER_WOMENS_STYLE_GROUP, ...baseGroups.slice(materialGroupIndex + 1)]
}

export function getProductFieldLabel(field: string, brand?: string | null) {
  if (hasWomensProductStyleFields(brand)) {
    if (field === "upper_height") return "鞋帮高度"
  }
  return FIELD_LABELS[field] ?? field
}

export const CARD_DISPLAY_FIELDS = Array.from(new Set([
  ...FIELD_GROUPS.flatMap((group) => group.fields),
  ...CBANNER_WOMENS_STYLE_GROUP.fields,
  ...NI_COST_FIELDS,
]))

export const ALL_PRODUCT_FIELDS = CARD_DISPLAY_FIELDS
