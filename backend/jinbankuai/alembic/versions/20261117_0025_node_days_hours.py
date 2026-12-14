"""补 jbk_node_days.hours：标准小时

Revision ID: 20261117_0025
Revises: 20261117_0024
Create Date: 2026-11-17

正式库这一列是手工加的，迁移里一直没写，导致新建的测试 schema 缺列，
查询待停留时长时报 `字段 jbk_node_days.hours 不存在`。
这里补上，并把现有标准小时刷进去，保证新环境建出来和正式库一致。

标准小时和背景里的既定口径一致：采购没有标准工时，保持 null（永远不算超期）。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261117_0025"
down_revision: Union[str, None] = "20261117_0024"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"

# 节点编号 -> 标准小时；采购不给值
STANDARD_HOURS = {
    "01": 120,
    "02": 48,
    "03": 48,
    "03A": 72,
    "04": 24,
    "05": None,
    "08": 72,
    "08A": 72,
    "09": 168,
    "10": 240,
    "11": 24,
    "12": 24,
    "13": 24,
}


def upgrade() -> None:
    # 正式库这一列是历史上手工加的，直接 add_column 会 DuplicateColumn。
    # 先查 information_schema，没有才加，让正式库和新建环境都能跑过去。
    conn = op.get_bind()
    exists = conn.execute(
        sa.text(
            "select 1 from information_schema.columns "
            "where table_schema = :s and table_name = 'jbk_node_days' "
            "and column_name = 'hours'"
        ),
        {"s": SCHEMA},
    ).first()
    if not exists:
        op.add_column(
            "jbk_node_days",
            sa.Column("hours", sa.Numeric(10, 2), nullable=True),
            schema=SCHEMA,
        )
    for node_no, hours in STANDARD_HOURS.items():
        if hours is None:
            op.execute(
                f"update {SCHEMA}.jbk_node_days set hours = null where node_no = '{node_no}'"
            )
        else:
            op.execute(
                f"update {SCHEMA}.jbk_node_days set hours = {hours} where node_no = '{node_no}'"
            )


def downgrade() -> None:
    op.drop_column("jbk_node_days", "hours", schema=SCHEMA)
