from datetime import date, timedelta

import pytest
from fastapi import HTTPException

from api.routes.import_export import (
    EXPORT_LABELS,
    _activity_export_label,
    _export_columns_for_brand,
    _export_label,
    _resolve_activity_export_range,
    _size_export_fallback_profiles,
    _size_export_headers_for_brand,
    _size_export_product_name,
    _size_export_profiles_from_size_groups,
    _size_export_style_context,
)


def test_activity_export_range_uses_inclusive_dates_and_range_label():
    start, end = _resolve_activity_export_range(
        activity_date=None,
        activity_date_start=date(2026, 8, 20),
        activity_date_end=date(2026, 8, 24),
        today_only=False,
    )

    assert (start, end) == (date(2026, 8, 20), date(2026, 8, 24))
    assert _activity_export_label(start, end) == "2026-08-20至2026-08-24导入新增"


def test_activity_export_range_rejects_reversed_dates():
    with pytest.raises(HTTPException, match="结束日期不能早于开始日期"):
        _resolve_activity_export_range(
            activity_date=None,
            activity_date_start=date(2026, 8, 24),
            activity_date_end=date(2026, 8, 20),
            today_only=False,
        )


def test_activity_export_range_rejects_future_dates():
    future_date = date.today() + timedelta(days=1)
    with pytest.raises(HTTPException, match="不能包含未来日期"):
        _resolve_activity_export_range(
            activity_date=None,
            activity_date_start=future_date,
            activity_date_end=future_date,
            today_only=False,
        )


def test_product_export_headers_use_field_labels():
    assert EXPORT_LABELS["shoe_box_type"] == "鞋盒类型"
    assert EXPORT_LABELS["selling_points"] == "卖点"
    assert EXPORT_LABELS["barcode_build_rule"] == "条码构成逻辑"


@pytest.mark.parametrize("brand", ["cbanner_womens", "supplier_brand_33aa8a0c3b6a"])
def test_womens_export_includes_style_fields_and_brand_labels(brand):
    columns = _export_columns_for_brand(brand)

    assert "sole_style" in columns
    assert "fashion_elements" in columns
    assert "opening_depth" in columns
    assert "boot_shaft" in columns
    assert "mesh_upper_type" in columns
    assert _export_label("heel_height", brand) == "跟高"
    assert _export_label("rear_heel_height", brand) == "后跟高"
    assert _export_label("upper_height", brand) == "鞋帮高度"


def test_other_brand_exports_omit_cbanner_womens_only_fields():
    columns = _export_columns_for_brand("cbanner_mens")

    assert "sole_style" not in columns
    assert "fashion_elements" not in columns
    assert "opening_depth" not in columns
    assert "boot_shaft" not in columns
    assert "mesh_upper_type" not in columns


@pytest.mark.parametrize("brand", ["cbanner_womens", "supplier_brand_33aa8a0c3b6a"])
def test_womens_size_export_includes_separate_heel_height_fields(brand):
    headers = _size_export_headers_for_brand(brand)

    assert headers[-10:] == [
        "跟底款式",
        "流行元素",
        "鞋帮高度",
        "开口深度",
        "靴筒",
        "闭合方式",
        "鞋网面类型",
        "鞋头款式",
        "跟高",
        "后跟高",
    ]
    assert "跟底款式" not in _size_export_headers_for_brand("cbanner_mens")
    assert "鞋头款式" not in _size_export_headers_for_brand("cbanner_mens")
    assert "后跟高" not in _size_export_headers_for_brand("cbanner_mens")


def test_cbanner_womens_size_export_style_context_reads_archive_fields():
    context = _size_export_style_context(
        "STYLE-001",
        "SKU-001",
        {
            "STYLE-001": {
                "sole_style": "厚底",
                "fashion_elements": "蝴蝶结",
                "upper_height": "低帮",
                "opening_depth": "浅口",
                "boot_shaft": "短筒",
                "closure_type": "系带",
                "mesh_upper_type": "网面",
                "toe_shape": "方头",
                "heel_height": "高跟",
                "rear_heel_height": "5cm",
                "product_name": "档案鞋款",
                "original_sku": "ARCHIVE-STYLE",
                "upper_material": "档案鞋面",
                "lining_material": "档案内里",
                "outsole_material": "档案大底",
                "insole_material": "档案鞋垫",
                "execution_standard": "档案标准",
            }
        },
    )

    assert [
        context["sole_style"],
        context["fashion_elements"],
        context["upper_height"],
        context["opening_depth"],
        context["boot_shaft"],
        context["closure_type"],
        context["mesh_upper_type"],
        context["toe_shape"],
        context["heel_height"],
        context["rear_heel_height"],
    ] == ["厚底", "蝴蝶结", "低帮", "浅口", "短筒", "系带", "网面", "方头", "高跟", "5cm"]
    assert context["product_name"] == "档案鞋款"
    assert context["original_sku"] == "ARCHIVE-STYLE"
    assert context["upper_material"] == "档案鞋面"
    assert context["lining_material"] == "档案内里"
    assert context["outsole_material"] == "档案大底"
    assert context["insole_material"] == "档案鞋垫"
    assert context["execution_standard"] == "档案标准"


def test_size_export_uses_archive_fallback_when_profile_is_missing():
    profiles = [
        {
            "id": 1,
            "product_code": "MATCH-34",
            "style_code": "MATCH",
            "size_barcode": "34",
        }
    ]
    source_items = [
        {"id": 10, "sku": "MATCH", "original_sku": "MATCH", "color": "黑色", "raw_payload": {}},
        {"id": 11, "sku": "MISSING", "original_sku": "MISSING", "color": "白色", "raw_payload": {}},
    ]

    fallback_profiles = _size_export_fallback_profiles(source_items, profiles)

    assert fallback_profiles == [
        {
            "id": "archive-11",
            "product_code": "MISSING",
            "style_code": "MISSING",
            "_archive_sku": "MISSING",
            "color_name": "白色",
            "size_barcode": "",
            "raw_payload": {},
        }
    ]


def test_size_export_does_not_add_fallback_for_profile_matched_archive_item():
    source_items = [
        {"id": 10, "sku": "MATCH", "original_sku": "MATCH", "color": "黑色", "raw_payload": {}},
    ]
    profiles = [
        {
            "id": 1,
            "product_code": "MATCH-34",
            "style_code": "MATCH",
            "size_barcode": "34",
        }
    ]

    assert _size_export_fallback_profiles(source_items, profiles) == []


def test_size_export_builds_one_product_code_per_size_group_item():
    profiles, source_codes = _size_export_profiles_from_size_groups(
        [
            {
                "id": 7,
                "sku": "SKU-001",
                "original_sku": "STYLE-001",
                "color": "黑色",
                "color_code": "01",
                "barcode_build_rule": "货号+颜色代码+尺码",
                "size_range": "女鞋尺码组",
                "raw_payload": {},
            },
        ],
        {
            "女鞋尺码组": [
                {"size_name": "34", "barcode": "220"},
                {"size_name": "35", "barcode": "225"},
            ],
        },
    )

    assert source_codes == {"SKU-001", "STYLE-001"}
    assert [profile["product_code"] for profile in profiles] == ["SKU-00101220", "SKU-00101225"]
    assert [profile["size_barcode"] for profile in profiles] == ["220", "225"]


def test_size_export_defaults_to_repeating_the_color_code_before_size():
    profiles, _ = _size_export_profiles_from_size_groups(
        [
            {
                "id": 8,
                "sku": "RCT63957D06",
                "original_sku": "RCT63957D06",
                "color": "咖色",
                "color_code": "06",
                "barcode_build_rule": None,
                "size_range": "女鞋尺码组",
                "raw_payload": {},
            },
        ],
        {"女鞋尺码组": [{"size_name": "34", "barcode": "220"}]},
    )

    assert profiles[0]["product_code"] == "RCT63957D0606220"


def test_size_export_product_name_uses_style_code_and_color_name():
    assert _size_export_product_name("RCT63957D06", "咖色", "RCT63957D0606220") == "RCT63957D06咖色"
