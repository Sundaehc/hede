"""Persist owner reassignments and soft cancellations without rewriting existing rows."""
import sqlalchemy as sa
from alembic import op

from jinbankuai.storage.models import SCHEMA

revision = "20261218_0041"
down_revision = "20261215_0040"
branch_labels = depends_on = None


def upgrade():
    if SCHEMA not in {"jinbankuai", "jinbankuai_test"}:
        raise ValueError("Invalid workflow schema")
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("SET LOCAL statement_timeout = '20s'")
    op.create_table(
        "jbk_buyer_submission_owner",
        sa.Column("draft_uuid", sa.String(64), sa.ForeignKey(f"{SCHEMA}.jbk_buyer_submission.draft_uuid"),
                  primary_key=True),
        sa.Column("owner_open_id", sa.String(64), nullable=False),
        sa.Column("owner_name", sa.String(128), nullable=False),
        sa.Column("owner_revision", sa.Integer, nullable=False),
        sa.CheckConstraint("owner_revision > 0 AND btrim(owner_open_id) <> '' AND btrim(owner_name) <> ''",
                           name="ck_jbk_buyer_submission_owner"),
        schema=SCHEMA,
    )
    keys = ("source_key", "source_revision", "actor_open_id")
    op.create_table(
        "jbk_picking_mark_state",
        sa.Column("source_key", sa.String(256), primary_key=True),
        sa.Column("source_revision", sa.BigInteger, primary_key=True),
        sa.Column("actor_open_id", sa.String(64), primary_key=True),
        sa.Column("platform", sa.String(32)),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("cancelled_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(keys, [f"{SCHEMA}.jbk_picking_operations_mark.{col}" for col in keys],
                                deferrable=True, initially="DEFERRED", name="fk_jbk_picking_mark_state"),
        sa.CheckConstraint("platform IS NULL OR btrim(platform) <> ''", name="ck_jbk_picking_mark_platform"),
        schema=SCHEMA,
    )
    for table in ("jbk_buyer_submission_owner", "jbk_picking_mark_state"):
        op.execute(f'REVOKE ALL ON TABLE "{SCHEMA}".{table} FROM PUBLIC')
        op.execute(f"""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jinbankuai_app') THEN
                    GRANT SELECT, INSERT, UPDATE ON TABLE "{SCHEMA}".{table} TO jinbankuai_app;
                END IF;
            END $$
        """)


def downgrade():
    raise RuntimeError("改派和取消记录属于业务数据，禁止自动清除")
