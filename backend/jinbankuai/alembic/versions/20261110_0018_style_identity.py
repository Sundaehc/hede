"""款表补永久身份号

Revision ID: 20261110_0018
Revises: 20261110_0017
Create Date: 2026-11-11

用户 2026-11-11：款进系统就该自动分配永久身份号。

原来身份号只存在 jbk_buyer_style_link（来源 → 身份号），
飞书主档进来的款没有走过选款，所以 297 款一个号都没有。
款表补 permanent_style_id，作为身份号的权威存储。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261110_0018"
down_revision: Union[str, None] = "20261110_0017"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.add_column(
        "jbk_style",
        sa.Column("permanent_style_id", sa.String(64), nullable=True),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_style_permanent_style_id",
        "jbk_style",
        ["permanent_style_id"],
        schema=SCHEMA,
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_style_permanent_style_id", table_name="jbk_style", schema=SCHEMA)
    op.drop_column("jbk_style", "permanent_style_id", schema=SCHEMA)
