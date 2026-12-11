"""Add display names to execution standard options."""

from alembic import op


revision = "20261210_0097"
down_revision = "20261207_0096"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE product_auxiliary_attributes "
        "ADD COLUMN IF NOT EXISTS attribute_display_name TEXT"
    )


def downgrade() -> None:
    op.drop_column("product_auxiliary_attributes", "attribute_display_name")
