"""Expand recorded stock quantities without inventing sizes or losing balances."""
from __future__ import annotations

from sqlalchemy import JSON, Numeric, Text, case, cast, func, literal, or_, select, true, union_all

from domain.inventory_schema import INVENTORY_DETAIL_TABLE, INVENTORY_TABLE
from domain.product_defaults import BARCODE_COLOR_SIZE_RULE, BARCODE_SIZE_RULE, fixed_barcode_build_rule
from domain.product_size_code import build_product_size_code
from domain.size_group_schema import SIZE_GROUP_ITEMS_TABLE
from storage.inventory_detail_barcodes import _load_profiles, _text


def expand_stock_sizes(statement, dialect, *, aggregate=False):
    if dialect == "postgresql" and aggregate:
        return _expand_postgres_stock_distributions(statement)
    if dialect == "postgresql":
        return _expand_postgres_stock_sizes(statement)
    matches = statement.cte("warehouse_size_matches").prefix_with("MATERIALIZED", dialect="postgresql")
    json_type = func.json_type(matches.c.size_quantities)
    obj = case((json_type == "object", matches.c.size_quantities),
               else_=literal("{}"))
    entries = func.json_each(obj).table_valued("key", "value").alias("warehouse_sizes")
    value = func.trim(cast(entries.c.value, Text))
    quantity = cast(value, Numeric(18, 2))
    sizes = select(matches.c.id, cast(entries.c.key, Text).label("inventory_size_key"), quantity.label("quantity"))\
        .select_from(matches.join(entries, true())).where(quantity != 0).cte("warehouse_recorded_sizes")
    sizes = sizes.prefix_with("MATERIALIZED", dialect="postgresql")
    totals = select(sizes.c.id, func.sum(sizes.c.quantity).label("quantity"), func.count().label("count"))\
        .group_by(sizes.c.id).subquery("warehouse_size_totals")
    residual = matches.c.quantity - func.coalesce(totals.c.quantity, 0)
    units = union_all(
        select(sizes.c.id, sizes.c.inventory_size_key, sizes.c.quantity, literal(False).label("unallocated")),
        select(matches.c.id, literal(""), residual, literal(True))
        .select_from(matches.outerjoin(totals, totals.c.id == matches.c.id))
        .where(or_(residual != 0, func.coalesce(totals.c.count, 0) == 0)),
    ).subquery("warehouse_size_units")
    return select(
        *(column for column in matches.c if column.key not in {"quantity", "size_quantities"}),
        units.c.inventory_size_key, units.c.unallocated, units.c.quantity,
    ).select_from(matches.join(units, units.c.id == matches.c.id)).cte("warehouse_expanded_stock")


def _expand_postgres_stock_sizes(statement):
    """Parse each detail once, retaining only its few size rows while expanding.

    A local window includes a synthetic residual row, so missing/inconsistent
    sizes do not require materializing and joining the entire warehouse twice.
    """
    matches = statement.subquery("warehouse_size_matches")
    obj = case((func.json_typeof(matches.c.size_quantities) == "object", matches.c.size_quantities),
               else_=cast(literal("{}"), JSON))
    entries = func.json_each_text(obj).table_valued("key", "value").alias("warehouse_sizes")
    value = func.trim(cast(entries.c.value, Text))
    quantity = case((value.op("~")(r"^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)$"), cast(value, Numeric(18, 2))), else_=0)
    units = union_all(
        select(cast(entries.c.key, Text).label("inventory_size_key"), quantity.label("size_quantity"),
               literal(False).label("unallocated")).select_from(entries).where(quantity != 0).correlate(matches),
        select(literal(""), literal(0), literal(True)),
    ).subquery("warehouse_local_size_units")
    allocated = select(
        units.c.inventory_size_key, units.c.unallocated,
        case((units.c.unallocated, matches.c.quantity - func.sum(units.c.size_quantity).over()),
             else_=units.c.size_quantity).label("quantity"),
        func.count().over().label("unit_count"),
    ).correlate(matches).subquery("warehouse_local_size_balances")
    sizes = select(allocated.c.inventory_size_key, allocated.c.unallocated, allocated.c.quantity)\
        .where(or_(allocated.c.quantity != 0, allocated.c.unit_count == 1)).lateral("warehouse_detail_sizes")
    return select(
        *(column for column in matches.c if column.key not in {"quantity", "size_quantities"}),
        sizes.c.inventory_size_key, sizes.c.unallocated, sizes.c.quantity,
    ).select_from(matches.join(sizes, true())).cte("warehouse_expanded_stock")


def _expand_postgres_stock_distributions(statement):
    """Parse repeated size objects once, then hash-join their small size maps."""
    source = statement.subquery("warehouse_stock_source")
    raw_matches = select(
        *(column for column in source.c if column.key != "size_quantities"),
        func.coalesce(cast(source.c.size_quantities, Text), literal("null")).label("size_text"),
    ).subquery("warehouse_raw_sizes")
    keys = [raw_matches.c[key] for key in (
        "product_identity_id", "product_code", "product_name", "color_name", "color_spec", "size_text", "quantity",
        "document_color", "document_size_range", "document_brand", "document_codes",
    )]
    matches = select(
        *keys, func.min(raw_matches.c.id).label("id"),
        *(func.sum(raw_matches.c[key]).label(key) for key in ("beginning_direction", "inbound_direction", "outbound_direction")),
    ).group_by(*keys).cte("warehouse_size_matches").prefix_with("MATERIALIZED")
    distributions = select(matches.c.size_text).distinct().cte("warehouse_size_distributions").prefix_with("MATERIALIZED")
    size_json = cast(distributions.c.size_text, JSON)
    obj = case((func.json_typeof(size_json) == "object", size_json), else_=cast(literal("{}"), JSON))
    entries = func.json_each_text(obj).table_valued("key", "value").alias("warehouse_distribution_entries")
    value = func.trim(cast(entries.c.value, Text))
    quantity = case((value.op("~")(r"^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)$"), cast(value, Numeric(18, 2))), else_=0)
    raw = union_all(
        select(cast(entries.c.key, Text).label("inventory_size_key"), quantity.label("quantity"), literal(False).label("unallocated"))
        .select_from(entries).where(quantity != 0).correlate(distributions),
        select(literal(""), literal(0), literal(True)),
    ).subquery("warehouse_distribution_units")
    local = select(raw, func.sum(raw.c.quantity).over().label("allocated_quantity"),
                   func.count().over().label("unit_count")).correlate(distributions).lateral("warehouse_distribution_sizes")
    sizes = select(distributions.c.size_text, local).select_from(distributions.join(local, true()))\
        .cte("warehouse_shared_sizes").prefix_with("MATERIALIZED")
    quantity = case((sizes.c.unallocated, matches.c.quantity - sizes.c.allocated_quantity), else_=sizes.c.quantity)
    return select(
        *(column for column in matches.c if column.key not in {"quantity", "size_text"}),
        sizes.c.inventory_size_key, sizes.c.unallocated, quantity.label("quantity"),
    ).select_from(matches.join(sizes, sizes.c.size_text == matches.c.size_text))\
        .where(or_(quantity != 0, sizes.c.unit_count == 1)).cte("warehouse_expanded_stock")


def document_columns(detail, documents):
    # Keep snapshots only for the SKU they were imported for. Do not copy
    # every detail's material/price metadata into the size distribution CTE.
    extra = detail.c.extra_fields
    return (
        func.nullif(func.trim(detail.c.color_barcode), "").label("document_color"),
        func.nullif(func.trim(extra["size_range"].as_string()), "").label("document_size_range"),
        func.nullif(func.lower(func.trim(documents.c.document_brand)), "").label("document_brand"),
        case((extra["size_code_sku"].as_string() == detail.c.product_code, cast(extra, Text))).label("document_codes"),
    )


def document_group_columns(detail, dialect):
    # Only the documents contributing to this warehouse, date and size can
    # provide a code. Preserve the stock grouping even when documents differ.
    c = detail.c
    key = literal("size_code:") + c.inventory_size_key
    if dialect == "postgresql":
        code = cast(c.document_codes, JSON).op("->>", return_type=Text)(key.self_group())
    else:
        code = func.json_extract(c.document_codes, literal('$."') + key + literal('"'))
    code = func.nullif(func.trim(code), "")

    def unique(value, name):
        return case((func.min(value) == func.max(value), func.min(value))).label(name)

    return [
        func.min(c.id).label("id"),
        unique(c.document_color, "document_color"),
        unique(c.document_size_range, "document_size_range"),
        unique(c.document_brand, "document_brand"),
        unique(code, "document_barcode"),
        (func.min(code) != func.max(code)).label("barcode_conflict"),
        (func.min(c.document_color) != func.max(c.document_color)).label("color_conflict"),
        (func.min(c.document_size_range) != func.max(c.document_size_range)).label("size_range_conflict"),
        (func.min(c.document_brand) != func.max(c.document_brand)).label("brand_conflict"),
    ]


def _confirmed_size_keys(connection):
    """Accept a historical key verbatim only if size groups agree it is its own barcode."""
    items = SIZE_GROUP_ITEMS_TABLE.c
    confirmed, ambiguous = set(), set()
    for name, barcode in connection.execute(select(items.size_name, items.barcode).distinct()):
        name, barcode = _text(name), _text(barcode)
        if name == barcode and name:
            confirmed.add(name)
        else:
            ambiguous.update((name, barcode))
    return confirmed - ambiguous


def _unallocated_examples(connection, batch):
    # The aggregate retains a contributing detail ID per group. Give the
    # operator one document to inspect, never a size inferred from other rows.
    ids = {row["id"] for row in batch if row["unallocated"]}
    if not ids:
        return {}
    detail, record = INVENTORY_DETAIL_TABLE, INVENTORY_TABLE
    examples = {}
    statement = select(detail.c.id, detail.c.size_quantities, record.c.document_number).select_from(
        detail.join(record, record.c.id == detail.c.document_id)
    ).where(detail.c.id.in_(ids), detail.c.quantity != 0, record.c.deleted_at.is_(None))
    for detail_id, quantities, number in connection.execute(statement):
        if _text(number):
            reason = "尺码数量缺失" if not quantities else "尺码数量缺失或与明细数量不一致"
            examples[detail_id] = f"{reason}，请核对单据（例：{_text(number)}）"
    return examples


def _stock_barcode(item, profile, sizes, issue, confirmed_keys, unallocated_example):
    key = _text(item["inventory_size_key"])
    goods = _text(item["product_code"])
    saved = _text(item.pop("document_barcode", None))
    color = _text(item.pop("document_color", None))
    size_range = _text(item.pop("document_size_range", None))
    brand = _text(item.pop("document_brand", None))
    code_conflict = item.pop("barcode_conflict", False)
    color_conflict = item.pop("color_conflict", False)
    range_conflict = item.pop("size_range_conflict", False)
    brand_conflict = item.pop("brand_conflict", False)
    profile = profile or {}
    archive_goods = _text(profile.get("sku"))
    if not color_conflict:
        color = color or _text(profile.get("color_code"))
    size = sizes.get(size_range, {}).get(key) or sizes.get(_text(profile.get("size_range")), {}).get(key)
    size_code = _text(size["barcode"]) if size else ""
    rule = _text(profile.get("barcode_build_rule"))
    if not rule:
        rule = fixed_barcode_build_rule(brand, goods)
        if not rule and brand == "nike":
            rule = BARCODE_SIZE_RULE
        if not rule and color:
            rule = BARCODE_COLOR_SIZE_RULE

    # A recorded size can outlive its original range. Never translate a
    # missing size using a different group's name-to-code convention.
    if not size and not range_conflict and not item["unallocated"]:
        if (not size_range and not profile.get("size_range")) or key in confirmed_keys:
            size_code = key
    barcode = ""
    if item["unallocated"] or not key:
        issue = unallocated_example or "尺码数量缺失或与明细数量不一致，请核对单据"
    elif code_conflict:
        issue = "同一货号尺码存在多个单据商品编码，请核对单据"
    elif brand_conflict and not item.get("product_identity_id"):
        issue = "同一货号尺码存在多个单据品牌，请核对单据"
    elif saved:
        barcode = saved
    elif color_conflict and rule != BARCODE_SIZE_RULE:
        issue = "同一货号尺码存在多个单据颜色条码，请核对单据"
    elif range_conflict:
        issue = "同一货号尺码存在多个单据尺码段，请核对单据"
    elif not goods and not archive_goods:
        issue = "请联系商品部维护商品货号"
    elif rule not in {BARCODE_SIZE_RULE, BARCODE_COLOR_SIZE_RULE}:
        if profile:
            issue = "请联系商品部维护条码构成逻辑"
    elif rule == BARCODE_COLOR_SIZE_RULE and not color:
        issue = "请联系商品部维护颜色条码"
    elif not size_code:
        issue = "请联系商品部维护尺码组及尺码条码"
    else:
        # Some old importers stored a full code in product_code. Require
        # the matching suffix and never strip a known archive SKU.
        suffix = size_code if rule == BARCODE_SIZE_RULE else color + size_code
        if goods and goods != archive_goods and len(goods) > len(suffix) and goods.endswith(suffix):
            barcode = goods
        else:
            barcode = build_product_size_code(goods or archive_goods, color, size_code, rule)
    item.update(barcode=barcode, color_barcode=color, size_barcode=size_code,
                size_name=size["size_name"] if size else key, barcode_issue="" if barcode else issue)


def enrich_stock_barcodes(repository, result):
    """Apply document snapshots first, resolving missing fields from current archives."""
    items = result["items"]
    if not items:
        return result
    with repository.engine.connect() as connection:
        confirmed_keys = _confirmed_size_keys(connection)
        for start in range(0, len(items), 1000):
            batch = items[start:start + 1000]
            profiles, sizes = _load_profiles(connection, batch)
            examples = _unallocated_examples(connection, batch)
            for item in batch:
                profile, issue = profiles[item["id"]]
                _stock_barcode(item, profile, sizes, issue, confirmed_keys, examples.get(item["id"]))
    return result
