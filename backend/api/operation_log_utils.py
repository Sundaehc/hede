from __future__ import annotations

from collections.abc import Mapping

from fastapi import Request

from domain.ni_gendered_costs import NI_COST_FIELDS
from storage.operation_log_repository import clean_payload


PRODUCT_FIELD_LABELS = {
    "image_path": "图片",
    "sku": "货号",
    "original_sku": "原始货号",
    "international_code": "国际码",
    "remark": "备注",
    "product_name": "品名",
    "group_name": "组别",
    "category": "分类",
    "product_level": "商品等级",
    "cost": "工厂出货价",
    **{field: label for field, (_, label) in NI_COST_FIELDS.items()},
    "cost_manual_override": "工厂出货价手动维护标记",
    "cost_price": "成本价",
    "market_price": "市场价",
    "factory_sku": "工厂货号",
    "color": "颜色",
    "season_category": "季节分类",
    "year": "年份",
    "upper_material": "鞋面材质",
    "lining_material": "内里材质",
    "outsole_material": "大底材质",
    "insole_material": "鞋垫材质",
    "execution_standard": "执行标准",
    "heel_height": "跟高",
    "rear_heel_height": "后跟高",
    "sole_style": "跟底款式",
    "fashion_elements": "流行元素",
    "shoe_width": "鞋宽",
    "shoe_length": "鞋长",
    "shaft_circumference": "筒围",
    "shaft_height": "筒高",
    "internal_height_increase": "内增高",
    "internal_height_note": "内增高备注",
    "upper_height": "鞋帮",
    "opening_depth": "开口深度",
    "boot_shaft": "靴筒",
    "toe_shape": "鞋头款式",
    "closure_type": "闭合方式",
    "mesh_upper_type": "鞋网面类型",
    "shoe_box_spec": "鞋盒规格",
    "first_order_time": "首单时间",
    "size_range": "尺码段",
    "product_model": "产品型号",
    "supplier_name": "供应商名",
    "color_code": "颜色代码",
    "barcode_build_rule": "条码构成逻辑",
    "launch_date": "上市时间",
    "selling_points": "卖点",
    "extra_fields": "扩展信息",
    "deleted_at": "删除时间",
}

INVENTORY_FIELD_LABELS = {
    "document_number": "单据编号",
    "date": "日期",
    "supplier": "供应商/单位",
    "total_count": "总数",
    "amount": "金额",
    "warehouse": "仓库",
    "document_type": "单据类型",
    "handler": "经手人",
    "summary": "摘要",
    "additional_note": "附加说明",
}

DETAIL_FIELD_LABELS = {
    "product_code": "商品编号",
    "product_name": "商品全名",
    "color_spec": "颜色及规格",
    "color_barcode": "颜色条码",
    "color_name": "颜色名称",
    "size_quantities": "尺码数量",
    "quantity": "数量",
    "unit_price": "单价",
    "amount": "金额",
    "remark": "备注",
    "extra_fields": "扩展信息",
}

SUPPLIER_FIELD_LABELS = {
    "brand": "品牌",
    "name": "供应商名称",
    "factory_code": "工厂代码",
    "contact": "联系人",
    "wechat": "微信号",
    "cooperation_status": "合作状态",
    "address": "地址",
    "notes": "备注",
}

WAREHOUSE_FIELD_LABELS = {
    "brand": "品牌",
    "name": "仓库名称",
    "address": "地址",
    "notes": "备注",
}

WAREHOUSE_BRAND_FIELD_LABELS = {
    "name": "品牌名称",
    "warehouse_count": "仓库数量",
}

ACCOUNT_SUBJECT_FIELD_LABELS = {
    "code": "科目编号",
    "category": "科目分类",
    "name": "科目名称",
}

GENERAL_CUSTOMER_BRAND_FIELD_LABELS = {
    "name": "品牌名称",
    "shop_count": "店铺数量",
}

GENERAL_CUSTOMER_SHOP_FIELD_LABELS = {
    "customer_name": "品牌名称",
    "shop_name": "店铺名称",
    "unit_count": "单位数量",
}

GENERAL_CUSTOMER_UNIT_FIELD_LABELS = {
    "shop_id": "店铺",
    "unit_name": "单位名称",
}

USER_FIELD_LABELS = {
    "username": "账号",
    "display_name": "姓名",
    "department_code": "部门",
    "department_name": "部门",
    "role_code": "角色",
    "role_name": "角色",
    "status": "状态",
    "password": "密码",
}

MCP_PROFILE_LABELS = {
    "products": "商品档案（历史凭证）",
    "design": "商品档案 + 美工文案",
    "finance": "财务部数据",
    "merchandise": "商品部数据",
    "operation": "运营部数据",
    "development": "开发部数据",
    "customer_service": "客服部数据",
}

IGNORED_FIELDS = {
    "created_at",
    "updated_at",
    "date_value",
    "raw_payload",
    "source_workbook",
    "source_sheet",
    "source_row_number",
    "product_identity_id",
}

PURCHASE_ORDER_DOCUMENT_TYPE = "进货订单"


def localize_mcp_token_log_item(item: Mapping[str, object]) -> dict[str, object]:
    result = dict(item)
    if (
        item.get("module") != "user"
        or item.get("entity_type") != "mcp_token"
        or item.get("action") not in {"mcp_token_issue", "mcp_token_revoke"}
    ):
        return result
    summary = item.get("summary")
    if not isinstance(summary, str):
        return result
    prefix, separator, scope_and_suffix = summary.partition("，范围 ")
    profile, suffix_separator, suffix = scope_and_suffix.partition("，")
    label = MCP_PROFILE_LABELS.get(profile)
    if separator and label:
        result["summary"] = f"{prefix}{separator}{label}{suffix_separator}{suffix}"
    return result


def actor_from_request(request: Request) -> Mapping[str, object] | None:
    user = getattr(getattr(request, "state", None), "current_user", None)
    return user if isinstance(user, Mapping) else None


def inventory_module_for_record(record: Mapping[str, object] | None) -> str:
    if record and str(record.get("document_type") or "").strip() == PURCHASE_ORDER_DOCUMENT_TYPE:
        return "purchase"
    return "inventory"


def product_entity_label(item: Mapping[str, object] | None) -> str:
    if not item:
        return ""
    return str(item.get("sku") or item.get("original_sku") or item.get("id") or "").strip()


def inventory_entity_label(item: Mapping[str, object] | None) -> str:
    if not item:
        return ""
    return str(item.get("document_number") or item.get("summary") or item.get("id") or "").strip()


def detail_entity_label(item: Mapping[str, object] | None) -> str:
    if not item:
        return ""
    return str(item.get("product_code") or item.get("product_name") or item.get("id") or "").strip()


def _normalize_for_compare(value: object) -> object:
    cleaned = clean_payload(value)
    if cleaned is None:
        return ""
    return cleaned


def build_changed_fields(
    before: Mapping[str, object] | None,
    after: Mapping[str, object] | None,
    labels: Mapping[str, str],
) -> list[dict[str, object]]:
    before = before or {}
    after = after or {}
    keys = sorted((set(before.keys()) | set(after.keys())) - IGNORED_FIELDS)
    changes: list[dict[str, object]] = []
    for key in keys:
        before_value = _normalize_for_compare(before.get(key))
        after_value = _normalize_for_compare(after.get(key))
        if before_value == after_value:
            continue
        changes.append({
            "field": key,
            "label": labels.get(key, key),
            "before": before_value,
            "after": after_value,
        })
    return changes


def summarize_changes(prefix: str, label: str, changes: list[dict[str, object]]) -> str:
    target = f" {label}" if label else ""
    if not changes:
        return f"{prefix}{target}"
    field_text = "、".join(str(item.get("label") or item.get("field")) for item in changes[:8])
    suffix = "等字段" if len(changes) > 8 else ""
    return f"{prefix}{target}：修改了 {field_text}{suffix}"


def write_operation_log(
    request: Request,
    *,
    module: str,
    action: str,
    entity_type: str,
    entity_id: object | None = None,
    entity_label: str | None = None,
    summary: str,
    changed_fields: object | None = None,
    before_data: object | None = None,
    after_data: object | None = None,
) -> None:
    repository = getattr(request.app.state, "operation_log_repository", None)
    if repository is None:
        return
    saved = repository.create_log(
        module=module,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        entity_label=entity_label,
        summary=summary,
        changed_fields=changed_fields,
        before_data=before_data,
        after_data=after_data,
        user=actor_from_request(request),
    )
    ids = getattr(getattr(request, "state", None), "audit_log_ids", None)
    if isinstance(ids, list) and len(ids) < 64 and isinstance(saved, Mapping) and isinstance(saved.get("id"), int):
        ids.append(saved["id"])
