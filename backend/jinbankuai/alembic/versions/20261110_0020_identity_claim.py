"""认领记录表

Revision ID: 20261110_0020
Revises: 20261110_0019
Create Date: 2026-11-11

用户 2026-11-11：建档绑定身份号相当于认领，认领能撤回且不限时间。
每次认领/撤回都留一条，能查是谁什么时候改的。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261110_0020"
down_revision: Union[str, None] = "20261110_0019"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_identity_claim",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("permanent_style_id", sa.String(64), nullable=False),
        sa.Column("style_no", sa.String(32)),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("previous_style_no", sa.String(32)),
        sa.Column("operator", sa.String(64)),
        sa.Column("reason", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_identity_claim_pid",
        "jbk_identity_claim",
        ["permanent_style_id"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_identity_claim_pid", table_name="jbk_identity_claim", schema=SCHEMA)
    op.drop_table("jbk_identity_claim", schema=SCHEMA)
