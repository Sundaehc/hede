"""买手选款表：「商品下单及选款」

Revision ID: 20261106_0010
Revises: 20261106_0009
Create Date: 2026-11-10

jbk_selection：01–07 节点前置数据（工厂货号、买手、材质、审批、下单数量）。
每条记录分配 permanent_style_id，与已建档款共用同一身份号。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0010"
down_revision: Union[str, None] = "20261106_0009"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_selection",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("source_key", sa.String(256), nullable=False),
        sa.Column("permanent_style_id", sa.String(64)),
        sa.Column("factory_no", sa.String(64)),
        sa.Column("style_no", sa.String(32)),
        sa.Column("buyer", sa.String(64)),
        sa.Column("category", sa.String(64)),
        sa.Column("channel", sa.String(64)),
        sa.Column("material", sa.Text()),
        sa.Column("colors", sa.String(128)),
        sa.Column("cost", sa.Numeric(18, 2)),
        sa.Column("cost_by_color", sa.Text()),
        sa.Column("approval_1", sa.String(32)),
        sa.Column("approval_2", sa.String(32)),
        sa.Column("audit_status", sa.String(32)),
        sa.Column("approval_remark", sa.Text()),
        sa.Column("price_confirm", sa.String(32)),
        sa.Column("price_remark", sa.Text()),
        sa.Column("order_confirm", sa.String(32)),
        sa.Column("final_order", sa.String(32)),
        sa.Column("demand_qty", sa.Text()),
        sa.Column("total_qty", sa.Numeric(18, 2)),
        sa.Column("ops_selection", sa.String(64)),
        sa.Column("order_advice", sa.Text()),
        sa.Column("mold_invest", sa.String(128)),
        sa.Column("lead_time", sa.String(128)),
        sa.Column("data_status", sa.String(32)),
        sa.Column("buyer_text", sa.Text()),
        sa.Column("remark", sa.Text()),
        sa.Column("source_record_id", sa.String(64)),
        sa.Column("record_created_at", sa.DateTime(timezone=True)),
        sa.Column("synced_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("source_key", name="uq_jbk_selection_source_key"),
        schema=SCHEMA,
    )
    op.create_index("ix_jbk_selection_factory_no", "jbk_selection", ["factory_no"], schema=SCHEMA)
    op.create_index(
        "ix_jbk_selection_uuid", "jbk_selection", ["permanent_style_id"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_selection_uuid", table_name="jbk_selection", schema=SCHEMA)
    op.drop_index("ix_jbk_selection_factory_no", table_name="jbk_selection", schema=SCHEMA)
    op.drop_table("jbk_selection", schema=SCHEMA)
