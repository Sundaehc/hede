"""Persist sync health summaries across service restarts."""

import os
import re

import sqlalchemy as sa
from alembic import op

revision = "20261210_0035"
down_revision = "20261210_0034"
branch_labels = None
depends_on = None

SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", SCHEMA):
        raise ValueError("Invalid workflow schema")
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("SET LOCAL statement_timeout = '15s'")
    op.create_table(
        "jbk_sync_job_health",
        sa.Column("job_name", sa.String(64), primary_key=True),
        sa.Column("last_attempt_at", sa.DateTime(timezone=True)),
        sa.Column("last_success_at", sa.DateTime(timezone=True)),
        sa.Column("last_status", sa.String(8), nullable=False),
        sa.Column("last_error", sa.Text()),
        sa.Column("last_run_started_at", sa.DateTime(timezone=True)),
        sa.Column("last_run_completed_at", sa.DateTime(timezone=True)),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint(
            "last_status IN ('running', 'ok', 'failed')",
            name="ck_jbk_sync_job_health_status",
        ),
        schema=SCHEMA,
    )
    op.execute(
        f'GRANT SELECT, INSERT, UPDATE ON "{SCHEMA}".jbk_sync_job_health TO jinbankuai_app'
    )


def downgrade() -> None:
    op.drop_table("jbk_sync_job_health", schema=SCHEMA)
