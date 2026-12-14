"""永久身份号绑定正式款号

Revision ID: 20261106_0012
Revises: 20261106_0011
Create Date: 2026-11-10

jbk_style_binding：UUID -> 款号的绑定历史，改号/合并不删旧记录。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0012"
down_revision: Union[str, None] = "20261106_0011"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_style_binding",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("permanent_style_id", sa.String(64), nullable=False),
        sa.Column("style_no", sa.String(32), nullable=False),
        sa.Column("action", sa.String(16), nullable=False, server_default="bind"),
        sa.Column("operator", sa.String(64)),
        sa.Column("remark", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint(
            "permanent_style_id", "style_no", "action", name="uq_jbk_style_binding"
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_style_binding_uuid", "jbk_style_binding", ["permanent_style_id"], schema=SCHEMA
    )
    op.create_index(
        "ix_jbk_style_binding_style", "jbk_style_binding", ["style_no"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_style_binding_style", table_name="jbk_style_binding", schema=SCHEMA)
    op.drop_index("ix_jbk_style_binding_uuid", table_name="jbk_style_binding", schema=SCHEMA)
    op.drop_table("jbk_style_binding", schema=SCHEMA)
