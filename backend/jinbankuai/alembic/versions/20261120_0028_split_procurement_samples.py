"""独立QC、试穿、签署确认样配置身份；不复制历史步骤状态/负责人/时限。"""
import os

from alembic import op
import sqlalchemy as sa

revision = "20261120_0028"
down_revision = "20261120_0027"
branch_labels = None
depends_on = None
SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade():
    bind = op.get_bind()
    for no, name in (("07", "登记QC"), ("07A", "试穿"), ("07B", "签署确认样")):
        existing = bind.scalar(sa.text(f'select node_name from "{SCHEMA}".jbk_node_days where node_no=:no'), {"no": no})
        if existing is not None and existing != name:
            raise RuntimeError(f"新编号{no}已被其他环节使用，须核对后再迁移")
        bind.execute(sa.text(f'insert into "{SCHEMA}".jbk_node_days (node_no,node_name,days,hours,is_critical) '
                             'values (:no,:name,null,null,false) on conflict (node_no) do nothing'),
                     {"no": no, "name": name})


def downgrade():
    raise RuntimeError("新环节已有业务事实时不可自动删配置或合回旧步骤；需要人工审计")
