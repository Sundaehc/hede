"""同意请求按 request_id 回读

Revision ID: 20261106_0013
Revises: 20261106_0012
Create Date: 2026-11-10

jbk_picking_request：request_id -> 结论的映射，支持同版本多个 request_id。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0013"
down_revision: Union[str, None] = "20261106_0012"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_picking_request",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("request_id", sa.String(64), nullable=False),
        sa.Column("source_key", sa.String(256), nullable=False),
        sa.Column("decision_id", sa.BigInteger()),
        sa.Column("reused", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("request_id", name="uq_jbk_picking_request_id"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_picking_request_source", "jbk_picking_request", ["source_key"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_picking_request_source", table_name="jbk_picking_request", schema=SCHEMA)
    op.drop_table("jbk_picking_request", schema=SCHEMA)
