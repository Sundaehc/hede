"""Sync inherited purchase execution standards when the product archive changes."""

from alembic import op

from domain.product_archive_identity_schema import _install_functions


revision = "20261211_0098"
down_revision = "20261210_0097"
branch_labels = None
depends_on = None


def upgrade() -> None:
    _install_functions(op.get_bind())


def downgrade() -> None:
    """Retain the compatible functions and execution standards already synced."""
