from api.routes.fine_table import _merge_gj_product_row
from domain.sources import CBANNER_HEJIN_BRAND
from pipeline.import_pipeline import PROTECTED_SYNC_BRANDS, _brand_from_gj_row, _gj_row_to_product_row


def test_gj_batch_sync_keeps_managed_hejin_archive_out_of_mens_products():
    assert _brand_from_gj_row({"primary_supplier": "靓典（千百度赫锦）"}) is None
    assert _brand_from_gj_row({"fine_table_brand": CBANNER_HEJIN_BRAND, "primary_supplier": "靓典（千百度）"}) is None
    assert _brand_from_gj_row({"primary_supplier": "靓典（千百度）"}) == "cbanner_mens"


def test_gj_product_row_keeps_product_name_and_model_in_their_own_fields():
    product = _gj_row_to_product_row(
        {
            "goods_code": "6362022150800",
            "original_goods_code": "6976845091142",
            "product_name": "女休闲鞋",
            "extra_fields": {"产品型号": "一型半"},
            "raw_payload": {"产品型号": "一型半"},
        },
        brand_group="smiley",
        archive_row=None,
        image_path=None,
    )

    assert product is not None
    assert product["product_name"] == "女休闲鞋"
    assert product["product_model"] == "一型半"


def test_current_archive_values_override_gj_product_attributes():
    product = _gj_row_to_product_row(
        {
            "goods_code": "SKU-002",
            "original_goods_code": "STYLE-002",
            "product_name": "旧管家婆名称",
            "upper_material": "旧管家婆鞋面",
            "lining_material": "旧管家婆内里",
            "execution_standard": "旧管家婆标准",
            "extra_fields": {"custom": "旧管家婆"},
            "raw_payload": {"产品型号": "旧管家婆型号"},
        },
        brand_group="cbanner_mens",
        archive_row={
            "sku": "SKU-002",
            "original_sku": "STYLE-002",
            "product_name": "档案名称",
            "upper_material": "档案鞋面",
            "lining_material": "档案内里",
            "execution_standard": "档案标准",
            "product_model": "档案型号",
            "extra_fields": {"custom": "档案"},
            "raw_payload": {"source": "archive"},
        },
        image_path=None,
    )

    assert product is not None
    assert product["product_name"] == "档案名称"
    assert product["upper_material"] == "档案鞋面"
    assert product["lining_material"] == "档案内里"
    assert product["execution_standard"] == "档案标准"
    assert product["product_model"] == "档案型号"
    assert product["extra_fields"] == {"custom": "档案"}
    assert product["raw_payload"] == {"source": "archive"}


def test_fine_table_uses_archive_fields_when_gj_data_is_stale():
    product = _merge_gj_product_row(
        {
            "id": 2,
            "goods_code": "SKU-001",
            "product_name": "旧管家婆名称",
            "upper_material": "旧管家婆鞋面",
            "lining_material": "旧管家婆内里",
        },
        {
            "sku": "SKU-001",
            "product_name": "档案名称",
            "upper_material": "档案鞋面",
            "lining_material": "档案内里",
        },
        "cbanner_mens",
    )

    assert product["product_name"] == "档案名称"
    assert product["upper_material"] == "档案鞋面"
    assert product["lining_material"] == "档案内里"


def test_smiley_is_included_in_the_daily_product_archive_sync():
    assert "smiley" not in PROTECTED_SYNC_BRANDS
    assert "ni" in PROTECTED_SYNC_BRANDS


def test_daily_product_row_includes_all_cbanner_womens_style_fields():
    expected = {
        "toe_shape": "方头",
        "sole_style": "粗跟",
        "fashion_elements": "金属装饰",
        "rear_heel_height": "中跟(3-5cm)",
        "heel_height": "4cm",
        "upper_height": "低帮",
        "opening_depth": "浅口",
        "boot_shaft": "短筒",
        "closure_type": "套脚",
        "mesh_upper_type": "单网面",
    }

    product = _gj_row_to_product_row(
        {
            "goods_code": "WOMENS-STYLE-001",
            "original_goods_code": "WOMENS-STYLE-001",
        },
        brand_group="cbanner_womens",
        archive_row={**expected, "extra_fields": {}},
        image_path=None,
    )

    assert product is not None
    for field, value in expected.items():
        assert product[field] == value
