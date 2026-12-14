"""Fields and shared validation for manually collected and imported style data."""

from decimal import Decimal, InvalidOperation
import re
from unicodedata import normalize

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError


BRAND_SCOPE = "cbanner_womens"
MATERIAL_FIELDS = {
    "upper_material": "鞋面材质",
    "lining_material": "内里材质",
    "outsole_material": "大底材质",
    "insole_material": "鞋垫材质",
    "shaft_material": "筒帮材质",
}
EDITABLE_FIELDS = {
    "product_name": "品名",
    "color_name": "颜色",
    "color_code": "颜色代码",
    **MATERIAL_FIELDS,
    "cost": "含包单价",
    "factory_price": "工厂出货价",
    "heel_height": "跟高",
    "shoe_width": "鞋宽",
    "shoe_length": "鞋长",
    "shaft_circumference": "筒围",
    "shaft_height": "筒高",
    "inner_height": "内增高",
    "inner_height_note": "内增高备注",
    "shoe_upper": "鞋帮",
    "toe_style": "鞋头款式",
    "closure_method": "闭合方式",
    "shoe_box_spec": "鞋盒规格",
    "shoe_box_type": "鞋盒类型",
    "selling_points": "卖点",
    "product_model": "产品型号",
    "execution_standard": "执行标准",
    "size_range": "尺码段",
    "product_grade": "商品等级",
    "season": "季节分类",
    "season_year": "年份",
    "international_code": "国际码",
    "category": "分类",
    "collection_group": "组别",
    "barcode_logic": "条码构成逻辑",
    "launch_date": "上市时间",
    "first_order_date": "首单时间",
}
MAX_FIELD_TEXT = 256
MAX_REMARK = 2000
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
COLOR_CODE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}")

_ATTRIBUTES = text("""
    SELECT id, attribute_type, attribute_name
    FROM public.product_auxiliary_attributes
    WHERE brand_scope = :scope
      AND attribute_type = ANY(:types)
      AND nullif(btrim(attribute_name), '') IS NOT NULL
    ORDER BY attribute_type, attribute_name, id
""")


class DictionaryUnavailable(ValueError):
    """Failure to read the current product-center dictionary, never an empty match."""


class MaterialIssue(ValueError):
    def __init__(self, issues):
        self.issues = issues
        super().__init__("资料还有未核实的字段，请按提示修正后再提交")


def _norm(value):
    return " ".join(normalize("NFKC", value).strip().split()).casefold()


def attributes(db):
    """Fetch live, brand-scoped options on every validation, including a retry after adding an option."""
    try:
        # A missing SELECT grant must not poison the caller's current transaction.
        with db.begin_nested():
            rows = db.execute(_ATTRIBUTES, {"scope": BRAND_SCOPE, "types": list(MATERIAL_FIELDS.values())}).all()
    except DBAPIError as exc:
        raise DictionaryUnavailable("商品中台辅助属性暂不能读取，请联系管理员检查只读权限后重试") from exc
    if not rows:
        raise DictionaryUnavailable("商品中台未返回千百度女鞋材质选项，请核对辅助属性管理")
    group = {field: {"label": label, "options": []} for field, label in MATERIAL_FIELDS.items()}
    fields = {label: field for field, label in MATERIAL_FIELDS.items()}
    seen = set()
    for row in rows:
        value = row.attribute_name.strip()
        key = (row.attribute_type, value)
        if key in seen:
            continue
        seen.add(key)
        group[fields[row.attribute_type]]["options"].append({"id": row.id, "value": value})
    return {"brand_scope": BRAND_SCOPE, "fields": group}


def material_summary(record):
    return "；".join(f"{label.removesuffix('材质')}：{record[field]}" for field, label in MATERIAL_FIELDS.items()
                     if record.get(field)) or None


def _issue(row_number, field, value, code, message):
    return {"row_number": row_number, "field": field, "value": value, "code": code, "message": message}


def _dictionary_index(dictionary):
    indexed = {}
    for field in MATERIAL_FIELDS:
        values = {o["value"] for o in dictionary["fields"][field]["options"]}
        normalized = {}
        for value in values:
            normalized.setdefault(_norm(value), set()).add(value)
        indexed[field] = (values, normalized)
    return indexed


def _canonical_material(value, index):
    values, normalized = index
    if value in values:
        return value
    matches = normalized.get(_norm(value), set())
    return next(iter(matches)) if len(matches) == 1 else None


def _price(value):
    try:
        price = Decimal(value)
        if (not price.is_finite() or not 0 <= price < Decimal("1000000000000000")
                or price.as_tuple().exponent < -2):
            return None
        return format(price.normalize(), "f")
    except InvalidOperation:
        return None


def validated_rows(rows, dictionary, *, imported=False):
    """Return sanitized final records plus field/row problems without discarding input."""
    index = _dictionary_index(dictionary) if dictionary is not None else None
    issues, output = [], []
    seen = set()
    for row in rows:
        row_number = row["row_number"]
        record = dict(row)
        if row_number in seen:
            issues.append(_issue(row_number, "row_number", None, "duplicate", "资料行号重复"))
        seen.add(row_number)
        for field, label in EDITABLE_FIELDS.items():
            value = record.get(field)
            if value is not None:
                value = value.strip() or None
            record[field] = value
            if value is None:
                continue
            if len(value) > MAX_FIELD_TEXT or CONTROL.search(value):
                issues.append(_issue(row_number, field, value, "invalid", f"{label}超过 {MAX_FIELD_TEXT} 字或含无效字符"))
            elif field in MATERIAL_FIELDS and index is not None:
                canonical = _canonical_material(value, index[field])
                if canonical is None:
                    issues.append(_issue(row_number, field, value, "unlisted",
                                         f"{label}不在千百度女鞋辅助属性中；请在中台补充或改选已有值"))
                else:
                    record[field] = canonical
            elif field in ("cost", "factory_price"):
                valid_price = _price(value)
                if valid_price is None:
                    issues.append(_issue(row_number, field, value, "invalid", f"{label}须为非负数，最多两位小数"))
                else:
                    record[field] = valid_price
            elif field == "color_code" and not COLOR_CODE.fullmatch(value):
                issues.append(_issue(row_number, field, value, "invalid", "颜色代码只接受 1–32 位字母、数字及 ._-"))
        if not imported and not record["color_name"]:
            issues.append(_issue(row_number, "color_name", None, "required", "手工录入请填写颜色"))
        if not any(record[k] for k in MATERIAL_FIELDS):
            issues.append(_issue(row_number, "upper_material", None, "required", "每个颜色至少填一种材质"))
        record["material"] = material_summary(record)
        output.append(record)
    return output, issues


def summarize_rows(rows, factory_no):
    result = {"factory_no": factory_no} if factory_no else {}
    for field, limit in (("material", MAX_FIELD_TEXT), ("cost", 40), ("factory", 128)):
        values = {row.get(field) for row in rows}
        if len(values) == 1:
            value = next(iter(values))
            if value and len(value) <= limit:
                result[field] = value
    return result
