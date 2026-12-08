"""Apply an authenticated Feishu departure and audit it in one transaction."""

from sqlalchemy import delete, func, inspect, insert, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from domain.auth_schema import (
    AUTH_FEISHU_ATTEMPTS,
    AUTH_FEISHU_BINDINGS,
    AUTH_FEISHU_OFFBOARDING_EVENTS,
    AUTH_SESSION_TABLE,
    AUTH_USER_TABLE,
)
from domain.operation_log_schema import OPERATION_LOG_TABLE


bindings = AUTH_FEISHU_BINDINGS.c
users = AUTH_USER_TABLE.c


def bound_employee_ids(engine, app_id: str, tenant_key: str) -> list[str]:
    with engine.connect() as connection:
        return list(connection.scalars(
            select(bindings.open_id)
            .join_from(AUTH_FEISHU_BINDINGS, AUTH_USER_TABLE, bindings.user_id == users.id)
            .where(bindings.app_id == app_id, bindings.tenant_key == tenant_key,
                   users.status == "active", users.role_code != "super_admin")
            .order_by(bindings.open_id)
        ))


def _revoke_mcp_credentials(connection, user_id: int) -> int:
    if not inspect(connection).has_table("tokens", schema="mcp_private"):
        return 0
    result = connection.execute(text("""
        UPDATE mcp_private.tokens SET revoked_at = CURRENT_TIMESTAMP
        WHERE user_id = :user_id AND revoked_at IS NULL
    """), {"user_id": user_id})
    return result.rowcount


def _disable_bound_employee(connection, app_id: str, tenant_key: str, open_id: str, source: str) -> str:
    identity = (bindings.app_id == app_id, bindings.tenant_key == tenant_key, bindings.open_id == open_id)
    user_id = connection.scalar(select(bindings.user_id).where(*identity))
    if user_id is None:
        return "unbound"
    # Binding changes and credential issuance both lock this same account.
    user = connection.execute(
        select(users.id, users.display_name, users.status, users.role_code)
        .where(users.id == user_id).with_for_update()
    ).mappings().one_or_none()
    if user is None or connection.scalar(select(bindings.user_id).where(*identity)) != user_id:
        return "unbound"
    if user["role_code"] == "super_admin":
        return "protected"
    was_active = user["status"] == "active"
    if was_active:
        connection.execute(update(AUTH_USER_TABLE).where(users.id == user_id).values(status="disabled"))
    sessions = connection.execute(
        update(AUTH_SESSION_TABLE)
        .where(AUTH_SESSION_TABLE.c.user_id == user_id, AUTH_SESSION_TABLE.c.revoked_at.is_(None))
        .values(revoked_at=func.now())
    ).rowcount
    connection.execute(delete(AUTH_FEISHU_ATTEMPTS).where(AUTH_FEISHU_ATTEMPTS.c.user_id == user_id))
    tokens = _revoke_mcp_credentials(connection, user_id)
    if not was_active and not sessions and not tokens:
        return "disabled"
    summary = "停用账号" if was_active else "撤销已停用账号的凭证"
    connection.execute(insert(OPERATION_LOG_TABLE).values(
        module="user", action="update", entity_type="auth_user", entity_id=str(user_id),
        entity_label=user["display_name"], summary=f"飞书离职联动{summary}：{user['display_name']}",
        display_name="飞书离职联动",
        changed_fields=[{"field": "status", "label": "账号状态", "before": "启用", "after": "禁用"}] if was_active else [],
        before_data={"status": user["status"]},
        after_data={"status": "disabled", "source": source, "revoked_sessions": sessions, "revoked_mcp_tokens": tokens},
    ))
    return "offboarded"


def offboard_employee(engine, app_id: str, tenant_key: str, open_id: str, *, source: str,
                      event_id: str | None = None) -> str:
    with engine.begin() as connection:
        if connection.dialect.name == "postgresql":
            connection.exec_driver_sql("SET LOCAL lock_timeout = '1s'")
            connection.exec_driver_sql("SET LOCAL statement_timeout = '2s'")
        events = AUTH_FEISHU_OFFBOARDING_EVENTS
        if event_id is not None:
            insert_event = sqlite_insert if connection.dialect.name == "sqlite" else pg_insert
            claimed = connection.execute(insert_event(events).values(
                app_id=app_id, tenant_key=tenant_key, event_id=event_id, outcome="processing",
            ).on_conflict_do_nothing(index_elements=["app_id", "tenant_key", "event_id"]))
            if not claimed.rowcount:
                return "duplicate"
        outcome = _disable_bound_employee(connection, app_id, tenant_key, open_id, source)
        if event_id is not None:
            connection.execute(update(events).where(
                events.c.app_id == app_id, events.c.tenant_key == tenant_key, events.c.event_id == event_id,
            ).values(outcome=outcome))
        return outcome
