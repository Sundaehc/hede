"""待选款同意结论

Revision ID: 20261106_0011
Revises: 20261106_0010
Create Date: 2026-11-10

jbk_picking_decision：来源 UUID -> 商品组选款通过结论，一条来源一份。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0011"
down_revision: Union[str, None] = "20261106_0010"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_picking_decision",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("source_key", sa.String(256), nullable=False),
        sa.Column("source_record_uuid", sa.String(64), nullable=False),
        sa.Column("permanent_style_id", sa.String(64), nullable=False),
        sa.Column("style_no", sa.String(32)),
        sa.Column("decision", sa.String(16), nullable=False, server_default="accept"),
        sa.Column("source_revision", sa.BigInteger(), nullable=False),
        sa.Column("request_id", sa.String(64), nullable=False),
        sa.Column("actor_type", sa.String(16), nullable=False),
        sa.Column("actor_open_id", sa.String(64)),
        sa.Column("actor_name", sa.String(64)),
        sa.Column("decided_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("source_key", name="uq_jbk_picking_decision_source"),
        sa.UniqueConstraint("request_id", name="uq_jbk_picking_decision_request"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_picking_decision_uuid",
        "jbk_picking_decision",
        ["permanent_style_id"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_jbk_picking_decision_uuid", table_name="jbk_picking_decision", schema=SCHEMA
    )
    op.drop_table("jbk_picking_decision", schema=SCHEMA)
