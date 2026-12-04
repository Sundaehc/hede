"""Index active inventory document number and summary searches."""
from alembic import op


revision = "20261203_0094"
down_revision = "20261130_0093"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("SET lock_timeout = '5s'")
        op.execute("SET statement_timeout = '5min'")
        try:
            op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
            op.execute(
                "CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inventory_records_active_number_trgm "
                "ON public.inventory_records USING gin (document_number gin_trgm_ops) WHERE deleted_at IS NULL"
            )
            op.execute(
                r"CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_inventory_records_active_summary_trgm "
                r"ON public.inventory_records USING gin (translate(summary, E' \t\r\n\013\f\u00a0\u3000', '') gin_trgm_ops) "
                "WHERE deleted_at IS NULL"
            )
            op.execute("""
                DO $$ BEGIN
                    IF (SELECT count(*) FROM pg_index WHERE indisvalid AND indexrelid IN (
                        'public.idx_inventory_records_active_number_trgm'::regclass,
                        'public.idx_inventory_records_active_summary_trgm'::regclass
                    )) <> 2 THEN
                        RAISE EXCEPTION 'Invalid inventory history search index; inspect before retrying';
                    END IF;
                END $$;
            """)
        finally:
            op.execute("RESET lock_timeout")
            op.execute("RESET statement_timeout")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS public.idx_inventory_records_active_summary_trgm")
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS public.idx_inventory_records_active_number_trgm")
