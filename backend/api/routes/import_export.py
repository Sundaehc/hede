from __future__ import annotations

import io
import logging
import re
import urllib.parse
import unicodedata
from collections import defaultdict
from collections.abc import Iterator
from contextlib import closing
from datetime import date as date_type
from datetime import datetime, time, timedelta
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from openpyxl import Workbook, load_workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, desc, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from api.brand_access import require_brand
from api.excel_export import DEFAULT_WIDTH_BY_HEADER, style_excel_worksheet
from api.fine_table_cache import clear_fine_table_cache
from api.product_goods_cache import clear_product_goods_cache
from api.operation_log_utils import write_operation_log
from api.page_access import require_feature
from api.product_cost_access import request_can_view_product_cost
from api.routes.images import get_image_matcher, image_url_for
from domain.excluded_skus import is_excluded_sku, not_excluded_sku_condition
from domain.fields import PRODUCT_FIELDS, PRODUCT_MARKET_PRICE_FIELD
from domain.gj_brand import EBLAN_BRAND, EBLAN_WOMENS_SUPPLIER_BRAND
from domain.inventory_schema import SUPPLIER_BRAND_TABLE, SUPPLIER_TABLE
from domain.ni_gendered_costs import GENDER_COSTS_FIELD, NI_COST_FIELDS, ni_cost_values, price_for_sizes, store_ni_cost_values
from domain.product_archive_features import has_product_market_price, has_womens_product_style_fields
from domain.product_auxiliary_attribute_schema import (
    AUXILIARY_ATTRIBUTE_SCOPE_LABELS,
    PRODUCT_AUXILIARY_ATTRIBUTE_FIELDS,
    PRODUCT_AUXILIARY_ATTRIBUTE_TABLE,
    product_auxiliary_attribute_scope,
)
from domain.schema import PRODUCT_ARCHIVE_TABLES
from domain.product_defaults import apply_product_defaults
from domain.product_import_validation import raise_product_import_errors
from domain.product_archive_identity_schema import PURCHASE_PRODUCT_SYNC_FIELDS, product_sync_fields_changed
from domain.product_size_code import build_product_size_code
from domain.sources import CANONICAL_COLUMNS, COLUMN_ALIASES
from domain.color_barcode_schema import COLOR_BARCODE_TABLE
from domain.size_group_schema import SIZE_GROUP_ITEMS_TABLE, SIZE_GROUPS_TABLE
from domain.vip_schema import JST_PRODUCT_PROFILE_TABLE
from storage.product_repository import (
    PRODUCT_COLOR_BARCODE_SOURCE_BRANDS,
    _color_name_variants,
    _product_attribute_conditions,
    apply_jst_product_costs,
)
from transform.rows import (
    EXCLUDED_EXTRA_FIELD_KEYS,
    build_admin_record,
    filter_extra_fields,
    normalize_admin_field,
    normalize_archive_price,
    normalize_market_price,
)

router = APIRouter()
logger = logging.getLogger(__name__)

EXPORT_LABELS = {field.name: field.label for field in PRODUCT_FIELDS}
EXPORT_LABELS[PRODUCT_MARKET_PRICE_FIELD.name] = PRODUCT_MARKET_PRICE_FIELD.label
EXPORT_LABELS.update({field: label for field, (_, label) in NI_COST_FIELDS.items()})
# Keep the existing export wording for this field while using the canonical field labels elsewhere.
EXPORT_LABELS["toe_shape"] = "鞋头款式"

EXPORT_COLUMNS = [c for c in CANONICAL_COLUMNS if c != "image_path"] + [PRODUCT_MARKET_PRICE_FIELD.name]
CBANNER_WOMENS_ONLY_EXPORT_COLUMNS = {
    "rear_heel_height",
    "sole_style",
    "fashion_elements",
    "opening_depth",
    "boot_shaft",
    "mesh_upper_type",
}
CN_TO_FIELD = {cn: en for cn, en in COLUMN_ALIASES.items() if en in EXPORT_COLUMNS}
CN_TO_FIELD.update({label: PRODUCT_MARKET_PRICE_FIELD.name for label in PRODUCT_MARKET_PRICE_FIELD.all_labels})
CN_TO_FIELD.update({label: field for field, (_, label) in NI_COST_FIELDS.items()})
PRODUCT_IMPORT_DATE_FIELDS = ("first_order_time", "launch_date")
PRODUCT_IMPORT_DATE_EXAMPLES = "2026-12-21、2026/12/21 或 2026年12月21日"
PRODUCT_IMPORT_DATE_PATTERN = re.compile(
    r"20\d{2}(?:-\d{1,2}-\d{1,2}|/\d{1,2}/\d{1,2}|年\d{1,2}月\d{1,2}日)"
    r"(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?)?",
    re.ASCII,
)
SIZE_EXPORT_MODE = "with_sizes"
PRICE_EXPORT_MODE = "price"
PRICE_EXPORT_HEADERS = ["货号", "商品全名", "主供应商", "预设售价", "工厂货号"]
SIZE_EXPORT_HEADERS = [
    "供应商名",
    "商品编码",
    "款式编码",
    "商品名",
    "颜色名称",
    "尺码条码",
    "鞋面材质",
    "品名",
    "执行标准",
    "产品型号",
    "内里材质",
    "大底材质",
    "鞋垫材质",
    "原始货号",
    "供应商商品款号",
    "品牌",
    "颜色及规格",
    "分类",
    "成本价",
    "LOGO",
    "国际码",
]
SIZE_EXPORT_CBANNER_WOMENS_EXTRA_COLUMNS = (
    "sole_style",
    "fashion_elements",
    "upper_height",
    "opening_depth",
    "boot_shaft",
    "closure_type",
    "mesh_upper_type",
    "toe_shape",
    "heel_height",
    "rear_heel_height",
)
LOOKUP_CHUNK_SIZE = 2000
SHANGHAI_TIME_ZONE = ZoneInfo("Asia/Shanghai")
SIZE_EXPORT_MAX_WIDTH = 42
SIZE_EXPORT_MIN_WIDTH = 10
SIZE_EXPORT_WIDTH_BY_HEADER = {
    "供应商名": 20,
    "商品编码": 24,
    "款式编码": 20,
    "商品名": 32,
    "颜色名称": 16,
    "尺码条码": 12,
    "鞋面材质": 16,
    "品名": 18,
    "执行标准": 18,
    "产品型号": 18,
    "内里材质": 16,
    "大底材质": 16,
    "鞋垫材质": 16,
    "原始货号": 20,
    "供应商商品款号": 20,
    "品牌": 14,
    "颜色及规格": 18,
    "分类": 18,
    "成本价": 12,
    "LOGO": 14,
}
BRAND_LABELS = {
    "cbanner_mens": "千百度男鞋",
    "cbanner_womens": "千百度女鞋",
    "yandou": "烟斗",
    "eblan": "伊伴",
    "smiley": "笑脸",
    "ni": "NI",
    "all": "总览",
}


def _product_export_brand_labels(repository) -> dict[str, str]:
    labels = dict(BRAND_LABELS)
    with repository.engine.connect() as connection:
        rows = connection.execute(
            select(SUPPLIER_BRAND_TABLE.c.code, SUPPLIER_BRAND_TABLE.c.name)
            .where(SUPPLIER_BRAND_TABLE.c.product_archive_enabled.is_(True))
        ).mappings()
        for row in rows:
            name = str(row["name"] or "").strip()
            if name and row["code"] not in {"eblan", "all"}:
                labels[row["code"]] = name
    return labels


def _product_export_sheet_title(title: str) -> str:
    return re.sub(r"[\\*?:/\[\]]", "_", str(_excel_cell_value(title)))[:31].strip("'") or "商品档案"


def _backfill_product_export_costs(repository, brand: str, items: list[dict[str, object]]) -> None:
    if brand == "ni" or brand not in PRODUCT_ARCHIVE_TABLES:
        return
    missing_cost_items = [item for item in items if item.get("cost") in (None, "")]
    if missing_cost_items:
        apply_jst_product_costs(repository.engine, missing_cost_items)


def _export_columns_for_brand(brand: str, *, include_cost: bool = True) -> list[str]:
    columns = (
        list(EXPORT_COLUMNS)
        if has_womens_product_style_fields(brand)
        else [column for column in EXPORT_COLUMNS if column not in CBANNER_WOMENS_ONLY_EXPORT_COLUMNS]
    )
    if not has_product_market_price(brand):
        columns.remove(PRODUCT_MARKET_PRICE_FIELD.name)
    if not include_cost:
        return [column for column in columns if column not in {"cost", "cost_price"}]
    if brand == "ni":
        index = columns.index("cost")
        columns[index:index + 1] = NI_COST_FIELDS
    return columns


def _export_label(column: str, brand: str | None = None) -> str:
    if has_womens_product_style_fields(brand):
        if column == "upper_height":
            return "鞋帮高度"
    return EXPORT_LABELS.get(column, column)


def _size_export_headers_for_brand(brand: str, *, include_cost: bool = True) -> list[str]:
    headers = list(SIZE_EXPORT_HEADERS) if not has_womens_product_style_fields(brand) else [
        *SIZE_EXPORT_HEADERS,
        *(_export_label(column, brand) for column in SIZE_EXPORT_CBANNER_WOMENS_EXTRA_COLUMNS),
    ]
    return headers if include_cost else [header for header in headers if header != "成本价"]


def _activity_date_export_condition(
    table,
    activity_date_start: date_type,
    activity_date_end: date_type | None = None,
):
    start = datetime.combine(activity_date_start, time.min, tzinfo=SHANGHAI_TIME_ZONE)
    inclusive_end = activity_date_end or activity_date_start
    end = datetime.combine(inclusive_end + timedelta(days=1), time.min, tzinfo=SHANGHAI_TIME_ZONE)
    return or_(
        and_(table.c.created_at >= start, table.c.created_at < end),
        and_(table.c.last_imported_at >= start, table.c.last_imported_at < end),
    )


def _year_export_condition(table, year: str):
    conditions = _product_attribute_conditions(table, year=year)
    return conditions[0] if conditions else None


def _product_search_condition(table, query: str | None):
    if not query:
        return None
    terms = [term.strip() for term in query.replace("\n", ",").split(",") if term.strip()]
    if not terms:
        return None
    return or_(*(
        condition
        for term in terms
        for condition in (
            table.c.original_sku.ilike(f"%{term}%"),
            table.c.sku.ilike(f"%{term}%"),
        )
    ))


def _product_prefix_condition(table, sku_prefix: str | None):
    if not sku_prefix:
        return None
    terms = [term.strip() for term in sku_prefix.replace("\n", ",").split(",") if term.strip()]
    if not terms:
        return None
    return or_(*(
        condition
        for term in terms
        for condition in (
            table.c.original_sku.ilike(f"{term}%"),
            table.c.sku.ilike(f"{term}%"),
        )
    ))


def _active_product_export_conditions(table) -> list:
    return [
        table.c.deleted_at.is_(None),
        not_excluded_sku_condition(table.c.sku, table.c.original_sku),
    ]


def _activity_export_label(
    activity_date_start: date_type | None,
    activity_date_end: date_type | None = None,
) -> str:
    if activity_date_start is None:
        return "总览"
    inclusive_end = activity_date_end or activity_date_start
    if inclusive_end == activity_date_start:
        return f"{activity_date_start.isoformat()}导入新增"
    return f"{activity_date_start.isoformat()}至{inclusive_end.isoformat()}导入新增"


def _resolve_activity_export_range(
    *,
    activity_date: date_type | None,
    activity_date_start: date_type | None,
    activity_date_end: date_type | None,
    today_only: bool,
) -> tuple[date_type | None, date_type | None]:
    today = datetime.now(SHANGHAI_TIME_ZONE).date()
    start = activity_date_start or activity_date
    if start is None and today_only:
        start = today
    if start is None:
        if activity_date_end is not None:
            raise HTTPException(status_code=400, detail="请选择导出开始日期")
        return None, None

    end = activity_date_end or start
    if end < start:
        raise HTTPException(status_code=400, detail="导出结束日期不能早于开始日期")
    if start > today or end > today:
        raise HTTPException(status_code=400, detail="导出时间段不能包含未来日期")
    return start, end


def _overview_export_columns(include_cost: bool) -> list[str]:
    columns = [column for column in EXPORT_COLUMNS if include_cost or column not in {"cost", "cost_price"}]
    if include_cost:
        index = columns.index("cost") + 1
        columns[index:index] = NI_COST_FIELDS
    return columns


ProductExportId = Annotated[int, Field(strict=True, gt=0, le=2**63 - 1)]


class OverviewExportSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    selected_by_brand: dict[str, Annotated[set[ProductExportId], Field(min_length=1)]] = Field(min_length=1)


def _export_brand_scopes(repository, brands, selected_by_brand: dict[str, set[int]] | None):
    for brand in brands:
        if selected_by_brand is not None and brand not in selected_by_brand:
            continue
        table = repository._table_for_brand(brand)
        conditions = _active_product_export_conditions(table)
        if selected_by_brand is None:
            yield brand, table, conditions
            continue
        # Bound SQL parameters for large selections and preserve descending ID order across batches.
        ids = sorted(selected_by_brand[brand], reverse=True)
        for offset in range(0, len(ids), LOOKUP_CHUNK_SIZE):
            yield brand, table, [*conditions, table.c.id.in_(ids[offset:offset + LOOKUP_CHUNK_SIZE])]


def _iter_all_export_rows(
    repository,
    *,
    selected_by_brand: dict[str, set[int]] | None = None,
    activity_date_start: date_type | None = None,
    activity_date_end: date_type | None = None,
    year: str | None = None,
    query: str | None = None,
    sku_prefix: str | None = None,
    season: str | None = None,
    product_name: str | None = None,
    supplier_name: str | None = None,
    include_cost: bool = True,
) -> Iterator[tuple[str, list[object]]]:
    export_columns = _overview_export_columns(include_cost)
    for brand, table, conditions in _export_brand_scopes(repository, repository.product_archive_brands(), selected_by_brand):
        conditions.extend(_product_attribute_conditions(table, season=season, product_name=product_name, supplier_name=supplier_name))
        if activity_date_start:
            conditions.append(_activity_date_export_condition(table, activity_date_start, activity_date_end))
        if year:
            year_condition = _year_export_condition(table, year)
            if year_condition is not None:
                conditions.append(year_condition)
        search_condition = _product_search_condition(table, query)
        if search_condition is not None:
            conditions.append(search_condition)
        prefix_condition = _product_prefix_condition(table, sku_prefix)
        if prefix_condition is not None:
            conditions.append(prefix_condition)
        query_columns = [
            column for column in export_columns
            if column not in NI_COST_FIELDS
            and (column != PRODUCT_MARKET_PRICE_FIELD.name or has_product_market_price(brand))
        ]
        if brand == "ni" and include_cost:
            query_columns.append("extra_fields")
        statement = select(*(table.c[column] for column in query_columns)).where(*conditions).order_by(desc(table.c.id))
        with repository.engine.connect() as connection:
            items = [dict(row) for row in connection.execute(statement).mappings()]

        # The archive already stores the displayed cost. Only backfill blank
        # costs during export instead of rescanning the large price history for
        # every product in a full overview export.
        if include_cost:
            _backfill_product_export_costs(repository, brand, items)
        for item in items:
            if brand == "ni" and include_cost:
                item.update(ni_cost_values(item))
                item["cost"] = None
            yield brand, [item.get(column) for column in export_columns]


def _cell_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _display_width(value: object) -> int:
    width = 0
    for char in _cell_text(value):
        width += 2 if unicodedata.east_asian_width(char) in {"F", "W", "A"} else 1
    return width


def _excel_cell_value(value: object) -> object:
    if isinstance(value, str):
        return ILLEGAL_CHARACTERS_RE.sub("", value)
    return value


def _excel_streaming_response(buf: io.BytesIO, filename: str) -> StreamingResponse:
    quoted_filename = urllib.parse.quote(filename)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quoted_filename}",
            "Content-Length": str(buf.getbuffer().nbytes),
        },
    )


def _build_product_import_template() -> io.BytesIO:
    columns = list(EXPORT_COLUMNS)
    price_index = columns.index("cost") + 1
    columns[price_index:price_index] = NI_COST_FIELDS
    headers = [EXPORT_LABELS.get(column, column) for column in columns]
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "商品导入模板"
    worksheet.append(headers)
    style_excel_worksheet(
        worksheet,
        text_headers=set(headers),
        width_by_header={
            "货号": 22,
            "原始货号": 22,
            "品名": 20,
            "供应商名": 22,
            "条码构成逻辑": 24,
            "尺码段": 18,
            "鞋面材质": 24,
            "跟高": 12,
            "后跟高": 12,
            "卖点": 36,
        },
    )

    choice_fill = PatternFill("solid", fgColor="FFF2CC")
    required_fill = PatternFill("solid", fgColor="FCE8E6")
    for header in ("货号", "原始货号"):
        worksheet.cell(row=1, column=headers.index(header) + 1).fill = choice_fill
    worksheet.cell(row=1, column=headers.index("颜色") + 1).fill = required_fill
    worksheet.column_dimensions[get_column_letter(headers.index("国际码") + 1)].number_format = "@"

    barcode_column = headers.index("条码构成逻辑") + 1
    worksheet.cell(row=1, column=barcode_column).fill = required_fill
    barcode_validation = DataValidation(
        type="list",
        formula1='"货号+颜色代码+尺码,货号+尺码"',
        allow_blank=False,
    )
    barcode_validation.error = "请选择模板提供的条码构成逻辑"
    barcode_validation.errorTitle = "条码构成逻辑不正确"
    barcode_validation.promptTitle = "条码构成逻辑"
    barcode_validation.prompt = "请选择一种条码构成逻辑；固定规则品牌会由系统自动校正"
    barcode_validation.showErrorMessage = True
    barcode_validation.showInputMessage = True
    worksheet.add_data_validation(barcode_validation)
    barcode_validation.add(
        f"{get_column_letter(barcode_column)}2:{get_column_letter(barcode_column)}5000"
    )

    instructions = workbook.create_sheet("填写说明")
    instructions.append(["项目", "填写要求", "说明", "示例"])
    instructions.append(["适用品牌", "全部品牌", "本模板可用于所有商品信息档案品牌，实际导入品牌由页面当前选中的Tab决定", "千百度男鞋"])
    instructions.append(["货号/原始货号", "至少填写一项", "黄色表头的两列至少填写一项；同时填写时优先按货号匹配", "QC153883D54"])
    instructions.append(["条码构成逻辑", "下拉选择", "导入时会覆盖页面手动设置。KT 开头货号、笑脸和 NI 使用货号+尺码，其余千百度男鞋、千百度女鞋和伊伴使用货号+颜色代码+尺码，其他品牌按填写值。", "货号+颜色代码+尺码"])
    instructions.append(["颜色", "必填", "新增或更新商品时均须填写颜色", "黑色"])
    instructions.append(["颜色代码", "NS 选填", "其他品牌须填写颜色代码。NS 更新已有商品时，留空会保留原有颜色代码。", "01"])
    instructions.append([
        "供应商名", "按需填写",
        "请填写当前品牌在供应商管理中的完整名称。更新已有商品时，填写有效名称会覆盖原供应商，留空保留原值。",
        "示例鞋业（Lee Cooper）",
    ])
    instructions.append(["尺码段", "按需填写", "填写的尺码段名称必须已存在于尺码组管理中", "女鞋34-40"])
    instructions.append([
        "辅助属性", "按需填写",
        "填写的品名、产品型号、鞋面材质、内里材质、大底材质、鞋垫材质和执行标准须在对应品牌范围的辅助属性管理中维护。千百度赫锦与千百度女鞋共用选项。",
        "鞋面材质：牛皮革",
    ])
    instructions.append(["国际码", "按需填写", "按文本填写，保留前导零；不参与商品匹配或条码拼接", "0012345678905"])
    instructions.append(["市场价", "选填（仅笑脸/NI）", "支持市场价、吊牌价或 market_price 列名；非负且不超过99999999.99，最多2位小数；空白保留原值，其他品牌忽略此列", "299.00"])
    instructions.append(["女码出货价 / 男码出货价", "选填（仅 NI）", "分别填金额，最多两位小数；更新时空白保留原价。填写任一栏时，工厂出货价一栏请留空。", "178.00 / 190.00"])
    instructions.append(["跟高/后跟高", "分别填写", "跟高与后跟高是两个独立字段；后跟高仅在千百度女鞋档案中展示和导出", "中跟 / 5cm"])
    instructions.append([
        "首单时间 / 上市时间", "选填",
        f"可用 Excel 日期或填写 {PRODUCT_IMPORT_DATE_EXAMPLES}。更新时留空保留原日期。",
        "2026年12月21日",
    ])
    instructions.append(["其他空白单元格", "按需填写", "更新已有商品时，留空的选填单元格会保留档案中的原值", ""])
    instructions.append(["图片", "无需填写", "图片不通过模板导入，系统按货号或原始货号从品牌图片目录自动匹配", ""])
    instructions.append(["导入结果", "整批校验", "任意一行校验失败时整份文件不写入，请根据错误行修正后重新导入", ""])
    style_excel_worksheet(
        instructions,
        width_by_header={"项目": 18, "填写要求": 18, "说明": 64, "示例": 28},
        auto_filter=False,
    )
    instructions.column_dimensions["C"].width = 64
    for row in instructions.iter_rows(min_row=2):
        row[2].alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
        instructions.row_dimensions[row[0].row].height = 42

    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)
    return buffer


def _export_all_products(
    request: Request,
    repository,
    *,
    selected_by_brand: dict[str, set[int]] | None = None,
    activity_date_start: date_type | None = None,
    activity_date_end: date_type | None = None,
    year: str | None = None,
    query: str | None = None,
    sku_prefix: str | None = None,
    season: str | None = None,
    product_name: str | None = None,
    supplier_name: str | None = None,
) -> StreamingResponse:
    include_cost = request_can_view_product_cost(request)
    brand_labels = _product_export_brand_labels(repository)
    export_columns = _overview_export_columns(include_cost)
    headers = ["品牌"] + [EXPORT_LABELS.get(c, c) for c in export_columns]
    wb = Workbook(write_only=True)
    export_label = _activity_export_label(activity_date_start, activity_date_end)
    ws = wb.create_sheet(title=_product_export_sheet_title(export_label))
    header_font = Font(name="宋体", size=10, bold=True)
    header_fill = PatternFill("solid", fgColor="F2F2F2")
    header_alignment = Alignment(horizontal="center", vertical="center", wrap_text=False)
    max_width = 42
    min_width = 10
    column_widths = [max(DEFAULT_WIDTH_BY_HEADER.get(header, min_width), _display_width(header) + 2) for header in headers]

    header_cells = []
    for header in headers:
        cell = WriteOnlyCell(ws, value=header)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = header_alignment
        header_cells.append(cell)
    ws.append(header_cells)

    row_count = 1
    for brand, values in _iter_all_export_rows(
        repository,
        selected_by_brand=selected_by_brand,
        activity_date_start=activity_date_start,
        activity_date_end=activity_date_end,
        year=year,
        query=query,
        sku_prefix=sku_prefix,
        season=season,
        product_name=product_name,
        supplier_name=supplier_name,
        include_cost=include_cost,
    ):
        row = [_excel_cell_value(brand_labels.get(brand, brand))] + [_excel_cell_value(value) for value in values]
        # A small sample is enough to keep widths readable without scanning
        # every cell in a 60k+ row overview export.
        if row_count <= 1000:
            for index, value in enumerate(row):
                column_widths[index] = max(column_widths[index], min(_display_width(value) + 2, max_width))
        ws.append(row)
        row_count += 1

    for index, width in enumerate(column_widths, start=1):
        ws.column_dimensions[get_column_letter(index)].width = max(min_width, min(width, max_width))
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{row_count}"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    exported_rows = max(0, row_count - 1)
    write_operation_log(
        request,
        module="product",
        action="export",
        entity_type="product_export",
        entity_label=export_label,
        summary=f"导出商品信息档案{export_label}：{exported_rows} 条",
        after_data={
            "brand": "all",
            "brand_label": export_label,
            "selected_count": sum(map(len, selected_by_brand.values())) if selected_by_brand is not None else None,
            "activity_date_start": activity_date_start.isoformat() if activity_date_start else None,
            "activity_date_end": activity_date_end.isoformat() if activity_date_end else None,
            "query": query or None,
            "sku_prefix": sku_prefix or None,
            "exported_rows": exported_rows,
            "filename": f"{export_label}商品信息档案.xlsx",
        },
    )
    return _excel_streaming_response(buf, f"{export_label}商品信息档案.xlsx")


def _dict_or_empty(value: object) -> dict[str, object]:
    return value if isinstance(value, dict) else {}


def _first_text(*values: object) -> str:
    for value in values:
        text = _cell_text(value)
        if text:
            return text
    return ""


def _chunk_values(values: set[str]) -> list[list[str]]:
    ordered_values = sorted(values)
    return [
        ordered_values[index:index + LOOKUP_CHUNK_SIZE]
        for index in range(0, len(ordered_values), LOOKUP_CHUNK_SIZE)
    ]


def _parse_id_list(ids: str | None) -> list[int]:
    if not ids:
        return []
    try:
        return [int(i.strip()) for i in ids.split(",") if i.strip()]
    except ValueError:
        raise HTTPException(status_code=400, detail="无效的商品 ID")


def _validate_product_export_request(repository, brand: str, mode: str | None = None) -> None:
    if mode == SIZE_EXPORT_MODE and brand == "all":
        raise HTTPException(status_code=400, detail="带尺码导出请选择具体品牌")
    if brand != "all" and not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail="无效品牌")


def _validate_import_size_group(repository, size_range: object) -> None:
    normalized_size_group = str(size_range or "").strip()
    if not normalized_size_group:
        return
    with repository.engine.connect() as connection:
        exists = connection.execute(
            select(SIZE_GROUPS_TABLE.c.id)
            .where(SIZE_GROUPS_TABLE.c.name == normalized_size_group)
            .limit(1)
        ).scalar()
    if exists is None:
        raise HTTPException(status_code=400, detail=f"尺码组 {normalized_size_group} 不存在或已被删除")


def _load_size_export_source_items(
    repository,
    brand: str,
    ids: str | None,
    *,
    activity_date_start: date_type | None = None,
    activity_date_end: date_type | None = None,
    year: str | None = None,
    query: str | None = None,
    sku_prefix: str | None = None,
    season: str | None = None,
    product_name: str | None = None,
    supplier_name: str | None = None,
) -> list[dict[str, object]]:
    table = repository._table_for_brand(brand)
    statement = (
        select(table)
        .where(*_active_product_export_conditions(table))
        .where(*_product_attribute_conditions(table, season=season, product_name=product_name, supplier_name=supplier_name))
    )
    id_list = _parse_id_list(ids)
    if id_list:
        statement = statement.where(table.c.id.in_(id_list))
    if activity_date_start:
        statement = statement.where(_activity_date_export_condition(table, activity_date_start, activity_date_end))
    if year:
        year_condition = _year_export_condition(table, year)
        if year_condition is not None:
            statement = statement.where(year_condition)
    search_condition = _product_search_condition(table, query)
    if search_condition is not None:
        statement = statement.where(search_condition)
    prefix_condition = _product_prefix_condition(table, sku_prefix)
    if prefix_condition is not None:
        statement = statement.where(prefix_condition)

    with repository.engine.connect() as connection:
        return [
            {**dict(row), "_archive_brand": brand}
            for row in connection.execute(statement).mappings()
        ]


def _size_export_source_codes(items: list[dict[str, object]]) -> set[str]:
    selected_codes: set[str] = set()
    for item in items:
        for key in ("sku", "original_sku"):
            code = _cell_text(item.get(key))
            if code:
                selected_codes.add(code)
    return selected_codes


def _load_product_archive_rows(repository, connection, brand: str, codes: set[str]) -> dict[str, dict[str, object]]:
    if not codes:
        return {}
    table = repository._table_for_brand(brand)

    rows_by_code: dict[str, dict[str, object]] = {}
    for chunk in _chunk_values(codes):
        for row in connection.execute(
            select(table)
            .where(*_active_product_export_conditions(table))
            .where(or_(table.c.sku.in_(chunk), table.c.original_sku.in_(chunk)))
            .order_by(desc(table.c.updated_at), desc(table.c.id))
        ).mappings():
            item = dict(row)
            for key in ("sku", "original_sku"):
                code = _cell_text(item.get(key))
                # A real SKU takes precedence over another product's alias.
                if code and code in codes and (key == "sku" or code not in rows_by_code):
                    rows_by_code[code] = item
    return rows_by_code


def _load_product_profile_rows(connection, codes: set[str]) -> list[dict[str, object]]:
    if not codes:
        return []

    profiles: list[dict[str, object]] = []
    seen_ids: set[object] = set()
    for chunk in _chunk_values(codes):
        statement = (
            select(JST_PRODUCT_PROFILE_TABLE)
            .where(or_(
                JST_PRODUCT_PROFILE_TABLE.c.product_code.in_(chunk),
                JST_PRODUCT_PROFILE_TABLE.c.style_code.in_(chunk),
            ))
            .order_by(JST_PRODUCT_PROFILE_TABLE.c.style_code, JST_PRODUCT_PROFILE_TABLE.c.product_code)
        )
        for row in connection.execute(statement).mappings():
            item = dict(row)
            row_id = item.get("id") or item.get("product_code")
            if row_id in seen_ids:
                continue
            seen_ids.add(row_id)
            profiles.append(item)

    profiles.sort(key=lambda item: (
        _cell_text(item.get("style_code")),
        _cell_text(item.get("product_code")),
    ))
    return profiles


def _parse_size_range_labels(value: object) -> list[dict[str, str]]:
    import re

    text = _cell_text(value)
    if not text:
        return []
    range_match = re.fullmatch(r"(\d+)\s*[-~至]\s*(\d+)", text)
    if range_match:
        start, end = (int(part) for part in range_match.groups())
        if start <= end:
            step = 5 if end >= 100 else 1
            return [{"size_name": str(size), "barcode": str(size)} for size in range(start, end + 1, step)]
    return [
        {"size_name": size, "barcode": size}
        for size in re.split(r"[,，、/／|\s]+", text)
        if size
    ]


def _load_size_group_items(connection, source_items: list[dict[str, object]]) -> dict[str, list[dict[str, str]]]:
    size_group_names = {
        size_range
        for item in source_items
        if (size_range := _cell_text(item.get("size_range")))
    }
    if not size_group_names:
        return {}
    rows = connection.execute(
        select(
            SIZE_GROUPS_TABLE.c.name,
            SIZE_GROUP_ITEMS_TABLE.c.size_name,
            SIZE_GROUP_ITEMS_TABLE.c.barcode,
        )
        .select_from(
            SIZE_GROUPS_TABLE.join(
                SIZE_GROUP_ITEMS_TABLE,
                SIZE_GROUP_ITEMS_TABLE.c.size_group_id == SIZE_GROUPS_TABLE.c.id,
            )
        )
        .where(SIZE_GROUPS_TABLE.c.name.in_(size_group_names))
        .order_by(SIZE_GROUPS_TABLE.c.name, SIZE_GROUP_ITEMS_TABLE.c.sort_order, SIZE_GROUP_ITEMS_TABLE.c.id)
    ).mappings()
    items_by_group: dict[str, list[dict[str, str]]] = {}
    for row in rows:
        size_group = _cell_text(row.get("name"))
        size_name = _cell_text(row.get("size_name"))
        size_barcode = _first_text(row.get("barcode"), size_name)
        if size_group and size_name and size_barcode:
            items_by_group.setdefault(size_group, []).append({
                "size_name": size_name,
                "barcode": size_barcode,
            })
    for size_group in size_group_names:
        if size_group not in items_by_group:
            parsed_items = _parse_size_range_labels(size_group)
            if parsed_items:
                items_by_group[size_group] = parsed_items
    return items_by_group


def _resolve_size_export_color_codes(
    connection,
    source_items: list[dict[str, object]],
) -> dict[object, str]:
    """Resolve only blank archive color codes from the maintained color mapping."""
    color_names_by_source_brand: dict[str, set[str]] = {}
    item_keys_by_brand_and_color: dict[tuple[str, str], list[object]] = {}
    for item in source_items:
        if _cell_text(item.get("color_code")):
            continue
        archive_brand = _cell_text(item.get("_archive_brand"))
        source_brand = PRODUCT_COLOR_BARCODE_SOURCE_BRANDS.get(archive_brand, archive_brand)
        color_name = _cell_text(item.get("color"))
        item_id = item.get("id")
        if not source_brand or not color_name or item_id is None:
            continue
        color_names_by_source_brand.setdefault(source_brand, set()).add(color_name)
        item_keys_by_brand_and_color.setdefault((source_brand, color_name), []).append(item_id)

    if not item_keys_by_brand_and_color:
        return {}

    color_codes_by_brand_and_name: dict[tuple[str, str], set[str]] = {}
    for source_brand, color_names in color_names_by_source_brand.items():
        for chunk in _chunk_values(color_names):
            rows = connection.execute(
                select(COLOR_BARCODE_TABLE.c.color_name, COLOR_BARCODE_TABLE.c.color_barcode)
                .where(COLOR_BARCODE_TABLE.c.brand == source_brand)
                .where(COLOR_BARCODE_TABLE.c.color_name.in_(chunk))
            ).mappings()
            for row in rows:
                color_code = _cell_text(row.get("color_barcode"))
                if not color_code:
                    continue
                for color_name in _color_name_variants(row.get("color_name")):
                    color_codes_by_brand_and_name.setdefault((source_brand, color_name), set()).add(color_code)

    resolved_by_item_id: dict[object, str] = {}
    for key, item_ids in item_keys_by_brand_and_color.items():
        color_codes = color_codes_by_brand_and_name.get(key, set())
        # A color name with multiple codes is intentionally not guessed.
        if len(color_codes) == 1:
            color_code = next(iter(color_codes))
            resolved_by_item_id.update({item_id: color_code for item_id in item_ids})
    return resolved_by_item_id


def _build_size_export_product_code(
    item: dict[str, object],
    size_barcode: str,
    *,
    resolved_color_code: str | None = None,
) -> str:
    return build_product_size_code(
        _first_text(item.get("sku"), item.get("original_sku")),
        _first_text(item.get("color_code"), resolved_color_code),
        size_barcode,
        item.get("barcode_build_rule"),
    )


def _size_export_product_name(sku: str, color_name: str, product_code: str) -> str:
    name = f"{sku}{color_name}"
    return name or product_code


def _size_export_profiles_from_size_groups(
    source_items: list[dict[str, object]],
    size_group_items: dict[str, list[dict[str, str]]],
    *,
    resolved_color_codes: dict[object, str] | None = None,
) -> tuple[list[dict[str, object]], set[str]]:
    profiles: list[dict[str, object]] = []
    source_codes_with_size_groups: set[str] = set()
    for item in source_items:
        size_range = _cell_text(item.get("size_range"))
        size_items = size_group_items.get(size_range, [])
        if not size_items:
            continue
        source_codes_with_size_groups.update(
            code
            for code in (_cell_text(item.get("sku")), _cell_text(item.get("original_sku")))
            if code
        )
        style_code = _first_text(item.get("original_sku"), item.get("sku"))
        for size_item in size_items:
            size_barcode = _first_text(size_item.get("barcode"), size_item.get("size_name"))
            product_code = _build_size_export_product_code(
                item,
                size_barcode,
                resolved_color_code=(resolved_color_codes or {}).get(item.get("id")),
            )
            if not product_code:
                continue
            profiles.append({
                "id": f"archive-{item.get('id')}-{size_item['size_name']}",
                "product_code": product_code,
                "style_code": style_code,
                "_archive_sku": _cell_text(item.get("sku")),
                "color_name": _cell_text(item.get("color")),
                "size_barcode": size_barcode,
                "size_name": size_item["size_name"],
                "raw_payload": _dict_or_empty(item.get("raw_payload")),
            })
    return profiles, source_codes_with_size_groups


def _size_export_fallback_profiles(
    source_items: list[dict[str, object]],
    profiles: list[dict[str, object]],
) -> list[dict[str, object]]:
    profile_codes = {
        code
        for profile in profiles
        for code in (_cell_text(profile.get("product_code")), _cell_text(profile.get("style_code")))
        if code
    }
    fallback_profiles: list[dict[str, object]] = []
    for item in source_items:
        source_codes = {
            code
            for code in (_cell_text(item.get("sku")), _cell_text(item.get("original_sku")))
            if code
        }
        if source_codes & profile_codes:
            continue
        product_code = _first_text(item.get("sku"), item.get("original_sku"))
        style_code = _first_text(item.get("original_sku"), item.get("sku"))
        if not product_code and not style_code:
            continue
        fallback_profiles.append({
            "id": f"archive-{item.get('id')}",
            "product_code": product_code,
            "style_code": style_code,
            "_archive_sku": _cell_text(item.get("sku")),
            "color_name": _cell_text(item.get("color")),
            "size_barcode": "",
            "raw_payload": _dict_or_empty(item.get("raw_payload")),
        })
    return fallback_profiles


def _write_only_header_cells(worksheet, headers: list[str]) -> list[WriteOnlyCell]:
    header_font = Font(name="宋体", size=10, bold=True)
    header_fill = PatternFill("solid", fgColor="F2F2F2")
    header_alignment = Alignment(horizontal="center", vertical="center", wrap_text=False)
    cells = []
    for header in headers:
        cell = WriteOnlyCell(worksheet, value=header)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = header_alignment
        cells.append(cell)
    return cells


def _size_export_style_context(
    style_code: str,
    product_code: str,
    archive_rows: dict[str, dict[str, object]],
    *,
    archive_sku: str = "",
) -> dict[str, str]:
    # Generated size rows belong to a specific archive. Shared original SKUs
    # must not redirect their supplier, cost or other archive attributes.
    archive = archive_rows.get(archive_sku) or archive_rows.get(product_code) or archive_rows.get(style_code) or {}
    archive_extra = _dict_or_empty(archive.get("extra_fields"))
    archive_payload = _dict_or_empty(archive.get("raw_payload"))
    return {
        "sku": _cell_text(archive.get("sku")),
        "product_name": _cell_text(archive.get("product_name")),
        "category": _first_text(archive.get("category"), archive.get("group_name")),
        "logo": _first_text(
            archive_extra.get("LOGO"), archive_payload.get("LOGO"),
            archive_extra.get("品牌"), archive_payload.get("品牌"),
        ),
        "upper_material": _cell_text(archive.get("upper_material")),
        "product_item_name": _first_text(archive.get("product_name"), archive_extra.get("品名")),
        "execution_standard": _cell_text(archive.get("execution_standard")),
        "product_model": _first_text(archive.get("product_model")),
        "lining_material": _cell_text(archive.get("lining_material")),
        "outsole_material": _cell_text(archive.get("outsole_material")),
        "insole_material": _cell_text(archive.get("insole_material")),
        "original_sku": _cell_text(archive.get("original_sku")),
        "factory_code": _cell_text(archive.get("factory_sku")),
        "supplier_name": _first_text(archive.get("supplier_name")),
        "international_code": _first_text(archive.get("international_code")),
        "brand": _first_text(
            archive_extra.get("品牌"), archive_payload.get("品牌"),
            archive_extra.get("brand"), archive_payload.get("brand"),
        ),
        "cost": _first_text(archive.get("cost")),
        "sole_style": _first_text(archive.get("sole_style"), archive_extra.get("跟底款式")),
        "fashion_elements": _first_text(archive.get("fashion_elements"), archive_extra.get("流行元素")),
        "upper_height": _first_text(archive.get("upper_height"), archive_extra.get("鞋帮高度")),
        "opening_depth": _first_text(archive.get("opening_depth"), archive_extra.get("开口深度")),
        "boot_shaft": _first_text(archive.get("boot_shaft"), archive_extra.get("靴筒")),
        "closure_type": _first_text(archive.get("closure_type"), archive_extra.get("闭合方式")),
        "mesh_upper_type": _first_text(archive.get("mesh_upper_type"), archive_extra.get("鞋网面类型")),
        "toe_shape": _first_text(archive.get("toe_shape"), archive_extra.get("鞋头款式")),
        "heel_height": _first_text(archive.get("heel_height"), archive_extra.get("跟高")),
        "rear_heel_height": _first_text(
            archive.get("rear_heel_height"),
            archive_extra.get("后跟高"),
        ),
    }


def _export_products_with_sizes(
    request: Request,
    repository,
    brand: str,
    ids: str | None,
    *,
    activity_date_start: date_type | None = None,
    activity_date_end: date_type | None = None,
    year: str | None = None,
    query: str | None = None,
    sku_prefix: str | None = None,
    season: str | None = None,
    product_name: str | None = None,
    supplier_name: str | None = None,
) -> StreamingResponse:
    _validate_product_export_request(repository, brand, SIZE_EXPORT_MODE)
    include_cost = request_can_view_product_cost(request)
    source_items = _load_size_export_source_items(
        repository,
        brand,
        None if activity_date_start else ids,
        activity_date_start=activity_date_start,
        activity_date_end=activity_date_end,
        year=year,
        query=query,
        sku_prefix=sku_prefix,
        season=season,
        product_name=product_name,
        supplier_name=supplier_name,
    )
    if ids and not source_items:
        raise HTTPException(status_code=404, detail="未找到可导出的选中商品")
    selected_codes = _size_export_source_codes(source_items)

    wb = Workbook(write_only=True)
    brand_label = _product_export_brand_labels(repository).get(brand, brand)
    ws = wb.create_sheet(title=_product_export_sheet_title(f"{brand_label}带尺码"))
    export_headers = _size_export_headers_for_brand(brand, include_cost=include_cost)
    column_widths = [
        max(
            SIZE_EXPORT_WIDTH_BY_HEADER.get(header, DEFAULT_WIDTH_BY_HEADER.get(header, SIZE_EXPORT_MIN_WIDTH)),
            _display_width(header) + 2,
        )
        for header in export_headers
    ]
    for index, width in enumerate(column_widths, start=1):
        ws.column_dimensions[get_column_letter(index)].width = max(SIZE_EXPORT_MIN_WIDTH, min(width, SIZE_EXPORT_MAX_WIDTH))
    ws.freeze_panes = "A2"
    ws.append(_write_only_header_cells(ws, export_headers))

    with repository.engine.connect() as connection:
        profiles = _load_product_profile_rows(connection, selected_codes) if brand in PRODUCT_ARCHIVE_TABLES else []
        size_group_items = _load_size_group_items(connection, source_items)
        resolved_color_codes = _resolve_size_export_color_codes(connection, source_items)
        size_group_profiles, source_codes_with_size_groups = _size_export_profiles_from_size_groups(
            source_items,
            size_group_items,
            resolved_color_codes=resolved_color_codes,
        )
        profiles = [
            profile
            for profile in profiles
            if not {
                _cell_text(profile.get("product_code")),
                _cell_text(profile.get("style_code")),
            } & source_codes_with_size_groups
        ]
        source_items_without_size_groups = [
            item
            for item in source_items
            if not {
                _cell_text(item.get("sku")),
                _cell_text(item.get("original_sku")),
            } & source_codes_with_size_groups
        ]
        fallback_profiles = _size_export_fallback_profiles(source_items_without_size_groups, profiles)
        export_profiles = [*size_group_profiles, *profiles, *fallback_profiles]

        profile_style_codes = {
            code
            for profile in export_profiles
            for code in (_cell_text(profile.get("style_code")),)
            if code
        }
        lookup_codes = set(profile_style_codes)
        lookup_codes.update(selected_codes)
        loaded_archive_rows = _load_product_archive_rows(repository, connection, brand, lookup_codes)
        if include_cost:
            _backfill_product_export_costs(repository, brand, list(loaded_archive_rows.values()))
        archive_rows = dict(loaded_archive_rows)

    row_count = 1
    style_contexts: dict[tuple[str, str], dict[str, str]] = {}
    for profile in export_profiles:
        raw_payload = _dict_or_empty(profile.get("raw_payload"))
        product_code = _cell_text(profile.get("product_code"))
        style_code = _cell_text(profile.get("style_code"))
        color_name = _cell_text(profile.get("color_name"))
        size_barcode = _cell_text(profile.get("size_barcode"))
        profile_archive_sku = _cell_text(profile.get("_archive_sku"))
        context_key = (profile_archive_sku, style_code or product_code)
        context = style_contexts.get(context_key)
        if context is None:
            context = _size_export_style_context(
                style_code, product_code, archive_rows, archive_sku=profile_archive_sku,
            )
            style_contexts[context_key] = context

        archive_sku = _first_text(profile_archive_sku, context["sku"])
        product_name = _size_export_product_name(archive_sku, color_name, product_code)
        category = _first_text(context["category"], "男鞋" if brand == "cbanner_mens" else None, raw_payload.get("分类"))
        logo = _first_text(context["logo"], raw_payload.get("LOGO"), raw_payload.get("品牌"))
        export_brand = (
            brand_label
            if brand not in PRODUCT_ARCHIVE_TABLES
            else _first_text(raw_payload.get("品牌"), context["brand"], brand_label)
        )
        cost = _first_text(context["cost"], raw_payload.get("成本价"), raw_payload.get("成本"))
        if brand == "ni" and include_cost:
            archive = archive_rows.get(archive_sku) or archive_rows.get(product_code) or archive_rows.get(style_code) or {}
            gender_costs = _dict_or_empty(archive.get("extra_fields")).get(GENDER_COSTS_FIELD)
            if isinstance(gender_costs, dict):
                size_name = _first_text(profile.get("size_name"), size_barcode)
                cost = _cell_text(price_for_sizes(gender_costs, {size_name: 1}))
        row = [
            _first_text(context["supplier_name"], raw_payload.get("供应商名"), raw_payload.get("供应商")),
            product_code,
            archive_sku,
            product_name,
            color_name,
            size_barcode,
            _first_text(context["upper_material"], raw_payload.get("鞋面材质")),
            _first_text(context["product_item_name"], raw_payload.get("品名")),
            _first_text(context["execution_standard"], raw_payload.get("执行标准")),
            _first_text(raw_payload.get("产品型号"), context["product_model"]),
            _first_text(context["lining_material"], raw_payload.get("内里材质")),
            _first_text(context["outsole_material"], raw_payload.get("大底材质")),
            _first_text(context["insole_material"], raw_payload.get("鞋垫材质")),
            _first_text(context["original_sku"], raw_payload.get("原始货号")),
            _first_text(raw_payload.get("供应商商品款号"), context["factory_code"]),
            export_brand,
            f"{color_name};{size_barcode}" if color_name or size_barcode else "",
            category,
            cost,
            logo,
            context["international_code"],
        ]
        if not include_cost:
            row.pop(SIZE_EXPORT_HEADERS.index("成本价"))
        if has_womens_product_style_fields(brand):
            row.extend(
                _first_text(context[column], raw_payload.get(_export_label(column, brand)))
                for column in SIZE_EXPORT_CBANNER_WOMENS_EXTRA_COLUMNS
            )
        row = [_excel_cell_value(value) for value in row]
        ws.append(row)
        row_count += 1

    ws.auto_filter.ref = f"A1:{get_column_letter(len(export_headers))}{row_count}"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    export_label = (
        f"{brand_label}"
        f"{_activity_export_label(activity_date_start, activity_date_end) if activity_date_start else ''}"
        "带尺码"
    )
    raw_filename = f"{export_label}商品档案.xlsx"
    write_operation_log(
        request,
        module="product",
        action="export",
        entity_type="product_export",
        entity_label=export_label,
        summary=f"导出商品信息档案带尺码：{export_label}，{len(export_profiles)} 条",
        after_data={
            "brand": brand,
            "brand_label": brand_label,
            "mode": SIZE_EXPORT_MODE,
            "ids": None if activity_date_start else ids,
            "activity_date_start": activity_date_start.isoformat() if activity_date_start else None,
            "activity_date_end": activity_date_end.isoformat() if activity_date_end else None,
            "query": query or None,
            "sku_prefix": sku_prefix or None,
            "exported_rows": len(export_profiles),
            "size_profile_rows": len(size_group_profiles),
            "fallback_rows": len(fallback_profiles),
            "filename": raw_filename,
        },
    )
    return _excel_streaming_response(buf, raw_filename)


def _validate_product_price_export_access(request: Request, mode: str | None) -> None:
    require_feature(request, "/products", "price_export" if mode == PRICE_EXPORT_MODE else "export")
    if mode == PRICE_EXPORT_MODE and not request_can_view_product_cost(request):
        raise HTTPException(status_code=403, detail="无权查看商品成本，不能导出物价")


def _export_product_prices(
    request: Request,
    repository,
    brand: str,
    ids: str | None,
    *,
    selected_by_brand: dict[str, set[int]] | None = None,
    activity_date_start: date_type | None = None,
    activity_date_end: date_type | None = None,
    year: str | None = None,
    query: str | None = None,
    sku_prefix: str | None = None,
    season: str | None = None,
    product_name: str | None = None,
    supplier_name: str | None = None,
) -> StreamingResponse:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "物价"
    price_headers = list(PRICE_EXPORT_HEADERS)
    size_price_labels = [label for _, label in NI_COST_FIELDS.values()]
    if brand == "ni":
        price_headers[3:4] = size_price_labels
    elif brand == "all":
        price_headers.extend(size_price_labels)
    price_headers.append("备注")
    worksheet.append(price_headers)
    brands = repository.product_archive_brands() if brand == "all" else [brand]
    selected_ids = _parse_id_list(ids) if brand != "all" and not activity_date_start else []
    exported_rows = 0
    for archive_brand, table, conditions in _export_brand_scopes(repository, brands, selected_by_brand):
        conditions.extend(_product_attribute_conditions(table, season=season, product_name=product_name, supplier_name=supplier_name))
        if selected_ids:
            conditions.append(table.c.id.in_(selected_ids))
        else:
            for condition in (
                _year_export_condition(table, year) if year else None,
                _product_search_condition(table, query),
                _product_prefix_condition(table, sku_prefix),
            ):
                if condition is not None:
                    conditions.append(condition)
        if activity_date_start:
            conditions.append(_activity_date_export_condition(table, activity_date_start, activity_date_end))
        statement = select(
            table.c.sku,
            table.c.color,
            table.c.supplier_name,
            table.c.cost,
            table.c.factory_sku,
            table.c.remark,
            *([table.c.extra_fields] if archive_brand == "ni" else []),
        ).where(*conditions).order_by(desc(table.c.id))
        with repository.engine.connect() as connection:
            for item in connection.execute(statement).mappings():
                sku = _cell_text(item.get("sku"))
                color = _cell_text(item.get("color"))
                size_prices = list(ni_cost_values(item).values()) if archive_brand == "ni" else [None, None]
                row = [
                    _excel_cell_value(sku),
                    _excel_cell_value(f"{sku}{color}"),
                    _excel_cell_value(item.get("supplier_name")),
                    item.get("cost"),
                    _excel_cell_value(item.get("factory_sku")),
                ]
                if brand == "ni":
                    row[3:4] = size_prices
                elif brand == "all":
                    if archive_brand == "ni":
                        row[3] = None
                    row.extend(size_prices)
                remark = _excel_cell_value(item.get("remark"))
                worksheet.append([*row, remark])
                if isinstance(remark, str):
                    worksheet.cell(row=worksheet.max_row, column=len(price_headers)).data_type = "s"
                exported_rows += 1
    style_excel_worksheet(
        worksheet,
        text_headers={"货号", "商品全名", "主供应商", "工厂货号", "备注"},
        numeric_headers={"预设售价", *size_price_labels},
        width_by_header={"主供应商": 26, "预设售价": 14, "备注": 24},
    )
    buffer = io.BytesIO()
    workbook.save(buffer)
    workbook.close()
    buffer.seek(0)
    brand_label = _product_export_brand_labels(repository).get(brand, brand)
    filename = f"{brand_label}物价.xlsx"
    write_operation_log(
        request,
        module="product",
        action="export",
        entity_type="product_export",
        entity_label=f"{brand_label}物价",
        summary=f"导出商品物价：{brand_label}，{exported_rows} 条",
        after_data={
            "brand": brand,
            "mode": PRICE_EXPORT_MODE,
            "ids": selected_ids or None,
            "selected_count": sum(map(len, selected_by_brand.values())) if selected_by_brand is not None else None,
            "year": year,
            "query": query,
            "sku_prefix": sku_prefix,
            "activity_date_start": activity_date_start.isoformat() if activity_date_start else None,
            "activity_date_end": activity_date_end.isoformat() if activity_date_end else None,
            "exported_rows": exported_rows,
            "filename": filename,
        },
    )
    return _excel_streaming_response(buffer, filename)


@router.post("/products/selection/export")
def export_overview_selection(
    request: Request,
    selection: OverviewExportSelection,
    brand: Literal["all"] = Query(...),
    mode: Literal["price"] | None = Query(None),
):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    _validate_product_price_export_access(request, mode)
    selected = selection.selected_by_brand
    if not selected.keys() <= set(repository.product_archive_brands()):
        raise HTTPException(status_code=400, detail="勾选的商品包含无效品牌，请刷新后重新选择")
    if mode == PRICE_EXPORT_MODE:
        return _export_product_prices(request, repository, brand, None, selected_by_brand=selected)
    return _export_all_products(request, repository, selected_by_brand=selected)


@router.get("/export")
def export_products(
    request: Request,
    brand: str = Query(...),
    ids: str | None = Query(None),
    mode: str | None = Query(None),
    activity_date: date_type | None = Query(None),
    activity_date_start: date_type | None = Query(None),
    activity_date_end: date_type | None = Query(None),
    year: str | None = Query(None),
    query: str | None = Query(None),
    sku_prefix: str | None = Query(None),
    season: str | None = Query(None),
    product_name: str | None = Query(None),
    supplier_name: str | None = Query(None),
    today_only: bool = Query(False),
):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    _validate_product_export_request(repository, brand, mode)
    _validate_product_price_export_access(request, mode)
    if request.method == "HEAD":
        return Response(status_code=200)

    export_date_start, export_date_end = _resolve_activity_export_range(
        activity_date=activity_date,
        activity_date_start=activity_date_start,
        activity_date_end=activity_date_end,
        today_only=today_only,
    )
    if brand == "all" and ids is not None and not export_date_start:
        raise HTTPException(status_code=400, detail="总览导出选中商品需要同时指定品牌和商品 ID")
    export_year = year.strip() if year and not export_date_start else None
    export_query = query.strip() if query and not export_date_start else None
    export_sku_prefix = sku_prefix.strip() if sku_prefix and not export_date_start else None
    export_attributes = {
        "season": season.strip() if isinstance(season, str) and not export_date_start else None,
        "product_name": product_name.strip() if isinstance(product_name, str) and not export_date_start else None,
        "supplier_name": supplier_name.strip() if isinstance(supplier_name, str) and not export_date_start else None,
    }

    if mode == PRICE_EXPORT_MODE:
        return _export_product_prices(
            request,
            repository,
            brand,
            ids,
            activity_date_start=export_date_start,
            activity_date_end=export_date_end,
            year=export_year,
            query=export_query,
            sku_prefix=export_sku_prefix,
            **export_attributes,
        )

    if mode == SIZE_EXPORT_MODE:
        return _export_products_with_sizes(
            request,
            repository,
            brand,
            ids,
            activity_date_start=export_date_start,
            activity_date_end=export_date_end,
            year=export_year,
            query=export_query,
            sku_prefix=export_sku_prefix,
            **export_attributes,
        )

    if brand == "all":
        return _export_all_products(
            request,
            repository,
            activity_date_start=export_date_start,
            activity_date_end=export_date_end,
            year=export_year,
            query=export_query,
            sku_prefix=export_sku_prefix,
            **export_attributes,
        )

    if export_date_start:
        table = repository._table_for_brand(brand)
        with repository.engine.connect() as connection:
            items = [
                dict(row)
                for row in connection.execute(
                    select(table)
                    .where(*_active_product_export_conditions(table))
                    .where(_activity_date_export_condition(table, export_date_start, export_date_end))
                    .order_by(desc(table.c.id))
                ).mappings()
            ]
        if request_can_view_product_cost(request):
            _backfill_product_export_costs(repository, brand, items)
    elif ids:
        id_list = [int(i.strip()) for i in ids.split(",") if i.strip()]
        items = repository.get_products_by_ids(brand, id_list)
    else:
        table = repository.list_products(brand, query=export_query, sku_prefix=export_sku_prefix, page=1, page_size=1_000_000, year=export_year, **export_attributes)
        items = table["items"]

    wb = Workbook()
    ws = wb.active
    brand_label = _product_export_brand_labels(repository).get(brand, brand)
    ws.title = _product_export_sheet_title(brand_label)

    include_cost = request_can_view_product_cost(request)
    export_columns = _export_columns_for_brand(brand, include_cost=include_cost)
    headers = [_export_label(column, brand) for column in export_columns]
    ws.append(headers)

    for item in items:
        if brand == "ni" and include_cost:
            item = {**item, **ni_cost_values(item)}
        row = [_excel_cell_value(item.get(column)) for column in export_columns]
        ws.append(row)

    style_excel_worksheet(ws)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    export_label = (
        f"{brand_label}"
        f"{_activity_export_label(export_date_start, export_date_end) if export_date_start else ''}"
    )
    raw_filename = f"{export_label}.xlsx"
    write_operation_log(
        request,
        module="product",
        action="export",
        entity_type="product_export",
        entity_label=export_label,
        summary=f"导出商品信息档案：{export_label}，{len(items)} 条",
        after_data={
            "brand": brand,
            "brand_label": brand_label,
            "ids": None if export_date_start else ids,
            "activity_date_start": export_date_start.isoformat() if export_date_start else None,
            "activity_date_end": export_date_end.isoformat() if export_date_end else None,
            "query": export_query,
            "sku_prefix": export_sku_prefix,
            "exported_rows": len(items),
            "filename": raw_filename,
        },
    )
    return _excel_streaming_response(buf, raw_filename)


@router.head("/export")
def check_export_products(
    request: Request,
    brand: str = Query(...),
    mode: str | None = Query(None),
    activity_date: date_type | None = Query(None),
    activity_date_start: date_type | None = Query(None),
    activity_date_end: date_type | None = Query(None),
    today_only: bool = Query(False),
):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    _validate_product_export_request(repository, brand, mode)
    _validate_product_price_export_access(request, mode)
    _resolve_activity_export_range(
        activity_date=activity_date,
        activity_date_start=activity_date_start,
        activity_date_end=activity_date_end,
        today_only=today_only,
    )
    return Response(status_code=200)


@router.get("/import/template")
def download_product_import_template(
    request: Request,
):
    filename = "商品信息档案通用导入模板.xlsx"
    buffer = _build_product_import_template()
    write_operation_log(
        request,
        module="product",
        action="export",
        entity_type="product_import_template",
        entity_label="通用导入模板",
        summary="下载商品信息档案通用导入模板",
        after_data={"filename": filename},
    )
    return _excel_streaming_response(buffer, filename)


def _finish_product_import(
    request: Request,
    *,
    brand: str,
    filename: str | None,
    created: int,
    updated: int,
    imported_skus: list[str],
    created_items: list[dict[str, object]],
    updated_items: list[dict[str, object]],
    supplier_corrections: int,
    purchase_order_sync: dict[str, object],
) -> None:
    try:
        write_operation_log(
            request,
            module="product",
            action="import",
            entity_type="product_import",
            entity_label=filename or "商品档案导入",
            summary=(
                f"导入商品档案：新增 {created} 条，更新 {updated} 条"
                + (f"，其中供应商变更 {supplier_corrections} 条" if supplier_corrections else "")
                + (
                    f"；同步更新 {purchase_order_sync['details']} 条历史采购单明细"
                    f"（{purchase_order_sync['documents']} 张采购单）"
                    if purchase_order_sync["details"]
                    else ""
                )
            ),
            after_data={
                "brand": brand,
                "filename": filename,
                "created": created,
                "updated": updated,
                "skus": imported_skus[:500],
                "sku_count": len(imported_skus),
                "created_items": created_items[:500],
                "created_item_count": len(created_items),
                "updated_items": updated_items[:500],
                "updated_item_count": len(updated_items),
                "supplier_corrections": supplier_corrections,
                "purchase_order_sync": purchase_order_sync,
            },
        )
    except Exception:
        logger.exception("Failed to write product import operation log")


def _product_import_code(value: object) -> str:
    if value is None:
        return ""
    return str(int(value)) if isinstance(value, float) and value.is_integer() else str(value).strip()


def _load_import_auxiliary_options(repository, scope: str) -> defaultdict[str, set[object]]:
    table = PRODUCT_AUXILIARY_ATTRIBUTE_TABLE
    fields = PRODUCT_AUXILIARY_ATTRIBUTE_FIELDS
    options: defaultdict[str, set[object]] = defaultdict(set)
    with repository.engine.connect() as connection:
        rows = connection.execute(
            select(table.c.attribute_type, table.c.attribute_name)
            .where(table.c.brand_scope == scope, table.c.attribute_type.in_(tuple(fields)))
        )
        for attribute_type, name in rows:
            field = fields[attribute_type]
            options[field].add(normalize_admin_field(field, name))
    return options


def _product_import_date_error(field: str, value: object) -> str | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    text = str(value).strip()
    label = EXPORT_LABELS[field]
    # The legacy normalizer extracts dates from arbitrary text. Check the entire cell first.
    if not PRODUCT_IMPORT_DATE_PATTERN.fullmatch(text):
        return f"{label}“{text}”日期格式不正确"
    try:
        date_type.fromisoformat(str(normalize_admin_field(field, value)))
    except ValueError:
        return f"{label}“{text}”不是有效日期，请核对年月日"
    return None


def _import_supplier_names_query(brand: str):
    # The Eblan archive shares both supplier groups, just like the product editor.
    brands = (brand, EBLAN_WOMENS_SUPPLIER_BRAND) if brand == EBLAN_BRAND else (brand,)
    return select(SUPPLIER_TABLE.c.name).where(SUPPLIER_TABLE.c.brand.in_(brands))


def _validate_product_import_rows(
    repository, iterator, headers: list[str], aliases: dict[str, str], *, brand: str, sheet_name: str,
) -> set[str]:
    """Validate cells before any writes and return the supplier names used in the file."""
    required_fields = [("color", "颜色")]
    if brand != "ns":
        required_fields.append(("color_code", "颜色代码"))
    auxiliary_fields = PRODUCT_AUXILIARY_ATTRIBUTE_FIELDS
    scope = product_auxiliary_attribute_scope(brand)
    scope_label = AUXILIARY_ATTRIBUTE_SCOPE_LABELS[scope]
    fields_to_validate = {"sku", "original_sku", "color", "color_code", "supplier_name", *auxiliary_fields.values()}
    relevant_headers = {header: aliases[header] for header in headers if aliases.get(header) in fields_to_validate}
    date_columns = [
        (index, aliases[header]) for index, header in enumerate(headers)
        if aliases.get(header) in PRODUCT_IMPORT_DATE_FIELDS
    ]
    allowed_values = None
    supplier_names = None
    used_suppliers: set[str] = set()
    has_supplier_errors = False
    has_auxiliary_errors = False
    has_date_errors = False
    errors = []
    for row_number, row in enumerate(iterator, start=2):
        uploaded_cells = {header: value for header, value in zip(headers, row) if header in relevant_headers}
        fields = {
            relevant_headers[header]: value for header, value in uploaded_cells.items()
        }
        sku = _product_import_code(fields.get("sku"))
        original_sku = _product_import_code(fields.get("original_sku"))
        if (not sku and not original_sku) or is_excluded_sku(sku or original_sku, original_sku):
            continue
        missing = [
            label for field, label in required_fields
            if normalize_admin_field(field, fields.get(field)) is None
        ]
        reasons = [f"{'、'.join(missing)}不能为空"] if missing else []
        supplier = str(normalize_admin_field("supplier_name", fields.get("supplier_name")) or "")
        if supplier:
            if supplier_names is None:
                with repository.engine.connect() as connection:
                    supplier_names = set(connection.scalars(_import_supplier_names_query(brand)))
            if supplier not in supplier_names:
                has_supplier_errors = True
                reasons.append(f"当前品牌的供应商管理中不存在“{supplier}”，请填写供应商全名")
            else:
                used_suppliers.add(supplier)
        for index, field in date_columns:
            if index < len(row) and (reason := _product_import_date_error(field, row[index])):
                has_date_errors = True
                reasons.append(reason)
        unknown = []
        for label, field in auxiliary_fields.items():
            raw_value = fields.get(field)
            value = normalize_admin_field(field, raw_value)
            if value is None:
                continue
            if allowed_values is None:
                allowed_values = _load_import_auxiliary_options(repository, scope)
            if value not in allowed_values[field]:
                unknown.append(f"{label}“{str(raw_value).strip()}”")
        if unknown:
            has_auxiliary_errors = True
            reasons.append(f"辅助属性管理（{scope_label}）中不存在：{'、'.join(unknown)}")
        if reasons:
            errors.append({
                "row_number": row_number, "product_code": sku or original_sku, "brand": brand,
                "summary": sheet_name, "reason": "；".join(reasons),
            })
    if not errors:
        return used_suppliers
    if has_date_errors:
        message = (
            f"发现 {len(errors)} 行商品资料有误，本次未导入任何数据。"
            f"首单时间和上市时间可留空，填写时请使用有效日期，例如 {PRODUCT_IMPORT_DATE_EXAMPLES}。"
        )
    elif has_supplier_errors:
        message = f"发现 {len(errors)} 行商品资料有误，本次未导入任何数据。请按清单修正，供应商名须与当前品牌的供应商管理完全一致。"
    elif has_auxiliary_errors:
        message = f"发现 {len(errors)} 行商品资料有误，请按清单修正 Excel 或维护缺少的辅助属性后重新导入；本次未导入任何数据。"
    else:
        required_colors = "颜色" if brand == "ns" else "颜色或颜色代码"
        message = f"发现 {len(errors)} 行商品的{required_colors}为空，请补齐后重新导入；本次未导入任何数据。"
    raise_product_import_errors(errors, message=message)


@router.post("/import")
async def import_products(
    request: Request,
    background_tasks: BackgroundTasks,
    brand: str = Query(...),
    file: UploadFile = None,
):
    require_brand(request, "/products", brand)
    # Keep workbook parsing, network image discovery and the transaction off the event loop.
    return await run_in_threadpool(_import_products, request, background_tasks, brand, file)


def _import_products(
    request: Request, background_tasks: BackgroundTasks, brand: str, file: UploadFile | None,
):
    repository = request.app.state.repository
    if not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail="无效品牌")
    if file is None:
        raise HTTPException(status_code=400, detail="No file uploaded")

    try:
        wb = load_workbook(file.file, data_only=True, read_only=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid Excel file")

    ws = wb.active
    iterator = ws.iter_rows(values_only=True)
    header_row = next(iterator, None)
    if header_row is None:
        wb.close()
        raise HTTPException(status_code=400, detail="Empty file")

    from transform.rows import normalize_header

    headers = [normalize_header(h) for h in header_row]

    reverse_aliases = {}
    for cn_label, en_field in CN_TO_FIELD.items():
        reverse_aliases[cn_label] = en_field
        reverse_aliases[en_field] = en_field

    try:
        used_suppliers = _validate_product_import_rows(
            repository, iterator, headers, reverse_aliases, brand=brand, sheet_name=ws.title,
        )
    except Exception:
        wb.close()
        raise
    # A fresh read-only iterator avoids buffering the entire workbook in memory.
    iterator = ws.iter_rows(min_row=2, values_only=True)

    image_matcher = get_image_matcher(request, brand)
    created = 0
    updated = 0
    imported_skus: list[str] = []
    imported_product_ids: list[int] = []
    created_items: list[dict[str, object]] = []
    updated_items: list[dict[str, object]] = []
    updated_product_identity_ids: set[int] = set()

    def import_log_item(item: dict[str, object], fallback_sku: str, *, before=None, size_prices=False) -> dict[str, object]:
        result = {
            "sku": str(item.get("sku") or fallback_sku).strip(),
            "original_sku": str(item.get("original_sku") or "").strip(),
            "product_name": str(item.get("product_name") or "").strip(),
        }
        if before and item.get("supplier_name") and item["supplier_name"] != before.get("supplier_name"):
            result["supplier_name"] = {"before": before.get("supplier_name"), "after": item["supplier_name"]}
        if size_prices:
            old_prices = ni_cost_values(before) if before else {}
            for field, price in ni_cost_values(item).items():
                result[field] = {"before": old_prices.get(field), "after": price}
        return result

    include_cost = request_can_view_product_cost(request)
    with closing(wb), repository.engine.begin() as connection:
        if used_suppliers:
            # Only lock referenced suppliers so a concurrent rename cannot invalidate the import.
            referenced = _import_supplier_names_query(brand).where(SUPPLIER_TABLE.c.name.in_(used_suppliers))
            if set(connection.scalars(referenced.with_for_update(read=True))) != used_suppliers:
                raise HTTPException(status_code=409, detail="供应商已变更，请核对后重新导入")
        for row_number, row in enumerate(iterator, start=2):
            try:
                row_dict = {}
                for idx, cell_value in enumerate(row):
                    if idx < len(headers) and headers[idx]:
                        row_dict[headers[idx]] = cell_value

                payload = {}
                extra_fields = {}
                known_fields = set(CN_TO_FIELD.values()) | set(CN_TO_FIELD.keys())
                for key, value in row_dict.items():
                    field = reverse_aliases.get(key)
                    if field:
                        if field != PRODUCT_MARKET_PRICE_FIELD.name:
                            payload[field] = value
                    elif key and key not in known_fields:
                        if key in EXCLUDED_EXTRA_FIELD_KEYS:
                            continue
                        if key == GENDER_COSTS_FIELD:
                            continue
                        normalized = normalize_admin_field(key, value)
                        if normalized is not None and str(normalized).strip():
                            extra_fields[key] = normalized

                if not has_womens_product_style_fields(brand):
                    payload.pop("rear_heel_height", None)

                raw_sku = payload.get("sku")
                if raw_sku is not None:
                    payload["sku"] = _product_import_code(raw_sku)
                has_explicit_sku = bool(str(payload.get("sku") or "").strip())

                raw_orig = payload.get("original_sku")
                if raw_orig is not None:
                    payload["original_sku"] = _product_import_code(raw_orig)

                if not payload.get("original_sku") and not payload.get("sku"):
                    continue
                if payload.get("original_sku") and not payload.get("sku"):
                    payload["sku"] = payload["original_sku"]
                if is_excluded_sku(payload.get("sku"), payload.get("original_sku")):
                    continue
                if has_product_market_price(brand):
                    for key, value in row_dict.items():
                        if reverse_aliases.get(key) != PRODUCT_MARKET_PRICE_FIELD.name:
                            continue
                        try:
                            market_price = normalize_market_price(value)
                        except ValueError as error:
                            raise HTTPException(status_code=400, detail=str(error)) from error
                        if market_price is not None:
                            payload[PRODUCT_MARKET_PRICE_FIELD.name] = market_price
                size_prices = {}
                for field, (_, label) in NI_COST_FIELDS.items():
                    value = payload.pop(field, None)
                    if value is None or value == "" or brand != "ni":
                        continue
                    price = normalize_archive_price(value, label=label, positive=True)
                    if price is not None:
                        if not include_cost:
                            raise HTTPException(status_code=403, detail="没有维护工厂出货价的权限")
                        size_prices[field] = price
                if size_prices and str(payload.get("cost") or "").strip():
                    raise HTTPException(status_code=400, detail="填写男女码出货价时，请将工厂出货价留空")
                if extra_fields:
                    payload["extra_fields"] = extra_fields

                sku_val = str(payload.get("sku", "") or "").strip()
                original_sku_val = str(payload.get("original_sku", "") or "").strip()
                existing = repository.find_by_sku(
                    brand,
                    sku_val,
                    connection=connection,
                    include_deleted=True,
                    for_update=True,
                ) if sku_val else None
                if existing is None and original_sku_val and not has_explicit_sku:
                    existing = repository.find_by_original_sku(
                        brand,
                        original_sku_val,
                        connection=connection,
                        include_deleted=True,
                        for_update=True,
                    )
                    # The actual SKU determines the KT rule, even when Excel only has the original SKU.
                    if existing and existing.get("sku"):
                        payload["sku"] = existing["sku"]
                apply_product_defaults(brand, payload, force_barcode_rule=True)
                barcode_build_rule = normalize_admin_field("barcode_build_rule", payload.get("barcode_build_rule"))
                if barcode_build_rule is None or not str(barcode_build_rule).strip():
                    display_sku = sku_val or original_sku_val or "未填写货号"
                    raise HTTPException(
                        status_code=400,
                        detail=f"第 {row_number} 行导入失败：货号 {display_sku} 未填写条码构成逻辑",
                    )
                if sku_val:
                    imported_skus.append(sku_val)

                incoming_supplier = normalize_admin_field(
                    "supplier_name",
                    payload.get("supplier_name"),
                )
                if incoming_supplier and incoming_supplier not in used_suppliers:
                    raise HTTPException(status_code=400, detail=f"货号 {sku_val} 的供应商“{incoming_supplier}”未通过校验")

                import_fields = {}
                for key, value in payload.items():
                    if key in ("sku", "extra_fields"):
                        continue
                    normalized = normalize_admin_field(key, value)
                    if normalized is not None and str(normalized).strip():
                        import_fields[key] = normalized
                if (
                    brand == "smiley"
                    and existing is not None
                    and not str(row_dict.get("color_code") or row_dict.get("颜色代码") or "").strip()
                ):
                    import_fields.pop("color_code", None)

                if image_matcher and not import_fields.get("image_path"):
                    found_path = image_matcher.find(original_sku_val) if original_sku_val else None
                    if not found_path and sku_val:
                        found_path = image_matcher.find(sku_val)
                    if found_path:
                        import_fields["image_path"] = found_path

                if existing is not None:
                    if (
                        brand == "ni" and "cost" in import_fields and import_fields["cost"] != existing.get("cost")
                        and GENDER_COSTS_FIELD in (existing.get("extra_fields") or {})
                    ):
                        raise HTTPException(status_code=400, detail="该 NI 商品已分价，请分别填写女码和男码出货价")
                    merged = {key: value for key, value in existing.items() if value is not None}
                    merged.update(import_fields)
                    existing_extra = filter_extra_fields(existing.get("extra_fields")) or {}
                    new_extra = filter_extra_fields(payload.get("extra_fields")) or {}
                    if existing_extra or new_extra:
                        merged["extra_fields"] = {**existing_extra, **new_extra}
                    record = build_admin_record(brand, merged, existing_metadata={
                        "source_workbook": existing["source_workbook"],
                        "source_sheet": existing["source_sheet"],
                        "source_row_number": existing["source_row_number"],
                    })
                    store_ni_cost_values(record, size_prices, existing=existing)
                    _validate_import_size_group(repository, record.get("size_range"))
                    saved_item = repository.update_product(
                        brand,
                        existing["id"],
                        record,
                        connection=connection,
                        restore_deleted=existing.get("deleted_at") is not None,
                    )
                    if saved_item is not None:
                        product_identity_id = repository.product_identity_id(
                            brand,
                            int(existing["id"]),
                            connection=connection,
                        )
                        product_fields_changed = product_sync_fields_changed(
                            existing, saved_item, PURCHASE_PRODUCT_SYNC_FIELDS,
                        )
                        if product_fields_changed and product_identity_id is not None:
                            updated_product_identity_ids.add(product_identity_id)
                    if saved_item is not None:
                        imported_product_ids.append(int(saved_item["id"]))
                    updated_items.append(import_log_item(
                        saved_item or existing, sku_val or original_sku_val, before=existing, size_prices=bool(size_prices),
                    ))
                    updated += 1
                else:
                    record = build_admin_record(brand, payload)
                    store_ni_cost_values(record, size_prices)
                    _validate_import_size_group(repository, record.get("size_range"))
                    saved_item = repository.create_product(brand, record, connection=connection)
                    imported_product_ids.append(int(saved_item["id"]))
                    created_items.append(import_log_item(saved_item, sku_val or original_sku_val, size_prices=bool(size_prices)))
                    created += 1
            except HTTPException as error:
                row_prefix = f"第 {row_number} 行导入失败："
                detail = str(error.detail)
                raise HTTPException(
                    status_code=error.status_code,
                    detail=detail if detail.startswith(row_prefix) else f"{row_prefix}{detail}",
                ) from error
            except IntegrityError as error:
                logger.exception("Product import constraint violation at row %s", row_number)
                display_sku = str(payload.get("sku") or payload.get("original_sku") or "未填写货号").strip()
                raise HTTPException(
                    status_code=400,
                    detail=f"第 {row_number} 行导入失败：货号 {display_sku} 已存在或与现有商品冲突",
                ) from error
            except SQLAlchemyError as error:
                logger.exception("Product import database error at row %s", row_number)
                raise HTTPException(
                    status_code=400,
                    detail=f"第 {row_number} 行导入失败：数据库写入失败，请检查该行字段后重试",
                ) from error
            except Exception as error:
                raise HTTPException(status_code=400, detail=f"第 {row_number} 行导入失败：{error}") from error

        repository.mark_products_imported(brand, imported_product_ids, connection=connection)

        purchase_order_sync_details = 0
        purchase_order_sync_document_ids: set[int] = set()
        for product_identity_id in updated_product_identity_ids:
            sync_result = request.app.state.inventory_repository.purchase_order_product_identity_scope(
                connection,
                product_identity_id,
            )
            purchase_order_sync_details += int(sync_result["details"])
            purchase_order_sync_document_ids.update(sync_result["document_ids"])

    purchase_order_sync = {
        "details": purchase_order_sync_details,
        "documents": len(purchase_order_sync_document_ids),
        "document_ids": sorted(purchase_order_sync_document_ids),
    }

    # Invalidate derived lists before the client receives success and reloads.
    try:
        clear_fine_table_cache()
        clear_product_goods_cache()
    except Exception:
        logger.exception("Failed to clear product caches after import")

    supplier_corrections = sum("supplier_name" in item for item in updated_items)
    background_tasks.add_task(
        _finish_product_import,
        request,
        brand=brand,
        filename=file.filename,
        created=created,
        updated=updated,
        imported_skus=imported_skus,
        created_items=created_items,
        updated_items=updated_items,
        supplier_corrections=supplier_corrections,
        purchase_order_sync=purchase_order_sync,
    )
    return {
        "created": created,
        "updated": updated,
        "skus": imported_skus,
        "supplier_corrections": supplier_corrections,
        "purchase_order_sync": purchase_order_sync,
        "message": (
            f"导入完成：新增 {created} 条，更新 {updated} 条"
            + (f"，其中供应商变更 {supplier_corrections} 条" if supplier_corrections else "")
            + (
                f"，同步 {purchase_order_sync_details} 条历史采购单明细"
                if purchase_order_sync_details
                else ""
            )
        ),
    }
