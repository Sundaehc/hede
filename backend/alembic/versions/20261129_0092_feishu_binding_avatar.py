"""Add the Feishu avatar URL to account bindings already created at startup."""

from alembic import op


revision = "20261129_0092"
down_revision = "20261125_0091"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("ALTER TABLE IF EXISTS auth_feishu_bindings ADD COLUMN IF NOT EXISTS avatar_url TEXT")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("ALTER TABLE IF EXISTS auth_feishu_bindings DROP COLUMN IF EXISTS avatar_url")
