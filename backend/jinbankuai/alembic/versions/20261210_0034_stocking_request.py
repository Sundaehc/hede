"""Store submitted operations stocking request lines."""

import sqlalchemy as sa
from alembic import op

from jinbankuai.storage.models import SCHEMA

revision = "20261210_0034"
down_revision = "20261208_0033"
branch_labels = None
depends_on = None

TABLE = "jbk_stocking_request"


def upgrade() -> None:
    if SCHEMA not in {"jinbankuai", "jinbankuai_test"}:
        raise ValueError("Invalid workflow schema")
    op.create_table(
        TABLE,
        sa.Column("request_id", sa.Uuid(), primary_key=True),
        sa.Column("line_no", sa.Integer(), primary_key=True),
        sa.Column("channel", sa.String(16), nullable=False),
        sa.Column("category", sa.String(16), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("goods_no", sa.String(64), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("expected_arrival_date", sa.Date(), nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("applicant_open_id", sa.String(64), nullable=False),
        sa.Column("applicant_name", sa.Text(), nullable=False),
        sa.CheckConstraint("line_no > 0", name="ck_jbk_stocking_request_line_no"),
        sa.CheckConstraint("quantity > 0", name="ck_jbk_stocking_request_quantity"),
        schema=SCHEMA,
    )
    op.execute(f'GRANT SELECT, INSERT ON "{SCHEMA}".{TABLE} TO jinbankuai_app')


def downgrade() -> None:
    raise RuntimeError("备货申请属于业务记录，不能自动删除。")
