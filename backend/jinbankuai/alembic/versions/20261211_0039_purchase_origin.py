"""Keep Hede document and detail identifiers in the derived purchase snapshot."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from jinbankuai.config import get_settings

revision = "20261211_0039"
down_revision = "20261211_0038"
branch_labels = None
depends_on = None
SCHEMA = get_settings().jinbankuai_schema
TABLE = "jbk_purchase_order"


def upgrade() -> None:
    op.add_column(TABLE, sa.Column("source_record_id", sa.BigInteger()), schema=SCHEMA)
    op.add_column(TABLE, sa.Column("source_detail_ids", JSONB()), schema=SCHEMA)
    op.alter_column(TABLE, "source_id", existing_type=sa.String(64), type_=sa.Text(), schema=SCHEMA)
    op.add_column("jbk_sync_job_health", sa.Column("style_checks", JSONB()), schema=SCHEMA)


def downgrade() -> None:
    op.drop_column("jbk_sync_job_health", "style_checks", schema=SCHEMA)
    op.drop_column(TABLE, "source_detail_ids", schema=SCHEMA)
    op.drop_column(TABLE, "source_record_id", schema=SCHEMA)
    # Older readers accept TEXT and a narrowing conversion could discard a source key.
