"""买手图片加当前/历史标记

Revision ID: 20261106_0004
Revises: 20261106_0003
Create Date: 2026-11-06

is_current：当前来源版本引用的图片为 true，被删或换掉的置 false。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0004"
down_revision: Union[str, None] = "20261106_0003"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.add_column(
        "jbk_buyer_media",
        sa.Column("is_current", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_buyer_media_current",
        "jbk_buyer_media",
        ["source_key", "is_current"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_buyer_media_current", table_name="jbk_buyer_media", schema=SCHEMA)
    op.drop_column("jbk_buyer_media", "is_current", schema=SCHEMA)
