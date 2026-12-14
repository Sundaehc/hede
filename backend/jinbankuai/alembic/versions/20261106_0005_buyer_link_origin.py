"""买手身份加来源方式审计

Revision ID: 20261106_0005
Revises: 20261106_0004
Create Date: 2026-11-07

assignment_mode：automatic_import / automatic_backfill / manual
human_review_performed：是否人工复核过，自动分号不伪装成人工
存量 1,436 条由过渡工具经 confirm 回填，标 automatic_backfill。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0005"
down_revision: Union[str, None] = "20261106_0004"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.add_column(
        "jbk_buyer_style_link",
        sa.Column("assignment_mode", sa.String(32), nullable=False, server_default="manual"),
        schema=SCHEMA,
    )
    op.add_column(
        "jbk_buyer_style_link",
        sa.Column(
            "human_review_performed", sa.Boolean(), nullable=False, server_default=sa.text("false")
        ),
        schema=SCHEMA,
    )
    op.execute(
        f"update {SCHEMA}.jbk_buyer_style_link set assignment_mode = 'automatic_backfill' "
        "where assignment_mode = 'manual'"
    )


def downgrade() -> None:
    op.drop_column("jbk_buyer_style_link", "human_review_performed", schema=SCHEMA)
    op.drop_column("jbk_buyer_style_link", "assignment_mode", schema=SCHEMA)
