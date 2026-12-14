"""baseline: jbk_* 六张表

Revision ID: 20261106_0001
Revises:
Create Date: 2026-11-06

对现有库执行时用 `alembic stamp head` 标记，不重复建表；
新环境执行 `alembic upgrade head` 从零建。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0001"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.execute(f"create schema if not exists {SCHEMA}")

    op.create_table(
        "jbk_style",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("style_no", sa.String(32), nullable=False),
        sa.Column("inner_no", sa.String(256)),
        sa.Column("brand_code", sa.String(32), nullable=False),
        sa.Column("buyer", sa.String(64)),
        sa.Column("factory", sa.String(128)),
        sa.Column("cost", sa.Numeric(18, 2)),
        sa.Column("channel", sa.String(32)),
        sa.Column("current_node", sa.String(32)),
        sa.Column("node_enter_time", sa.DateTime(timezone=True)),
        sa.Column("owner", sa.String(64)),
        sa.Column("flow_status", sa.String(16)),
        sa.Column("source_record_id", sa.String(64)),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("style_no", name="uq_jbk_style_no"),
        sa.Index("ix_jbk_style_node_status", "current_node", "flow_status"),
        sa.Index("ix_jbk_style_owner_status", "owner", "flow_status"),
        schema=SCHEMA,
    )

    op.create_table(
        "jbk_node_log",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("style_no", sa.String(32), nullable=False),
        sa.Column("from_node", sa.String(32)),
        sa.Column("to_node", sa.String(32)),
        sa.Column("change_time", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.String(32)),
        sa.Column("operator", sa.String(64)),
        sa.Column("remark", sa.Text()),
        sa.Index("ix_jbk_node_log_style_time", "style_no", "change_time"),
        schema=SCHEMA,
    )

    op.create_table(
        "jbk_task",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("source_task_id", sa.String(64)),
        sa.Column("style_no", sa.String(32), nullable=False),
        sa.Column("node", sa.String(32), nullable=False),
        sa.Column("role", sa.String(32)),
        sa.Column("owner", sa.String(64)),
        sa.Column("status", sa.String(16)),
        sa.Column("created_at_task", sa.DateTime(timezone=True)),
        sa.Column("done_at", sa.DateTime(timezone=True)),
        sa.Column("hours", sa.Numeric(10, 2)),
        sa.UniqueConstraint("source_task_id", name="uq_jbk_task_source_id"),
        sa.Index("ix_jbk_task_owner_status", "owner", "status"),
        sa.Index("ix_jbk_task_style", "style_no"),
        schema=SCHEMA,
    )

    op.create_table(
        "jbk_node_days",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("node_no", sa.String(8), nullable=False),
        sa.Column("node_name", sa.String(64), nullable=False),
        sa.Column("days", sa.Numeric(6, 1)),
        sa.Column("is_critical", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("remark", sa.Text()),
        sa.UniqueConstraint("node_no", name="uq_jbk_node_days_no"),
        schema=SCHEMA,
    )

    op.create_table(
        "jbk_purchase_order",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("po_no", sa.String(64)),
        sa.Column("style_no", sa.String(32)),
        sa.Column("supplier", sa.String(128)),
        sa.Column("order_date", sa.Date()),
        sa.Column("delivery_date", sa.Date()),
        sa.Column("qty", sa.Numeric(18, 2)),
        sa.Column("status", sa.String(16)),
        sa.Column("brand", sa.String(32)),
        sa.Column("source_id", sa.String(64)),
        sa.UniqueConstraint("source_id", name="uq_jbk_po_source_id"),
        sa.Index("ix_jbk_po_style", "style_no"),
        sa.Index("ix_jbk_po_delivery", "delivery_date"),
        schema=SCHEMA,
    )

    op.create_table(
        "jbk_arrival_diff",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("po_no", sa.String(64)),
        sa.Column("style_no", sa.String(32)),
        sa.Column("po_qty", sa.Numeric(18, 2)),
        sa.Column("arrived_qty", sa.Numeric(18, 2)),
        sa.Column("diff_qty", sa.Numeric(18, 2)),
        sa.Column("diff_type", sa.String(16)),
        sa.Index("ix_jbk_arrival_diff_style", "style_no"),
        schema=SCHEMA,
    )


def downgrade() -> None:
    for table in (
        "jbk_arrival_diff",
        "jbk_purchase_order",
        "jbk_node_days",
        "jbk_task",
        "jbk_node_log",
        "jbk_style",
    ):
        op.drop_table(table, schema=SCHEMA)
