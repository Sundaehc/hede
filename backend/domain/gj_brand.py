from __future__ import annotations

import re

from domain.sources import CBANNER_HEJIN_BRAND

CBANNER_MENS_BRAND = "cbanner_mens"
CBANNER_WOMENS_BRAND = "cbanner_womens"
# Shared with the PostgreSQL backfills. Match the brand, not a factory named 赫锦.
CBANNER_HEJIN_NAME = re.compile(r"千百度[\s·/（(_—-]*赫锦")
YANDOU_BRAND = "yandou"
EBLAN_BRAND = "eblan"
EBLAN_WOMENS_SUPPLIER_BRAND = "eblan_womens"
SMILEY_BRAND = "smiley"
NI_BRAND = "ni"

_COMMON_BRANDS = {
    CBANNER_MENS_BRAND,
    CBANNER_WOMENS_BRAND,
    YANDOU_BRAND,
    EBLAN_BRAND,
    SMILEY_BRAND,
}

GJ_FINE_TABLE_BRANDS = {*_COMMON_BRANDS, CBANNER_HEJIN_BRAND}
SUPPLIER_BRANDS = {*_COMMON_BRANDS, NI_BRAND}


def _clean(value: object) -> str:
    return "" if value is None else str(value).strip()


def infer_gj_fine_table_brand(row: dict[str, object]) -> str | None:
    brand = _clean(row.get("brand"))
    brand_upper = brand.upper()
    supplier = _clean(row.get("primary_supplier"))

    if "TRUMPPIPE" in brand_upper or "烟斗" in brand:
        return YANDOU_BRAND
    if "EBLAN" in brand_upper or "伊伴" in brand:
        return EBLAN_BRAND
    if CBANNER_HEJIN_NAME.search(brand):
        return CBANNER_HEJIN_BRAND

    inferred_brand = infer_supplier_brand_from_name(supplier)
    return EBLAN_BRAND if inferred_brand == EBLAN_WOMENS_SUPPLIER_BRAND else inferred_brand


def infer_supplier_brand_from_name(name: object) -> str | None:
    supplier = _clean(name)
    supplier_upper = supplier.upper()
    if re.search(r"(^|[（(\s])NI($|[）)\s])", supplier_upper):
        return NI_BRAND
    if "SMILEY" in supplier_upper or "笑脸" in supplier:
        return SMILEY_BRAND
    if "TRUMPPIPE" in supplier_upper or "烟斗" in supplier:
        return YANDOU_BRAND
    if "EBLAN" in supplier_upper or "伊伴" in supplier:
        if any(marker in supplier for marker in ("女鞋", "女靴", "女士", "女款")):
            return EBLAN_WOMENS_SUPPLIER_BRAND
        return EBLAN_BRAND
    if "千百度品牌方" in supplier:
        return None
    if "千百度" not in supplier:
        return None
    if CBANNER_HEJIN_NAME.search(supplier):
        return CBANNER_HEJIN_BRAND
    if "女鞋" in supplier:
        return CBANNER_WOMENS_BRAND
    # Legacy mens suppliers often use just “（千百度）” or “（千百度福建）”.
    return CBANNER_MENS_BRAND


def normalize_gj_fine_table_brand(value: object) -> str | None:
    brand = _clean(value)
    return brand if brand in GJ_FINE_TABLE_BRANDS else None
