"""人员字段保留飞书 ID 与头像

Revision ID: 20261106_0006
Revises: 20261106_0005
Create Date: 2026-11-09

jbk_style / jbk_task 加 owners JSON 列：
[{id, id_type, name, avatar_url}]，owner 字符串保留兼容。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0006"
down_revision: Union[str, None] = "20261106_0005"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.add_column("jbk_style", sa.Column("owners", sa.JSON(), nullable=True), schema=SCHEMA)
    op.add_column("jbk_task", sa.Column("owners", sa.JSON(), nullable=True), schema=SCHEMA)


def downgrade() -> None:
    op.drop_column("jbk_task", "owners", schema=SCHEMA)
    op.drop_column("jbk_style", "owners", schema=SCHEMA)
