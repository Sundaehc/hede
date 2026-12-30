from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal

import orjson
from sqlalchemy import Text, and_, cast, create_engine, func, insert, or_, select, text, true
from sqlalchemy.exc import SQLAlchemyError

from domain.auth_schema import AUTH_USER_TABLE
from domain.operation_log_schema import ACCESS_AUDIT_TABLE, OPERATION_LOG_TABLE
from storage.inventory_log_documents import inventory_log_document_filter


_BEIJING = timezone(timedelta(hours=8))


def _audit_today() -> date:
    return datetime.now(_BEIJING).date()


def _audit_boundary(day: date, clock: time) -> datetime:
    return datetime.combine(day, clock, tzinfo=_BEIJING).astimezone(timezone.utc)


def _audit_daily_counts(connection, start: date, today: date, snapshot_id: int) -> list[dict]:
    columns = ACCESS_AUDIT_TABLE.c
    # Keep the timestamp unmodified in WHERE so the time index can bound the scan.
    if connection.dialect.name == "sqlite":
        # SQLite rounds fractional seconds and can roll 23:59:59.999999 into tomorrow.
        day = func.date(func.substr(columns.created_at, 1, 19), "+8 hours")
    else:
        day = func.date(func.timezone("Asia/Shanghai", columns.created_at))
    rows = connection.execute(
        select(day, func.count()).where(
            columns.created_at >= _audit_boundary(start, time.min),
            columns.created_at <= _audit_boundary(today, time.max),
            columns.id <= snapshot_id,
        ).group_by(day)
    )
    counts = {str(key): count for key, count in rows}
    days = [(start + timedelta(days=index)).isoformat() for index in range((today - start).days + 1)]
    return [{"date": key, "count": counts.get(key, 0)} for key in days]


def _audit_storage_bytes(connection) -> int | None:
    if connection.dialect.name != "postgresql":
        return None
    try:
        # Includes indexes and TOAST. Run last so a missing privilege cannot abort the list query.
        return connection.scalar(text("SELECT pg_total_relation_size('access_audit_logs'::regclass)"))
    except SQLAlchemyError:
        logging.getLogger(__name__).warning("Unable to read access audit table size")
        return None


def _time_order(columns, direction: str):
    if direction == "asc":
        return columns.created_at.asc().nulls_last(), columns.id.asc()
    return columns.created_at.desc(), columns.id.desc()


def _json_serializer(value: object) -> str:
    return orjson.dumps(value).decode("utf-8")


def _clean_value(value: object) -> object:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        normalized = value.normalize()
        return str(normalized) if normalized.as_tuple().exponent < 0 else str(int(normalized))
    if isinstance(value, Mapping):
        return {str(key): _clean_value(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_clean_value(item) for item in value]
    if isinstance(value, tuple):
        return [_clean_value(item) for item in value]
    return value


def clean_payload(value: object) -> object:
    return _clean_value(value)


class OperationLogRepository:
    def __init__(self, database_url: str):
        self.engine = create_engine(
            database_url,
            future=True,
            json_serializer=_json_serializer,
        )

    def create_tables(self) -> None:
        OPERATION_LOG_TABLE.create(self.engine, checkfirst=True)
        ACCESS_AUDIT_TABLE.create(self.engine, checkfirst=True)
        with self.engine.begin() as connection:
            connection.execute(text("ALTER TABLE operation_logs ADD COLUMN IF NOT EXISTS role_code TEXT"))
            connection.execute(text("""
                UPDATE operation_logs
                SET module = 'supplier_brand'
                WHERE module = 'supplier'
                  AND entity_type = 'supplier_brand'
            """))

    def record_access(self, event: dict[str, object]) -> None:
        with self.engine.begin() as connection:
            connection.execute(insert(ACCESS_AUDIT_TABLE), event)

    def list_access_logs(
        self, *, query: str, event_type: str | None, outcome: str | None,
        date_start: date | None, date_end: date | None,
        page: int, page_size: int, snapshot_id: int | None,
        all_dates: bool = False, include_summary: bool = True,
    ) -> dict[str, object]:
        logs = ACCESS_AUDIT_TABLE
        columns = logs.c
        today = _audit_today()
        week_start = today - timedelta(days=6)
        if not date_start and not date_end and not all_dates:
            date_start, date_end = week_start, today
        conditions = []
        if date_start:
            conditions.append(columns.created_at >= _audit_boundary(date_start, time.min))
        if date_end:
            conditions.append(columns.created_at <= _audit_boundary(date_end, time.max))
        if event_type:
            conditions.append(columns.event_type == event_type)
        if outcome:
            conditions.append(columns.outcome == outcome)
        if query:
            conditions.append(or_(*(column.icontains(query, autoescape=True) for column in (
                columns.username, columns.display_name, columns.client_ip,
                columns.route, cast(columns.details, Text),
            ))))
        with self.engine.connect() as connection:
            # Reading this list is itself audited. Freeze the upper bound across pages.
            if snapshot_id is None:
                snapshot_id = connection.scalar(select(func.max(columns.id))) or 0
            conditions.append(columns.id <= snapshot_id)
            summary = {}
            if include_summary:
                daily = _audit_daily_counts(connection, week_start, today, snapshot_id)
                if (date_start, date_end) == (week_start, today) and not (query or event_type or outcome):
                    total = sum(day["count"] for day in daily)
                else:
                    total = connection.scalar(select(func.count()).select_from(logs).where(*conditions)) or 0
                summary = {"total": total, "daily_counts": daily}
            rows = connection.execute(
                select(logs).where(*conditions).order_by(columns.created_at.desc(), columns.id.desc())
                .offset((page - 1) * page_size).limit(page_size)
            ).mappings()
            items = [dict(row) for row in rows]
            if include_summary:
                summary["storage_bytes"] = _audit_storage_bytes(connection)
        for item in items:
            if item["created_at"].tzinfo is None:
                item["created_at"] = item["created_at"].replace(tzinfo=timezone.utc)
        return {"items": items, **summary, "page": page, "page_size": page_size, "snapshot_id": snapshot_id}

    def create_log(
        self,
        *,
        module: str,
        action: str,
        entity_type: str,
        entity_id: object | None = None,
        entity_label: str | None = None,
        summary: str,
        changed_fields: object | None = None,
        before_data: object | None = None,
        after_data: object | None = None,
        user: Mapping[str, object] | None = None,
    ) -> dict[str, object]:
        actor = user or {}
        payload = {
            "module": module,
            "action": action,
            "entity_type": entity_type,
            "entity_id": None if entity_id is None else str(entity_id),
            "entity_label": entity_label,
            "summary": summary,
            "changed_fields": clean_payload(changed_fields),
            "before_data": clean_payload(before_data),
            "after_data": clean_payload(after_data),
            "user_id": actor.get("id"),
            "username": actor.get("username"),
            "display_name": actor.get("display_name"),
            "department_name": actor.get("department_name"),
            "role_code": actor.get("role_code"),
        }
        with self.engine.begin() as connection:
            row = connection.execute(insert(OPERATION_LOG_TABLE).values(**payload).returning(OPERATION_LOG_TABLE)).mappings().one()
        return dict(row)

    def list_logs(
        self,
        *,
        module: str | None,
        query: str | None,
        page: int,
        page_size: int,
        exclude_super_admin_logs: bool = False,
        document_date_start: date | None = None,
        document_date_end: date | None = None,
        warehouses: Sequence[str] = (),
        time_sort: str = "desc",
    ) -> dict[str, object]:
        table = OPERATION_LOG_TABLE
        conditions = []
        if module:
            conditions.append(table.c.module == module)
        filter_documents = module == "inventory" and bool(document_date_start or document_date_end or warehouses)
        if filter_documents:
            conditions.append(inventory_log_document_filter(document_date_start, document_date_end, warehouses))
        if query:
            pattern = f"%{query.strip()}%"
            conditions.append(
                table.c.summary.ilike(pattern)
                | table.c.entity_label.ilike(pattern)
                | table.c.entity_id.ilike(pattern)
                | table.c.username.ilike(pattern)
                | table.c.display_name.ilike(pattern)
                | cast(table.c.changed_fields, Text).ilike(pattern)
                | cast(table.c.before_data, Text).ilike(pattern)
                | cast(table.c.after_data, Text).ilike(pattern)
            )
        if exclude_super_admin_logs:
            conditions.append(
                or_(
                    table.c.role_code.is_(None),
                    table.c.role_code != "super_admin",
                )
            )
            conditions.append(
                ~select(AUTH_USER_TABLE.c.id)
                .where(AUTH_USER_TABLE.c.id == table.c.user_id)
                .where(AUTH_USER_TABLE.c.role_code == "super_admin")
                .exists()
            )

        criterion = and_(*conditions) if conditions else None
        count_statement = select(func.count()).select_from(table)
        offset = (page - 1) * page_size
        order = _time_order(table.c, time_sort)
        items_statement = select(table).order_by(*order).offset(offset).limit(page_size)
        if criterion is not None:
            count_statement = count_statement.where(criterion)
            items_statement = items_statement.where(criterion)

        with self.engine.connect() as connection:
            if filter_documents:
                # Apply the document lookup once for both the total and the page.
                matched = select(table.c.id, table.c.created_at).where(criterion).cte("matching_logs")
                matched = matched.prefix_with("MATERIALIZED", dialect="postgresql")
                totals = select(func.count().label("match_count")).select_from(matched).subquery()
                selected_page = (
                    select(matched.c.id).order_by(*_time_order(matched.c, time_sort))
                    .offset(offset).limit(page_size).subquery()
                )
                rows = connection.execute(
                    select(table, totals.c.match_count)
                    .select_from(totals.outerjoin(selected_page, true()).outerjoin(table, table.c.id == selected_page.c.id))
                    .order_by(*order)
                ).mappings().all()
                total = rows[0]["match_count"]
                items = [dict(row) for row in rows if row["id"] is not None]
                for item in items:
                    item.pop("match_count")
            else:
                total = connection.execute(count_statement).scalar_one()
                items = [dict(row) for row in connection.execute(items_statement).mappings()]
        return {
            "items": [clean_payload(item) for item in items],
            "total": total,
            "page": page,
            "page_size": page_size,
        }
