"""专项会议新流程事实台账；历史不合成新结论。"""
import os
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "20261120_0026"
down_revision = "20261117_0025"
branch_labels = None
depends_on = None
SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "workflow_version" not in {c["name"] for c in inspector.get_columns("jbk_style", schema=SCHEMA)}:
        op.add_column("jbk_style", sa.Column("workflow_version", sa.Integer(), nullable=False, server_default="1"), schema=SCHEMA)
    if not inspector.has_table("jbk_workflow_node", schema=SCHEMA):
        op.create_table("jbk_workflow_node",
            sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
            sa.Column("style_id", sa.BigInteger(), nullable=False), sa.Column("node", sa.String(32), nullable=False),
            sa.Column("status", sa.String(16), nullable=False), sa.Column("revision", sa.Integer(), nullable=False),
            sa.Column("entered_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("clock_started_at", sa.DateTime(timezone=True)), sa.Column("completed_at", sa.DateTime(timezone=True)),
            sa.Column("actor", postgresql.JSONB()), sa.Column("data", postgresql.JSONB()),
            sa.UniqueConstraint("style_id", "node", name="uq_jbk_workflow_node"), schema=SCHEMA)
    if not inspector.has_table("jbk_workflow_event", schema=SCHEMA):
        op.create_table("jbk_workflow_event",
            sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True), sa.Column("style_id", sa.BigInteger(), nullable=False),
            sa.Column("request_id", sa.String(64), nullable=False), sa.Column("fingerprint", sa.String(64), nullable=False),
            sa.Column("node", sa.String(32), nullable=False), sa.Column("event_type", sa.String(32), nullable=False),
            sa.Column("revision", sa.Integer(), nullable=False), sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("recorded_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.Column("actor", postgresql.JSONB(), nullable=False), sa.Column("payload", postgresql.JSONB(), nullable=False),
            sa.Column("result", postgresql.JSONB(), nullable=False), sa.UniqueConstraint("request_id", name="uq_jbk_workflow_request"), schema=SCHEMA)
        op.create_index("ix_jbk_workflow_events_style", "jbk_workflow_event", ["style_id", "id"], schema=SCHEMA)
    # 修复抄送唯一键漏node；重复执行前检查真实列，保留NULLS NOT DISTINCT。
    constraint = next((c for c in sa.inspect(bind).get_unique_constraints("jbk_step_owner", schema=SCHEMA) if c["name"] == "uq_jbk_step_owner"), None)
    if constraint and "node" not in constraint["column_names"]:
        op.drop_constraint("uq_jbk_step_owner", "jbk_step_owner", schema=SCHEMA)
        constraint = None
    if not constraint:
        op.create_unique_constraint("uq_jbk_step_owner", "jbk_step_owner", ["scope", "style_no", "node", "step_code", "open_id"], schema=SCHEMA, postgresql_nulls_not_distinct=True)
    # 原配置另留历史身份，不将原审版时限/人员冒充新拆分环节。
    bind.execute(sa.text(f"update {SCHEMA}.jbk_node_days set node_no='03L' where node_no='03' and node_name='审版'"))
    old_third = bind.scalar(sa.text(f"select 1 from {SCHEMA}.jbk_node_days where node_no='03AL'"))
    if not old_third:
        bind.execute(sa.text(f"update {SCHEMA}.jbk_node_days set node_no='03AL', node_name='历史三方审版' where node_no='03A' and node_name='三方审版'"))
        bind.execute(sa.text(f"update {SCHEMA}.jbk_step_owner set node='历史三方审版' where node='三方审版'"))
    for no, name, hours in (("03", "资料收集", None), ("03A", "三方审版", None), ("03B", "审版结论", None),
                            ("08B", "条码预打", None), ("09A", "视觉制作", 48)):
        bind.execute(sa.text(f"insert into {SCHEMA}.jbk_node_days (node_no,node_name,days,hours,is_critical) values (:no,:name,null,:hours,false) on conflict (node_no) do nothing"), {"no": no, "name": name, "hours": hours})
    # 既定小时由真实事件起算；新流程不会继承旧父环节起算时间。
    bind.execute(sa.text(f"update {SCHEMA}.jbk_node_days set days=10,hours=240 where node_no in ('09','11')"))
    bind.execute(sa.text(f"grant select,insert,update,delete on {SCHEMA}.jbk_workflow_node, {SCHEMA}.jbk_workflow_event to jinbankuai_app"))
    bind.execute(sa.text(f"grant usage,select on sequence {SCHEMA}.jbk_workflow_node_id_seq, {SCHEMA}.jbk_workflow_event_id_seq to jinbankuai_app"))


def downgrade():
    raise RuntimeError("存在新业务事实，禁止自动删除台账或倒退历史；需要人工审计恢复")
