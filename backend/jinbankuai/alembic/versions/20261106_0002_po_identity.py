"""采购单加 product_identity_id

Revision ID: 20261106_0002
Revises: 20261106_0001
Create Date: 2026-11-06

来源 public.inventory_details.product_identity_id，到货差异按它关联。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0002"
down_revision: Union[str, None] = "20261106_0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.add_column(
        "jbk_purchase_order",
        sa.Column("product_identity_id", sa.BigInteger()),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("jbk_purchase_order", "product_identity_id", schema=SCHEMA)
