from __future__ import annotations

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    DateTime,
    Date,
    ForeignKey,
    Identity,
    Index,
    Integer,
    JSON,
    Numeric,
    Table,
    Text,
    UniqueConstraint,
    func,
    literal_column,
)

from domain.inventory_sources import (
    GENERAL_CUSTOMER_BRAND_TABLE_NAME,
    INVENTORY_ACCOUNT_SUBJECT_TABLE_NAME,
    INVENTORY_DETAIL_TABLE_NAME,
    INVENTORY_TABLE_NAME,
    JST_STOCK_TABLE_NAME,
    PURCHASE_ORDER_REQUIREMENT_TABLE_NAME,
    PURCHASE_PRINT_TEMPLATE_TABLE_NAME,
    SUPPLIER_TABLE_NAME,
    SUPPLIER_BRAND_TABLE_NAME,
    WAREHOUSE_BRAND_TABLE_NAME,
    WAREHOUSE_TABLE_NAME,
    GENERAL_CUSTOMER_SHOP_TABLE_NAME,
    GENERAL_CUSTOMER_SORT_PREFERENCE_TABLE_NAME,
    GENERAL_CUSTOMER_UNIT_TABLE_NAME,
)
from domain.fields import (
    FieldSpec,
    GENERAL_CUSTOMER_BRAND_FIELDS,
    INVENTORY_DETAIL_FIELDS,
    INVENTORY_ACCOUNT_SUBJECT_FIELDS,
    INVENTORY_FIELDS,
    JST_STOCK_FIELDS,
    SUPPLIER_FIELDS,
    WAREHOUSE_BRAND_FIELDS,
    WAREHOUSE_FIELDS,
    GENERAL_CUSTOMER_SHOP_FIELDS,
    GENERAL_CUSTOMER_UNIT_FIELDS,
)
from domain.schema import METADATA
from domain.inventory_numeric import INVENTORY_NUMBER_PRECISION, INVENTORY_NUMBER_SCALE
from domain.product_archive_identity_schema import PRODUCT_ARCHIVE_IDENTITY_TABLE


def _column_type(field: FieldSpec, *, numeric_precision: int = 10):
    if field.type_key == "numeric":
        return Numeric(numeric_precision, INVENTORY_NUMBER_SCALE)
    if field.type_key == "integer":
        return Integer()
    return Text()


def build_inventory_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        Column("source_workbook", Text, nullable=False, default=""),
        Column("source_sheet", Text, nullable=False, default=""),
        Column("source_row_number", Text, nullable=False, default=""),
        Column("raw_payload", JSON, nullable=False, default=dict),
    ]
    columns.extend(Column(field.name, _column_type(field, numeric_precision=INVENTORY_NUMBER_PRECISION)) for field in INVENTORY_FIELDS)
    columns.append(Column("date_value", Date, nullable=True))
    columns.append(Column("extra_fields", JSON, nullable=True))
    columns.append(Column("deleted_at", DateTime(timezone=True), nullable=True))
    columns.append(Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())))
    columns.append(Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())))
    table = Table(INVENTORY_TABLE_NAME, METADATA, *columns)
    Index("idx_inventory_records_date", table.c.date)
    Index("idx_inventory_records_supplier", table.c.supplier)
    Index("idx_inventory_records_warehouse", table.c.warehouse)
    Index("idx_inventory_records_document_type", table.c.document_type)
    Index("idx_inventory_records_warehouse_date", table.c.warehouse, table.c.date_value)
    return table


def build_inventory_detail_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        Column("document_id", BigInteger, ForeignKey(f"{INVENTORY_TABLE_NAME}.id", ondelete="CASCADE"), nullable=False),
        Column(
            "product_identity_id",
            BigInteger,
            ForeignKey(f"{PRODUCT_ARCHIVE_IDENTITY_TABLE.name}.id", ondelete="SET NULL", name="fk_inventory_details_product_identity"),
            nullable=True,
        ),
    ]
    columns.extend(Column(field.name, _column_type(field, numeric_precision=INVENTORY_NUMBER_PRECISION)) for field in INVENTORY_DETAIL_FIELDS)
    columns.append(Column("size_quantities", JSON, nullable=True))
    columns.append(Column("extra_fields", JSON, nullable=True))
    columns.append(Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())))
    columns.append(Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())))
    table = Table(INVENTORY_DETAIL_TABLE_NAME, METADATA, *columns)
    Index("idx_inventory_details_document_id", table.c.document_id)
    Index(
        "idx_inventory_details_document_page",
        table.c.document_id,
        table.c.id,
        postgresql_using="btree",
        postgresql_include=["quantity", "amount"],
    )
    Index("idx_inventory_details_product_code", table.c.product_code)
    Index("idx_inventory_details_product_identity", table.c.product_identity_id)
    Index(
        "idx_inventory_details_warehouse_stock",
        table.c.document_id,
        postgresql_include=["product_code", "product_name", "color_name", "color_spec", "quantity"],
    )
    Index(
        "idx_inventory_details_missing_amount_document", table.c.document_id,
        postgresql_where=(table.c.amount.is_(None) | (table.c.amount == 0)),
        sqlite_where=(table.c.amount.is_(None) | (table.c.amount == 0)),
    )
    Index(
        "idx_inventory_details_missing_price_document", table.c.document_id,
        postgresql_where=(table.c.unit_price.is_(None) | (table.c.unit_price == 0)),
        sqlite_where=(table.c.unit_price.is_(None) | (table.c.unit_price == 0)),
    )
    return table


def build_inventory_account_subject_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        *[
            Column(field.name, _column_type(field), nullable=field.name != "name")
            for field in INVENTORY_ACCOUNT_SUBJECT_FIELDS
        ],
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("name", name="uq_inventory_account_subjects_name"),
    ]
    table = Table(INVENTORY_ACCOUNT_SUBJECT_TABLE_NAME, METADATA, *columns)
    return table


def build_purchase_order_requirement_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        Column("brand", Text, nullable=False),
        Column("content", Text, nullable=False, default=""),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("brand", name="uq_purchase_order_requirement_brand"),
    ]
    table = Table(PURCHASE_ORDER_REQUIREMENT_TABLE_NAME, METADATA, *columns)
    return table


def build_purchase_print_template_table() -> Table:
    table = Table(
        PURCHASE_PRINT_TEMPLATE_TABLE_NAME,
        METADATA,
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        Column("user_id", BigInteger, nullable=False),
        Column("template_key", Text, nullable=False, server_default="shoe_box_label"),
        Column("template_name", Text, nullable=False, server_default="默认模板"),
        Column("is_default", Boolean, nullable=False, server_default="false"),
        Column("config", JSON, nullable=False),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc("minute", func.now())),
        Column(
            "updated_at",
            DateTime(timezone=True),
            server_default=func.date_trunc("minute", func.now()),
            onupdate=func.date_trunc("minute", func.now()),
        ),
        UniqueConstraint("user_id", "template_key", name="uq_purchase_print_templates_user_key"),
    )
    Index("idx_purchase_print_templates_user", table.c.user_id)
    Index(
        "uq_purchase_print_templates_shared_key",
        table.c.template_key,
        unique=True,
    )
    Index(
        "uq_purchase_print_templates_user_default",
        table.c.user_id,
        unique=True,
        postgresql_where=table.c.is_default.is_(True),
    )
    Index(
        "uq_purchase_print_templates_shared_default",
        table.c.is_default,
        unique=True,
        postgresql_where=table.c.is_default.is_(True),
    )
    return table


def build_supplier_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        *[
            Column(field.name, _column_type(field), nullable=field.name not in {"brand", "name"})
            for field in SUPPLIER_FIELDS
        ],
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("brand", "name", name="uq_supplier_brand_name"),
    ]
    table = Table(SUPPLIER_TABLE_NAME, METADATA, *columns)
    Index("idx_suppliers_brand", table.c.brand)
    Index("idx_suppliers_factory_code", table.c.factory_code)
    return table


def build_warehouse_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        *[
            Column(field.name, _column_type(field), nullable=field.name != "name")
            for field in WAREHOUSE_FIELDS
        ],
        Column("sort_order", Integer, nullable=False, server_default="0"),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("name", name="uq_warehouse_name"),
    ]
    table = Table(WAREHOUSE_TABLE_NAME, METADATA, *columns)
    Index("idx_warehouses_brand_sort", table.c.brand, table.c.sort_order)
    return table


def build_supplier_brand_table() -> Table:
    table = Table(
        SUPPLIER_BRAND_TABLE_NAME,
        METADATA,
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        Column("code", Text, nullable=False),
        Column("name", Text, nullable=False),
        Column("product_archive_enabled", Boolean, nullable=False, server_default="true"),
        Column("product_table_name", Text, nullable=True),
        Column("sort_order", Integer, nullable=False, server_default="0"),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("code", name="uq_supplier_brands_code"),
        UniqueConstraint("name", name="uq_supplier_brands_name"),
    )
    Index("idx_supplier_brands_sort", table.c.sort_order)
    return table


def build_warehouse_brand_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        *[
            Column(field.name, _column_type(field), nullable=field.name != "name")
            for field in WAREHOUSE_BRAND_FIELDS
        ],
        Column("sort_order", Integer, nullable=False, server_default="0"),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("name", name="uq_warehouse_brands_name"),
    ]
    table = Table(WAREHOUSE_BRAND_TABLE_NAME, METADATA, *columns)
    Index("idx_warehouse_brands_sort", table.c.sort_order)
    return table


def build_general_customer_brand_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        *[
            Column(field.name, _column_type(field), nullable=field.name != "name")
            for field in GENERAL_CUSTOMER_BRAND_FIELDS
        ],
        Column("sort_order", Integer, nullable=False, server_default="0"),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("name", name="uq_general_customer_brands_name"),
    ]
    table = Table(GENERAL_CUSTOMER_BRAND_TABLE_NAME, METADATA, *columns)
    Index("idx_general_customer_brands_sort", table.c.sort_order)
    return table


def build_general_customer_shop_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        *[
            Column(field.name, _column_type(field), nullable=field.name != "customer_name")
            for field in GENERAL_CUSTOMER_SHOP_FIELDS
        ],
        Column("is_active", Boolean, nullable=False, server_default="true"),
        Column("sort_order", Integer, nullable=False, server_default="0"),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("customer_name", "shop_name", name="uq_general_customer_shops_customer_shop"),
    ]
    table = Table(GENERAL_CUSTOMER_SHOP_TABLE_NAME, METADATA, *columns)
    Index("idx_general_customer_shops_customer_name", table.c.customer_name)
    Index("idx_general_customer_shops_shop_name", table.c.shop_name)
    Index("idx_general_customer_shops_customer_sort", table.c.customer_name, table.c.sort_order)
    return table


def build_general_customer_unit_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        Column("shop_id", BigInteger, ForeignKey(f"{GENERAL_CUSTOMER_SHOP_TABLE_NAME}.id", ondelete="CASCADE"), nullable=False),
        Column("unit_name", Text, nullable=False),
        Column("sort_order", Integer, nullable=False, server_default="0"),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint("shop_id", "unit_name", name="uq_general_customer_units_shop_unit"),
    ]
    table = Table(GENERAL_CUSTOMER_UNIT_TABLE_NAME, METADATA, *columns)
    Index("idx_general_customer_units_shop_id", table.c.shop_id)
    Index("idx_general_customer_units_unit_name", table.c.unit_name)
    Index("idx_general_customer_units_shop_sort", table.c.shop_id, table.c.sort_order)
    return table


def build_general_customer_sort_preference_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        Column("user_id", BigInteger, nullable=False),
        Column("scope", Text, nullable=False),
        Column("parent_id", BigInteger, nullable=False, server_default="0"),
        Column("item_id", BigInteger, nullable=False),
        Column("sort_order", Integer, nullable=False),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        Column("updated_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now()), onupdate=func.date_trunc('minute', func.now())),
        UniqueConstraint(
            "user_id",
            "scope",
            "parent_id",
            "item_id",
            name="uq_general_customer_sort_preferences_user_scope_parent_item",
        ),
    ]
    table = Table(GENERAL_CUSTOMER_SORT_PREFERENCE_TABLE_NAME, METADATA, *columns)
    Index(
        "idx_general_customer_sort_preferences_user_scope_parent_order",
        table.c.user_id,
        table.c.scope,
        table.c.parent_id,
        table.c.sort_order,
    )
    return table


INVENTORY_TABLE = build_inventory_table()
SUMMARY_SEARCH_WHITESPACE = " \t\r\n\v\f\u00a0\u3000"
POSTGRES_NORMALIZED_SUMMARY = func.translate(
    INVENTORY_TABLE.c.summary, literal_column(r"E' \t\r\n\013\f\u00a0\u3000'"), literal_column("''")
)
INVENTORY_DETAIL_TABLE = build_inventory_detail_table()
INVENTORY_ACCOUNT_SUBJECT_TABLE = build_inventory_account_subject_table()
PURCHASE_ORDER_REQUIREMENT_TABLE = build_purchase_order_requirement_table()
PURCHASE_PRINT_TEMPLATE_TABLE = build_purchase_print_template_table()
SUPPLIER_TABLE = build_supplier_table()
SUPPLIER_BRAND_TABLE = build_supplier_brand_table()
WAREHOUSE_TABLE = build_warehouse_table()
WAREHOUSE_BRAND_TABLE = build_warehouse_brand_table()
GENERAL_CUSTOMER_BRAND_TABLE = build_general_customer_brand_table()
GENERAL_CUSTOMER_SHOP_TABLE = build_general_customer_shop_table()
GENERAL_CUSTOMER_UNIT_TABLE = build_general_customer_unit_table()
GENERAL_CUSTOMER_SORT_PREFERENCE_TABLE = build_general_customer_sort_preference_table()


def build_jst_stock_table() -> Table:
    columns: list = [
        Column("id", BigInteger, Identity(always=False), primary_key=True),
        Column(JST_STOCK_FIELDS[0].name, _column_type(JST_STOCK_FIELDS[0]), nullable=False),
        Column("stock_date_value", Date, nullable=True),
        Column(JST_STOCK_FIELDS[1].name, _column_type(JST_STOCK_FIELDS[1]), nullable=False),
        Column(JST_STOCK_FIELDS[2].name, _column_type(JST_STOCK_FIELDS[2])),
        Column("created_at", DateTime(timezone=True), server_default=func.date_trunc('minute', func.now())),
        UniqueConstraint("stock_date", "product_code", name="uq_jst_stock_date_code"),
    ]
    table = Table(JST_STOCK_TABLE_NAME, METADATA, *columns)
    Index("idx_jst_stock_product_code", table.c.product_code)
    return table


JST_STOCK_TABLE = build_jst_stock_table()
