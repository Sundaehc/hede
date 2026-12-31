import pytest

from domain.product_defaults import (
    BARCODE_COLOR_SIZE_RULE, BARCODE_SIZE_RULE, SMILEY_DEFAULT_SIZE_RANGE, apply_product_defaults, smiley_color_code,
)


@pytest.mark.parametrize(("brand", "sku", "default"), [
    ("cbanner_mens", "M-1", BARCODE_COLOR_SIZE_RULE),
    ("cbanner_womens", "W-1", BARCODE_COLOR_SIZE_RULE),
    ("eblan", "ZT-E1410124-H07", BARCODE_COLOR_SIZE_RULE),
    ("smiley", "XL-1234", BARCODE_SIZE_RULE),
    ("ni", "NI-1", BARCODE_SIZE_RULE),
    ("eblan", "KT-1", BARCODE_SIZE_RULE),
])
def test_selected_barcode_rule_wins_except_during_import(brand, sku, default):
    selected = BARCODE_SIZE_RULE if default == BARCODE_COLOR_SIZE_RULE else BARCODE_COLOR_SIZE_RULE
    row = {"sku": sku, "barcode_build_rule": selected}
    assert apply_product_defaults(brand, row.copy())["barcode_build_rule"] == selected
    assert apply_product_defaults(brand, row.copy(), force_barcode_rule=True)["barcode_build_rule"] == default
    assert apply_product_defaults(brand, {"sku": sku, "barcode_build_rule": " "})["barcode_build_rule"] == default


def test_excel_import_overrides_kt_barcode_build_rule_with_fixed_rule():
    row = apply_product_defaults(
        "cbanner_mens",
        {"sku": "KT24Q3A030108", "barcode_build_rule": "货号+颜色代码+尺码"},
        force_barcode_rule=True,
    )

    assert row["barcode_build_rule"] == "货号+尺码"


def test_product_defaults_set_cbanner_womens_group_name_only_when_blank():
    row = apply_product_defaults("cbanner_womens", {"group_name": ""})

    assert row["group_name"] == "女鞋"


def test_smiley_defaults_missing_size_range_without_overwriting_existing_group():
    assert apply_product_defaults("smiley", {"sku": "XL1234001", "size_range": " "})["size_range"] == SMILEY_DEFAULT_SIZE_RANGE
    assert apply_product_defaults("smiley", {"sku": "XL1234001", "size_range": "笑脸男鞋38-44"})["size_range"] == "笑脸男鞋38-44"
    assert "size_range" not in apply_product_defaults("ni", {"sku": "NI1234001"})


def test_smiley_color_code_uses_product_sku_suffix():
    assert smiley_color_code("  XL2026AB12  ") == "AB12"
    assert smiley_color_code("6362022365400") == "5400"
    assert smiley_color_code("123") == "123"
    assert smiley_color_code(None) == ""


def test_smiley_defaults_replace_full_sku_color_code_but_preserve_manual_code():
    row = apply_product_defaults("smiley", {
        "sku": "6362022365400",
        "color_code": "6362022365400",
    })

    assert row["color_code"] == "5400"
    assert apply_product_defaults("smiley", {"sku": "6362022365400", "color_code": "0100"})["color_code"] == "0100"
    assert apply_product_defaults("cbanner_mens", {"sku": "6362022365400", "color_code": "01"})["color_code"] == "01"


def test_product_defaults_set_fixed_barcode_rules_for_product_brands():
    for brand in ("cbanner_mens", "cbanner_womens", "eblan"):
        row = apply_product_defaults(brand, {"sku": "A1001"})
        assert row["barcode_build_rule"] == "货号+颜色代码+尺码"

    for brand in ("smiley", "ni"):
        row = apply_product_defaults(brand, {"sku": "A1001"})
        assert row["barcode_build_rule"] == "货号+尺码"

    row = apply_product_defaults("cbanner_mens", {"sku": "KT-Q15036A2"})
    assert row["barcode_build_rule"] == "货号+尺码"
