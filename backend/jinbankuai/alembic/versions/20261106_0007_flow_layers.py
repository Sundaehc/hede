"""流程分层：主节点收敛 + 动作/检查点 + 单据

Revision ID: 20261106_0007
Revises: 20261106_0006
Create Date: 2026-11-09

1. 新建 jbk_style_step（款 × 主节点 × 动作状态）和 jbk_document（单据）。
2. 旧 18 节点名映射到新 16 个主节点：style.current_node、task.node、
   node_log.from_node/to_node。
3. node_days 合并重复、补缺失节点。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0007"
down_revision: Union[str, None] = "20261106_0006"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"

# 旧节点名 -> 新主节点名
LEGACY_MAP = {
    "买手选款": "买手收板",
    "判断要不要": "判断要不要",
    "审版": "审版",
    "正式建档": "正式建档",
    "配码": "数量配码",
    "下单": "下单",
    "采购单": "采购单入系统",
    "到货": "到货",
    "确认样": "试穿确认",
    "试穿样": "试穿确认",
    "拍照样": "拍摄",
    "拍摄排期": "拍摄",
    "拍摄出图": "拍摄",
    "定价": "定价",
    "渠道上架": "入库上架",
    "渠道预计上架": "入库上架",
    "渠道实际上架": "销售",
    "完成": "销售",
}

# 新主节点：node_no, node_name
MAIN_NODES = [
    ("01", "买手收板"),
    ("02", "判断要不要"),
    ("03", "审版"),
    ("04", "正式建档"),
    ("05", "数量配码"),
    ("06", "下单"),
    ("07", "采购单入系统"),
    ("08", "试穿确认"),
    ("09", "拍摄"),
    ("10", "定价"),
    ("11", "到货"),
    ("12", "质检"),
    ("13", "入库上架"),
    ("14", "销售"),
    ("15", "库存"),
    ("16", "售后工单"),
]


def upgrade() -> None:
    op.create_table(
        "jbk_style_step",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("style_no", sa.String(32), nullable=False),
        sa.Column("node", sa.String(32), nullable=False),
        sa.Column("step", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="待处理"),
        sa.Column("done_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("operator", sa.String(64), nullable=True),
        sa.Column("remark", sa.Text(), nullable=True),
        sa.UniqueConstraint("style_no", "node", "step", name="uq_jbk_style_step"),
        schema=SCHEMA,
    )
    op.create_index("ix_jbk_style_step_node", "jbk_style_step", ["node", "status"], schema=SCHEMA)

    op.create_table(
        "jbk_document",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("style_no", sa.String(32), nullable=False),
        sa.Column("doc_type", sa.String(16), nullable=False),
        sa.Column("doc_no", sa.String(64), nullable=True),
        sa.Column("data", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("operator", sa.String(64), nullable=True),
        sa.UniqueConstraint("style_no", "doc_type", name="uq_jbk_document"),
        schema=SCHEMA,
    )
    op.create_index("ix_jbk_document_type", "jbk_document", ["doc_type"], schema=SCHEMA)

    for old, new in LEGACY_MAP.items():
        if old == new:
            continue
        op.execute(
            f"update {SCHEMA}.jbk_style set current_node = '{new}' where current_node = '{old}'"
        )
        op.execute(f"update {SCHEMA}.jbk_task set node = '{new}' where node = '{old}'")
        op.execute(
            f"update {SCHEMA}.jbk_node_log set from_node = '{new}' where from_node = '{old}'"
        )
        op.execute(f"update {SCHEMA}.jbk_node_log set to_node = '{new}' where to_node = '{old}'")

    # node_days：原 18 行全旧名、days 全空，直接重建 16 个主节点
    op.execute(f"delete from {SCHEMA}.jbk_node_days")
    for no, name in MAIN_NODES:
        op.execute(
            f"insert into {SCHEMA}.jbk_node_days (node_no, node_name, days, is_critical, remark) "
            f"values ('{no}', '{name}', null, true, null)"
        )


def downgrade() -> None:
    op.execute(f"delete from {SCHEMA}.jbk_node_days")
    for no, name in [
        ("01", "买手选款"), ("02", "判断要不要"), ("03", "审版"), ("04", "正式建档"),
        ("05", "配码"), ("06", "下单"), ("07", "采购单"), ("08", "到货"),
        ("11", "确认样"), ("12", "试穿样"), ("13", "拍照样"), ("14", "定价"),
        ("15", "拍摄排期"), ("16", "拍摄出图"), ("17", "渠道上架"),
        ("18", "渠道预计上架"), ("19", "渠道实际上架"), ("20", "完成"),
    ]:
        op.execute(
            f"insert into {SCHEMA}.jbk_node_days (node_no, node_name, days, is_critical, remark) "
            f"values ('{no}', '{name}', null, true, null)"
        )
    for old, new in LEGACY_MAP.items():
        if old == new:
            continue
        op.execute(
            f"update {SCHEMA}.jbk_style set current_node = '{old}' where current_node = '{new}'"
        )
        op.execute(f"update {SCHEMA}.jbk_task set node = '{old}' where node = '{new}'")
    op.drop_index("ix_jbk_document_type", table_name="jbk_document", schema=SCHEMA)
    op.drop_table("jbk_document", schema=SCHEMA)
    op.drop_index("ix_jbk_style_step_node", table_name="jbk_style_step", schema=SCHEMA)
    op.drop_table("jbk_style_step", schema=SCHEMA)
