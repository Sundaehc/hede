from __future__ import annotations

from sqlalchemy import BigInteger, Column, DateTime, Identity, Index, Integer, JSON, Table, Text, func

from domain.schema import METADATA


OPERATION_LOG_TABLE = Table(
    "operation_logs",
    METADATA,
    Column("id", BigInteger, Identity(always=False), primary_key=True),
    Column("module", Text, nullable=False),
    Column("action", Text, nullable=False),
    Column("entity_type", Text, nullable=False),
    Column("entity_id", Text, nullable=True),
    Column("entity_label", Text, nullable=True),
    Column("summary", Text, nullable=False),
    Column("changed_fields", JSON, nullable=True),
    Column("before_data", JSON, nullable=True),
    Column("after_data", JSON, nullable=True),
    Column("user_id", BigInteger, nullable=True),
    Column("username", Text, nullable=True),
    Column("display_name", Text, nullable=True),
    Column("department_name", Text, nullable=True),
    Column("role_code", Text, nullable=True),
    Column("created_at", DateTime(timezone=True), server_default=func.now()),
)

Index("idx_operation_logs_module_created_at", OPERATION_LOG_TABLE.c.module, OPERATION_LOG_TABLE.c.created_at)
Index("idx_operation_logs_entity", OPERATION_LOG_TABLE.c.module, OPERATION_LOG_TABLE.c.entity_type, OPERATION_LOG_TABLE.c.entity_id)
Index("idx_operation_logs_user", OPERATION_LOG_TABLE.c.username)


# Private request history. Never join these rows into the user-facing operation log.
ACCESS_AUDIT_TABLE = Table(
    "access_audit_logs",
    METADATA,
    Column("id", BigInteger().with_variant(Integer, "sqlite"), Identity(), primary_key=True),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
    Column("event_type", Text, nullable=False),
    Column("outcome", Text, nullable=False),
    Column("user_id", BigInteger),
    Column("username", Text),
    Column("display_name", Text),
    Column("department_code", Text),
    Column("role_code", Text),
    Column("client_ip", Text),
    Column("method", Text, nullable=False),
    Column("route", Text, nullable=False),
    Column("status_code", Integer, nullable=False),
    Column("duration_ms", Integer, nullable=False),
    Column("details", JSON, nullable=False),
)

Index("idx_access_audit_time", ACCESS_AUDIT_TABLE.c.created_at)
Index("idx_access_audit_user_time", ACCESS_AUDIT_TABLE.c.username, ACCESS_AUDIT_TABLE.c.created_at)
Index("idx_access_audit_event_time", ACCESS_AUDIT_TABLE.c.event_type, ACCESS_AUDIT_TABLE.c.created_at)
Index("idx_access_audit_ip_time", ACCESS_AUDIT_TABLE.c.client_ip, ACCESS_AUDIT_TABLE.c.created_at)
