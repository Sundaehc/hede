"""Record processed Feishu offboarding events for retry deduplication."""

from alembic import op

from domain.auth_schema import AUTH_FEISHU_OFFBOARDING_EVENTS


revision = "20261207_0096"
down_revision = "20261204_0095"
branch_labels = None
depends_on = None


def upgrade() -> None:
    AUTH_FEISHU_OFFBOARDING_EVENTS.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    AUTH_FEISHU_OFFBOARDING_EVENTS.drop(op.get_bind(), checkfirst=True)
