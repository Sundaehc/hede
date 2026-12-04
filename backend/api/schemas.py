from __future__ import annotations

from typing import Literal
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from domain.product_archive_features import has_product_market_price
from transform.rows import normalize_archive_price, normalize_market_price
from domain.ni_gendered_costs import NI_COST_FIELDS


BrandKey = Literal["cbanner_mens", "cbanner_womens", "yandou", "eblan"]
ProductArchiveBrandKey = str
MatchedBy = Literal["original_sku", "sku", "none"]


class ProductPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    image_path: str | None = None
    sku: str | None = None
    original_sku: str | None = None
    international_code: str | None = None
    remark: str | None = None
    product_name: str | None = None
    group_name: str | None = None
    category: str | None = None
    product_level: str | None = None
    cost: str | None = None
    female_cost: Decimal | None = None
    male_cost: Decimal | None = None
    cost_price: str | None = None
    market_price: Decimal | None = None
    factory_sku: str | None = None
    color: str | None = None
    season_category: str | None = None
    year: str | None = None
    upper_material: str | None = None
    lining_material: str | None = None
    outsole_material: str | None = None
    insole_material: str | None = None
    execution_standard: str | None = None
    heel_height: str | None = None
    rear_heel_height: str | None = None
    sole_style: str | None = None
    fashion_elements: str | None = None
    shoe_width: str | None = None
    shoe_length: str | None = None
    shaft_circumference: str | None = None
    shaft_height: str | None = None
    internal_height_increase: str | None = None
    internal_height_note: str | None = None
    upper_height: str | None = None
    opening_depth: str | None = None
    boot_shaft: str | None = None
    toe_shape: str | None = None
    closure_type: str | None = None
    mesh_upper_type: str | None = None
    shoe_box_spec: str | None = None
    shoe_box_type: str | None = None
    selling_points: str | None = None
    first_order_time: str | None = None
    size_range: str | None = None
    product_model: str | None = None
    supplier_name: str | None = None
    color_code: str | None = None
    barcode_build_rule: str | None = None
    launch_date: str | None = None

    @field_validator(*NI_COST_FIELDS, mode="before")
    @classmethod
    def validate_ni_cost(cls, value: object, info) -> Decimal | None:
        return normalize_archive_price(value, label=NI_COST_FIELDS[info.field_name][1], positive=True)

    @field_validator("market_price", mode="before")
    @classmethod
    def validate_market_price(cls, value: object) -> Decimal | None:
        return normalize_market_price(value)

    @model_validator(mode="after")
    def validate_not_completely_empty(self) -> ProductPayload:
        if any(
            value is not None and (not isinstance(value, str) or value.strip())
            for value in self.model_dump().values()
        ):
            return self
        raise ValueError("At least one payload field must be provided")


class ProductWriteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    brand: ProductArchiveBrandKey
    payload: ProductPayload

    @model_validator(mode="after")
    def validate_brand_prices(self) -> ProductWriteRequest:
        if self.payload.market_price is not None and not has_product_market_price(self.brand):
            raise ValueError("仅笑脸和 NI 品牌支持市场价")
        if self.payload.model_fields_set & NI_COST_FIELDS.keys():
            if self.brand != "ni":
                raise ValueError("仅 NI 品牌支持女码出货价和男码出货价")
            if self.payload.cost is not None:
                raise ValueError("请分别填写女码出货价和男码出货价")
        return self


class ImageLookupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    brand: ProductArchiveBrandKey
    original_sku: str | None = None
    sku: str | None = None

    @model_validator(mode="after")
    def validate_lookup_keys(self) -> ImageLookupRequest:
        if any(
            value is not None and (not isinstance(value, str) or value.strip())
            for value in (self.original_sku, self.sku)
        ):
            return self
        raise ValueError("Either original_sku or sku must be provided")


class ProductSelectionFilters(BaseModel):
    model_config = ConfigDict(extra="forbid")

    brand: ProductArchiveBrandKey
    query: str | None = None
    sku_prefix: str | None = None
    year: str | None = None
    season: str | None = None
    product_name: str | None = None
    supplier_name: str | None = None


class BatchDeleteItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    brand: ProductArchiveBrandKey
    id: int = Field(ge=1)


class BatchDeleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    brand: ProductArchiveBrandKey | None = None
    ids: list[int] = Field(default_factory=list)
    items: list[BatchDeleteItem] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_delete_targets(self) -> BatchDeleteRequest:
        if self.items or (self.brand and self.ids):
            return self
        raise ValueError("Either items or brand and ids must be provided")


class MatchSkuRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sku: str
