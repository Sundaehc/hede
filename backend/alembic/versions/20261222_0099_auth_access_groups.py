"""Named page permission groups and account memberships."""

from alembic import op
from sqlalchemy import inspect

from domain.auth_schema import AUTH_ACCESS_GROUP_TABLE, AUTH_GROUP_MEMBER_TABLE, AUTH_USER_TABLE

revision = "20261222_0099"
down_revision = "20261211_0098"
branch_labels = None
depends_on = None


def upgrade() -> None:
    connection = op.get_bind()
    if inspect(connection).has_table(AUTH_USER_TABLE.name):
        AUTH_ACCESS_GROUP_TABLE.create(connection, checkfirst=True)
        AUTH_GROUP_MEMBER_TABLE.create(connection, checkfirst=True)


def downgrade() -> None:
    AUTH_GROUP_MEMBER_TABLE.drop(op.get_bind(), checkfirst=True)
    AUTH_ACCESS_GROUP_TABLE.drop(op.get_bind(), checkfirst=True)
