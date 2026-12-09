"""Fill missing prices on saved receipts and purchase returns."""
from collections import defaultdict
from decimal import Decimal
import logging

from sqlalchemy import MetaData, Text, and_, cast, func, or_, select, update
from sqlalchemy.exc import DBAPIError

from domain.inventory_numeric import INVENTORY_NUMBER_MAX
from domain.inventory_schema import INVENTORY_DETAIL_TABLE, INVENTORY_TABLE, SUPPLIER_BRAND_TABLE
from domain.inventory_template_import import validate_template_number
from domain.ni_gendered_costs import GENDER_COSTS_FIELD, normalize_gender_costs, price_for_sizes, split_sizes_by_gender
from domain.operation_log_schema import OPERATION_LOG_TABLE
from domain.product_archive_identity_schema import PRODUCT_ARCHIVE_IDENTITY_TABLE
from domain.product_archive_naming import manual_product_table_name
from domain.schema import PRODUCT_ARCHIVE_TABLES, build_product_archive_table
from storage.operation_log_repository import clean_payload


def backfill_purchase_prices(repository, document_types):
    record, detail, identity = INVENTORY_TABLE, INVENTORY_DETAIL_TABLE, PRODUCT_ARCHIVE_IDENTITY_TABLE
    missing_price = or_(detail.c.unit_price.is_(None), detail.c.unit_price == 0)
    historical_record, historical_detail = record.alias(), detail.alias()
    document_date = func.coalesce(cast(record.c.date_value, Text), func.nullif(record.c.date, ""))
    historical_date = func.coalesce(cast(historical_record.c.date_value, Text), historical_record.c.date)
    legacy_brand = func.lower(func.trim(record.c.raw_payload["brand"].as_string()))
    legacy_identity = identity.alias()
    exact_code = legacy_identity.c.sku == detail.c.product_code
    has_exact = func.count().filter(exact_code) > 0
    unique_identity = (
        select(func.coalesce(func.min(legacy_identity.c.id).filter(exact_code), func.min(legacy_identity.c.id)))
        .where(
            legacy_identity.c.is_active.is_(True),
            or_(exact_code, legacy_identity.c.original_sku == detail.c.product_code),
            or_(func.coalesce(legacy_brand, "") == "", legacy_identity.c.brand == legacy_brand),
        )
        .having(or_(func.count().filter(exact_code) == 1, and_(~has_exact, func.count() == 1)))
        .correlate(record, detail)
        .scalar_subquery()
    )
    history = (
        select(historical_detail.c.unit_price)
        .select_from(historical_detail.join(historical_record, historical_record.c.id == historical_detail.c.document_id))
        .where(
            or_(
                historical_detail.c.product_identity_id == identity.c.id,
                and_(
                    historical_detail.c.product_identity_id.is_(None),
                    historical_detail.c.product_code.in_((identity.c.sku, detail.c.product_code)),
                    func.lower(func.trim(historical_record.c.raw_payload["brand"].as_string())) == identity.c.brand,
                ),
            ),
            historical_record.c.document_type.in_((*document_types, "进货订单")),
            historical_record.c.id != record.c.id,
            historical_record.c.deleted_at.is_(None),
            historical_date <= document_date,
            historical_detail.c.unit_price > 0,
            historical_detail.c.unit_price <= INVENTORY_NUMBER_MAX,
        )
        .order_by(historical_date.desc(), historical_record.c.id.desc(), historical_detail.c.id.desc())
        .limit(1)
        .correlate(record, detail, identity)
        .scalar_subquery()
    )
    candidates = (
        select(
            detail.c.id, detail.c.document_id, detail.c.product_identity_id, detail.c.product_code,
            detail.c.quantity, detail.c.unit_price, detail.c.size_quantities, record.c.document_type, record.c.document_number,
            record.c.warehouse,
            document_date.label("business_date"), cast(detail.c.size_quantities, Text).label("sizes_snapshot"),
            detail.c.updated_at.label("detail_updated_at"), record.c.updated_at.label("document_updated_at"),
            identity.c.id.label("resolved_identity_id"), identity.c.source_table, identity.c.source_product_id,
            history.label("historical_price"),
        )
        .select_from(record.join(detail, detail.c.document_id == record.c.id).join(
            identity, identity.c.id == func.coalesce(detail.c.product_identity_id, unique_identity),
        ))
        .where(
            record.c.document_type.in_(document_types), record.c.deleted_at.is_(None),
            repository._record_completion_condition("incomplete"),
            missing_price, identity.c.is_active.is_(True),
        )
        .order_by(record.c.id, detail.c.id)
    )

    updated_details = 0
    updated_documents = 0
    skipped_documents = 0
    with repository.engine.begin() as connection:
        if connection.dialect.name == "postgresql":
            # One scan at a time across page requests and application workers.
            connection.exec_driver_sql("SET LOCAL lock_timeout = '2s'")
            connection.exec_driver_sql("SET LOCAL statement_timeout = '15s'")
            connection.execute(select(func.pg_advisory_xact_lock(726542981, 1)))
        rows = connection.execute(candidates).mappings().all()
        if not rows:
            return {"updated_details": 0, "updated_documents": 0, "skipped_documents": 0}
        archives = _load_missing_price_archives(connection, rows)
        by_document = defaultdict(list)
        for row in rows:
            archive = archives.get((row["source_table"], row["source_product_id"]))
            price = _resolve_price(archive, row) if archive else None
            if price is not None and price.is_finite() and 0 < price <= INVENTORY_NUMBER_MAX:
                by_document[row["document_id"]].append((row, price))

        # Lock headers in the same order as the archive cost trigger.
        locked = connection.execute(
            select(record.c.id).where(
                record.c.id.in_(by_document), record.c.deleted_at.is_(None),
                record.c.document_type.in_(document_types),
            ).order_by(record.c.id).with_for_update()
        ).scalars().all() if by_document else []
        for document_id in locked:
            changes = []
            try:
                with connection.begin_nested():
                    for row, price in by_document[document_id]:
                        amount = validate_template_number((row["quantity"] or Decimal(0)) * price, "金额")
                        saved_id = connection.execute(
                            update(detail).where(
                                detail.c.id == row["id"], detail.c.document_id == document_id, missing_price,
                                detail.c.unit_price.is_not_distinct_from(row["unit_price"]),
                                detail.c.product_identity_id.is_not_distinct_from(row["product_identity_id"]),
                                detail.c.product_code.is_not_distinct_from(row["product_code"]),
                                detail.c.quantity.is_not_distinct_from(row["quantity"]),
                                detail.c.updated_at.is_not_distinct_from(row["detail_updated_at"]),
                                cast(detail.c.size_quantities, Text).is_not_distinct_from(row["sizes_snapshot"]),
                                select(identity.c.id).where(
                                    identity.c.id == row["resolved_identity_id"],
                                    identity.c.is_active.is_(True),
                                ).exists(),
                                select(record.c.id).where(
                                    record.c.id == document_id,
                                    record.c.document_type == row["document_type"],
                                    record.c.updated_at.is_not_distinct_from(row["document_updated_at"]),
                                    document_date.is_not_distinct_from(row["business_date"]),
                                ).exists(),
                            ).values(unit_price=price, amount=amount).returning(detail.c.id)
                        ).scalar_one_or_none()
                        if saved_id is not None:
                            changes.append({
                                "detail_id": saved_id,
                                "document_id": document_id,
                                "document_number": row["document_number"],
                                "date": row["business_date"],
                                "warehouse": row["warehouse"],
                                "document_type": row["document_type"],
                                "product_code": row["product_code"],
                                "quantity": row["quantity"],
                                "old_unit_price": row["unit_price"],
                                "new_unit_price": price,
                                "new_amount": amount,
                                "price_source": "历史采购单价" if row["historical_price"] else "工厂出货价",
                            })
                    if changes:
                        repository._update_template_totals(connection, [document_id], coalesce_empty=True)
                        connection.execute(OPERATION_LOG_TABLE.insert().values(
                            module="inventory", action="auto_fill_purchase_cost", entity_type="document",
                            entity_id=str(document_id), entity_label=by_document[document_id][0][0]["document_number"],
                            display_name="系统自动补价", summary=f"未完成单据自动补齐 {len(changes)} 条明细单价",
                            after_data={"details": clean_payload(changes)},
                        ))
            except (ValueError, DBAPIError) as error:
                # Numeric overflow belongs to this document. Other database
                # errors must roll back the request so it can be retried.
                if isinstance(error, DBAPIError) and getattr(error.orig, "sqlstate", None) != "22003":
                    raise
                logging.getLogger(__name__).warning("Automatic purchase pricing exceeded numeric limits: document_id=%s", document_id)
                skipped_documents += 1
                continue
            if changes:
                updated_details += len(changes)
                updated_documents += 1
    return {
        "updated_details": updated_details,
        "updated_documents": updated_documents,
        "skipped_documents": skipped_documents,
    }


def _load_missing_price_archives(connection, rows):
    needed = defaultdict(set)
    for row in rows:
        needed[row["source_table"]].add(row["source_product_id"])
    if not needed:
        return {}
    tables = {table.name: table for table in PRODUCT_ARCHIVE_TABLES.values() if table.name in needed}
    if needed.keys() - tables.keys():
        names = connection.execute(select(SUPPLIER_BRAND_TABLE.c.product_table_name).where(
            SUPPLIER_BRAND_TABLE.c.product_archive_enabled.is_(True),
            SUPPLIER_BRAND_TABLE.c.product_table_name.in_(needed.keys() - tables.keys()),
        )).scalars()
        for name in names:
            if manual_product_table_name(name):
                tables[name] = build_product_archive_table(name, metadata=MetaData())

    prices = {}
    for name, table in tables.items():
        for row in connection.execute(
            select(table.c.id, table.c.cost, table.c.extra_fields)
            .where(table.c.id.in_(needed[name]), table.c.deleted_at.is_(None)),
        ).mappings():
            prices[(name, row["id"])] = row
    return prices


def _resolve_price(archive, row):
    extra_fields = archive["extra_fields"]
    gender_costs = extra_fields.get(GENDER_COSTS_FIELD) if isinstance(extra_fields, dict) else None
    if not isinstance(gender_costs, dict):
        return row["historical_price"] or archive["cost"]
    prices = normalize_gender_costs(gender_costs)
    if len(prices) == 2 and len(set(prices.values())) == 1:
        return row["historical_price"] or next(iter(prices.values()))
    # A saved line spanning two NI price bands cannot use one unit price.
    sizes = row["size_quantities"]
    if not isinstance(sizes, dict):
        return None
    groups = split_sizes_by_gender(sizes)
    if len(groups) != 1 or sum(next(iter(groups.values())).values()) != row["quantity"]:
        return None
    return row["historical_price"] or price_for_sizes(gender_costs, sizes)
