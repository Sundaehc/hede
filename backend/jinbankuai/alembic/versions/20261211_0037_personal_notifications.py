"""Persist personal Feishu subscriptions and pending deliveries."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from jinbankuai.storage.models import SCHEMA

revision = "20261211_0037"
down_revision = "20261210_0036"
branch_labels = None
depends_on = None

PREFS = "jbk_notification_preference"
DELIVERY = "jbk_notification_delivery"


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        PREFS,
        sa.Column("open_id", sa.String(64), primary_key=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("preferences", JSONB(), nullable=False),
        sa.Column("observed_state", JSONB(), nullable=False),
        schema=SCHEMA,
    )
    op.create_table(
        DELIVERY,
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("open_id", sa.String(64), sa.ForeignKey(f"{SCHEMA}.{PREFS}.open_id", ondelete="CASCADE"),
                  nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("payload", JSONB(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True)),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("outcome", sa.String(16)),
        sa.Column("error_code", sa.String(32)),
        sa.Column("sent_at", sa.DateTime(timezone=True)),
        sa.Column("message_id", sa.String(128)),
        schema=SCHEMA,
    )
    op.create_index("ix_jbk_notification_ready", DELIVERY, ["next_attempt_at"], schema=SCHEMA,
                    postgresql_where=sa.text("next_attempt_at IS NOT NULL"))
    op.create_index("ix_jbk_notification_recipient", DELIVERY, ["open_id", "next_attempt_at"], schema=SCHEMA)


def downgrade() -> None:
    op.drop_table(DELIVERY, schema=SCHEMA)
    op.drop_table(PREFS, schema=SCHEMA)
