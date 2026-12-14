"""Identify a stocking submission by account and full submission time."""

import sqlalchemy as sa
from alembic import op

from jinbankuai.storage.models import SCHEMA

revision = "20261210_0036"
down_revision = "20261210_0035"
branch_labels = None
depends_on = None

TABLE = "jbk_stocking_request"
PRIMARY_KEY = "jbk_stocking_request_pkey"
RETRY_KEY = "uq_jbk_stocking_request_retry"
SUBMISSIONS = "ix_jbk_stocking_request_submissions"


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_unique_constraint(RETRY_KEY, TABLE, ["request_id", "line_no"], schema=SCHEMA)
    op.drop_constraint(PRIMARY_KEY, TABLE, type_="primary", schema=SCHEMA)
    op.create_primary_key(PRIMARY_KEY, TABLE, ["applicant_open_id", "submitted_at", "line_no"], schema=SCHEMA)
    op.create_index(SUBMISSIONS, TABLE, ["submitted_at", "applicant_open_id"], schema=SCHEMA,
                    postgresql_where=sa.text("line_no = 1"))


def downgrade() -> None:
    op.drop_index(SUBMISSIONS, table_name=TABLE, schema=SCHEMA)
    op.drop_constraint(PRIMARY_KEY, TABLE, type_="primary", schema=SCHEMA)
    op.create_primary_key(PRIMARY_KEY, TABLE, ["request_id", "line_no"], schema=SCHEMA)
    op.drop_constraint(RETRY_KEY, TABLE, type_="unique", schema=SCHEMA)
