"""飞书通讯录：部门与人员

Revision ID: 20261106_0009
Revises: 20261106_0008
Create Date: 2026-11-09

jbk_department / jbk_person：登录身份、部门归属、通知收件人的底表。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0009"
down_revision: Union[str, None] = "20261106_0008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_department",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("open_department_id", sa.String(64), nullable=False),
        sa.Column("name", sa.String(128)),
        sa.Column("parent_open_department_id", sa.String(64)),
        sa.Column("member_count", sa.Integer()),
        sa.Column("synced_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("open_department_id", name="uq_jbk_department_open_id"),
        schema=SCHEMA,
    )
    op.create_table(
        "jbk_person",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("open_id", sa.String(64), nullable=False),
        sa.Column("name", sa.String(64)),
        sa.Column("avatar_url", sa.String(512)),
        sa.Column("department_ids", sa.JSON()),
        sa.Column("primary_department_id", sa.String(64)),
        sa.Column("status", sa.Integer()),
        sa.Column("synced_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("open_id", name="uq_jbk_person_open_id"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_person_primary_dept", "jbk_person", ["primary_department_id"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_person_primary_dept", table_name="jbk_person", schema=SCHEMA)
    op.drop_table("jbk_person", schema=SCHEMA)
    op.drop_table("jbk_department", schema=SCHEMA)
