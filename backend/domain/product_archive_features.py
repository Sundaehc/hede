from __future__ import annotations

from domain.sources import CBANNER_HEJIN_BRAND


MARKET_PRICE_BRANDS = frozenset({"smiley", "ni"})


def has_product_market_price(brand: str | None) -> bool:
    return brand in MARKET_PRICE_BRANDS


WOMENS_PRODUCT_STYLE_BRANDS = frozenset({
    "cbanner_womens",
    CBANNER_HEJIN_BRAND,
})


def has_womens_product_style_fields(brand: str | None) -> bool:
    return brand in WOMENS_PRODUCT_STYLE_BRANDS
