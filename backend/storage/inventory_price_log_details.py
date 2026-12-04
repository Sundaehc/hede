"""Resolve the limited document references saved by older auto-price logs."""

from collections import defaultdict
from datetime import datetime
from decimal import Decimal, InvalidOperation
from itertools import islice

from sqlalchemy import DateTime, cast, select

from domain.inventory_schema import INVENTORY_DETAIL_TABLE, INVENTORY_TABLE
from storage.operation_log_repository import clean_payload


def _saved_ids(values) -> set[int]:
    return {value for value in values if type(value) is int and 0 < value <= 2**63 - 1}


def _batches(ids: set[int]):
    pending = iter(ids)
    while batch := list(islice(pending, 1000)):
        yield batch


def _legacy_data(item: dict) -> dict | None:
    if item.get("action") != "auto_fill_purchase_cost":
        return None
    data = item.get("after_data")
    if not isinstance(data, dict):
        return None
    details = data.get("details")
    if isinstance(details, list) and details:
        return data if any(isinstance(row, dict) and "unit_price" in row for row in details) else None
    return data if isinstance(data.get("document_ids"), list) else None


def _logged_price(value: object) -> Decimal | None:
    try:
        price = Decimal(str(value))
    except InvalidOperation:
        return None
    return price if price.is_finite() and price > 0 else None


def enrich_legacy_purchase_price_logs(repository, items: list[dict]) -> None:
    legacy = [(item, data) for item in items if (data := _legacy_data(item)) is not None]
    if not legacy:
        return

    record, detail = INVENTORY_TABLE, INVENTORY_DETAIL_TABLE
    document_ids, detail_ids, identities = set(), set(), set()
    for _, data in legacy:
        document_ids.update(_saved_ids(data.get("document_ids") or []))
        identities.update(_saved_ids([data.get("product_identity_id")]))
        detail_ids.update(_saved_ids(row.get("detail_id") for row in data.get("details") or [] if isinstance(row, dict)))

    by_document = {}
    by_detail = {}
    by_product = defaultdict(list)
    with repository.engine.connect() as connection:
        for batch in _batches(document_ids):
            for row in connection.execute(
                select(record.c.id, record.c.document_number, record.c.document_type, record.c.date, record.c.date_value)
                .where(record.c.id.in_(batch))
            ).mappings():
                by_document[row["id"]] = dict(row)
        query = select(
            detail.c.id, detail.c.document_id, detail.c.product_identity_id, detail.c.product_code,
            detail.c.quantity, detail.c.unit_price, detail.c.amount,
            cast(detail.c.updated_at, DateTime(timezone=True)).label("updated_at"),
            record.c.document_number, record.c.document_type, record.c.date, record.c.date_value,
        ).select_from(detail.join(record, detail.c.document_id == record.c.id))
        for batch in _batches(detail_ids):
            by_detail.update((row["id"], dict(row)) for row in connection.execute(query.where(detail.c.id.in_(batch))).mappings())
        if identities:
            for batch in _batches(document_ids):
                for row in connection.execute(query.where(
                    detail.c.document_id.in_(batch), detail.c.product_identity_id.in_(identities),
                ).order_by(detail.c.id)).mappings():
                    by_product[(row["document_id"], row["product_identity_id"])].append(dict(row))

    for item, data in legacy:
        rows = []
        if isinstance(data.get("details"), list) and data["details"]:
            for saved in data["details"]:
                if not isinstance(saved, dict):
                    continue
                current = by_detail.get(saved.get("detail_id"), {})
                rows.append({
                    **_document_fields(current, item.get("entity_label")), "detail_id": saved.get("detail_id"),
                    "product_code": current.get("product_code"), "quantity": current.get("quantity"),
                    "new_unit_price": saved.get("unit_price"), "new_amount": saved.get("amount"),
                })
        else:
            ids = sorted(_saved_ids(data["document_ids"]))
            unit_price = _logged_price(data.get("unit_price"))
            minute = _log_minute(item.get("created_at"))
            matches = {
                doc_id: [
                    row for row in by_product[(doc_id, data.get("product_identity_id"))]
                    if minute is not None and unit_price is not None
                    and row["updated_at"] == minute and row["unit_price"] == unit_price
                ]
                for doc_id in ids
            }
            verified = all(matches.values()) and sum(map(len, matches.values())) == data.get("filled_details")
            for doc_id in ids:
                document = _document_fields(by_document.get(doc_id, {}), f"单据 ID {doc_id}")
                rows.extend({
                    **document, "detail_id": match.get("id"), "product_code": match.get("product_code"),
                    "quantity": match.get("quantity"), "new_unit_price": unit_price,
                    "new_amount": match.get("amount"), "price_source": "工厂出货价",
                } for match in (matches[doc_id] if verified else [{}]))
        item["after_data"] = {**data, "details": clean_payload(rows), "legacy_details": True}


def _document_fields(record: dict, fallback: object) -> dict:
    return {
        "document_number": record.get("document_number") or fallback,
        "document_type": record.get("document_type"), "date": record.get("date_value") or record.get("date"),
    }


def _log_minute(value: object) -> datetime | None:
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return None
    return value.replace(second=0, microsecond=0) if isinstance(value, datetime) else None
