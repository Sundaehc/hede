"""Store Feishu job titles separately from workflow and contact records."""

import os

from alembic import op
import sqlalchemy as sa

revision = "20261204_0031"
down_revision = "20261203_0030"
branch_labels = None
depends_on = None
SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # The table may have been prepared independently of the workflow release.
    op.create_table(
        "jbk_person_job_title",
        sa.Column("open_id", sa.String(64), primary_key=True),
        sa.Column("job_title", sa.Text()),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["open_id"], [f"{SCHEMA}.jbk_person.open_id"], ondelete="CASCADE"),
        schema=SCHEMA,
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_table("jbk_person_job_title", schema=SCHEMA)
