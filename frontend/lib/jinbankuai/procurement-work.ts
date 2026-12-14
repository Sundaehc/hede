/** 采购由后端核验。旧节点名同样只显示核验提示。 */
export function isProcurementWork(node: string | null | undefined) {
  return ["采购", "采购单入系统", "采购单", "下单确认", "下单", "配码", "数量配码"].includes(
    node ?? "",
  )
}
