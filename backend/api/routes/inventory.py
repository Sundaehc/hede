from __future__ import annotations

import io
import json
import logging
import re
import urllib.parse
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Iterator, Mapping
from concurrent.futures import CancelledError
from decimal import Decimal, InvalidOperation
from datetime import date, datetime, timedelta
from math import isfinite
from pathlib import Path
from tempfile import SpooledTemporaryFile
from time import perf_counter
from typing import Annotated, Literal
from uuid import UUID, uuid4

import xlrd
from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from sqlalchemy import MetaData, desc, or_, select as sa_select
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from api.excel_export import append_export_sheets, style_excel_workbook, style_excel_worksheet
from api.counterparty_ledger_sort import LedgerSortKey, LedgerSortDirection, sort_counterparty_ledger
from api.detail_export_selection import DetailExportSelection, ensure_selection_complete
from api.detail_report_filters import purchase_detail_filters
from api.inventory_import_tasks import submit_inventory_import, task_response, task_user_id
from api.inventory_selection import (
    INVENTORY_EXPORT_DOCUMENT_LIMIT, InventoryExportRequest, InventoryExportSelection, InventorySelectionFilters,
)
from api.product_cost_access import is_product_cost_field, request_can_view_product_cost
from api.brand_access import (
    CUSTOMERS, can_view_brand, customer_ledger_names, directory_names, require_brand,
    require_customer_ledger, require_directory_brand, require_supplier_ledger_brand,
)
from api.page_access import (
    INVENTORY_DOCUMENT_PAGES, feature_access, inventory_document_page, inventory_history_action, page_access,
    require_inventory_document_access, restrict_inventory_filters,
)
from api.routes.auth import user_has_permission
from storage.inventory_import_tasks import complete_inventory_import
from storage.inventory_purchase_price_backfill import backfill_purchase_prices
from storage.inventory_log_documents import inventory_log_document, inventory_log_documents
from api.operation_log_utils import (
    ACCOUNT_SUBJECT_FIELD_LABELS,
    DETAIL_FIELD_LABELS,
    GENERAL_CUSTOMER_BRAND_FIELD_LABELS,
    GENERAL_CUSTOMER_SHOP_FIELD_LABELS,
    GENERAL_CUSTOMER_UNIT_FIELD_LABELS,
    INVENTORY_FIELD_LABELS,
    actor_from_request,
    build_changed_fields,
    detail_entity_label,
    inventory_entity_label,
    inventory_module_for_record,
    summarize_changes,
    write_operation_log,
)
from domain.color_barcode_schema import COLOR_BARCODE_TABLE
from domain.gj_brand import CBANNER_HEJIN_NAME, CBANNER_MENS_BRAND, CBANNER_WOMENS_BRAND, EBLAN_BRAND, EBLAN_WOMENS_SUPPLIER_BRAND, NI_BRAND, SMILEY_BRAND, SUPPLIER_BRANDS, YANDOU_BRAND, infer_supplier_brand_from_name
from domain.inventory_brands import inventory_brand_groups, inventory_brand_key
from domain.inventory_schema import SUPPLIER_BRAND_TABLE, SUPPLIER_TABLE
from domain.inventory_template_import import TEMPLATE_HEADERS, read_template_documents
from domain.ni_gendered_costs import GENDER_COSTS_FIELD, NI_COST_FIELDS, ni_cost_values, price_for_sizes, split_sizes_by_gender
from domain.product_defaults import BARCODE_SIZE_RULE
from domain.product_archive_identity_schema import PRODUCT_ARCHIVE_IDENTITY_TABLE, PURCHASE_PRODUCT_EXTRA_FIELD_MAPPING
from domain.product_size_code import build_product_size_code
from domain.product_import_validation import raise_product_import_errors
from domain.smiley_schema import SMILEY_FINE_TABLE
from domain.supplier_change_schema import SupplierNameExists
from domain.inventory_sources import (
    ACCOUNT_SUBJECT_CATEGORIES,
    ACCOUNTING_DOCUMENT_TYPES,
    DOCUMENT_TYPES,
    normalize_document_type,
    INVENTORY_CANONICAL_COLUMNS,
    INVENTORY_COLUMN_ALIASES,
    INVENTORY_DETAIL_ALIASES,
    INVENTORY_DETAIL_COLUMNS,
    INVENTORY_EXPORT_LABELS,
)
from domain.schema import PRODUCT_ARCHIVE_TABLES, build_product_archive_table
from domain.product_archive_naming import manual_product_table_name
from domain.size_group_schema import SIZE_GROUP_ITEMS_TABLE, SIZE_GROUPS_TABLE
from domain.sources import CBANNER_HEJIN_BRAND
from domain.vip_schema import JST_PRICE_TABLE
from storage.purchase_execution_standards import enrich_purchase_archive_fields
from storage.date_normalization import parse_date

router = APIRouter()


def _query_values(value: object) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, (list, tuple, set)):
        return [str(item) for item in value]
    return []


def _normalize_product_archive_brand(brand: object) -> str:
    normalized_brand = _cell_text(brand).lower()
    return "ni" if normalized_brand == "nike" else normalized_brand


def _product_archive_table_for_brand(connection, brand: object):
    normalized_brand = _normalize_product_archive_brand(brand)
    static_table = PRODUCT_ARCHIVE_TABLES.get(normalized_brand)
    if static_table is not None:
        return static_table

    configured_brand = connection.execute(
        sa_select(SUPPLIER_BRAND_TABLE.c.product_table_name)
        .where(SUPPLIER_BRAND_TABLE.c.code == normalized_brand)
        .where(SUPPLIER_BRAND_TABLE.c.product_archive_enabled.is_(True))
    ).scalar()
    table_name = manual_product_table_name(configured_brand)
    if table_name is None:
        return None
    return build_product_archive_table(table_name, metadata=MetaData())


def _product_archive_brand_codes(connection) -> list[str]:
    if connection is None:
        return list(PRODUCT_ARCHIVE_TABLES)
    configured_brands = [
        _cell_text(code).lower()
        for code in connection.execute(
            sa_select(SUPPLIER_BRAND_TABLE.c.code)
            .where(SUPPLIER_BRAND_TABLE.c.product_archive_enabled.is_(True))
            .order_by(SUPPLIER_BRAND_TABLE.c.sort_order, SUPPLIER_BRAND_TABLE.c.id)
        ).scalars()
        if _cell_text(code)
    ]
    return list(dict.fromkeys([*configured_brands, *PRODUCT_ARCHIVE_TABLES]))


def _ordered_ids(payload: dict) -> list[int]:
    raw_ids = payload.get("ids")
    if not isinstance(raw_ids, list) or not raw_ids:
        raise HTTPException(status_code=400, detail="请提供完整排序结果")
    try:
        ids = [int(item) for item in raw_ids]
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="排序数据格式不正确") from exc
    if len(ids) != len(set(ids)):
        raise HTTPException(status_code=400, detail="排序数据存在重复项")
    return ids


def _current_account_id(request: Request, *, required: bool = False) -> int | None:
    user = actor_from_request(request)
    if user is None:
        if required:
            raise HTTPException(status_code=401, detail="请登录后保存个人排序")
        return None
    try:
        user_id = int(user.get("id") or 0)
    except (TypeError, ValueError):
        user_id = 0
    if user_id > 0:
        return user_id
    if required:
        raise HTTPException(status_code=401, detail="当前账户无效，无法保存个人排序")
    return None


CN_TO_FIELD = {cn: en for cn, en in INVENTORY_COLUMN_ALIASES.items() if en in INVENTORY_CANONICAL_COLUMNS}
DETAIL_CN_TO_FIELD = {cn: en for cn, en in INVENTORY_DETAIL_ALIASES.items() if en in INVENTORY_DETAIL_COLUMNS}

EXCEL_EPOCH = datetime(1899, 12, 30)
PURCHASE_IMPORT_TYPES = {"进货订单", "进货单", "进货退货单", "报溢单", "报损单", "批发销售单", "批发销售退货单", "同价调拨单"}
PURCHASE_COST_DOCUMENT_TYPES = {"进货单", "进货退货单"}
WHOLESALE_DOCUMENT_TYPES = {"批发销售单", "批发销售退货单"}
TRANSFER_DOCUMENT_TYPES = {"同价调拨单"}
EU_PURCHASE_SIZE_LABELS = ("35", "36", "37", "38", "39", "40", "41", "42", "43", "44", "45", "46", "47")
MILLIMETER_PURCHASE_SIZE_LABELS = ("220", "225", "230", "235", "240", "245", "250", "255", "260", "265", "270", "275", "280", "285")
PURCHASE_EXPORT_SIZE_LABELS = (*MILLIMETER_PURCHASE_SIZE_LABELS, *EU_PURCHASE_SIZE_LABELS)
EU_SIZE_BRANDS = {"smiley", "ni", "nike"}
COLOR_CODED_EU_SIZE_BRANDS = {"ns"}
COLOR_CODED_EU_SIZE_LABELS = ("34", *EU_PURCHASE_SIZE_LABELS)
PURCHASE_SIZE_CODE_MAPS = {
    "cbanner_mens": {
        "01": "38",
        "02": "39",
        "03": "40",
        "04": "41",
        "05": "42",
        "06": "43",
        "07": "44",
    },
    "cbanner_womens": {
        "01": "35",
        "02": "36",
        "03": "37",
        "04": "38",
        "05": "39",
        "06": "40",
        "07": "41",
        "08": "42",
    },
}
PURCHASE_MILLIMETER_SIZE_MAP = {
    "220": "34",
    "225": "35",
    "230": "36",
    "235": "37",
    "240": "38",
    "245": "39",
    "250": "40",
    "255": "41",
    "260": "42",
    "265": "43",
    "270": "44",
    "275": "45",
    "280": "46",
    "285": "47",
}
PURCHASE_EU_TO_MILLIMETER_SIZE_MAP = {
    eu_size: millimeter_size
    for millimeter_size, eu_size in PURCHASE_MILLIMETER_SIZE_MAP.items()
}
PURCHASE_DETAIL_EXTRA_FIELDS = {
    "image_code": "图片",
    "factory_code": "工厂货号",
    "style_code": "款号（鞋内丝印）",
    "inner_color_code": "色号（鞋内丝印）",
    "upper_material": "鞋面材质",
    "lining_material": "内里材质",
    "outsole_material": "大底材质",
    "insole_material": "鞋垫材质",
    "shoe_box_spec": "鞋盒规格",
    "execution_standard": "执行标准",
}
PURCHASE_IMPORT_DOC_FIELD_ALIASES = {
    "supplier": {"供货单位", "供应商", "单位全名", "单位名称"},
    "summary": {"摘要", "采购单备注", "单据摘要"},
    "date": {"采购日期", "订货日期", "单据日期", "日期"},
    "delivery_date": {"协议到货日期", "交货日期", "到货日期", "要求交货日期"},
    "warehouse": {"收货仓库", "仓库", "入货仓库"},
    "handler": {"经办人", "经手人"},
    "additional_note": {"附加说明"},
}
PURCHASE_ORDER_IMPORT_REQUIRED_DOC_FIELDS = ("supplier", "summary", "date", "delivery_date", "handler")
PURCHASE_ORDER_IMPORT_FIELD_LABELS = {
    "supplier": "供应商",
    "summary": "采购单备注",
    "date": "采购日期",
    "delivery_date": "协议到货日期",
    "warehouse": "收货仓库",
    "handler": "经办人",
}
PURCHASE_ORDER_IMPORT_CODE_HEADERS = {"商品编码", "货品编码", "商品编号", "商品货号", "货号"}
PURCHASE_PRODUCTION_ORDER_EXPORT_MODE = "production_order"
PURCHASE_EXPORT_MODES = {"summary", "size_rows", PURCHASE_PRODUCTION_ORDER_EXPORT_MODE}
PURCHASE_DETAIL_VIEW_MODES = {"summary", "size_rows"}
PURCHASE_SUMMARY_EXPORT_HEADERS = [
    "单据类型",
    "货号",
    "原始货号",
    "工厂货号",
    "商品全名",
    "颜色",
    "单据编号",
    "摘要",
    "附加说明",
    "录单日期",
    "到货日期",
    "仓库全名",
    "单位编号",
    "单位全名",
    "职员全名",
    "订货数量",
    "订货金额",
    "到货数量",
    "未到货数量",
    "完成率%",
]
PURCHASE_SIZE_ROW_EXPORT_HEADERS = [
    "供应商",
    "商品编码",
    "数量",
    "采购单备注",
    "采购日期",
    "协议到货日期",
    "仓库全名",
    "商品全名",
    "颜色条码",
    "颜色名称",
    "尺码条码",
    "尺码名称",
    "条码",
    "单据类型",
    "单据编号",
    "商品备注",
    "单位全名",
    "单位编号",
    "职员全名",
    "订货金额",
    "到货数量",
    "未到货数量",
    "完成率%",
]
PURCHASE_PRODUCTION_FIXED_HEADERS = [
    "商品编号",
    "图片",
    "工厂货号",
    "款号\n（鞋内丝印）",
    "色号\n（鞋内丝印）",
    "颜色名称",
    "鞋面材质",
    "内里材质",
    "大底材质",
    "鞋垫材质",
    "鞋盒规格",
]
PURCHASE_PRODUCTION_TAIL_HEADERS = [
    "数量",
    "单价",
    "金额",
    "要求交货日期",
    "工厂回复交货日期",
    "备注",
]
CBANNER_PURCHASE_ORDER_REQUIREMENTS = "\n".join([
    "1、用皮标准、检验标准、鞋垫做法及颜色搭配必须按我司要求及确认样品的做法；",
    "2、鞋面LOGO压标：分左右脚，按规格压印（另附文件）；大底LOGO激光按我公司要求；",
    "3、所有须用到中底的产品必须使用千百度品牌专用中底，鞋撑必须用千百度品牌专用纸包裹；",
    "4、鞋内里打印货号、尺码、鞋型号（男鞋：2.5、女鞋：1.5）；",
    "5、装箱要求：鞋盒条码贴纸统一由我司提供，贴纸位置按照我司要求；外箱箱唛统一贴外箱左上角的贴标签处；",
    "送货清单打印标签货号、颜色、尺码、数量等明细；",
    "6、工厂接单后，48小时内必须向我司回复准确交货日期进度表，最后交货期不得延误，如有特殊原因不能按时出货请及时和我司采购部联系；",
    "7、鞋盒由浙江芙蓉有限公司提供，手机:13587732200 微信同号",
    "8、中底，防霉片、合格证、包装纸、鞋撑包纸由工厂直接向永嘉润森辅料经营部购买   电话：13857738780，18858880661  林建灯",
    "9、电商总部电话：0577-88267616",
    "10、千百度专用鞋垫（吉利鞋材 传真：67385799.胡邦平 联系电话：13777708608）",
    "11、仓库收货地址：浙江省温州市瓯海区仙岩街道凤康路1515号中胤儿童时尚智造产业园4幢2楼    联系人：邹锡明 15858528246",
    "12、条码领取地址：浙江省 温州市 瓯海区 娄桥街道 商汇路888号广川大厦5楼502",
    "13、商品售卖中因质量问题被平台禁售，此商品我司将有权全部退还给供应商，鞋底,帮面不能有侵权出现,否则后果自负！",
    "14、鞋内发现有钉子，罚款2000元/双；如因此被平台从重处罚的，需贵司额外承担费用！",
    "15、商标不符，罚款1000元/双；",
])
CBANNER_WOMENS_PURCHASE_ORDER_REQUIREMENTS = "\n".join([
    "1、供货单位保证我司采购的产品外观、功能等不得有侵权行为，如有侵权则由供货单位承担侵权行为产生的全部损失以及法律责任。",
    "2、用皮标准、检验标准、鞋垫做法及颜色搭配必须按我司要求及确认样品的做法；",
    "3、鞋面LOGO压标：分左右脚，按规格压印（另附文件）；大底LOGO激光按我公司要求；",
    "4、鞋内里打印款号、色号、尺码、鞋型号（女鞋：1.5）；",
    "5、装箱要求：鞋盒条码贴纸统一由我司提供，贴纸位置按照我司要求；外箱箱唛统一贴外箱左上角的贴标签处；送货清单打印标签货号、颜色、尺码、数量等明细；",
    "6、工厂接单后，48小时内必须向我司回复准确交货日期进度表，最后交货期不得延误，如有特殊原因不能按时出货请及时和我司商品计划部联系；",
    "7、千百度确认样收件地址：浙江省温州市瓯海区娄桥街道商汇路888号广川大厦5楼502 钱月辉18166487530 （收到确认样后发出鞋盒条码）",
    "8、鞋盒由浙江芙蓉有限公司提供，联系人：陈小姐   电话：15167781102",
    "9、专用鞋撑、包纸、中底布、合格证、防霉片：永嘉润森辅料经营部：地址：五星工业区裕隆产业园9幢1楼109号 联系人：林建灯   电话：  13857738780    18858880661",
    "10、仓库收货地址：浙江省温州市瓯海区仙岩街道凤康路1515号中胤儿童时尚智造产业园4幢2楼   联系人：  邹锡明 15858528246",
    "11、千百度烫底联系方式：千百度指定烫底恒硕鞋材，联系方式：程学兵15858514249 程雪妹13736739865",
])
PURCHASE_ORDER_REQUIREMENTS_BY_BRAND = {
    CBANNER_MENS_BRAND: CBANNER_PURCHASE_ORDER_REQUIREMENTS,
    EBLAN_BRAND: CBANNER_PURCHASE_ORDER_REQUIREMENTS,
    YANDOU_BRAND: CBANNER_PURCHASE_ORDER_REQUIREMENTS,
    CBANNER_WOMENS_BRAND: CBANNER_WOMENS_PURCHASE_ORDER_REQUIREMENTS,
}
PURCHASE_ORDER_REQUIREMENT_BRANDS = (
    CBANNER_MENS_BRAND,
    CBANNER_WOMENS_BRAND,
    YANDOU_BRAND,
    EBLAN_BRAND,
    SMILEY_BRAND,
    NI_BRAND,
)
PURCHASE_ORDER_REQUIREMENT_BRAND_LABELS = {
    CBANNER_MENS_BRAND: "千百度男鞋",
    CBANNER_WOMENS_BRAND: "千百度女鞋",
    YANDOU_BRAND: "烟斗",
    EBLAN_BRAND: "伊伴",
    SMILEY_BRAND: "笑脸",
    NI_BRAND: "NI",
}
PURCHASE_PRODUCTION_ORDER_TITLE_BRAND_LABELS = {
    CBANNER_MENS_BRAND: "千百度",
    CBANNER_WOMENS_BRAND: "千百度",
    EBLAN_BRAND: "伊伴",
    YANDOU_BRAND: "名人烟斗",
    SMILEY_BRAND: "笑脸",
    NI_BRAND: "NI",
}
PURCHASE_LABEL_BRAND_NAMES = {
    CBANNER_MENS_BRAND: "C°BANNER",
    CBANNER_WOMENS_BRAND: "C°BANNER",
    CBANNER_HEJIN_BRAND: "C°BANNER",
    EBLAN_BRAND: "EBLAN",
    YANDOU_BRAND: "TRUMPPIPE",
    SMILEY_BRAND: "SMILEY",
    NI_BRAND: "NI",
}
PURCHASE_PRINT_TEMPLATE_FIELDS = {
    "product_code",
    "size_name",
    "brand_name",
    "product_level",
    "color_name",
    "upper_material",
    "product_name",
    "execution_standard",
    "origin",
    "barcode",
    "international_code",
    "production_date",
}
PURCHASE_PRINT_TEMPLATE_KINDS = {"text", "barcode", "line"}
PURCHASE_PRINT_TEMPLATE_ALIGNS = {"left", "center", "right"}
PURCHASE_PRINT_TEMPLATE_MAX_ELEMENTS = 40
PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH = 80
PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT = 60
PURCHASE_PRINT_TEMPLATE_MIN_DIMENSION = 20
PURCHASE_PRINT_TEMPLATE_MAX_DIMENSION = 300


def _normalize_date(value: object) -> str | None:
    """Convert Excel serial date number to YYYY-MM-DD string. Passes through non-numeric values unchanged."""
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, date):
        return value.strftime("%Y-%m-%d")
    if not value:
        return value
    try:
        serial = float(value)
        # Only treat as Excel serial if it looks like a date number (between 1 and ~100000 days from epoch)
        if 1 <= serial <= 100000:
            return (EXCEL_EPOCH + timedelta(days=int(serial))).strftime("%Y-%m-%d")
    except (ValueError, OverflowError):
        pass
    text = _cell_text(value)
    date_part = text.split()[0] if text else ""
    for separator in ("-", "/", "."):
        parts = date_part.split(separator)
        if len(parts) != 3 or not all(part.isdigit() for part in parts):
            continue
        year, month, day = parts
        year_number = int(year)
        if year_number < 100:
            year_number += 2000
        try:
            return f"{year_number:04d}-{int(month):02d}-{int(day):02d}"
        except ValueError:
            break
    return text


def _today_text() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def _to_decimal(value: object) -> Decimal:
    if value in (None, ""):
        return Decimal("0")
    try:
        return Decimal(str(value).strip())
    except Exception:
        return Decimal("0")


def _has_explicit_zero_unit_price(payload: dict[str, object]) -> bool:
    value = _cell_text(payload.get("unit_price"))
    if not value:
        return False
    try:
        return Decimal(value) == 0
    except Exception:
        return False


def _allows_zero_unit_price(repository, record: dict[str, object]) -> bool:
    document_type = normalize_document_type(record.get("document_type"))
    if document_type not in WHOLESALE_DOCUMENT_TYPES:
        return False
    return repository.allows_zero_price_sales_customer(record.get("supplier"))


def _purchase_lookup_preset_price(value: object) -> object | None:
    """Use only the configured preset price for automatic purchase pricing."""
    if value in (None, ""):
        return None
    price = _to_decimal(value)
    return value if Decimal("0") < price < Decimal("10000") else None


def _fmt_decimal(value: Decimal) -> str:
    normalized = value.normalize()
    return str(normalized) if normalized.as_tuple().exponent < 0 else str(int(normalized))


def _excel_number(value: object) -> int | float | str:
    if value in (None, ""):
        return ""
    number = _to_decimal(value)
    if number == number.to_integral_value():
        return int(number)
    return float(number)


def _cell_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _current_account_handler(request: Request) -> str:
    """Use the logged-in account name as the document handler when available."""
    try:
        actor = actor_from_request(request) or {}
    except AttributeError:
        actor = {}
    return _first_text(actor.get("display_name"), actor.get("username"))


def _read_inventory_template_for_account(request: Request, content: bytes):
    if handler := _current_account_handler(request):
        return read_template_documents(content, default_handler=handler)
    return read_template_documents(content)


def _document_numbers(records: list[dict[str, object]]) -> list[str]:
    return list(dict.fromkeys(
        document_number
        for document_number in (_cell_text(record.get("document_number")) for record in records)
        if document_number
    ))


def _document_log_label(document_numbers: list[str], fallback: str) -> str:
    if not document_numbers:
        return fallback
    preview = "、".join(document_numbers[:10])
    return f"{preview} 等 {len(document_numbers)} 张单据" if len(document_numbers) > 10 else preview


def _first_text(*values: object) -> str:
    for value in values:
        text = _cell_text(value)
        if text:
            return text
    return ""


def _dict_or_empty(value: object) -> dict[str, object]:
    return value if isinstance(value, dict) else {}


def _fmt_export_decimal(value: Decimal, *, blank_zero: bool = False) -> str:
    if blank_zero and value == 0:
        return ""
    return _fmt_decimal(value)


def _fmt_completion_rate(arrived_quantity: Decimal, ordered_quantity: Decimal) -> str:
    if ordered_quantity == 0:
        return ""
    try:
        return _fmt_decimal((arrived_quantity * Decimal("100") / ordered_quantity).quantize(Decimal("0.01")))
    except Exception:
        return ""


def _purchase_export_size_labels(details: list[dict[str, object]]) -> tuple[str, ...]:
    extra_sizes: set[str] = set()
    for detail in details:
        size_quantities = _dict_or_empty(detail.get("size_quantities"))
        for size in size_quantities:
            size_text = _cell_text(size)
            if size_text and size_text not in PURCHASE_EXPORT_SIZE_LABELS:
                extra_sizes.add(size_text)
    return (*PURCHASE_EXPORT_SIZE_LABELS, *sorted(extra_sizes))


def _purchase_detail_quantity(detail: dict[str, object], size_quantities: dict[str, object]) -> Decimal:
    quantity = _to_decimal(detail.get("quantity"))
    if quantity == 0 and size_quantities:
        quantity = sum((_to_decimal(value) for value in size_quantities.values()), Decimal("0"))
    return quantity


def _purchase_detail_amount(detail: dict[str, object], quantity: Decimal) -> Decimal:
    amount = _to_decimal(detail.get("amount"))
    if amount == 0 and quantity != 0:
        unit_price = _to_decimal(detail.get("unit_price"))
        if unit_price != 0:
            amount = quantity * unit_price
    return amount


def _purchase_search_row_unit_price(row: dict[str, object]) -> Decimal:
    quantity = _to_decimal(row.get("quantity"))
    amount = _to_decimal(row.get("amount"))
    unit_prices = row.get("unit_prices")
    if isinstance(unit_prices, set) and len(unit_prices) == 1:
        return next(iter(unit_prices))
    if quantity != 0:
        try:
            return (amount / quantity).quantize(Decimal("0.01"))
        except Exception:
            return Decimal("0")
    return Decimal("0")


def _build_purchase_order_search_rows(
    records: list[dict[str, object]],
    details: list[dict[str, object]],
    mode: str,
) -> list[dict[str, object]]:
    records_by_id = {record.get("id"): record for record in records}
    groups: dict[tuple[object, ...], dict[str, object]] = {}

    for detail in details:
        document_id = detail.get("document_id")
        record = records_by_id.get(document_id)
        if not record:
            continue
        product_code = _cell_text(detail.get("product_code"))
        if not product_code:
            continue

        product_name = _first_text(detail.get("product_name"), product_code)
        color_barcode = _cell_text(detail.get("color_barcode"))
        color_name = _first_text(detail.get("color_name"), detail.get("color_spec"))
        color_spec = _cell_text(detail.get("color_spec"))
        detail_remark = _cell_text(detail.get("remark"))
        size_quantities = _dict_or_empty(detail.get("size_quantities"))
        detail_quantity = _purchase_detail_quantity(detail, size_quantities)
        detail_amount = _purchase_detail_amount(detail, detail_quantity)
        unit_price = _to_decimal(detail.get("unit_price"))

        if mode == "size_rows":
            size_entries = [
                (_cell_text(size), _to_decimal(quantity))
                for size, quantity in size_quantities.items()
                if _cell_text(size) and _to_decimal(quantity) != 0
            ]
            if not size_entries:
                size_entries = [("", detail_quantity)]
        else:
            size_entries = [("", detail_quantity)]

        for size_name, quantity in size_entries:
            key = (
                document_id,
                product_code,
                color_barcode,
                color_name,
                size_name if mode == "size_rows" else "",
            )
            if key not in groups:
                groups[key] = {
                    **record,
                    "document_id": document_id,
                    "detail_id": detail.get("id"),
                    "product_code": product_code,
                    "product_name": product_name,
                    "color_spec": color_spec,
                    "color_barcode": color_barcode,
                    "color_name": color_name,
                    "size_name": size_name or None,
                    "quantity": Decimal("0"),
                    "amount": Decimal("0"),
                    "unit_prices": set(),
                    "detail_remark": detail_remark,
                    "size_quantities": {},
                }

            group = groups[key]
            if unit_price != 0:
                group["unit_prices"].add(unit_price)
            if detail_remark and not group.get("detail_remark"):
                group["detail_remark"] = detail_remark

            if mode == "size_rows":
                row_amount = (
                    quantity * unit_price
                    if unit_price != 0
                    else _purchase_prorated_decimal(detail_amount, quantity, detail_quantity)
                )
                group["quantity"] = group["quantity"] + quantity
                group["amount"] = group["amount"] + row_amount
                group["size_quantities"] = {size_name: group["quantity"]} if size_name else {}
            else:
                group["quantity"] = group["quantity"] + detail_quantity
                group["amount"] = group["amount"] + detail_amount
                merged_sizes = group["size_quantities"]
                for size, size_quantity in size_quantities.items():
                    size_text = _cell_text(size)
                    if size_text:
                        merged_sizes[size_text] = _to_decimal(merged_sizes.get(size_text)) + _to_decimal(size_quantity)

    rows_by_document: dict[object, list[dict[str, object]]] = defaultdict(list)
    for row_index, group in enumerate(groups.values(), start=1):
        quantity = _to_decimal(group.pop("quantity"))
        amount = _to_decimal(group.pop("amount"))
        unit_price = _purchase_search_row_unit_price({
            "quantity": quantity,
            "amount": amount,
            "unit_prices": group.pop("unit_prices"),
        })
        sizes = group.get("size_quantities")
        if isinstance(sizes, dict):
            group["size_quantities"] = {
                size: _fmt_decimal(_to_decimal(size_quantity))
                for size, size_quantity in sizes.items()
            }
        group["quantity"] = _fmt_decimal(quantity)
        group["unit_price"] = _fmt_decimal(unit_price)
        group["amount"] = _fmt_decimal(amount)
        group["purchase_detail_mode"] = mode
        group["row_key"] = f"{group.get('document_id')}:{group.get('detail_id')}:{mode}:{row_index}"
        rows_by_document[group["document_id"]].append(group)

    # Details arrive in document ID order; the record query owns the requested sort.
    return [row for record in records for row in rows_by_document.get(record.get("id"), ())]


def _purchase_detail_color_label(detail: Mapping[str, object]) -> str:
    code = _cell_text(detail.get("color_barcode"))
    name = _first_text(detail.get("color_name"), detail.get("color_spec"))
    return " / ".join(value for value in (code, name) if value) or "-"


def _purchase_prorated_decimal(total: Decimal, part: Decimal, base: Decimal) -> Decimal:
    if total == 0 or part == 0 or base == 0:
        return Decimal("0")
    try:
        return (total * part / base).quantize(Decimal("0.01"))
    except Exception:
        return Decimal("0")


def _purchase_color_barcode(product_code: str, brand: str | None = None) -> str:
    if not product_code:
        return ""
    if str(brand or "").strip().lower() == "smiley":
        return product_code[-4:] if len(product_code) >= 4 else product_code
    return product_code[-2:] if len(product_code) >= 2 else product_code


def _purchase_export_barcode(product_code: str, color_barcode: str, size: str, brand: str) -> str:
    if not product_code:
        return ""
    if str(brand or "").strip().lower() in EU_SIZE_BRANDS:
        return f"{product_code}{size}"
    return f"{product_code}{color_barcode}{size}"


def _load_purchase_size_group_items(
    connection,
    size_ranges: set[str],
) -> dict[str, tuple[tuple[str, str], ...]]:
    normalized_ranges = {size_range.strip() for size_range in size_ranges if size_range.strip()}
    if not normalized_ranges:
        return {}

    rows = connection.execute(
        sa_select(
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
        .where(SIZE_GROUPS_TABLE.c.name.in_(normalized_ranges))
        .order_by(SIZE_GROUPS_TABLE.c.name, SIZE_GROUP_ITEMS_TABLE.c.sort_order, SIZE_GROUP_ITEMS_TABLE.c.id)
    ).mappings()
    items_by_range: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for row in rows:
        size_range = _cell_text(row.get("name"))
        size_name = _cell_text(row.get("size_name"))
        size_barcode = _first_text(row.get("barcode"), size_name)
        if size_range and size_name and size_barcode:
            items_by_range[size_range].append((size_name, size_barcode))
    return {size_range: tuple(items) for size_range, items in items_by_range.items()}


def _combined_size_label_contains(size_label: str, size: str) -> bool:
    normalized_label = _normalize_purchase_combined_size_label(size_label)
    if not normalized_label:
        return False
    start_text, end_text = normalized_label.split("-", maxsplit=1)
    try:
        return int(start_text) <= int(size) <= int(end_text)
    except ValueError:
        return False


def _normalize_inventory_detail_size_quantities(
    size_quantities: object,
    size_group_items: tuple[tuple[str, str], ...],
) -> dict[str, object]:
    """Map legacy millimeter keys into the product's current size-group labels."""
    quantities = _dict_or_empty(size_quantities)
    if not quantities or not size_group_items:
        return quantities

    labels_by_input = {
        _cell_text(value): size_name
        for size_name, size_barcode in size_group_items
        for value in (size_name, size_barcode)
        if _cell_text(value)
    }
    normalized: dict[str, Decimal] = defaultdict(Decimal)
    for raw_size, raw_quantity in quantities.items():
        raw_label = _cell_text(raw_size)
        size_label = labels_by_input.get(raw_label, "")
        eu_size = PURCHASE_MILLIMETER_SIZE_MAP.get(raw_label, raw_label)
        if not size_label:
            size_label = labels_by_input.get(eu_size, "")
        if not size_label:
            size_label = next(
                (
                    size_name
                    for size_name, _ in size_group_items
                    if _combined_size_label_contains(size_name, eu_size)
                ),
                raw_label,
            )
        normalized[size_label] += _to_decimal(raw_quantity)

    return {
        size_label: _fmt_decimal(quantity)
        for size_label, quantity in normalized.items()
        if quantity != 0
    }


def _normalize_purchase_size_quantities_for_group(
    size_quantities: dict[str, object],
    size_group_items: tuple[tuple[str, str], ...],
    brand: str,
) -> dict[str, Decimal]:
    labels_by_input: dict[str, str] = {}
    for size_name, size_barcode in size_group_items:
        labels_by_input[size_name] = size_name
        labels_by_input[size_barcode] = size_name

    normalized: dict[str, Decimal] = defaultdict(Decimal)
    for raw_size, raw_quantity in size_quantities.items():
        quantity = _to_decimal(raw_quantity)
        if quantity == 0:
            continue
        raw_label = _cell_text(raw_size)
        normalized_label = _normalize_imported_purchase_size_label(raw_label, brand)
        size_label = labels_by_input.get(raw_label) or labels_by_input.get(normalized_label) or normalized_label
        if size_label:
            normalized[size_label] += quantity
    return dict(normalized)


def _index_purchase_size_export_profiles(
    rows: list[dict[str, object]],
    requested_codes: set[str],
) -> dict[str, dict[str, object]]:
    exact_matches: dict[str, dict[str, object]] = {}
    original_sku_matches: dict[str, dict[str, object]] = {}
    for row in rows:
        profile = dict(row)
        sku = _cell_text(profile.get("sku"))
        original_sku = _cell_text(profile.get("original_sku"))
        if sku in requested_codes:
            exact_matches.setdefault(sku, profile)
        if original_sku in requested_codes:
            original_sku_matches.setdefault(original_sku, profile)
    return {
        code: exact_matches.get(code) or original_sku_matches[code]
        for code in requested_codes
        if code in exact_matches or code in original_sku_matches
    }


def _load_purchase_size_export_profiles(
    repository,
    details: list[dict[str, object]],
    records_by_id: dict[object, dict[str, object]],
    supplier_lookup: dict[str, list[dict[str, str]]],
) -> dict[tuple[object, str], dict[str, object]]:
    requested_codes_by_brand: dict[str, set[str]] = defaultdict(set)
    profile_keys: dict[tuple[object, str], str] = {}
    for detail in details:
        document_id = detail.get("document_id")
        record = records_by_id.get(document_id)
        product_code = _cell_text(detail.get("product_code"))
        if record is None or not product_code:
            continue
        brand = _purchase_record_export_context(record, supplier_lookup).get("brand", "")
        requested_codes_by_brand[brand].add(product_code)
        profile_keys[(document_id, product_code)] = brand

    profiles_by_brand_and_code: dict[tuple[str, str], dict[str, object]] = {}
    with repository.engine.connect() as connection:
        for requested_brand, product_codes in requested_codes_by_brand.items():
            unresolved_codes = set(product_codes)
            candidate_brands = (
                [requested_brand]
                if requested_brand
                else _product_archive_brand_codes(connection)
            )
            for candidate_brand in candidate_brands:
                if not unresolved_codes:
                    break
                normalized_brand = _normalize_product_archive_brand(candidate_brand)
                table = _product_archive_table_for_brand(connection, normalized_brand)
                if table is None:
                    continue
                rows = connection.execute(
                    sa_select(
                        table.c.sku,
                        table.c.original_sku,
                        table.c.product_name,
                        table.c.international_code,
                        table.c.color,
                        table.c.color_code,
                        table.c.barcode_build_rule,
                        table.c.size_range,
                        table.c.upper_material,
                        table.c.execution_standard,
                        table.c.extra_fields,
                        table.c.updated_at,
                        table.c.id,
                    )
                    .where(or_(
                        table.c.sku.in_(unresolved_codes),
                        table.c.original_sku.in_(unresolved_codes),
                    ))
                    .order_by(desc(table.c.updated_at), desc(table.c.id))
                ).mappings()
                indexed_profiles = _index_purchase_size_export_profiles(
                    [dict(row) for row in rows],
                    unresolved_codes,
                )
                for code, profile in indexed_profiles.items():
                    profiles_by_brand_and_code[(requested_brand, code)] = {
                        **profile,
                        "_brand": normalized_brand,
                    }
                    unresolved_codes.discard(code)

        size_ranges = {
            _cell_text(profile.get("size_range"))
            for profile in profiles_by_brand_and_code.values()
            if _cell_text(profile.get("size_range"))
        }
        size_group_items = _load_purchase_size_group_items(connection, size_ranges)

    profiles: dict[tuple[object, str], dict[str, object]] = {}
    for profile_key, brand in profile_keys.items():
        profile = profiles_by_brand_and_code.get((brand, profile_key[1]))
        if profile is None:
            continue
        size_barcodes = {
            value: barcode
            for size_name, barcode in size_group_items.get(_cell_text(profile.get("size_range")), ())
            for value in (size_name, barcode)
        }
        profiles[profile_key] = {**profile, "size_barcodes": size_barcodes}
    return profiles


def _purchase_label_copy_count(value: object, *, product_code: str, size_name: str) -> int:
    quantity = _to_decimal(value)
    if quantity <= 0:
        return 0
    if quantity != quantity.to_integral_value():
        raise HTTPException(
            status_code=400,
            detail=f"{product_code} 尺码 {size_name} 的数量不是整数，无法按件生成标签",
        )
    return int(quantity)


def _bounded_template_number(
    value: object,
    *,
    field_name: str,
    minimum: float,
    maximum: float,
) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"模板元素的 {field_name} 格式不正确") from exc
    if not isfinite(number) or number < minimum or number > maximum:
        raise HTTPException(
            status_code=400,
            detail=f"模板元素的 {field_name} 必须在 {minimum:g}-{maximum:g} 之间",
        )
    return round(number, 2)


def _scale_legacy_purchase_print_template_value(value: object, factor: float) -> object:
    try:
        return round(float(value) * factor, 2)
    except (TypeError, ValueError):
        return value


def _migrate_legacy_purchase_print_template_config(config: dict[str, object]) -> dict[str, object]:
    """Upgrade saved templates while preserving their relative element layout."""
    try:
        version = int(config.get("version", 1))
        old_width = float(config.get("paper_width_mm"))
        old_height = float(config.get("paper_height_mm"))
    except (TypeError, ValueError):
        return config
    migrated = dict(config)
    if version == 1 and old_width == 80 and old_height == 60:
        migrated["version"] = 2
        version = 2
        migrated["paper_width_mm"] = PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH
        migrated["paper_height_mm"] = PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT
        raw_elements = config.get("elements")
        if isinstance(raw_elements, list):
            migrated["elements"] = [
                {
                    **_dict_or_empty(raw_element),
                    "x": _scale_legacy_purchase_print_template_value(
                        _dict_or_empty(raw_element).get("x"),
                        PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH / old_width,
                    ),
                    "y": _scale_legacy_purchase_print_template_value(
                        _dict_or_empty(raw_element).get("y"),
                        PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT / old_height,
                    ),
                    "width": _scale_legacy_purchase_print_template_value(
                        _dict_or_empty(raw_element).get("width"),
                        PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH / old_width,
                    ),
                    "height": _scale_legacy_purchase_print_template_value(
                        _dict_or_empty(raw_element).get("height"),
                        PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT / old_height,
                    ),
                }
                for raw_element in raw_elements
            ]

    raw_elements = migrated.get("elements")
    if not isinstance(raw_elements, list) or version >= 6:
        return migrated

    if version < 3:
        has_barcode_value = any(
            _cell_text(_dict_or_empty(element).get("kind")) == "text"
            and _cell_text(_dict_or_empty(element).get("field")) == "barcode"
            for element in raw_elements
        )
        has_barcode_note = any(
            _cell_text(_dict_or_empty(element).get("kind")) == "text"
            and "内部使用条码" in _cell_text(_dict_or_empty(element).get("text"))
            for element in raw_elements
        )
        if not has_barcode_value and not has_barcode_note:
            split_elements: list[object] = []
            for raw_element in raw_elements:
                element = _dict_or_empty(raw_element)
                if _cell_text(element.get("kind")) != "barcode":
                    split_elements.append(raw_element)
                    continue
                try:
                    x = float(element.get("x"))
                    y = float(element.get("y"))
                    width = float(element.get("width"))
                    height = float(element.get("height"))
                except (TypeError, ValueError):
                    split_elements.append(raw_element)
                    continue
                if height < 5 or width < 9:
                    split_elements.append(raw_element)
                    continue
                graphic_height = round(height * 0.72, 2)
                caption_height = round(height - graphic_height, 2)
                value_width = round(width * 0.66, 2)
                note_width = round(width - value_width, 2)
                element_id = _cell_text(element.get("id")) or "barcode"
                split_elements.extend([
                    {**element, "height": graphic_height},
                    {
                        "id": f"{element_id}-value",
                        "kind": "text",
                        "field": "barcode",
                        "label": "条码文字",
                        "text": "",
                        "x": x,
                        "y": round(y + graphic_height, 2),
                        "width": value_width,
                        "height": caption_height,
                        "font_size": element.get("font_size", 8.5),
                        "bold": True,
                        "underline": False,
                        "align": "left",
                        "show_label": False,
                        "border": False,
                        "wrap": False,
                    },
                    {
                        "id": f"{element_id}-note",
                        "kind": "text",
                        "field": None,
                        "label": "",
                        "text": "（内部使用条码）",
                        "x": round(x + value_width, 2),
                        "y": round(y + graphic_height, 2),
                        "width": note_width,
                        "height": caption_height,
                        "font_size": max(5, round(float(element.get("font_size", 8.5)) * 0.72, 2)),
                        "bold": False,
                        "underline": False,
                        "align": "right",
                        "show_label": False,
                        "border": False,
                        "wrap": False,
                    },
                ])
            raw_elements = split_elements

    try:
        current_width = float(migrated.get("paper_width_mm"))
        current_height = float(migrated.get("paper_height_mm"))
    except (TypeError, ValueError):
        current_width = PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH
        current_height = PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT
    should_fit_tsc_label = (
        (current_width == 60 and current_height == 80)
        or (
            version == 5
            and current_width == 101.6
            and current_height == 50.8
        )
    )
    if should_fit_tsc_label:
        raw_elements = [
            {
                **_dict_or_empty(element),
                "x": _scale_legacy_purchase_print_template_value(
                    _dict_or_empty(element).get("x"),
                    PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH / current_width,
                ),
                "y": _scale_legacy_purchase_print_template_value(
                    _dict_or_empty(element).get("y"),
                    PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT / current_height,
                ),
                "width": _scale_legacy_purchase_print_template_value(
                    _dict_or_empty(element).get("width"),
                    PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH / current_width,
                ),
                "height": _scale_legacy_purchase_print_template_value(
                    _dict_or_empty(element).get("height"),
                    PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT / current_height,
                ),
            }
            for element in raw_elements
        ]
        migrated["paper_width_mm"] = PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH
        migrated["paper_height_mm"] = PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT

    migrated["elements"] = raw_elements
    migrated["version"] = 6
    return migrated


def _normalize_purchase_print_template_config(value: object) -> dict[str, object]:
    config = _migrate_legacy_purchase_print_template_config(_dict_or_empty(value))
    paper_width = _bounded_template_number(
        config.get("paper_width_mm", PURCHASE_PRINT_TEMPLATE_DEFAULT_WIDTH),
        field_name="纸张宽度",
        minimum=PURCHASE_PRINT_TEMPLATE_MIN_DIMENSION,
        maximum=PURCHASE_PRINT_TEMPLATE_MAX_DIMENSION,
    )
    paper_height = _bounded_template_number(
        config.get("paper_height_mm", PURCHASE_PRINT_TEMPLATE_DEFAULT_HEIGHT),
        field_name="纸张高度",
        minimum=PURCHASE_PRINT_TEMPLATE_MIN_DIMENSION,
        maximum=PURCHASE_PRINT_TEMPLATE_MAX_DIMENSION,
    )
    raw_outer_border = _dict_or_empty(config.get("outer_border"))
    outer_border_x = _bounded_template_number(
        raw_outer_border.get("x", 0),
        field_name="外边框距左",
        minimum=0,
        maximum=paper_width,
    )
    outer_border_y = _bounded_template_number(
        raw_outer_border.get("y", 0),
        field_name="外边框距上",
        minimum=0,
        maximum=paper_height,
    )
    outer_border_width = _bounded_template_number(
        raw_outer_border.get("width", paper_width),
        field_name="外边框宽度",
        minimum=1,
        maximum=paper_width,
    )
    outer_border_height = _bounded_template_number(
        raw_outer_border.get("height", paper_height),
        field_name="外边框高度",
        minimum=1,
        maximum=paper_height,
    )
    if (
        outer_border_x + outer_border_width > paper_width + 0.01
        or outer_border_y + outer_border_height > paper_height + 0.01
    ):
        raise HTTPException(status_code=400, detail="打印模板外边框超出纸张范围")
    outer_border_line_width = _bounded_template_number(
        raw_outer_border.get("line_width", 0.25),
        field_name="外边框线宽",
        minimum=0.1,
        maximum=2,
    )
    raw_elements = config.get("elements")
    if not isinstance(raw_elements, list) or not raw_elements:
        raise HTTPException(status_code=400, detail="打印模板至少需要一个元素")
    if len(raw_elements) > PURCHASE_PRINT_TEMPLATE_MAX_ELEMENTS:
        raise HTTPException(status_code=400, detail=f"打印模板最多支持 {PURCHASE_PRINT_TEMPLATE_MAX_ELEMENTS} 个元素")

    elements: list[dict[str, object]] = []
    element_ids: set[str] = set()
    for index, raw_element in enumerate(raw_elements, start=1):
        element = _dict_or_empty(raw_element)
        element_id = _cell_text(element.get("id"))
        if not element_id or len(element_id) > 80 or element_id in element_ids:
            raise HTTPException(status_code=400, detail=f"第 {index} 个模板元素标识无效或重复")
        kind = _cell_text(element.get("kind")) or "text"
        if kind not in PURCHASE_PRINT_TEMPLATE_KINDS:
            raise HTTPException(status_code=400, detail=f"第 {index} 个模板元素类型不支持")
        field = _cell_text(element.get("field")) or None
        if field is not None and field not in PURCHASE_PRINT_TEMPLATE_FIELDS:
            raise HTTPException(status_code=400, detail=f"第 {index} 个模板元素的数据字段不支持")
        if kind == "line":
            field = None
        elif kind == "barcode":
            field = "international_code" if field == "international_code" else "barcode"
        elif field == "barcode":
            kind = "text"

        align = _cell_text(element.get("align")) or "left"
        if align not in PURCHASE_PRINT_TEMPLATE_ALIGNS:
            raise HTTPException(status_code=400, detail=f"第 {index} 个模板元素对齐方式不支持")
        text_value = _cell_text(element.get("text"))[:200]
        label = _cell_text(element.get("label"))[:30]
        if kind == "text" and field is None and not text_value:
            raise HTTPException(status_code=400, detail=f"第 {index} 个固定文字不能为空")

        x = _bounded_template_number(
            element.get("x"),
            field_name="横坐标",
            minimum=0,
            maximum=paper_width,
        )
        y = _bounded_template_number(
            element.get("y"),
            field_name="纵坐标",
            minimum=0,
            maximum=paper_height,
        )
        width = _bounded_template_number(
            element.get("width"),
            field_name="宽度",
            minimum=1 if kind == "line" else 3,
            maximum=paper_width,
        )
        height = _bounded_template_number(
            element.get("height"),
            field_name="线宽" if kind == "line" else "高度",
            minimum=0.1 if kind == "line" else 2,
            maximum=2 if kind == "line" else paper_height,
        )
        if (
            x + width > paper_width + 0.01
            or y + height > paper_height + 0.01
        ):
            raise HTTPException(
                status_code=400,
                detail=f"第 {index} 个模板元素超出 {paper_width:g}×{paper_height:g}mm 纸张范围",
            )
        elements.append({
            "id": element_id,
            "kind": kind,
            "field": field,
            "label": label,
            "text": text_value,
            "x": x,
            "y": y,
            "width": width,
            "height": height,
            "font_size": _bounded_template_number(
                element.get("font_size", 9),
                field_name="字号",
                minimum=5,
                maximum=30,
            ),
            "bold": bool(element.get("bold", False)),
            "underline": bool(element.get("underline", False)),
            "align": align,
            "show_label": bool(element.get("show_label", True)),
            "border": bool(element.get("border", False)),
            "wrap": bool(element.get("wrap", False)),
        })
        element_ids.add(element_id)

    return {
        "version": 6,
        "paper_width_mm": paper_width,
        "paper_height_mm": paper_height,
        "show_outer_border": bool(config.get("show_outer_border", True)),
        "outer_border": {
            "x": outer_border_x,
            "y": outer_border_y,
            "width": outer_border_width,
            "height": outer_border_height,
            "line_width": outer_border_line_width,
        },
        "elements": elements,
    }


def _purchase_print_template_response(item: dict[str, object] | None) -> dict[str, object] | None:
    if item is None:
        return None
    return {
        "template_key": str(item.get("template_key") or ""),
        "template_name": str(item.get("template_name") or "默认模板"),
        "is_default": bool(item.get("is_default", False)),
        "config": _normalize_purchase_print_template_config(item.get("config")),
    }


def _build_purchase_print_labels(
    record: dict[str, object],
    details: list[dict[str, object]],
    brand: str,
    profiles: dict[tuple[object, str], dict[str, object]],
    *,
    brand_names: Mapping[str, str] | None = None,
) -> list[dict[str, object]]:
    labels: list[dict[str, object]] = []
    label_brand_names = {**(brand_names or {}), **PURCHASE_LABEL_BRAND_NAMES}
    ordered_sizes = _purchase_export_size_labels(details)
    for detail in details:
        product_code = _cell_text(detail.get("product_code"))
        if not product_code:
            continue
        detail_id = detail.get("id")
        profile = profiles.get((record.get("id"), product_code))
        profile_extra_fields = _dict_or_empty(profile.get("extra_fields") if profile else None)
        detail_extra_fields = _dict_or_empty(detail.get("extra_fields"))
        size_quantities = _dict_or_empty(detail.get("size_quantities"))
        size_entries = [
            (size_name, size_quantities.get(size_name))
            for size_name in ordered_sizes
            if _to_decimal(size_quantities.get(size_name)) > 0
        ]
        if not size_entries and _to_decimal(detail.get("quantity")) > 0:
            raise HTTPException(
                status_code=400,
                detail=f"{product_code} 未维护尺码数量，无法生成鞋盒标签",
            )

        display_product_code = _first_text(
            profile.get("sku") if profile else None,
            product_code,
        )
        color_code = _first_text(
            profile.get("color_code") if profile else None,
            detail.get("color_barcode"),
            _purchase_color_barcode(
                display_product_code,
                _first_text(profile.get("_brand") if profile else None, brand),
            ),
        )
        effective_brand = _normalize_product_archive_brand(
            _first_text(profile.get("_brand") if profile else None, brand)
        )
        brand_name = label_brand_names.get(effective_brand) or effective_brand.upper()
        for size_name, raw_quantity in size_entries:
            copies = _purchase_label_copy_count(
                raw_quantity,
                product_code=display_product_code,
                size_name=size_name,
            )
            if copies == 0:
                continue
            barcode, size_barcode = _purchase_size_export_product_code(
                display_product_code,
                color_code,
                size_name,
                effective_brand,
                profile,
            )
            labels.append({
                "detail_id": detail_id,
                "product_code": display_product_code,
                "size_name": size_name,
                "size_barcode": size_barcode,
                "barcode": barcode,
                "international_code": _cell_text(profile.get("international_code") if profile else None),
                "copies": copies,
                "brand": effective_brand,
                "brand_name": brand_name,
                "product_level": "合格品",
                "color_name": _first_text(
                    profile.get("color") if profile else None,
                    detail.get("color_name"),
                    detail.get("color_spec"),
                ),
                "upper_material": _first_text(
                    profile.get("upper_material") if profile else None,
                    detail_extra_fields.get("upper_material"),
                ),
                "product_name": _first_text(
                    profile.get("product_name") if profile else None,
                    detail.get("product_name"),
                ),
                "execution_standard": (
                    _cell_text(detail_extra_fields["execution_standard"])
                    if "execution_standard" in detail_extra_fields
                    else _cell_text(profile.get("execution_standard") if profile else None)
                ),
                "origin": _first_text(
                    profile_extra_fields.get("产地"),
                    profile_extra_fields.get("origin"),
                    profile_extra_fields.get("place_of_origin"),
                    detail_extra_fields.get("origin"),
                    "中国",
                ),
            })
    return labels


def _purchase_size_export_product_code(
    product_code: str,
    color_barcode: str,
    size_name: str,
    brand: str,
    profile: dict[str, object] | None,
) -> tuple[str, str]:
    if profile is None:
        return _purchase_export_barcode(product_code, color_barcode, size_name, brand), size_name

    size_barcodes = profile.get("size_barcodes")
    size_barcode = _cell_text(size_barcodes.get(size_name) if isinstance(size_barcodes, dict) else None) or size_name
    return (
        build_product_size_code(
            _first_text(profile.get("sku"), profile.get("original_sku"), product_code),
            _first_text(profile.get("color_code"), color_barcode),
            size_barcode,
            profile.get("barcode_build_rule"),
        ),
        size_barcode,
    )


def _purchase_record_brand(record: dict[str, object]) -> str:
    raw_payload = _dict_or_empty(record.get("raw_payload"))
    brand = _cell_text(raw_payload.get("brand")).lower()
    if brand == EBLAN_WOMENS_SUPPLIER_BRAND:
        return EBLAN_BRAND
    if brand:
        return brand

    supplier_name = _cell_text(record.get("supplier"))
    if re.search(r"(^|[（(\s])NI($|[）)\s])", supplier_name.upper()):
        return "ni"
    if "笑脸" in supplier_name:
        return "smiley"
    return brand


def _purchase_detail_arrival_text(extra_fields: dict[str, object]) -> str:
    return _first_text(
        extra_fields.get("arrival_quantity"),
        extra_fields.get("arrived_quantity"),
        extra_fields.get("received_quantity"),
        extra_fields.get("到货数量"),
    )


def _purchase_detail_unreceived_text(extra_fields: dict[str, object]) -> str:
    return _first_text(
        extra_fields.get("unreceived_quantity"),
        extra_fields.get("pending_quantity"),
        extra_fields.get("undelivered_quantity"),
        extra_fields.get("未到货数量"),
    )


def _purchase_detail_completion_text(extra_fields: dict[str, object]) -> str:
    return _first_text(
        extra_fields.get("completion_rate"),
        extra_fields.get("complete_rate"),
        extra_fields.get("完成率"),
        extra_fields.get("完成率%"),
    )


def _apply_purchase_archive_fields(
    repository, record: dict[str, object], payload: dict[str, object], *, before: dict[str, object] | None = None,
) -> None:
    if _cell_text(record.get("document_type")) != "进货订单":
        return
    supplied = dict(_dict_or_empty(payload.get("extra_fields")))
    supplied.pop("execution_standard_override", None)
    value = supplied.pop("execution_standard", None)
    payload["extra_fields"] = supplied
    enrich_purchase_archive_fields(repository, [payload])
    extra = _dict_or_empty(payload.get("extra_fields"))
    previous = _dict_or_empty(before.get("extra_fields") if before else None)
    same_product = before is not None and _cell_text(before.get("product_code")) == _cell_text(payload.get("product_code"))
    if same_product and str(previous.get("execution_standard_override")).lower() == "true":
        extra["execution_standard_override"] = True
        extra["execution_standard"] = previous.get("execution_standard", "")
    if value is None and same_product and "execution_standard" in previous:
        value = previous["execution_standard"]
    if value is not None and _cell_text(value) != _cell_text(extra.get("execution_standard")):
        extra["execution_standard_override"] = True
        extra["execution_standard"] = value
    if not extra.get("execution_standard_override") and not _cell_text(extra.get("execution_standard")):
        extra.pop("execution_standard", None)
    payload["extra_fields"] = extra
    archive_name = payload.pop("archive_product_name", None)
    if archive_name is not None:
        payload["product_name"] = archive_name


def _normalize_inventory_product_identity(payload: dict[str, object]) -> None:
    if "product_code" in payload and not _cell_text(payload.get("product_code")):
        payload["product_identity_id"] = None
        return
    if "product_identity_id" not in payload:
        return
    raw_value = payload.get("product_identity_id")
    if raw_value in (None, ""):
        payload["product_identity_id"] = None
        return
    try:
        product_identity_id = int(raw_value)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="商品档案关联信息无效，请重新选择商品货号") from None
    if product_identity_id <= 0:
        raise HTTPException(status_code=400, detail="商品档案关联信息无效，请重新选择商品货号")
    payload["product_identity_id"] = product_identity_id


def _log_record_operation(
    request: Request,
    *,
    action: str,
    prefix: str,
    before: dict[str, object] | None = None,
    after: dict[str, object] | None = None,
) -> None:
    record = after or before or {}
    label = inventory_entity_label(record)
    changes = build_changed_fields(before, after, INVENTORY_FIELD_LABELS) if before and after else []
    write_operation_log(
        request,
        module=inventory_module_for_record(record),
        action=action,
        entity_type="inventory_record",
        entity_id=record.get("id"),
        entity_label=label,
        summary=summarize_changes(prefix, label, changes) if changes else f"{prefix} {label}".strip(),
        changed_fields=changes,
        before_data=before,
        after_data=after,
    )


def _log_detail_operation(
    request: Request,
    *,
    action: str,
    prefix: str,
    record: dict[str, object] | None,
    before: dict[str, object] | None = None,
    after: dict[str, object] | None = None,
) -> None:
    detail = after or before or {}
    label = detail_entity_label(detail)
    changes = build_changed_fields(before, after, DETAIL_FIELD_LABELS) if before and after else []
    record_label = inventory_entity_label(record)
    summary_prefix = f"{prefix} {record_label} 的明细" if record_label else f"{prefix}明细"
    module = inventory_module_for_record(record)
    if module == "inventory" and record:
        context = inventory_log_document(record)
        if after is not None:
            after = {**after, **context}
        if before is not None:
            before = {**before, **context}
    write_operation_log(
        request,
        module=module,
        action=action,
        entity_type="inventory_detail",
        entity_id=detail.get("id"),
        entity_label=label,
        summary=summarize_changes(summary_prefix, label, changes) if changes else f"{summary_prefix} {label}".strip(),
        changed_fields=changes,
        before_data=before,
        after_data=after,
    )


def _load_supplier_export_lookup(repository, items: list[dict[str, object]]) -> dict[str, list[dict[str, str]]]:
    supplier_names = sorted({
        supplier_name
        for supplier_name in (_cell_text(item.get("supplier")) for item in items)
        if supplier_name
    })
    if not supplier_names:
        return {}

    supplier_lookup: dict[str, list[dict[str, str]]] = defaultdict(list)
    with repository.engine.connect() as connection:
        rows = connection.execute(
            sa_select(SUPPLIER_TABLE.c.name, SUPPLIER_TABLE.c.factory_code, SUPPLIER_TABLE.c.brand)
            .where(SUPPLIER_TABLE.c.name.in_(supplier_names))
        ).mappings()
        for row in rows:
            name = _cell_text(row.get("name"))
            if not name:
                continue
            supplier_lookup[name].append({
                "factory_code": _cell_text(row.get("factory_code")),
                "brand": _cell_text(row.get("brand")).lower(),
            })
    return supplier_lookup


def _supplier_export_context(
    record: dict[str, object],
    supplier_lookup: dict[str, list[dict[str, str]]],
) -> dict[str, str]:
    supplier_name = _cell_text(record.get("supplier"))
    candidates = supplier_lookup.get(supplier_name, [])
    if not candidates:
        return {}

    record_brand = _purchase_record_brand(record)
    if record_brand:
        brand_candidates = [candidate for candidate in candidates if candidate.get("brand") == record_brand]
        if brand_candidates:
            for candidate in brand_candidates:
                if candidate.get("factory_code"):
                    return candidate
            return brand_candidates[0]
    for candidate in candidates:
        if candidate.get("factory_code"):
            return candidate
    for candidate in candidates:
        if candidate.get("brand"):
            return candidate
    return candidates[0]


def _purchase_record_export_context(
    record: dict[str, object],
    supplier_lookup: dict[str, list[dict[str, str]]],
) -> dict[str, str]:
    extra_fields = _dict_or_empty(record.get("extra_fields"))
    supplier_name = _cell_text(record.get("supplier"))
    supplier_context = _supplier_export_context(record, supplier_lookup)
    brand = supplier_context.get("brand") or _purchase_record_brand(record)
    if brand == EBLAN_WOMENS_SUPPLIER_BRAND:
        brand = EBLAN_BRAND
    return {
        "document_type": _cell_text(record.get("document_type")),
        "document_number": _first_text(record.get("document_number"), record.get("id")),
        "summary": _cell_text(record.get("summary")),
        "additional_note": _cell_text(record.get("additional_note")),
        "brand": brand,
        "date": _cell_text(record.get("date")),
        "delivery_date": _first_text(extra_fields.get("delivery_date"), extra_fields.get("到货日期")),
        "warehouse_code": _first_text(extra_fields.get("warehouse_code"), extra_fields.get("仓库编号")),
        "warehouse_name": _cell_text(record.get("warehouse")),
        "unit_code": supplier_context.get("factory_code", ""),
        "unit_name": supplier_name,
        "handler_code": _first_text(extra_fields.get("handler_code"), extra_fields.get("职员编号")),
        "handler_name": _cell_text(record.get("handler")),
    }


def _purchase_production_order_title(brand: object) -> str:
    brand_label = PURCHASE_PRODUCTION_ORDER_TITLE_BRAND_LABELS.get(_cell_text(brand).lower())
    return f"赫德电商（{brand_label}）生产采购单" if brand_label else "赫德电商生产采购单"


def _purchase_export_product_name(detail: dict[str, object], product_code: str) -> str:
    archive_name = detail.get("archive_product_name")
    return _first_text(detail.get("product_name") if archive_name is None else archive_name, product_code)


def _purchase_summary_export_rows(
    details: list[dict[str, object]],
    records_by_id: dict[object, dict[str, object]],
    supplier_lookup: dict[str, list[dict[str, str]]],
    *,
    check_cancelled: Callable[[], None] | None = None,
) -> Iterator[list[object]]:
    groups: dict[tuple[object, str], dict[str, object]] = {}
    for detail in details:
        if check_cancelled:
            check_cancelled()
        document_id = detail.get("document_id")
        record = records_by_id.get(document_id)
        if not record:
            continue
        product_code = _cell_text(detail.get("product_code"))
        if not product_code:
            continue
        key = (document_id, product_code)
        if key not in groups:
            detail_extra_fields = _dict_or_empty(detail.get("extra_fields"))
            groups[key] = {
                "record_context": _purchase_record_export_context(record, supplier_lookup),
                "product_code": product_code,
                # Image/style codes serve printing and are often the current
                # SKU. Export the original SKU of the linked archive instead.
                "original_code": _cell_text(detail.get("original_sku")),
                "factory_code": _cell_text(detail_extra_fields.get("factory_code")),
                "product_name": _purchase_export_product_name(detail, product_code),
                "colors": set(),
                "quantity": Decimal("0"),
                "amount": Decimal("0"),
                "arrival_quantity": Decimal("0"),
                "has_arrival_quantity": False,
                "unreceived_quantity": Decimal("0"),
                "has_unreceived_quantity": False,
                "completion_rate": "",
            }

        group = groups[key]
        detail_extra_fields = _dict_or_empty(detail.get("extra_fields"))
        if not group["factory_code"]:
            group["factory_code"] = _cell_text(detail_extra_fields.get("factory_code"))
        color = _first_text(detail.get("color_name"), detail.get("color_spec"))
        if color:
            group["colors"].add(color)
        size_quantities = _dict_or_empty(detail.get("size_quantities"))
        quantity = _purchase_detail_quantity(detail, size_quantities)
        amount = _purchase_detail_amount(detail, quantity)
        group["quantity"] = group["quantity"] + quantity
        group["amount"] = group["amount"] + amount

        arrival_text = _purchase_detail_arrival_text(detail_extra_fields)
        if arrival_text:
            group["arrival_quantity"] = group["arrival_quantity"] + _to_decimal(arrival_text)
            group["has_arrival_quantity"] = True

        unreceived_text = _purchase_detail_unreceived_text(detail_extra_fields)
        if unreceived_text:
            group["unreceived_quantity"] = group["unreceived_quantity"] + _to_decimal(unreceived_text)
            group["has_unreceived_quantity"] = True

        completion_text = _purchase_detail_completion_text(detail_extra_fields)
        if completion_text and not group["completion_rate"]:
            group["completion_rate"] = completion_text

    for group in groups.values():
        if check_cancelled:
            check_cancelled()
        record_context = group["record_context"]
        quantity = group["quantity"]
        amount = group["amount"]
        has_arrival = bool(group["has_arrival_quantity"])
        has_unreceived = bool(group["has_unreceived_quantity"])
        arrival_quantity = group["arrival_quantity"]
        unreceived_quantity = (
            group["unreceived_quantity"]
            if has_unreceived
            else max(quantity - arrival_quantity, Decimal("0")) if has_arrival
            else quantity
        )
        completion_rate = group["completion_rate"] or (
            _fmt_completion_rate(arrival_quantity, quantity) if has_arrival else ""
        )

        yield [
            record_context["document_type"],
            group["product_code"],
            group["original_code"],
            group["factory_code"],
            group["product_name"],
            "、".join(sorted(group["colors"])),
            record_context["document_number"],
            record_context["summary"],
            record_context["additional_note"],
            record_context["date"],
            record_context["delivery_date"],
            record_context["warehouse_name"],
            record_context["unit_code"],
            record_context["unit_name"],
            record_context["handler_name"],
            _fmt_export_decimal(quantity, blank_zero=True),
            _fmt_export_decimal(amount, blank_zero=True),
            _fmt_export_decimal(arrival_quantity, blank_zero=True) if has_arrival else "",
            _fmt_export_decimal(unreceived_quantity, blank_zero=True),
            completion_rate,
        ]


def _append_purchase_size_rows_export(
    worksheet,
    repository,
    details: list[dict[str, object]],
    records_by_id: dict[object, dict[str, object]],
    supplier_lookup: dict[str, list[dict[str, str]]],
    *,
    check_cancelled: Callable[[], None] | None = None,
) -> None:
    worksheet.append(PURCHASE_SIZE_ROW_EXPORT_HEADERS)
    size_labels = _purchase_export_size_labels(details)
    export_profiles = _load_purchase_size_export_profiles(
        repository,
        details,
        records_by_id,
        supplier_lookup,
    )

    groups: dict[tuple[object, str, str, str], dict[str, object]] = {}
    ordered_keys: list[tuple[object, str, str, str]] = []
    for detail in details:
        if check_cancelled:
            check_cancelled()
        document_id = detail.get("document_id")
        record = records_by_id.get(document_id)
        if not record:
            continue
        record_context = _purchase_record_export_context(record, supplier_lookup)
        detail_extra_fields = _dict_or_empty(detail.get("extra_fields"))
        detail_remark = _cell_text(detail.get("remark"))
        product_code = _cell_text(detail.get("product_code"))
        if not product_code:
            continue
        product_name = _purchase_export_product_name(detail, product_code)
        color_barcode = _purchase_color_barcode(product_code, record_context["brand"])
        color_name = _first_text(detail.get("color_name"), detail.get("color_spec"))
        size_quantities = _dict_or_empty(detail.get("size_quantities"))
        detail_quantity = _purchase_detail_quantity(detail, size_quantities)
        detail_amount = _purchase_detail_amount(detail, detail_quantity)
        unit_price = _to_decimal(detail.get("unit_price"))

        size_entries = [
            (size, _to_decimal(size_quantities.get(size)))
            for size in size_labels
            if _to_decimal(size_quantities.get(size)) != 0
        ]
        if not size_entries and detail_quantity != 0:
            size_entries = [("", detail_quantity)]

        arrival_text = _purchase_detail_arrival_text(detail_extra_fields)
        unreceived_text = _purchase_detail_unreceived_text(detail_extra_fields)
        completion_text = _purchase_detail_completion_text(detail_extra_fields)
        detail_arrival_quantity = _to_decimal(arrival_text) if arrival_text else Decimal("0")
        detail_unreceived_quantity = _to_decimal(unreceived_text) if unreceived_text else Decimal("0")

        for size, quantity in size_entries:
            size_text = _cell_text(size)
            key = (document_id, product_code, color_barcode, size_text)
            if key not in groups:
                groups[key] = {
                    "record_context": record_context,
                    "product_code": product_code,
                    "product_name": product_name,
                    "detail_remark": detail_remark,
                    "color_barcode": color_barcode,
                    "color_name": color_name,
                    "size": size_text,
                    "quantity": Decimal("0"),
                    "amount": Decimal("0"),
                    "arrival_quantity": Decimal("0"),
                    "has_arrival_quantity": False,
                    "unreceived_quantity": Decimal("0"),
                    "has_unreceived_quantity": False,
                    "completion_rate": "",
                }
                ordered_keys.append(key)

            group = groups[key]
            if detail_remark and not group.get("detail_remark"):
                group["detail_remark"] = detail_remark
            size_amount = quantity * unit_price if unit_price != 0 else _purchase_prorated_decimal(detail_amount, quantity, detail_quantity)
            group["quantity"] = group["quantity"] + quantity
            group["amount"] = group["amount"] + size_amount
            if arrival_text:
                group["arrival_quantity"] = group["arrival_quantity"] + _purchase_prorated_decimal(detail_arrival_quantity, quantity, detail_quantity)
                group["has_arrival_quantity"] = True
            if unreceived_text:
                group["unreceived_quantity"] = group["unreceived_quantity"] + _purchase_prorated_decimal(detail_unreceived_quantity, quantity, detail_quantity)
                group["has_unreceived_quantity"] = True
            if completion_text and not group["completion_rate"]:
                group["completion_rate"] = completion_text

    for key in ordered_keys:
        if check_cancelled:
            check_cancelled()
        group = groups[key]
        record_context = group["record_context"]
        quantity = group["quantity"]
        has_arrival = bool(group["has_arrival_quantity"])
        has_unreceived = bool(group["has_unreceived_quantity"])
        arrival_quantity = group["arrival_quantity"]
        unreceived_quantity = (
            group["unreceived_quantity"]
            if has_unreceived
            else max(quantity - arrival_quantity, Decimal("0")) if has_arrival
            else quantity
        )
        completion_rate = group["completion_rate"] or (
            _fmt_completion_rate(arrival_quantity, quantity) if has_arrival else ""
        )
        size = group["size"]
        product_size_code, size_barcode = _purchase_size_export_product_code(
            group["product_code"],
            group["color_barcode"],
            size,
            record_context["brand"],
            export_profiles.get((key[0], group["product_code"])),
        )

        worksheet.append([
            record_context["unit_name"],
            product_size_code,
            _fmt_export_decimal(quantity, blank_zero=True),
            record_context["summary"],
            record_context["date"],
            record_context["delivery_date"],
            record_context["warehouse_name"],
            group["product_name"],
            group["color_barcode"],
            group["color_name"],
            size_barcode,
            size,
            product_size_code,
            record_context["document_type"],
            record_context["document_number"],
            group["detail_remark"],
            record_context["unit_name"],
            record_context["unit_code"],
            record_context["handler_name"],
            _fmt_export_decimal(group["amount"], blank_zero=True),
            _fmt_export_decimal(arrival_quantity, blank_zero=True) if has_arrival else "",
            _fmt_export_decimal(unreceived_quantity, blank_zero=True),
            completion_rate,
        ])
    style_excel_worksheet(worksheet, check_cancelled=check_cancelled)


def _short_sheet_title(value: str, fallback: str) -> str:
    title = (value or fallback).strip() or fallback
    for ch in "[]:*?/\\":
        title = title.replace(ch, "-")
    return title[:31] or fallback[:31]


def _purchase_sheet_date(value: object) -> str:
    text = _cell_text(value)
    if not text:
        return ""
    return text.replace("-", ".")


def _purchase_hyphen_date(value: object) -> str:
    text = _normalize_date(_cell_text(value))
    if not text:
        return ""
    try:
        return datetime.fromisoformat(text).strftime("%Y-%m-%d")
    except ValueError:
        pass
    normalized = text.replace("年", "-").replace("月", "-").replace("日", "").replace("/", "-").replace(".", "-")
    parts = [part for part in normalized.split("-") if part]
    if len(parts) == 3 and all(part.isdigit() for part in parts):
        year, month, day = parts
        return f"{int(year):04d}-{int(month):02d}-{int(day):02d}"
    if len(parts) == 3 and parts[0].isdigit() and parts[1].isdigit() and parts[2].split()[0].isdigit():
        year, month, day = parts
        return f"{int(year):04d}-{int(month):02d}-{int(day.split()[0]):02d}"
    if len(normalized) == 8 and normalized.isdigit():
        return f"{normalized[:4]}-{normalized[4:6]}-{normalized[6:]}"
    return normalized


def _purchase_production_size_labels(details: list[dict[str, object]]) -> tuple[str, ...]:
    used_sizes: set[str] = set()
    for detail in details:
        extra_fields = _dict_or_empty(detail.get("extra_fields"))
        saved_size_labels = _cell_text(extra_fields.get("size_labels"))
        if saved_size_labels:
            used_sizes.update(
                size_label
                for size_label in (_cell_text(value) for value in saved_size_labels.split("|"))
                if size_label
            )
        elif _cell_text(extra_fields.get("size_range")):
            used_sizes.update(_parse_purchase_size_range_labels(extra_fields.get("size_range")))
        size_quantities = _dict_or_empty(detail.get("size_quantities"))
        for size in size_quantities:
            size_text = _cell_text(size)
            if size_text:
                used_sizes.add(size_text)
    ordered = [size for size in PURCHASE_EXPORT_SIZE_LABELS if size in used_sizes]
    extra = sorted(size for size in used_sizes if size not in PURCHASE_EXPORT_SIZE_LABELS)
    return tuple(ordered + extra) or ("220", "225", "230", "235", "240", "245", "250")


def _purchase_production_detail_rows(
    details: list[dict[str, object]],
    size_labels: tuple[str, ...],
    delivery_date: str,
    *,
    check_cancelled: Callable[[], None] | None = None,
) -> list[list[object]]:
    rows: list[list[object]] = []
    for detail in details:
        if check_cancelled:
            check_cancelled()
        extra_fields = _dict_or_empty(detail.get("extra_fields"))
        size_quantities = _dict_or_empty(detail.get("size_quantities"))
        quantity = _purchase_detail_quantity(detail, size_quantities)
        unit_price = _to_decimal(detail.get("unit_price"))
        amount = _purchase_detail_amount(detail, quantity)
        product_code = _cell_text(detail.get("product_code"))
        if not product_code and quantity == 0:
            continue
        rows.append([
            product_code,
            _cell_text(extra_fields.get("image_code") or product_code),
            _cell_text(extra_fields.get("factory_code")),
            _cell_text(extra_fields.get("image_code") or extra_fields.get("style_code") or product_code),
            _cell_text(extra_fields.get("inner_color_code")),
            _first_text(detail.get("color_name"), detail.get("color_spec")),
            _cell_text(extra_fields.get("upper_material")),
            _cell_text(extra_fields.get("lining_material")),
            _cell_text(extra_fields.get("outsole_material")),
            _cell_text(extra_fields.get("insole_material")),
            _cell_text(extra_fields.get("shoe_box_spec")),
            *[
                _fmt_export_decimal(
                    _to_decimal(size_quantities.get(size)),
                    blank_zero=size not in size_quantities,
                )
                for size in size_labels
            ],
            _fmt_export_decimal(quantity, blank_zero=True),
            _fmt_export_decimal(unit_price, blank_zero=True),
            _fmt_export_decimal(amount, blank_zero=True),
            _purchase_hyphen_date(_first_text(extra_fields.get("required_delivery_date"), delivery_date)),
            _purchase_sheet_date(_first_text(extra_fields.get("factory_reply_delivery_date"), extra_fields.get("reply_delivery_date"))),
            _cell_text(detail.get("remark")),
        ])
    return rows


def _purchase_production_total_row(
    detail_rows: list[list[object]],
    size_labels: tuple[str, ...],
) -> list[object]:
    fixed_count = len(PURCHASE_PRODUCTION_FIXED_HEADERS)
    quantity_index = fixed_count + len(size_labels)
    amount_index = quantity_index + 2
    row_length = fixed_count + len(size_labels) + len(PURCHASE_PRODUCTION_TAIL_HEADERS)
    total_row: list[object] = [""] * row_length

    for size_offset in range(len(size_labels)):
        col_index = fixed_count + size_offset
        total = sum((_to_decimal(row[col_index]) for row in detail_rows), Decimal("0"))
        total_row[col_index] = _fmt_export_decimal(total, blank_zero=True)

    quantity_total = sum((_to_decimal(row[quantity_index]) for row in detail_rows), Decimal("0"))
    amount_total = sum((_to_decimal(row[amount_index]) for row in detail_rows), Decimal("0"))
    total_row[quantity_index] = _fmt_export_decimal(quantity_total, blank_zero=True)
    total_row[amount_index] = _fmt_export_decimal(amount_total, blank_zero=True)
    return total_row


def _purchase_order_requirements_for_brand(
    brand: str,
    requirement_templates: dict[str, str] | None = None,
) -> str:
    normalized_brand = _cell_text(brand).lower()
    if requirement_templates is not None and normalized_brand in requirement_templates:
        return requirement_templates[normalized_brand]
    return PURCHASE_ORDER_REQUIREMENTS_BY_BRAND.get(normalized_brand, "")


def _append_purchase_production_order_requirements(
    worksheet,
    row_index: int,
    max_col: int,
    requirements: str,
) -> None:
    if not requirements:
        return

    if max_col > 1:
        worksheet.merge_cells(start_row=row_index, start_column=2, end_row=row_index, end_column=max_col)

    line_count = requirements.count("\n") + 1
    worksheet.row_dimensions[row_index].height = min(max(240, line_count * 24), 480)
    worksheet.cell(row=row_index, column=1, value="订单要求")
    worksheet.cell(row=row_index, column=2 if max_col > 1 else 1, value=requirements)

    black_side = Side(style="thin", color="000000")
    black_border = Border(left=black_side, right=black_side, top=black_side, bottom=black_side)
    label_font = Font(name="宋体", size=12, bold=True, color="000000")
    requirement_font = Font(name="宋体", size=12, bold=True, color="000000")
    label_alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    text_alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)

    for col_index in range(1, max_col + 1):
        cell = worksheet.cell(row=row_index, column=col_index)
        cell.border = black_border
        cell.font = requirement_font
        cell.alignment = text_alignment
    worksheet.cell(row=row_index, column=1).font = label_font
    worksheet.cell(row=row_index, column=1).alignment = label_alignment


def _style_purchase_production_spacer_row(worksheet, row_index: int, max_col: int) -> None:
    side = Side(style="thin", color="000000")
    border = Border(left=side, right=side, top=side, bottom=side)
    fill = PatternFill("solid", fgColor="D9EAD3")
    alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    font = Font(name="宋体", size=10)

    worksheet.row_dimensions[row_index].height = 42
    for col_index in range(1, max_col + 1):
        cell = worksheet.cell(row=row_index, column=col_index, value="")
        cell.border = border
        cell.fill = fill
        cell.alignment = alignment
        cell.font = font


def _style_purchase_production_total_row(worksheet, row_index: int, max_col: int) -> None:
    font = Font(name="宋体", size=10, bold=True)
    fill = PatternFill("solid", fgColor="F7F7F7")
    for col_index in range(1, max_col + 1):
        cell = worksheet.cell(row=row_index, column=col_index)
        cell.font = font
        cell.fill = fill


def _style_purchase_production_sheet(
    worksheet, max_row: int, max_col: int, size_start_col: int, tail_start_col: int, *,
    check_cancelled: Callable[[], None] | None = None,
) -> None:
    thin = Side(style="thin", color="000000")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    center = Alignment(horizontal="center", vertical="center", wrap_text=True)
    no_wrap_center = Alignment(horizontal="center", vertical="center", wrap_text=False)
    title_font = Font(name="宋体", size=18, bold=True)
    header_font = Font(name="宋体", size=10, bold=True)
    body_font = Font(name="宋体", size=10)
    red_font = Font(name="宋体", size=10, bold=True, color="FF0000")
    fill = PatternFill("solid", fgColor="F7F7F7")

    worksheet.row_dimensions[1].height = 32
    worksheet.row_dimensions[2].height = 34
    worksheet.row_dimensions[3].height = 34
    worksheet.row_dimensions[4].height = 82
    for row_index in range(5, max_row + 1):
        worksheet.row_dimensions[row_index].height = 42

    for row in worksheet.iter_rows(min_row=1, max_row=max_row, min_col=1, max_col=max_col):
        if check_cancelled:
            check_cancelled()
        for cell in row:
            cell.alignment = center
            cell.border = border
            cell.font = body_font

    for cell in worksheet[1]:
        cell.font = title_font

    for row_index in (2, 3, 4):
        for cell in worksheet[row_index]:
            cell.font = header_font
            cell.fill = fill if row_index == 4 else PatternFill(fill_type=None)

    for col_index in range(tail_start_col + 3, tail_start_col + 5):
        worksheet.cell(row=4, column=col_index).font = red_font
        worksheet.cell(row=4, column=col_index).alignment = Alignment(horizontal="center", vertical="center", wrap_text=True, text_rotation=255)

    for row_index in range(5, max_row + 1):
        for col_index in (1, 2, 3, 4):
            worksheet.cell(row=row_index, column=col_index).alignment = no_wrap_center
        worksheet.cell(row=row_index, column=max_col).alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)

    width_map = {
        1: 16,
        2: 16,
        3: 12,
        4: 16,
        5: 8,
        6: 9,
        7: 9,
        8: 8,
        9: 8,
        10: 8,
        11: 8,
    }
    for col_index in range(1, max_col + 1):
        if col_index == max_col:
            width = 20
        elif col_index in width_map:
            width = width_map[col_index]
        elif size_start_col <= col_index < tail_start_col:
            width = 5
        elif col_index >= tail_start_col:
            width = 7 if col_index < tail_start_col + 3 else 8
        else:
            width = 9
        worksheet.column_dimensions[get_column_letter(col_index)].width = width

    worksheet.freeze_panes = "A5"
    worksheet.sheet_view.showGridLines = False
    worksheet.page_setup.orientation = "landscape"
    worksheet.page_setup.fitToWidth = 1
    worksheet.page_setup.fitToHeight = 0
    worksheet.sheet_properties.pageSetUpPr.fitToPage = True
    worksheet.page_margins.left = 0.2
    worksheet.page_margins.right = 0.2
    worksheet.page_margins.top = 0.3
    worksheet.page_margins.bottom = 0.3


def _append_purchase_production_order_sheet(
    worksheet,
    record: dict[str, object],
    details: list[dict[str, object]],
    supplier_lookup: dict[str, list[dict[str, str]]],
    requirement_templates: dict[str, str] | None = None,
    *,
    check_cancelled: Callable[[], None] | None = None,
) -> None:
    context = _purchase_record_export_context(record, supplier_lookup)
    size_labels = _purchase_production_size_labels(details)
    headers = [*PURCHASE_PRODUCTION_FIXED_HEADERS, *size_labels, *PURCHASE_PRODUCTION_TAIL_HEADERS]
    max_col = len(headers)
    size_start_col = len(PURCHASE_PRODUCTION_FIXED_HEADERS) + 1
    tail_start_col = size_start_col + len(size_labels)

    worksheet.merge_cells(start_row=1, start_column=1, end_row=1, end_column=max_col)
    worksheet.cell(row=1, column=1, value=_purchase_production_order_title(context["brand"]))

    worksheet.merge_cells(start_row=2, start_column=2, end_row=2, end_column=4)
    worksheet.merge_cells(start_row=2, start_column=6, end_row=2, end_column=8)
    worksheet.merge_cells(start_row=2, start_column=10, end_row=2, end_column=min(max_col, 14))
    worksheet.cell(row=2, column=1, value="供货单位")
    worksheet.cell(row=2, column=2, value=context["unit_name"])
    worksheet.cell(row=2, column=5, value="收货仓库")
    worksheet.cell(row=2, column=6, value=context["warehouse_name"])
    worksheet.cell(row=2, column=9, value="订货日期")
    worksheet.cell(row=2, column=10, value=context["date"])

    worksheet.merge_cells(start_row=3, start_column=2, end_row=3, end_column=8)
    worksheet.merge_cells(start_row=3, start_column=10, end_row=3, end_column=min(max_col, 14))
    worksheet.cell(row=3, column=1, value="摘要")
    worksheet.cell(row=3, column=2, value=context["summary"])
    worksheet.cell(row=3, column=9, value="单据编号")
    worksheet.cell(row=3, column=10, value=context["document_number"])
    if max_col >= 15:
        worksheet.cell(row=2, column=15, value="交货日期")
        worksheet.cell(row=2, column=16, value=context["delivery_date"])
        worksheet.cell(row=3, column=15, value="经手人")
        worksheet.cell(row=3, column=16, value=context["handler_name"])
        if max_col >= 16:
            worksheet.merge_cells(start_row=2, start_column=16, end_row=2, end_column=max_col)
            worksheet.merge_cells(start_row=3, start_column=16, end_row=3, end_column=max_col)
    else:
        worksheet.cell(row=2, column=15, value="交货日期")
        worksheet.cell(row=3, column=max_col, value=context["handler_name"])

    for col_index, header in enumerate(headers, start=1):
        worksheet.cell(row=4, column=col_index, value=header)

    detail_rows = _purchase_production_detail_rows(
        details, size_labels, context["delivery_date"], check_cancelled=check_cancelled,
    )
    data_start_row = 5
    for row_offset, row_values in enumerate(detail_rows):
        if check_cancelled:
            check_cancelled()
        for col_index, value in enumerate(row_values, start=1):
            worksheet.cell(row=data_start_row + row_offset, column=col_index, value=value)

    content_last_row = data_start_row + len(detail_rows) - 1
    total_row_index: int | None = None
    if detail_rows:
        total_row_index = data_start_row + len(detail_rows)
        total_row_values = _purchase_production_total_row(detail_rows, size_labels)
        for col_index, value in enumerate(total_row_values, start=1):
            worksheet.cell(row=total_row_index, column=col_index, value=value)
        content_last_row = total_row_index
    else:
        content_last_row = data_start_row
        worksheet.cell(row=content_last_row, column=1, value="暂无明细")
        worksheet.merge_cells(start_row=content_last_row, start_column=1, end_row=content_last_row, end_column=max_col)

    _style_purchase_production_sheet(
        worksheet, content_last_row, max_col, size_start_col, tail_start_col, check_cancelled=check_cancelled,
    )
    for row_index in range(data_start_row, data_start_row + len(detail_rows)):
        worksheet.row_dimensions[row_index].height = 60
    if total_row_index is not None:
        _style_purchase_production_total_row(worksheet, total_row_index, max_col)
    requirements = _purchase_order_requirements_for_brand(context["brand"], requirement_templates)
    if requirements:
        _style_purchase_production_spacer_row(worksheet, content_last_row + 1, max_col)
        _append_purchase_production_order_requirements(worksheet, content_last_row + 2, max_col, requirements)


def _append_purchase_production_order_export(
    workbook: Workbook,
    details: list[dict[str, object]],
    records_by_id: dict[object, dict[str, object]],
    supplier_lookup: dict[str, list[dict[str, str]]],
    requirement_templates: dict[str, str] | None = None,
    *,
    check_cancelled: Callable[[], None] | None = None,
) -> None:
    workbook.remove(workbook.active)
    details_by_document: dict[object, list[dict[str, object]]] = defaultdict(list)
    for detail in details:
        if check_cancelled:
            check_cancelled()
        details_by_document[detail.get("document_id")].append(detail)

    for index, record in enumerate(records_by_id.values(), start=1):
        if check_cancelled:
            check_cancelled()
        title = _short_sheet_title(_first_text(record.get("document_number"), record.get("summary")), f"采购单{index}")
        worksheet = workbook.create_sheet(title)
        _append_purchase_production_order_sheet(
            worksheet,
            record,
            details_by_document.get(record.get("id"), []),
            supplier_lookup,
            requirement_templates,
            check_cancelled=check_cancelled,
        )

    if not records_by_id:
        worksheet = workbook.create_sheet("生产采购单")
        _append_purchase_production_order_sheet(worksheet, {}, [], supplier_lookup, requirement_templates)


def _stream_excel_workbook(workbook: Workbook, filename: str) -> StreamingResponse:
    buf = SpooledTemporaryFile(max_size=4 * 1024 * 1024, mode="w+b")
    try:
        workbook.save(buf)
        size = buf.tell()
    except BaseException:
        buf.close()
        raise
    finally:
        workbook.close()
    buf.seek(0)

    quoted_filename = urllib.parse.quote(filename)

    def chunks():
        try:
            yield from iter(lambda: buf.read(256 * 1024), b"")
        finally:
            buf.close()

    return StreamingResponse(
        chunks(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        background=BackgroundTask(buf.close),
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quoted_filename}",
            "Content-Length": str(size),
            "X-Accel-Buffering": "no",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


def _clean_cancelled_export_workbook(workbook: Workbook) -> None:
    # Saving normally removes the XML files behind write-only worksheets.
    for sheet in workbook.worksheets:
        if not sheet.closed:
            sheet.close()
        sheet._writer.cleanup()


def _build_purchase_order_import_template() -> Workbook:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "采购单导入模板"
    headers = [
        "供应商",
        "商品编码",
        "数量",
        "采购单备注",
        "采购日期",
        "协议到货日期",
        "收货仓库",
        "经办人",
        "附加说明",
    ]
    worksheet.append(headers)
    worksheet.append([
        "说明：供应商必须与供应商管理中的完整名称完全一致（括号、大小写须一致），不匹配时整份文件不导入，也不会自动新增供应商。日期、收货仓库（选填）、单据类型和采购单备注均相同的记录会追加到同一张采购单；任一项不同则新建采购单。商品编码请填写带颜色和尺码的完整商品编码，单价取商品信息档案的工厂出货价，档案缺价时留空。",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
    ])
    worksheet.merge_cells(start_row=2, start_column=1, end_row=2, end_column=len(headers))
    style_excel_worksheet(
        worksheet,
        width_by_header={
            "供应商": 24,
            "商品编码": 24,
            "数量": 10,
            "采购单备注": 36,
            "采购日期": 14,
            "协议到货日期": 14,
            "收货仓库": 18,
            "经办人": 12,
            "附加说明": 18,
        },
        freeze_panes="A2",
        auto_filter=False,
    )
    worksheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}1"
    worksheet.row_dimensions[2].height = 48
    worksheet.cell(row=2, column=1).alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
    return workbook


def _purchase_import_brand(document_type: str) -> str:
    return "cbanner_womens" if "女鞋" in document_type else "cbanner_mens"


def _normalize_purchase_brand(brand: str | None) -> str:
    return str(brand or "").strip().lower()


def _uses_millimeter_purchase_sizes(brand: str | None) -> bool:
    normalized = _normalize_purchase_brand(brand)
    return normalized not in EU_SIZE_BRANDS


def _purchase_size_labels(brand: str | None) -> tuple[str, ...]:
    return MILLIMETER_PURCHASE_SIZE_LABELS if _uses_millimeter_purchase_sizes(brand) else EU_PURCHASE_SIZE_LABELS


def _purchase_size_from_eu(size: str, brand: str | None) -> str:
    if _uses_millimeter_purchase_sizes(brand):
        return PURCHASE_EU_TO_MILLIMETER_SIZE_MAP.get(size, size)
    return size


def _purchase_size_from_millimeter(size_code: str, brand: str | None) -> str:
    if _uses_millimeter_purchase_sizes(brand):
        return size_code
    return PURCHASE_MILLIMETER_SIZE_MAP.get(size_code, size_code)


def _is_purchase_half_size(value: str) -> bool:
    return bool(re.fullmatch(r"(?:3[4-9]|4[0-7])\.5", value))


def _normalize_purchase_combined_size_label(value: object) -> str:
    """Return a canonical combined-size label when both endpoints are known shoe sizes."""
    text = _cell_text(value).replace(" ", "").removesuffix("码")
    match = re.fullmatch(r"(\d{2,3}(?:\.5)?)[-~～－—至/／](\d{2,3}(?:\.5)?)", text)
    if not match:
        return ""
    start, end = match.groups()
    if not all(size in PURCHASE_EXPORT_SIZE_LABELS or _is_purchase_half_size(size) for size in (start, end)):
        return ""
    return f"{start}-{end}"


def _split_purchase_combined_size_code(product_code: str) -> tuple[str, str] | None:
    text = _cell_text(product_code)
    match = re.search(r"[-~～－—至/／](\d{2,3})$", text)
    if not match:
        return None
    end = str(int(match.group(1)))
    prefix = text[:match.start()]
    for start_length in (3, 2):
        if len(prefix) <= start_length:
            continue
        start = prefix[-start_length:]
        size = _normalize_purchase_combined_size_label(f"{start}-{end}")
        base_code = prefix[:-start_length]
        if size and base_code:
            return base_code, size
    return None


def _split_purchase_partial_combined_size_code(product_code: str) -> tuple[str, str] | None:
    """Parse legacy combined-size codes whose trailing endpoint was truncated.

    Some historical workbooks contain values such as ``...0143-`` for a
    ``...01`` color and a ``43-44`` combined size.  The leading endpoint is
    still enough to recover the base product code and map the size group.
    """
    text = _cell_text(product_code)
    for size_length in (2, 3):
        if len(text) <= size_length + 1 or not text.endswith("-"):
            continue
        size = text[-size_length - 1:-1]
        is_eu_size = size_length == 2 and size in EU_PURCHASE_SIZE_LABELS
        is_millimeter_size = size_length == 3 and size in PURCHASE_MILLIMETER_SIZE_MAP
        if not is_eu_size and not is_millimeter_size:
            continue
        base_code = text[:-size_length - 1]
        if base_code:
            return base_code, size
    return None


def _legacy_ni_detail_base_codes(product_codes: Iterable[str]) -> dict[str, str]:
    base_codes = {}
    for code in product_codes:
        if not code.strip().upper().startswith("NI"):
            continue
        combined_size = _split_purchase_combined_size_code(code) or _split_purchase_partial_combined_size_code(code)
        if combined_size is not None:
            base_codes[code] = combined_size[0]
    return base_codes


def _purchase_size_from_code(size_code: str, brand: str | None) -> str:
    if size_code in PURCHASE_MILLIMETER_SIZE_MAP:
        return _purchase_size_from_millimeter(size_code, brand)
    return _purchase_size_from_eu(size_code, brand)


def _load_legacy_ni_combined_detail_profiles(
    connection,
    base_codes_by_legacy_code: dict[str, str],
) -> dict[str, dict[str, str]]:
    """Recover NI color data from the archive for historical combined-size codes."""
    if not base_codes_by_legacy_code:
        return {}

    table = PRODUCT_ARCHIVE_TABLES["ni"]
    rows_by_sku = {
        _cell_text(row.get("sku")): row
        for row in connection.execute(
            sa_select(
                table.c.sku,
                table.c.product_name,
                table.c.color,
                table.c.color_code,
                table.c.raw_payload,
                table.c.extra_fields,
            )
            .where(table.c.sku.in_(set(base_codes_by_legacy_code.values())))
        ).mappings()
    }
    profiles: dict[str, dict[str, str]] = {}
    for legacy_code, base_code in base_codes_by_legacy_code.items():
        row = rows_by_sku.get(base_code)
        if row is None:
            continue
        raw_payload = _dict_or_empty(row.get("raw_payload"))
        extra_fields = _dict_or_empty(row.get("extra_fields"))
        goods_full_name = _first_text(
            extra_fields.get("商品全名"),
            raw_payload.get("商品全名"),
        )
        color_name = _first_text(row.get("color"))
        if goods_full_name.startswith(base_code):
            color_name = _first_text(color_name, goods_full_name[len(base_code):])
        profiles[legacy_code] = {
            "product_code": base_code,
            "product_name": _first_text(goods_full_name, row.get("product_name"), base_code),
            "color_barcode": _first_text(row.get("color_code"), base_code[-2:]),
            "color_name": color_name,
        }
    return profiles


def _purchase_size_header_indexes(headers: list[str]) -> dict[int, str]:
    indexes: dict[int, str] = {}
    for index, value in enumerate(headers):
        size = value.removesuffix("码").strip()
        if size in PURCHASE_EXPORT_SIZE_LABELS or _is_purchase_half_size(size):
            indexes[index] = size
            continue
        combined_size = _normalize_purchase_combined_size_label(size)
        if combined_size:
            indexes[index] = combined_size
    return indexes


def _normalize_imported_purchase_size_label(size: object, brand: str | None) -> str:
    return _normalize_purchase_combined_size_label(size) or _purchase_size_from_millimeter(_cell_text(size), brand)


def _purchase_import_doc_field_indexes(headers: list[str]) -> dict[int, str]:
    return {
        index: field
        for index, value in enumerate(headers)
        for field, aliases in PURCHASE_IMPORT_DOC_FIELD_ALIASES.items()
        if value in aliases
    }


def _purchase_import_doc_fields_from_values(values: object, indexes: dict[int, str]) -> dict[str, str]:
    if not isinstance(values, (list, tuple)):
        return {}
    fields: dict[str, str] = {}
    for index, field in indexes.items():
        raw_value = values[index] if index < len(values) else None
        if field in {"date", "delivery_date"}:
            text = _normalize_date(raw_value) or ""
        else:
            text = _cell_text(raw_value)
        if text:
            fields[field] = text
    return fields


def _read_purchase_import_rows(content: bytes) -> tuple[list[dict[str, object]], str]:
    if content[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        return _read_purchase_import_rows_xls(content)
    try:
        workbook = load_workbook(io.BytesIO(content), data_only=True, read_only=True)
    except Exception as error:
        raise HTTPException(status_code=400, detail="Excel 文件格式无法读取，请使用 .xlsx/.xlsm，或确认 .xls 文件未损坏") from error
    try:
        worksheet = workbook.active
        if worksheet is None:
            return [], ""
        header_index = None
        code_index = None
        qty_index = None
        unit_price_index = None
        size_indexes: dict[int, str] = {}
        extra_indexes: dict[int, str] = {}
        doc_field_indexes: dict[int, str] = {}
        iterator = worksheet.iter_rows(values_only=True)
        for row_number, row in enumerate(iterator):
            headers = [_cell_text(value).replace("\n", "").replace("\r", "") for value in row]
            code_index = next((index for index, value in enumerate(headers) if value in PURCHASE_ORDER_IMPORT_CODE_HEADERS), None)
            qty_index = next((index for index, value in enumerate(headers) if value == "数量"), None)
            unit_price_index = next((index for index, value in enumerate(headers) if value == "单价"), None)
            doc_field_indexes = _purchase_import_doc_field_indexes(headers)
            extra_indexes = {
                index: key
                for index, value in enumerate(headers)
                for key, label in PURCHASE_DETAIL_EXTRA_FIELDS.items()
                if value == label.replace("\n", "")
            }
            size_indexes = _purchase_size_header_indexes(headers)
            if code_index is not None and (qty_index is not None or size_indexes):
                header_index = row_number
                break
            if row_number >= 29:
                break
        if header_index is None or code_index is None or (qty_index is None and not size_indexes):
            raise HTTPException(status_code=400, detail="Excel 中需要包含 商品编码/货品编码/商品编号/商品货号/货号，以及 数量 或尺码数量列")

        parsed_rows: list[dict[str, object]] = []
        empty_streak = 0
        for row_number, row in enumerate(iterator, start=header_index + 2):
            product_code = _cell_text(row[code_index] if code_index < len(row) else None)
            quantity = _cell_text(row[qty_index] if qty_index is not None and qty_index < len(row) else None)
            unit_price = _cell_text(row[unit_price_index] if unit_price_index is not None and unit_price_index < len(row) else None)
            remark = ""
            size_quantities = {
                size: _cell_text(row[index] if index < len(row) else None)
                for index, size in size_indexes.items()
                if _cell_text(row[index] if index < len(row) else None)
            }
            extra_fields = {
                key: _cell_text(row[index] if index < len(row) else None)
                for index, key in extra_indexes.items()
                if _cell_text(row[index] if index < len(row) else None) or key == "inner_color_code"
            }
            is_total_row = not product_code and any(_cell_text(value) in {"合计", "总计", "小计"} for value in row)
            if (quantity or size_quantities) and not is_total_row:
                if not quantity and size_quantities:
                    quantity = _fmt_decimal(sum((_to_decimal(value) for value in size_quantities.values()), Decimal("0")))
                parsed_rows.append({
                    "source_row_number": row_number,
                    "product_code": product_code,
                    "quantity": quantity,
                    "unit_price": unit_price,
                    "remark": remark,
                    "size_quantities": size_quantities,
                    "extra_fields": extra_fields,
                    **_purchase_import_doc_fields_from_values(row, doc_field_indexes),
                })
                empty_streak = 0
            elif not any(_cell_text(value) for value in row):
                empty_streak += 1
                if empty_streak >= 50:
                    break
            else:
                empty_streak = 0
        return parsed_rows, worksheet.title
    finally:
        workbook.close()


def _read_purchase_import_rows_xls(content: bytes) -> tuple[list[dict[str, object]], str]:
    try:
        workbook = xlrd.open_workbook(file_contents=content)
    except Exception as error:
        raise HTTPException(status_code=400, detail="Excel .xls 文件无法读取，请另存为 .xlsx 后重试") from error
    if workbook.nsheets == 0:
        return [], ""
    worksheet = workbook.sheet_by_index(0)
    code_index = None
    qty_index = None
    unit_price_index = None
    size_indexes: dict[int, str] = {}
    extra_indexes: dict[int, str] = {}
    doc_field_indexes: dict[int, str] = {}
    data_start_row = 0
    for row_index in range(min(worksheet.nrows, 30)):
        headers = [_cell_text(value).replace("\n", "").replace("\r", "") for value in worksheet.row_values(row_index)]
        code_index = next((index for index, value in enumerate(headers) if value in PURCHASE_ORDER_IMPORT_CODE_HEADERS), None)
        qty_index = next((index for index, value in enumerate(headers) if value == "数量"), None)
        unit_price_index = next((index for index, value in enumerate(headers) if value == "单价"), None)
        doc_field_indexes = _purchase_import_doc_field_indexes(headers)
        extra_indexes = {
            index: key
            for index, value in enumerate(headers)
            for key, label in PURCHASE_DETAIL_EXTRA_FIELDS.items()
            if value == label.replace("\n", "")
        }
        size_indexes = _purchase_size_header_indexes(headers)
        if code_index is not None and (qty_index is not None or size_indexes):
            data_start_row = row_index + 1
            break
    if code_index is None or (qty_index is None and not size_indexes):
        raise HTTPException(status_code=400, detail="Excel 中需要包含 商品编码/货品编码/商品编号/商品货号/货号，以及 数量 或尺码数量列")

    parsed_rows: list[dict[str, object]] = []
    empty_streak = 0
    for row_index in range(data_start_row, worksheet.nrows):
        values = worksheet.row_values(row_index)
        product_code = _cell_text(values[code_index] if code_index < len(values) else None)
        quantity = _cell_text(values[qty_index] if qty_index is not None and qty_index < len(values) else None)
        unit_price = _cell_text(values[unit_price_index] if unit_price_index is not None and unit_price_index < len(values) else None)
        remark = ""
        size_quantities = {
            size: _cell_text(values[index] if index < len(values) else None)
            for index, size in size_indexes.items()
            if _cell_text(values[index] if index < len(values) else None)
        }
        extra_fields = {
            key: _cell_text(values[index] if index < len(values) else None)
            for index, key in extra_indexes.items()
            if _cell_text(values[index] if index < len(values) else None) or key == "inner_color_code"
        }
        is_total_row = not product_code and any(_cell_text(value) in {"合计", "总计", "小计"} for value in values)
        if (quantity or size_quantities) and not is_total_row:
            if not quantity and size_quantities:
                quantity = _fmt_decimal(sum((_to_decimal(value) for value in size_quantities.values()), Decimal("0")))
            parsed_rows.append({
                "source_row_number": row_index + 1,
                "product_code": product_code,
                "quantity": quantity,
                "unit_price": unit_price,
                "remark": remark,
                "size_quantities": size_quantities,
                "extra_fields": extra_fields,
                **_purchase_import_doc_fields_from_values(values, doc_field_indexes),
            })
            empty_streak = 0
        elif not any(_cell_text(value) for value in values):
            empty_streak += 1
            if empty_streak >= 50:
                break
        else:
            empty_streak = 0
    return parsed_rows, worksheet.name


def _load_color_barcodes(connection, brand: str | None = None) -> list[tuple[str, str]]:
    statement = sa_select(COLOR_BARCODE_TABLE.c.color_barcode, COLOR_BARCODE_TABLE.c.color_name)
    if brand:
        statement = statement.where(COLOR_BARCODE_TABLE.c.brand == brand)
    rows = connection.execute(
        statement
    ).all()
    return sorted(
        [(str(row[0]), str(row[1])) for row in rows if row[0] and row[1]],
        key=lambda item: len(item[0]),
        reverse=True,
    )


def _lookup_color_name_by_tail(connection, product_code: str, brand: str | None = None) -> tuple[str, str]:
    color_barcode = _purchase_color_barcode(product_code, brand)
    if not color_barcode:
        return "", ""
    row = connection.execute(
        sa_select(COLOR_BARCODE_TABLE.c.color_name)
        .where(COLOR_BARCODE_TABLE.c.color_barcode == color_barcode)
        .order_by(COLOR_BARCODE_TABLE.c.brand)
        .limit(1)
    ).first()
    return color_barcode, _cell_text(row[0] if row else None)


def _purchase_detail_color_values(
    product_info: dict[str, object],
    fallback_color_barcode: object = "",
    fallback_color_name: object = "",
) -> tuple[str, str]:
    return (
        _first_text(product_info.get("color_barcode"), product_info.get("color_code"), fallback_color_barcode),
        _first_text(product_info.get("color_name"), product_info.get("color"), fallback_color_name),
    )


def _split_purchase_size_code(product_code: str, brand: str) -> tuple[str, str]:
    normalized_brand = _normalize_product_archive_brand(brand)
    combined_size = _split_purchase_combined_size_code(product_code)
    if combined_size:
        return combined_size
    partial_combined_size = _split_purchase_partial_combined_size_code(product_code)
    if partial_combined_size:
        base_code, size_code = partial_combined_size
        return base_code, _purchase_size_from_code(size_code, brand)
    if normalized_brand in COLOR_CODED_EU_SIZE_BRANDS and len(product_code) >= 4:
        size_code = product_code[-2:]
        if size_code in COLOR_CODED_EU_SIZE_LABELS:
            return product_code[:-4], size_code
    if len(product_code) >= 3:
        size_code = product_code[-3:]
        if size_code in PURCHASE_MILLIMETER_SIZE_MAP:
            return product_code[:-3], _purchase_size_from_millimeter(size_code, brand)
    if len(product_code) >= 2:
        size_code = product_code[-2:]
        if size_code in EU_PURCHASE_SIZE_LABELS:
            return product_code[:-2], _purchase_size_from_eu(size_code, brand)
        size = PURCHASE_SIZE_CODE_MAPS.get(brand, {}).get(size_code)
        if size:
            return product_code[:-2], _purchase_size_from_eu(size, brand)
    return product_code, ""


def _split_purchase_product_code(product_code: str, color_barcodes: list[tuple[str, str]], brand: str) -> tuple[str, str, str, str, str]:
    if len(product_code) < 3:
        return product_code, product_code, "", "", ""
    combined_size = _split_purchase_combined_size_code(product_code)
    if combined_size:
        style_color_code, size = combined_size
        color_barcode = _purchase_color_barcode(style_color_code, brand)
        color_name = next((name for barcode, name in color_barcodes if barcode == color_barcode), "")
        return style_color_code, style_color_code, color_barcode, color_name, size
    partial_combined_size = _split_purchase_partial_combined_size_code(product_code)
    if partial_combined_size:
        style_color_code, size_code = partial_combined_size
        color_barcode = _purchase_color_barcode(style_color_code, brand)
        color_name = next((name for barcode, name in color_barcodes if barcode == color_barcode), "")
        return (
            style_color_code,
            style_color_code,
            color_barcode,
            color_name,
            _purchase_size_from_code(size_code, brand),
        )
    if _normalize_product_archive_brand(brand) in COLOR_CODED_EU_SIZE_BRANDS and len(product_code) >= 5:
        size_code = product_code[-2:]
        if size_code in COLOR_CODED_EU_SIZE_LABELS:
            original_sku = product_code[:-4]
            color_barcode = product_code[-4:-2]
            color_name = next((name for barcode, name in color_barcodes if barcode == color_barcode), "")
            return original_sku, original_sku, color_barcode, color_name, size_code
    if len(product_code) >= 5:
        raw_size_code = product_code[-3:]
        if raw_size_code in PURCHASE_MILLIMETER_SIZE_MAP:
            if str(brand or "").strip().lower() == "smiley":
                style_color_code = product_code[:-3]
                color_barcode = _purchase_color_barcode(style_color_code, brand)
                color_name = next((name for barcode, name in color_barcodes if barcode == color_barcode), "")
                return style_color_code, style_color_code, color_barcode, color_name, _purchase_size_from_millimeter(raw_size_code, brand)
            original_sku = product_code[:-5]
            color_barcode = product_code[-5:-3]
            color_name = next((name for barcode, name in color_barcodes if barcode == color_barcode), "")
            return original_sku, original_sku, color_barcode, color_name, _purchase_size_from_millimeter(raw_size_code, brand)
    style_color_code, size = _split_purchase_size_code(product_code, brand)
    color_barcode = _purchase_color_barcode(style_color_code, brand)
    color_name = next((name for barcode, name in color_barcodes if barcode == color_barcode), "")
    return style_color_code, style_color_code, color_barcode, color_name, size


def _split_color_from_style_code(style_color_code: str, color_barcodes: list[tuple[str, str]]) -> tuple[str, str]:
    for color_barcode, color_name in color_barcodes:
        if style_color_code.endswith(color_barcode):
            return color_barcode, color_name
    return "", ""


def _merge_product_info(target: dict[str, object], values: dict[str, object]) -> None:
    for key, value in values.items():
        if value not in (None, "") and not target.get(key):
            target[key] = value


def _parse_purchase_size_range_labels(size_range: object) -> tuple[str, ...]:
    import re

    text = _cell_text(size_range)
    if not text:
        return ()

    range_match = re.search(r"(\d+(?:\.\d+)?)\s*[-~至]\s*(\d+(?:\.\d+)?)", text)
    if range_match:
        start_text, end_text = range_match.groups()
        start = Decimal(start_text)
        end = Decimal(end_text)
        if start <= end:
            step = Decimal("5") if end >= 100 else Decimal("1")
            values: list[str] = []
            current = start
            while current <= end:
                values.append(_fmt_decimal(current))
                current += step
            if values and Decimal(values[-1]) == end:
                return tuple(values)

    tokens = [
        token.strip()
        for token in re.split(r"[,，、/／|\s]+", text)
        if token.strip()
    ]
    return tuple(dict.fromkeys(tokens))


def _purchase_size_labels_for_range(connection, size_range: object) -> tuple[str, ...]:
    normalized_range = _cell_text(size_range)
    if not normalized_range:
        return ()

    rows = connection.execute(
        sa_select(SIZE_GROUP_ITEMS_TABLE.c.size_name)
        .select_from(
            SIZE_GROUP_ITEMS_TABLE.join(
                SIZE_GROUPS_TABLE,
                SIZE_GROUP_ITEMS_TABLE.c.size_group_id == SIZE_GROUPS_TABLE.c.id,
            )
        )
        .where(SIZE_GROUPS_TABLE.c.name == normalized_range)
        .order_by(SIZE_GROUP_ITEMS_TABLE.c.sort_order, SIZE_GROUP_ITEMS_TABLE.c.id)
    ).scalars()
    labels = tuple(_cell_text(value) for value in rows if _cell_text(value))
    return labels or _parse_purchase_size_range_labels(normalized_range)


def _extract_color_name_from_text(*values: object) -> str:
    for value in values:
        text = _cell_text(value)
        if not text:
            continue
        for separator in ("/", "／", "-", " ", "　"):
            if separator in text:
                candidate = text.rsplit(separator, 1)[-1].strip()
                if candidate:
                    return candidate
        return text
    return ""


def _purchase_product_lookup_candidates(product_code: object, brand: str) -> tuple[str, ...]:
    raw_code = _cell_text(product_code)
    if not raw_code:
        return ()
    # These are database search keys, not a barcode interpretation. Archive
    # matching below decides the split from the product's rule and size group.
    # Both supported rules start with the complete goods code. Searching its
    # possible prefixes also supports custom color/size barcode lengths and
    # combined sizes without assuming where either component starts.
    return tuple(raw_code[:length] for length in range(len(raw_code), 0, -1))


def _legacy_purchase_product_lookup_candidates(product_code: object, brand: str) -> tuple[str, ...]:
    raw_code = _cell_text(product_code)
    if not raw_code:
        return ()
    stripped_code, _ = _split_purchase_size_code(raw_code, brand)
    return tuple(dict.fromkeys((raw_code, stripped_code, *(
        raw_code[:-length] for length in (2, 3, 5, 4) if len(raw_code) > length
    ))))


def _purchase_archive_candidates(product_info: dict[str, object]) -> tuple[dict[str, object], ...]:
    # Several archive rows may share an original SKU. Keep their colors,
    # size groups and identities separate until the full barcode is checked.
    candidates = product_info.get("_archive_candidates")
    return candidates if isinstance(candidates, tuple) else (product_info,)


def _purchase_product_lookup_infos(product_lookup: dict[str, dict[str, object]]) -> Iterator[dict[str, object]]:
    for product_info in product_lookup.values():
        yield from _purchase_archive_candidates(product_info)


def _matched_purchase_product_info(
    product_lookup: dict[str, dict[str, object]],
    brand: str,
    *product_codes: object,
    size_group_items_by_range: dict[str, tuple[tuple[str, str], ...]],
) -> dict[str, object]:
    for product_code in product_codes:
        raw_code = _cell_text(product_code)
        exact_info = product_lookup.get(raw_code) or {}
        if exact_info.get("_archive_matched") and _cell_text(exact_info.get("_archive_sku")) == raw_code:
            return exact_info
        archive_matches: dict[tuple[str, str], dict[str, object]] = {}
        for candidate in _purchase_product_lookup_candidates(raw_code, brand):
            for info in _purchase_archive_candidates(product_lookup.get(candidate) or {}):
                if not info.get("_archive_matched"):
                    continue
                archive_codes = {
                    _cell_text(info.get("_archive_sku")),
                    _cell_text(info.get("_archive_original_sku")),
                } - {""}
                if raw_code in archive_codes or _purchase_product_code_matches_archive(
                    info, raw_code, brand,
                    size_group_items_by_range.get(_cell_text(info.get("size_range")), ()),
                ):
                    key = (
                        _cell_text(info.get("_archive_table")),
                        _first_text(info.get("_archive_product_id"), info.get("_archive_sku")),
                    )
                    archive_matches[key] = info
        if len(archive_matches) == 1:
            return next(iter(archive_matches.values()))
        if archive_matches:
            # A barcode that identifies multiple products needs archive
            # maintenance; candidate order must never choose its identity.
            return {}

    fallback: dict[str, object] = {}
    for product_code in product_codes:
        for candidate in _legacy_purchase_product_lookup_candidates(product_code, brand):
            product_info = product_lookup.get(candidate)
            if product_info and product_info.get("_archive_matched"):
                continue
            if product_info and not fallback:
                fallback = product_info
            if product_info and _cell_text(product_info.get("size_range")):
                return product_info
    return fallback


def _purchase_product_code_matches_archive(
    product_info: dict[str, object],
    raw_code: str,
    brand: str,
    size_group_items: tuple[tuple[str, str], ...],
) -> bool:
    return bool(_purchase_archive_size_from_product_code(product_info, raw_code, size_group_items))


def _purchase_archive_size_from_product_code(
    product_info: dict[str, object],
    raw_code: str,
    size_group_items: tuple[tuple[str, str], ...],
) -> str:
    if not product_info.get("_archive_matched") or not raw_code:
        return ""

    archive_sku = _first_text(product_info.get("_archive_sku"), product_info.get("_archive_original_sku"))
    archive_original_sku = _first_text(product_info.get("_archive_original_sku"), archive_sku)
    goods_codes = tuple(dict.fromkeys(code for code in (archive_sku, archive_original_sku) if code))
    color_code = _first_text(product_info.get("color_code"), product_info.get("color_barcode"))
    barcode_rule = product_info.get("barcode_build_rule")
    size_items = size_group_items
    if not size_items:
        size_range = _cell_text(product_info.get("size_range"))
        size_labels = _parse_purchase_size_range_labels(size_range) if size_range else PURCHASE_EXPORT_SIZE_LABELS
        size_items = tuple((size, size) for size in size_labels)
    for goods_code in goods_codes:
        prefix = build_product_size_code(goods_code, color_code, "", barcode_rule)
        if not raw_code.startswith(prefix):
            continue
        size_code = raw_code[len(prefix):]
        if not size_code:
            continue
        for size_name, size_barcode in size_items:
            if size_code in {_cell_text(size_barcode), _cell_text(size_name)}:
                return _first_text(size_name, size_barcode)
    return ""


PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE = 5000


def _load_purchase_order_archive_candidates(connection, product_codes):
    """Search every active archive in bounded batches, without price-table scans."""
    keys = sorted({key for code in product_codes for key in _purchase_product_lookup_candidates(code, "")})
    combined = defaultdict(list)
    seen_tables = set()
    for brand in _product_archive_brand_codes(connection):
        table = _product_archive_table_for_brand(connection, brand)
        if table is None or table.name in seen_tables:
            continue
        seen_tables.add(table.name)
        for offset in range(0, len(keys), PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE):
            batch = keys[offset:offset + PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE]
            batch_keys = set(batch)
            candidates = defaultdict(list)
            rows = connection.execute(sa_select(
                table.c.id, table.c.sku, table.c.original_sku, table.c.color_code,
                table.c.barcode_build_rule, table.c.size_range,
            ).where(
                or_(table.c.sku.in_(batch), table.c.original_sku.in_(batch)),
                table.c.deleted_at.is_(None),
            ).order_by(desc(table.c.updated_at), desc(table.c.id))).mappings()
            for row in rows:
                info = {
                    "_archive_matched": True, "_archive_brand": _normalize_product_archive_brand(brand),
                    "_archive_table": table.name, "_archive_product_id": int(row["id"]),
                    "_archive_sku": _cell_text(row["sku"]),
                    "_archive_original_sku": _cell_text(row["original_sku"]),
                    "color_code": _cell_text(row["color_code"]),
                    "barcode_build_rule": _cell_text(row["barcode_build_rule"]),
                    "size_range": _cell_text(row["size_range"]),
                }
                for key in {info["_archive_sku"], info["_archive_original_sku"]} & batch_keys:
                    candidates[key].append(info)
            for key, infos in candidates.items():
                # Canonical goods codes take priority over aliases within an
                # archive. Across archives every valid identity must be checked.
                exact = [info for info in infos if info["_archive_sku"] == key]
                combined[key].extend(exact or infos)
    return combined


def _prepare_purchase_order_archive_context(repository, batches, *, require_full_code=True, enrich=True):
    """Resolve barcodes independently of supplier/warehouse/header brands."""
    codes = {
        _cell_text(row.get("product_code")) for rows, _ in batches for row in rows
        if _to_decimal(row.get("quantity")) != 0
    }
    with repository.engine.connect() as connection:
        candidates = _load_purchase_order_archive_candidates(connection, codes)
        sizes = _load_purchase_size_group_items(connection, {
            info["size_range"] for infos in candidates.values() for info in infos if info["size_range"]
        })
        resolved = {}
        reasons = {}
        for code in codes:
            infos = {
                (info["_archive_table"], info["_archive_product_id"]): info
                for key in _purchase_product_lookup_candidates(code, "") for info in candidates.get(key, ())
            }
            matches = [info for info in infos.values() if (
                not require_full_code and code in {info["_archive_sku"], info["_archive_original_sku"]}
            ) or _purchase_product_code_matches_archive(
                info, code, info["_archive_brand"], sizes.get(info["size_range"], ()),
            )]
            if len(matches) == 1:
                resolved[code] = matches[0]
            elif len(matches) > 1:
                reasons[code] = "商品编码对应多个商品档案，无法唯一匹配，请联系商品部核对货号、颜色和条码规则"
            elif not code:
                reasons[code] = "商品编码不能为空"
            elif not infos:
                reasons[code] = "未匹配到商品信息档案（商品不存在或已删除），请联系商品部维护"
            elif require_full_code and any(code in {
                info["_archive_sku"], info["_archive_original_sku"],
            } for info in infos.values()):
                reasons[code] = "采购单需填写包含尺码的完整商品编码，请按商品档案条码构成逻辑填写"
            else:
                reasons[code] = "商品编码不符合档案条码构成逻辑，请联系商品部核对货号、颜色和尺码"

        def validation_errors():
            return [{
                "row_number": row.get("source_row_number"), "product_code": code,
                "brand": "", "summary": summary, "reason": reasons[code],
            } for rows, summary in batches for row in rows
                if _to_decimal(row.get("quantity")) != 0
                if (code := _cell_text(row.get("product_code"))) in reasons]

        raise_product_import_errors(validation_errors())
        if not enrich:
            return [], resolved, sizes

        # Load full archive fields only for the brands and products matched.
        codes_by_brand = defaultdict(set)
        for code, info in resolved.items():
            codes_by_brand[info["_archive_brand"]].add(code)
        for brand, brand_codes in codes_by_brand.items():
            lookup = _load_purchase_product_lookup(connection, brand, brand_codes, archive_only=True)
            for code in brand_codes:
                info = resolved[code]
                match = next((candidate
                    for key in _purchase_product_lookup_candidates(code, brand)
                    for candidate in _purchase_archive_candidates(lookup.get(key) or {})
                    if candidate.get("_archive_table") == info["_archive_table"]
                    and candidate.get("_archive_product_id") == info["_archive_product_id"]
                ), None)
                if match is None:
                    reasons[code] = "商品档案已发生变化，请重新预检查；如仍未匹配请联系商品部"
                else:
                    resolved[code] = match
        raise_product_import_errors(validation_errors())
        return _load_color_barcodes(connection), resolved, sizes


def _load_purchase_product_lookup(
    connection, brand: str, product_codes: set[str], *, archive_only: bool = False,
) -> dict[str, dict[str, object]]:
    expanded_codes = sorted({
        candidate
        for code in product_codes
        for candidate in _purchase_product_lookup_candidates(code, brand)
    })
    lookup: dict[str, dict[str, object]] = {}
    # Both SKU columns bind the candidates separately. Bound the expanded set,
    # not the input rows, to stay below PostgreSQL's 65,535-parameter limit.
    for offset in range(0, len(expanded_codes), PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE):
        codes = set(expanded_codes[offset:offset + PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE])
        lookup.update(_load_purchase_product_lookup_batch(connection, brand, codes, archive_only=archive_only))
    return lookup


def _inventory_import_lookup_codes(codes: set[str]) -> set[str]:
    return codes | {code.upper() for code in codes}


def _load_document_product_prices(connection, codes, lookup):
    price_statement = (
        sa_select(
            JST_PRICE_TABLE.c.goods_code,
            JST_PRICE_TABLE.c.goods_full_name,
            JST_PRICE_TABLE.c.preset_price,
        )
        .where(JST_PRICE_TABLE.c.goods_code.in_(codes))
        .order_by(JST_PRICE_TABLE.c.source_date_value.desc().nulls_last(), desc(JST_PRICE_TABLE.c.updated_at), desc(JST_PRICE_TABLE.c.id))
    )
    for row in connection.execute(price_statement).mappings():
        code = str(row.get("goods_code") or "").strip()
        if not code or code not in lookup:
            continue
        price = _purchase_lookup_preset_price(row.get("preset_price"))
        product_name = str(row.get("goods_full_name") or "").strip()
        if product_name and not lookup[code].get("product_name"):
            lookup[code]["product_name"] = product_name
        if price not in (None, "") and not lookup[code].get("unit_price"):
            lookup[code]["unit_price"] = price


def _load_purchase_product_lookup_batch(
    connection, brand: str, codes: set[str], *, archive_only: bool = False,
) -> dict[str, dict[str, object]]:
    # Each batch owns disjoint lookup keys so aliases cannot override a
    # different batch's source ordering.
    lookup: dict[str, dict[str, object]] = {code: {} for code in codes}
    if not archive_only:
        _load_document_product_prices(connection, codes, lookup)

    product_table = _product_archive_table_for_brand(connection, brand)
    if product_table is not None:
        archive_candidates: dict[str, list[dict[str, object]]] = defaultdict(list)
        for row in connection.execute(
            sa_select(
                product_table.c.id,
                product_table.c.sku,
                product_table.c.original_sku,
                product_table.c.product_name,
                product_table.c.cost,
                product_table.c.color,
                product_table.c.color_code,
                product_table.c.barcode_build_rule,
                product_table.c.factory_sku,
                product_table.c.upper_material,
                product_table.c.lining_material,
                product_table.c.outsole_material,
                product_table.c.insole_material,
                product_table.c.shoe_box_spec,
                product_table.c.execution_standard,
                product_table.c.remark,
                product_table.c.size_range,
                product_table.c.extra_fields,
            )
            .where(or_(
                product_table.c.sku.in_(codes),
                product_table.c.original_sku.in_(codes),
            ))
            .where(product_table.c.deleted_at.is_(None))
            .order_by(desc(product_table.c.updated_at), desc(product_table.c.id))
        ).mappings():
            for code_key in ("sku", "original_sku"):
                code = str(row.get(code_key) or "").strip()
                if not code or code not in lookup:
                    continue
                candidates = archive_candidates[code]
                exact_sku = _cell_text(row.get("sku")) == code
                if candidates and _cell_text(candidates[0].get("_archive_sku")) == code:
                    # A canonical SKU must never be overwritten by another
                    # product using that SKU as its original-code alias.
                    continue
                if exact_sku:
                    candidates.clear()
                product_info = dict(lookup[code])
                product_color = _cell_text(row.get("color"))
                product_color_code = _cell_text(row.get("color_code"))
                if product_color:
                    product_info["color_name"] = product_color
                    product_info["color"] = product_color
                if product_color_code:
                    product_info["color_barcode"] = product_color_code
                    product_info["color_code"] = product_color_code
                product_info["_archive_matched"] = True
                product_info["_archive_product_id"] = int(row["id"])
                product_info["_archive_brand"] = _normalize_product_archive_brand(brand)
                product_info["_archive_table"] = product_table.name
                product_info["_archive_sku"] = _cell_text(row.get("sku"))
                product_info["_archive_original_sku"] = _cell_text(row.get("original_sku"))
                product_info["_archive_factory_price"] = row.get("cost")
                product_info["barcode_build_rule"] = _cell_text(row.get("barcode_build_rule"))
                # The current archive owns this field; do not borrow it from
                # older records or a different product alias.
                product_info["execution_standard"] = _cell_text(row.get("execution_standard"))
                product_info["remark"] = _cell_text(row.get("remark"))
                archive_name = _cell_text(row.get("product_name"))
                if archive_name or archive_only:
                    product_info["product_name"] = archive_name
                gender_costs = _dict_or_empty(row.get("extra_fields")).get(GENDER_COSTS_FIELD)
                if gender_costs and not product_info.get(GENDER_COSTS_FIELD):
                    product_info[GENDER_COSTS_FIELD] = gender_costs
                fallback_fields = {
                    "original_goods_code": _cell_text(row.get("original_sku")),
                    **{target: _cell_text(row.get(source))
                       for source, target in PURCHASE_PRODUCT_EXTRA_FIELD_MAPPING.items()},
                    "size_range": _cell_text(row.get("size_range")),
                }
                _merge_product_info(product_info, fallback_fields)
                candidates.append(product_info)
        product_ids = sorted({
            int(item["_archive_product_id"])
            for candidates in archive_candidates.values()
            for item in candidates
        })
        identity_ids: dict[int, int] = {}
        for offset in range(0, len(product_ids), PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE):
            identity_rows = connection.execute(
                sa_select(
                    PRODUCT_ARCHIVE_IDENTITY_TABLE.c.source_product_id,
                    PRODUCT_ARCHIVE_IDENTITY_TABLE.c.id,
                )
                .where(
                    PRODUCT_ARCHIVE_IDENTITY_TABLE.c.source_table == product_table.name,
                    PRODUCT_ARCHIVE_IDENTITY_TABLE.c.source_product_id.in_(
                        product_ids[offset:offset + PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE],
                    ),
                )
            )
            identity_ids.update((int(source_id), int(identity_id)) for source_id, identity_id in identity_rows)
        for code, candidates in archive_candidates.items():
            for item in candidates:
                product_id = int(item["_archive_product_id"])
                if product_id in identity_ids:
                    item["_archive_identity_id"] = identity_ids[product_id]
            lookup[code] = dict(candidates[0])
            if len(candidates) > 1:
                lookup[code]["_archive_candidates"] = tuple(candidates)
    if not archive_only and brand == "smiley":
        for row in connection.execute(
            sa_select(
                SMILEY_FINE_TABLE.c.sku,
                SMILEY_FINE_TABLE.c.original_sku,
                SMILEY_FINE_TABLE.c.factory_code,
                SMILEY_FINE_TABLE.c.factory_sku,
                SMILEY_FINE_TABLE.c.cost,
                SMILEY_FINE_TABLE.c.product_name,
                SMILEY_FINE_TABLE.c.barcode,
                SMILEY_FINE_TABLE.c.upper_material,
                SMILEY_FINE_TABLE.c.lining_material,
                SMILEY_FINE_TABLE.c.outsole_material,
                SMILEY_FINE_TABLE.c.insole_material,
                SMILEY_FINE_TABLE.c.shoe_box_spec,
                SMILEY_FINE_TABLE.c.raw_payload,
            )
            .where(or_(
                SMILEY_FINE_TABLE.c.sku.in_(codes),
                SMILEY_FINE_TABLE.c.original_sku.in_(codes),
            ))
            .order_by(SMILEY_FINE_TABLE.c.snapshot_date.desc().nulls_last(), desc(SMILEY_FINE_TABLE.c.updated_at), desc(SMILEY_FINE_TABLE.c.id))
        ).mappings():
            raw_payload = _dict_or_empty(row.get("raw_payload"))
            smiley_info = {
                "original_goods_code": _first_text(row.get("original_sku"), row.get("sku")),
                "factory_code": _first_text(row.get("factory_sku"), row.get("factory_code")),
                "unit_price": row.get("cost"),
                "product_name": _cell_text(row.get("product_name")),
                "color_name": _first_text(
                    raw_payload.get("颜色名称"),
                    raw_payload.get("颜色"),
                    raw_payload.get("新色"),
                    raw_payload.get("颜色及规格"),
                    _extract_color_name_from_text(row.get("product_name")),
                ),
                "barcode": _cell_text(row.get("barcode")),
                "upper_material": _cell_text(row.get("upper_material")),
                "lining_material": _cell_text(row.get("lining_material")),
                "outsole_material": _cell_text(row.get("outsole_material")),
                "insole_material": _cell_text(row.get("insole_material")),
                "shoe_box_spec": _cell_text(row.get("shoe_box_spec")),
            }
            for code_key in ("sku", "original_sku"):
                code = str(row.get(code_key) or "").strip()
                if code and code in lookup:
                    _merge_product_info(lookup[code], smiley_info)
    return lookup


def _load_inventory_detail_size_ranges(
    connection,
    product_codes: set[str],
    preferred_brand: str,
) -> dict[str, str]:
    """Resolve only the size group needed by an inventory detail list.

    Detail lists may contain hundreds of rows.  Loading the full product lookup
    for every brand repeats the price-table queries although this endpoint
    only needs ``size_range``.  Query each archive table only until a product's
    size group has been found.
    """
    unresolved_codes = set(product_codes)
    size_ranges_by_product_code: dict[str, str] = {}
    normalized_preferred_brand = "ni" if preferred_brand == "nike" else preferred_brand
    brands = dict.fromkeys([normalized_preferred_brand, *_product_archive_brand_codes(connection)])

    for brand in brands:
        if not unresolved_codes:
            break
        product_table = _product_archive_table_for_brand(connection, brand)
        if product_table is None:
            continue

        candidates_by_product_code = {
            product_code: _legacy_purchase_product_lookup_candidates(product_code, brand)
            for product_code in unresolved_codes
        }
        lookup_codes = {
            candidate
            for candidates in candidates_by_product_code.values()
            for candidate in candidates
        }
        if not lookup_codes:
            continue

        size_range_by_lookup_code: dict[str, str] = {}
        rows = connection.execute(
            sa_select(
                product_table.c.sku,
                product_table.c.original_sku,
                product_table.c.size_range,
            )
            .where(or_(
                product_table.c.sku.in_(lookup_codes),
                product_table.c.original_sku.in_(lookup_codes),
            ))
            .where(product_table.c.size_range.is_not(None))
            .where(product_table.c.size_range != "")
            .order_by(desc(product_table.c.updated_at), desc(product_table.c.id))
        ).mappings()
        for row in rows:
            size_range = _cell_text(row.get("size_range"))
            if not size_range:
                continue
            for field in ("sku", "original_sku"):
                lookup_code = _cell_text(row.get(field))
                if lookup_code in lookup_codes:
                    size_range_by_lookup_code.setdefault(lookup_code, size_range)

        for product_code in tuple(unresolved_codes):
            size_range = next(
                (
                    size_range_by_lookup_code[candidate]
                    for candidate in candidates_by_product_code[product_code]
                    if candidate in size_range_by_lookup_code
                ),
                "",
            )
            if size_range:
                size_ranges_by_product_code[product_code] = size_range
                unresolved_codes.remove(product_code)

    return size_ranges_by_product_code


def _build_purchase_detail_candidates(connection, query: str, brand: str | None = None, limit: int = 20) -> list[dict[str, str]]:
    keyword = _cell_text(query)
    if len(keyword) < 2:
        return []

    candidate_brands = [brand] if brand else _product_archive_brand_codes(connection)
    seen: set[tuple[str, str]] = set()
    items: list[dict[str, str]] = []

    for candidate_brand in candidate_brands:
        normalized_brand = _normalize_product_archive_brand(candidate_brand)
        if not normalized_brand:
            continue
        product_table = _product_archive_table_for_brand(connection, normalized_brand)
        if product_table is not None:
            rows = connection.execute(
                sa_select(
                    product_table.c.sku,
                    product_table.c.original_sku,
                    product_table.c.color,
                    product_table.c.factory_sku,
                    product_table.c.product_name,
                )
                .where(or_(
                    product_table.c.sku.ilike(f"%{keyword}%"),
                    product_table.c.original_sku.ilike(f"%{keyword}%"),
                ))
                .where(product_table.c.deleted_at.is_(None))
                .order_by(desc(product_table.c.updated_at), desc(product_table.c.id))
                .limit(limit)
            ).mappings()
            for row in rows:
                sku = _cell_text(row.get("sku"))
                original_sku = _cell_text(row.get("original_sku")) or sku
                key = (normalized_brand, sku)
                if not sku or key in seen:
                    continue
                items.append({
                    "product_code": sku,
                    "sku": sku,
                    "original_sku": original_sku,
                    "product_name": _cell_text(row.get("product_name")),
                    "color_name": _cell_text(row.get("color")),
                    "factory_code": _cell_text(row.get("factory_sku")),
                    "brand": normalized_brand,
                })
                seen.add(key)
                if len(items) >= limit:
                    return items

    return items


def _purchase_detail_extra_fields(
    product_info: dict[str, object], detail_code: object, imported_extra_fields: object | None = None, *,
    archive_only: bool = False,
) -> dict[str, str]:
    code = _cell_text(detail_code)
    original_code = _first_text(
        product_info.get("_archive_sku"),
        product_info.get("goods_code"),
        product_info.get("sku"),
        code,
    )
    extra_fields = {
        "image_code": original_code,
        "factory_code": _cell_text(product_info.get("factory_code")),
        "style_code": original_code,
        "inner_color_code": "",
        "upper_material": _cell_text(product_info.get("upper_material")),
        "lining_material": _cell_text(product_info.get("lining_material")),
        "outsole_material": _cell_text(product_info.get("outsole_material")),
        "insole_material": _cell_text(product_info.get("insole_material")),
        "shoe_box_spec": _cell_text(product_info.get("shoe_box_spec")),
        "execution_standard": _cell_text(product_info.get("execution_standard")),
    }
    if isinstance(imported_extra_fields, dict):
        for key, value in imported_extra_fields.items():
            if key not in PURCHASE_DETAIL_EXTRA_FIELDS:
                continue
            if archive_only and key in PURCHASE_PRODUCT_EXTRA_FIELD_MAPPING.values():
                continue
            text = _cell_text(value)
            if text or key == "inner_color_code":
                extra_fields[key] = text
                if key == "execution_standard" and archive_only:
                    extra_fields["execution_standard_override"] = "true"
    if archive_only and not extra_fields["execution_standard"]:
        extra_fields.pop("execution_standard")
    extra_fields["style_code"] = _first_text(extra_fields.get("image_code"), original_code)
    return extra_fields


def _purchase_size_label(size_code: str, brand: str) -> str:
    if size_code in EU_PURCHASE_SIZE_LABELS:
        return size_code
    return PURCHASE_SIZE_CODE_MAPS.get(brand, {}).get(size_code, size_code)


def _lookup_has_product_data(item: dict[str, object]) -> bool:
    return bool(item.get("_matched_product"))


def _build_purchase_detail_lookup_for_brand(
    connection, product_code: str, quantity: Decimal, brand: str, *, normalize_import_code: bool = False,
    archive_only: bool = False,
) -> dict[str, object]:
    raw_code = product_code.strip()
    if not raw_code:
        raise HTTPException(status_code=400, detail="货号不能为空")

    codes = _inventory_import_lookup_codes({raw_code}) if normalize_import_code else {raw_code}
    lookup_options = {"archive_only": True} if archive_only else {}
    product_lookup = _load_purchase_product_lookup(connection, brand, codes, **lookup_options)
    size_groups = _load_purchase_size_group_items(connection, {
        _cell_text(info.get("size_range")) for info in _purchase_product_lookup_infos(product_lookup)
        if _cell_text(info.get("size_range"))
    })
    if normalize_import_code:
        raw_code = _normalize_inventory_import_product_code(raw_code, brand, product_lookup, size_groups)
    product_info = _matched_purchase_product_info(
        product_lookup, brand, raw_code, size_group_items_by_range=size_groups,
    )
    size = _purchase_archive_size_from_product_code(
        product_info, raw_code, size_groups.get(_cell_text(product_info.get("size_range")), ()),
    )
    # Historical sources without an archive still use the legacy fallback.
    stripped_code = raw_code
    if not product_info.get("_archive_matched"):
        stripped_code, size = _split_purchase_size_code(raw_code, brand)
    detail_code = raw_code
    if product_info:
        detail_code = _first_text(
            product_info.get("_archive_sku"),
            product_info.get("goods_code"),
            product_info.get("sku"),
            product_info.get("_archive_original_sku"),
            product_info.get("original_goods_code"),
            product_info.get("original_sku"),
            raw_code,
        )
    if not product_info and stripped_code and stripped_code != raw_code:
        legacy_info = product_lookup.get(stripped_code) or {}
        if legacy_info and not legacy_info.get("_archive_matched"):
            product_info = legacy_info
            detail_code = stripped_code

    if not product_info and stripped_code != raw_code:
        detail_code = stripped_code

    fallback_color_barcode, fallback_color_name = _lookup_color_name_by_tail(connection, detail_code, brand)
    color_barcode, color_name = _purchase_detail_color_values(product_info, fallback_color_barcode, fallback_color_name)
    size_quantities = {size: _fmt_decimal(quantity)} if size and quantity else {}
    gendered_unit_price = price_for_sizes(product_info.get(GENDER_COSTS_FIELD), size_quantities)
    unit_price = gendered_unit_price
    if unit_price is None and not product_info.get(GENDER_COSTS_FIELD):
        unit_price = _to_decimal(product_info.get("unit_price"))
    amount = quantity * unit_price if quantity and unit_price else Decimal("0")
    product_name = str(product_info.get("product_name") or "").strip()
    if not product_name:
        product_name = f"{detail_code}{color_name}" if color_name else detail_code

    extra_fields = _purchase_detail_extra_fields(product_info, detail_code)
    size_range = _cell_text(product_info.get("size_range"))
    size_labels = _purchase_size_labels_for_range(connection, size_range)
    if size_range:
        extra_fields["size_range"] = size_range
    if size_labels:
        extra_fields["size_labels"] = "|".join(size_labels)
    return {
        "product_identity_id": product_info.get("_archive_identity_id"),
        "remark": _cell_text(product_info.get("remark")),
        "product_code": detail_code,
        "product_name": product_name,
        "color_spec": color_name,
        "color_barcode": color_barcode,
        "color_name": color_name,
        "extra_fields": extra_fields,
        "quantity": _fmt_decimal(quantity) if quantity else None,
        "unit_price": _fmt_decimal(unit_price) if unit_price else None,
        "amount": _fmt_decimal(amount) if amount else None,
        "_archive_factory_price": product_info.get("_archive_factory_price"),
        "size_quantities": size_quantities,
        "size_range": size_range or None,
        "size_labels": list(size_labels),
        "gender_costs": product_info.get(GENDER_COSTS_FIELD),
        "_matched_product": bool(product_info),
    }


def _build_purchase_detail_lookup(
    connection,
    product_code: str,
    quantity: Decimal,
    brand: str | None = None,
    *,
    document_type: str = "",
) -> dict[str, object]:
    preferred_brand = _normalize_product_archive_brand(brand)
    brands = list(dict.fromkeys([
        *([preferred_brand] if preferred_brand else []),
        *_product_archive_brand_codes(connection),
    ]))
    fallback: dict[str, object] | None = None
    matched_fallback: dict[str, object] | None = None
    lookup_options = {"archive_only": True} if document_type == "进货订单" else {}
    for candidate in brands:
        if not candidate:
            continue
        item = _build_purchase_detail_lookup_for_brand(connection, product_code, quantity, candidate, **lookup_options)
        if fallback is None:
            fallback = item
        if _lookup_has_product_data(item):
            if matched_fallback is None:
                matched_fallback = item
            if document_type == "进货订单" or item.get("size_labels") or item.get("size_range"):
                break
    else:
        item = matched_fallback or fallback or _build_purchase_detail_lookup_for_brand(
            connection, product_code, quantity, "cbanner_mens", **lookup_options,
        )
    item["matched_product"] = _lookup_has_product_data(item)
    item.pop("_matched_product", None)
    if document_type in PURCHASE_COST_DOCUMENT_TYPES or document_type == "进货订单":
        price = _purchase_detail_default_price(item, document_type)
        item["unit_price"] = _fmt_decimal(price) if price else None
        item["amount"] = _fmt_decimal(quantity * price) if quantity and price else None
    return item


def _purchase_detail_default_price(product_info: dict[str, object], document_type: str) -> Decimal:
    if document_type in PURCHASE_COST_DOCUMENT_TYPES or document_type == "进货订单":
        if product_info.get(GENDER_COSTS_FIELD):
            return price_for_sizes(product_info[GENDER_COSTS_FIELD], product_info.get("size_quantities")) or Decimal("0")
        price = _to_decimal(product_info.get("_archive_factory_price"))
        return price if price.is_finite() and price > 0 else Decimal("0")
    return _to_decimal(product_info.get("unit_price"))


def _latest_document_cost(repository, product_code: str, lookup: dict[str, object], record: dict[str, object]) -> Decimal | None:
    if normalize_document_type(record.get("document_type")) in WHOLESALE_DOCUMENT_TYPES:
        return None
    candidates = tuple(dict.fromkeys(code for code in (
        _cell_text(lookup.get("product_code")),
        _cell_text(product_code),
    ) if code))
    prices = repository.latest_document_costs(
        product_codes=set(candidates),
        as_of_date=record.get("date_value") or record.get("date"),
        exclude_document_id=record.get("id"),
    )
    return next((prices[code] for code in candidates if code in prices), None)


def _ni_sizes_cover_quantity(sizes: dict[str, object], quantity: Decimal) -> bool:
    return not sizes or sum((_to_decimal(value) for value in sizes.values()), Decimal("0")) == quantity


def _ni_price_for_detail(gender_costs: object, sizes: object, quantity: Decimal) -> Decimal | None:
    if isinstance(sizes, dict) and _ni_sizes_cover_quantity(sizes, quantity):
        return price_for_sizes(gender_costs, sizes)
    return price_for_sizes(gender_costs, None) if not sizes else None


def _gendered_detail_payloads(repository, record: dict[str, object], payload: dict[str, object]) -> list[dict[str, object]]:
    """Split unpriced NI manual details by gender when no historical cost exists."""
    if _to_decimal(payload.get("unit_price")) > 0:
        return [payload]
    if _cell_text(record.get("document_type")) in WHOLESALE_DOCUMENT_TYPES:
        return [payload]
    if _has_explicit_zero_unit_price(payload) and _allows_zero_unit_price(repository, record):
        return [payload]
    product_code = _cell_text(payload.get("product_code"))
    raw_sizes = payload.get("size_quantities")
    if not product_code or not isinstance(raw_sizes, dict) or not raw_sizes:
        return [payload]

    brand = _purchase_import_brand_for_record(repository, record)
    with repository.engine.connect() as connection:
        lookup = _build_purchase_detail_lookup(
            connection,
            product_code,
            _to_decimal(payload.get("quantity")),
            brand,
            document_type=normalize_document_type(record.get("document_type")),
        )
    if (
        hasattr(repository, "latest_document_costs")
        and _latest_document_cost(repository, product_code, lookup, record) is not None
    ):
        return [payload]
    return _split_ni_detail_by_price(payload, lookup.get(GENDER_COSTS_FIELD)) or [payload]


def _split_ni_detail_by_price(payload: dict[str, object], gender_costs: object) -> list[dict[str, object]]:
    sizes = payload.get("size_quantities")
    if not gender_costs or not isinstance(sizes, dict) or not sizes:
        return []
    gender_groups = split_sizes_by_gender(sizes)
    quantity = _to_decimal(payload.get("quantity"))
    recognized_quantity = sum(
        (sum(sizes.values(), Decimal("0")) for sizes in gender_groups.values()),
        Decimal("0"),
    )
    if not gender_groups or recognized_quantity != quantity or not all(
        _to_decimal(value) == 0 or any(size in group for group in gender_groups.values())
        for size, value in sizes.items()
    ):
        return []

    result: list[dict[str, object]] = []
    for sizes in gender_groups.values():
        price = price_for_sizes(gender_costs, sizes)
        detail = dict(payload)
        detail["size_quantities"] = {size: _fmt_decimal(value) for size, value in sizes.items()}
        detail_quantity = sum(sizes.values(), Decimal("0"))
        detail["quantity"] = _fmt_decimal(detail_quantity)
        detail["unit_price"] = _fmt_decimal(price) if price is not None else None
        detail["amount"] = _fmt_decimal(detail_quantity * price) if price is not None else None
        result.append(detail)
    return result


def _apply_product_archive_cost(repository, record: dict[str, object], payload: dict[str, object]) -> dict[str, object]:
    """Preserve manual prices, falling back to historical and archive costs."""
    if _has_explicit_zero_unit_price(payload) and _allows_zero_unit_price(repository, record):
        normalized = dict(payload)
        normalized["unit_price"] = "0"
        normalized["amount"] = "0"
        return normalized
    manual_price = _to_decimal(payload.get("unit_price"))
    if manual_price > 0:
        normalized = dict(payload)
        normalized["unit_price"] = _fmt_decimal(manual_price)
        normalized["amount"] = _fmt_decimal(
            _to_decimal(normalized.get("quantity")) * manual_price
        )
        return normalized
    product_code = _cell_text(payload.get("product_code"))
    if not product_code:
        return payload
    document_type = normalize_document_type(record.get("document_type"))
    brand = _purchase_import_brand_for_record(repository, record)
    with repository.engine.connect() as connection:
        lookup = _build_purchase_detail_lookup(
            connection,
            product_code,
            _to_decimal(payload.get("quantity")),
            brand,
            document_type=document_type,
        )
    price = (
        _latest_document_cost(repository, product_code, lookup, record)
        if hasattr(repository, "latest_document_costs")
        else None
    )
    if price is None:
        if lookup.get(GENDER_COSTS_FIELD) and document_type not in WHOLESALE_DOCUMENT_TYPES:
            sizes = payload.get("size_quantities") or lookup.get("size_quantities")
            price = _ni_price_for_detail(lookup[GENDER_COSTS_FIELD], sizes, _to_decimal(payload.get("quantity")))
            if price is None:
                return {**payload, "unit_price": None, "amount": None}
        else:
            price = _to_decimal(lookup.get("unit_price"))
    if price == 0:
        if (
            document_type not in WHOLESALE_DOCUMENT_TYPES
            or _cell_text(payload.get("unit_price"))
        ):
            return payload
        candidates = tuple(dict.fromkeys(
            code for code in (product_code, _cell_text(lookup.get("product_code"))) if code
        ))
        history = _load_wholesale_price_history(
            repository,
            customer=record.get("supplier"),
            product_codes=set(candidates),
            as_of_date=record.get("date_value") or record.get("date"),
            exclude_document_id=record.get("id"),
        )
        price = _wholesale_price_from_history(history, candidates)
        if price is None:
            return payload
    normalized = dict(payload)
    normalized["unit_price"] = _fmt_decimal(price)
    quantity = _to_decimal(normalized.get("quantity"))
    if quantity:
        normalized["amount"] = _fmt_decimal(quantity * price)
    return normalized


def _load_wholesale_price_history(
    repository, *, customer: object, product_codes: set[str],
    as_of_date: object, exclude_document_id: object | None = None,
) -> tuple[dict[str, Decimal], dict[str, Decimal]]:
    """Keep sales ahead of returns, including across aliases of one product."""
    sales = repository.latest_wholesale_sales_prices(
        customer=customer, product_codes=product_codes, as_of_date=as_of_date,
        exclude_document_id=exclude_document_id,
    )
    remaining = product_codes - sales.keys()
    returns = (
        repository.latest_wholesale_sales_return_prices(
            customer=customer, product_codes=remaining, as_of_date=as_of_date,
            exclude_document_id=exclude_document_id,
        )
        if remaining and hasattr(repository, "latest_wholesale_sales_return_prices")
        else {}
    )
    return sales, returns


def _wholesale_price_from_history(history, candidates):
    return next((prices[code] for prices in history for code in candidates if code in prices), None)


def _validate_inventory_import_product_codes(
    rows: list[dict[str, object]],
    brand: str,
    product_lookup: dict[str, dict[str, object]],
    size_group_items_by_range: dict[str, tuple[tuple[str, str], ...]],
) -> None:
    raise_product_import_errors(_inventory_import_product_errors(
        rows, brand, product_lookup, size_group_items_by_range,
    ))


def _inventory_import_product_errors(
    rows, brand, product_lookup, size_group_items_by_range, *, require_full_code=False, summary="",
    normalize_import_codes=False,
) -> list[dict[str, object]]:
    errors = []
    reasons_by_code = {}
    for row in rows:
        if "quantity" in row and _to_decimal(row.get("quantity")) == 0:
            continue
        raw_code = _cell_text(row.get("raw_code") or row.get("product_code"))
        if raw_code in reasons_by_code:
            reason = reasons_by_code[raw_code]
        else:
            code = _normalize_inventory_import_product_code(
                raw_code, brand, product_lookup, size_group_items_by_range,
            ) if normalize_import_codes else raw_code
            reason = _inventory_import_product_error_reason(
                code, brand, product_lookup, size_group_items_by_range, require_full_code=require_full_code,
            )
            reasons_by_code[raw_code] = reason
        if reason:
            errors.append({
                "row_number": row.get("source_row_number"), "product_code": raw_code,
                "brand": brand, "summary": summary, "reason": reason,
            })
    return errors


def _inventory_import_product_error_reason(
    raw_code, brand, product_lookup, size_group_items_by_range, *, require_full_code,
):
    if not raw_code:
        return "商品编码不能为空"
    product_info = _matched_purchase_product_info(
        product_lookup, brand, raw_code, size_group_items_by_range=size_group_items_by_range,
    )
    archive_codes = {
        _cell_text(product_info.get("_archive_sku")),
        _cell_text(product_info.get("_archive_original_sku")),
    } - {""}
    if product_info.get("_archive_matched") and (
        (not require_full_code and raw_code in archive_codes)
        or _purchase_product_code_matches_archive(
            product_info, raw_code, brand,
            size_group_items_by_range.get(_cell_text(product_info.get("size_range")), ()),
        )
    ):
        return ""
    candidates = {
        (_cell_text(info.get("_archive_table")), _first_text(info.get("_archive_product_id"), info.get("_archive_sku"))): info
        for key in _purchase_product_lookup_candidates(raw_code, brand)
        for info in _purchase_archive_candidates(product_lookup.get(key) or {})
        if info.get("_archive_matched")
    }
    if not candidates:
        return "未匹配到当前品牌的商品信息档案（含不存在、已删除或品牌不符）"
    matches = [info for info in candidates.values() if raw_code in {
        _cell_text(info.get("_archive_sku")), _cell_text(info.get("_archive_original_sku")),
    } or _purchase_product_code_matches_archive(
        info, raw_code, brand, size_group_items_by_range.get(_cell_text(info.get("size_range")), ()),
    )]
    if not product_info.get("_archive_matched") and len(matches) > 1:
        return "商品编码对应多个商品档案，无法唯一匹配，请核对货号、颜色和条码规则"
    if require_full_code and raw_code in archive_codes:
        return "采购单需填写包含尺码的完整商品编码，请按商品档案条码构成逻辑填写"
    return "商品编码不符合档案条码构成逻辑，请核对货号、颜色和尺码"


def _normalize_inventory_import_product_code(code, brand, lookup, sizes):
    upper_code = code.upper()
    if code == upper_code:
        return code
    if not _inventory_import_product_error_reason(code, brand, lookup, sizes, require_full_code=False):
        return code
    if not _inventory_import_product_error_reason(upper_code, brand, lookup, sizes, require_full_code=False):
        return upper_code
    return code


def _validate_inventory_import_product_batches(repository, batches, *, require_full_code=False, archive_contexts=None):
    rows_by_brand = defaultdict(list)
    for brand, rows, summary in batches:
        rows_by_brand[brand].append((rows, summary))
    errors = []
    for brand, groups in rows_by_brand.items():
        if archive_contexts is not None and brand in archive_contexts:
            _, lookup, sizes = archive_contexts[brand]
        else:
            with repository.engine.connect() as connection:
                lookup = _load_purchase_product_lookup(connection, brand, _inventory_import_lookup_codes({
                    _cell_text(row.get("product_code")) for rows, _ in groups for row in rows
                    if "quantity" not in row or _to_decimal(row.get("quantity")) != 0
                }))
                sizes = _load_purchase_size_group_items(connection, {
                    _cell_text(info.get("size_range")) for info in _purchase_product_lookup_infos(lookup)
                    if _cell_text(info.get("size_range"))
                })
        for rows, summary in groups:
            errors.extend(_inventory_import_product_errors(
                rows, brand, lookup, sizes, require_full_code=require_full_code, summary=summary,
                normalize_import_codes=True,
            ))
    message = None
    if errors and all(not error["product_code"] for error in errors):
        message = f"有 {len(errors)} 行缺少商品编码，请补填后重新预检查。本次未导入任何数据。"
    raise_product_import_errors(errors, message=message)


def _validate_inventory_import_products(repository, rows: list[dict[str, object]], brand: str) -> None:
    if not rows:
        return
    _validate_inventory_import_product_batches(repository, [(brand, rows, "")])


def _build_purchase_details_from_rows(
    repository,
    rows: list[dict[str, object]],
    *,
    brand: str,
    fallback_unit_price: Decimal,
    document_type: str = "",
    prefer_lookup_unit_price: bool = False,
    require_archive_product_code: bool = False,
    require_archive_product: bool = False,
    preserve_explicit_zero_price: bool = False,
    wholesale_customer: str = "",
    wholesale_price_date: object | None = None,
    wholesale_exclude_document_id: object | None = None,
    document_date: object | None = None,
    document_id: object | None = None,
    archive_context: tuple | None = None,
) -> list[dict[str, object]]:
    if not rows:
        raise HTTPException(status_code=400, detail="Excel 中没有可导入的明细")

    is_purchase_order = document_type == "进货订单"
    if archive_context is None:
        with repository.engine.connect() as connection:
            color_barcodes = _load_color_barcodes(connection)
    else:
        color_barcodes, product_lookup, size_group_items_by_range = archive_context

    parsed_rows = []
    product_codes = set()
    for row in rows:
        raw_code = str(row["product_code"])
        quantity = _to_decimal(row["quantity"])
        if quantity == 0:
            continue
        imported_size_quantities = row.get("size_quantities")
        parsed_rows.append({
            "source_row_number": row.get("source_row_number"),
            "raw_code": raw_code,
            "quantity": quantity,
            "unit_price": _cell_text(row.get("unit_price")),
            "remark": _cell_text(row.get("remark")),
            "size_quantities": imported_size_quantities if isinstance(imported_size_quantities, dict) else {},
            "extra_fields": row.get("extra_fields") if isinstance(row.get("extra_fields"), dict) else {},
        })
        product_codes.add(raw_code)

    lookup_codes = _inventory_import_lookup_codes(product_codes) if require_archive_product else product_codes
    if archive_context is not None:
        product_lookup = {
            candidate: product_lookup[candidate]
            for code in lookup_codes
            for candidate in _purchase_product_lookup_candidates(code, brand)
            if candidate in product_lookup
        }
    if archive_context is None:
        with repository.engine.connect() as connection:
            lookup_options = {"archive_only": True} if is_purchase_order else {}
            product_lookup = _load_purchase_product_lookup(connection, brand, lookup_codes, **lookup_options)
            size_ranges = {
                _cell_text(product_info.get("size_range"))
                for product_info in _purchase_product_lookup_infos(product_lookup)
                if _cell_text(product_info.get("size_range"))
            }
            size_group_items_by_range = _load_purchase_size_group_items(connection, size_ranges)

    if require_archive_product and brand:
        for row in parsed_rows:
            row["raw_code"] = _normalize_inventory_import_product_code(
                row["raw_code"], brand, product_lookup, size_group_items_by_range,
            )
        product_codes = {row["raw_code"] for row in parsed_rows}

    if require_archive_product or require_archive_product_code:
        raise_product_import_errors(_inventory_import_product_errors(
            parsed_rows, brand, product_lookup, size_group_items_by_range,
            require_full_code=require_archive_product_code,
        ))

    matched_info_by_code = {
        code: _matched_purchase_product_info(
            product_lookup, brand, code, size_group_items_by_range=size_group_items_by_range,
        )
        for code in product_codes
    }
    use_wholesale_price_history = not is_purchase_order and bool(_cell_text(wholesale_customer))
    wholesale_price_candidates = {
        code
        for code in (
            *product_codes,
            *(candidate for raw_code in product_codes
              if not matched_info_by_code[raw_code].get("_archive_matched")
              for candidate in _legacy_purchase_product_lookup_candidates(raw_code, brand)),
            *(
                _cell_text(product_info.get(field))
                for product_info in _purchase_product_lookup_infos(product_lookup)
                for field in (
                    "_archive_sku",
                    "goods_code",
                    "sku",
                    "_archive_original_sku",
                    "original_goods_code",
                )
            ),
        )
        if code
    } if not is_purchase_order else set()


    wholesale_price_history = (
        _load_wholesale_price_history(
            repository,
            customer=wholesale_customer,
            product_codes=wholesale_price_candidates,
            as_of_date=wholesale_price_date,
            exclude_document_id=wholesale_exclude_document_id,
        )
        if use_wholesale_price_history and any(not row["unit_price"] for row in parsed_rows)
        else ({}, {})
    )
    document_costs = (
        repository.latest_document_costs(
            product_codes=wholesale_price_candidates,
            as_of_date=document_date,
            exclude_document_id=document_id,
        )
        if not is_purchase_order and not use_wholesale_price_history and hasattr(repository, "latest_document_costs")
        else {}
    )

    grouped: dict[tuple, dict[str, object]] = {}
    for row in parsed_rows:
        raw_code = row["raw_code"]
        quantity = row["quantity"]
        product_info = matched_info_by_code[raw_code]
        archive_size = _purchase_archive_size_from_product_code(
            product_info,
            raw_code,
            size_group_items_by_range.get(_cell_text(product_info.get("size_range")), ()),
        )
        original_sku = raw_code
        style_color_code = raw_code
        color_barcode = ""
        color_name = ""
        size = archive_size
        if not product_info.get("_archive_matched"):
            # Only historical data without a matching archive uses brand-based
            # parsing. Archived products derive every component from the rule.
            style_color_code, _ = _split_purchase_size_code(raw_code, brand)
            if row.get("size_quantities"):
                color_barcode = _purchase_color_barcode(raw_code, brand)
                color_name = next((name for barcode, name in color_barcodes if barcode == color_barcode), "")
            else:
                _, original_sku, color_barcode, color_name, size = _split_purchase_product_code(
                    raw_code, color_barcodes, brand,
                )
        # A short legacy code may consist entirely of a color and size.
        # Never turn a non-empty source code into an empty goods code.
        if not original_sku:
            original_sku, color_barcode, color_name, size = raw_code, "", "", ""
        parsed_original_sku = original_sku
        matched_product_code = _first_text(
            product_info.get("_archive_sku"),
            product_info.get("goods_code"),
            product_info.get("sku"),
            product_info.get("_archive_original_sku"),
            product_info.get("original_goods_code"),
        )
        if matched_product_code:
            original_sku = matched_product_code
        recent_cost = next((document_costs[code] for code in (
            original_sku,
            _cell_text(product_info.get("_archive_original_sku")),
            parsed_original_sku,
            raw_code,
        ) if code in document_costs), None)
        if (
            archive_size
            and matched_product_code
            and _cell_text(product_info.get("barcode_build_rule")) == BARCODE_SIZE_RULE
        ):
            # Size-only barcodes append the size directly to the archived SKU.
            # Recover the display color from that SKU after the archive match so
            # NS millimetre sizes such as 235 are not mistaken for EU size 35.
            archive_color_barcode = _purchase_color_barcode(
                matched_product_code, _cell_text(product_info.get("_archive_brand")) or brand,
            )
            if archive_color_barcode:
                color_barcode = archive_color_barcode
                color_name = next(
                    (
                        name
                        for barcode, name in color_barcodes
                        if barcode == archive_color_barcode
                    ),
                    color_name,
                )
        color_barcode, color_name = _purchase_detail_color_values(product_info, color_barcode, color_name)
        product_name = str(product_info.get("product_name") or "").strip()
        if not product_name:
            product_name = f"{original_sku}{color_name}" if color_name else original_sku
        extra_fields = _purchase_detail_extra_fields(
            product_info, original_sku, row.get("extra_fields"), archive_only=is_purchase_order,
        )
        size_range = _cell_text(product_info.get("size_range"))
        size_group_items = size_group_items_by_range.get(size_range, ())
        if size_range:
            extra_fields["size_range"] = size_range
        if size_group_items:
            extra_fields["size_labels"] = "|".join(size_name for size_name, _ in size_group_items)
        size_labels_by_input = {
            value: size_name
            for size_name, size_barcode in size_group_items
            for value in (size_name, size_barcode)
        }
        if size:
            size = size_labels_by_input.get(_cell_text(size), _cell_text(size))
        row_size_quantities = row.get("size_quantities")
        normalized_size_quantities: dict[str, Decimal] = {}
        if isinstance(row_size_quantities, dict) and row_size_quantities:
            for size_key, size_quantity in row_size_quantities.items():
                size_quantity = _to_decimal(size_quantity)
                if not size_quantity:
                    continue
                size_key_text = _cell_text(size_key)
                if not product_info.get("_archive_matched"):
                    size_key_text = _normalize_imported_purchase_size_label(size_key_text, brand)
                normalized_size_key = size_labels_by_input.get(size_key_text, size_key_text)
                normalized_size_quantities[normalized_size_key] = (
                    normalized_size_quantities.get(normalized_size_key, Decimal("0")) + size_quantity
                )
        elif size:
            normalized_size_quantities[size] = quantity

        imported_unit_price_text = _cell_text(row.get("unit_price"))
        imported_unit_price = _to_decimal(imported_unit_price_text)
        lookup_unit_price = _purchase_detail_default_price(product_info, document_type)
        explicit_zero_price = (
            not is_purchase_order
            and preserve_explicit_zero_price
            and imported_unit_price_text != ""
            and imported_unit_price == 0
        )
        historical_price: Decimal | None = None
        if use_wholesale_price_history and not imported_unit_price_text:
            historical_price = _wholesale_price_from_history(wholesale_price_history, (
                original_sku,
                _cell_text(product_info.get("_archive_original_sku")),
                _cell_text(product_info.get("original_goods_code")),
                parsed_original_sku,
                style_color_code,
                _cell_text(raw_code),
            ))
        gender_costs = product_info.get(GENDER_COSTS_FIELD)
        should_apply_gender_price = (
            gender_costs
            and not use_wholesale_price_history
            and recent_cost is None
            and not explicit_zero_price
            and (is_purchase_order or prefer_lookup_unit_price or not imported_unit_price)
        )
        gendered_size_groups = split_sizes_by_gender(normalized_size_quantities) if should_apply_gender_price else {}
        recognized_quantity = sum(
            (sum(sizes.values(), Decimal("0")) for sizes in gendered_size_groups.values()),
            Decimal("0"),
        )
        sizes_cover_quantity = _ni_sizes_cover_quantity(normalized_size_quantities, quantity)
        all_sizes_recognized = (
            recognized_quantity == quantity and sizes_cover_quantity
            and all(any(size in group for group in gendered_size_groups.values()) for size in normalized_size_quantities)
        )
        size_price_buckets = (
            gendered_size_groups.items()
            if gendered_size_groups and all_sizes_recognized
            else [("", normalized_size_quantities)]
        )
        for gender, bucket_sizes in size_price_buckets:
            bucket_quantity = sum(bucket_sizes.values(), Decimal("0")) or quantity
            gendered_unit_price = price_for_sizes(gender_costs, bucket_sizes) if sizes_cover_quantity else None
            archive_unit_price = (gendered_unit_price or Decimal("0")) if gender_costs else lookup_unit_price
            lookup_price = recent_cost if recent_cost is not None else archive_unit_price
            if is_purchase_order:
                unit_price = archive_unit_price
                has_unit_price = unit_price > 0
            elif explicit_zero_price:
                unit_price = Decimal("0")
                has_unit_price = True
            elif use_wholesale_price_history and imported_unit_price > 0:
                unit_price = imported_unit_price
                has_unit_price = True
            elif use_wholesale_price_history and historical_price is not None:
                unit_price = historical_price
                has_unit_price = True
            elif use_wholesale_price_history:
                unit_price = Decimal("0")
                has_unit_price = False
            elif prefer_lookup_unit_price:
                unit_price = lookup_price or fallback_unit_price
                has_unit_price = unit_price != 0
            else:
                unit_price = imported_unit_price or lookup_price or fallback_unit_price
                has_unit_price = unit_price != 0
            price_key = _fmt_decimal(_to_decimal(unit_price)) if has_unit_price else "__missing__"
            price_band = gender if is_purchase_order and gender_costs else None
            key = (
                _cell_text(product_info.get("_archive_table")), product_info.get("_archive_product_id"),
                original_sku, color_barcode, price_key, price_band,
            )
            item = grouped.setdefault(
                key,
                {
                    "product_identity_id": product_info.get("_archive_identity_id"),
                    "product_code": original_sku,
                    "product_name": product_name,
                    "color_spec": color_name,
                    "color_barcode": color_barcode,
                    "color_name": color_name,
                    "size_quantities": defaultdict(Decimal),
                    "quantity": Decimal("0"),
                    "unit_price": unit_price,
                    "explicit_zero_price": explicit_zero_price,
                    "has_unit_price": has_unit_price,
                    "price_band": price_band,
                    "remark": _cell_text(row.get("remark")),
                    "extra_fields": extra_fields,
                    "size_codes": defaultdict(set),
                },
            )
            if row.get("remark") and not item.get("remark"):
                item["remark"] = _cell_text(row.get("remark"))
            if isinstance(item.get("extra_fields"), dict):
                for field_key, field_value in extra_fields.items():
                    if (field_value or field_key == "inner_color_code") and not item["extra_fields"].get(field_key):
                        item["extra_fields"][field_key] = field_value
            item["quantity"] = item["quantity"] + bucket_quantity
            # A style may span many sizes in one detail. Keep only a complete
            # code that was actually supplied for this particular size.
            parsed_size = not is_purchase_order and not row["size_quantities"] and size
            if (archive_size or parsed_size) and size in bucket_sizes and len(bucket_sizes) == 1 and raw_code != original_sku:
                item["size_codes"][size].add(raw_code)
            for size_key, size_quantity in bucket_sizes.items():
                item["size_quantities"][size_key] += size_quantity

    if not grouped:
        raise HTTPException(status_code=400, detail="Excel 中没有有效数量")

    details = []
    for item in grouped.values():
        quantity = item["quantity"]
        item_unit_price = _to_decimal(item.get("unit_price"))
        amount = quantity * item_unit_price if item_unit_price else Decimal("0")
        extra_fields = item.get("extra_fields") if isinstance(item.get("extra_fields"), dict) else {}
        saved_size_labels = tuple(
            label
            for label in _cell_text(extra_fields.get("size_labels")).split("|")
            if label
        )
        item_size_labels = tuple(dict.fromkeys([
            *saved_size_labels,
            *(_cell_text(size) for size in item["size_quantities"]),
        ]))
        size_quantities = {
            size: _fmt_decimal(item["size_quantities"].get(size, Decimal("0")))
            for size in item_size_labels
            if item["size_quantities"].get(size, Decimal("0")) != 0
        }
        for size, codes in item["size_codes"].items():
            if size in size_quantities and len(codes) == 1:
                extra_fields["size_code_sku"] = item["product_code"]
                extra_fields[f"size_code:{size}"] = next(iter(codes))
        has_unit_price = bool(item.get("has_unit_price"))
        details.append({
            **({"_price_band": item["price_band"]} if item["price_band"] is not None else {}),
            "product_identity_id": item.get("product_identity_id"),
            "product_code": item["product_code"],
            "product_name": item["product_name"],
            "color_spec": item["color_spec"],
            "color_barcode": item["color_barcode"],
            "color_name": item["color_name"],
            "quantity": _fmt_decimal(quantity),
            "unit_price": _fmt_decimal(item_unit_price) if has_unit_price else None,
            "amount": _fmt_decimal(amount) if has_unit_price else None,
            "remark": item.get("remark") or "",
            "size_quantities": size_quantities,
            "extra_fields": extra_fields,
        })
    return details


def _build_purchase_details_from_excel(
    repository,
    content: bytes,
    *,
    brand: str,
    fallback_unit_price: Decimal,
    document_type: str = "",
    prefer_lookup_unit_price: bool = False,
    preserve_explicit_zero_price: bool = False,
    wholesale_customer: str = "",
    wholesale_price_date: object | None = None,
    wholesale_exclude_document_id: object | None = None,
    purchase_order_supplier: str | None = None,
    document_date: object | None = None,
    document_id: object | None = None,
) -> tuple[list[dict[str, object]], str]:
    rows, sheet_name = _read_purchase_import_rows(content)
    if purchase_order_supplier is not None:
        _validate_purchase_order_import_suppliers(
            repository,
            [{"supplier": purchase_order_supplier}, *rows],
            carry_supplier=True,
        )
    archive_context = (
        _prepare_purchase_order_archive_context(repository, [(rows, "")], require_full_code=False)
        if purchase_order_supplier is not None else None
    )
    details = _build_purchase_details_from_rows(
        repository,
        rows,
        brand="" if purchase_order_supplier is not None else brand,
        fallback_unit_price=fallback_unit_price,
        document_type=document_type,
        prefer_lookup_unit_price=prefer_lookup_unit_price,
        require_archive_product=document_type not in ACCOUNTING_DOCUMENT_TYPES,
        preserve_explicit_zero_price=preserve_explicit_zero_price,
        wholesale_customer=wholesale_customer,
        wholesale_price_date=wholesale_price_date,
        wholesale_exclude_document_id=wholesale_exclude_document_id,
        document_date=document_date,
        document_id=document_id,
        archive_context=archive_context,
    )
    return details, sheet_name


def _purchase_import_brand_for_supplier(
    repository,
    supplier: str,
    document_type: str,
    fallback_brand: str,
    warehouse: str = "",
) -> str:
    # Preserve legacy purchase-order header brands when enriching old records.
    # New purchase imports resolve each detail without using a header brand.
    document_type = normalize_document_type(document_type)
    if document_type == "进货订单" and fallback_brand:
        normalized_brand = _normalize_product_archive_brand(fallback_brand)
        return EBLAN_BRAND if normalized_brand == EBLAN_WOMENS_SUPPLIER_BRAND else normalized_brand
    inferred_brand, _ = _infer_inventory_template_brand(repository, supplier, warehouse, document_type)
    if document_type in TRANSFER_DOCUMENT_TYPES and not (inferred_brand or fallback_brand):
        raise HTTPException(
            status_code=400,
            detail=f"同价调拨单无法识别品牌，请在仓库管理中核对入货仓库“{warehouse}”和出货仓库“{supplier}”的所属品牌",
        )
    return inferred_brand or fallback_brand or _purchase_import_brand(document_type)


def _is_known_inventory_brand(repository, brand: str) -> bool:
    if brand in SUPPLIER_BRANDS:
        return True
    get_brand = getattr(repository, "get_supplier_brand_by_code", None)
    if not brand or not callable(get_brand):
        return False
    brand_record = get_brand(brand)
    return isinstance(brand_record, dict) and _cell_text(brand_record.get("code")).lower() == brand


def _infer_inventory_template_brand(
    repository, supplier: object, warehouse: object, document_type: str = "",
) -> tuple[str, str]:
    # Transfers store the outbound warehouse in the supplier field.
    is_transfer = document_type in TRANSFER_DOCUMENT_TYPES
    supplier_name = "" if is_transfer else _cell_text(supplier)
    supplier_hint = ""
    if supplier_name:
        supplier_record = repository.get_supplier_by_name(supplier_name)
        supplier_brand = _cell_text(supplier_record.get("brand") if supplier_record else "").lower()
        if supplier_brand == EBLAN_WOMENS_SUPPLIER_BRAND:
            return EBLAN_BRAND, "往来单位档案"
        if _is_known_inventory_brand(repository, supplier_brand):
            return supplier_brand, "往来单位档案"
        inferred_brand = infer_supplier_brand_from_name(supplier_brand) or infer_supplier_brand_from_name(supplier_name)
        if inferred_brand == CBANNER_MENS_BRAND and "男鞋" not in supplier_name:
            # A bare 千百度 hint should not override a more specific warehouse brand.
            supplier_hint = inferred_brand
        elif inferred_brand:
            if inferred_brand == EBLAN_WOMENS_SUPPLIER_BRAND:
                inferred_brand = EBLAN_BRAND
            return inferred_brand, "往来单位名称"

    # Prefer the inbound archive, then the outbound archive, before any name hints.
    warehouses = (warehouse, supplier) if is_transfer else (warehouse,)
    name_hint = ""
    for value in warehouses:
        warehouse_name = _cell_text(value)
        if not warehouse_name:
            continue
        warehouse_record = repository.get_warehouse_by_name(warehouse_name)
        warehouse_brand = _cell_text(warehouse_record.get("brand") if warehouse_record else "").lower()
        archive_brand = _inventory_warehouse_archive_brand(repository, warehouse_brand)
        if archive_brand:
            return archive_brand, "仓库档案"
        if not name_hint:
            name_hint = _inventory_warehouse_name_brand(f"{warehouse_brand} {warehouse_name}".upper())
    if name_hint:
        return name_hint, "仓库名称"
    return (supplier_hint, "往来单位名称") if supplier_hint else ("", "")


def _inventory_warehouse_archive_brand(repository, warehouse_brand: str) -> str:
    if _is_known_inventory_brand(repository, warehouse_brand):
        return warehouse_brand
    list_brands = getattr(repository, "list_supplier_brands", None)
    configured_brands = list_brands() if warehouse_brand and callable(list_brands) else []
    if isinstance(configured_brands, (list, tuple)):
        groups = inventory_brand_groups(configured_brands)
        archive_brand = inventory_brand_key(warehouse_brand, groups)
        if archive_brand in {_cell_text(item.get("code")).lower() for item in configured_brands}:
            if archive_brand == EBLAN_WOMENS_SUPPLIER_BRAND:
                archive_brand = EBLAN_BRAND
            return archive_brand
    return ""


def _inventory_warehouse_name_brand(warehouse_context: str) -> str:
    if CBANNER_HEJIN_NAME.search(warehouse_context):
        return CBANNER_HEJIN_BRAND
    if "NI" in warehouse_context:
        return "ni"
    if "笑脸" in warehouse_context or "SMILEY" in warehouse_context:
        return "smiley"
    if "伊伴" in warehouse_context or "EBLAN" in warehouse_context:
        return "eblan"
    if "烟斗" in warehouse_context or "TRUMPPIPE" in warehouse_context:
        return "yandou"
    if "女鞋" in warehouse_context:
        return "cbanner_womens"
    if "男鞋" in warehouse_context:
        return "cbanner_mens"
    return ""


def _purchase_import_brand_for_record(repository, record: dict[str, object]) -> str:
    document_type = normalize_document_type(record.get("document_type"))
    fallback_brand = _purchase_record_brand(record)
    if document_type in TRANSFER_DOCUMENT_TYPES and not fallback_brand:
        # Keep legacy records readable even if both warehouse archives are gone.
        fallback_brand = _purchase_import_brand(document_type)
    return _purchase_import_brand_for_supplier(
        repository,
        _cell_text(record.get("supplier")),
        document_type,
        fallback_brand,
        _cell_text(record.get("warehouse")),
    )


def _group_purchase_import_rows_by_summary(
    rows: list[dict[str, object]],
    fallback_summary: str,
) -> list[dict[str, object]]:
    groups: dict[tuple[str, str, str, str] | tuple[str, int], dict[str, object]] = {}
    ordered_keys: list[tuple[str, str, str, str] | tuple[str, int]] = []
    carried_fields: dict[str, str] = {}
    doc_fields = tuple(PURCHASE_IMPORT_DOC_FIELD_ALIASES.keys())

    for row_index, row in enumerate(rows, start=1):
        row_fields: dict[str, str] = {}
        for field in doc_fields:
            value = _cell_text(row.get(field))
            if value:
                carried_fields[field] = value
                row_fields[field] = value

        effective_fields = {
            field: row_fields.get(field) or carried_fields.get(field, "")
            for field in doc_fields
        }
        summary = effective_fields.get("summary") or fallback_summary
        group_key = (
            effective_fields.get("date", ""),
            effective_fields.get("warehouse", ""),
            effective_fields.get("supplier", ""),
            summary,
        ) if summary else ("__missing_summary", row_index)
        if group_key not in groups:
            groups[group_key] = {"summary": summary, "fields": {}, "rows": []}
            ordered_keys.append(group_key)

        group = groups[group_key]
        fields = group["fields"]
        if isinstance(fields, dict):
            for field, value in effective_fields.items():
                if value and not fields.get(field):
                    fields[field] = value
        group_rows = group["rows"]
        if isinstance(group_rows, list):
            group_rows.append(row)

    return [groups[key] for key in ordered_keys]


def _preview_purchase_import_plans(repository, plans: list[dict[str, object]], document_type: str) -> dict[str, object]:
    conflicts = []
    seen: set[tuple[object, object, object, object]] = set()
    for plan in plans:
        target = plan["existing_record"]
        match_key = (plan["date"], plan["summary"], plan["supplier"], plan["warehouse"])
        if target is not None or match_key in seen:
            conflicts.append({
                "key": plan["key"], "date": plan["date"], "summary": plan["summary"],
                "document_type": document_type,
                "existing_number": str(target.get("document_number") or "") if target else "",
                "can_merge": target is not None,
            })
        seen.add(match_key)
    return {"total": len(plans), "conflicts": conflicts}


def _validate_purchase_order_import_suppliers(
    repository,
    rows: list[dict[str, object]],
    *,
    carry_supplier: bool = False,
) -> None:
    validated_names: set[str] = set()
    previous_supplier = ""
    for row in rows:
        supplier_name = _cell_text(row.get("supplier"))
        if carry_supplier:
            supplier_name = supplier_name or previous_supplier
            previous_supplier = supplier_name
        row_number = row.get("source_row_number")
        label = f"Excel 第 {row_number} 行" if row_number else "采购单"
        if not supplier_name:
            raise HTTPException(status_code=400, detail=f"{label}：供应商不能为空；本次未导入任何数据")
        if supplier_name in validated_names:
            continue
        supplier_records = repository.list_suppliers_by_exact_name(supplier_name)
        if not supplier_records:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"{label}：供应商“{supplier_name}”在供应商管理中不存在完全一致的名称，"
                    "请使用已有供应商的完整名称（括号、大小写须一致），或先在供应商管理中新增；"
                    "本次未导入任何数据"
                ),
            )
        validated_names.add(supplier_name)


def _missing_purchase_order_import_fields(rows: list[dict[str, object]]) -> list[str]:
    return [
        field
        for field in PURCHASE_ORDER_IMPORT_REQUIRED_DOC_FIELDS
        if not any(_cell_text(row.get(field)) for row in rows)
    ]


def _purchase_order_import_has_size_columns(rows: list[dict[str, object]]) -> bool:
    return any(bool(_dict_or_empty(row.get("size_quantities"))) for row in rows)


@router.get("/inventory")
def list_inventory(
    request: Request,
    date_start: str | None = None,
    date_end: str | None = None,
    supplier: str | None = None,
    suppliers: list[str] | None = Query(None),
    brands: list[str] | None = Query(None),
    warehouse: str | None = None,
    warehouses: list[str] | None = Query(None),
    document_type: str | None = None,
    document_types: list[str] | None = Query(None),
    exclude_document_type: str | None = None,
    document_number: str | None = None,
    summary: str | None = None,
    original_sku: str | None = None,
    product_code: str | None = None,
    handler: str | None = None,
    completion_status: str | None = None,
    purchase_detail_mode: str | None = None,
    purchase_colors: list[str] | None = Query(None),
    sort_by: str | None = None,
    sort_direction: str = "desc",
    sort: list[str] | None = Query(None),
    page: int = 1,
    page_size: int = 20,
):
    repository = request.app.state.inventory_repository
    document_type = normalize_document_type(document_type) if document_type else None
    exclude_document_type = normalize_document_type(exclude_document_type) if exclude_document_type else None
    normalized_suppliers = _query_values(suppliers)
    normalized_brands = _query_values(brands)
    normalized_warehouses = _query_values(warehouses)
    normalized_document_types = list(dict.fromkeys(
        normalize_document_type(value)
        for value in _query_values(document_types)
        if str(value or "").strip()
    ))
    access_filters = restrict_inventory_filters(actor_from_request(request), {
        "document_type": document_type, "document_types": normalized_document_types,
        "exclude_document_type": normalize_document_type(exclude_document_type) if exclude_document_type else None,
    })
    document_type = access_filters["document_type"]
    normalized_document_types = access_filters["document_types"]
    exclude_document_type = access_filters["exclude_document_type"]
    sort_rules: list[tuple[str, str]] = []
    for raw_rule in sort or []:
        key, separator, direction = str(raw_rule).partition(":")
        if separator and key.strip() and direction.strip().lower() in {"asc", "desc"}:
            sort_rules.append((key.strip(), direction.strip().lower()))
    normalized_purchase_detail_mode = str(purchase_detail_mode or "").strip()
    if normalized_purchase_detail_mode and normalized_purchase_detail_mode not in PURCHASE_DETAIL_VIEW_MODES:
        raise HTTPException(status_code=400, detail="采购单展示模式仅支持 summary 或 size_rows")

    list_page = page
    list_page_size = page_size
    should_expand_purchase_details = bool(
        normalized_purchase_detail_mode
        and product_code
        and (document_type == "进货订单" or normalized_document_types == ["进货订单"])
    )
    if should_expand_purchase_details:
        list_page = 1
        list_page_size = 100_000

    result = repository.list_records(
        date_start=date_start,
        date_end=date_end,
        supplier=supplier,
        suppliers=normalized_suppliers,
        brands=normalized_brands,
        warehouse=warehouse,
        warehouses=normalized_warehouses,
        document_type=document_type,
        document_types=normalized_document_types,
        exclude_document_type=exclude_document_type,
        document_number=document_number,
        summary=summary,
        original_sku=original_sku,
        product_code=product_code,
        handler=handler,
        completion_status=completion_status,
        sort_by=sort_by,
        sort_direction=sort_direction,
        sort_rules=sort_rules,
        page=list_page,
        page_size=list_page_size,
    )
    if not should_expand_purchase_details:
        return result

    records = result["items"]
    details = repository.list_matching_details_for_documents(
        [int(record["id"]) for record in records],
        product_code or "",
    )
    rows = _build_purchase_order_search_rows(records, details, normalized_purchase_detail_mode)
    colors = Counter(_purchase_detail_color_label(row) for row in rows)
    selected_colors = set(_query_values(purchase_colors))
    if selected_colors:
        rows = [row for row in rows if _purchase_detail_color_label(row) in selected_colors]
    offset = (page - 1) * page_size
    return {
        "items": rows[offset:offset + page_size],
        "total": len(rows),
        "page": page,
        "page_size": page_size,
        "view": normalized_purchase_detail_mode,
        "purchase_color_options": [{"value": color, "count": count} for color, count in colors.items()],
    }


@router.post("/inventory/auto-fill-purchase-prices")
def auto_fill_inventory_purchase_prices(request: Request):
    user = getattr(request.state, "current_user", None) or {}
    if not {"*", "inventory.manage"}.intersection(user.get("permissions") or ()) and feature_access(user, "/inventory", "edit") != "allow":
        raise HTTPException(status_code=403, detail="需要经营历程编辑权限")
    _require_inventory_history_write(request, {"document_type": "进货单"})
    return backfill_purchase_prices(request.app.state.inventory_repository, PURCHASE_COST_DOCUMENT_TYPES)


@router.post("/inventory/selection-ids")
def list_inventory_selection_ids(request: Request, payload: InventorySelectionFilters):
    repository = request.app.state.inventory_repository
    filters = restrict_inventory_filters(actor_from_request(request), payload.repository_filters())
    ids = repository.list_record_ids(**filters)
    if payload.purchase_colors and filters["document_type"] == "进货订单" and payload.product_code:
        selected_colors = set(payload.purchase_colors)
        details = repository.list_matching_details_for_documents(ids, payload.product_code)
        matching_ids = {
            detail["document_id"] for detail in details if _purchase_detail_color_label(detail) in selected_colors
        }
        ids = [record_id for record_id in ids if record_id in matching_ids]
    return JSONResponse({"ids": ids, "total": len(ids)}, headers={"Cache-Control": "no-store"})


@router.get("/inventory-reports/purchase-inbound-details")
def list_purchase_inbound_details(
    request: Request,
    date_start: str | None = None,
    date_end: str | None = None,
    brands: list[str] | None = Query(None),
    document_type: str | None = None,
    supplier: str | None = None,
    warehouse: list[str] | None = Query(None),
    product_code: str | None = None,
    product_name: str | None = None,
    color_name: str | None = None,
    size_name: str | None = None,
    sort_direction: Literal["asc", "desc"] = "asc",
    display_mode: Literal["goods", "barcode"] = "goods",
    page: int = 1,
    page_size: int = 50,
):
    repository = request.app.state.inventory_repository
    normalized_document_type = normalize_document_type(document_type) if document_type else None
    if normalized_document_type and normalized_document_type not in {"进货单", "进货退货单"}:
        raise HTTPException(status_code=400, detail="单据类型仅支持进货单或进货退货单")
    return repository.list_purchase_inbound_details(
        date_start=date_start,
        date_end=date_end,
        brands=_query_values(brands),
        document_type=normalized_document_type,
        supplier=supplier,
        warehouse=warehouse,
        product_code=product_code,
        product_name=product_name,
        color_name=color_name,
        size_name=size_name,
        sort_direction=sort_direction,
        display_mode=display_mode,
        page=page,
        page_size=page_size,
    )


@router.get("/inventory-reports/purchase-inbound-details/export")
def export_purchase_inbound_details(
    request: Request,
    date_start: str | None = None,
    date_end: str | None = None,
    brands: list[str] | None = Query(None),
    document_type: str | None = None,
    supplier: str | None = None,
    warehouse: list[str] | None = Query(None),
    product_code: str | None = None,
    product_name: str | None = None,
    color_name: str | None = None,
    size_name: str | None = None,
    sort_direction: Literal["asc", "desc"] = "asc",
    display_mode: Literal["goods", "barcode"] = "goods",
):
    return _export_purchase_inbound_details(
        request, date_start=date_start, date_end=date_end, brands=brands, document_type=document_type,
        supplier=supplier, warehouse=warehouse, product_code=product_code, product_name=product_name,
        color_name=color_name, size_name=size_name, sort_direction=sort_direction, display_mode=display_mode,
    )


@router.post("/inventory-reports/purchase-inbound-details/export")
def export_selected_purchase_inbound_details(
    request: Request,
    selection: DetailExportSelection,
    filters: Annotated[dict[str, object], Depends(purchase_detail_filters)],
    document_type: str | None = None,
    display_mode: Literal["goods", "barcode"] = "goods",
):
    return _export_purchase_inbound_details(
        request, **filters, document_type=document_type, display_mode=display_mode,
        selected_rows=selection.selected_rows(display_mode),
    )


def _export_purchase_inbound_details(
    request, *, date_start=None, date_end=None, brands=None, document_type=None,
    supplier=None, warehouse=None, product_code=None, product_name=None, color_name=None,
    size_name=None, sort_direction="asc", display_mode="goods", selected_rows=None,
):
    repository = request.app.state.inventory_repository
    normalized_document_type = normalize_document_type(document_type) if document_type else None
    if normalized_document_type and normalized_document_type not in {"进货单", "进货退货单"}:
        raise HTTPException(status_code=400, detail="单据类型仅支持进货单或进货退货单")
    result = repository.list_purchase_inbound_details(
        date_start=date_start,
        date_end=date_end,
        brands=_query_values(brands),
        document_type=normalized_document_type,
        supplier=supplier,
        warehouse=warehouse,
        product_code=product_code,
        product_name=product_name,
        color_name=color_name,
        size_name=size_name,
        sort_direction=sort_direction,
        display_mode=display_mode,
        page=1,
        page_size=100_001,
        **({"selected_rows": selected_rows} if selected_rows is not None else {}),
    )
    if selected_rows is not None:
        ensure_selection_complete(selected_rows, result)
    if result["total"] > 100_000:
        raise HTTPException(status_code=400, detail="商品进货明细超过 100000 条，请缩小日期或商品筛选范围后导出")
    items = result["items"]
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "商品进货明细"
    barcode_headers = ["商品编码", "颜色条码", "尺码名称", "尺码条码", "编码提示"] if display_mode == "barcode" else []
    worksheet.append([
        "行号",
        "货号",
        "商品全名",
        "颜色名称",
        *barcode_headers,
        "单据类型",
        "单据编号",
        "日期",
        "进货数量",
        "进货金额",
        "零售金额",
        "单位编号",
        "单位全名",
        "仓库全名",
    ])
    for item in items:
        barcode_values = [item.get(key) or "" for key in ("barcode", "color_barcode", "size_name", "size_barcode", "barcode_issue")] if display_mode == "barcode" else []
        worksheet.append([
            item.get("row_number"),
            item.get("product_code") or "",
            item.get("product_name") or "",
            item.get("color_name") or "",
            *barcode_values,
            item.get("document_type") or "",
            item.get("document_number") or "",
            item.get("date") or "",
            _excel_number(item.get("purchase_quantity")),
            _excel_number(item.get("purchase_amount")),
            item.get("retail_amount") or "",
            item.get("unit_code") or "",
            item.get("unit_name") or "",
            item.get("warehouse_name") or "",
        ])
        if display_mode == "barcode":
            for column in range(5, 10):
                worksheet.cell(row=worksheet.max_row, column=column).data_type = "s"
    style_excel_workbook(workbook)
    filters = [
        f"日期 {date_start or '不限'} 至 {date_end or '不限'}",
        f"日期排序 {'升序' if sort_direction == 'asc' else '降序'}",
        f"展示方式 {'按编码' if display_mode == 'barcode' else '按货号'}",
        f"品牌 {', '.join(_query_values(brands)) or '全部'}",
        f"单据类型 {normalized_document_type or '全部'}",
        f"供应商 {supplier or '全部'}",
        f"仓库 {warehouse or '全部'}",
        f"货号 {product_code or '全部'}",
    ]
    write_operation_log(
        request,
        module="purchase_inbound_detail",
        action="export",
        entity_type="purchase_inbound_detail",
        entity_label="商品进货明细",
        summary=f"导出{'所选' if selected_rows is not None else ''}商品进货明细 {len(items)} 条（{'；'.join(filters)}）",
        after_data={"exported_rows": len(items), "filters": filters,
                    "selection": "selected" if selected_rows is not None else "all",
                    "selected_count": len(selected_rows) if selected_rows is not None else None},
    )
    return _stream_excel_workbook(workbook, "商品进货明细.xlsx")


@router.get("/inventory/recycle-bin")
def list_inventory_recycle_bin(
    request: Request,
    document_type: str | None = None,
    exclude_document_type: str | None = None,
    page: int = 1,
    page_size: int = 20,
):
    repository = request.app.state.inventory_repository
    document_type = normalize_document_type(document_type) if document_type else None
    exclude_document_type = normalize_document_type(exclude_document_type) if exclude_document_type else None
    access_filters = restrict_inventory_filters(actor_from_request(request), {"document_type": document_type, "exclude_document_type": exclude_document_type})
    return repository.list_deleted_records(
        page=page,
        page_size=page_size,
        document_type=access_filters["document_type"],
        exclude_document_type=access_filters["exclude_document_type"],
    )


def _list_inventory_export_details(
    repository,
    items: list[dict[str, object]],
    *,
    document_type: str | None,
    product_code: str | None,
) -> list[dict[str, object]]:
    document_ids = [int(item["id"]) for item in items]
    normalized_product_code = _cell_text(product_code)
    if document_type == "进货订单" and normalized_product_code:
        details = repository.list_matching_details_for_documents(
            document_ids,
            normalized_product_code,
        )
    else:
        details = repository.list_details_for_documents(document_ids)
    purchase_ids = {item["id"] for item in items if _cell_text(item.get("document_type")) == "进货订单"}
    enrich_purchase_archive_fields(repository, [detail for detail in details if detail.get("document_id") in purchase_ids])
    return details


@router.get("/inventory/export")
def export_inventory(
    request: Request,
    ids: str | None = None,
    date_start: str | None = None,
    date_end: str | None = None,
    supplier: str | None = None,
    suppliers: list[str] | None = Query(None),
    brands: list[str] | None = Query(None),
    warehouse: str | None = None,
    warehouses: list[str] | None = Query(None),
    document_type: str | None = None,
    document_types: list[str] | None = Query(None),
    exclude_document_type: str | None = None,
    document_number: str | None = None,
    summary: str | None = None,
    original_sku: str | None = None,
    product_code: str | None = None,
    handler: str | None = None,
    completion_status: str | None = None,
    purchase_export_mode: str | None = None,
    purchase_colors: list[str] | None = Query(None),
):
    started_at = perf_counter()
    user = actor_from_request(request)
    repository = request.app.state.inventory_repository
    document_type = normalize_document_type(document_type) if document_type else None
    exclude_document_type = normalize_document_type(exclude_document_type) if exclude_document_type else None
    normalized_suppliers = _query_values(suppliers)
    normalized_brands = _query_values(brands)
    normalized_warehouses = _query_values(warehouses)
    normalized_document_types = list(dict.fromkeys(
        normalize_document_type(value)
        for value in _query_values(document_types)
        if str(value or "").strip()
    ))
    access_filters = restrict_inventory_filters(user, {
        "document_type": document_type, "document_types": normalized_document_types,
        "exclude_document_type": normalize_document_type(exclude_document_type) if exclude_document_type else None,
    }, exporting=True, enforce_scope=user is not None)
    document_type = access_filters["document_type"]
    normalized_document_types = access_filters["document_types"]
    exclude_document_type = access_filters["exclude_document_type"]
    selected_ids: set[int] | None = None
    if ids:
        selected_ids = set()
        for raw_id in ids.split(","):
            raw_id = raw_id.strip()
            if not raw_id:
                continue
            try:
                record_id = int(raw_id)
                if not 0 < record_id <= 9223372036854775807:
                    raise ValueError
                selected_ids.add(record_id)
            except ValueError:
                raise HTTPException(status_code=400, detail="导出单据 ID 格式错误") from None
        if not selected_ids:
            raise HTTPException(status_code=400, detail="请选择要导出的单据")
    if selected_ids is not None and len(selected_ids) > INVENTORY_EXPORT_DOCUMENT_LIMIT:
        raise HTTPException(status_code=400, detail="单次最多导出 100,000 张单据，请缩小筛选范围后重试")
    result = repository.list_records(
        date_start=date_start,
        date_end=date_end,
        supplier=supplier,
        suppliers=normalized_suppliers,
        brands=normalized_brands,
        warehouse=warehouse,
        warehouses=normalized_warehouses,
        document_type=document_type,
        document_types=normalized_document_types,
        exclude_document_type=exclude_document_type,
        document_number=document_number,
        summary=summary,
        original_sku=original_sku,
        product_code=product_code,
        handler=handler,
        completion_status=completion_status,
        **({"record_ids": sorted(selected_ids)} if selected_ids is not None else {}),
        page=1,
        page_size=INVENTORY_EXPORT_DOCUMENT_LIMIT,
    )
    if result["total"] > INVENTORY_EXPORT_DOCUMENT_LIMIT:
        raise HTTPException(status_code=400, detail="筛选结果超过 100,000 张单据，请缩小日期或其他筛选范围后导出")
    return _export_inventory_workbook(
        repository, result["items"], document_type=document_type, document_types=normalized_document_types,
        product_code=product_code, purchase_colors=_query_values(purchase_colors),
        purchase_export_mode=purchase_export_mode, query_started_at=started_at,
    )


@router.post("/inventory/export")
def export_selected_inventory(request: Request, selection: InventoryExportSelection):
    user = actor_from_request(request)
    filters = restrict_inventory_filters(
        user, selection.repository_filters(exclude={"ids", "purchase_export_mode"}),
        exporting=True, enforce_scope=user is not None,
    )
    return _generate_inventory_export(request.app.state.inventory_repository, selection, filters=filters)


def _export_owner(request: Request) -> int:
    user = getattr(request.state, "current_user", None) or {}
    if not user.get("id"):
        raise HTTPException(401, "未登录")
    if (
        not {"*", "inventory.export", "purchase.export"}.intersection(user.get("permissions") or ())
        and not any(feature_access(user, page, "export") == "allow" for page in INVENTORY_DOCUMENT_PAGES)
    ):
        raise HTTPException(403, "权限不足")
    return int(user["id"])


@router.post("/inventory/export/jobs", status_code=202, include_in_schema=False)
def submit_inventory_export_job(request: Request, selection: InventoryExportRequest):
    owner = _export_owner(request)
    filters = restrict_inventory_filters(
        actor_from_request(request), selection.repository_filters(exclude={"ids", "purchase_export_mode"}),
        exporting=True, enforce_scope=True,
    )
    repository = request.app.state.inventory_repository
    jobs = request.app.state.inventory_export_jobs

    def authorize_download(user):
        if restrict_inventory_filters(user, filters, exporting=True, enforce_scope=True) != filters:
            raise HTTPException(403, "页面权限已变更，请重新导出")

    result = jobs.submit(owner, lambda path, check: _generate_inventory_export(
        repository, selection, output_path=path, check_cancelled=check, filters=filters,
    ), authorize_download=authorize_download)
    return JSONResponse(result, status_code=202, headers={"Cache-Control": "no-store"})


@router.get("/inventory/export/jobs/{job_id}", include_in_schema=False)
def get_inventory_export_job(request: Request, job_id: UUID):
    result = request.app.state.inventory_export_jobs.status(_export_owner(request), job_id)
    request.state.audit_task_status = result.get("status")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.get("/inventory/export/jobs/{job_id}/download", include_in_schema=False)
def download_inventory_export_job(request: Request, job_id: UUID):
    return request.app.state.inventory_export_jobs.download(_export_owner(request), job_id, user=actor_from_request(request))


@router.delete("/inventory/export/jobs/{job_id}", include_in_schema=False)
def cancel_inventory_export_job(request: Request, job_id: UUID):
    result = request.app.state.inventory_export_jobs.cancel(_export_owner(request), job_id)
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


def _generate_inventory_export(
    repository, selection: InventoryExportSelection | InventoryExportRequest, *,
    output_path: Path | None = None, check_cancelled: Callable[[], None] | None = None,
    filters: dict | None = None,
):
    started_at = perf_counter()
    if filters is None:
        filters = selection.repository_filters(exclude={"ids", "purchase_export_mode"})
    result = repository.list_records(
        **filters, record_ids=list(dict.fromkeys(selection.ids)) if selection.ids is not None else None,
        page=1, page_size=INVENTORY_EXPORT_DOCUMENT_LIMIT,
    )
    if check_cancelled:
        check_cancelled()
    if result["total"] > INVENTORY_EXPORT_DOCUMENT_LIMIT:
        raise HTTPException(400, "筛选结果超过 100,000 张单据，请缩小日期或其他筛选范围后导出")
    return _export_inventory_workbook(
        repository, result["items"], document_type=filters["document_type"],
        document_types=filters["document_types"], product_code=selection.product_code,
        purchase_colors=selection.purchase_colors, purchase_export_mode=selection.purchase_export_mode,
        query_started_at=started_at, output_path=output_path, check_cancelled=check_cancelled,
    )


def _export_inventory_workbook(
    repository,
    items: list[dict[str, object]],
    *,
    document_type: str | None,
    document_types: list[str],
    product_code: str | None,
    purchase_colors: list[str],
    purchase_export_mode: str | None,
    query_started_at: float,
    output_path: Path | None = None,
    check_cancelled: Callable[[], None] | None = None,
):
    is_purchase_detail_export = document_type == "进货订单"
    has_purchase_orders = any(item.get("document_type") == "进货订单" for item in items)
    if is_purchase_detail_export or has_purchase_orders:
        details = _list_inventory_export_details(
            repository, items, document_type=document_type, product_code=product_code,
        )
        if check_cancelled:
            check_cancelled()
    else:
        details = repository.iter_ledger_export_details([int(item["id"]) for item in items])
    selected_colors = set(purchase_colors)
    if is_purchase_detail_export and product_code and selected_colors:
        details = [detail for detail in details if _purchase_detail_color_label(detail) in selected_colors]
        matching_ids = {detail["document_id"] for detail in details}
        items = [item for item in items if item["id"] in matching_ids]
    records_by_id = {item["id"]: item for item in items}

    workbook_started_at = perf_counter()

    def download(workbook: Workbook, filename: str):
        if output_path is not None:
            try:
                if check_cancelled:
                    check_cancelled()
                workbook.save(output_path)
            finally:
                workbook.close()
            return filename
        response = _stream_excel_workbook(workbook, filename)
        response.headers["Server-Timing"] = (
            f"prepare;dur={(workbook_started_at - query_started_at) * 1000:.1f}, "
            f"xlsx;dur={(perf_counter() - workbook_started_at) * 1000:.1f}"
        )
        return response

    if is_purchase_detail_export:
        normalized_purchase_export_mode = str(purchase_export_mode or "summary").strip() or "summary"
        if normalized_purchase_export_mode not in PURCHASE_EXPORT_MODES:
            raise HTTPException(status_code=400, detail="采购单导出类型仅支持 summary、size_rows 或 production_order")

        supplier_lookup = _load_supplier_export_lookup(repository, items)
        if normalized_purchase_export_mode == "summary":
            wb = Workbook(write_only=True)
            try:
                append_export_sheets(wb, "汇总明细", PURCHASE_SUMMARY_EXPORT_HEADERS, _purchase_summary_export_rows(
                    details, records_by_id, supplier_lookup, check_cancelled=check_cancelled,
                ))
                return download(wb, "进货订单汇总明细.xlsx")
            except CancelledError:
                _clean_cancelled_export_workbook(wb)
                raise

        wb = Workbook()
        if normalized_purchase_export_mode == PURCHASE_PRODUCTION_ORDER_EXPORT_MODE:
            requirement_templates = repository.get_purchase_order_requirement_template_map()
            _append_purchase_production_order_export(
                wb, details, records_by_id, supplier_lookup, requirement_templates, check_cancelled=check_cancelled,
            )
            return download(wb, "生产采购单.xlsx")
        ws = wb.active
        ws.title = "尺码明细"
        _append_purchase_size_rows_export(ws, repository, details, records_by_id, supplier_lookup, check_cancelled=check_cancelled)
        return download(wb, "进货订单尺码明细.xlsx")

    wb = Workbook(write_only=True)

    # The UI submits the multi-value document_types filter. Selected exports
    # may further narrow that result, so derive labels from the exported rows
    # first and use the requested types only when there are no rows.
    export_document_types = (
        {normalize_document_type(item.get("document_type")) for item in items}
        if items
        else set(document_types or ([document_type] if document_type else []))
    )
    export_document_type = next(iter(export_document_types)) if len(export_document_types) == 1 else None
    has_accounting_documents = any(item.get("document_type") in ACCOUNTING_DOCUMENT_TYPES for item in items)
    is_accounting_export = bool(export_document_types) and export_document_types.issubset(ACCOUNTING_DOCUMENT_TYPES)
    has_outbound_warehouse = not is_accounting_export and (
        not export_document_types or bool(export_document_types.intersection(TRANSFER_DOCUMENT_TYPES))
    )
    counterparty_label = (
        "单位全名"
        if is_accounting_export
        else "收货客户"
        if export_document_type in WHOLESALE_DOCUMENT_TYPES
        else "供应商/收货客户"
        if export_document_type in TRANSFER_DOCUMENT_TYPES
        else "供应商"
        if export_document_type
        else "供应商/收货客户"
    )
    warehouse_label = (
        "入货仓库"
        if export_document_type in TRANSFER_DOCUMENT_TYPES
        else "仓库"
        if export_document_type
        else "入货仓库"
    )
    export_columns = list(INVENTORY_CANONICAL_COLUMNS)
    if has_outbound_warehouse:
        export_columns.insert(export_columns.index("warehouse"), "outbound_warehouse")
    headers = [
        counterparty_label if column == "supplier"
        else warehouse_label if column == "warehouse"
        else "出货仓库" if column == "outbound_warehouse"
        else INVENTORY_EXPORT_LABELS.get(column, column)
        for column in export_columns
    ]
    def summary_rows():
        for item in items:
            if check_cancelled:
                check_cancelled()
            is_transfer = item.get("document_type") in TRANSFER_DOCUMENT_TYPES
            yield [
                (item.get("supplier") if is_transfer else None) if column == "outbound_warehouse"
                else None if column == "supplier" and is_transfer
                else item.get(column)
                for column in export_columns
            ]

    detail_headers = [
        "单据编号",
        "日期" if is_accounting_export else "订货日期",
        *([] if is_accounting_export else ["交货日期"]),
        "单据类型",
        f"{counterparty_label}",
        *(["出货仓库"] if has_outbound_warehouse else []),
        warehouse_label,
        "经手人",
        "摘要",
        *(["费用项目名 / 科目"] if is_accounting_export else [
            "货号",
            "商品全名 / 费用项目名 / 科目" if has_accounting_documents else "商品全名",
            "颜色条码",
            "颜色名称",
            *PURCHASE_EXPORT_SIZE_LABELS,
            "数量",
            "单价",
        ]),
        "金额",
        "备注",
    ]
    def detail_rows():
        for detail in details:
            if check_cancelled:
                check_cancelled()
            record = records_by_id.get(detail.get("document_id"), {})
            extra_fields = _dict_or_empty(record.get("extra_fields"))
            size_quantities = _dict_or_empty(detail.get("size_quantities"))
            is_transfer = record.get("document_type") in TRANSFER_DOCUMENT_TYPES
            yield [
                record.get("document_number") or record.get("id") or "",
                record.get("date") or "",
                *([] if is_accounting_export else [extra_fields.get("delivery_date") or ""]),
                record.get("document_type") or "",
                "" if is_transfer else record.get("supplier") or "",
                *([(record.get("supplier") or "") if is_transfer else ""] if has_outbound_warehouse else []),
                record.get("warehouse") or "",
                record.get("handler") or "",
                record.get("summary") or "",
                *([detail.get("product_name") or ""] if is_accounting_export else [
                    detail.get("product_code") or "",
                    detail.get("product_name") or "",
                    detail.get("color_barcode") or "",
                    detail.get("color_name") or detail.get("color_spec") or "",
                    *[size_quantities.get(size, "") for size in PURCHASE_EXPORT_SIZE_LABELS],
                    detail.get("quantity") or "",
                    detail.get("unit_price") or "",
                ]),
                _excel_number(detail.get("amount")),
                detail.get("remark") or "",
            ]

    try:
        append_export_sheets(wb, "经营历程", headers, summary_rows())
        append_export_sheets(wb, "单据明细", detail_headers, detail_rows())
        return download(wb, "进销存数据.xlsx")
    except CancelledError:
        _clean_cancelled_export_workbook(wb)
        raise
    finally:
        if not has_purchase_orders:
            details.close()


@router.get("/inventory/ending-balance")
def get_ending_inventory(
    request: Request,
    stock_date: str,
    date_start: str | None = None,
    date_end: str | None = None,
    product_code: str | None = None,
    page: int = 1,
    page_size: int = 20,
):
    repository = request.app.state.inventory_repository
    settings = request.app.state.settings
    return repository.get_ending_inventory(
        jst_stock_root=settings.jst_stock_root,
        stock_date=stock_date,
        date_start=date_start,
        date_end=date_end,
        product_code=product_code,
        page=page,
        page_size=page_size,
    )


@router.post("/inventory/import-jst-stock")
def import_jst_stock(request: Request, stock_date: str | None = None):
    if stock_date is None:
        from datetime import datetime
        now = datetime.now()
        stock_date = f"{now.month:02d}.{now.day:02d}"
    repository = request.app.state.inventory_repository
    settings = request.app.state.settings
    return repository.import_jst_stock(
        jst_stock_root=settings.jst_stock_root,
        stock_date=stock_date,
    )


@router.get("/inventory/import-purchase/template")
def download_purchase_import_template():
    return _stream_excel_workbook(_build_purchase_order_import_template(), "采购单导入模板.xlsx")


@router.get("/inventory/import-template/download/{kind}")
def download_inventory_template(kind: str):
    headers = TEMPLATE_HEADERS.get(kind)
    if headers is None:
        raise HTTPException(status_code=404, detail="未知模板类型")
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "导入数据"
    worksheet.append(headers)
    style_excel_workbook(workbook)
    names = {
        "purchase": "进货单", "purchase_return": "进货退货单",
        "sale": "销售单", "sale_return": "销售退货单", "accounting": "应收应付",
        "stock_loss": "报损单", "stock_gain": "报溢单",
        "transfer": "同价调拨单",
    }
    return _stream_excel_workbook(workbook, f"{names[kind]}通用导入模板.xlsx")


def _validate_inventory_template_master_data(repository, documents) -> None:
    supplier_names = {document.supplier for document in documents if document.document_type in {
        "进货单", "进货退货单", "应付款增加", "应付款减少",
    }}
    customer_names = {document.supplier for document in documents if document.document_type in {
        "批发销售单", "批发销售退货单", "应收款增加", "应收款减少",
    }}
    warehouse_names = {
        warehouse
        for document in documents
        for warehouse in (
            document.supplier if document.document_type == "同价调拨单" else "",
            document.warehouse,
        )
        if warehouse
    }
    subject_names = {
        str(detail.get("product_name") or "").strip()
        for document in documents
        if document.document_type in ACCOUNTING_DOCUMENT_TYPES
        for detail in document.rows
    }
    missing: list[str] = []
    ambiguous_suppliers: list[str] = []
    if supplier_names:
        supplier_brands: dict[str, set[str]] = defaultdict(set)
        for row in repository.list_suppliers():
            name = _cell_text(row.get("name"))
            if name in supplier_names:
                supplier_brands[name].add(_cell_text(row.get("brand")))
        if unknown := supplier_names - supplier_brands.keys():
            missing.append(f"供应商（供应商管理）：{'、'.join(sorted(unknown))}")
        ambiguous_suppliers = sorted(name for name, brands in supplier_brands.items() if len(brands) > 1)
    if warehouse_names:
        known = {str(row.get("name") or "").strip() for row in repository.list_warehouses()}
        if unknown := warehouse_names - known:
            missing.append(f"仓库（仓库管理）：{'、'.join(sorted(unknown))}")
    if customer_names:
        known = {str(row.get("shop_name") or "").strip() for row in repository.list_general_customer_shops() if row.get("is_active", True)}
        known.update(str(row.get("unit_name") or "").strip() for row in repository.list_general_customer_units() if row.get("shop_is_active", True))
        if unknown := customer_names - known:
            missing.append(f"一般客户（一般客户管理）：{'、'.join(sorted(unknown))}")
    if subject_names:
        known = {str(row.get("name") or "").strip() for row in repository.list_account_subjects()}
        if unknown := subject_names - known:
            missing.append(f"费用项目名/科目（科目管理）：{'、'.join(sorted(unknown))}")
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"模板中的以下档案不存在：{'；'.join(missing)}。请先在对应管理页面处理后再导入；本次未导入任何数据",
        )

    if ambiguous_suppliers:
        raise HTTPException(
            status_code=400,
            detail=f"以下供应商全名对应多个品牌：{'、'.join(ambiguous_suppliers)}。请先在供应商管理核对并区分全名，再重新导入；本次未导入任何数据",
        )


@router.post("/inventory/import-template/preview")
async def preview_inventory_template(request: Request, file: UploadFile = None):
    if file is None:
        raise HTTPException(status_code=400, detail="请选择 Excel 文件")
    content = await file.read()
    try:
        return await run_in_threadpool(_preview_inventory_template, request, content)
    except HTTPException:
        raise
    except Exception as error:
        reference = uuid4().hex[:12]
        logging.getLogger(__name__).exception("Inventory template preview failed: reference=%s", reference)
        raise HTTPException(
            status_code=500,
            detail=f"模板预检查失败（错误编号：{reference}），尚未进入导入写入阶段。请联系管理员按编号检查后端日志。",
        ) from error


def _preview_inventory_template(request: Request, content: bytes):
    kind, _, documents = _read_inventory_template_for_account(request, content)
    for document in documents:
        _require_inventory_history_write(request, {"document_type": document.document_type}, action="import")
    repository = request.app.state.inventory_repository
    _validate_inventory_template_master_data(repository, documents)
    preview = repository.preview_template_documents(documents)
    brand_by_key: dict[str, str] = {}
    brand_sources: dict[str, str] = {}
    unresolved_brand_keys: list[str] = []
    product_batches = []
    if kind != "accounting":
        repository = request.app.state.inventory_repository
        for document in documents:
            inferred_brand, source = _infer_inventory_template_brand(
                repository, document.supplier, document.warehouse, document.document_type,
            )
            if inferred_brand:
                brand_by_key[document.key] = inferred_brand
                brand_sources[document.key] = source
            else:
                unresolved_brand_keys.append(document.key)
            # Without a brand we can only flag missing codes until the user selects a fallback.
            rows = document.rows if inferred_brand else [row for row in document.rows if not _cell_text(row.get("product_code"))]
            if rows:
                product_batches.append((inferred_brand or "", rows, document.summary))
        _validate_inventory_import_product_batches(repository, product_batches)
    return {
        "kind": kind,
        "brand_by_key": brand_by_key,
        "brand_sources": brand_sources,
        "unresolved_brand_keys": unresolved_brand_keys,
        **preview,
    }


@router.get("/inventory/import-template/tasks/{task_id}")
def get_inventory_template_task(request: Request, task_id: str):
    tasks = getattr(request.app.state, "inventory_import_tasks", None)
    if tasks is None:
        raise HTTPException(status_code=503, detail="后台导入服务尚未初始化，请联系管理员重启后端")
    row = tasks.get(task_id, task_user_id(request))
    if row is None:
        raise HTTPException(status_code=404, detail="未找到该导入批次")
    request.state.audit_task_status = row["status"]
    return JSONResponse(task_response(row), headers={"Cache-Control": "no-store"})


@router.post("/inventory/import-template/tasks/{task_id}")
async def submit_inventory_template_task(request: Request, task_id: str, file: UploadFile = None):
    if not re.fullmatch(r"[a-f0-9]{32}", task_id):
        raise HTTPException(status_code=400, detail="导入批次编号格式不正确")
    if file is None:
        raise HTTPException(status_code=400, detail="请选择 Excel 文件")
    form = await request.form()
    content = await file.read()
    result = await run_in_threadpool(
        submit_inventory_import, request, task_id, file.filename, form, content, _import_inventory_template,
    )
    return JSONResponse(result, status_code=202, headers={"Cache-Control": "no-store"})


@router.post("/inventory/import-template/tasks/{task_id}/resolve-missing")
@router.post("/inventory/import-purchase/tasks/{task_id}/resolve-missing")
def resolve_missing_import_task(request: Request, task_id: str):
    if not re.fullmatch(r"[a-f0-9]{32}", task_id):
        raise HTTPException(status_code=400, detail="导入批次编号格式不正确")
    tasks = getattr(request.app.state, "inventory_import_tasks", None)
    if tasks is None:
        raise HTTPException(status_code=503, detail="后台导入服务尚未初始化，请联系管理员重启后端")
    try:
        row, closed = tasks.close_unreceived(task_id, task_user_id(request))
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return JSONResponse({"closed": closed, "task": task_response(row)}, headers={"Cache-Control": "no-store"})


@router.post("/inventory/import-template")
async def import_inventory_template(request: Request, file: UploadFile = None):
    if file is None:
        raise HTTPException(status_code=400, detail="请选择 Excel 文件")
    form = await request.form()
    content = await file.read()
    return await run_in_threadpool(_import_inventory_template, request, file.filename, form, content)


def _import_inventory_template(request: Request, filename: str | None, form: Mapping[str, object], content: bytes, *, task_id: str | None = None):
    try:
        decisions = json.loads(str(form.get("decisions") or "{}"))
    except (ValueError, TypeError) as error:
        raise HTTPException(status_code=400, detail="确认信息格式不正确") from error
    if not isinstance(decisions, dict):
        raise HTTPException(status_code=400, detail="确认信息格式不正确")
    brand = str(form.get("brand") or "").strip().lower()
    kind, sheet_name, documents = _read_inventory_template_for_account(request, content)
    repository = request.app.state.inventory_repository
    active_documents = [
        document for document in documents
        if not isinstance(decisions.get(document.key), dict)
        or decisions[document.key].get("action") != "skip"
    ]
    for document in active_documents:
        _require_inventory_history_write(request, {"document_type": document.document_type}, action="import")
    if active_documents:
        _validate_inventory_template_master_data(repository, active_documents)
    document_brands = {}
    if kind != "accounting":
        product_batches = []
        for document in active_documents:
            inferred_brand, _ = _infer_inventory_template_brand(
                repository, document.supplier, document.warehouse, document.document_type,
            )
            document_brand = inferred_brand or brand
            if not document_brand:
                raise HTTPException(status_code=400, detail="无法根据往来单位或仓库判断品牌，请选择备用品牌")
            document_brands[document.key] = document_brand
            product_batches.append((document_brand, document.rows, document.summary))
        _validate_inventory_import_product_batches(repository, product_batches)
    conflicts = {conflict["key"] for conflict in repository.preview_template_documents(documents)["conflicts"]}
    plans = []
    seen_documents: set[tuple[str, str, str, str, str]] = set()
    for document in documents:
        label = f"{document.date} {document.document_type}（摘要：{document.summary}）"
        match_key = (document.date, document.document_type, document.supplier, document.warehouse, document.summary)
        same_file_conflict = match_key in seen_documents
        seen_documents.add(match_key)
        decision = decisions.get(document.key) or {}
        if not isinstance(decision, dict):
            raise HTTPException(status_code=400, detail=f"{label}：确认信息格式不正确")
        if decision.get("action") not in (None, "overwrite", "new", "skip"):
            raise HTTPException(status_code=400, detail=f"{label}：确认选项不正确")
        if document.key in conflicts and decision.get("action") is None:
            raise HTTPException(status_code=409, detail=f"{label}：请先选择覆盖、新增或取消该单据")
        if document.key not in conflicts and decision.get("action") is not None:
            raise HTTPException(status_code=409, detail=f"{label}：冲突单据已变化，请重新预检查")
        if decision.get("action") == "skip":
            plans.append({"decision": "skip"})
            continue
        if kind == "accounting":
            details = document.rows
        else:
            document_brand = document_brands[document.key]
            details = _build_purchase_details_from_rows(
                repository,
                document.rows,
                brand=document_brand,
                fallback_unit_price=Decimal("0"),
                document_type=document.document_type,
                require_archive_product=True,
                wholesale_customer=document.supplier if kind in {"sale", "sale_return"} else "",
                wholesale_price_date=document.date if kind in {"sale", "sale_return"} else None,
                document_date=document.date,
            )
        plans.append({
            "date": document.date,
            "document_type": document.document_type, "supplier": document.supplier,
            "warehouse": document.warehouse, "handler": document.handler,
            "summary": document.summary, "details": details,
            "source_workbook": filename or "", "source_sheet": sheet_name,
            "brand": (document_brand if kind != "accounting" else ""), "decision": decision.get("action"),
            "new_summary": str(decision.get("new_summary") or "").strip(),
            "same_file_conflict": same_file_conflict,
        })
    if plans and all(plan["decision"] == "skip" for plan in plans):
        if task_id is not None:
            with repository.engine.begin() as connection:
                complete_inventory_import(connection, task_id, {"created": 0, "replaced": 0, "skipped": len(plans), "details": 0})
        return {"created": 0, "replaced": 0, "skipped": len(plans), "details": 0,
                "message": f"已取消 {len(plans)} 张单据，本次没有导入数据"}
    try:
        result = repository.import_template_documents(plans, task_id=task_id) if task_id is not None else repository.import_template_documents(plans)
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    try:
        write_operation_log(
            request, module="inventory", action="import", entity_type="inventory_record",
            entity_label=filename or "模板导入", summary=(
                f"按通用模板导入：新增 {result['created']} 条，覆盖 {result['replaced']} 条，取消 {result['skipped']} 条，"
                f"明细 {result['details']} 条"
            ), after_data={
                "filename": filename,
                **result,
                "document_contexts": inventory_log_documents(plan for plan in plans if plan["decision"] != "skip"),
            },
        )
    except Exception:
        logging.getLogger(__name__).exception("Inventory template import committed but operation log failed: %s", filename)
    return {**result, "message": (
        f"导入完成：新增 {result['created']} 条，覆盖 {result['replaced']} 条，取消 {result['skipped']} 条，"
        f"明细 {result['details']} 条"
    )}


@router.get("/inventory/import-purchase/tasks/{task_id}")
def get_purchase_import_task(request: Request, task_id: str):
    return get_inventory_template_task(request, task_id)


@router.post("/inventory/import-purchase/tasks/{task_id}")
async def submit_purchase_import_task(request: Request, task_id: str, file: UploadFile = None):
    if not re.fullmatch(r"[a-f0-9]{32}", task_id):
        raise HTTPException(status_code=400, detail="导入批次编号格式不正确")
    if file is None:
        raise HTTPException(status_code=400, detail="请选择 Excel 文件")
    form = await request.form()
    if normalize_document_type(form.get("document_type")) != "进货订单":
        raise HTTPException(status_code=400, detail="采购后台任务只支持进货订单")
    _require_inventory_history_write(request, {"document_type": "进货订单"}, action="import")
    content = await file.read()
    result = await run_in_threadpool(
        submit_inventory_import, request, task_id, file.filename, form, content,
        _import_purchase_inventory, operation="purchase",
    )
    return JSONResponse(result, status_code=202, headers={"Cache-Control": "no-store"})


@router.post("/inventory/import-purchase")
async def import_purchase_inventory(request: Request, file: UploadFile = None):
    if file is None:
        raise HTTPException(status_code=400, detail="No file uploaded")

    form = await request.form()
    content = await file.read()
    return await run_in_threadpool(_import_purchase_inventory, request, file.filename, form, content)


def _import_purchase_inventory(request: Request, filename: str | None, form: Mapping[str, object], content: bytes, *, task_id: str | None = None):
    preview_only = str(form.get("preview") or "").lower() == "true"
    try:
        decisions = json.loads(str(form.get("decisions") or "{}"))
    except (ValueError, TypeError) as error:
        raise HTTPException(status_code=400, detail="确认信息格式不正确") from error
    if not isinstance(decisions, dict):
        raise HTTPException(status_code=400, detail="确认信息格式不正确")
    document_type = normalize_document_type(form.get("document_type")) or "进货订单"
    _require_inventory_history_write(request, {"document_type": document_type}, action="import")
    if document_type not in PURCHASE_IMPORT_TYPES:
        raise HTTPException(status_code=400, detail="只支持进货订单、进货单、进货退货单、报溢单、报损单、批发销售单、批发销售退货单、同价调拨单导入")
    supplier = str(form.get("supplier") or "").strip()
    warehouse = str(form.get("warehouse") or "").strip()
    handler = str(form.get("handler") or "").strip()
    summary = str(form.get("summary") or "").strip()
    date_value = _normalize_date(str(form.get("date") or "")) or _today_text()
    delivery_date = _normalize_date(str(form.get("delivery_date") or "")) or None
    brand = str(form.get("brand") or "").strip()
    fallback_unit_price = _to_decimal(form.get("unit_price"))
    repository = request.app.state.inventory_repository
    rows, sheet_name = _read_purchase_import_rows(content)
    if not rows:
        raise HTTPException(status_code=400, detail="Excel 中没有可导入的明细")

    is_purchase_order_import = document_type == "进货订单"
    if is_purchase_order_import:
        if _purchase_order_import_has_size_columns(rows):
            raise HTTPException(status_code=400, detail="采购单导入只支持新模板：商品编码（完整商品编码）+ 数量，不再支持尺码列旧模板")
        missing_fields = _missing_purchase_order_import_fields(rows)
        if missing_fields:
            labels = "、".join(PURCHASE_ORDER_IMPORT_FIELD_LABELS[field] for field in missing_fields)
            raise HTTPException(status_code=400, detail=f"采购单导入模板必须包含并填写：{labels}")
        _validate_purchase_order_import_suppliers(repository, rows, carry_supplier=True)

    groups = _group_purchase_import_rows_by_summary(rows, "" if is_purchase_order_import else summary)
    if not groups:
        raise HTTPException(status_code=400, detail="Excel 中没有可导入的明细")

    plans: list[dict[str, object]] = []
    brand_cache = {}
    zero_price_cache = {}
    for index, group in enumerate(groups, start=1):
        fields = group.get("fields") if isinstance(group.get("fields"), dict) else {}
        group_summary = _cell_text(fields.get("summary")) if is_purchase_order_import else _first_text(fields.get("summary"), summary)
        group_supplier = _cell_text(fields.get("supplier")) if is_purchase_order_import else _first_text(fields.get("supplier"), supplier)
        group_warehouse = _cell_text(fields.get("warehouse")) if is_purchase_order_import else _first_text(fields.get("warehouse"), warehouse)
        group_handler = _cell_text(fields.get("handler")) if is_purchase_order_import else _first_text(fields.get("handler"), handler)
        group_additional_note = _cell_text(fields.get("additional_note")) if is_purchase_order_import else ""
        group_date = (
            _normalize_date(fields.get("date"))
            if is_purchase_order_import
            else _normalize_date(_first_text(fields.get("date"), date_value)) or _today_text()
        )
        group_delivery_date = (
            _normalize_date(fields.get("delivery_date"))
            if is_purchase_order_import
            else _normalize_date(_first_text(fields.get("delivery_date"), delivery_date)) or None
        )

        label = group_summary or f"第 {index} 组"
        if document_type not in {"报溢单", "报损单"} and not group_supplier:
            if document_type == "同价调拨单":
                raise HTTPException(status_code=400, detail=f"{label}：出货仓库不能为空")
            field_name = "收货客户" if document_type.startswith("批发销售") else "供货单位"
            raise HTTPException(status_code=400, detail=f"{label}：{field_name}不能为空")
        if not group_warehouse and not is_purchase_order_import:
            if document_type == "同价调拨单":
                raise HTTPException(status_code=400, detail=f"{label}：入货仓库不能为空")
            field_name = "发货仓库" if document_type.startswith("批发销售") else "收货仓库"
            raise HTTPException(status_code=400, detail=f"{label}：{field_name}不能为空")
        if not group_handler:
            raise HTTPException(status_code=400, detail=f"{label}：经手人不能为空")
        if not group_summary:
            raise HTTPException(status_code=400, detail=f"第 {index} 组：摘要不能为空")
        if is_purchase_order_import and not group_date:
            raise HTTPException(status_code=400, detail=f"{label}：采购日期不能为空")
        if document_type == "进货订单" and not group_delivery_date:
            raise HTTPException(status_code=400, detail=f"{label}：交货日期不能为空")
        existing_record = None if task_id else repository.get_record_for_append(
            date_value=group_date,
            warehouse=group_warehouse,
            document_type=document_type,
            summary=group_summary,
            supplier=group_supplier,
            allow_empty_warehouse=is_purchase_order_import,
        )

        group_rows = group.get("rows") if isinstance(group.get("rows"), list) else []
        brand_key = (group_supplier, group_warehouse)
        if brand_key not in brand_cache:
            brand_cache[brand_key] = (
                ""
                if is_purchase_order_import
                else _purchase_import_brand_for_supplier(repository, group_supplier, document_type, brand, group_warehouse)
            )
        group_brand = brand_cache[brand_key]
        if group_supplier not in zero_price_cache:
            zero_price_cache[group_supplier] = _allows_zero_unit_price(
                repository, {"document_type": document_type, "supplier": group_supplier},
            )
        plans.append({
            "key": str(index),
            "document_type": document_type,
            "summary": group_summary,
            "supplier": group_supplier,
            "warehouse": group_warehouse,
            "handler": group_handler,
            "additional_note": group_additional_note,
            "date": group_date,
            "delivery_date": group_delivery_date,
            "brand": group_brand,
            "rows": group_rows,
            "existing_record": existing_record,
            "preserve_explicit_zero_price": zero_price_cache[group_supplier],
        })

    if task_id:
        targets = repository.purchase_import_targets(plans)
        for plan in plans:
            plan["existing_record"] = targets[plan["key"]]
    preview = _preview_purchase_import_plans(repository, plans, document_type)
    conflicts = {conflict["key"]: conflict for conflict in preview["conflicts"]}
    for plan in plans:
        conflict = conflicts.get(plan["key"])
        if preview_only:
            continue
        decision = decisions.get(plan["key"]) or {}
        if not isinstance(decision, dict) or decision.get("action") not in (None, "overwrite", "new", "skip"):
            raise HTTPException(status_code=400, detail=f"摘要 {plan['summary']}：确认选项不正确")
        action = decision.get("action")
        if action == "skip" and not conflict:
            raise HTTPException(status_code=409, detail=f"摘要 {plan['summary']} 的冲突已变化，请重新预检查")
        if conflict and not action:
            raise HTTPException(status_code=409, detail=f"摘要 {plan['summary']} 与同日同类型、同往来单位、同仓库单据重复，请先预检查并确认处理方式")
        if action == "overwrite" and (not conflict or not plan["existing_record"]):
            raise HTTPException(status_code=409, detail=f"摘要 {plan['summary']} 的覆盖目标已变化，请重新预检查")
        if action is None and plan["existing_record"]:
            raise HTTPException(status_code=409, detail=f"摘要 {plan['summary']} 已有可覆盖单据，请重新预检查")
        if action == "new":
            new_summary = _cell_text(decision.get("new_summary"))
            if not conflict or not new_summary or new_summary == plan["summary"]:
                raise HTTPException(status_code=400, detail=f"摘要 {plan['summary']}：新建时必须填写不同的摘要")
            plan["summary"] = new_summary
            plan["existing_record"] = None
        plan["decision"] = action
    if preview_only:
        if is_purchase_order_import:
            _prepare_purchase_order_archive_context(repository, [
                (plan["rows"], plan["summary"]) for plan in plans
            ], enrich=False)
        else:
            _validate_inventory_import_product_batches(repository, [
                (plan["brand"], plan["rows"], plan["summary"]) for plan in plans
            ])
        if task_id:
            with repository.engine.begin() as connection:
                complete_inventory_import(connection, task_id, {"preview": preview})
        return preview
    skipped_docs = sum(plan["decision"] == "skip" for plan in plans)
    plans = [plan for plan in plans if plan["decision"] != "skip"]
    if not plans:
        if task_id:
            with repository.engine.begin() as connection:
                complete_inventory_import(connection, task_id, {"created": 0, "replaced": 0, "skipped": skipped_docs, "details": 0})
        return {"created": 0, "replaced": 0, "skipped": skipped_docs, "details": 0,
                "message": f"已取消 {skipped_docs} 张单据，本次没有导入数据"}

    effective_summaries: set[tuple[str, str, str, str, str]] = set()
    for plan in plans:
        summary_key = (str(plan["date"]), document_type, str(plan["supplier"]), str(plan["warehouse"]), str(plan["summary"]))
        if summary_key in effective_summaries:
            raise HTTPException(status_code=409, detail=f"摘要 {plan['summary']} 的同日同类型、同往来单位、同仓库单据在本次导入中重复，请修改新建摘要")
        effective_summaries.add(summary_key)
        if not task_id and plan["decision"] == "new" and repository.get_record_for_append(
            date_value=plan["date"], document_type=document_type, supplier=plan["supplier"],
            warehouse=plan["warehouse"], summary=plan["summary"], allow_empty_warehouse=is_purchase_order_import,
        ):
            raise HTTPException(status_code=409, detail=f"新摘要 {plan['summary']} 已存在，请修改后重试")

    archive_contexts = {}
    if is_purchase_order_import:
        archive_contexts[""] = _prepare_purchase_order_archive_context(repository, [
            (plan["rows"], plan["summary"]) for plan in plans
        ])
    elif task_id:
        codes_by_brand = defaultdict(set)
        for plan in plans:
            codes_by_brand[plan["brand"]].update(
                str(row["product_code"]) for row in plan["rows"] if _to_decimal(row["quantity"]) != 0
            )
        with repository.engine.connect() as connection:
            colors = _load_color_barcodes(connection)
            for plan_brand, codes in codes_by_brand.items():
                lookup = _load_purchase_product_lookup(connection, plan_brand, _inventory_import_lookup_codes(codes))
                ranges = {_cell_text(info.get("size_range")) for info in _purchase_product_lookup_infos(lookup) if info.get("size_range")}
                archive_contexts[plan_brand] = (colors, lookup, _load_purchase_size_group_items(connection, ranges))
    if not is_purchase_order_import:
        _validate_inventory_import_product_batches(repository, [
            (plan["brand"], plan["rows"], plan["summary"]) for plan in plans
        ], archive_contexts=archive_contexts)
    for plan in plans:
        is_wholesale_import = document_type in WHOLESALE_DOCUMENT_TYPES
        plan["details"] = _build_purchase_details_from_rows(
            repository,
            plan["rows"],
            brand=str(plan["brand"]),
            fallback_unit_price=fallback_unit_price,
            document_type=document_type,
            prefer_lookup_unit_price=document_type not in (WHOLESALE_DOCUMENT_TYPES | PURCHASE_COST_DOCUMENT_TYPES),
            require_archive_product_code=is_purchase_order_import,
            require_archive_product=not is_purchase_order_import,
            preserve_explicit_zero_price=bool(plan["preserve_explicit_zero_price"]),
            wholesale_customer=_cell_text(plan["supplier"]) if is_wholesale_import else "",
            wholesale_price_date=plan["date"] if is_wholesale_import else None,
            wholesale_exclude_document_id=(
                plan["existing_record"].get("id")
                if is_wholesale_import and isinstance(plan.get("existing_record"), dict)
                else None
            ),
            document_date=plan["date"],
            document_id=(
                plan["existing_record"].get("id")
                if isinstance(plan.get("existing_record"), dict)
                else None
            ),
            **({"archive_context": archive_contexts[plan["brand"]]} if archive_contexts else {}),
        )

    if task_id:
        # Release parsed rows and archive candidates before buffering DB writes.
        for plan in plans:
            plan.pop("rows", None)
        groups.clear()
        rows.clear()
        archive_contexts.clear()
        if not is_purchase_order_import:
            del lookup, codes_by_brand
        del group, group_rows
        for plan in plans:
            plan_delivery_date = _cell_text(plan["delivery_date"])
            plan["record"] = {
                "date": plan["date"], "document_type": document_type,
                "supplier": plan["supplier"], "warehouse": plan["warehouse"],
                "handler": plan["handler"], "summary": plan["summary"],
                "additional_note": plan["additional_note"], "source_workbook": filename or "",
                "source_sheet": sheet_name, "source_row_number": "import_purchase",
                "extra_fields": {"delivery_date": plan_delivery_date} if plan_delivery_date else None,
                "raw_payload": {"import_type": "purchase_detail", "brand": plan["brand"], "delivery_date": plan_delivery_date},
            }
        try:
            written = repository.import_purchase_documents(plans, skipped=skipped_docs, task_id=task_id)
        except ValueError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        records = written.pop("records")
        try:
            write_operation_log(
                request, module="purchase", action="import_purchase", entity_type="inventory_record",
                entity_label=filename or "采购单导入",
                summary=f"导入进货订单：新增 {written['created']}，覆盖 {written['replaced']}，取消 {written['skipped']}，明细 {written['details']}",
                after_data={"task_id": task_id, "filename": filename, **written, "documents": records[:200]},
            )
        except Exception:
            logging.getLogger(__name__).exception("Purchase import committed but operation log failed: task=%s", task_id)
        return written

    created_docs = 0
    created_details = 0
    replaced_docs = 0
    replaced_details = 0
    first_doc: dict[str, object] | None = None
    created_records: list[dict[str, object]] = []
    replaced_records: list[dict[str, object]] = []
    for plan in plans:
        try:
            repository.validate_customer_record({"document_type": document_type, "supplier": plan["supplier"]})
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        current_target = repository.get_record_for_append(
            date_value=plan["date"], document_type=document_type, supplier=plan["supplier"],
            warehouse=plan["warehouse"], summary=plan["summary"], allow_empty_warehouse=is_purchase_order_import,
        )
        if plan["decision"] == "new" and current_target:
            raise HTTPException(status_code=409, detail=f"新摘要 {plan['summary']} 已存在，请重新预检查")
        if plan["decision"] == "overwrite":
            target = plan["existing_record"]
            if current_target is None or current_target.get("id") != target.get("id"):
                raise HTTPException(status_code=409, detail=f"摘要 {plan['summary']} 的覆盖目标已变化，请重新预检查")
        elif plan["decision"] is None and current_target:
            raise HTTPException(status_code=409, detail=f"摘要 {plan['summary']} 已存在，请重新预检查")

    for plan in plans:
        details = plan["details"] if isinstance(plan.get("details"), list) else []
        total_count = sum((_to_decimal(detail.get("quantity")) for detail in details), Decimal("0"))
        total_amount = sum((_to_decimal(detail.get("amount")) for detail in details), Decimal("0"))
        plan_delivery_date = _cell_text(plan.get("delivery_date"))
        plan_brand = _cell_text(plan.get("brand"))
        doc_payload = {
            "date": plan["date"],
            "supplier": plan["supplier"],
            "warehouse": plan["warehouse"],
            "document_type": document_type,
            "handler": plan["handler"],
            "summary": plan["summary"],
            "additional_note": plan["additional_note"],
            "total_count": _fmt_decimal(total_count),
            "amount": _fmt_decimal(total_amount) if total_amount else None,
            "source_workbook": filename or "",
            "source_sheet": sheet_name,
            "source_row_number": "import_purchase",
            "extra_fields": {"delivery_date": plan_delivery_date} if plan_delivery_date else None,
            "raw_payload": {"import_type": "purchase_detail", "brand": plan_brand, "delivery_date": plan_delivery_date},
        }
        detail_payloads = []
        existing_record = plan.get("existing_record") if isinstance(plan.get("existing_record"), dict) else None
        if existing_record:
            doc_id = existing_record.get("id")
            if doc_id is None:
                raise HTTPException(status_code=400, detail=f"摘要 {plan['summary']} 对应的已有单据编号异常，无法覆盖")
            for detail in details:
                item = dict(detail)
                item["document_id"] = doc_id
                detail_payloads.append(item)
            doc = repository.overwrite_imported_document(
                int(doc_id), expected_date=plan["date"], expected_summary=str(plan["summary"]),
                expected_document_type=document_type, expected_supplier=str(plan["supplier"]),
                expected_warehouse=str(plan["warehouse"]), record=doc_payload, details=detail_payloads,
            )
            if doc is None:
                raise HTTPException(status_code=409, detail=f"摘要 {plan['summary']} 的覆盖目标已变化，请重新预检查")
            replaced_docs += 1
            replaced_details += len(detail_payloads)
            replaced_records.append(doc)
        else:
            try:
                doc = repository.create_record(doc_payload)
            except ValueError as error:
                raise HTTPException(status_code=400, detail=str(error)) from error
            created_records.append(doc)
            created_docs += 1
            for detail in details:
                item = dict(detail)
                item["document_id"] = doc["id"]
                detail_payloads.append(item)
            repository.create_details(detail_payloads, doc["id"])
            created_details += len(detail_payloads)
        if first_doc is None:
            first_doc = doc
    total_details = created_details + replaced_details
    summary_parts = [f"新增 {created_docs} 条单据"]
    if replaced_docs:
        summary_parts.append(f"覆盖 {replaced_docs} 条单据")
    if skipped_docs:
        summary_parts.append(f"取消 {skipped_docs} 条单据")
    summary_parts.append(f"{total_details} 条明细")
    result_message = f"导入完成：{'，'.join(summary_parts)}"
    affected_records = [*created_records, *replaced_records]
    document_numbers = _document_numbers(affected_records)

    write_operation_log(
        request,
        module="purchase" if document_type == "进货订单" else "inventory",
        action="import_purchase",
        entity_type="inventory_record",
        entity_label=_document_log_label(document_numbers, filename or "采购/进销存导入"),
        summary=f"导入{document_type}：{'，'.join(summary_parts)}" + (
            f"；单据编号：{'、'.join(document_numbers[:10])}" if document_numbers else ""
        ),
        after_data={
            "filename": filename,
            "document_type": document_type,
            "documents": created_records[:200],
            "replaced_documents": replaced_records[:200],
            "document_numbers": document_numbers,
            "document_count": created_docs,
            "replaced_count": replaced_docs,
            "skipped_count": skipped_docs,
            "detail_count": total_details,
            "created_detail_count": created_details,
            "replaced_detail_count": replaced_details,
        },
    )
    return {
        "created": created_docs,
        "replaced": replaced_docs,
        "skipped": skipped_docs,
        "details": total_details,
        "message": result_message,
        "item": first_doc,
    }


@router.get("/inventory/purchase-order-requirements")
def list_purchase_order_requirements(request: Request):
    repository = request.app.state.inventory_repository
    saved_rows = {
        _cell_text(row.get("brand")).lower(): row
        for row in repository.list_purchase_order_requirement_templates()
        if _cell_text(row.get("brand"))
    }
    items: list[dict[str, object]] = []
    seen_brands: set[str] = set()
    for brand in PURCHASE_ORDER_REQUIREMENT_BRANDS:
        row = saved_rows.get(brand)
        seen_brands.add(brand)
        items.append({
            "brand": brand,
            "label": PURCHASE_ORDER_REQUIREMENT_BRAND_LABELS.get(brand, brand),
            "content": str(row.get("content") if row and row.get("content") is not None else PURCHASE_ORDER_REQUIREMENTS_BY_BRAND.get(brand, "")),
            "default_content": PURCHASE_ORDER_REQUIREMENTS_BY_BRAND.get(brand, ""),
            "updated_at": row.get("updated_at") if row else None,
            "is_custom": row is not None,
        })

    for brand, row in sorted(saved_rows.items()):
        if brand in seen_brands:
            continue
        items.append({
            "brand": brand,
            "label": PURCHASE_ORDER_REQUIREMENT_BRAND_LABELS.get(brand, brand),
            "content": str(row.get("content") if row.get("content") is not None else ""),
            "default_content": PURCHASE_ORDER_REQUIREMENTS_BY_BRAND.get(brand, ""),
            "updated_at": row.get("updated_at"),
            "is_custom": True,
        })
    return {"items": items}


@router.put("/inventory/purchase-order-requirements/{brand}")
def update_purchase_order_requirement(request: Request, brand: str, payload: dict):
    normalized_brand = str(brand or "").strip().lower()
    if normalized_brand not in SUPPLIER_BRANDS:
        raise HTTPException(status_code=400, detail="品牌无效")
    repository = request.app.state.inventory_repository
    content = payload.get("content")
    item = repository.upsert_purchase_order_requirement_template(
        normalized_brand,
        "" if content is None else str(content),
    )
    write_operation_log(
        request,
        module="purchase",
        action="update_requirement",
        entity_type="purchase_order_requirement",
        entity_id=normalized_brand,
        entity_label=PURCHASE_ORDER_REQUIREMENT_BRAND_LABELS.get(normalized_brand, normalized_brand),
        summary=f"修改订单要求 {PURCHASE_ORDER_REQUIREMENT_BRAND_LABELS.get(normalized_brand, normalized_brand)}",
        after_data=item,
    )
    return {
        "item": {
            **item,
            "label": PURCHASE_ORDER_REQUIREMENT_BRAND_LABELS.get(normalized_brand, normalized_brand),
            "default_content": PURCHASE_ORDER_REQUIREMENTS_BY_BRAND.get(normalized_brand, ""),
            "is_custom": True,
        },
        "message": "保存成功",
    }


@router.get("/inventory/brands")
def list_inventory_brands(request: Request):
    return {"items": request.app.state.inventory_repository.list_inventory_brand_options()}


@router.get("/inventory/general-customer-shops")
def list_general_customer_shops(request: Request):
    repository = request.app.state.inventory_repository
    names = directory_names(request, CUSTOMERS)
    rows = repository.list_general_customer_shops(user_id=_current_account_id(request))
    return {"items": rows if names is None else [row for row in rows if row["customer_name"] in names]}


@router.get("/inventory/general-customer-balances")
def get_general_customer_balances(
    request: Request, date_start: str | None = None, date_end: str | None = None,
):
    start = parse_date(date_start) if date_start else None
    end = parse_date(date_end) if date_end else None
    if date_start and start is None:
        raise HTTPException(status_code=400, detail="起始日期无效")
    if date_end and end is None:
        raise HTTPException(status_code=400, detail="截止日期无效")
    if start and end and start > end:
        raise HTTPException(status_code=400, detail="起始日期不能晚于截止日期")
    normalized_start = start.isoformat() if start else None
    normalized_end = end.isoformat() if end else None
    items = request.app.state.inventory_repository.general_customer_ending_balances(
        date_start=normalized_start, date_end=normalized_end,
    )
    names = customer_ledger_names(request)
    if names is not None:
        items = [row for row in items if row["name"] in names]
    return {"items": items, "date_start": normalized_start, "date_end": normalized_end}


@router.get("/inventory/account-subjects")
def list_inventory_account_subjects(request: Request):
    repository = request.app.state.inventory_repository
    return {"items": repository.list_account_subjects()}


@router.post("/inventory/account-subjects")
def create_inventory_account_subject(request: Request, payload: dict):
    repository = request.app.state.inventory_repository
    name = str(payload.get("name") or "").strip()
    category = str(payload.get("category") or "收入类").strip() or "收入类"
    if not name:
        raise HTTPException(status_code=400, detail="科目名称不能为空")
    if category not in ACCOUNT_SUBJECT_CATEGORIES:
        raise HTTPException(status_code=400, detail="科目分类无效")
    try:
        item = repository.create_account_subject({
            "code": payload.get("code"),
            "category": category,
            "name": name,
        })
    except Exception as error:
        raise HTTPException(status_code=400, detail=f"科目 '{name}' 已存在或无法创建") from error
    label = str(item.get("name") or item.get("id") or "").strip()
    write_operation_log(
        request,
        module="account_subject",
        action="create",
        entity_type="inventory_account_subject",
        entity_id=item.get("id"),
        entity_label=label,
        summary=f"新增科目 {label}".strip(),
        before_data=None,
        after_data=item,
    )
    return {
        "item": item,
        "message": "创建成功",
    }


@router.put("/inventory/account-subjects/{subject_id}")
def update_inventory_account_subject(request: Request, subject_id: int, payload: dict):
    repository = request.app.state.inventory_repository
    name = str(payload.get("name") or "").strip()
    requested_category = str(payload.get("category") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="科目名称不能为空")
    if requested_category and requested_category not in ACCOUNT_SUBJECT_CATEGORIES:
        raise HTTPException(status_code=400, detail="科目分类无效")
    before = repository.get_account_subject(subject_id)
    if before is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    category = requested_category or str(before.get("category") or "收入类").strip() or "收入类"
    try:
        record, synced_detail_count = repository.update_account_subject(subject_id, {"name": name, "category": category})
    except Exception as error:
        raise HTTPException(status_code=400, detail=f"科目 '{name}' 已存在或无法保存") from error
    if record is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    label = str(record.get("name") or before.get("name") or subject_id).strip()
    changes = build_changed_fields(before, record, ACCOUNT_SUBJECT_FIELD_LABELS)
    summary = summarize_changes("编辑科目", label, changes)
    if synced_detail_count:
        summary = f"{summary}；同步更新 {synced_detail_count} 条经营历程明细"
    write_operation_log(
        request,
        module="account_subject",
        action="update",
        entity_type="inventory_account_subject",
        entity_id=subject_id,
        entity_label=label,
        summary=summary,
        changed_fields=changes,
        before_data=before,
        after_data=record,
    )
    return {
        "item": record,
        "synced_detail_count": synced_detail_count,
        "message": f"更新成功，同步修改 {synced_detail_count} 条经营历程明细",
    }


@router.delete("/inventory/account-subjects/{subject_id}")
def delete_inventory_account_subject(request: Request, subject_id: int):
    repository = request.app.state.inventory_repository
    before = repository.get_account_subject(subject_id)
    if before is None:
        raise HTTPException(status_code=404, detail="Subject not found")
    if not repository.delete_account_subject(subject_id):
        raise HTTPException(status_code=404, detail="Subject not found")
    label = str(before.get("name") or subject_id).strip()
    write_operation_log(
        request,
        module="account_subject",
        action="delete",
        entity_type="inventory_account_subject",
        entity_id=subject_id,
        entity_label=label,
        summary=f"删除科目 {label}".strip(),
        before_data=before,
        after_data=None,
    )
    return {"message": "删除成功"}


@router.get("/inventory/general-customer-brands")
def list_general_customer_brands(request: Request):
    repository = request.app.state.inventory_repository
    rows = repository.list_general_customer_brands(user_id=_current_account_id(request))
    return {"items": [row for row in rows if can_view_brand(request, CUSTOMERS, str(row["id"]))]}


@router.post("/inventory/general-customer-brands")
def create_general_customer_brand(request: Request, payload: dict):
    require_brand(request, CUSTOMERS, None)
    repository = request.app.state.inventory_repository
    name = str(payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="品牌名称不能为空")
    if repository.get_general_customer_brand_by_name(name):
        raise HTTPException(status_code=400, detail=f"品牌 '{name}' 已存在")
    item = repository.create_general_customer_brand({"name": name})
    label = str(item.get("name") or item.get("id") or "").strip()
    write_operation_log(
        request,
        module="general_customer",
        action="create",
        entity_type="general_customer_brand",
        entity_id=item.get("id"),
        entity_label=label,
        summary=f"新增一般客户品牌 {label}".strip(),
        before_data=None,
        after_data=item,
    )
    return {
        "item": item,
        "message": "创建成功",
    }


@router.put("/inventory/general-customer-brands/order")
def reorder_general_customer_brands(request: Request, payload: dict):
    require_brand(request, CUSTOMERS, None)
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    ids = _ordered_ids(payload)
    if not repository.reorder_general_customer_brands(user_id, ids):
        raise HTTPException(status_code=409, detail="品牌列表已变更，请刷新后重试")
    write_operation_log(
        request,
        module="general_customer",
        action="reorder",
        entity_type="general_customer_brand_order",
        entity_id=None,
        entity_label="一般客户品牌",
        summary="调整个人一般客户品牌排序",
        before_data=None,
        after_data={"scope": "personal", "ids": ids},
    )
    return {"message": "排序已保存"}


@router.put("/inventory/general-customer-brands/{brand_id}")
def update_general_customer_brand(request: Request, brand_id: int, payload: dict):
    repository = request.app.state.inventory_repository
    name = str(payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="品牌名称不能为空")
    existing = repository.get_general_customer_brand_by_name(name)
    if existing and existing.get("id") != brand_id:
        raise HTTPException(status_code=400, detail=f"品牌 '{name}' 已存在")
    require_brand(request, CUSTOMERS, str(brand_id))
    before = repository.get_general_customer_brand(brand_id)
    if before is None:
        raise HTTPException(status_code=404, detail="Brand not found")
    record = repository.update_general_customer_brand(brand_id, {"name": name})
    if record is None:
        raise HTTPException(status_code=404, detail="Brand not found")
    label = str(record.get("name") or before.get("name") or brand_id).strip()
    changes = build_changed_fields(before, record, GENERAL_CUSTOMER_BRAND_FIELD_LABELS)
    write_operation_log(
        request,
        module="general_customer",
        action="update",
        entity_type="general_customer_brand",
        entity_id=brand_id,
        entity_label=label,
        summary=summarize_changes("编辑一般客户品牌", label, changes),
        changed_fields=changes,
        before_data=before,
        after_data=record,
    )
    return {"item": record, "message": "更新成功"}


@router.delete("/inventory/general-customer-brands/{brand_id}")
def delete_general_customer_brand(request: Request, brand_id: int):
    repository = request.app.state.inventory_repository
    require_brand(request, CUSTOMERS, str(brand_id))
    before = repository.get_general_customer_brand(brand_id)
    if before is None:
        raise HTTPException(status_code=404, detail="Brand not found")
    try:
        result = repository.delete_general_customer_brand(brand_id)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if result == "not_found":
        raise HTTPException(status_code=404, detail="Brand not found")
    label = str(before.get("name") or brand_id).strip()
    write_operation_log(
        request,
        module="general_customer",
        action="delete",
        entity_type="general_customer_brand",
        entity_id=brand_id,
        entity_label=label,
        summary=f"删除一般客户品牌 {label}".strip(),
        before_data=before,
        after_data=None,
    )
    return {"message": "删除成功"}


@router.post("/inventory/general-customer-shops")
def create_general_customer_shop(request: Request, payload: dict):
    repository = request.app.state.inventory_repository
    customer_name = str(payload.get("customer_name") or "").strip()
    require_directory_brand(request, CUSTOMERS, customer_name)
    shop_name = str(payload.get("shop_name") or "").strip()
    if not customer_name:
        raise HTTPException(status_code=400, detail="品牌名称不能为空")
    if not shop_name:
        raise HTTPException(status_code=400, detail="店铺名称不能为空")
    existing = repository.get_general_customer_shop_by_name(customer_name, shop_name)
    if existing:
        raise HTTPException(status_code=400, detail=f"店铺 '{customer_name} / {shop_name}' 已存在")
    payload["customer_name"] = customer_name
    payload["shop_name"] = shop_name
    item = repository.create_general_customer_shop(payload)
    label = f"{customer_name} / {shop_name}"
    write_operation_log(
        request,
        module="general_customer",
        action="create",
        entity_type="general_customer_shop",
        entity_id=item.get("id"),
        entity_label=label,
        summary=f"新增一般客户店铺 {label}".strip(),
        before_data=None,
        after_data=item,
    )
    return {"item": item, "message": "创建成功"}


@router.put("/inventory/general-customer-shops/order")
def reorder_general_customer_shops(request: Request, payload: dict):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    customer_name = str(payload.get("customer_name") or "").strip()
    require_directory_brand(request, CUSTOMERS, customer_name)
    if not customer_name:
        raise HTTPException(status_code=400, detail="请选择品牌")
    ids = _ordered_ids(payload)
    if not repository.reorder_general_customer_shops(user_id, customer_name, ids):
        raise HTTPException(status_code=409, detail="店铺列表已变更，请刷新后重试")
    write_operation_log(
        request,
        module="general_customer",
        action="reorder",
        entity_type="general_customer_shop_order",
        entity_id=None,
        entity_label=customer_name,
        summary=f"调整个人一般客户店铺排序：{customer_name}",
        before_data=None,
        after_data={"scope": "personal", "customer_name": customer_name, "ids": ids},
    )
    return {"message": "排序已保存"}


@router.put("/inventory/general-customer-shops/{shop_id}")
def update_general_customer_shop(request: Request, shop_id: int, payload: dict):
    repository = request.app.state.inventory_repository
    payload["customer_name"] = str(payload.get("customer_name") or "").strip()
    require_directory_brand(request, CUSTOMERS, payload["customer_name"])
    payload["shop_name"] = str(payload.get("shop_name") or "").strip()
    if not payload["customer_name"]:
        raise HTTPException(status_code=400, detail="品牌名称不能为空")
    if not payload["shop_name"]:
        raise HTTPException(status_code=400, detail="店铺名称不能为空")
    before = repository.get_general_customer_shop(shop_id)
    if before:
        require_directory_brand(request, CUSTOMERS, before.get("customer_name"))
    if before is None:
        raise HTTPException(status_code=404, detail="Shop not found")
    try:
        record = repository.update_general_customer_shop(shop_id, payload)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if record is None:
        raise HTTPException(status_code=404, detail="Shop not found")
    label = f"{record.get('customer_name') or ''} / {record.get('shop_name') or ''}".strip()
    changes = build_changed_fields(before, record, GENERAL_CUSTOMER_SHOP_FIELD_LABELS)
    write_operation_log(
        request,
        module="general_customer",
        action="update",
        entity_type="general_customer_shop",
        entity_id=shop_id,
        entity_label=label,
        summary=summarize_changes("编辑一般客户店铺", label, changes),
        changed_fields=changes,
        before_data=before,
        after_data=record,
    )
    return {"item": record, "message": "更新成功"}


@router.put("/inventory/general-customer-shops/{shop_id}/status")
def set_general_customer_shop_status(request: Request, shop_id: int, payload: dict):
    repository = request.app.state.inventory_repository
    is_active = payload.get("is_active")
    if not isinstance(is_active, bool):
        raise HTTPException(status_code=400, detail="is_active 必须为布尔值")
    before = repository.get_general_customer_shop(shop_id)
    if before:
        require_directory_brand(request, CUSTOMERS, before.get("customer_name"))
    if before is None:
        raise HTTPException(status_code=404, detail="Shop not found")
    item = repository.set_general_customer_shop_status(shop_id, is_active=is_active)
    if item is None:
        raise HTTPException(status_code=404, detail="Shop not found")
    action_label = "启用" if is_active else "停用"
    label = f"{item.get('customer_name') or ''} / {item.get('shop_name') or ''}".strip()
    write_operation_log(
        request, module="general_customer", action="update",
        entity_type="general_customer_shop", entity_id=shop_id, entity_label=label,
        summary=f"{action_label}一般客户店铺 {label}", before_data=before, after_data=item,
    )
    return {"item": item, "message": f"店铺已{action_label}"}


@router.delete("/inventory/general-customer-shops/{shop_id}")
def delete_general_customer_shop(request: Request, shop_id: int):
    repository = request.app.state.inventory_repository
    before = repository.get_general_customer_shop(shop_id)
    if before:
        require_directory_brand(request, CUSTOMERS, before.get("customer_name"))
    if before is None:
        raise HTTPException(status_code=404, detail="Shop not found")
    if not repository.delete_general_customer_shop(shop_id):
        raise HTTPException(status_code=404, detail="Shop not found")
    after = repository.get_general_customer_shop(shop_id)
    disabled = after is not None
    label = f"{before.get('customer_name') or ''} / {before.get('shop_name') or ''}".strip()
    write_operation_log(
        request,
        module="general_customer",
        action="update" if disabled else "delete",
        entity_type="general_customer_shop",
        entity_id=shop_id,
        entity_label=label,
        summary=f"{'停用' if disabled else '删除'}一般客户店铺 {label}".strip(),
        before_data=before,
        after_data=after,
    )
    return {"item": after, "message": "店铺已有历史业务，已停用，历史单据和查账入口保留" if disabled else "删除成功"}


@router.get("/inventory/general-customer-units")
def list_general_customer_units(request: Request):
    repository = request.app.state.inventory_repository
    names = directory_names(request, CUSTOMERS)
    rows = repository.list_general_customer_units(user_id=_current_account_id(request))
    return {"items": rows if names is None else [row for row in rows if row["customer_name"] in names]}


@router.post("/inventory/general-customer-units")
def create_general_customer_unit(request: Request, payload: dict):
    repository = request.app.state.inventory_repository
    shop_id = int(payload.get("shop_id") or 0)
    unit_name = str(payload.get("unit_name") or "").strip()
    shop = repository.get_general_customer_shop(shop_id)
    if shop:
        require_directory_brand(request, CUSTOMERS, shop.get("customer_name"))
    if shop is None:
        raise HTTPException(status_code=400, detail="所属店铺不存在")
    if shop.get("is_active") is False:
        raise HTTPException(status_code=400, detail="所属店铺已停用，请先启用店铺后再新增单位")
    if not unit_name:
        raise HTTPException(status_code=400, detail="单位名称不能为空")
    if repository.get_general_customer_unit_by_name(shop_id, unit_name):
        raise HTTPException(status_code=400, detail=f"单位 '{unit_name}' 已存在")
    try:
        item = repository.create_general_customer_unit({"shop_id": shop_id, "unit_name": unit_name})
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    label = f"{shop.get('customer_name') or ''} / {shop.get('shop_name') or ''} / {unit_name}".strip()
    write_operation_log(
        request,
        module="general_customer",
        action="create",
        entity_type="general_customer_unit",
        entity_id=item.get("id"),
        entity_label=label,
        summary=f"新增一般客户单位 {label}",
        before_data=None,
        after_data=item,
    )
    return {"item": item, "message": "创建成功"}


@router.put("/inventory/general-customer-units/order")
def reorder_general_customer_units(request: Request, payload: dict):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    try:
        shop_id = int(payload.get("shop_id") or 0)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="店铺信息不正确") from exc
    if shop_id <= 0:
        raise HTTPException(status_code=400, detail="请选择店铺")
    ids = _ordered_ids(payload)
    shop = repository.get_general_customer_shop(shop_id)
    require_directory_brand(request, CUSTOMERS, (shop or {}).get("customer_name"))
    if not repository.reorder_general_customer_units(user_id, shop_id, ids):
        raise HTTPException(status_code=409, detail="单位列表已变更，请刷新后重试")
    write_operation_log(
        request,
        module="general_customer",
        action="reorder",
        entity_type="general_customer_unit_order",
        entity_id=None,
        entity_label=str(shop.get("shop_name") or shop_id) if shop else str(shop_id),
        summary=f"调整个人一般客户单位排序：{shop.get('shop_name') if shop else shop_id}",
        before_data=None,
        after_data={"scope": "personal", "shop_id": shop_id, "ids": ids},
    )
    return {"message": "排序已保存"}


@router.put("/inventory/general-customer-units/{unit_id}")
def update_general_customer_unit(request: Request, unit_id: int, payload: dict):
    repository = request.app.state.inventory_repository
    shop_id = int(payload.get("shop_id") or 0)
    unit_name = str(payload.get("unit_name") or "").strip()
    before = repository.get_general_customer_unit(unit_id)
    if before:
        require_directory_brand(request, CUSTOMERS, before.get("customer_name"))
    if before is None:
        raise HTTPException(status_code=404, detail="Unit not found")
    shop = repository.get_general_customer_shop(shop_id)
    if shop:
        require_directory_brand(request, CUSTOMERS, shop.get("customer_name"))
    if shop is None:
        raise HTTPException(status_code=400, detail="所属店铺不存在")
    if not unit_name:
        raise HTTPException(status_code=400, detail="单位名称不能为空")
    duplicate = repository.get_general_customer_unit_by_name(shop_id, unit_name)
    if duplicate and int(duplicate.get("id") or 0) != unit_id:
        raise HTTPException(status_code=400, detail=f"单位 '{unit_name}' 已存在")
    try:
        item = repository.update_general_customer_unit(unit_id, {"shop_id": shop_id, "unit_name": unit_name})
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if item is None:
        raise HTTPException(status_code=404, detail="Unit not found")
    label = f"{item.get('customer_name') or ''} / {item.get('shop_name') or ''} / {unit_name}".strip()
    changes = build_changed_fields(before, item, GENERAL_CUSTOMER_UNIT_FIELD_LABELS)
    write_operation_log(
        request,
        module="general_customer",
        action="update",
        entity_type="general_customer_unit",
        entity_id=unit_id,
        entity_label=label,
        summary=summarize_changes("编辑一般客户单位", label, changes),
        changed_fields=changes,
        before_data=before,
        after_data=item,
    )
    return {"item": item, "message": "更新成功"}


@router.delete("/inventory/general-customer-units/{unit_id}")
def delete_general_customer_unit(request: Request, unit_id: int):
    repository = request.app.state.inventory_repository
    before = repository.get_general_customer_unit(unit_id)
    if before:
        require_directory_brand(request, CUSTOMERS, before.get("customer_name"))
    if before is None:
        raise HTTPException(status_code=404, detail="Unit not found")
    try:
        deleted = repository.delete_general_customer_unit(unit_id)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if not deleted:
        raise HTTPException(status_code=404, detail="Unit not found")
    label = f"{before.get('customer_name') or ''} / {before.get('shop_name') or ''} / {before.get('unit_name') or ''}".strip()
    write_operation_log(
        request,
        module="general_customer",
        action="delete",
        entity_type="general_customer_unit",
        entity_id=unit_id,
        entity_label=label,
        summary=f"删除一般客户单位 {label}",
        before_data=before,
        after_data=None,
    )
    return {"message": "删除成功"}


@router.get("/inventory/counterparty-ledger")
def get_counterparty_ledger(
    request: Request,
    counterparty_type: str,
    name: str,
    date_start: str | None = None,
    date_end: str | None = None,
    sort_by: LedgerSortKey = "row_number",
    sort_direction: LedgerSortDirection = "asc",
):
    counterparty_type = str(counterparty_type or "").strip()
    if counterparty_type not in {"supplier", "customer"}:
        raise HTTPException(status_code=400, detail="单位类型无效")
    name = str(name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="单位全名不能为空")
    repository = request.app.state.inventory_repository
    normalized_start = _normalize_date(date_start)
    normalized_end = _normalize_date(date_end)
    if normalized_start and normalized_end and normalized_start > normalized_end:
        raise HTTPException(status_code=400, detail="起始日期不能晚于截止日期")
    if counterparty_type == "supplier":
        require_supplier_ledger_brand(request, name)
    else:
        require_customer_ledger(request, name)
    ledger = repository.get_counterparty_ledger(
        counterparty_type=counterparty_type,
        name=name,
        date_start=normalized_start,
        date_end=normalized_end,
    )
    return sort_counterparty_ledger(ledger, sort_by, sort_direction)


@router.get("/inventory/counterparty-ledger/export")
def export_general_customer_ledger(
    request: Request,
    name: str,
    date_start: str | None = None,
    date_end: str | None = None,
    sort_by: LedgerSortKey = "row_number",
    sort_direction: LedgerSortDirection = "asc",
):
    actor = actor_from_request(request) or {}
    role_code = _cell_text(actor.get("role_code"))
    department_code = _cell_text(actor.get("department_code"))
    if role_code != "super_admin" and department_code != "财务部":
        raise HTTPException(status_code=403, detail="仅财务部和超级管理员可以导出一般客户明细账本")

    require_customer_ledger(request, name.strip())
    return _export_counterparty_ledger(request, "customer", name, date_start, date_end, sort_by, sort_direction)


@router.get("/inventory/supplier-ledger/export")
def export_supplier_ledger(
    request: Request,
    name: str,
    date_start: str | None = None,
    date_end: str | None = None,
    sort_by: LedgerSortKey = "row_number",
    sort_direction: LedgerSortDirection = "asc",
):
    require_supplier_ledger_brand(request, name.strip())
    return _export_counterparty_ledger(request, "supplier", name, date_start, date_end, sort_by, sort_direction)


def _export_counterparty_ledger(
    request: Request,
    counterparty_type: Literal["supplier", "customer"],
    name: str,
    date_start: str | None,
    date_end: str | None,
    sort_by: LedgerSortKey,
    sort_direction: LedgerSortDirection,
):
    is_supplier = counterparty_type == "supplier"
    unit_label = "供应商" if is_supplier else "一般客户"
    ledger_label = "应付款明细账本" if is_supplier else "应收款明细账本"
    customer_name = _cell_text(name)
    if not customer_name:
        raise HTTPException(status_code=400, detail=f"{unit_label}名称不能为空")
    normalized_start = _normalize_date(date_start)
    normalized_end = _normalize_date(date_end)
    if normalized_start and normalized_end and normalized_start > normalized_end:
        raise HTTPException(status_code=400, detail="起始日期不能晚于截止日期")
    repository = request.app.state.inventory_repository
    if counterparty_type == "supplier":
        require_supplier_ledger_brand(request, name)
    else:
        require_customer_ledger(request, name)
    ledger = repository.get_counterparty_ledger(
        counterparty_type=counterparty_type,
        name=customer_name,
        date_start=normalized_start,
        date_end=normalized_end,
    )
    ledger = sort_counterparty_ledger(ledger, sort_by, sort_direction)

    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = ledger_label
    headers = (
        "行号",
        "日期",
        "单据编号",
        "单据类型",
        "单据摘要",
        "经手人",
        "仓库",
        "增加金额",
        "减少金额",
        "余额",
    )
    worksheet.append(headers)
    for item in ledger.get("items", []):
        worksheet.append([
            item.get("row_number"),
            item.get("date") or "",
            item.get("document_number") or item.get("id") or "",
            item.get("document_type") or "",
            item.get("summary") or "",
            item.get("handler") or "",
            item.get("warehouse") or "",
            _to_decimal(item.get("increase_amount")) if _cell_text(item.get("increase_amount")) else None,
            _to_decimal(item.get("decrease_amount")) if _cell_text(item.get("decrease_amount")) else None,
            _to_decimal(item.get("balance")),
        ])

    worksheet.append([
        "合计",
        "",
        "",
        "",
        f"此前余额：{ledger.get('beginning_balance') or '0'}",
        "",
        "",
        _to_decimal(ledger.get("increase_total")),
        _to_decimal(ledger.get("decrease_total")),
        _to_decimal(ledger.get("ending_balance")),
    ])
    for row in worksheet:
        for cell in row:
            if isinstance(cell.value, str):
                cell.data_type = "s"
    style_excel_worksheet(
        worksheet,
        width_by_header={
            "日期": 13,
            "单据类型": 18,
            "单据摘要": 32,
            "经手人": 14,
            "仓库": 20,
            "增加金额": 14,
            "减少金额": 14,
            "余额": 14,
        },
        text_headers={"单据编号"},
        numeric_headers={"增加金额", "减少金额", "余额"},
    )
    total_row = worksheet.max_row
    for cell in worksheet[total_row]:
        cell.font = Font(name="宋体", size=10, bold=True)
    for row_index in range(2, worksheet.max_row + 1):
        for column_index in (8, 9, 10):
            worksheet.cell(row=row_index, column=column_index).number_format = '#,##0.00'

    output = io.BytesIO()
    workbook.save(output)
    output.seek(0)
    safe_name = re.sub(r'[\\/:*?"<>|]+', "_", customer_name).strip() or unit_label
    range_text = f"{normalized_start or '全部'}至{normalized_end or '当前'}"
    filename = f"{safe_name}_{ledger_label}_{range_text}.xlsx"
    quoted_filename = urllib.parse.quote(filename)
    write_operation_log(
        request,
        module="supplier" if is_supplier else "general_customer",
        action="export",
        entity_type="supplier_ledger" if is_supplier else "general_customer_ledger",
        entity_label=customer_name,
        summary=f"导出{unit_label}明细账本 {customer_name}（{range_text}）",
        after_data={
            "name": customer_name,
            "date_start": normalized_start,
            "date_end": normalized_end,
            "record_count": len(ledger.get("items", [])),
            "sort_by": sort_by,
            "sort_direction": sort_direction,
        },
    )
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quoted_filename}", "Cache-Control": "no-store"},
    )


@router.get("/inventory/detail-lookup")
def lookup_inventory_detail(
    request: Request,
    product_code: str,
    quantity: str | None = None,
    brand: str | None = None,
    document_id: int | None = None,
):
    repository = request.app.state.inventory_repository
    record = repository.get_record(document_id) if document_id is not None else None
    if document_id is not None and record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    require_inventory_document_access(request, record)
    document_type = normalize_document_type(record.get("document_type")) if record is not None else ""
    if record is not None and not brand and document_type in PURCHASE_COST_DOCUMENT_TYPES:
        brand = _purchase_import_brand_for_record(repository, record)
    with repository.engine.connect() as connection:
        item = _build_purchase_detail_lookup(
            connection,
            str(product_code or ""),
            _to_decimal(quantity),
            brand,
            document_type=document_type,
        )
    if record is not None:
        price = _latest_document_cost(repository, product_code, item, record)
        if price is None and item.get(GENDER_COSTS_FIELD) and document_type not in WHOLESALE_DOCUMENT_TYPES:
            # Final sizes are submitted at save time. A lookup price would be
            # treated like a manual price even if the user later edits sizes.
            price = Decimal("0")
        if price is not None:
            item["unit_price"] = _fmt_decimal(price) if price else None
            quantity_value = _to_decimal(quantity)
            item["amount"] = _fmt_decimal(quantity_value * price) if quantity_value and price else None
    item.pop("_archive_factory_price", None)
    return {"item": item}


@router.get("/inventory/detail-candidates")
def list_inventory_detail_candidates(
    request: Request,
    query: str,
    brand: str | None = None,
    limit: int = 20,
):
    normalized_limit = min(max(limit, 1), 50)
    repository = request.app.state.inventory_repository
    with repository.engine.connect() as connection:
        items = _build_purchase_detail_candidates(connection, query, brand, normalized_limit)
    return {"items": items}


@router.get("/inventory/cost-update-document-options")
def list_inventory_cost_update_document_options(
    request: Request,
    date_start: str | None = None,
    date_end: str | None = None,
    document_type: str | None = None,
):
    normalized_document_type = normalize_document_type(document_type) if document_type else None
    if normalized_document_type and normalized_document_type not in PURCHASE_COST_DOCUMENT_TYPES:
        raise HTTPException(status_code=400, detail="批量改成本价只支持进货单和进货退货单")
    repository = request.app.state.inventory_repository
    items = repository.list_purchase_cost_document_options(
        date_start=_normalize_date(date_start),
        date_end=_normalize_date(date_end),
        document_type=normalized_document_type,
    )
    return {"items": items}


@router.get("/inventory/{record_id}")
def get_inventory_record(request: Request, record_id: int):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    require_inventory_document_access(request, record)
    return record


def _require_inventory_history_write(
    request: Request, *records: Mapping[str, object] | None, action: str | None = None,
) -> None:
    if action is None and isinstance(request, Request):
        action = inventory_history_action(request)
    user = actor_from_request(request) or {}
    permissions = user.get("permissions") or ()
    explicit_import = action == "import" and any(feature_access(user, page, "import") == "allow" for page in INVENTORY_DOCUMENT_PAGES)
    if action == "import" and "permissions" in user and not explicit_import and not {
        "*", "inventory.manage", "purchase.import", "purchase.manage",
    }.intersection(permissions):
        raise HTTPException(403, "没有单据导入权限")
    if action == "import" and getattr(getattr(request, "state", None), "import_operation", None) == "inventory":
        if page_access(user, "/inventory") == "deny":
            raise HTTPException(403, "没有经营历程的访问权限")
    for record in records:
        require_inventory_document_access(request, record, action=action)
        if "inventory.history_readonly" not in permissions or "*" in permissions:
            continue
        if inventory_document_page(record or {}) == "/inventory" and (
            not action or feature_access(user, "/inventory", action) != "allow"
        ):
            raise HTTPException(status_code=403, detail="经营历程仅允许查看和导出")


@router.post("/inventory")
def create_inventory_record(request: Request, payload: dict):
    _require_inventory_history_write(request, payload)
    repository = request.app.state.inventory_repository
    if payload.get("date"):
        payload["date"] = _normalize_date(str(payload["date"]))
    else:
        payload["date"] = _today_text()
    if "document_type" in payload:
        payload["document_type"] = normalize_document_type(payload.get("document_type"))
    if payload.get("document_type") != "进货订单":
        if handler := _current_account_handler(request):
            payload["handler"] = handler
    try:
        repository.validate_customer_record(payload)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    existing = repository.get_record_for_append(
        date_value=payload.get("date"),
        warehouse=payload.get("warehouse"),
        document_type=payload.get("document_type"),
        summary=payload.get("summary"),
    )
    if existing:
        return {
            "item": existing,
            "appended": True,
            "message": "已命中同日期、仓库、单据类型和摘要的单据，可继续在该单据中追加明细",
        }
    try:
        record = repository.create_record(payload)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    _log_record_operation(request, action="create", prefix="新增单据", after=record)
    return {"item": record, "message": "创建成功"}


@router.put("/inventory/{record_id}")
def update_inventory_record(request: Request, record_id: int, payload: dict):
    repository = request.app.state.inventory_repository
    before = repository.get_record(record_id)
    if before is None:
        raise HTTPException(status_code=404, detail="Record not found")
    _require_inventory_history_write(request, before, {**before, **payload})
    if payload.get("date"):
        payload["date"] = _normalize_date(str(payload["date"]))
    if "document_type" in payload:
        payload["document_type"] = normalize_document_type(payload.get("document_type"))
    document_type = normalize_document_type(payload.get("document_type", before.get("document_type")))
    if document_type != "进货订单":
        if handler := _current_account_handler(request):
            payload["handler"] = handler
    try:
        record = repository.update_record(record_id, payload)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    _log_record_operation(request, action="update", prefix="编辑单据", before=before, after=record)
    return {"item": record, "message": "更新成功"}


@router.delete("/inventory/{record_id}")
def delete_inventory_record(request: Request, record_id: int):
    repository = request.app.state.inventory_repository
    before = repository.get_record(record_id)
    if before is None:
        raise HTTPException(status_code=404, detail="Record not found")
    _require_inventory_history_write(request, before)
    if not repository.delete_record(record_id):
        raise HTTPException(status_code=404, detail="Record not found")
    _log_record_operation(request, action="delete", prefix="移入回收站", before=before)
    return {"message": "已移入回收站，10 天内可恢复"}


@router.post("/inventory/{record_id}/restore")
def restore_inventory_record(request: Request, record_id: int):
    repository = request.app.state.inventory_repository
    before = repository.get_record_any_status(record_id)
    if before is None:
        raise HTTPException(status_code=404, detail="Record not found")
    _require_inventory_history_write(request, before)
    record = repository.restore_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    _log_record_operation(request, action="restore", prefix="恢复单据", before=before, after=record)
    return {"item": record, "message": "恢复成功"}


@router.post("/inventory/batch-restore")
def batch_restore_inventory(request: Request, payload: dict):
    ids = payload.get("ids", [])
    if not isinstance(ids, list):
        raise HTTPException(status_code=400, detail="ids 必须是数组")
    record_ids = []
    for value in ids:
        try:
            record_ids.append(int(value))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="ids 中包含非法编号") from None
    repository = request.app.state.inventory_repository
    before_records = [record for record_id in record_ids if (record := repository.get_record_any_status(record_id)) is not None]
    _require_inventory_history_write(request, *before_records)
    restored = repository.restore_records([record["id"] for record in before_records])
    grouped: dict[str, list[dict[str, object]]] = defaultdict(list)
    for record in before_records:
        grouped[inventory_module_for_record(record)].append(record)
    for module, records in grouped.items():
        document_numbers = _document_numbers(records)
        write_operation_log(
            request,
            module=module,
            action="batch_restore",
            entity_type="inventory_record",
            entity_label=f"{len(records)} 条单据",
            summary=f"批量恢复单据 {len(records)} 条",
            after_data={
                "ids": [record.get("id") for record in records],
                "document_numbers": document_numbers,
                "records": records[:200],
                "document_contexts": inventory_log_documents(records),
            },
        )
    return {"restored": restored, "message": f"已恢复 {restored} 条记录"}


@router.post("/inventory/recycle-bin/batch-delete")
def batch_permanently_delete_inventory(request: Request, payload: dict):
    ids = payload.get("ids", [])
    if not isinstance(ids, list):
        raise HTTPException(status_code=400, detail="ids 必须是数组")
    record_ids = []
    for value in ids:
        try:
            record_ids.append(int(value))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="ids 中包含非法编号") from None
    repository = request.app.state.inventory_repository
    before_records = [record for record_id in record_ids if (record := repository.get_record_any_status(record_id)) is not None]
    _require_inventory_history_write(request, *before_records)
    deleted = repository.permanently_delete_records([record["id"] for record in before_records])
    grouped: dict[str, list[dict[str, object]]] = defaultdict(list)
    for record in before_records:
        grouped[inventory_module_for_record(record)].append(record)
    for module, records in grouped.items():
        document_numbers = _document_numbers(records)
        write_operation_log(
            request,
            module=module,
            action="batch_permanent_delete",
            entity_type="inventory_record",
            entity_label=f"{len(records)} 条单据",
            summary=f"彻底删除回收站单据 {len(records)} 条",
            before_data={
                "ids": [record.get("id") for record in records],
                "document_numbers": document_numbers,
                "records": records[:200],
                "document_contexts": inventory_log_documents(records),
            },
        )
    return {"deleted": deleted, "message": f"已彻底删除 {deleted} 条单据"}


@router.post("/inventory/batch-delete")
def batch_delete_inventory(request: Request, payload: dict):
    ids = payload.get("ids", [])
    if not isinstance(ids, list):
        raise HTTPException(status_code=400, detail="ids 必须是编号列表")
    repository = request.app.state.inventory_repository
    record_ids = []
    for value in ids:
        try:
            record_id = int(value)
            if isinstance(value, bool) or record_id <= 0 or str(record_id) != str(value).strip():
                raise ValueError
            record_ids.append(record_id)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="ids 中包含非法编号") from None
    record_ids = list(dict.fromkeys(record_ids))
    before_records = repository.get_records_by_ids(record_ids)
    _require_inventory_history_write(request, *before_records)
    deleted = repository.delete_records([record["id"] for record in before_records])
    grouped: dict[str, list[dict[str, object]]] = defaultdict(list)
    for record in before_records:
        grouped[inventory_module_for_record(record)].append(record)
    for module, records in grouped.items():
        document_numbers = _document_numbers(records)
        write_operation_log(
            request,
            module=module,
            action="batch_delete",
            entity_type="inventory_record",
            entity_label=f"{len(records)} 条单据",
            summary=f"批量移入回收站 {len(records)} 条单据",
            before_data={
                "ids": [record.get("id") for record in records],
                "document_numbers": document_numbers,
                "records": records[:200],
                "document_contexts": inventory_log_documents(records),
            },
        )
    return {"deleted": deleted, "message": f"已移入回收站 {deleted} 条记录，10 天内可恢复"}


@router.get("/inventory/{record_id}/details/unit-price-options")
def list_inventory_detail_unit_price_options(
    request: Request,
    record_id: int,
    search: str | None = None,
    limit: int = Query(default=5000, ge=1, le=5000),
):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="单据不存在")
    require_inventory_document_access(request, record)
    return repository.list_detail_unit_price_options(
        record_id,
        search=search,
        limit=limit,
    )


def _detail_code_options_and_aliases(repository, record_id: int):
    options = repository.list_detail_product_code_options(record_id)
    base_codes = _legacy_ni_detail_base_codes(row["value"] for row in options if row["value"] is not None)
    aliases = {}
    if base_codes:
        with repository.engine.connect() as connection:
            profiles = _load_legacy_ni_combined_detail_profiles(connection, base_codes)
        aliases = {code: profile["product_code"] for code, profile in profiles.items()}
    return options, aliases


@router.get("/inventory/{record_id}/details/product-code-options")
def list_inventory_detail_product_code_options(request: Request, record_id: int):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="单据不存在")
    require_inventory_document_access(request, record)
    options, aliases = _detail_code_options_and_aliases(repository, record_id)
    counts = Counter()
    for option in options:
        value = option["value"]
        counts[aliases.get(value, value)] += option["count"]
    return {"items": [
        {"value": value, "count": counts[value]}
        for value in sorted(counts, key=lambda value: (value is not None, (value or "").casefold(), value or ""))
    ]}


def _find_detail_price_archive(connection, detail, product_code):
    identity_id = detail.get("product_identity_id")
    if identity_id and product_code == _cell_text(detail.get("product_code")):
        identity = PRODUCT_ARCHIVE_IDENTITY_TABLE
        linked_product = connection.execute(
            sa_select(identity.c.brand, identity.c.source_table, identity.c.source_product_id)
            .where(identity.c.id == identity_id, identity.c.is_active.is_(True))
        ).mappings().one_or_none()
        if linked_product:
            table = _product_archive_table_for_brand(connection, linked_product["brand"])
            if table is not None and table.name == linked_product["source_table"]:
                return table, linked_product["source_product_id"]
        return None

    candidates = _load_purchase_order_archive_candidates(connection, [product_code])
    direct_matches = candidates.get(product_code, [])
    matches = [info for info in direct_matches if info["_archive_sku"] == product_code] or direct_matches
    if not matches:
        # A legacy detail can store a full barcode instead of the archive SKU.
        infos = {
            (info["_archive_table"], info["_archive_product_id"]): info
            for entries in candidates.values() for info in entries
        }.values()
        size_groups = _load_purchase_size_group_items(connection, {info["size_range"] for info in infos})
        matches = [
            info for info in infos if _purchase_product_code_matches_archive(
                info, product_code, info["_archive_brand"], size_groups.get(info["size_range"], ()),
            )
        ]
    if len(matches) == 1:
        match = matches[0]
        table = _product_archive_table_for_brand(connection, match["_archive_brand"])
        if table is not None:
            return table, match["_archive_product_id"]
    return None


@router.get("/inventory/{record_id}/details/{detail_id}/archive-price-options")
def list_inventory_detail_archive_price_options(
    request: Request,
    record_id: int,
    detail_id: int,
    product_code: str | None = Query(default=None, max_length=200),
):
    user = getattr(request.state, "current_user", None)
    can_manage_documents = any(user_has_permission(user, permission) for permission in ("inventory.manage", "purchase.manage"))
    if not user_has_permission(user, "product.view") or (
        not can_manage_documents and feature_access(user, "/inventory", "edit") != "allow"
    ):
        raise HTTPException(status_code=403, detail="没有查看商品档案价格的权限")

    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="单据不存在")
    _require_inventory_history_write(request, record)
    document_type = normalize_document_type(record.get("document_type"))
    if document_type in ACCOUNTING_DOCUMENT_TYPES or document_type == "进货订单":
        raise HTTPException(status_code=400, detail="该单据类型不支持选择档案价格")
    detail = repository.get_detail(detail_id)
    if detail is None or detail.get("document_id") != record_id:
        raise HTTPException(status_code=404, detail="明细不存在")

    code = _cell_text(product_code if product_code is not None else detail.get("product_code"))
    product = None
    if code:
        with repository.engine.connect() as connection:
            match = _find_detail_price_archive(connection, detail, code)
            if match:
                table, product_id = match
                fields = [table.c.cost, table.c.cost_price, table.c.extra_fields]
                if "market_price" in table.c:
                    fields.append(table.c.market_price)
                product = connection.execute(
                    sa_select(*fields).where(table.c.id == product_id, table.c.deleted_at.is_(None))
                ).mappings().one_or_none()
    if product is None:
        return {"items": [], "message": "未匹配到唯一的商品档案"}

    if table is PRODUCT_ARCHIVE_TABLES["ni"]:
        costs = ni_cost_values(product)
        prices = [(field, label, costs[field]) for field, (_, label) in NI_COST_FIELDS.items()]
    else:
        prices = [("cost", "工厂出货价", product["cost"])]
    prices.extend([
        ("cost_price", "成本价", product["cost_price"]),
        ("market_price", "市场价", product.get("market_price")),
    ])
    can_view_cost = request_can_view_product_cost(request)
    items = []
    for field, label, value in prices:
        if not can_view_cost and is_product_cost_field(field):
            continue
        price = _to_decimal(value)
        if price.is_finite() and price > 0:
            items.append({"id": field, "label": label, "value": _fmt_decimal(price)})
    return {"items": items}


@router.get("/inventory/{record_id}/details")
def list_inventory_details(
    request: Request,
    record_id: int,
    page: int | None = None,
    page_size: int | None = None,
    unit_price_values: str | None = None,
    product_code: str | None = None,
):
    return _list_inventory_details(
        request, record_id, page=page, page_size=page_size,
        unit_price_values=unit_price_values, product_code=product_code,
    )


@router.post("/inventory/{record_id}/details/query")
def query_inventory_details(
    request: Request,
    record_id: int,
    product_code_values: Annotated[list[str | None], Body(min_length=1)],
    page: Annotated[int, Body()] = 1,
    page_size: Annotated[int, Body()] = 100,
    unit_price_values: Annotated[str | None, Body()] = None,
    product_code: Annotated[str | None, Body()] = None,
):
    request.state.audit_detail_filters = {
        "page": page, "page_size": page_size, "product_code": product_code,
        "product_code_values": product_code_values[:8], "product_code_count": len(product_code_values),
    }
    return _list_inventory_details(
        request, record_id, page=page, page_size=page_size,
        unit_price_values=unit_price_values, product_code=product_code, product_code_values=product_code_values,
    )


def _list_inventory_details(
    request: Request,
    record_id: int,
    *,
    page: int | None,
    page_size: int | None,
    unit_price_values: str | None,
    product_code: str | None = None,
    product_code_values: list[str | None] | None = None,
):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    require_inventory_document_access(request, record)
    parsed_unit_price_values: list[Decimal | None] | None = None
    if unit_price_values is not None:
        raw_values = [value.strip() for value in unit_price_values.split(",") if value.strip()]
        if not raw_values:
            raise HTTPException(status_code=400, detail="请至少选择一个单价")
        if len(raw_values) > 5000:
            raise HTTPException(status_code=400, detail="单价筛选项过多")
        parsed_unit_price_values = []
        for raw_value in raw_values:
            if raw_value == "__blank__":
                parsed_unit_price_values.append(None)
                continue
            try:
                parsed_value = Decimal(raw_value)
            except InvalidOperation:
                raise HTTPException(status_code=400, detail="单价筛选项格式不正确") from None
            if not parsed_value.is_finite() or parsed_value < 0:
                raise HTTPException(status_code=400, detail="单价筛选项必须是大于等于 0 的数字")
            if parsed_value not in parsed_unit_price_values:
                parsed_unit_price_values.append(parsed_value)
    product_code = (product_code or "").strip() or None
    if product_code_values is not None:
        selected_codes = set(product_code_values)
        if any(code and code.upper().startswith("NI") for code in selected_codes):
            _, aliases = _detail_code_options_and_aliases(repository, record_id)
            selected_codes.update(raw for raw, display in aliases.items() if display in selected_codes)
        product_code_values = list(selected_codes)
    paged = page_size is not None
    if paged:
        result = repository.list_details_page(
            record_id,
            page=page or 1,
            page_size=page_size,
            unit_price_values=parsed_unit_price_values,
            product_code=product_code,
            product_code_values=product_code_values,
        )
        details = result["items"]
        total = int(result["total"])
        response_page = int(result["page"])
        response_page_size = int(result["page_size"])
    else:
        details = repository.list_details(record_id, product_code=product_code)
        total = len(details)
        response_page = 1
        response_page_size = total
    if record is None or not details or _cell_text(record.get("document_type")) in ACCOUNTING_DOCUMENT_TYPES:
        return {"items": details, "total": total, "page": response_page, "page_size": response_page_size}

    if _cell_text(record.get("document_type")) == "进货订单":
        enrich_purchase_archive_fields(repository, details)

    details_to_enrich = [
        detail
        for detail in details
        if (
            not _cell_text(_dict_or_empty(detail.get("extra_fields")).get("size_range"))
            or not _cell_text(_dict_or_empty(detail.get("extra_fields")).get("size_labels"))
            or (
                _cell_text(detail.get("product_code")).upper().startswith("NI")
                and (
                    _split_purchase_combined_size_code(_cell_text(detail.get("product_code")))
                    or _split_purchase_partial_combined_size_code(_cell_text(detail.get("product_code")))
                ) is not None
            )
        )
    ]
    if not details_to_enrich:
        return {"items": details, "total": total, "page": response_page, "page_size": response_page_size}

    preferred_brand = _purchase_import_brand_for_record(repository, record)
    product_codes = {
        _cell_text(detail.get("product_code"))
        for detail in details_to_enrich
        if _cell_text(detail.get("product_code"))
    }
    if not product_codes:
        return {"items": details, "total": total, "page": response_page, "page_size": response_page_size}

    with repository.engine.connect() as connection:
        legacy_ni_profiles = _load_legacy_ni_combined_detail_profiles(
            connection,
            _legacy_ni_detail_base_codes(product_codes),
        )
        size_ranges_by_product_code = _load_inventory_detail_size_ranges(
            connection,
            product_codes,
            preferred_brand,
        )
        size_ranges = {
            size_range
            for size_range in size_ranges_by_product_code.values()
            if size_range
        }
        size_group_items_by_range = _load_purchase_size_group_items(connection, size_ranges)
        size_labels_by_range = {
            size_range: tuple(size_name for size_name, _ in size_group_items_by_range.get(size_range, ()))
            or _parse_purchase_size_range_labels(size_range)
            for size_range in size_ranges
        }

    for detail in details_to_enrich:
        original_detail_code = _cell_text(detail.get("product_code"))
        legacy_ni_profile = legacy_ni_profiles.get(original_detail_code)
        if legacy_ni_profile:
            detail["product_code"] = legacy_ni_profile["product_code"]
            detail["product_name"] = legacy_ni_profile["product_name"]
            detail["color_barcode"] = legacy_ni_profile["color_barcode"]
            detail["color_name"] = legacy_ni_profile["color_name"]
            detail["color_spec"] = legacy_ni_profile["color_name"]
        extra_fields = _dict_or_empty(detail.get("extra_fields"))
        size_range = size_ranges_by_product_code.get(original_detail_code, "")
        size_labels = size_labels_by_range.get(size_range, ())
        if not size_range or not size_labels:
            continue
        detail["size_quantities"] = _normalize_inventory_detail_size_quantities(
            detail.get("size_quantities"),
            size_group_items_by_range.get(size_range, ()),
        )
        detail["extra_fields"] = {
            **extra_fields,
            "size_range": size_range,
            "size_labels": "|".join(size_labels),
        }

    return {"items": details, "total": total, "page": response_page, "page_size": response_page_size}


@router.get("/inventory/{record_id}/print-labels")
def list_inventory_print_labels(
    request: Request, record_id: int,
    detail_ids: Annotated[list[int] | None, Query(min_length=1, max_length=500)] = None,
):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    require_inventory_document_access(request, record, action="print")
    if _cell_text(record.get("document_type")) != "进货订单":
        raise HTTPException(status_code=400, detail="仅进货订单支持打印鞋盒标签")

    if detail_ids is not None:
        if not detail_ids or len(detail_ids) > 500 or any(detail_id <= 0 for detail_id in detail_ids):
            raise HTTPException(status_code=400, detail="请选择 1–500 条有效采购明细")
        selected_ids = sorted(set(detail_ids))
        details = repository.list_details(record_id, detail_ids=selected_ids)
        if {int(detail["id"]) for detail in details} != set(selected_ids):
            raise HTTPException(status_code=409, detail="勾选明细已变更或不属于当前采购单，请刷新后重新勾选")
    else:
        details = repository.list_details(record_id)
    if not details:
        return {"items": [], "label_count": 0}

    supplier_lookup = _load_supplier_export_lookup(repository, [record])
    context = _purchase_record_export_context(record, supplier_lookup)
    profiles = _load_purchase_size_export_profiles(
        repository,
        details,
        {record_id: record},
        supplier_lookup,
    )
    brand_names = {
        _normalize_product_archive_brand(item["code"]): _cell_text(item["name"])
        for item in repository.list_supplier_brands()
    }
    items = _build_purchase_print_labels(record, details, context["brand"], profiles, brand_names=brand_names)
    return {
        "items": items,
        "label_count": sum(int(item["copies"]) for item in items),
    }


@router.get("/purchase-print-template/current")
def get_purchase_print_template(request: Request):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    item = repository.get_default_purchase_print_template(user_id)
    return {
        "template": _purchase_print_template_response(item),
        "config": _normalize_purchase_print_template_config(item.get("config"))
        if item
        else None,
    }


@router.get("/purchase-print-templates")
def list_purchase_print_templates(request: Request):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    return {
        "items": [
            _purchase_print_template_response(item)
            for item in repository.list_purchase_print_templates(user_id)
        ]
    }


@router.post("/purchase-print-templates")
def create_purchase_print_template(request: Request, payload: dict):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    template_name = _cell_text(payload.get("template_name")) or "新模板"
    if len(template_name) > 80:
        raise HTTPException(status_code=400, detail="模板名称不能超过80个字符")
    config = _normalize_purchase_print_template_config(payload.get("config"))
    item = repository.upsert_purchase_print_template(
        user_id,
        config,
        template_key=f"shoe_box_label_{uuid4().hex}",
        template_name=template_name,
        is_default=bool(payload.get("is_default", False)),
    )
    return {"template": _purchase_print_template_response(item), "message": "模板已创建"}


@router.put("/purchase-print-templates/{template_key}")
def update_purchase_print_template(request: Request, template_key: str, payload: dict):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    existing = repository.get_purchase_print_template_by_key(user_id, template_key)
    if existing is None:
        raise HTTPException(status_code=404, detail="模板不存在")
    template_name = _cell_text(payload.get("template_name")) or _cell_text(existing.get("template_name")) or "默认模板"
    if len(template_name) > 80:
        raise HTTPException(status_code=400, detail="模板名称不能超过80个字符")
    config = _normalize_purchase_print_template_config(payload.get("config", existing.get("config")))
    item = repository.upsert_purchase_print_template(
        user_id,
        config,
        template_key=template_key,
        template_name=template_name,
        is_default=bool(existing.get("is_default", False)),
    )
    return {"template": _purchase_print_template_response(item), "message": "模板已保存"}


@router.post("/purchase-print-templates/{template_key}/default")
def set_default_purchase_print_template(request: Request, template_key: str):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    item = repository.set_default_purchase_print_template(user_id, template_key)
    if item is None:
        raise HTTPException(status_code=404, detail="模板不存在")
    return {"template": _purchase_print_template_response(item), "message": "已设为默认模板"}


@router.delete("/purchase-print-templates/{template_key}")
def delete_purchase_print_template(request: Request, template_key: str):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    if not repository.delete_purchase_print_template(user_id, template_key):
        raise HTTPException(status_code=404, detail="模板不存在")
    return {"message": "模板已删除"}


@router.put("/purchase-print-template/current")
def save_purchase_print_template(request: Request, payload: dict):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    config = _normalize_purchase_print_template_config(payload.get("config"))
    item = repository.upsert_purchase_print_template(user_id, config)
    return {"config": item.get("config"), "message": "打印模板已保存"}


@router.delete("/purchase-print-template/current")
def reset_purchase_print_template(request: Request):
    repository = request.app.state.inventory_repository
    user_id = _current_account_id(request, required=True)
    repository.delete_purchase_print_template(user_id)
    return {"message": "已恢复默认打印模板"}


@router.post("/inventory/{record_id}/details/import-replace")
async def reimport_inventory_details_from_excel(request: Request, record_id: int, file: UploadFile = None):
    if file is None:
        raise HTTPException(status_code=400, detail="No file uploaded")
    form = await request.form()
    content = await file.read()
    return await run_in_threadpool(_reimport_inventory_details_from_excel, request, record_id, file.filename, form, content)


def _reimport_inventory_details_from_excel(request: Request, record_id: int, filename: str | None, form: Mapping[str, object], content: bytes):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    document_type = normalize_document_type(record.get("document_type"))
    _require_inventory_history_write(request, record)
    before_details = repository.list_details(record_id)
    brand = _purchase_import_brand_for_supplier(
        repository,
        _cell_text(record.get("supplier")),
        document_type,
        _cell_text(form.get("brand")) or _purchase_record_brand(record),
        _cell_text(record.get("warehouse")),
    )
    fallback_unit_price = _to_decimal(form.get("unit_price"))
    details, sheet_name = _build_purchase_details_from_excel(
        repository,
        content,
        brand=brand,
        fallback_unit_price=fallback_unit_price,
        document_type=document_type,
        prefer_lookup_unit_price=document_type not in (WHOLESALE_DOCUMENT_TYPES | PURCHASE_COST_DOCUMENT_TYPES),
        preserve_explicit_zero_price=_allows_zero_unit_price(repository, record),
        wholesale_customer=_cell_text(record.get("supplier")) if document_type in WHOLESALE_DOCUMENT_TYPES else "",
        wholesale_price_date=(
            record.get("date_value") or record.get("date")
            if document_type in WHOLESALE_DOCUMENT_TYPES
            else None
        ),
        wholesale_exclude_document_id=(
            record_id if document_type in WHOLESALE_DOCUMENT_TYPES else None
        ),
        purchase_order_supplier=_cell_text(record.get("supplier")) if document_type == "进货订单" else None,
        document_date=record.get("date_value") or record.get("date"),
        document_id=record_id,
    )
    detail_payloads = []
    for detail in details:
        item = dict(detail)
        item["document_id"] = record_id
        detail_payloads.append(item)
    import_result = repository.merge_imported_details(record_id, detail_payloads)
    source_updates: dict[str, object] = {
        "source_workbook": filename or record.get("source_workbook") or "",
        "source_sheet": sheet_name or record.get("source_sheet") or "",
        "source_row_number": "replace_details",
    }
    raw_payload = _dict_or_empty(record.get("raw_payload"))
    if document_type in TRANSFER_DOCUMENT_TYPES and raw_payload.get("brand") != brand:
        source_updates["raw_payload"] = {**raw_payload, "brand": brand}
    repository.update_record(record_id, source_updates)
    write_operation_log(
        request,
        module=inventory_module_for_record(record),
        action="merge_details_import",
        entity_type="inventory_detail",
        entity_id=record_id,
        entity_label=inventory_entity_label(record),
        summary=(
            f"重新导入 {inventory_entity_label(record)} 的明细："
            f"新增 {import_result['added']} 条，更新 {import_result['updated']} 条，"
            f"保留 {len(before_details)} 条原有明细"
        ),
        before_data={"details": before_details[:200], "count": len(before_details)},
        after_data={"details": detail_payloads[:200], "count": len(details), "filename": filename, **inventory_log_document(record)},
    )
    return {
        "updated": import_result["updated"],
        "added": import_result["added"],
        "details": len(details),
        "message": f"已重新导入：新增 {import_result['added']} 条，更新 {import_result['updated']} 条；未包含的原明细已保留",
    }


def _retain_detail_size_codes(payload: dict, before: dict | None = None) -> None:
    """Only import can set a code. Keep it through edits to unrelated fields."""
    old = before or {}
    previous = _dict_or_empty(old.get("extra_fields"))
    supplied = _dict_or_empty(payload.get("extra_fields", previous))
    if "size_code_sku" not in previous and "size_code_sku" not in supplied:
        return
    extra = {k: v for k, v in supplied.items() if k != "size_code_sku" and not k.startswith("size_code:")}
    if previous.get("size_code_sku") and all(
        _cell_text(payload.get(field, old.get(field))) == _cell_text(old.get(field))
        for field in ("product_identity_id", "product_code", "color_barcode", "color_name")
    ):
        for size in _dict_or_empty(payload.get("size_quantities", old.get("size_quantities"))):
            key = f"size_code:{size}"
            if previous.get(key):
                extra["size_code_sku"] = previous["size_code_sku"]
                extra[key] = previous[key]
    payload["extra_fields"] = extra


@router.post("/inventory/{record_id}/details")
def create_inventory_detail(request: Request, record_id: int, payload: dict):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    _require_inventory_history_write(request, record)
    _normalize_inventory_product_identity(payload)
    _apply_purchase_archive_fields(repository, record, payload)
    _retain_detail_size_codes(payload)
    payload["document_id"] = record_id
    detail_payloads = [
        _apply_product_archive_cost(repository, record, detail_payload)
        for detail_payload in _gendered_detail_payloads(repository, record, payload)
    ]
    details = [repository.create_detail(detail_payload) for detail_payload in detail_payloads]
    for detail in details:
        _log_detail_operation(request, action="detail_create", prefix="新增", record=record, after=detail)
    return {
        "item": details[0],
        "items": details,
        "message": "明细添加成功" if len(details) == 1 else f"明细添加成功，已按男女码拆分为 {len(details)} 条",
    }


@router.put("/inventory/{record_id}/details/{detail_id}")
def update_inventory_detail(request: Request, record_id: int, detail_id: int, payload: dict):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    before = repository.get_detail(detail_id)
    if before is None or before.get("document_id", record_id) != record_id:
        raise HTTPException(status_code=404, detail="Detail not found")
    _require_inventory_history_write(request, record)
    _normalize_inventory_product_identity(payload)
    _apply_purchase_archive_fields(repository, record, payload, before=before)
    _retain_detail_size_codes(payload, before)
    payload["document_id"] = record_id
    detail_payloads = [
        _apply_product_archive_cost(repository, record, detail_payload)
        for detail_payload in _gendered_detail_payloads(repository, record, payload)
    ]
    detail = repository.update_detail(detail_id, detail_payloads[0])
    if detail is None:
        raise HTTPException(status_code=404, detail="Detail not found")
    _log_detail_operation(request, action="detail_update", prefix="编辑", record=record, before=before, after=detail)
    details = [detail]
    for detail_payload in detail_payloads[1:]:
        created_detail = repository.create_detail(detail_payload)
        details.append(created_detail)
        _log_detail_operation(request, action="detail_create", prefix="新增", record=record, after=created_detail)
    return {
        "item": detail,
        "items": details,
        "message": "明细更新成功" if len(details) == 1 else f"明细更新成功，已按男女码拆分为 {len(details)} 条",
    }


@router.post("/inventory/{record_id}/details/batch-delete")
def batch_delete_inventory_details(request: Request, record_id: int, payload: dict):
    ids = payload.get("ids", [])
    if not isinstance(ids, list):
        raise HTTPException(status_code=400, detail="ids 必须是数组")
    detail_ids = []
    for value in ids:
        try:
            detail_ids.append(int(value))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="明细 ID 格式错误")
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    _require_inventory_history_write(request, record)
    before_details = [detail for detail_id in detail_ids if (detail := repository.get_detail(detail_id)) is not None]
    deleted = repository.delete_details(record_id, detail_ids)
    write_operation_log(
        request,
        module=inventory_module_for_record(record),
        action="detail_batch_delete",
        entity_type="inventory_detail",
        entity_id=record_id,
        entity_label=inventory_entity_label(record),
        summary=f"批量删除 {inventory_entity_label(record)} 的明细 {deleted} 条",
        before_data={"details": before_details[:200], "count": len(before_details), **inventory_log_document(record)},
    )
    return {"deleted": deleted, "message": f"已删除 {deleted} 条明细"}


@router.delete("/inventory/{record_id}/details/{detail_id}")
def delete_inventory_detail(request: Request, record_id: int, detail_id: int):
    repository = request.app.state.inventory_repository
    record = repository.get_record(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    before = repository.get_detail(detail_id)
    if before is None or before.get("document_id", record_id) != record_id:
        raise HTTPException(status_code=404, detail="Detail not found")
    _require_inventory_history_write(request, record)
    if not repository.delete_detail(detail_id):
        raise HTTPException(status_code=404, detail="Detail not found")
    _log_detail_operation(request, action="detail_delete", prefix="删除", record=record, before=before)
    return {"message": "明细删除成功"}


@router.post("/inventory/batch-update-costs")
def batch_update_inventory_costs(request: Request, payload: dict):
    _require_inventory_history_write(request, {"document_type": "进货单"})
    repository = request.app.state.inventory_repository
    date_start = _normalize_date(str(payload.get("date_start") or "").strip()) or None
    date_end = _normalize_date(str(payload.get("date_end") or "").strip()) or None
    document_type = normalize_document_type(payload.get("document_type")) if payload.get("document_type") else None
    if document_type and document_type not in PURCHASE_COST_DOCUMENT_TYPES:
        raise HTTPException(status_code=400, detail="批量改成本价只支持进货单和进货退货单")
    raw_document_numbers = payload.get("document_numbers")
    if raw_document_numbers is not None and not isinstance(raw_document_numbers, list):
        raise HTTPException(status_code=400, detail="单据编号必须是数组")
    document_numbers = list(dict.fromkeys(
        str(document_number or "").strip()
        for document_number in (raw_document_numbers or [])
        if str(document_number or "").strip()
    ))
    updates = payload.get("updates")
    if not isinstance(updates, dict) or not updates:
        raise HTTPException(status_code=400, detail="请填写货号和新单价")
    for product_code, unit_price in updates.items():
        if not str(product_code or "").strip():
            raise HTTPException(status_code=400, detail="货号不能为空")
        if _to_decimal(unit_price) <= 0:
            raise HTTPException(status_code=400, detail=f"货号 {product_code} 的新单价必须大于 0")
    result = repository.batch_update_purchase_costs(
        date_start=date_start,
        date_end=date_end,
        document_type=document_type,
        document_numbers=document_numbers,
        price_updates=updates,
    )
    write_operation_log(
        request,
        module="inventory",
        action="batch_update_costs",
        entity_type="inventory_detail",
        entity_label=f"{result['updated_details']} 条明细",
        summary=f"批量改成本价：更新 {result['updated_details']} 条明细，涉及 {result['updated_documents']} 张单据",
        after_data={
            "date_start": date_start,
            "date_end": date_end,
            "document_type": document_type,
            "document_numbers": document_numbers,
            "updates": updates,
            "result": result,
        },
    )
    return {
        **result,
        "message": f"已更新 {result['updated_details']} 条明细，涉及 {result['updated_documents']} 张单据",
    }


@router.post("/inventory/import")
async def import_inventory(request: Request, file: UploadFile = None):
    if file is None:
        raise HTTPException(status_code=400, detail="No file uploaded")

    content = await file.read()
    return await run_in_threadpool(_import_inventory, request, file.filename, content)


def _import_inventory(request: Request, filename: str | None, content: bytes):
    try:
        wb = load_workbook(io.BytesIO(content), data_only=True, read_only=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid Excel file")

    ws = wb.active
    iterator = ws.iter_rows(values_only=True)
    header_row = next(iterator, None)
    if header_row is None:
        wb.close()
        raise HTTPException(status_code=400, detail="Empty file")

    headers = [str(h).strip() if h else "" for h in header_row]

    # Build reverse alias maps
    reverse_aliases: dict[str, str] = {}
    for cn_label, en_field in CN_TO_FIELD.items():
        reverse_aliases[cn_label] = en_field
        reverse_aliases[en_field] = en_field

    detail_reverse_aliases: dict[str, str] = {}
    for cn_label, en_field in DETAIL_CN_TO_FIELD.items():
        detail_reverse_aliases[cn_label] = en_field
        detail_reverse_aliases[en_field] = en_field

    known_fields = set(CN_TO_FIELD.values()) | set(CN_TO_FIELD.keys())
    detail_known_fields = set(DETAIL_CN_TO_FIELD.values()) | set(DETAIL_CN_TO_FIELD.keys())
    size_indexes = _purchase_size_header_indexes(headers)
    repository = request.app.state.inventory_repository

    # Phase 1: Parse all rows and group by the append key.
    # Each row entry holds a document and the details derived from one row.
    groups: dict[tuple[str, str, str, str] | tuple[str, int], list[dict]] = {}
    group_order: list[tuple[str, str, str, str] | tuple[str, int]] = []  # preserve insertion order
    purchase_order_rows: list[dict[str, object]] = []
    product_validation_batches = []

    for row_number, row in enumerate(iterator, start=2):
        row_dict = {}
        for idx, cell_value in enumerate(row):
            if idx < len(headers) and headers[idx] and idx not in size_indexes:
                row_dict[headers[idx]] = cell_value

        doc_payload: dict[str, object] = {}
        detail_payload: dict[str, object] = {}
        extra_fields: dict[str, str] = {}

        for key, value in row_dict.items():
            doc_field = reverse_aliases.get(key)
            detail_field = detail_reverse_aliases.get(key)
            str_value = str(value).strip() if value is not None else None

            if doc_field:
                if doc_field in ("total_count", "amount") and str_value:
                    try:
                        str_value = str(float(str_value))
                    except ValueError:
                        pass
                if doc_field == "date":
                    str_value = _normalize_date(str_value)
                doc_payload[doc_field] = str_value
            elif detail_field:
                if detail_field == "quantity" and str_value:
                    try:
                        str_value = str(int(float(str_value))) if float(str_value) == int(float(str_value)) else str(float(str_value))
                    except ValueError:
                        pass
                if detail_field in ("amount", "unit_price") and str_value:
                    try:
                        str_value = str(float(str_value))
                    except ValueError:
                        pass
                detail_payload[detail_field] = str_value
            elif key and key not in known_fields and key not in detail_known_fields:
                if value is not None and str(value).strip():
                    extra_fields[key] = str(value).strip()

        if not doc_payload.get("date"):
            continue

        # Validate document_type
        doc_type = normalize_document_type(doc_payload.get("document_type"))
        try:
            _require_inventory_history_write(request, {"document_type": doc_type}, action="import")
        except HTTPException:
            wb.close()
            raise
        doc_payload["document_type"] = doc_type
        if doc_type == "进货订单":
            purchase_order_rows.append({
                "supplier": doc_payload.get("supplier"),
                "source_row_number": row_number,
            })
        if doc_type and doc_type not in DOCUMENT_TYPES:
            extra_fields["原始单据类型"] = doc_type
            doc_payload["document_type"] = ""

        if extra_fields:
            doc_payload["extra_fields"] = extra_fields

        doc_payload.setdefault("source_workbook", filename or "")
        doc_payload.setdefault("source_sheet", ws.title or "")

        # raw_payload stores the original row data
        raw_payload = {
            header: str(value) if value is not None else ""
            for header, value in zip(headers, row) if header
        }
        for rp_key, rp_value in raw_payload.items():
            if reverse_aliases.get(rp_key) == "date":
                raw_payload[rp_key] = _normalize_date(rp_value) or rp_value
                break
        doc_payload["raw_payload"] = raw_payload

        product_code = _cell_text(detail_payload.get("product_code"))
        if not product_code and doc_type in PURCHASE_IMPORT_TYPES and doc_type != "进货订单":
            product_validation_batches.append(("", [{"source_row_number": row_number}], _cell_text(doc_payload.get("summary"))))
            continue
        priced_details = [detail_payload]
        if product_code:
            size_quantities: dict[str, Decimal] = defaultdict(Decimal)
            for index, size in size_indexes.items():
                if index < len(row):
                    size_quantities[size] += _to_decimal(row[index])
            size_quantities = {size: quantity for size, quantity in size_quantities.items() if quantity}
            if size_quantities:
                detail_payload["size_quantities"] = {size: _fmt_decimal(quantity) for size, quantity in size_quantities.items()}
                if not _cell_text(detail_payload.get("quantity")):
                    detail_payload["quantity"] = _fmt_decimal(sum(size_quantities.values(), Decimal("0")))
            imported_brand = _purchase_import_brand_for_supplier(
                repository,
                _cell_text(doc_payload.get("supplier")),
                _cell_text(doc_payload.get("document_type")),
                "",
                _cell_text(doc_payload.get("warehouse")),
            )
            if doc_type not in ACCOUNTING_DOCUMENT_TYPES and doc_type != "进货订单":
                product_validation_batches.append((imported_brand, [{
                    "product_code": product_code, "source_row_number": row_number,
                    "quantity": detail_payload.get("quantity"),
                }], _cell_text(doc_payload.get("summary"))))
            with repository.engine.connect() as connection:
                lookup = None
                if product_code != product_code.upper():
                    normalized_lookup = _build_purchase_detail_lookup_for_brand(
                        connection, product_code, _to_decimal(detail_payload.get("quantity")), imported_brand,
                        normalize_import_code=True,
                        **({"archive_only": True} if doc_type == "进货订单" else {}),
                    )
                    if normalized_lookup.get("product_identity_id"):
                        lookup = normalized_lookup
                        detail_payload["product_code"] = lookup["product_code"]
                if lookup is None:
                    lookup = _build_purchase_detail_lookup(
                        connection, product_code, _to_decimal(detail_payload.get("quantity")), imported_brand,
                        document_type=doc_type,
                    )
                is_purchase_order = doc_type == "进货订单"
                recent_cost = (
                    _latest_document_cost(repository, product_code, lookup, doc_payload)
                    if not is_purchase_order and hasattr(repository, "latest_document_costs")
                    else None
                )
                size_range = _cell_text(lookup.get("size_range"))
                size_labels = tuple(
                    _cell_text(size)
                    for size in (lookup.get("size_labels") or [])
                    if _cell_text(size)
                )
            if size_range:
                extra_fields["size_range"] = size_range
            if size_labels:
                extra_fields["size_labels"] = "|".join(size_labels)
            gender_costs = lookup.get(GENDER_COSTS_FIELD)
            if doc_type == "进货订单" and lookup.get("product_identity_id"):
                detail_payload["product_code"] = lookup["product_code"]
                detail_payload["product_identity_id"] = lookup["product_identity_id"]
                detail_payload["product_name"] = lookup["product_name"]
                extra_fields.update({
                    key: lookup["extra_fields"][key] for key in PURCHASE_PRODUCT_EXTRA_FIELD_MAPPING.values()
                })
            if gender_costs:
                detail_payload["product_code"] = lookup.get("product_code") or product_code
                if lookup.get("product_identity_id") is not None:
                    detail_payload["product_identity_id"] = lookup["product_identity_id"]
            if not detail_payload.get("size_quantities"):
                if gender_costs and lookup.get("size_quantities"):
                    detail_payload["size_quantities"] = lookup["size_quantities"]
                elif len(size_labels) == 1 and detail_payload.get("quantity"):
                    detail_payload["size_quantities"] = {size_labels[0]: str(detail_payload["quantity"])}
            if extra_fields:
                detail_payload["extra_fields"] = {
                    **(detail_payload.get("extra_fields") or {}),
                    **extra_fields,
                }
            imported_unit_price_text = _cell_text(detail_payload.get("unit_price"))
            imported_unit_price = _to_decimal(imported_unit_price_text)
            preserve_explicit_zero_price = (
                _has_explicit_zero_unit_price(detail_payload)
                and _allows_zero_unit_price(repository, doc_payload)
            )
            is_wholesale_import = doc_type in WHOLESALE_DOCUMENT_TYPES
            quantity = _to_decimal(detail_payload.get("quantity"))
            if preserve_explicit_zero_price:
                detail_payload["unit_price"] = "0"
                detail_payload["amount"] = "0"
            elif is_wholesale_import and imported_unit_price > 0:
                detail_payload["unit_price"] = _fmt_decimal(imported_unit_price)
                detail_payload["amount"] = _fmt_decimal(quantity * imported_unit_price) if quantity else None
            elif is_wholesale_import and not imported_unit_price_text:
                price_candidates = tuple(dict.fromkeys(
                    candidate
                    for candidate in (product_code, _cell_text(lookup.get("product_code")))
                    if candidate
                ))
                historical_prices = _load_wholesale_price_history(
                    repository,
                    customer=doc_payload.get("supplier"),
                    product_codes=set(price_candidates),
                    as_of_date=doc_payload.get("date"),
                )
                historical_price = _wholesale_price_from_history(historical_prices, price_candidates)
                detail_payload["unit_price"] = (
                    _fmt_decimal(historical_price) if historical_price is not None else None
                )
                detail_payload["amount"] = (
                    _fmt_decimal(quantity * historical_price)
                    if quantity and historical_price is not None
                    else None
                )
            elif is_wholesale_import:
                detail_payload["unit_price"] = None
                detail_payload["amount"] = None
            elif not is_purchase_order and imported_unit_price > 0 and (doc_type in PURCHASE_COST_DOCUMENT_TYPES or gender_costs):
                detail_payload["unit_price"] = _fmt_decimal(imported_unit_price)
                detail_payload["amount"] = _fmt_decimal(quantity * imported_unit_price) if quantity else None
            elif gender_costs and recent_cost is None:
                priced_details = _split_ni_detail_by_price(detail_payload, gender_costs)
                if not priced_details:
                    price = _ni_price_for_detail(gender_costs, detail_payload.get("size_quantities"), quantity)
                    detail_payload["unit_price"] = _fmt_decimal(price) if price is not None else None
                    detail_payload["amount"] = _fmt_decimal(quantity * price) if price is not None and quantity else None
                    priced_details = [detail_payload]
            elif is_purchase_order:
                price = _purchase_detail_default_price(lookup, doc_type)
                detail_payload["unit_price"] = _fmt_decimal(price) if price else None
                detail_payload["amount"] = _fmt_decimal(quantity * price) if quantity and price else None
            else:
                lookup_unit_price = recent_cost if recent_cost is not None else _purchase_detail_default_price(lookup, doc_type)
                if recent_cost is not None or (imported_unit_price <= 0 and lookup_unit_price > 0):
                    detail_payload["unit_price"] = _fmt_decimal(lookup_unit_price)
                    if quantity:
                        detail_payload["amount"] = _fmt_decimal(quantity * lookup_unit_price)

        summary = str(doc_payload.get("summary") or "").strip()
        append_key = (
            str(doc_payload.get("date") or "").strip(),
            str(doc_payload.get("warehouse") or "").strip(),
            str(doc_payload.get("document_type") or "").strip(),
            summary,
        ) if all((doc_payload.get("date"), doc_payload.get("warehouse"), doc_payload.get("document_type"), summary)) else ("__row__", len(group_order))
        if append_key not in groups:
            groups[append_key] = []
            group_order.append(append_key)
        groups[append_key].extend({"doc": doc_payload, "detail": detail} for detail in priced_details)

    wb.close()

    _validate_purchase_order_import_suppliers(repository, purchase_order_rows)
    _validate_inventory_import_product_batches(repository, product_validation_batches)

    # Phase 2: Create documents with details grouped by the append key.
    new_suppliers: set[str] = set()
    created_docs = 0
    created_details = 0
    skipped_docs = 0
    created_records: list[dict[str, object]] = []
    appended_records: list[dict[str, object]] = []

    appended_docs = 0
    appended_details = 0
    for append_key in group_order:
        group_rows = groups[append_key]
        first = group_rows[0]
        doc_payload = first["doc"]

        supplier_name = str(doc_payload.get("supplier") or "").strip()
        if supplier_name and doc_payload.get("document_type") != "进货订单":
            new_suppliers.add(supplier_name)

        try:
            existing = repository.get_record_for_append(
                date_value=doc_payload.get("date"),
                warehouse=doc_payload.get("warehouse"),
                document_type=doc_payload.get("document_type"),
                summary=doc_payload.get("summary"),
            )
            doc = existing or repository.create_record(doc_payload)
            if existing:
                appended_docs += 1
                appended_records.append(doc)
            else:
                created_records.append(doc)
                created_docs += 1

            detail_payloads = []
            for row in group_rows:
                detail = dict(row["detail"])
                if detail.get("product_code"):
                    detail["document_id"] = doc["id"]
                    detail_payloads.append(detail)
            repository.create_details(detail_payloads, doc["id"])
            if existing:
                appended_details += len(detail_payloads)
            else:
                created_details += len(detail_payloads)
        except Exception:
            skipped_docs += 1

    # Sync new suppliers and warehouses
    supplier_added = 0
    for name in new_suppliers:
        if not repository.get_supplier_by_name(name):
            try:
                repository.create_supplier({"name": name})
            except SupplierNameExists:
                continue  # Another import or an operator already created this supplier.
            supplier_added += 1

    msg = f"导入完成：新增 {created_docs} 条单据"
    if appended_docs:
        msg += f"，追加 {appended_docs} 条单据"
    msg += f"，{created_details + appended_details} 条明细"
    if skipped_docs > 0:
        msg += f"，跳过 {skipped_docs} 条异常单据"
    if supplier_added > 0:
        msg += f"，新增供应商 {supplier_added} 个"
    affected_records = [*created_records, *appended_records]
    document_numbers = _document_numbers(affected_records)
    write_operation_log(
        request,
        module="inventory",
        action="import",
        entity_type="inventory_record",
        entity_label=_document_log_label(document_numbers, filename or "进销存导入"),
        summary=(
            f"导入进销存：新增 {created_docs} 条单据，追加 {appended_docs} 条单据，"
            f"{created_details + appended_details} 条明细，跳过 {skipped_docs} 条"
        ) + (f"；单据编号：{'、'.join(document_numbers[:10])}" if document_numbers else ""),
        after_data={
            "filename": filename,
            "documents": created_records[:200],
            "appended_documents": appended_records[:200],
            "document_contexts": inventory_log_documents(affected_records),
            "document_numbers": document_numbers,
            "document_count": created_docs,
            "appended_count": appended_docs,
            "detail_count": created_details + appended_details,
            "created_detail_count": created_details,
            "appended_detail_count": appended_details,
            "skipped": skipped_docs,
            "supplier_added": supplier_added,
        },
    )
    return {"created": created_docs, "details": created_details, "skipped": skipped_docs, "message": msg}
