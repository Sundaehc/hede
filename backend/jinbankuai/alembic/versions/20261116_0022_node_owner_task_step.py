"""节点负责人 + 待办挂到具体步骤

用户 2026-11-16：一个节点下只有一个步骤时，等于这个步骤的功能和负责人挪到节点上；
有多个步骤时，节点自己有一个负责人（只用于飞书抄送状态通知），
下面各步骤照常做待办、照常安排负责人。

为此需要两处结构变化：

1. jbk_step_owner.step_code 允许为空。
   step_code 为空 = 节点级负责人。
   唯一约束改成 NULLS NOT DISTINCT，否则同一个节点能插进多条同样的 NULL 配置。

2. jbk_task 加 step 列。
   多步骤节点的待办要落在这个节点下的某个具体步骤上；
   单步骤节点和没有步骤的节点，step 为空，待办就是整节点级别。

Revision ID: 20261116_0022
Revises: 20261111_0021
Create Date: 2026-11-16
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261116_0022"
down_revision: Union[str, None] = "20261111_0021"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.alter_column(
        "jbk_step_owner", "step_code",
        existing_type=sa.String(length=16), nullable=True, schema=SCHEMA,
    )

    # 唯一约束重建：不加 NULLS NOT DISTINCT 的话 NULL 之间不算冲突
    op.execute(f"ALTER TABLE {SCHEMA}.jbk_step_owner DROP CONSTRAINT uq_jbk_step_owner")
    op.execute(
        f"ALTER TABLE {SCHEMA}.jbk_step_owner ADD CONSTRAINT uq_jbk_step_owner "
        "UNIQUE NULLS NOT DISTINCT (scope, style_no, step_code, open_id)"
    )

    op.add_column(
        "jbk_task",
        sa.Column("step", sa.String(length=32), nullable=True, comment="节点下的小步骤；空表示整节点"),
        schema=SCHEMA,
    )
    op.create_index("ix_jbk_task_step", "jbk_task", ["step"], schema=SCHEMA)


def downgrade() -> None:
    op.drop_index("ix_jbk_task_step", table_name="jbk_task", schema=SCHEMA)
    op.drop_column("jbk_task", "step", schema=SCHEMA)

    op.execute(f"ALTER TABLE {SCHEMA}.jbk_step_owner DROP CONSTRAINT uq_jbk_step_owner")
    # 回退前先清掉节点级配置，否则 step_code 加不回 NOT NULL
    op.execute(f"DELETE FROM {SCHEMA}.jbk_step_owner WHERE step_code IS NULL")
    op.execute(
        f"ALTER TABLE {SCHEMA}.jbk_step_owner ADD CONSTRAINT uq_jbk_step_owner "
        "UNIQUE (scope, style_no, step_code, open_id)"
    )
    op.alter_column(
        "jbk_step_owner", "step_code",
        existing_type=sa.String(length=16), nullable=False, schema=SCHEMA,
    )
