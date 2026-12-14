const reasons: Record<string, string> = {
  legacy_workflow_requires_review: "历史流程需先人工核对。",
  permanent_identity_or_formal_style_missing:
    "缺少永久身份或正式款号，请先核对商品档案。",
  flow_closed: "商品流程已结束。",
  procurement_not_passed: "采购尚未通过。",
  qc_node_missing: "缺少独立的登记 QC 记录，请核对流程。",
  qc_node_not_active: "登记 QC 环节尚未开放办理。",
  qc_already_assigned: "该款已分配 QC。",
  review_rejected: "有审版未通过，后续流转已暂停。",
  valid_purchase_order_missing: "当前没有有效采购单，请核对采购资料。",
  qc_personnel_scope_unavailable: "QC 人员范围不可用，请联系管理员。",
  qc_personnel_empty: "当前人员范围内没有在职 QC。",
}

export function qcRegistrationReason(code: string) {
  return Object.hasOwn(reasons, code)
    ? reasons[code]
    : "暂无法办理，请核对最新流程。"
}
