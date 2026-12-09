"""Match an audit entry against its document snapshots and legacy references."""

from collections.abc import Sequence
from datetime import date

from sqlalchemy import text

from storage.date_normalization import parse_date


def inventory_log_document(record) -> dict[str, object]:
    return {
        "date": parse_date(record.get("date_value") or record.get("date")),
        "warehouse": record.get("warehouse"),
        "outbound_warehouse": record.get("supplier") if record.get("document_type") == "同价调拨单" else None,
    }


def inventory_log_documents(records) -> list[dict[str, object]]:
    # Preserve the date/warehouse pairs even when detailed snapshots are capped.
    pairs = {
        (str(doc["date"] or ""), str(warehouse or "").strip())
        for record in records
        for doc in (inventory_log_document(record),)
        for warehouse in (doc["warehouse"], doc["outbound_warehouse"])
        if warehouse or not doc["outbound_warehouse"]
    }
    return [{"date": day, "warehouse": warehouse} for day, warehouse in sorted(pairs)]


# The only interpolated expressions below are column names from this query.
_DOCUMENT_ID = """
    CASE WHEN operation_logs.entity_type IN ('inventory_record', 'document')
        OR operation_logs.action IN ('merge_details_import', 'replace_details_import', 'detail_batch_delete')
        THEN operation_logs.entity_id END
"""

_DOCUMENT_SNAPSHOTS = f"""
    WITH payloads AS (
        SELECT data FROM (VALUES (CAST(operation_logs.before_data AS jsonb)),
                                 (CAST(operation_logs.after_data AS jsonb))) AS payload(data)
        WHERE jsonb_typeof(data) = 'object'
    ), snapshots AS MATERIALIZED (
        SELECT entry AS snapshot,
            coalesce(entry->>'document_id', CASE WHEN source.is_document THEN entry->>'id' END,
                     {_DOCUMENT_ID}) AS document_id,
            nullif(entry->>'document_number', '') AS document_number
        FROM payloads
        CROSS JOIN LATERAL (VALUES
            (data->'document_contexts', true, true),
            (data->'records', true, false),
            (data->'documents', true, false),
            (data->'appended_documents', true, false),
            (data->'replaced_documents', true, false),
            (CASE WHEN NOT jsonb_exists(data, 'warehouse') THEN data->'details' END, false, false),
            (data->'result'->'items', false, false),
            (jsonb_build_array(data), operation_logs.entity_type = 'inventory_record', false)
        ) AS source(entries, is_document, is_context)
        CROSS JOIN LATERAL jsonb_path_query(source.entries, 'strict $[*] ? (@.type() == "object")', '{{}}', true) entry
        WHERE jsonb_exists_any(entry, ARRAY['date_value', 'date', 'warehouse', 'document_id', 'document_number'])
          AND (source.is_context OR NOT jsonb_exists(data, 'document_contexts'))
    ), references_without_snapshot AS (
        SELECT {_DOCUMENT_ID} AS document_id, NULL::text AS document_number
        UNION ALL
        SELECT ref, NULL FROM payloads
        CROSS JOIN LATERAL (
            SELECT jsonb_path_query(data, 'strict $.document_ids[*]', '{{}}', true) #>> '{{}}'
            UNION ALL
            SELECT jsonb_path_query(data, 'strict $.ids[*]', '{{}}', true) #>> '{{}}'
            WHERE operation_logs.entity_type = 'inventory_record'
        ) ids(ref)
        WHERE NOT jsonb_exists(data, 'document_contexts')
        UNION ALL
        SELECT NULL, ref #>> '{{}}' FROM payloads
        CROSS JOIN LATERAL jsonb_path_query(data, 'strict $.document_numbers[*]', '{{}}', true) ref
        WHERE NOT jsonb_exists(data, 'document_contexts')
    ), candidates AS (
        SELECT * FROM snapshots
        UNION ALL
        SELECT '{{}}'::jsonb, ref.document_id, ref.document_number
        FROM references_without_snapshot ref
        WHERE (ref.document_id IS NOT NULL OR ref.document_number IS NOT NULL)
          AND NOT EXISTS (
              SELECT 1 FROM snapshots saved
              WHERE saved.document_id = ref.document_id OR saved.document_number = ref.document_number
          )
    )
    SELECT 1
    FROM candidates
    LEFT JOIN LATERAL (
        SELECT date_value, date, warehouse, document_type, supplier
        FROM inventory_records record
        WHERE (record.id = CASE WHEN candidates.document_id ~ '^[0-9]{{1,18}}$'
                                THEN CAST(candidates.document_id AS bigint) END
            OR (candidates.document_id IS NULL AND record.document_number = candidates.document_number))
        ORDER BY record.deleted_at NULLS FIRST, record.id DESC
        LIMIT 1
    ) record ON NOT jsonb_exists(snapshot, 'warehouse')
             OR NOT jsonb_exists_any(snapshot, ARRAY['date_value', 'date'])
    CROSS JOIN LATERAL (SELECT
        CASE WHEN jsonb_exists_any(snapshot, ARRAY['date_value', 'date'])
            THEN coalesce(nullif(snapshot->>'date_value', ''), snapshot->>'date')
            ELSE coalesce(CAST(record.date_value AS text), record.date) END AS document_date,
        btrim(CASE WHEN jsonb_exists(snapshot, 'warehouse') THEN snapshot->>'warehouse'
                   ELSE record.warehouse END) AS warehouse,
        btrim(CASE WHEN jsonb_exists(snapshot, 'warehouse') THEN
                    coalesce(snapshot->>'outbound_warehouse',
                             CASE WHEN snapshot->>'document_type' = '同价调拨单' THEN snapshot->>'supplier' END)
                   WHEN record.document_type = '同价调拨单' THEN record.supplier END) AS outbound_warehouse
    ) document_fields
"""


def inventory_log_document_filter(
    date_start: date | None, date_end: date | None, warehouses: Sequence[str],
):
    conditions = []
    params = {}
    if date_start or date_end:
        # Compare normalized ISO dates as text so malformed legacy values do
        # not cause a cast error or match a date range.
        conditions.append("document_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'")
    if date_start:
        conditions.append("document_date >= :log_date_start")
        params["log_date_start"] = date_start.isoformat()
    if date_end:
        conditions.append("document_date <= :log_date_end")
        params["log_date_end"] = date_end.isoformat()
    if warehouses:
        conditions.append(
            "(document_fields.warehouse = ANY(CAST(:log_warehouses AS text[]))"
            " OR document_fields.outbound_warehouse = ANY(CAST(:log_warehouses AS text[])))"
        )
        params["log_warehouses"] = list(warehouses)
    return text(f"EXISTS ({_DOCUMENT_SNAPSHOTS} WHERE {' AND '.join(conditions)})").bindparams(**params)
