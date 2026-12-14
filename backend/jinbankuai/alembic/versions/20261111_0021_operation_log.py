"""操作日志表

用户 2026-11-11：想要一个所有人的操作日志，谁在系统里干了什么。

Revision ID: 20261111_0021
Revises: 20261110_0020
Create Date: 2026-11-11

说明：autogenerate 顺带报了一堆模型与库的既有差异（NOT NULL、旧索引名），
本次不处理，只建操作日志表，避免误删 jbk_style 的身份号唯一索引。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261111_0021"
down_revision: Union[str, None] = "20261110_0020"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_operation_log",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("operator_open_id", sa.String(length=64), nullable=True),
        sa.Column("operator_name", sa.String(length=64), nullable=True),
        sa.Column("method", sa.String(length=8), nullable=False),
        sa.Column("path", sa.String(length=255), nullable=False),
        sa.Column("action", sa.String(length=64), nullable=True),
        sa.Column("target", sa.String(length=64), nullable=True),
        sa.Column("status_code", sa.Integer(), nullable=True),
        sa.Column("detail", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("client_ip", sa.String(length=64), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_oplog_created",
        "jbk_operation_log",
        ["created_at"],
        unique=False,
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_oplog_operator",
        "jbk_operation_log",
        ["operator_open_id", "created_at"],
        unique=False,
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_oplog_operator", table_name="jbk_operation_log", schema=SCHEMA)
    op.drop_index("ix_jbk_oplog_created", table_name="jbk_operation_log", schema=SCHEMA)
    op.drop_table("jbk_operation_log", schema=SCHEMA)
