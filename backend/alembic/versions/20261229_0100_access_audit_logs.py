"""Private access, search and login audit history."""

from alembic import op

from domain.operation_log_schema import ACCESS_AUDIT_TABLE

revision = "20261229_0100"
down_revision = "20261222_0099"
branch_labels = None
depends_on = None


def upgrade() -> None:
    ACCESS_AUDIT_TABLE.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    ACCESS_AUDIT_TABLE.drop(op.get_bind(), checkfirst=True)
