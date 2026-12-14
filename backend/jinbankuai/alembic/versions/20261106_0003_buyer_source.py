"""买手资料包接收表

Revision ID: 20261106_0003
Revises: 20261106_0002
Create Date: 2026-11-06

三张表：
- jbk_buyer_source：来源最新版本（source_key 唯一，event_id 去重）
- jbk_buyer_media：图片（source_key + sha256 去重）
- jbk_buyer_style_link：确认后的来源 -> 永久鞋 UUID 映射
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261106_0003"
down_revision: Union[str, None] = "20261106_0002"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

import os as _os

# 迁移也要跟着环境走：测试库用 JINBANKUAI_SCHEMA=jinbankuai_test，
# 不然跑测试迁移会直接建到正式 schema 上。
SCHEMA = _os.getenv("JINBANKUAI_SCHEMA") or "jinbankuai"


def upgrade() -> None:
    op.create_table(
        "jbk_buyer_source",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("source_key", sa.String(256), nullable=False),
        sa.Column("source_record_uuid", sa.String(64), nullable=False),
        sa.Column("source_revision", sa.BigInteger(), nullable=False, server_default="1"),
        sa.Column("event_id", sa.String(64), nullable=False),
        sa.Column("content_hash", sa.String(64), nullable=True),
        sa.Column("status", sa.String(32), nullable=True),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("requires_review", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("buyer_label", sa.String(128), nullable=True),
        sa.Column("buyer_text", sa.Text(), nullable=True),
        sa.Column("remark", sa.Text(), nullable=True),
        sa.Column("business_time_ms", sa.BigInteger(), nullable=True),
        sa.Column("record_created_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("record_updated_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("media_count", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("imported_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("source_key", name="uq_jbk_buyer_source_key"),
        sa.UniqueConstraint("event_id", name="uq_jbk_buyer_event_id"),
        schema=SCHEMA,
    )
    op.create_index("ix_jbk_buyer_source_status", "jbk_buyer_source", ["status", "active"], schema=SCHEMA)

    op.create_table(
        "jbk_buyer_media",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("source_key", sa.String(256), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("image_key", sa.String(128), nullable=True),
        sa.Column("mime_type", sa.String(64), nullable=True),
        sa.Column("byte_size", sa.BigInteger(), nullable=True),
        sa.Column("relative_path", sa.String(256), nullable=True),
        sa.UniqueConstraint("source_key", "sha256", name="uq_jbk_buyer_media_key"),
        schema=SCHEMA,
    )
    op.create_index("ix_jbk_buyer_media_source", "jbk_buyer_media", ["source_key"], schema=SCHEMA)

    op.create_table(
        "jbk_buyer_style_link",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("source_key", sa.String(256), nullable=False),
        sa.Column("permanent_style_id", sa.String(64), nullable=False),
        sa.Column("style_no", sa.String(32), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("confirmed_by", sa.String(64), nullable=True),
        sa.UniqueConstraint("source_key", name="uq_jbk_buyer_link_source"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_jbk_buyer_link_uuid", "jbk_buyer_style_link", ["permanent_style_id"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_index("ix_jbk_buyer_link_uuid", table_name="jbk_buyer_style_link", schema=SCHEMA)
    op.drop_table("jbk_buyer_style_link", schema=SCHEMA)
    op.drop_index("ix_jbk_buyer_media_source", table_name="jbk_buyer_media", schema=SCHEMA)
    op.drop_table("jbk_buyer_media", schema=SCHEMA)
    op.drop_index("ix_jbk_buyer_source_status", table_name="jbk_buyer_source", schema=SCHEMA)
    op.drop_table("jbk_buyer_source", schema=SCHEMA)
