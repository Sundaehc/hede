"""Add independent, transactional purchase review records and private file storage."""
import sqlalchemy as sa
from alembic import op
from jinbankuai.storage.models import SCHEMA
from jinbankuai.storage.purchase_schema_v1 import demand_tables

revision = "20261215_0040"
down_revision = "20261211_0039"
branch_labels = depends_on = None


def upgrade():
    if SCHEMA not in {"jinbankuai", "jinbankuai_test"}:
        raise ValueError("Invalid workflow schema")
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("SET LOCAL statement_timeout = '20s'")
    # Fail closed on partial upgrades or a different schema with the same version marker.
    op.execute(f'SELECT source_record_id, source_detail_ids FROM "{SCHEMA}".jbk_purchase_order LIMIT 0')
    op.execute(f'SELECT request_id, line_no, decision, reviewed_by, reviewer_name, remark, reviewed_at '
               f'FROM "{SCHEMA}".jbk_purchase_demand_decision LIMIT 0')
    for table in demand_tables(sa.MetaData(), SCHEMA):
        table.create(op.get_bind(), checkfirst=False)
        op.execute(f'REVOKE ALL ON TABLE "{SCHEMA}".{table.name} FROM PUBLIC')
        rights = 'SELECT, INSERT, UPDATE' if table.name == 'jbk_demand_step' else 'SELECT, INSERT'
        op.execute(f"""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jinbankuai_app') THEN
                    GRANT {rights} ON TABLE "{SCHEMA}".{table.name} TO jinbankuai_app;
                END IF;
            END $$
        """)


def downgrade():
    raise RuntimeError("需求单、审批轨迹和附件属于业务记录，禁止自动清除")
