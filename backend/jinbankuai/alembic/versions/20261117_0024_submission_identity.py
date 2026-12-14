"""草稿提交时分配永久身份号

Revision ID: 20261117_0024
Revises: 20261117_0023
Create Date: 2026-11-17

用户 2026-11-13 / 2026-11-17：手动提报提交时就该有永久身份，
不然「同意选款」过不了身份校验，永远流转不到建档。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261117_0024"
down_revision: Union[str, None] = "20261117_0023"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.add_column(
        "jbk_buyer_submission",
        sa.Column("permanent_style_id", sa.String(64), nullable=True),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("jbk_buyer_submission", "permanent_style_id", schema=SCHEMA)
