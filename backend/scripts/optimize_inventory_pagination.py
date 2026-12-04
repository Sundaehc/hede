from __future__ import annotations

import argparse
from datetime import datetime
import json
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateIndex

from config import load_settings
from domain.inventory_schema import INVENTORY_DETAIL_TABLE, POSTGRES_NORMALIZED_SUMMARY, SUMMARY_SEARCH_WHITESPACE


INDEX_NAMES = (
    "idx_inventory_details_missing_amount_document",
    "idx_inventory_details_missing_price_document",
)
NORMALIZED_SUMMARY_SQL = str(POSTGRES_NORMALIZED_SUMMARY.compile(
    dialect=postgresql.dialect(), compile_kwargs={"include_table": False}
))
SEARCH_INDEX_STATEMENTS = {
    "idx_inventory_records_active_summary_trgm": (
        "CREATE INDEX CONCURRENTLY idx_inventory_records_active_summary_trgm ON public.inventory_records "
        f"USING gin ({NORMALIZED_SUMMARY_SQL} gin_trgm_ops) "
        "WHERE deleted_at IS NULL"
    ),
    "idx_inventory_records_active_number_trgm": (
        "CREATE INDEX CONCURRENTLY idx_inventory_records_active_number_trgm ON public.inventory_records "
        "USING gin (document_number gin_trgm_ops) WHERE deleted_at IS NULL"
    ),
}


def index_statements() -> dict[str, str]:
    return {
        index.name: str(CreateIndex(index).compile(dialect=postgresql.dialect())).replace("CREATE INDEX ", "CREATE INDEX CONCURRENTLY ", 1)
        for index in INVENTORY_DETAIL_TABLE.indexes if index.name in INDEX_NAMES
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Preview or build inventory pagination indexes")
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--search", action="store_true", help="Build search indexes on active documents instead of completion indexes")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    engine = create_engine(load_settings(require_database=True).database_url)
    report = {"generated_at": datetime.now().astimezone().isoformat(), "execute": args.execute, "indexes": [], "completed": []}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    try:
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
            connection.execute(text("SET lock_timeout = '5s'"))
            connection.execute(text("SET statement_timeout = '5min'"))
            statements = SEARCH_INDEX_STATEMENTS if args.search else index_statements()
            if args.search:
                connection.execute(text("SET maintenance_work_mem = '32MB'"))
                connection.execute(text("SET max_parallel_maintenance_workers = 0"))
            for index_name, statement in sorted(statements.items()):
                existing = connection.execute(text("""
                    SELECT index_meta.indisvalid, pg_get_indexdef(index_meta.indexrelid) AS definition
                    FROM pg_index AS index_meta WHERE index_meta.indexrelid=to_regclass(:index_name)
                """), {"index_name": f"public.{index_name}"}).mappings().first()
                expected_completion = {
                    "idx_inventory_details_missing_amount_document": "CREATE INDEX idx_inventory_details_missing_amount_document ON public.inventory_details USING btree (document_id) WHERE ((amount IS NULL) OR (amount = (0)::numeric))",
                    "idx_inventory_details_missing_price_document": "CREATE INDEX idx_inventory_details_missing_price_document ON public.inventory_details USING btree (document_id) WHERE ((unit_price IS NULL) OR (unit_price = (0)::numeric))",
                }
                if args.search:
                    expected = statement.replace("INDEX CONCURRENTLY ", "INDEX ")
                    expected = expected.replace("WHERE deleted_at IS NULL", "WHERE (deleted_at IS NULL)")
                    expected = expected.replace(
                        NORMALIZED_SUMMARY_SQL,
                        f"translate(summary, '{SUMMARY_SEARCH_WHITESPACE}'::text, ''::text)",
                    )
                else:
                    expected = expected_completion[index_name]
                if existing and (not existing["indisvalid"] or existing["definition"] not in {expected, expected.replace("(0)::numeric", "'0'::numeric")}):
                    raise ValueError(f"Index {index_name} is invalid or has a different definition")
                action = {"name": index_name, "statement": statement, "status": "existing" if existing else "pending", "rollback": f"DROP INDEX CONCURRENTLY IF EXISTS public.{index_name}"}
                report["indexes"].append(action)
                args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
                print(f"[PLAN] {action['status']}: {statement}", flush=True)
                if args.execute and not existing:
                    connection.execute(text(statement))
                    action["status"] = "created"
                    report["completed"].append(index_name)
                    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            if args.execute and report["completed"]:
                connection.execute(text("ANALYZE public.inventory_records" if args.search else "ANALYZE public.inventory_details"))
    except Exception as exc:
        report["error"] = f"{type(exc).__name__}: {exc}"
        raise
    finally:
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        engine.dispose()
    print(f"[OUTPUT] {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
