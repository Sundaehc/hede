"""让买手草稿/提报保留中台选定的供应商及当时显示值。"""
import os

from alembic import op
import sqlalchemy as sa

revision = "20261203_0029"
down_revision = "20261120_0028"
branch_labels = None
depends_on = None
SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade():
    op.create_table(
        "jbk_buyer_submission_supplier",
        sa.Column("draft_uuid", sa.String(64), primary_key=True),
        sa.Column("supplier_id", sa.String(19), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("factory_code", sa.Text()),
        sa.ForeignKeyConstraint(
            ["draft_uuid"], [f"{SCHEMA}.jbk_buyer_submission.draft_uuid"], ondelete="CASCADE",
        ),
        schema=SCHEMA,
    )


def downgrade():
    raise RuntimeError("供应商选择属于提报记录，不能自动丢弃。")
