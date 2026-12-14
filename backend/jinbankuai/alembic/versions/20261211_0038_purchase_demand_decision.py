"""Store the review outcome for each stocking request line."""

from alembic import op
import sqlalchemy as sa

from jinbankuai.config import get_settings

revision = "20261211_0038"
down_revision = "20261211_0037"
branch_labels = None
depends_on = None
SCHEMA = get_settings().jinbankuai_schema


def upgrade() -> None:
    op.create_table(
        "jbk_purchase_demand_decision",
        sa.Column("request_id", sa.Uuid(), primary_key=True),
        sa.Column("line_no", sa.Integer(), primary_key=True),
        sa.Column("decision", sa.String(8), nullable=False),
        sa.Column("reviewed_by", sa.BigInteger(), nullable=False),
        sa.Column("reviewer_name", sa.Text(), nullable=False),
        sa.Column("remark", sa.Text(), nullable=False),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("decision in ('approved', 'rejected')", name="ck_jbk_purchase_demand_decision"),
        sa.ForeignKeyConstraint(
            ("request_id", "line_no"), (f"{SCHEMA}.jbk_stocking_request.request_id", f"{SCHEMA}.jbk_stocking_request.line_no"),
            name="fk_jbk_purchase_demand_stocking_line",
        ),
        schema=SCHEMA,
    )
    op.execute(f"""
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jinbankuai_app') THEN
            GRANT SELECT, INSERT ON "{SCHEMA}".jbk_purchase_demand_decision TO jinbankuai_app;
          END IF;
        END $$
    """)


def downgrade() -> None:
    op.drop_table("jbk_purchase_demand_decision", schema=SCHEMA)
