"""材质字段加长

Revision ID: 20261110_0016
Revises: 20261110_0015
Create Date: 2026-11-11

飞书主档的「材质」是一段多行描述：
  鞋面材质：织物+合成革+猪剖层革、织物+合成革+上层合成革/下层牛剖层革
  内里材质：织物
  大底材质：聚氨酯+TPU
  鞋垫材质：羊皮（石墨烯恒硕）
varchar(64) 装不下，改 256。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261110_0016"
down_revision: Union[str, None] = "20261110_0015"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.alter_column(
        "jbk_style",
        "material",
        type_=sa.String(256),
        existing_type=sa.String(64),
        existing_nullable=True,
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.alter_column(
        "jbk_style",
        "material",
        type_=sa.String(64),
        existing_type=sa.String(256),
        existing_nullable=True,
        schema=SCHEMA,
    )
