"""Store per-account page access overrides."""

from alembic import op
from sqlalchemy import inspect

from domain.auth_schema import AUTH_PAGE_ACCESS_TABLE, AUTH_USER_TABLE


revision = "20261204_0095"
down_revision = "20261203_0094"
branch_labels = None
depends_on = None


def upgrade() -> None:
    connection = op.get_bind()
    # Fresh installations initialize the auth tables on first backend startup.
    if inspect(connection).has_table(AUTH_USER_TABLE.name):
        AUTH_PAGE_ACCESS_TABLE.create(connection, checkfirst=True)


def downgrade() -> None:
    AUTH_PAGE_ACCESS_TABLE.drop(op.get_bind(), checkfirst=True)
