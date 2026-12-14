"""统一历史手工字段与迁移建库结构，不回填或改造业务时间。

Revision ID: 20261120_0027
Revises: 20261120_0026
"""
import os

from alembic import op
import sqlalchemy as sa

revision = "20261120_0027"
down_revision = "20261120_0026"
branch_labels = None
depends_on = None
SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade():
    bind = op.get_bind()
    bind.execute(sa.text("set local lock_timeout = '5s'"))
    bind.execute(sa.text("set local statement_timeout = '30s'"))
    inspector = sa.inspect(bind)
    quoted = bind.dialect.identifier_preparer.quote_schema(SCHEMA)
    hours = next(c for c in inspector.get_columns("jbk_node_days", schema=SCHEMA) if c["name"] == "hours")
    target = sa.Numeric(10, 2)
    if not (isinstance(hours["type"], sa.Numeric) and hours["type"].precision == 10 and hours["type"].scale == 2):
        if not isinstance(hours["type"], sa.Integer):
            raise RuntimeError("hours不是已核实的历史整数列，须人工核对，禁止盲目转换")
        oversized = bind.scalar(sa.text(f"select count(*) from {quoted}.jbk_node_days where abs(hours::numeric) >= 100000000"))
        if oversized:
            raise RuntimeError("hours超出既定精度，须核对原值；迁移不截断数据")
        op.alter_column("jbk_node_days", "hours", existing_type=hours["type"], type_=target,
                        postgresql_using="hours::numeric(10, 2)", schema=SCHEMA)
    critical = next(c for c in inspector.get_columns("jbk_node_days", schema=SCHEMA) if c["name"] == "is_critical")
    if critical.get("default") is None:
        op.alter_column("jbk_node_days", "is_critical", existing_type=sa.Boolean(), server_default=sa.false(), schema=SCHEMA)
    columns = {c["name"]: c for c in inspector.get_columns("jbk_style", schema=SCHEMA)}
    for name in ("created_at", "updated_at"):
        if columns[name]["nullable"]:
            missing = bind.scalar(sa.text(f"select count(*) from {quoted}.jbk_style where {name} is null"))
            if missing:
                raise RuntimeError(f"{name}存在未知历史时间，须人工核对；禁止用当前时间补造")
            op.alter_column("jbk_style", name, existing_type=columns[name]["type"], nullable=False, schema=SCHEMA)


def downgrade():
    raise RuntimeError("禁止自动恢复不一致结构或缩小精度；需要人工核对回退方案")
