"""款表补建档字段：工厂货号、材质

Revision ID: 20261110_0015
Revises: 20261106_0014
Create Date: 2026-11-10

建档草稿要填工厂货号和材质，款表原来没有这两列。
inner_no 是「内部货号」（04-01 编），跟工厂货号不是一回事。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261110_0015"
down_revision: Union[str, None] = "20261106_0014"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.add_column(
        "jbk_style",
        sa.Column("factory_no", sa.String(64), nullable=True),
        schema=SCHEMA,
    )
    op.add_column(
        "jbk_style",
        sa.Column("material", sa.String(64), nullable=True),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("jbk_style", "material", schema=SCHEMA)
    op.drop_column("jbk_style", "factory_no", schema=SCHEMA)
