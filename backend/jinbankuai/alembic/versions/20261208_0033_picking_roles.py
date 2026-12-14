"""Store operations marks and preserve decisions by source revision."""

import os
import re

import sqlalchemy as sa
from alembic import op

revision = "20261208_0033"
down_revision = "20261208_0032"
branch_labels = None
depends_on = None

SCHEMA = os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"
DECISION = "jbk_picking_decision"
REQUEST = "jbk_picking_request"
MARK = "jbk_picking_operations_mark"
SOURCE_UNIQUE = "uq_jbk_picking_decision_source"
VERSION_UNIQUE = "uq_jbk_picking_decision_source_revision"


def upgrade() -> None:
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", SCHEMA):
        raise ValueError("Invalid workflow schema")
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("SET LOCAL statement_timeout = '30s'")
    op.add_column(DECISION, sa.Column("remark", sa.Text()), schema=SCHEMA)
    op.create_unique_constraint(VERSION_UNIQUE, DECISION, ["source_key", "source_revision"], schema=SCHEMA)
    op.drop_constraint(SOURCE_UNIQUE, DECISION, type_="unique", schema=SCHEMA)
    op.create_table(
        MARK,
        sa.Column("source_key", sa.String(256), primary_key=True),
        sa.Column("source_revision", sa.BigInteger(), primary_key=True),
        sa.Column("actor_open_id", sa.String(64), primary_key=True),
        sa.Column("actor_name", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("remark", sa.Text()),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("kind IN ('demand', 'exclusive')", name="ck_jbk_picking_operations_kind"),
        schema=SCHEMA,
    )
    op.execute(f'GRANT SELECT, INSERT, UPDATE ON "{SCHEMA}".{MARK} TO jinbankuai_app')
    op.execute(f'''
        UPDATE "{SCHEMA}".{REQUEST} AS request
        SET decision_id = NULL
        FROM "{SCHEMA}".{DECISION} AS decision
        LEFT JOIN "{SCHEMA}".{REQUEST} AS latest ON latest.request_id = decision.request_id
        WHERE request.decision_id = decision.id AND request.request_id <> decision.request_id
          AND (NOT request.reused OR request.id < latest.id)
    ''')


def downgrade() -> None:
    op.create_unique_constraint(SOURCE_UNIQUE, DECISION, ["source_key"], schema=SCHEMA)
    op.drop_constraint(VERSION_UNIQUE, DECISION, type_="unique", schema=SCHEMA)
    op.drop_column(DECISION, "remark", schema=SCHEMA)
    op.drop_table(MARK, schema=SCHEMA)
