"""建档提交幂等表

Revision ID: 20261110_0019
Revises: 20261110_0018
Create Date: 2026-11-11

前端要求：建档保存要能按 request_id 回读，重复提交同一笔不重复建档。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261110_0019"
down_revision: Union[str, None] = "20261110_0018"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_archive_request",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("request_id", sa.String(64), nullable=False),
        sa.Column("source_key", sa.String(256), nullable=False),
        sa.Column("source_record_uuid", sa.String(64), nullable=False),
        sa.Column("source_revision", sa.Integer(), nullable=False),
        sa.Column("permanent_style_id", sa.String(64)),
        sa.Column("style_no", sa.String(32), nullable=False),
        sa.Column("node", sa.String(32)),
        sa.Column("node_moved", sa.Boolean(), server_default=sa.text("false")),
        sa.Column("steps_done", sa.JSON()),
        sa.Column("operator", sa.String(64)),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "uq_jbk_archive_request_request_id",
        "jbk_archive_request",
        ["request_id"],
        schema=SCHEMA,
        unique=True,
    )
    op.create_index(
        "ix_jbk_archive_request_source_key",
        "jbk_archive_request",
        ["source_key"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_archive_request_source_key", table_name="jbk_archive_request", schema=SCHEMA)
    op.drop_index("uq_jbk_archive_request_request_id", table_name="jbk_archive_request", schema=SCHEMA)
    op.drop_table("jbk_archive_request", schema=SCHEMA)
