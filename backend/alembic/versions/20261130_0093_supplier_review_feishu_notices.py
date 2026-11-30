"""Record delivery and retries for supplier review Feishu notifications."""

from alembic import op

from domain.supplier_change_schema import SUPPLIER_REVIEW_NOTICE_TABLE

revision = "20261130_0093"
down_revision = "20261129_0092"
branch_labels = None
depends_on = None


def upgrade() -> None:
    SUPPLIER_REVIEW_NOTICE_TABLE.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    SUPPLIER_REVIEW_NOTICE_TABLE.drop(op.get_bind(), checkfirst=True)
