import pytest

from domain.gj_brand import infer_gj_fine_table_brand, infer_supplier_brand_from_name, normalize_gj_fine_table_brand
from domain.sources import CBANNER_HEJIN_BRAND


@pytest.mark.parametrize("name", [
    "靓典（千百度赫锦）", "千百度赫锦电商公司仓库", "千百度赫锦女鞋",
    "千百度-赫锦", "千百度 赫锦", "千百度（赫锦）",
])
def test_hejin_is_recognized_before_cbanner_gender_and_legacy_rules(name):
    assert infer_supplier_brand_from_name(name) == CBANNER_HEJIN_BRAND
    assert infer_gj_fine_table_brand({"primary_supplier": name}) == CBANNER_HEJIN_BRAND


@pytest.mark.parametrize(("name", "brand"), [
    ("供应商（千百度）", "cbanner_mens"),
    ("供应商（千百度福建）", "cbanner_mens"),
    ("千百度男鞋", "cbanner_mens"),
    ("千百度赫德达播样品仓", "cbanner_mens"),
    ("赫锦（千百度女鞋）", "cbanner_womens"),
    ("千百度-女鞋供应商", "cbanner_womens"),
    ("千百度品牌方", None),
    ("赫锦鞋业", None),
])
def test_cbanner_legacy_names_are_preserved(name, brand):
    assert infer_supplier_brand_from_name(name) == brand


def test_gj_hejin_brand_takes_priority_over_generic_supplier():
    assert infer_gj_fine_table_brand({
        "brand": "千百度赫锦", "primary_supplier": "供应商（千百度）",
    }) == CBANNER_HEJIN_BRAND
    assert normalize_gj_fine_table_brand(CBANNER_HEJIN_BRAND) == CBANNER_HEJIN_BRAND


def test_eblan_supplier_gender_does_not_change_product_brand():
    assert infer_supplier_brand_from_name("168（伊伴女鞋）") == "eblan_womens"
    assert infer_supplier_brand_from_name("EBLAN男鞋") == "eblan"
    assert infer_gj_fine_table_brand({"primary_supplier": "168（伊伴女鞋）"}) == "eblan"


def test_ni_supplier_names_are_classified_as_ni():
    assert infer_supplier_brand_from_name("NI") == "ni"
    assert infer_supplier_brand_from_name(" ni ") == "ni"
    assert infer_supplier_brand_from_name("福德（NI）") == "ni"


def test_unrelated_supplier_names_are_not_classified_as_ni():
    assert infer_supplier_brand_from_name("NINA供应商") is None
    assert infer_supplier_brand_from_name("NI供应商") is None
    assert infer_supplier_brand_from_name("NIKE华东供应商") is None
    assert infer_supplier_brand_from_name("耐克供应商") is None
