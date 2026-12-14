"""买手手动提报草稿表

Revision ID: 20261117_0023
Revises: 20261116_0022
Create Date: 2026-11-17

用户 2026-11-13：买手手动提报要能先存草稿，提交后才进待选款。
草稿和自动采集的 jbk_buyer_source 分开存，提交成功才生成来源。
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261117_0023"
down_revision: Union[str, None] = "20261116_0022"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_buyer_submission",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("draft_uuid", sa.String(64), nullable=False),
        sa.Column("title", sa.String(200), nullable=True),
        sa.Column("text", sa.Text(), nullable=True),
        sa.Column(
            "media_sha256",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("revision", sa.BigInteger(), nullable=False, server_default="1"),
        sa.Column("state", sa.String(16), nullable=False, server_default="draft"),
        sa.Column("created_open_id", sa.String(64), nullable=False),
        sa.Column("created_name", sa.String(128), nullable=True),
        sa.Column("created_avatar", sa.String(512), nullable=True),
        sa.Column("updated_open_id", sa.String(64), nullable=True),
        sa.Column("updated_name", sa.String(128), nullable=True),
        sa.Column("submitted_open_id", sa.String(64), nullable=True),
        sa.Column("submitted_name", sa.String(128), nullable=True),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("request_id", sa.String(64), nullable=True),
        sa.Column("source_key", sa.String(256), nullable=True),
        sa.Column("source_record_uuid", sa.String(64), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("draft_uuid", name="uq_jbk_buyer_submission_uuid"),
        sa.UniqueConstraint("request_id", name="uq_jbk_buyer_submission_request"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_buyer_submission_owner",
        "jbk_buyer_submission",
        ["created_open_id", "state"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_jbk_buyer_submission_owner", table_name="jbk_buyer_submission", schema=SCHEMA
    )
    op.drop_table("jbk_buyer_submission", schema=SCHEMA)
