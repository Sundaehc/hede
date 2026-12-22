"""Frozen purchase-demand schema for migration 0040. Later changes require a new migration."""
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB


def demand_tables(meta, schema):
    def col(name, kind, **opts):
        return sa.Column(name, kind, nullable=False, **opts)

    instant = sa.DateTime(timezone=True)
    action = sa.Table(
        "jbk_demand_action", meta,
        col("request_id", sa.Uuid, primary_key=True), col("source_request_id", sa.Uuid),
        col("kind", sa.String(16)), col("fingerprint", sa.String(64)), col("actor_id", sa.String(64)),
        col("actor_name", sa.Text), sa.Column("avatar", sa.Text), col("occurred_at", instant),
        col("action", sa.String(16)), col("note", sa.Text), col("receipt", JSONB),
        sa.CheckConstraint("(kind in ('submission','confirmation') and action in ('submit','reject')) or "
                           "(kind in ('create','upload') and action=kind)"),
        sa.Index("ix_jbk_demand_action_source", "source_request_id", "occurred_at"), schema=schema,
    )
    manual = sa.Table(
        "jbk_demand_manual", meta,
        sa.Column("request_id", sa.Uuid, sa.ForeignKey(action.c.request_id), primary_key=True),
        col("line_no", sa.Integer, primary_key=True), col("applicant_open_id", sa.String(64)),
        col("applicant_name", sa.Text), col("submitted_at", instant), col("channel", sa.String(16)),
        col("category", sa.String(16)), col("description", sa.Text), col("goods_no", sa.String(64)),
        col("quantity", sa.Integer), col("expected_arrival_date", sa.Date),
        sa.CheckConstraint("line_no between 1 and 200 and quantity > 0"),
        sa.Index("ix_jbk_demand_manual_page", "submitted_at", "request_id", "line_no"), schema=schema,
    )
    step = sa.Table(
        "jbk_demand_step", meta,
        col("request_id", sa.Uuid, primary_key=True), col("line_no", sa.Integer, primary_key=True),
        sa.Column("submission_id", sa.Uuid, sa.ForeignKey(action.c.request_id), nullable=False),
        sa.Column("confirmation_id", sa.Uuid, sa.ForeignKey(action.c.request_id), unique=True),
        sa.Column("approved_quantity", sa.Integer), sa.Column("approved_arrival_date", sa.Date),
        sa.Column("demand_no", sa.String(64), unique=True),
        sa.CheckConstraint("line_no between 1 and 200"),
        sa.CheckConstraint("(approved_quantity is null and approved_arrival_date is null and demand_no is null) or "
                           "(confirmation_id is not null and approved_quantity is not null and approved_quantity > 0 "
                           "and approved_arrival_date is not null and demand_no is not null)"), schema=schema,
    )
    file = sa.Table(
        "jbk_demand_file", meta,
        col("id", sa.Uuid, primary_key=True),
        sa.Column("upload_id", sa.Uuid, sa.ForeignKey(action.c.request_id), nullable=False),
        col("position", sa.Integer), col("scope_no", sa.Integer), col("name", sa.Text),
        col("size", sa.Integer), col("sha256", sa.String(64)), col("fields", JSONB), col("content", sa.LargeBinary),
        sa.UniqueConstraint("upload_id", "position"),
        sa.CheckConstraint("scope_no between 0 and 200 and position between 1 and 10 and "
                           "size between 1 and 10485760 and octet_length(content) = size"), schema=schema,
    )
    return action, manual, step, file
