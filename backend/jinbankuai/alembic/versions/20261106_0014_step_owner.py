"""小环节负责人配置

Revision ID: 20261106_0014
Revises: 20261106_0013
Create Date: 2026-11-10

jbk_step_owner：默认负责人（scope=default）+ 单款覆盖（scope=style）。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0014"
down_revision: Union[str, None] = "20261106_0013"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_step_owner",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("scope", sa.String(16), nullable=False, server_default="default"),
        sa.Column("style_no", sa.String(32)),
        sa.Column("step_code", sa.String(16), nullable=False),
        sa.Column("node", sa.String(32), nullable=False),
        sa.Column("open_id", sa.String(64), nullable=False),
        sa.Column("person_name", sa.String(64)),
        sa.Column("updated_by", sa.String(64)),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint(
            "scope", "style_no", "step_code", "open_id", name="uq_jbk_step_owner"
        ),
        schema=SCHEMA,
    )
    op.create_index("ix_jbk_step_owner_code", "jbk_step_owner", ["step_code"], schema=SCHEMA)
    op.create_index(
        "ix_jbk_step_owner_style", "jbk_step_owner", ["scope", "style_no"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_step_owner_style", table_name="jbk_step_owner", schema=SCHEMA)
    op.drop_index("ix_jbk_step_owner_code", table_name="jbk_step_owner", schema=SCHEMA)
    op.drop_table("jbk_step_owner", schema=SCHEMA)
