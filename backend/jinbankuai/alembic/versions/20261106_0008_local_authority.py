"""系统内流转标记：local_updated_at

Revision ID: 20261106_0008
Revises: 20261106_0007
Create Date: 2026-11-09

款在系统内被推进/导入后置 local_updated_at，飞书同步据此跳过节点字段，
避免把系统内的流程覆盖回去。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0008"
down_revision: Union[str, None] = "20261106_0007"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.add_column(
        "jbk_style",
        sa.Column("local_updated_at", sa.DateTime(timezone=True), nullable=True),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("jbk_style", "local_updated_at", schema=SCHEMA)
