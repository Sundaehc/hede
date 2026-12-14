"""工厂货号字段加长

Revision ID: 20261110_0017
Revises: 20261110_0016
Create Date: 2026-11-11

一个款多个颜色就是多个工厂货号，拼接后超过 64。改 256。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261110_0017"
down_revision: Union[str, None] = "20261110_0016"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.alter_column(
        "jbk_style",
        "factory_no",
        type_=sa.String(256),
        existing_type=sa.String(64),
        existing_nullable=True,
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.alter_column(
        "jbk_style",
        "factory_no",
        type_=sa.String(64),
        existing_type=sa.String(256),
        existing_nullable=True,
        schema=SCHEMA,
    )
