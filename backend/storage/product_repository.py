from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Mapping
from decimal import Decimal
from typing import Callable

import orjson
from sqlalchemy import MetaData, Numeric, Table, and_, bindparam, case, cast, create_engine, delete, desc, func, insert, literal, or_, select, text, union_all, update

from domain.color_barcode_schema import COLOR_BARCODE_TABLE
from domain.excluded_skus import not_excluded_sku_condition
from domain.product_defaults import apply_product_defaults
from domain.product_archive_naming import manual_product_table_name
from domain.product_size_code import product_size_code_expression
from domain.size_group_schema import SIZE_GROUPS_TABLE, SIZE_GROUP_ITEMS_TABLE
from domain.inventory_schema import SUPPLIER_BRAND_TABLE
from domain.product_archive_identity_schema import PRODUCT_ARCHIVE_IDENTITY_TABLE, ensure_product_archive_identity_schema
from domain.schema import PRODUCT_ARCHIVE_TABLES, PRODUCT_TABLES, build_product_archive_table
from domain.product_tag_schema import ensure_product_tag_schema
from domain.vip_schema import JST_PRICE_TABLE


def _json_serializer(value: object) -> bytes:
    return orjson.dumps(value)


# PostgreSQL accepts this safely and it avoids repeatedly scanning the large
# historical price table during full product exports.
PRICE_LOOKUP_CHUNK_SIZE = 20000
IMPORT_MARK_CHUNK_SIZE = 2000
PRODUCT_DELETE_CHUNK_SIZE = 1000
PRODUCT_RECYCLE_BIN_RETENTION_DAYS = 10
PRODUCT_STYLE_DETAIL_COLUMNS = (
    "rear_heel_height",
    "sole_style",
    "fashion_elements",
    "opening_depth",
    "boot_shaft",
    "mesh_upper_type",
)
PRODUCT_COLOR_BARCODE_SOURCE_BRANDS = {
    "cbanner_mens": "cbanner_mens",
    "cbanner_womens": "cbanner_womens",
    "yandou": "cbanner_mens",
    "eblan": "cbanner_mens",
    "smiley": "smiley",
    "ni": "ni",
}
COMBINED_FOOTWEAR_PRICE_SOURCE_MARKER = "男女鞋合并物价"
PRODUCT_COLOR_CODE_AUTOMATCH_DISABLED_BRANDS = {"ns"}


def _normalize_code(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _sku_terms(value: str | None) -> list[str]:
    if not value:
        return []
    return [term.strip() for term in value.replace("\n", ",").split(",") if term.strip()]


def _sku_search_condition(table, value: str | None, *, prefix: bool = False):
    terms = _sku_terms(value)
    if not terms:
        return None
    wildcard = "{}%" if prefix else "%{}%"
    return or_(*(
        condition
        for term in terms
        for condition in (
            table.c.original_sku.ilike(wildcard.format(term)),
            table.c.sku.ilike(wildcard.format(term)),
        )
    ))


def _product_attribute_terms(value: str | None) -> list[str]:
    normalized = str(value or "").strip()
    if not normalized:
        return []
    if normalized.startswith("["):
        try:
            values = orjson.loads(normalized)
        except (ValueError, TypeError):
            values = None
        if isinstance(values, list):
            return list(dict.fromkeys(item.strip() for item in values if isinstance(item, str) and item.strip()))
    return [normalized]


def _product_attribute_conditions(table, *, year=None, season=None, product_name=None, supplier_name=None):
    conditions = []
    prefixes = []
    for normalized_year in _product_attribute_terms(year):
        prefixes.append(normalized_year)
        if normalized_year.isdigit() and len(normalized_year) == 4:
            prefixes.append(normalized_year[-2:])
        elif normalized_year.isdigit() and len(normalized_year) == 2:
            prefixes.append("20" + normalized_year)
    if prefixes:
        conditions.append(or_(*(table.c.year.icontains(prefix, autoescape=True) for prefix in dict.fromkeys(prefixes))))
    for field, value in (("season_category", season), ("product_name", product_name), ("supplier_name", supplier_name)):
        terms = _product_attribute_terms(value)
        if terms:
            column = table.c[field]
            conditions.append(or_(*(column.icontains(term, autoescape=True) for term in terms)))
    return conditions


def _product_list_conditions(table, query=None, sku_prefix=None, year=None, season=None, product_name=None, supplier_name=None):
    conditions = [
        table.c.deleted_at.is_(None),
        not_excluded_sku_condition(table.c.sku, table.c.original_sku),
    ]
    query_condition = _sku_search_condition(table, query)
    if query_condition is not None:
        conditions.append(query_condition)
    prefix_condition = _sku_search_condition(table, sku_prefix, prefix=True)
    if prefix_condition is not None:
        conditions.append(prefix_condition)
    conditions.extend(_product_attribute_conditions(table, year=year, season=season, product_name=product_name, supplier_name=supplier_name))
    return conditions


def _color_name_variants(value: object) -> set[str]:
    normalized = _normalize_code(value)
    if not normalized:
        return set()
    base_names = {normalized}
    without_brand_suffix = re.sub(r"\s*[（(]\s*笑脸\s*[）)]\s*$", "", normalized).strip()
    if without_brand_suffix:
        base_names.add(without_brand_suffix)
    variants: set[str] = set()
    for base_name in base_names:
        variants.add(base_name)
        if base_name.endswith("色") and len(base_name) > 1:
            variants.add(base_name[:-1])
        else:
            variants.add(f"{base_name}色")
    return variants


def _chunk_codes(codes: set[str]) -> list[list[str]]:
    ordered = sorted(codes)
    return [
        ordered[index:index + PRICE_LOOKUP_CHUNK_SIZE]
        for index in range(0, len(ordered), PRICE_LOOKUP_CHUNK_SIZE)
    ]


def _unique_color_codes(rows: list[Mapping[str, object]]) -> dict[str, str]:
    exact_codes_by_name: dict[str, set[str]] = defaultdict(set)
    codes_by_name: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        color_code = _normalize_code(row.get("color_barcode"))
        exact_color_name = _normalize_code(row.get("color_name"))
        if not color_code:
            continue
        if exact_color_name:
            exact_codes_by_name[exact_color_name].add(color_code)
        for color_name in _color_name_variants(row.get("color_name")):
            codes_by_name[color_name].add(color_code)

    resolved: dict[str, str] = {}
    for color_name, codes in codes_by_name.items():
        exact_codes = exact_codes_by_name.get(color_name)
        if exact_codes:
            if len(exact_codes) == 1:
                resolved[color_name] = next(iter(exact_codes))
            continue
        if len(codes) == 1:
            resolved[color_name] = next(iter(codes))
    return resolved


def _color_code_candidates(rows: list[Mapping[str, object]]) -> dict[str, set[str]]:
    candidates: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        color_code = _normalize_code(row.get("color_barcode"))
        if not color_code:
            continue
        for color_name in _color_name_variants(row.get("color_name")):
            candidates[color_name].add(color_code)
    return dict(candidates)


def _load_jst_product_costs(engine, codes: set[str]) -> dict[str, object]:
    return _load_jst_product_prices(engine, codes, value_column="preset_price")


def _load_jst_product_prices(
    engine,
    codes: set[str],
    *,
    value_column: str,
) -> dict[str, object]:
    if not codes:
        return {}

    price_column = getattr(JST_PRICE_TABLE.c, value_column)
    costs: dict[str, object] = {}
    with engine.connect() as connection:
        for chunk in _chunk_codes(codes):
            statement = (
                select(
                    JST_PRICE_TABLE.c.goods_code,
                    price_column.label("price_value"),
                )
                # PostgreSQL's DISTINCT ON keeps only the latest price per
                # goods code before rows are sent back to the application.
                .distinct(JST_PRICE_TABLE.c.goods_code)
                .where(JST_PRICE_TABLE.c.goods_code.in_(chunk))
                .where(JST_PRICE_TABLE.c.source_workbook.ilike(f"%{COMBINED_FOOTWEAR_PRICE_SOURCE_MARKER}%"))
                .where(price_column.isnot(None))
                .order_by(
                    JST_PRICE_TABLE.c.goods_code,
                    JST_PRICE_TABLE.c.source_date_value.desc().nulls_last(),
                    desc(JST_PRICE_TABLE.c.updated_at),
                    desc(JST_PRICE_TABLE.c.id),
                )
            )
            for row in connection.execute(statement).mappings():
                code = _normalize_code(row.get("goods_code"))
                if not code or code in costs:
                    continue
                costs[code] = row["price_value"]
    return costs


def _apply_cost_lookup(items: list[dict[str, object]], costs: dict[str, object]) -> None:
    for item in items:
        sku = _normalize_code(item.get("sku"))
        original_sku = _normalize_code(item.get("original_sku"))
        if sku in costs:
            item["cost"] = costs[sku]
        elif original_sku in costs:
            item["cost"] = costs[original_sku]


def apply_jst_product_costs(engine, items: list[dict[str, object]]) -> list[dict[str, object]]:
    """Apply latest combined-footwear preset price as the archive cost."""
    codes = {
        code
        for item in items
        for code in (_normalize_code(item.get("sku")), _normalize_code(item.get("original_sku")))
        if code
    }
    if not codes:
        return items

    _apply_cost_lookup(items, _load_jst_product_costs(engine, codes))
    return items


def _same_cost(left: object, right: object) -> bool:
    if left is None or right is None:
        return left is right
    try:
        return Decimal(str(left)) == Decimal(str(right))
    except (ArithmeticError, ValueError):
        return left == right


class ProductRepository:
    def __init__(self, database_url: str):
        self.engine = create_engine(
            database_url,
            future=True,
            json_serializer=_json_serializer,
        )
        self._color_code_cache: dict[str, dict[str, str]] = {}
        self._manual_product_tables: dict[str, Table] = {}

    @staticmethod
    def _manual_table_name(value: object) -> str | None:
        return manual_product_table_name(value)

    def _manual_brand(self, brand: str) -> dict[str, object] | None:
        statement = (
            select(SUPPLIER_BRAND_TABLE)
            .where(SUPPLIER_BRAND_TABLE.c.code == brand)
            .where(SUPPLIER_BRAND_TABLE.c.product_archive_enabled.is_(True))
        )
        with self.engine.connect() as connection:
            row = connection.execute(statement).mappings().first()
        return None if row is None else dict(row)

    def is_product_archive_brand(self, brand: str) -> bool:
        return brand in PRODUCT_ARCHIVE_TABLES or self._manual_brand(brand) is not None

    def get_product_archive_brand_name(self, brand: str) -> str | None:
        configured = self._manual_brand(brand)
        return str(configured["name"]) if configured else None

    @staticmethod
    def _apply_costs_for_brand(brand: str, items: list[dict[str, object]], engine) -> list[dict[str, object]]:
        if brand in PRODUCT_ARCHIVE_TABLES:
            return apply_jst_product_costs(engine, items)
        return items

    def _configured_archive_table_names(self) -> dict[str, str | None]:
        statement = (
            select(SUPPLIER_BRAND_TABLE.c.code, SUPPLIER_BRAND_TABLE.c.product_table_name)
            .where(SUPPLIER_BRAND_TABLE.c.product_archive_enabled.is_(True))
            .order_by(SUPPLIER_BRAND_TABLE.c.sort_order, SUPPLIER_BRAND_TABLE.c.id)
        )
        with self.engine.connect() as connection:
            return {str(code): name for code, name in connection.execute(statement)}

    def product_archive_brands(self) -> list[str]:
        return list(dict.fromkeys([*self._configured_archive_table_names(), *PRODUCT_ARCHIVE_TABLES]))

    def _product_tables_for_all_brands(self) -> dict[str, Table]:
        tables = {}
        for brand, table_name in self._configured_archive_table_names().items():
            static_table = PRODUCT_ARCHIVE_TABLES.get(brand)
            tables[brand] = static_table if static_table is not None else self._manual_archive_table(brand, table_name)
        for brand, table in PRODUCT_ARCHIVE_TABLES.items():
            tables.setdefault(brand, table)
        return tables

    def _table_for_brand(self, brand: str) -> Table:
        static_table = PRODUCT_ARCHIVE_TABLES.get(brand)
        if static_table is not None:
            return static_table
        configured = self._manual_brand(brand)
        return self._manual_archive_table(brand, configured.get("product_table_name") if configured else None)

    def _manual_archive_table(self, brand: str, name: object) -> Table:
        table_name = self._manual_table_name(name)
        if table_name is None:
            raise KeyError(f"Unknown product archive brand: {brand}")
        table = self._manual_product_tables.get(brand)
        if table is None or table.name != table_name:
            table = build_product_archive_table(table_name, metadata=MetaData())
            self._manual_product_tables[brand] = table
        return table

    def ensure_manual_product_archive(
        self,
        brand: Mapping[str, object],
        *,
        install_identity_schema: bool = True,
    ) -> None:
        code = str(brand.get("code") or "").strip()
        if not code or code in PRODUCT_ARCHIVE_TABLES:
            return
        table = self._table_for_brand(code)
        with self.engine.begin() as connection:
            table.create(connection, checkfirst=True)
            connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS international_code TEXT"))
            connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS remark TEXT"))
            connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS cost_price NUMERIC(10, 2)"))
            connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS category TEXT"))
            connection.execute(text(
                f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS "
                "cost_manual_override BOOLEAN NOT NULL DEFAULT FALSE"
            ))
            for column_name in PRODUCT_STYLE_DETAIL_COLUMNS:
                connection.execute(text(
                    f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS {column_name} TEXT"
                ))
            connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS last_imported_at TIMESTAMPTZ"))
            connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ"))
            connection.execute(text(f"CREATE INDEX IF NOT EXISTS idx_{table.name}_last_imported_at ON {table.name} (last_imported_at)"))
            connection.execute(text(f"CREATE INDEX IF NOT EXISTS idx_{table.name}_deleted_at ON {table.name} (deleted_at)"))
            if install_identity_schema:
                ensure_product_archive_identity_schema(
                    connection,
                    table_specs=((table.name, code),),
                )

    def ensure_manual_product_archives(self, *, install_identity_schema: bool = True) -> None:
        for brand in self._list_manual_archive_brand_records():
            self.ensure_manual_product_archive(
                brand,
                install_identity_schema=install_identity_schema,
            )

    def _list_manual_archive_brand_records(self) -> list[dict[str, object]]:
        statement = (
            select(SUPPLIER_BRAND_TABLE)
            .where(SUPPLIER_BRAND_TABLE.c.product_archive_enabled.is_(True))
            .where(SUPPLIER_BRAND_TABLE.c.product_table_name.isnot(None))
        )
        with self.engine.connect() as connection:
            return [dict(row) for row in connection.execute(statement).mappings()]

    def create_tables(self) -> None:
        """Apply lightweight, backwards-compatible product archive schema additions."""
        with self.engine.begin() as connection:
            ensure_product_tag_schema(connection)
            for table in PRODUCT_ARCHIVE_TABLES.values():
                table.create(connection, checkfirst=True)
                connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS international_code TEXT"))
                connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS remark TEXT"))
                connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS cost_price NUMERIC(10, 2)"))
                if "market_price" in table.c:
                    connection.execute(text(f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS market_price NUMERIC(10, 2)"))
                connection.execute(text(
                    f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS category TEXT"
                ))
                connection.execute(text(
                    f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS "
                    "cost_manual_override BOOLEAN NOT NULL DEFAULT FALSE"
                ))
                for column_name in PRODUCT_STYLE_DETAIL_COLUMNS:
                    connection.execute(text(
                        f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS {column_name} TEXT"
                    ))
                connection.execute(text(
                    f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS last_imported_at TIMESTAMPTZ"
                ))
                connection.execute(text(
                    f"CREATE INDEX IF NOT EXISTS idx_{table.name}_last_imported_at "
                    f"ON {table.name} (last_imported_at)"
                ))
                connection.execute(text(
                    f"ALTER TABLE {table.name} ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ"
                ))
                connection.execute(text(
                    f"CREATE INDEX IF NOT EXISTS idx_{table.name}_deleted_at "
                    f"ON {table.name} (deleted_at)"
                ))
        # Create every manual archive first, then install the shared identity
        # functions and triggers at most once during repository startup.
        self.ensure_manual_product_archives(install_identity_schema=False)
        with self.engine.begin() as connection:
            missing_identity_trigger = False
            if connection.dialect.name == "postgresql":
                expected_tables = (
                    *(table.name for table in PRODUCT_ARCHIVE_TABLES.values()),
                    *(table.name for table in self._manual_product_tables.values()),
                )
                installed_tables = set(connection.execute(text("""
                    SELECT relation.relname
                    FROM pg_trigger AS trigger
                    JOIN pg_class AS relation ON relation.oid = trigger.tgrelid
                    WHERE trigger.tgname = 'trg_hede_product_identity_sync'
                      AND NOT trigger.tgisinternal
                """)).scalars())
                missing_identity_trigger = any(
                    table_name not in installed_tables
                    for table_name in expected_tables
                )
            if missing_identity_trigger:
                ensure_product_archive_identity_schema(connection)

    def sync_costs_from_latest_combined_footwear_price(
        self,
        *,
        brands: set[str] | None = None,
    ) -> dict[str, object]:
        """Persist latest combined-footwear preset prices into product archives."""
        rows_by_brand: dict[str, list[dict[str, object]]] = {}
        codes: set[str] = set()
        with self.engine.connect() as connection:
            for brand, table in PRODUCT_ARCHIVE_TABLES.items():
                if brands is not None and brand not in brands:
                    continue
                rows = [
                    dict(row)
                    for row in connection.execute(
                        select(
                            table.c.id,
                            table.c.sku,
                            table.c.original_sku,
                            table.c.cost,
                            table.c.cost_manual_override,
                        )
                    ).mappings()
                ]
                rows_by_brand[brand] = rows
                for row in rows:
                    for code in (_normalize_code(row.get("sku")), _normalize_code(row.get("original_sku"))):
                        if code:
                            codes.add(code)

        source_costs = _load_jst_product_costs(self.engine, codes)
        summary: dict[str, dict[str, int]] = {}
        with self.engine.begin() as connection:
            for brand, rows in rows_by_brand.items():
                updates: list[dict[str, object]] = []
                matched = 0
                for row in rows:
                    sku = _normalize_code(row.get("sku"))
                    original_sku = _normalize_code(row.get("original_sku"))
                    cost = source_costs.get(sku)
                    if cost is None:
                        cost = source_costs.get(original_sku)
                    if cost is None:
                        continue
                    matched += 1
                    if row.get("cost_manual_override"):
                        continue
                    if not _same_cost(row.get("cost"), cost):
                        updates.append({"product_id": row["id"], "new_cost": cost})

                if updates:
                    connection.execute(
                        update(PRODUCT_ARCHIVE_TABLES[brand])
                        .where(PRODUCT_ARCHIVE_TABLES[brand].c.id == bindparam("product_id"))
                        .where(PRODUCT_ARCHIVE_TABLES[brand].c.cost_manual_override.is_(False))
                        .values(cost=bindparam("new_cost")),
                        updates,
                    )
                summary[brand] = {
                    "matched": matched,
                    "updated": len(updates),
                }

        return {
            "source": f"{COMBINED_FOOTWEAR_PRICE_SOURCE_MARKER}（预设售价）",
            "updated": sum(item["updated"] for item in summary.values()),
            "brands": summary,
        }

    def _color_codes_for_brand(self, brand: str) -> dict[str, str]:
        if brand in PRODUCT_COLOR_CODE_AUTOMATCH_DISABLED_BRANDS:
            return {}
        source_brand = PRODUCT_COLOR_BARCODE_SOURCE_BRANDS.get(brand)
        if source_brand is None:
            return {}
        cached = self._color_code_cache.get(source_brand)
        if cached is not None:
            return cached
        with self.engine.connect() as connection:
            rows = list(connection.execute(
                select(
                    COLOR_BARCODE_TABLE.c.color_name,
                    COLOR_BARCODE_TABLE.c.color_barcode,
                ).where(COLOR_BARCODE_TABLE.c.brand == source_brand)
            ).mappings())
        codes = _unique_color_codes(rows)
        self._color_code_cache[source_brand] = codes
        return codes

    def clear_color_code_cache(self) -> None:
        self._color_code_cache.clear()

    def sync_color_mapping_to_products(
        self,
        *,
        source_brand: str,
        color_name: str | None,
        color_code: str | None,
        previous_color_name: str | None = None,
        previous_color_code: str | None = None,
        remove: bool = False,
        sync_color_name: bool = False,
        connection=None,
    ) -> dict[str, object]:
        desired_name = _normalize_code(color_name)
        desired_code = _normalize_code(color_code)
        match_name = _normalize_code(previous_color_name if previous_color_name is not None else color_name)
        match_code = _normalize_code(previous_color_code if previous_color_code is not None else color_code)
        affected_names = _color_name_variants(match_name) | _color_name_variants(desired_name)
        target_brands = [
            brand
            for brand, mapped_source_brand in PRODUCT_COLOR_BARCODE_SOURCE_BRANDS.items()
            if mapped_source_brand == source_brand and brand not in PRODUCT_COLOR_CODE_AUTOMATCH_DISABLED_BRANDS
        ]
        if (
            source_brand not in PRODUCT_COLOR_BARCODE_SOURCE_BRANDS
            and source_brand not in PRODUCT_COLOR_CODE_AUTOMATCH_DISABLED_BRANDS
            and self.is_product_archive_brand(source_brand)
        ):
            target_brands.append(source_brand)

        def apply(active_connection) -> dict[str, object]:
            mapping_rows = [
                dict(row)
                for row in active_connection.execute(
                    select(
                        COLOR_BARCODE_TABLE.c.color_name,
                        COLOR_BARCODE_TABLE.c.color_barcode,
                    ).where(COLOR_BARCODE_TABLE.c.brand == source_brand)
                ).mappings()
            ]
            resolved_codes = _unique_color_codes(mapping_rows)
            previous_mapping_rows = list(mapping_rows)
            if previous_color_name is not None or previous_color_code is not None:
                previous_mapping_rows.append({
                    "color_name": match_name,
                    "color_barcode": match_code,
                })
            previous_resolved_codes = _unique_color_codes(previous_mapping_rows)
            updated_by_brand: dict[str, int] = {}
            ambiguous_by_brand: dict[str, int] = {}
            for brand in dict.fromkeys(target_brands):
                table = self._table_for_brand(brand)
                if not affected_names and not match_code:
                    updated_by_brand[brand] = 0
                    ambiguous_by_brand[brand] = 0
                    continue
                conditions = [table.c.color.in_(affected_names)] if affected_names else []
                if match_code:
                    conditions.append(table.c.color_code == match_code)
                rows = active_connection.execute(
                    select(table.c.id, table.c.color, table.c.color_code).where(or_(*conditions))
                ).mappings()
                updates: list[dict[str, object]] = []
                ambiguous = 0
                for row in rows:
                    current_name = _normalize_code(row.get("color"))
                    current_code = _normalize_code(row.get("color_code"))
                    if brand == "smiley" and current_code and current_code != match_code:
                        continue
                    linked_to_previous = bool(
                        match_code
                        and (
                            current_code == match_code
                            or (
                                current_name == match_name
                                and previous_resolved_codes.get(current_name) == match_code
                            )
                            or (
                                not current_code
                                and previous_resolved_codes.get(current_name) == match_code
                            )
                        )
                    )

                    next_name = current_name
                    next_code = current_code
                    if remove:
                        if not linked_to_previous:
                            continue
                        next_code = ""
                    elif previous_color_name is not None or previous_color_code is not None:
                        if linked_to_previous:
                            if sync_color_name and desired_name:
                                next_name = desired_name
                            next_code = desired_code
                        else:
                            resolved_code = resolved_codes.get(current_name)
                            if resolved_code is None:
                                ambiguous += 1
                                continue
                            next_code = resolved_code
                    else:
                        resolved_code = resolved_codes.get(current_name)
                        if resolved_code is None:
                            ambiguous += 1
                            continue
                        next_code = resolved_code

                    if next_name == current_name and next_code == current_code:
                        continue
                    updates.append({
                        "product_id": row["id"],
                        "new_color": next_name,
                        "new_color_code": next_code or None,
                    })

                if updates:
                    active_connection.execute(
                        update(table)
                        .where(table.c.id == bindparam("product_id"))
                        .values(
                            color=bindparam("new_color"),
                            color_code=bindparam("new_color_code"),
                            updated_at=func.date_trunc("minute", func.now()),
                        ),
                        updates,
                    )
                updated_by_brand[brand] = len(updates)
                ambiguous_by_brand[brand] = ambiguous
            return {
                "updated": sum(updated_by_brand.values()),
                "brands": updated_by_brand,
                "ambiguous": sum(ambiguous_by_brand.values()),
                "ambiguous_brands": ambiguous_by_brand,
            }

        if connection is not None:
            result = apply(connection)
        else:
            with self.engine.begin() as active_connection:
                result = apply(active_connection)
        self.clear_color_code_cache()
        return result

    def sync_all_color_mappings_to_products(self) -> dict[str, object]:
        summary: dict[str, dict[str, object]] = {}
        total_updated = 0
        total_ambiguous = 0
        with self.engine.begin() as connection:
            rows = [
                dict(row)
                for row in connection.execute(
                    select(
                        COLOR_BARCODE_TABLE.c.brand,
                        COLOR_BARCODE_TABLE.c.color_name,
                        COLOR_BARCODE_TABLE.c.color_barcode,
                    ).order_by(COLOR_BARCODE_TABLE.c.brand, COLOR_BARCODE_TABLE.c.id)
                ).mappings()
            ]
            rows_by_source_brand: dict[str, list[dict[str, object]]] = defaultdict(list)
            for row in rows:
                rows_by_source_brand[_normalize_code(row.get("brand"))].append(row)

            for source_brand, mapping_rows in rows_by_source_brand.items():
                resolved_codes = _unique_color_codes(mapping_rows)
                candidates = _color_code_candidates(mapping_rows)
                updated_by_brand: dict[str, int] = {}
                ambiguous_by_brand: dict[str, int] = {}
                target_brands = [
                    brand
                    for brand, mapped_source_brand in PRODUCT_COLOR_BARCODE_SOURCE_BRANDS.items()
                    if mapped_source_brand == source_brand and brand not in PRODUCT_COLOR_CODE_AUTOMATCH_DISABLED_BRANDS
                ]
                if (
                    source_brand not in PRODUCT_COLOR_BARCODE_SOURCE_BRANDS
                    and source_brand not in PRODUCT_COLOR_CODE_AUTOMATCH_DISABLED_BRANDS
                    and self.is_product_archive_brand(source_brand)
                ):
                    target_brands.append(source_brand)

                for brand in dict.fromkeys(target_brands):
                    table = self._table_for_brand(brand)
                    product_rows = connection.execute(
                        select(table.c.id, table.c.color, table.c.color_code)
                        .where(table.c.color.is_not(None))
                        .where(table.c.color != "")
                    ).mappings()
                    updates: list[dict[str, object]] = []
                    ambiguous = 0
                    for product_row in product_rows:
                        if brand == "smiley" and _normalize_code(product_row.get("color_code")):
                            continue
                        product_color = _normalize_code(product_row.get("color"))
                        desired_product_code = resolved_codes.get(product_color)
                        if desired_product_code is None:
                            if product_color in candidates:
                                ambiguous += 1
                            continue
                        if _normalize_code(product_row.get("color_code")) == desired_product_code:
                            continue
                        updates.append({
                            "product_id": product_row["id"],
                            "new_color_code": desired_product_code,
                        })
                    if updates:
                        connection.execute(
                            update(table)
                            .where(table.c.id == bindparam("product_id"))
                            .values(
                                color_code=bindparam("new_color_code"),
                                updated_at=func.date_trunc("minute", func.now()),
                            ),
                            updates,
                        )
                    updated_by_brand[brand] = len(updates)
                    ambiguous_by_brand[brand] = ambiguous

                source_updated = sum(updated_by_brand.values())
                source_ambiguous = sum(ambiguous_by_brand.values())
                summary[source_brand] = {
                    "mappings": len(mapping_rows),
                    "updated": source_updated,
                    "ambiguous": source_ambiguous,
                    "brands": updated_by_brand,
                    "ambiguous_brands": ambiguous_by_brand,
                }
                total_updated += source_updated
                total_ambiguous += source_ambiguous
        self.clear_color_code_cache()
        return {
            "updated": total_updated,
            "ambiguous": total_ambiguous,
            "brands": summary,
        }

    def backfill_missing_color_codes(self) -> dict[str, int]:
        updated_by_brand: dict[str, int] = {}
        with self.engine.begin() as connection:
            color_codes_by_source = {
                source_brand: _unique_color_codes(list(connection.execute(
                    select(
                        COLOR_BARCODE_TABLE.c.color_name,
                        COLOR_BARCODE_TABLE.c.color_barcode,
                    ).where(COLOR_BARCODE_TABLE.c.brand == source_brand)
                ).mappings()))
                for source_brand in set(PRODUCT_COLOR_BARCODE_SOURCE_BRANDS.values())
            }
            self._color_code_cache.update(color_codes_by_source)

            for brand, table in PRODUCT_TABLES.items():
                if brand in PRODUCT_COLOR_CODE_AUTOMATCH_DISABLED_BRANDS:
                    continue
                color_codes = color_codes_by_source[PRODUCT_COLOR_BARCODE_SOURCE_BRANDS[brand]]
                rows = connection.execute(
                    select(table.c.id, table.c.color)
                    .where(table.c.color.is_not(None))
                    .where(table.c.color != "")
                    .where(or_(table.c.color_code.is_(None), table.c.color_code == ""))
                ).mappings()
                updates = [
                    {"product_id": row["id"], "new_color_code": color_codes[color_name]}
                    for row in rows
                    if (color_name := _normalize_code(row.get("color"))) in color_codes
                ]
                if updates:
                    connection.execute(
                        update(table)
                        .where(table.c.id == bindparam("product_id"))
                        .values(color_code=bindparam("new_color_code")),
                        updates,
                    )
                updated_by_brand[brand] = len(updates)
        return updated_by_brand

    def list_products(
        self,
        brand: str,
        query: str | None,
        page: int,
        page_size: int,
        year: str | None = None,
        sku_prefix: str | None = None,
        season: str | None = None,
        product_name: str | None = None,
        supplier_name: str | None = None,
    ) -> dict[str, object]:
        table = self._table_for_brand(brand)
        count_statement = select(func.count()).select_from(table)
        items_statement = select(table)

        conditions = _product_list_conditions(table, query, sku_prefix, year, season, product_name, supplier_name)
        if conditions:
            criterion = conditions[0] if len(conditions) == 1 else and_(*conditions)
            count_statement = count_statement.where(criterion)
            items_statement = items_statement.where(criterion)

        items_statement = items_statement.order_by(desc(table.c.id)).offset((page - 1) * page_size).limit(page_size)

        with self.engine.connect() as connection:
            total = connection.execute(count_statement).scalar_one()
            items = [dict(row) for row in connection.execute(items_statement).mappings()]

        return {
            "items": items,
            "total": total,
            "page": page,
            "page_size": page_size,
        }

    def list_all_products(
        self,
        query: str | None,
        page: int,
        page_size: int,
        sku_prefix: str | None = None,
        year: str | None = None,
        season: str | None = None,
        product_name: str | None = None,
        supplier_name: str | None = None,
    ) -> dict[str, object]:
        subqueries = []
        counts = []
        for brand_key, table in self._product_tables_for_all_brands().items():
            sq = select(
                table.c.id,
                literal(brand_key).label("brand"),
                *([c for c in table.columns if c.key not in ("id", "market_price")]),
                (table.c.market_price if "market_price" in table.c else cast(literal(None), Numeric(10, 2))).label("market_price"),
            )
            conditions = _product_list_conditions(table, query, sku_prefix, year, season, product_name, supplier_name)
            counts.append(select(func.count()).select_from(table).where(*conditions).scalar_subquery())
            sq = sq.where(*conditions)
            if self.engine.dialect.name == "postgresql" and page == 1 and page_size > 0:
                # Each brand can contribute at most one page to the initial combined result.
                sq = sq.order_by(table.c.id.desc()).limit(page_size)
            subqueries.append(sq)

        combined = union_all(*subqueries).subquery()

        count_statement = select(sum(counts))
        items_statement = (
            select(combined)
            .order_by(combined.c.id.desc(), combined.c.brand)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )

        with self.engine.connect() as connection:
            total = connection.execute(count_statement).scalar_one()
            items = [dict(row) for row in connection.execute(items_statement).mappings()]

        return {
            "items": items,
            "total": total,
            "page": page,
            "page_size": page_size,
        }

    def _product_barcodes_statement(self, *, brand: str, query: str):
        brands = self.product_archive_brands() if brand == "all" else [brand]
        statements = []
        for brand_key in brands:
            table = self._table_for_brand(brand_key)
            statements.append(select(
                literal(brand_key).label("brand"), table.c.id,
                table.c.sku, table.c.original_sku, table.c.product_name,
                table.c.color, table.c.color_code, table.c.size_range, table.c.barcode_build_rule,
            ).where(*_product_list_conditions(table, query=query)))
        if not statements:
            return None
        products = union_all(*statements).subquery("barcode_products")
        groups = SIZE_GROUPS_TABLE
        sizes = SIZE_GROUP_ITEMS_TABLE
        source = products.outerjoin(groups, groups.c.name == products.c.size_range).outerjoin(
            sizes, sizes.c.size_group_id == groups.c.id,
        )
        goods = func.coalesce(func.nullif(func.trim(products.c.sku), ""), func.trim(products.c.original_sku))
        rule = func.trim(func.coalesce(products.c.barcode_build_rule, ""))
        color = func.trim(func.coalesce(products.c.color_code, ""))
        issue = case(
            (func.coalesce(goods, "") == "", "缺少货号"),
            (rule.not_in(("货号+尺码", "货号+颜色代码+尺码")), "请维护条码构成逻辑"),
            ((rule == "货号+颜色代码+尺码") & (color == ""), "请维护颜色代码"),
            (sizes.c.id.is_(None), "请维护尺码组及尺码条码"),
            (func.trim(func.coalesce(sizes.c.barcode, "")) == "", "请维护尺码条码"),
            else_="",
        )
        barcode = case((issue == "", product_size_code_expression(
            goods, products.c.color_code, sizes.c.barcode, products.c.barcode_build_rule,
        )), else_=None).label("barcode")
        return select(
            products, sizes.c.size_name, sizes.c.barcode.label("size_barcode"), barcode, issue.label("issue"),
        ).select_from(source).order_by(
            products.c.brand, products.c.sku, products.c.id,
            sizes.c.sort_order, sizes.c.id,
        )

    def list_product_barcodes(self, *, brand: str, query: str, page: int, page_size: int) -> dict[str, object]:
        statement = self._product_barcodes_statement(brand=brand, query=query)
        if statement is None:
            return {"items": [], "total": 0, "page": page, "page_size": page_size}
        with self.engine.connect() as connection:
            total = connection.scalar(select(func.count()).select_from(statement.order_by(None).subquery()))
            items = [dict(row) for row in connection.execute(
                statement.offset((page - 1) * page_size).limit(page_size),
            ).mappings()]
        return {"items": items, "total": total, "page": page, "page_size": page_size}

    def iter_product_barcodes(self, *, brand: str, query: str):
        statement = self._product_barcodes_statement(brand=brand, query=query)
        if statement is None:
            return
        with self.engine.connect() as connection:
            with connection.execute(statement.execution_options(yield_per=1000)) as result:
                for row in result.mappings():
                    yield dict(row)

    def list_product_search_options(self, brand: str) -> dict[str, list[str]]:
        fields = {"years": "year", "seasons": "season_category", "product_names": "product_name", "supplier_names": "supplier_name"}
        options = {key: [] for key in fields}
        tables = list(self._product_tables_for_all_brands().values()) if brand == "all" else [self._table_for_brand(brand)]
        if self.engine.dialect.name == "postgresql":
            # Aggregate all four options in one scan per brand before merging brands.
            aggregates = []
            for table in tables:
                values = {key: func.trim(table.c[field]) for key, field in fields.items()}
                aggregates.append(select(*(
                    func.array_agg(value.distinct()).filter(value != "").label(key)
                    for key, value in values.items()
                )).where(*_product_list_conditions(table)))
            per_brand = union_all(*aggregates).cte("archive_options_by_brand")
            statements = [
                select(literal(key).label("field"), func.unnest(per_brand.c[key]).label("value"))
                for key in fields
            ]
        else:
            statements = []
            for table in tables:
                for key, field in fields.items():
                    value = func.trim(table.c[field])
                    statements.append(
                        select(literal(key).label("field"), value.label("value"))
                        .where(*_product_list_conditions(table), value.is_not(None), value != "")
                        .distinct()
                    )
        combined = union_all(*statements).subquery()
        statement = select(combined.c.field, combined.c.value).distinct().order_by(combined.c.field, combined.c.value)
        with self.engine.connect() as connection:
            for row in connection.execute(statement).mappings():
                options[row["field"]].append(row["value"])
        return options

    def iter_quality_archive_groups(self):
        """Count active archive rows by brand and original SKU for report coverage."""
        tables = [(brand, self._table_for_brand(brand)) for brand in self.product_archive_brands()]
        with self.engine.connect() as connection:
            for brand, table in tables:
                statement = (
                    select(table.c.original_sku, func.count())
                    .where(*_product_list_conditions(table))
                    .group_by(table.c.original_sku)
                )
                for original, count in connection.execute(statement):
                    yield brand, original, count

    def list_product_targets(
        self,
        *,
        brand: str,
        query: str | None = None,
        sku_prefix: str | None = None,
        year: str | None = None,
        season: str | None = None,
        product_name: str | None = None,
        supplier_name: str | None = None,
    ) -> list[dict[str, object]]:
        brands = self.product_archive_brands() if brand == "all" else [brand]
        statements = []
        for brand_key in brands:
            table = self._table_for_brand(brand_key)
            statements.append(
                select(literal(brand_key).label("brand"), table.c.id)
                .where(*_product_list_conditions(table, query, sku_prefix, year, season, product_name, supplier_name))
            )
        if not statements:
            return []
        statement = union_all(*statements) if len(statements) > 1 else statements[0]
        with self.engine.connect() as connection:
            return [dict(row) for row in connection.execute(statement).mappings()]

    def get_product(
        self, brand: str, product_id: int, *, connection=None, for_update: bool = False,
        include_deleted: bool = False,
    ) -> dict[str, object] | None:
        table = self._table_for_brand(brand)
        statement = select(table).where(
            table.c.id == product_id, not_excluded_sku_condition(table.c.sku, table.c.original_sku),
        )
        if not include_deleted:
            statement = statement.where(table.c.deleted_at.is_(None))
        if for_update:
            statement = statement.with_for_update()
        if connection is not None:
            row = connection.execute(statement).mappings().first()
        else:
            with self.engine.connect() as active_connection:
                row = active_connection.execute(statement).mappings().first()
        if row is None:
            return None
        item = dict(row)
        return item

    def get_products_by_ids(self, brand: str, ids: list[int]) -> list[dict[str, object]]:
        if not ids:
            return []
        table = self._table_for_brand(brand)
        ordered_ids = sorted(set(ids), reverse=True)
        items = []
        with self.engine.connect() as connection:
            for offset in range(0, len(ordered_ids), PRODUCT_DELETE_CHUNK_SIZE):
                statement = (
                    select(table)
                    .where(table.c.id.in_(ordered_ids[offset:offset + PRODUCT_DELETE_CHUNK_SIZE]))
                    .where(table.c.deleted_at.is_(None))
                    .where(not_excluded_sku_condition(table.c.sku, table.c.original_sku))
                    .order_by(desc(table.c.id))
                )
                items.extend(dict(row) for row in connection.execute(statement).mappings())
        return items

    def mark_products_imported(self, brand: str, product_ids: list[int], *, connection=None) -> None:
        ids = sorted({int(product_id) for product_id in product_ids})
        if not ids:
            return
        table = self._table_for_brand(brand)
        def mark_imported(active_connection) -> None:
            for index in range(0, len(ids), IMPORT_MARK_CHUNK_SIZE):
                active_connection.execute(
                    update(table)
                    .where(table.c.id.in_(ids[index:index + IMPORT_MARK_CHUNK_SIZE]))
                    .values(last_imported_at=func.now())
                )
        if connection is not None:
            mark_imported(connection)
            return
        with self.engine.begin() as active_connection:
            mark_imported(active_connection)

    def product_image_paths_by_id(self, brand: str, product_ids: set[int]) -> dict[int, str]:
        if not product_ids:
            return {}
        try:
            table = self._table_for_brand(brand)
        except KeyError:
            # Historical tasks can refer to a brand no longer in the archive.
            return {}
        statement = select(table.c.id, table.c.image_path).where(
            table.c.id.in_(product_ids), table.c.deleted_at.is_(None),
            table.c.image_path.is_not(None), table.c.image_path != "",
            not_excluded_sku_condition(table.c.sku, table.c.original_sku),
        )
        with self.engine.connect() as connection:
            return {product_id: path for product_id, path in connection.execute(statement)}

    def find_product_image_path(self, brand: str, sku: str) -> str | None:
        table = self._table_for_brand(brand)
        statement = (
            select(table.c.image_path)
            .where(table.c.sku == sku, table.c.deleted_at.is_(None))
            .where(not_excluded_sku_condition(table.c.sku, table.c.original_sku))
        )
        with self.engine.connect() as connection:
            return connection.execute(statement).scalar_one_or_none()

    def find_by_sku(
        self,
        brand: str,
        sku: object,
        *,
        connection=None,
        include_deleted: bool = False,
        for_update: bool = False,
    ) -> dict[str, object] | None:
        table = self._table_for_brand(brand)
        statement = (
            select(table)
            .where(table.c.sku == str(sku))
            .where(not_excluded_sku_condition(table.c.sku, table.c.original_sku))
        )
        if for_update:
            statement = statement.limit(1).with_for_update()
        if not include_deleted:
            statement = statement.where(table.c.deleted_at.is_(None))
        if connection is not None:
            row = connection.execute(statement).mappings().first()
        else:
            with self.engine.connect() as active_connection:
                row = active_connection.execute(statement).mappings().first()
        return None if row is None else dict(row)

    def find_by_original_sku(
        self,
        brand: str,
        original_sku: object,
        *,
        connection=None,
        include_deleted: bool = False,
        for_update: bool = False,
    ) -> dict[str, object] | None:
        table = self._table_for_brand(brand)
        statement = (
            select(table)
            .where(table.c.original_sku == str(original_sku))
            .where(not_excluded_sku_condition(table.c.sku, table.c.original_sku))
            .order_by(table.c.deleted_at.is_not(None), desc(table.c.id))
        )
        if for_update:
            statement = statement.limit(1).with_for_update()
        if not include_deleted:
            statement = statement.where(table.c.deleted_at.is_(None))
        if connection is not None:
            row = connection.execute(statement).mappings().first()
        else:
            with self.engine.connect() as active_connection:
                row = active_connection.execute(statement).mappings().first()
        return None if row is None else dict(row)

    def upsert_by_sku(self, brand: str, record: Mapping[str, object]) -> dict[str, object]:
        table = self._table_for_brand(brand)
        payload = self._prepare_record(record, brand=brand)
        sku = str(payload.get("sku", ""))

        with self.engine.begin() as connection:
            existing = connection.execute(
                select(table).where(table.c.sku == sku)
            ).mappings().first()

            if existing is None:
                row = connection.execute(insert(table).values(**payload).returning(table)).mappings().one()
            else:
                payload.pop("id", None)
                row = connection.execute(
                    update(table).where(table.c.id == existing["id"]).values(**payload).returning(table)
                ).mappings().one()

        return dict(row)

    def create_product(
        self,
        brand: str,
        record: Mapping[str, object],
        *,
        connection=None,
        manual_cost_override: bool = False,
    ) -> dict[str, object]:
        table = self._table_for_brand(brand)
        payload = self._prepare_record(record, brand=brand, connection=connection)
        payload["cost_manual_override"] = bool(
            manual_cost_override and payload.get("cost") not in (None, "")
        )
        statement = insert(table).values(**payload).returning(table)
        if connection is not None:
            row = connection.execute(statement).mappings().one()
            return dict(row)
        with self.engine.begin() as active_connection:
            row = active_connection.execute(statement).mappings().one()
        item = dict(row)
        return item

    def update_product(
        self,
        brand: str,
        product_id: int,
        record: Mapping[str, object],
        *,
        connection=None,
        restore_deleted: bool = False,
        manual_cost_override: bool = False,
    ) -> dict[str, object] | None:
        table = self._table_for_brand(brand)
        payload = self._prepare_record(record, brand=brand, connection=connection)
        payload.pop("id", None)
        if manual_cost_override and "cost" in record:
            existing_cost = None
            existing_manual_override = False
            lookup = select(table.c.cost, table.c.cost_manual_override).where(table.c.id == product_id)
            if connection is not None:
                existing_row = connection.execute(lookup).mappings().first()
            else:
                with self.engine.connect() as lookup_connection:
                    existing_row = lookup_connection.execute(lookup).mappings().first()
            if existing_row is not None:
                existing_cost = existing_row.get("cost")
                existing_manual_override = bool(existing_row.get("cost_manual_override"))
            new_cost = payload.get("cost")
            payload["cost_manual_override"] = (
                False
                if new_cost in (None, "")
                else existing_manual_override or not _same_cost(existing_cost, new_cost)
            )
        if restore_deleted:
            payload["deleted_at"] = None
        statement = update(table).where(table.c.id == product_id)
        if not restore_deleted:
            statement = statement.where(table.c.deleted_at.is_(None))
        statement = statement.values(**payload).returning(table)
        if connection is not None:
            row = connection.execute(statement).mappings().first()
            return None if row is None else dict(row)
        with self.engine.begin() as active_connection:
            row = active_connection.execute(statement).mappings().first()
        if row is None:
            return None
        item = dict(row)
        return item

    def product_identity_id(
        self,
        brand: str,
        product_id: int,
        *,
        connection,
    ) -> int | None:
        table = self._table_for_brand(brand)
        value = connection.execute(
            select(PRODUCT_ARCHIVE_IDENTITY_TABLE.c.id).where(
                PRODUCT_ARCHIVE_IDENTITY_TABLE.c.source_table == table.name,
                PRODUCT_ARCHIVE_IDENTITY_TABLE.c.source_product_id == product_id,
            )
        ).scalar_one_or_none()
        return int(value) if value is not None else None

    def delete_product(self, brand: str, product_id: int) -> bool:
        table = self._table_for_brand(brand)
        statement = (
            update(table)
            .where(table.c.id == product_id, table.c.deleted_at.is_(None))
            .values(deleted_at=func.now())
        )
        with self.engine.begin() as connection:
            result = connection.execute(statement)
        return result.rowcount > 0

    def delete_products(self, brand: str, ids: list[int], *, connection=None) -> int:
        if not ids:
            return 0
        table = self._table_for_brand(brand)
        ordered_ids = sorted(set(ids))

        def delete_selected(active_connection):
            deleted = 0
            for offset in range(0, len(ordered_ids), PRODUCT_DELETE_CHUNK_SIZE):
                statement = (
                    update(table)
                    .where(table.c.id.in_(ordered_ids[offset:offset + PRODUCT_DELETE_CHUNK_SIZE]), table.c.deleted_at.is_(None))
                    .values(deleted_at=func.now())
                )
                deleted += active_connection.execute(statement).rowcount
            return deleted

        if connection is not None:
            return delete_selected(connection)
        with self.engine.begin() as active_connection:
            return delete_selected(active_connection)

    def list_recycled_products(
        self,
        *,
        brand: str | None,
        page: int,
        page_size: int,
    ) -> dict[str, object]:
        self.purge_expired_deleted_products()
        brands = [brand] if brand else self.product_archive_brands()
        subqueries = []
        for brand_key in brands:
            table = self._table_for_brand(brand_key)
            subqueries.append(
                select(
                    table.c.id,
                    literal(brand_key).label("brand"),
                    table.c.sku,
                    table.c.original_sku,
                    table.c.product_name,
                    table.c.color,
                    table.c.year,
                    table.c.image_path,
                    table.c.deleted_at,
                ).where(table.c.deleted_at.isnot(None))
            )

        combined = union_all(*subqueries).subquery()
        count_statement = select(func.count()).select_from(combined)
        items_statement = (
            select(combined)
            .order_by(desc(combined.c.deleted_at), desc(combined.c.id))
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        with self.engine.connect() as connection:
            total = int(connection.execute(count_statement).scalar_one())
            items = [dict(row) for row in connection.execute(items_statement).mappings()]
        return {"items": items, "total": total, "page": page, "page_size": page_size}

    def purge_expired_deleted_products(self) -> dict[str, int]:
        """Permanently remove product archive rows kept in the recycle bin for over 10 days."""
        deleted_by_brand: dict[str, int] = {}
        expiration = func.now() - text(f"interval '{PRODUCT_RECYCLE_BIN_RETENTION_DAYS} days'")
        for brand in self.product_archive_brands():
            table = self._table_for_brand(brand)
            statement = delete(table).where(
                table.c.deleted_at.isnot(None),
                table.c.deleted_at < expiration,
            )
            with self.engine.begin() as connection:
                deleted_by_brand[brand] = int(connection.execute(statement).rowcount or 0)
        return deleted_by_brand

    def restore_product(self, brand: str, product_id: int) -> dict[str, object] | None:
        self.purge_expired_deleted_products()
        table = self._table_for_brand(brand)
        statement = (
            update(table)
            .where(table.c.id == product_id, table.c.deleted_at.isnot(None))
            .values(deleted_at=None)
            .returning(table)
        )
        with self.engine.begin() as connection:
            row = connection.execute(statement).mappings().first()
        return None if row is None else dict(row)

    def permanently_delete_product(self, brand: str, product_id: int) -> dict[str, object] | None:
        self.purge_expired_deleted_products()
        table = self._table_for_brand(brand)
        statement = delete(table).where(table.c.id == product_id, table.c.deleted_at.isnot(None)).returning(table)
        with self.engine.begin() as connection:
            row = connection.execute(statement).mappings().first()
        return None if row is None else dict(row)

    def refresh_image_paths(
        self,
        brand: str,
        find_image: Callable[[object], str | None],
        *,
        overwrite: bool = False,
        check_path: Callable[[str], bool | None] | None = None,
    ) -> dict[str, int]:
        table = self._table_for_brand(brand)
        statement = select(table.c.id, table.c.original_sku, table.c.sku, table.c.image_path)
        if check_path is not None:
            statement = statement.where(table.c.deleted_at.is_(None))
        elif not overwrite:
            statement = statement.where(or_(table.c.image_path.is_(None), table.c.image_path == ""))

        with self.engine.connect() as connection:
            rows = connection.execute(statement).mappings().all()

        updated = 0
        matched = 0
        missing = 0
        broken = 0
        relinked = 0
        unverified = 0
        changes = []
        for row in rows:
            old_path = row["image_path"]
            needs_relink = False
            if check_path is not None and old_path and old_path.strip():
                exists = check_path(old_path)
                if exists is None:
                    unverified += 1
                    continue
                if exists:
                    continue
                needs_relink = True
                broken += 1

            original_sku = str(row["original_sku"] or "").strip()
            sku = str(row["sku"] or "").strip()
            image_path = find_image(original_sku) if original_sku else None
            if not image_path and sku and sku != original_sku:
                image_path = find_image(sku)

            if not image_path:
                missing += 1
                continue

            matched += 1
            if image_path == old_path:
                # The original path can work again after restoring its file.
                relinked += int(needs_relink)
            else:
                changes.append((row, image_path, needs_relink))

        with self.engine.begin() as connection:
            for row, image_path, needs_relink in changes:
                statement = update(table).where(table.c.id == row["id"]).values(image_path=image_path)
                if check_path is not None:
                    statement = statement.where(
                        table.c.deleted_at.is_(None),
                        table.c.image_path.is_not_distinct_from(row["image_path"]),
                        table.c.original_sku.is_not_distinct_from(row["original_sku"]),
                        table.c.sku.is_not_distinct_from(row["sku"]),
                    )
                if connection.execute(statement).rowcount > 0:
                    updated += 1
                    relinked += int(needs_relink)

        result = {
            "scanned": len(rows),
            "matched": matched,
            "updated": updated,
            "missing": missing,
        }
        if check_path is not None:
            result.update(
                broken=broken,
                relinked=relinked,
                broken_remaining=broken - relinked,
                path_unverified=unverified,
            )
        return result

    def list_product_image_sources(self, brands: list[str] | None = None) -> list[dict[str, object]]:
        selected_brands = brands if brands is not None else self.product_archive_brands()
        rows: list[dict[str, object]] = []
        with self.engine.connect() as connection:
            for brand in selected_brands:
                table = self._table_for_brand(brand)
                statement = (
                    select(table.c.image_path)
                    .where(table.c.deleted_at.is_(None))
                    .where(table.c.image_path.isnot(None))
                    .where(table.c.image_path != "")
                    .distinct()
                )
                rows.extend(
                    {"brand": brand, "image_path": image_path}
                    for image_path in connection.execute(statement).scalars()
                )
        return rows

    def _prepare_record(self, record: Mapping[str, object], *, brand: str | None = None, connection=None) -> dict[str, object]:
        payload = dict(record)
        if brand is not None:
            payload = dict(apply_product_defaults(brand, payload))
            color_name = _normalize_code(payload.get("color"))
            color_code = _normalize_code(payload.get("color_code"))
            if brand == "smiley" and color_code:
                statement = select(COLOR_BARCODE_TABLE.c.color_name).where(
                    COLOR_BARCODE_TABLE.c.brand == "smiley",
                    COLOR_BARCODE_TABLE.c.color_barcode == color_code,
                )
                if connection is not None:
                    mapped_color = connection.execute(statement).scalar_one_or_none()
                else:
                    with self.engine.connect() as lookup_connection:
                        mapped_color = lookup_connection.execute(statement).scalar_one_or_none()
                if mapped_color:
                    payload["color"] = mapped_color
            elif color_name and not color_code and brand not in PRODUCT_COLOR_CODE_AUTOMATCH_DISABLED_BRANDS:
                resolved_color_code = self._color_codes_for_brand(brand).get(color_name)
                if resolved_color_code:
                    payload["color_code"] = resolved_color_code
        raw_payload = payload.get("raw_payload")
        if isinstance(raw_payload, Mapping):
            payload["raw_payload"] = {
                key: str(value) if isinstance(value, Decimal) else value
                for key, value in raw_payload.items()
            }
        return payload
