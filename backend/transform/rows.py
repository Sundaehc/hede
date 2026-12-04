from __future__ import annotations

from collections.abc import Iterable
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
import re

from domain.sources import CANONICAL_COLUMNS, COLUMN_ALIASES
from domain.product_archive_features import has_product_market_price


EMPTY_VALUES = {None, "", "-", "/"}
NA_MARKERS = {"#N/A"}
EXCLUDED_EXTRA_FIELD_KEYS = frozenset({"原始货号库存", "采购在途"})
# These values have a dedicated product-archive column and must not be
# duplicated in the unstructured extension payload.
FORMAL_PRODUCT_FIELD_LABELS = frozenset({"产品型号"})

CBANNER_WOMENS_STYLE_FIELD_LABELS = {
    "toe_shape": ("鞋头款式",),
    "sole_style": ("跟底款式", "根底款式"),
    "fashion_elements": ("流行元素",),
    "rear_heel_height": ("后跟高",),
    "heel_height": ("跟高",),
    "upper_height": ("鞋帮高度",),
    "opening_depth": ("开口深度",),
    "boot_shaft": ("靴筒",),
    "closure_type": ("闭合方式",),
    "mesh_upper_type": ("鞋网面类型",),
}



def is_empty_like(value: object) -> bool:
    if value in EMPTY_VALUES:
        return True
    if isinstance(value, str):
        text = value.strip()
        return text in EMPTY_VALUES or text.upper() in NA_MARKERS
    return False



def normalize_header(value: object) -> str:
    if value is None:
        return ""
    return str(value).strip().replace("\n", "").replace("\r", "")



def normalize_cell(value: object) -> object:
    if is_empty_like(value):
        return None
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, Decimal):
        return format(value.normalize(), "f")
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return format(value, "f").rstrip("0").rstrip(".")
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    text = str(value).strip()
    return text or None


def extract_cbanner_womens_style_fields(raw_row: dict[str, object]) -> dict[str, str]:
    """Read the women's style fields only from their designated source columns."""
    values: dict[str, str] = {}
    for field, labels in CBANNER_WOMENS_STYLE_FIELD_LABELS.items():
        for label in labels:
            value = normalize_cell(raw_row.get(label))
            if value is not None and str(value).strip():
                values[field] = str(value).strip()
                break
    return values


UPPER_MATERIAL_REPLACEMENTS = {
    "复合材料-1": "上层合成革/下层牛剖层革",
    "复合材料-": "上层合成革/下层牛剖层革",
    "复合材料-2": "上层合成革/下层羊剖层革",
}


def normalize_upper_material(value: object) -> str | None:
    normalized = normalize_cell(value)
    if normalized is None:
        return None
    material = str(normalized)
    for source, replacement in (
        ("复合材料-2", UPPER_MATERIAL_REPLACEMENTS["复合材料-2"]),
        ("复合材料-1", UPPER_MATERIAL_REPLACEMENTS["复合材料-1"]),
        ("复合材料-", UPPER_MATERIAL_REPLACEMENTS["复合材料-"]),
    ):
        material = material.replace(source, replacement)
    return material


def filter_extra_fields(value: object) -> dict[str, object] | None:
    if not isinstance(value, dict):
        return None
    filtered = {
        str(key): item
        for key, item in value.items()
        if str(key).strip() not in EXCLUDED_EXTRA_FIELD_KEYS
        and str(key).strip() not in FORMAL_PRODUCT_FIELD_LABELS
    }
    return filtered or None



def coerce_cost(value: object) -> Decimal | None:
    if is_empty_like(value):
        return None
    if isinstance(value, Decimal):
        return value.quantize(Decimal("0.01"))
    try:
        text = str(value).replace(",", "").strip()
        if not text:
            return None
        return Decimal(text).quantize(Decimal("0.01"))
    except (InvalidOperation, ValueError):
        return None



def normalize_first_order_time(value: object) -> str | None:
    normalized = normalize_cell(value)
    if normalized is None:
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(normalized).strip()
    match = re.search(r"(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})", text)
    if match:
        year, month, day = match.groups()
        return f"{year}-{int(month):02d}-{int(day):02d}"
    if re.fullmatch(r"\d{1,2}:\d{2}(:\d{2})?", text):
        return None
    return text[:10]



def derive_year_from_sheet(sheet_name: str) -> str | None:
    digits = "".join(ch for ch in sheet_name if ch.isdigit())
    if len(digits) >= 4 and digits.startswith("20"):
        return digits[:4]
    if len(digits) >= 2:
        return f"20{digits[:2]}"
    return None



def is_product_year(value: object) -> bool:
    text = str(value or "").strip()
    return bool(re.search(r"20\d{2}|\d{2}年", text))


def derive_season_category(sheet_name: str) -> str | None:
    if "春" in sheet_name:
        return "春季"
    if "夏" in sheet_name:
        return "夏季"
    if "秋" in sheet_name:
        return "秋季"
    if "冬" in sheet_name:
        return "冬季"
    return None


def normalize_archive_price(value: object, *, label: str, positive: bool = False) -> Decimal | None:
    """Validate an optional archive price without silently rounding or clearing it."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    minimum = Decimal("0.01") if positive else Decimal("0")
    error = f"{label}须为 {minimum} 至 99999999.99 的数字，最多两位小数"
    if isinstance(value, bool):
        raise ValueError(error)
    try:
        price = Decimal(str(value).strip())
        if not price.is_finite() or not minimum <= price <= Decimal("99999999.99"):
            raise ValueError(error)
        if price != price.quantize(Decimal("0.01")):
            raise ValueError(error)
    except (InvalidOperation, TypeError):
        raise ValueError(error) from None
    return price.quantize(Decimal("0.01"))


def normalize_market_price(value: object) -> Decimal | None:
    return normalize_archive_price(value, label="市场价")


ADMIN_EDITABLE_COLUMNS = (
    "image_path",
    "sku",
    "original_sku",
    "international_code",
    "remark",
    "product_name",
    "group_name",
    "category",
    "product_level",
    "cost",
    "cost_price",
    "market_price",
    "factory_sku",
    "color",
    "season_category",
    "year",
    "upper_material",
    "lining_material",
    "outsole_material",
    "insole_material",
    "execution_standard",
    "heel_height",
    "rear_heel_height",
    "sole_style",
    "fashion_elements",
    "shoe_width",
    "shoe_length",
    "shaft_circumference",
    "shaft_height",
    "internal_height_increase",
    "internal_height_note",
    "upper_height",
    "opening_depth",
    "boot_shaft",
    "toe_shape",
    "closure_type",
    "mesh_upper_type",
    "shoe_box_spec",
    "shoe_box_type",
    "selling_points",
    "first_order_time",
    "size_range",
    "product_model",
    "supplier_name",
    "color_code",
    "barcode_build_rule",
    "launch_date",
)

def normalize_admin_first_order_time(value: object) -> str | None:
    normalized = normalize_first_order_time(value)
    if normalized is None:
        return None
    if re.fullmatch(r"20\d{2}-\d{2}-\d{2}", normalized):
        return normalized
    return None


def normalize_admin_launch_date(value: object) -> str | None:
    return normalize_admin_first_order_time(value)


ADMIN_FIELD_NORMALIZERS = {
    "cost": coerce_cost,
    "cost_price": coerce_cost,
    "market_price": normalize_market_price,
    "first_order_time": normalize_admin_first_order_time,
    "launch_date": normalize_admin_launch_date,
}



def normalize_admin_field(field_name: str, value: object) -> object:
    if field_name == "upper_material":
        return normalize_upper_material(value)
    field_normalizer = ADMIN_FIELD_NORMALIZERS.get(field_name, normalize_cell)
    return field_normalizer(value)



def normalize_admin_payload(payload: dict[str, object]) -> dict[str, object]:
    normalized: dict[str, object] = {}

    for key in ADMIN_EDITABLE_COLUMNS:
        if key not in payload:
            continue
        normalized[key] = normalize_admin_field(key, payload[key])

    # Pass through extra_fields if present
    if "extra_fields" in payload:
        normalized["extra_fields"] = filter_extra_fields(payload["extra_fields"])

    return normalized



def build_admin_record(
    brand: str,
    payload: dict[str, object],
    existing_metadata: dict[str, object] | None = None,
) -> dict[str, object]:
    if not has_product_market_price(brand):
        payload = {key: value for key, value in payload.items() if key != "market_price"}
    normalized_payload = normalize_admin_payload(payload)
    extra = filter_extra_fields(normalized_payload.pop("extra_fields", None))
    record = {column: None for column in CANONICAL_COLUMNS}
    if has_product_market_price(brand):
        record["market_price"] = None
    record.update(normalized_payload)
    record["extra_fields"] = extra

    metadata = {
        "source_workbook": "manual_admin",
        "source_sheet": brand,
        "source_row_number": "manual",
    }
    if existing_metadata is not None:
        metadata.update(existing_metadata)

    return {
        **record,
        **metadata,
        "raw_payload": dict(normalized_payload),
    }



def build_canonical_row(
    raw_row: dict[str, object],
    *,
    workbook_key: str,
    sheet_name: str,
    row_number: int,
    image_path: str | None,
    brand_group: str | None = None,
) -> dict[str, object] | None:
    canonical = {column: None for column in CANONICAL_COLUMNS}

    for source_key, value in raw_row.items():
        normalized_key = normalize_header(source_key)
        target_key = COLUMN_ALIASES.get(normalized_key)
        if not target_key:
            continue
        normalized_value = normalize_cell(value)
        # Some workbooks contain both the canonical header and an empty alias.
        # Keep the populated value instead of allowing the trailing empty column
        # to erase it.
        if normalized_value is not None or canonical[target_key] is None:
            canonical[target_key] = normalized_value

    if brand_group == "cbanner_womens" or workbook_key == "cbanner_womens":
        # Generic columns such as 鞋头/鞋帮 are numeric attributes in this
        # workbook. They must not overwrite 鞋头款式/鞋帮高度.
        style_fields = extract_cbanner_womens_style_fields(raw_row)
        for field in CBANNER_WOMENS_STYLE_FIELD_LABELS:
            canonical[field] = style_fields.get(field)

    canonical["upper_material"] = normalize_upper_material(canonical["upper_material"])

    if not canonical["sku"]:
        canonical["sku"] = canonical["original_sku"]

    if not canonical["original_sku"] and canonical["sku"]:
        canonical["original_sku"] = canonical["sku"]

    if not canonical["sku"] and not canonical["original_sku"]:
        return None

    if not canonical["season_category"]:
        canonical["season_category"] = derive_season_category(sheet_name)

    if not is_product_year(canonical["year"]):
        canonical["year"] = derive_year_from_sheet(sheet_name)

    canonical["cost"] = coerce_cost(canonical["cost"])
    canonical["cost_price"] = coerce_cost(canonical["cost_price"])
    canonical["first_order_time"] = normalize_first_order_time(canonical["first_order_time"])
    canonical["image_path"] = image_path

    # Collect unrecognized columns into extra_fields
    known_keys = set(COLUMN_ALIASES.values())
    extra = {}
    raw_normalized = {normalize_header(key): normalize_cell(value) for key, value in raw_row.items()}
    for key, value in raw_normalized.items():
        if key and key not in COLUMN_ALIASES and key not in known_keys:
            if key in EXCLUDED_EXTRA_FIELD_KEYS:
                continue
            if value is not None and str(value).strip():
                extra[key] = value
    canonical["extra_fields"] = extra if extra else None

    return {
        **canonical,
        "source_workbook": workbook_key,
        "source_sheet": sheet_name,
        "source_row_number": str(row_number),
        "raw_payload": {normalize_header(key): normalize_cell(value) for key, value in raw_row.items()},
    }



def drop_empty_rows(rows: Iterable[dict[str, object]]) -> list[dict[str, object]]:
    filtered: list[dict[str, object]] = []
    for row in rows:
        if any(normalize_cell(value) is not None for value in row.values()):
            filtered.append(row)
    return filtered
