from __future__ import annotations

import io
from types import SimpleNamespace
from decimal import Decimal
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from openpyxl import Workbook
from sqlalchemy import create_engine, event

from api.routes.inventory import (
    _build_purchase_details_from_rows,
    _build_purchase_print_labels,
    _build_purchase_order_import_template,
    _group_purchase_import_rows_by_summary,
    _missing_purchase_order_import_fields,
    _normalize_purchase_print_template_config,
    _purchase_archive_size_from_product_code,
    _purchase_lookup_preset_price,
    _purchase_order_import_has_size_columns,
    _purchase_import_brand_for_supplier,
    _purchase_import_brand_for_record,
    _read_purchase_import_rows,
    _split_purchase_product_code,
    _split_purchase_size_code,
    PURCHASE_SUMMARY_EXPORT_HEADERS,
    PURCHASE_SIZE_ROW_EXPORT_HEADERS,
)
from api.routes import inventory as inventory_routes
from domain.schema import PRODUCT_ARCHIVE_TABLES


def test_purchase_lookup_uses_only_preset_price():
    assert _purchase_lookup_preset_price("118.04") == "118.04"
    assert _purchase_lookup_preset_price("1") == "1"
    assert _purchase_lookup_preset_price("") is None
    assert _purchase_lookup_preset_price(None) is None


def test_purchase_archive_code_uses_product_barcode_rule_for_ns_millimeter_size() -> None:
    product_info = {
        "_archive_matched": True,
        "_archive_sku": "NAE2645009X04",
        "_archive_original_sku": "NAE2645009X04",
        "color_code": "28",
        "barcode_build_rule": "货号+尺码",
    }
    size_group_items = (
        ("245", "245"),
        ("250", "250"),
        ("255", "255"),
    )

    assert _purchase_archive_size_from_product_code(
        product_info,
        "NAE2645009X04245",
        size_group_items,
    ) == "245"


def test_purchase_import_keeps_ns_millimeter_sizes_in_one_detail(monkeypatch) -> None:
    product_code = "NAK2645019C03"
    product_info = {
        "_archive_matched": True,
        "_archive_sku": product_code,
        "_archive_original_sku": product_code,
        "original_goods_code": product_code,
        "product_name": "NS白色单鞋",
        "color_name": "白色",
        "barcode_build_rule": "货号+尺码",
        "size_range": "NS220-250",
        "unit_price": "156.5",
    }
    monkeypatch.setattr(
        inventory_routes,
        "_load_color_barcodes",
        lambda connection: [("03", "白色"), ("32", "其他")],
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_product_lookup",
        lambda connection, brand, product_codes: {product_code: product_info},
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_size_group_items",
        lambda connection, size_ranges: {
            "NS220-250": tuple(
                (size, size)
                for size in ("225", "230", "235", "240", "245", "250")
            ),
        },
    )

    details = _build_purchase_details_from_rows(
        _StubRepository(),
        [
            {"product_code": f"{product_code}225", "quantity": "8"},
            {"product_code": f"{product_code}230", "quantity": "14"},
            {"product_code": f"{product_code}235", "quantity": "16"},
            {"product_code": f"{product_code}240", "quantity": "12"},
            {"product_code": f"{product_code}245", "quantity": "6"},
            {"product_code": f"{product_code}250", "quantity": "4"},
        ],
        brand="ns",
        fallback_unit_price=0,
        prefer_lookup_unit_price=True,
        require_archive_product_code=True,
    )

    assert len(details) == 1
    assert details[0]["product_code"] == product_code
    assert details[0]["color_barcode"] == "03"
    assert details[0]["quantity"] == "60"
    assert details[0]["unit_price"] == "156.5"
    assert details[0]["amount"] == "9390"
    assert details[0]["size_quantities"] == {
        "225": "8",
        "230": "14",
        "235": "16",
        "240": "12",
        "245": "6",
        "250": "4",
    }


def test_purchase_size_export_uses_detail_color_barcode_when_archive_color_code_is_missing() -> None:
    product_code, size_barcode = inventory_routes._purchase_size_export_product_code(
        "EE563366D20",
        "20",
        "225",
        "eblan",
        {
            "sku": "EE563366D20",
            "original_sku": "EE563366D20",
            "color_code": None,
            "barcode_build_rule": "货号+颜色代码+尺码",
            "size_barcodes": {"225": "225"},
        },
    )

    assert product_code == "EE563366D2020225"
    assert size_barcode == "225"


def test_purchase_size_export_prefers_exact_sku_over_newer_original_sku_match() -> None:
    profiles = inventory_routes._index_purchase_size_export_profiles(
        [
            {
                "id": 2,
                "sku": "EAU53738DA38",
                "original_sku": "EAU53738D38",
                "color_code": "38",
                "barcode_build_rule": "货号+颜色代码+尺码",
            },
            {
                "id": 1,
                "sku": "EAU53738D38",
                "original_sku": "EAU53738D38",
                "color_code": "38",
                "barcode_build_rule": "货号+颜色代码+尺码",
            },
        ],
        {"EAU53738D38"},
    )

    profile = profiles["EAU53738D38"]
    assert profile["sku"] == "EAU53738D38"
    product_code, size_barcode = inventory_routes._purchase_size_export_product_code(
        "EAU53738D38",
        "38",
        "225",
        "eblan",
        {**profile, "size_barcodes": {"225": "225"}},
    )
    assert product_code == "EAU53738D3838225"
    assert size_barcode == "225"


def test_purchase_print_labels_use_archive_barcode_rule_and_copy_count() -> None:
    record = {"id": 18, "document_type": "进货订单"}
    details = [{
        "id": 51,
        "document_id": 18,
        "product_code": "RCT63957D06",
        "product_name": "女休闲鞋",
        "color_barcode": "06",
        "color_name": "咖色",
        "size_quantities": {"220": "2", "225": "0"},
        "quantity": "2",
        "extra_fields": {"upper_material": "合成革"},
    }]
    profiles = {(18, "RCT63957D06"): {
        "sku": "RCT63957D06",
        "original_sku": "RCT63957D06",
        "product_name": "女休闲鞋",
        "product_level": "次品",
        "color": "咖色（格利特）",
        "color_code": "06",
        "barcode_build_rule": "货号+颜色代码+尺码",
        "upper_material": "牛皮革+合成革",
        "execution_standard": "Q/WZHD 002-2022",
        "extra_fields": {"产地": "中国"},
        "size_barcodes": {"220": "220", "225": "225"},
    }}

    labels = _build_purchase_print_labels(record, details, "cbanner_womens", profiles)

    assert labels == [{
        "detail_id": 51,
        "product_code": "RCT63957D06",
        "size_name": "220",
        "size_barcode": "220",
        "barcode": "RCT63957D0606220",
        "copies": 2,
        "brand": "cbanner_womens",
        "brand_name": "C°BANNER",
        "product_level": "合格品",
        "color_name": "咖色（格利特）",
        "upper_material": "牛皮革+合成革",
        "product_name": "女休闲鞋",
        "execution_standard": "Q/WZHD 002-2022",
        "origin": "中国",
    }]


def test_purchase_print_labels_use_brand_inferred_from_archive_profile() -> None:
    labels = _build_purchase_print_labels(
        {"id": 4035, "document_type": "进货订单"},
        [{
            "id": 91374,
            "document_id": 4035,
            "product_code": "QB653936D16",
            "product_name": "",
            "color_barcode": "16",
            "color_name": "黑灰",
            "size_quantities": {"225": "1"},
            "quantity": "1",
            "extra_fields": {"upper_material": "合成革+织物"},
        }],
        "",
        {(4035, "QB653936D16"): {
            "_brand": "cbanner_womens",
            "sku": "QB653936D16",
            "original_sku": "QB653936D16",
            "product_name": "女休闲鞋",
            "color": "黑灰",
            "color_code": "16",
            "barcode_build_rule": "货号+颜色代码+尺码",
            "upper_material": "合成革+织物",
            "execution_standard": "Q/WZHD 002-2022",
            "extra_fields": {},
            "size_barcodes": {"225": "225"},
        }},
    )

    assert labels[0]["brand"] == "cbanner_womens"
    assert labels[0]["brand_name"] == "C°BANNER"
    assert labels[0]["product_name"] == "女休闲鞋"
    assert labels[0]["execution_standard"] == "Q/WZHD 002-2022"


def test_purchase_print_profile_lookup_infers_brand_when_record_brand_is_missing(monkeypatch) -> None:
    engine = create_engine("sqlite://")
    event.listen(
        engine,
        "connect",
        lambda connection, _record: connection.create_function(
            "date_trunc", 2, lambda _unit, value: value
        ),
    )
    table = PRODUCT_ARCHIVE_TABLES["cbanner_womens"]
    table.create(engine)
    with engine.begin() as connection:
        connection.execute(table.insert().values(
            id=1,
            source_workbook="test.xlsx",
            source_sheet="商品",
            source_row_number="2",
            raw_payload={},
            sku="QB653936D16",
            original_sku="QB653936D16",
            product_name="女休闲鞋",
            upper_material="合成革+织物",
            execution_standard="Q/WZHD 002-2022",
            extra_fields={},
        ))

    monkeypatch.setattr(
        inventory_routes,
        "_product_archive_brand_codes",
        lambda connection: ["cbanner_womens"],
    )
    monkeypatch.setattr(
        inventory_routes,
        "_product_archive_table_for_brand",
        lambda connection, brand: table if brand == "cbanner_womens" else None,
    )
    repository = SimpleNamespace(engine=engine)
    profiles = inventory_routes._load_purchase_size_export_profiles(
        repository,
        [{
            "document_id": 4035,
            "product_code": "QB653936D16",
        }],
        {4035: {
            "id": 4035,
            "supplier": None,
            "raw_payload": {},
        }},
        {},
    )

    profile = profiles[(4035, "QB653936D16")]
    assert profile["_brand"] == "cbanner_womens"
    assert profile["product_name"] == "女休闲鞋"
    assert profile["execution_standard"] == "Q/WZHD 002-2022"


def test_purchase_print_labels_reject_detail_without_size_quantities() -> None:
    with pytest.raises(HTTPException, match="未维护尺码数量"):
        _build_purchase_print_labels(
            {"id": 18, "document_type": "进货订单"},
            [{
                "id": 51,
                "document_id": 18,
                "product_code": "RCT63957D06",
                "quantity": "2",
                "size_quantities": {},
                "extra_fields": {},
            }],
            "cbanner_womens",
            {},
        )


def test_purchase_print_template_normalizes_supported_elements() -> None:
    config = _normalize_purchase_print_template_config({
        "show_outer_border": False,
        "elements": [{
            "id": "product-code",
            "kind": "text",
            "field": "product_code",
            "label": "货号",
            "x": 1.5,
            "y": 2,
            "width": 45,
            "height": 6,
            "font_size": 10.5,
            "bold": True,
            "align": "left",
            "show_label": True,
            "border": False,
            "wrap": False,
        }],
    })

    assert config["paper_width_mm"] == 80
    assert config["paper_height_mm"] == 60
    assert config["show_outer_border"] is False
    assert config["outer_border"] == {
        "x": 0.0,
        "y": 0.0,
        "width": 80.0,
        "height": 60.0,
        "line_width": 0.25,
    }
    assert config["elements"][0]["field"] == "product_code"
    assert config["elements"][0]["font_size"] == 10.5
    assert config["elements"][0]["underline"] is False


def test_purchase_print_template_preserves_custom_outer_border() -> None:
    config = _normalize_purchase_print_template_config({
        "paper_width_mm": 80,
        "paper_height_mm": 60,
        "show_outer_border": True,
        "outer_border": {
            "x": 2,
            "y": 3,
            "width": 75,
            "height": 54,
            "line_width": 0.5,
        },
        "elements": [{
            "id": "product-code",
            "kind": "text",
            "field": "product_code",
            "x": 2,
            "y": 2,
            "width": 30,
            "height": 5,
            "font_size": 9,
        }],
    })

    assert config["outer_border"] == {
        "x": 2.0,
        "y": 3.0,
        "width": 75.0,
        "height": 54.0,
        "line_width": 0.5,
    }


def test_purchase_print_template_rejects_outer_border_outside_paper() -> None:
    with pytest.raises(HTTPException, match="外边框超出纸张范围"):
        _normalize_purchase_print_template_config({
            "outer_border": {
                "x": 10,
                "y": 0,
                "width": 80,
                "height": 60,
                "line_width": 0.25,
            },
            "elements": [{
                "id": "product-code",
                "kind": "text",
                "field": "product_code",
                "x": 2,
                "y": 2,
                "width": 30,
                "height": 5,
                "font_size": 9,
            }],
        })


def test_purchase_print_template_preserves_underline_style() -> None:
    config = _normalize_purchase_print_template_config({
        "version": 2,
        "paper_width_mm": 60,
        "paper_height_mm": 80,
        "elements": [{
            "id": "underlined",
            "kind": "text",
            "field": "product_code",
            "label": "货号",
            "x": 0,
            "y": 0,
            "width": 30,
            "height": 5,
            "font_size": 9,
            "underline": True,
        }],
    })

    assert config["elements"][0]["underline"] is True


def test_purchase_print_template_preserves_custom_product_level_text() -> None:
    config = _normalize_purchase_print_template_config({
        "elements": [{
            "id": "level",
            "kind": "text",
            "field": "product_level",
            "label": "等级",
            "text": "一等品",
            "x": 0,
            "y": 0,
            "width": 20,
            "height": 5,
            "font_size": 9,
        }],
    })

    assert config["elements"][0]["text"] == "一等品"


def test_purchase_print_template_splits_legacy_barcode_caption_into_three_elements() -> None:
    config = _normalize_purchase_print_template_config({
        "version": 2,
        "paper_width_mm": 60,
        "paper_height_mm": 80,
        "elements": [{
            "id": "barcode",
            "kind": "barcode",
            "field": "barcode",
            "x": 3,
            "y": 59,
            "width": 54,
            "height": 19,
            "font_size": 8.5,
        }],
    })

    assert [element["id"] for element in config["elements"]] == [
        "barcode",
        "barcode-value",
        "barcode-note",
    ]
    assert config["elements"][0]["kind"] == "barcode"
    assert config["elements"][1]["field"] == "barcode"
    assert config["elements"][2]["text"] == "（内部使用条码）"


@pytest.mark.parametrize(
    ("element", "message"),
    [
        ({"field": "unsupported", "x": 0, "y": 0, "width": 10, "height": 5}, "数据字段不支持"),
        ({"field": "product_code", "x": 75, "y": 0, "width": 10, "height": 5}, "超出 80×60mm"),
    ],
)
def test_purchase_print_template_rejects_invalid_elements(element: dict[str, object], message: str) -> None:
    with pytest.raises(HTTPException, match=message):
        _normalize_purchase_print_template_config({
            "elements": [{
                "id": "invalid",
                "kind": "text",
                "label": "字段",
                "font_size": 9,
                **element,
            }],
        })


def test_purchase_print_template_preserves_previous_landscape_layout() -> None:
    config = _normalize_purchase_print_template_config({
        "paper_width_mm": 80,
        "paper_height_mm": 60,
        "elements": [{
            "id": "legacy",
            "kind": "text",
            "field": "product_code",
            "label": "货号",
            "x": 40,
            "y": 30,
            "width": 20,
            "height": 15,
            "font_size": 9,
        }],
    })

    assert config["version"] == 6
    assert config["paper_width_mm"] == 80
    assert config["paper_height_mm"] == 60
    assert config["elements"][0]["x"] == 40
    assert config["elements"][0]["y"] == 30
    assert config["elements"][0]["width"] == 20
    assert config["elements"][0]["height"] == 15


def test_purchase_print_template_restores_mistaken_two_by_four_layout() -> None:
    config = _normalize_purchase_print_template_config({
        "version": 5,
        "paper_width_mm": 101.6,
        "paper_height_mm": 50.8,
        "elements": [{
            "id": "two-by-four",
            "kind": "text",
            "field": "product_code",
            "label": "货号",
            "x": 50.8,
            "y": 25.4,
            "width": 25.4,
            "height": 12.7,
            "font_size": 9,
        }],
    })

    assert config["version"] == 6
    assert config["paper_width_mm"] == 80
    assert config["paper_height_mm"] == 60
    assert config["elements"][0]["x"] == 40
    assert config["elements"][0]["y"] == 30
    assert config["elements"][0]["width"] == 20
    assert config["elements"][0]["height"] == 15


def test_purchase_print_template_migrates_portrait_layout_to_landscape() -> None:
    config = _normalize_purchase_print_template_config({
        "version": 3,
        "paper_width_mm": 60,
        "paper_height_mm": 80,
        "elements": [{
            "id": "portrait",
            "kind": "text",
            "field": "product_code",
            "label": "货号",
            "x": 30,
            "y": 40,
            "width": 15,
            "height": 20,
            "font_size": 9,
        }],
    })

    assert config["version"] == 6
    assert config["paper_width_mm"] == 80
    assert config["paper_height_mm"] == 60
    assert config["elements"][0]["x"] == 40
    assert config["elements"][0]["y"] == 30
    assert config["elements"][0]["width"] == 20
    assert config["elements"][0]["height"] == 15


def test_purchase_print_template_accepts_custom_paper_size() -> None:
    config = _normalize_purchase_print_template_config({
        "version": 2,
        "paper_width_mm": 100,
        "paper_height_mm": 150,
        "elements": [{
            "id": "custom",
            "kind": "text",
            "field": "product_code",
            "label": "货号",
            "x": 80,
            "y": 120,
            "width": 20,
            "height": 20,
            "font_size": 9,
        }],
    })

    assert config["version"] == 6
    assert config["paper_width_mm"] == 100
    assert config["paper_height_mm"] == 150


def test_purchase_print_template_rejects_paper_size_out_of_range() -> None:
    with pytest.raises(HTTPException, match="纸张宽度"):
        _normalize_purchase_print_template_config({
            "version": 2,
            "paper_width_mm": 10,
            "paper_height_mm": 80,
            "elements": [{
                "id": "custom",
                "kind": "text",
                "field": "product_code",
                "x": 0,
                "y": 0,
                "width": 10,
                "height": 5,
                "font_size": 9,
            }],
        })


def _sample_purchase_workbook() -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["供应商", "商品编码", "数量", "采购单备注", "采购日期", "协议到货日期", "收货仓库", "经办人", "附加说明"])
    worksheet.append([
        "友宝保罗（千百度）",
        "C5563406D8080240",
        6,
        "26.06.29友宝保罗（千百度）新款下单160双 未打",
        "2026/6/29",
        "2026/7/15",
        "赫德仙岩仓",
        "陈希华",
        "工厂需确认交期",
    ])
    worksheet.append([
        "友宝保罗（千百度）",
        "C5563406D8080245",
        10,
        "26.06.29友宝保罗（千百度）新款下单160双 未打",
        "2026/6/29",
        "2026/7/15",
        "赫德仙岩仓",
        "陈希华",
        "",
    ])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _legacy_size_column_workbook() -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["商品编码", "220", "225"])
    worksheet.append(["C5563406D8080", 6, 10])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _combined_size_column_workbook() -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["商品编码", "235-240"])
    worksheet.append(["C5563406D80", 12])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


class _StubConnection:
    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False


class _StubEngine:
    def connect(self):
        return _StubConnection()


class _StubRepository:
    engine = _StubEngine()


class _WarehouseBrandRepository:
    def get_warehouse_by_name(self, name: str):
        return {"brand": "NI仓库"} if name == "NI仙岩仓库" else None


class _DocumentCostRepository(_StubRepository):
    def latest_document_costs(self, **kwargs):
        return {"RCT63957D06": Decimal("150")}


def _legacy_single_document_workbook() -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["商品编码", "数量"])
    worksheet.append(["C5563406D8080240", 6])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def test_purchase_import_rows_include_document_fields_and_group_by_summary() -> None:
    rows, sheet_name = _read_purchase_import_rows(_sample_purchase_workbook())
    groups = _group_purchase_import_rows_by_summary(rows, "")

    assert sheet_name == "Sheet"
    assert len(rows) == 2
    assert rows[0]["product_code"] == "C5563406D8080240"
    assert rows[0]["quantity"] == "6"
    assert rows[0]["date"] == "2026-06-29"
    assert rows[0]["delivery_date"] == "2026-07-15"
    assert rows[0]["supplier"] == "友宝保罗（千百度）"
    assert rows[0]["warehouse"] == "赫德仙岩仓"
    assert rows[0]["handler"] == "陈希华"
    assert rows[0]["summary"] == "26.06.29友宝保罗（千百度）新款下单160双 未打"
    assert rows[0]["remark"] == ""
    assert rows[0]["additional_note"] == "工厂需确认交期"

    assert len(groups) == 1
    assert groups[0]["fields"]["summary"] == "26.06.29友宝保罗（千百度）新款下单160双 未打"
    assert groups[0]["fields"]["additional_note"] == "工厂需确认交期"
    assert len(groups[0]["rows"]) == 2


def test_purchase_import_keeps_same_summary_separate_when_warehouse_differs() -> None:
    rows, _ = _read_purchase_import_rows(_sample_purchase_workbook())
    rows[1]["warehouse"] = "赫德公司仓"

    groups = _group_purchase_import_rows_by_summary(rows, "")

    assert len(groups) == 2


def test_purchase_import_keeps_same_summary_separate_when_date_differs() -> None:
    rows, _ = _read_purchase_import_rows(_sample_purchase_workbook())
    rows[1]["date"] = "2026-06-30"

    groups = _group_purchase_import_rows_by_summary(rows, "")

    assert len(groups) == 2


def test_purchase_order_import_rejects_legacy_single_document_template() -> None:
    rows, _ = _read_purchase_import_rows(_legacy_single_document_workbook())

    assert _missing_purchase_order_import_fields(rows) == [
        "supplier",
        "summary",
        "date",
        "delivery_date",
        "handler",
    ]


def test_purchase_order_import_allows_an_empty_receiving_warehouse() -> None:
    rows, _ = _read_purchase_import_rows(_sample_purchase_workbook())
    for row in rows:
        row["warehouse"] = ""

    assert _missing_purchase_order_import_fields(rows) == []


def test_inventory_detail_list_refreshes_legacy_size_labels_from_product_size_group(monkeypatch) -> None:
    class _Connection:
        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_value, traceback):
            return False

    class _Engine:
        def connect(self):
            return _Connection()

    class _Repository:
        engine = _Engine()

        def get_record(self, record_id):
            return {"id": record_id, "document_type": "报溢单", "supplier": "", "raw_payload": {}}

        def list_details(self, record_id, *, product_code=None):
            return [{
                "id": 1,
                "document_id": record_id,
                "product_code": "NI24Q3A030108",
                "size_quantities": {"230": "1", "240": "3"},
                "extra_fields": {"size_labels": "230|240|250", "size_range": "旧尺码段"},
            }]

        def get_supplier_by_name(self, name):
            return None

    monkeypatch.setattr(
        inventory_routes,
        "_load_inventory_detail_size_ranges",
        lambda connection, product_codes, preferred_brand: {"NI24Q3A030108": "NI尺码段35-47"},
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_size_group_items",
        lambda connection, size_ranges: {
            "NI尺码段35-47": (("35", "35"), ("36", "36"), ("37", "37"))
        },
    )
    request = SimpleNamespace(state=SimpleNamespace(), app=SimpleNamespace(state=SimpleNamespace(inventory_repository=_Repository())))

    result = inventory_routes.list_inventory_details(request, 1)

    assert result["items"][0]["extra_fields"]["size_range"] == "NI尺码段35-47"
    assert result["items"][0]["extra_fields"]["size_labels"] == "35|36|37"


def test_inventory_detail_list_maps_legacy_millimeter_size_to_combined_group(monkeypatch) -> None:
    class _Connection:
        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_value, traceback):
            return False

    class _Engine:
        def connect(self):
            return _Connection()

    class _Repository:
        engine = _Engine()

        def get_record(self, record_id):
            return {"id": record_id, "document_type": "报溢单", "supplier": "", "raw_payload": {}}

        def list_details(self, record_id, *, product_code=None):
            return [{
                "id": 1,
                "document_id": record_id,
                "product_code": "NI24Q1A02030143-",
                "size_quantities": {"270": "3"},
                "extra_fields": {},
            }]

        def get_supplier_by_name(self, name):
            return None

    monkeypatch.setattr(
        inventory_routes,
        "_load_inventory_detail_size_ranges",
        lambda connection, product_codes, preferred_brand: {"NI24Q1A02030143-": "NI合码35-46"},
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_legacy_ni_combined_detail_profiles",
        lambda connection, base_codes_by_legacy_code: {
            "NI24Q1A02030143-": {
                "product_code": "NI24Q1A020301",
                "product_name": "NI24Q1A020301暗夜黑",
                "color_barcode": "01",
                "color_name": "暗夜黑",
            }
        },
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_size_group_items",
        lambda connection, size_ranges: {
            "NI合码35-46": (
                ("35-36", "35-36"),
                ("37-38", "37-38"),
                ("39-40", "39-40"),
                ("41-42", "41-42"),
                ("43-44", "43-44"),
                ("45-46", "45-46"),
            )
        },
    )
    request = SimpleNamespace(state=SimpleNamespace(), app=SimpleNamespace(state=SimpleNamespace(inventory_repository=_Repository())))

    result = inventory_routes.list_inventory_details(request, 1)

    assert result["items"][0]["size_quantities"] == {"43-44": "3"}
    assert result["items"][0]["product_code"] == "NI24Q1A020301"
    assert result["items"][0]["color_barcode"] == "01"
    assert result["items"][0]["color_name"] == "暗夜黑"


def test_purchase_order_import_rejects_legacy_size_column_template() -> None:
    rows, _ = _read_purchase_import_rows(_legacy_size_column_workbook())

    assert _purchase_order_import_has_size_columns(rows) is True


def test_purchase_import_reads_combined_size_column_as_one_size() -> None:
    rows, _ = _read_purchase_import_rows(_combined_size_column_workbook())

    assert rows[0]["quantity"] == "12"
    assert rows[0]["size_quantities"] == {"235-240": "12"}


def test_purchase_import_keeps_combined_size_quantity_and_full_base_code(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(inventory_routes, "_load_purchase_product_lookup", lambda connection, brand, product_codes: {})

    details = _build_purchase_details_from_rows(
        _StubRepository(),
        [{"product_code": "C5563406D80235-240", "quantity": "12"}],
        brand="cbanner_womens",
        fallback_unit_price=0,
    )

    assert details[0]["product_code"] == "C5563406D80"
    assert details[0]["size_quantities"] == {"235-240": "12"}


def test_purchase_import_parses_combined_size_before_single_size_suffix() -> None:
    assert _split_purchase_size_code("C5563406D80235-240", "cbanner_womens") == ("C5563406D80", "235-240")
    assert _split_purchase_product_code("C5563406D80235-240", [], "cbanner_womens")[0] == "C5563406D80"
    assert _split_purchase_size_code("C5563406D8080240", "cbanner_womens") == ("C5563406D8080", "240")
    assert _split_purchase_size_code("NI24Q1A02030345-46", "ni") == ("NI24Q1A020303", "45-46")


def test_purchase_import_parses_truncated_ni_combined_size_suffix() -> None:
    assert _split_purchase_size_code("NI24Q1A02030143-", "ni") == ("NI24Q1A020301", "43")
    assert _split_purchase_product_code("NI24Q1A02030143-", [], "ni") == (
        "NI24Q1A020301",
        "NI24Q1A020301",
        "01",
        "",
        "43",
    )


def test_inventory_detail_list_recovers_color_for_full_ni_combined_size(monkeypatch) -> None:
    class _Connection:
        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_value, traceback):
            return False

    class _Engine:
        def connect(self):
            return _Connection()

    class _Repository:
        engine = _Engine()

        def get_record(self, record_id):
            return {"id": record_id, "document_type": "报溢单", "supplier": "", "raw_payload": {}}

        def list_details(self, record_id, *, product_code=None):
            return [{
                "id": 1,
                "document_id": record_id,
                "product_code": "NI24Q1A02030345-46",
                "size_quantities": {"45-46": "2"},
                "extra_fields": {},
            }]

        def get_supplier_by_name(self, name):
            return None

    monkeypatch.setattr(
        inventory_routes,
        "_load_inventory_detail_size_ranges",
        lambda connection, product_codes, preferred_brand: {"NI24Q1A02030345-46": "NI合码35-46"},
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_legacy_ni_combined_detail_profiles",
        lambda connection, base_codes_by_legacy_code: {
            "NI24Q1A02030345-46": {
                "product_code": "NI24Q1A020303",
                "product_name": "NI24Q1A020303皓月白",
                "color_barcode": "03",
                "color_name": "皓月白",
            }
        },
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_size_group_items",
        lambda connection, size_ranges: {
            "NI合码35-46": (("45-46", "45-46"),)
        },
    )
    request = SimpleNamespace(state=SimpleNamespace(), app=SimpleNamespace(state=SimpleNamespace(inventory_repository=_Repository())))

    result = inventory_routes.list_inventory_details(request, 1)

    assert result["items"][0]["product_code"] == "NI24Q1A020303"
    assert result["items"][0]["color_barcode"] == "03"
    assert result["items"][0]["color_name"] == "皓月白"


def test_purchase_import_uses_product_size_group_labels(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_product_lookup",
        lambda connection, brand, product_codes: {
            "RCT63957D06": {
                "original_goods_code": "RCT63957D06",
                "color_name": "咖色",
                "color_code": "06",
                "size_range": "女鞋定制尺码",
                "barcode_build_rule": "货号+颜色代码+尺码",
            },
        },
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_size_group_items",
        lambda connection, size_ranges: {
            "女鞋定制尺码": (("34", "220"), ("35", "225")),
        },
    )

    details = _build_purchase_details_from_rows(
        _StubRepository(),
        [{"product_code": "RCT63957D06", "quantity": "3", "size_quantities": {"220": "3"}}],
        brand="cbanner_womens",
        fallback_unit_price=0,
    )

    assert details[0]["extra_fields"]["size_range"] == "女鞋定制尺码"
    assert details[0]["extra_fields"]["size_labels"] == "34|35"
    assert details[0]["size_quantities"] == {"34": "3"}


def test_internal_sales_import_preserves_explicit_zero_price(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_product_lookup",
        lambda connection, brand, product_codes: {
            "RCT63957D06": {
                "original_goods_code": "RCT63957D06",
                "unit_price": "199",
            },
        },
    )
    monkeypatch.setattr(inventory_routes, "_load_purchase_size_group_items", lambda connection, size_ranges: {})

    details = _build_purchase_details_from_rows(
        _StubRepository(),
        [{"product_code": "RCT63957D06", "quantity": "3", "unit_price": "0"}],
        brand="cbanner_womens",
        fallback_unit_price=0,
        prefer_lookup_unit_price=True,
        preserve_explicit_zero_price=True,
    )

    assert details[0]["unit_price"] == "0"
    assert details[0]["amount"] == "0"


def test_purchase_import_prefers_latest_document_cost_over_archive_cost(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_product_lookup",
        lambda connection, brand, product_codes: {
            "RCT63957D06": {
                "original_goods_code": "RCT63957D06",
                "unit_price": "137",
            },
        },
    )
    monkeypatch.setattr(inventory_routes, "_load_purchase_size_group_items", lambda connection, size_ranges: {})

    details = _build_purchase_details_from_rows(
        _DocumentCostRepository(),
        [{"product_code": "RCT63957D06", "quantity": "3", "unit_price": ""}],
        brand="cbanner_womens",
        fallback_unit_price=0,
        prefer_lookup_unit_price=True,
        document_date="2026-09-23",
    )

    assert details[0]["unit_price"] == "150"
    assert details[0]["amount"] == "450"


def test_internal_sales_manual_detail_preserves_explicit_zero_price() -> None:
    class _InternalSalesRepository:
        def allows_zero_price_sales_customer(self, name):
            return name == "千百度-内销客户"

    payload = inventory_routes._apply_product_archive_cost(
        _InternalSalesRepository(),
        {
            "document_type": "批发销售单",
            "supplier": "千百度-内销客户",
        },
        {
            "product_code": "RCT63957D06",
            "quantity": "3",
            "unit_price": "0.00",
            "amount": "597",
        },
    )

    assert payload["unit_price"] == "0"
    assert payload["amount"] == "0"


def test_headquarters_procurement_wholesale_documents_preserve_explicit_zero_price() -> None:
    class _HeadquartersProcurementRepository:
        def allows_zero_price_sales_customer(self, name):
            return name == "总部采购"

    for document_type in ("批发销售单", "批发销售退货单"):
        payload = inventory_routes._apply_product_archive_cost(
            _HeadquartersProcurementRepository(),
            {
                "document_type": document_type,
                "supplier": "总部采购",
            },
            {
                "product_code": "RCT63957D06",
                "quantity": "3",
                "unit_price": "0.00",
                "amount": "597",
            },
        )

        assert payload["unit_price"] == "0"
        assert payload["amount"] == "0"


def test_regular_customer_does_not_allow_explicit_zero_price() -> None:
    class _RegularCustomerRepository:
        def allows_zero_price_sales_customer(self, name):
            return False

    assert inventory_routes._allows_zero_unit_price(
        _RegularCustomerRepository(),
        {"document_type": "批发销售单", "supplier": "普通客户"},
    ) is False


def test_wholesale_manual_detail_preserves_entered_price() -> None:
    payload = inventory_routes._apply_product_archive_cost(
        object(),
        {
            "document_type": "批发销售单",
            "supplier": "普通客户",
        },
        {
            "product_code": "RCT63957D06",
            "quantity": "3",
            "unit_price": "168.25",
            "amount": "1",
        },
    )

    assert payload["unit_price"] == "168.25"
    assert payload["amount"] == "504.75"


def test_wholesale_return_manual_detail_preserves_entered_price() -> None:
    payload = inventory_routes._apply_product_archive_cost(
        object(),
        {
            "document_type": "批发销售退货单",
            "supplier": "普通客户",
        },
        {
            "product_code": "RCT63957D06",
            "quantity": "2",
            "unit_price": "150",
            "amount": "0",
        },
    )

    assert payload["unit_price"] == "150"
    assert payload["amount"] == "300"


def test_wholesale_manual_price_is_not_replaced_by_gender_costs() -> None:
    payload = {
        "product_code": "NIA2253A020115",
        "quantity": "2",
        "unit_price": "190",
        "amount": "380",
        "size_quantities": {"35": "1", "40": "1"},
    }

    details = inventory_routes._gendered_detail_payloads(
        object(),
        {"document_type": "批发销售单", "supplier": "普通客户"},
        payload,
    )

    assert details == [payload]


def test_internal_sales_import_still_fills_blank_price(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_product_lookup",
        lambda connection, brand, product_codes: {
            "RCT63957D06": {
                "original_goods_code": "RCT63957D06",
                "unit_price": "199",
            },
        },
    )
    monkeypatch.setattr(inventory_routes, "_load_purchase_size_group_items", lambda connection, size_ranges: {})

    details = _build_purchase_details_from_rows(
        _StubRepository(),
        [{"product_code": "RCT63957D06", "quantity": "3", "unit_price": ""}],
        brand="cbanner_womens",
        fallback_unit_price=0,
        prefer_lookup_unit_price=True,
        preserve_explicit_zero_price=True,
    )

    assert details[0]["unit_price"] == "199"
    assert details[0]["amount"] == "597"


def test_blank_price_without_archive_cost_remains_empty(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(inventory_routes, "_load_purchase_product_lookup", lambda connection, brand, product_codes: {})

    details = _build_purchase_details_from_rows(
        _StubRepository(),
        [{"product_code": "UNKNOWN", "quantity": "3", "unit_price": ""}],
        brand="cbanner_womens",
        fallback_unit_price=0,
        preserve_explicit_zero_price=True,
    )

    assert details[0]["unit_price"] is None
    assert details[0]["amount"] is None


class _WholesalePriceRepository(_StubRepository):
    def __init__(self, prices: dict[str, str]):
        self.prices = prices
        self.calls: list[dict[str, object]] = []

    def latest_wholesale_sales_prices(self, **kwargs):
        self.calls.append(kwargs)
        return self.prices


def _mock_wholesale_product(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_product_lookup",
        lambda connection, brand, product_codes: {
            "RCT63957D06": {
                "original_goods_code": "RCT63957D06",
                "unit_price": "199",
            },
        },
    )
    monkeypatch.setattr(inventory_routes, "_load_purchase_size_group_items", lambda connection, size_ranges: {})


def test_wholesale_imported_price_overrides_history_and_archive(monkeypatch) -> None:
    _mock_wholesale_product(monkeypatch)
    repository = _WholesalePriceRepository({"RCT63957D06": "120"})

    details = _build_purchase_details_from_rows(
        repository,
        [{"product_code": "RCT63957D06", "quantity": "3", "unit_price": "150"}],
        brand="cbanner_womens",
        fallback_unit_price=0,
        wholesale_customer="客户A",
        wholesale_price_date="2026-08-19",
    )

    assert details[0]["unit_price"] == "150"
    assert details[0]["amount"] == "450"


def test_wholesale_blank_price_uses_latest_same_customer_sales_price(monkeypatch) -> None:
    _mock_wholesale_product(monkeypatch)
    repository = _WholesalePriceRepository({"RCT63957D06": "120"})

    details = _build_purchase_details_from_rows(
        repository,
        [{"product_code": "RCT63957D06", "quantity": "3", "unit_price": ""}],
        brand="cbanner_womens",
        fallback_unit_price=0,
        wholesale_customer="客户A",
        wholesale_price_date="2026-08-19",
    )

    assert details[0]["unit_price"] == "120"
    assert details[0]["amount"] == "360"
    assert repository.calls[0]["customer"] == "客户A"
    assert repository.calls[0]["as_of_date"] == "2026-08-19"


def test_wholesale_blank_price_without_history_does_not_use_archive_cost(monkeypatch) -> None:
    _mock_wholesale_product(monkeypatch)
    repository = _WholesalePriceRepository({})

    details = _build_purchase_details_from_rows(
        repository,
        [{"product_code": "RCT63957D06", "quantity": "3", "unit_price": ""}],
        brand="cbanner_womens",
        fallback_unit_price=0,
        wholesale_customer="客户A",
        wholesale_price_date="2026-08-19",
    )

    assert details[0]["unit_price"] is None
    assert details[0]["amount"] is None


def test_purchase_import_splits_ni_mixed_gender_sizes_for_costs(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_product_lookup",
        lambda connection, brand, product_codes: {
            "NIA2253A020115": {
                "original_goods_code": "NIA2253A020115",
                "color_name": "黑黄",
                "color_code": "A2",
                "gender_costs": {"女": "178", "男": "190"},
            },
        },
    )
    monkeypatch.setattr(inventory_routes, "_load_purchase_size_group_items", lambda connection, size_ranges: {})

    details = _build_purchase_details_from_rows(
        _StubRepository(),
        [{
            "product_code": "NIA2253A020115",
            "quantity": "3",
            "size_quantities": {"36": "2", "42": "1"},
        }],
        brand="ni",
        fallback_unit_price=0,
    )

    assert [(item["unit_price"], item["quantity"], item["size_quantities"]) for item in details] == [
        ("178", "2", {"36": "2"}),
        ("190", "1", {"42": "1"}),
    ]


def test_purchase_import_uses_matched_product_code_when_color_barcode_is_repeated(monkeypatch) -> None:
    monkeypatch.setattr(inventory_routes, "_load_color_barcodes", lambda connection: [])
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_product_lookup",
        lambda connection, brand, product_codes: {
            "RCW62308S28": {
                "original_goods_code": "RCW62308S28",
                "color_name": "米白",
                "color_code": "28",
                "size_range": "合码225-250",
            },
        },
    )
    monkeypatch.setattr(
        inventory_routes,
        "_load_purchase_size_group_items",
        lambda connection, size_ranges: {
            "合码225-250": (("225-230", "225-230"), ("235-240", "235-240"), ("245-250", "245-250")),
        },
    )

    details = _build_purchase_details_from_rows(
        _StubRepository(),
        [{"product_code": "RCW62308S2828", "quantity": "3", "size_quantities": {"235-240": "3"}}],
        brand="cbanner_womens",
        fallback_unit_price=0,
    )

    assert details[0]["product_code"] == "RCW62308S28"
    assert details[0]["color_barcode"] == "28"
    assert details[0]["extra_fields"]["size_range"] == "合码225-250"
    assert details[0]["size_quantities"] == {"235-240": "3"}


def test_purchase_order_import_template_does_not_require_unit_price() -> None:
    workbook = _build_purchase_order_import_template()
    worksheet = workbook.active
    headers = [cell.value for cell in worksheet[1]]

    assert headers == [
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
    assert "单价" not in headers


def test_surplus_import_uses_warehouse_brand_when_supplier_is_empty() -> None:
    assert _purchase_import_brand_for_supplier(
        _WarehouseBrandRepository(),
        "",
        "报溢单",
        "cbanner_mens",
        "NI仙岩仓库",
    ) == "ni"


@pytest.mark.parametrize("brand", ["ns", "custom_brand", "NS"])
def test_registered_supplier_brand_overrides_warehouse_and_default_brand(brand) -> None:
    repository = Mock()
    repository.get_supplier_by_name.return_value = {"brand": brand}
    repository.get_supplier_brand_by_code.return_value = {"code": brand.lower()}
    repository.get_warehouse_by_name.return_value = {"brand": "cbanner_womens"}

    assert _purchase_import_brand_for_supplier(
        repository, "supplier", "进货订单", "cbanner_mens", "千百度女鞋天图仓库",
    ) == brand.lower()
    repository.get_supplier_brand_by_code.assert_called_once_with(brand.lower())
    repository.get_warehouse_by_name.assert_not_called()


def test_registered_warehouse_brand_overrides_default_brand() -> None:
    repository = Mock()
    repository.get_warehouse_by_name.return_value = {"brand": "custom_brand"}
    repository.get_supplier_brand_by_code.return_value = {"code": "custom_brand"}

    assert _purchase_import_brand_for_supplier(
        repository, "", "报溢单", "cbanner_mens", "warehouse",
    ) == "custom_brand"


def test_unregistered_supplier_brand_falls_back_to_warehouse() -> None:
    repository = Mock()
    repository.get_supplier_by_name.return_value = {"brand": "unknown_brand"}
    repository.get_supplier_brand_by_code.return_value = None
    repository.get_warehouse_by_name.return_value = {"brand": "ni"}

    assert _purchase_import_brand_for_supplier(
        repository, "supplier", "进货订单", "cbanner_mens", "warehouse",
    ) == "ni"


def test_saved_ns_record_uses_supplier_brand_before_warehouse() -> None:
    repository = Mock()
    repository.get_supplier_by_name.return_value = {"brand": "ns"}
    repository.get_supplier_brand_by_code.return_value = {"code": "ns"}
    repository.get_warehouse_by_name.return_value = {"brand": "cbanner_womens"}

    assert _purchase_import_brand_for_record(
        repository,
        {
            "supplier": "supplier",
            "warehouse": "千百度女鞋天图仓库",
            "document_type": "进货订单",
            "raw_payload": {"brand": "cbanner_mens"},
        },
    ) == "ns"


def test_eblan_womens_supplier_import_uses_eblan_product_archive() -> None:
    repository = Mock()
    repository.get_supplier_by_name.return_value = {"brand": "eblan_womens"}
    assert _purchase_import_brand_for_supplier(
        repository, "168（伊伴女鞋）", "进货订单", "cbanner_mens",
    ) == "eblan"


def test_warehouse_brand_overrides_legacy_default_brand_for_saved_record() -> None:
    assert _purchase_import_brand_for_record(
        _WarehouseBrandRepository(),
        {
            "supplier": "",
            "warehouse": "NI仙岩仓库",
            "document_type": "报溢单",
            "raw_payload": {"brand": "cbanner_mens"},
        },
    ) == "ni"


def test_purchase_size_row_export_does_not_include_duplicate_note_columns() -> None:
    assert "行号" not in PURCHASE_SIZE_ROW_EXPORT_HEADERS
    assert "摘要" not in PURCHASE_SIZE_ROW_EXPORT_HEADERS
    assert "采购单备注" in PURCHASE_SIZE_ROW_EXPORT_HEADERS


def test_purchase_summary_export_does_not_include_row_number() -> None:
    assert "行号" not in PURCHASE_SUMMARY_EXPORT_HEADERS
    assert "附加说明" in PURCHASE_SUMMARY_EXPORT_HEADERS
    assert "工厂货号" in PURCHASE_SUMMARY_EXPORT_HEADERS
