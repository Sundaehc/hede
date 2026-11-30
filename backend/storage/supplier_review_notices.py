from datetime import datetime, timedelta, timezone
from uuid import uuid4

from sqlalchemy import select, update

from domain.supplier_change_schema import SUPPLIER_CHANGE_TABLE, SUPPLIER_REVIEW_NOTICE_TABLE


class SupplierReviewNotices:
    """Claim one committed application at a time, with recovery after a worker exits."""

    def __init__(self, engine):
        self.engine = engine

    def claim(self):
        table = SUPPLIER_REVIEW_NOTICE_TABLE
        now = datetime.now(timezone.utc)
        with self.engine.begin() as connection:
            row = connection.execute(select(table).where(
                table.c.state == "pending", table.c.next_attempt_at <= now,
            ).order_by(table.c.next_attempt_at, table.c.request_id).limit(1)
                .with_for_update(skip_locked=True)).mappings().one_or_none()
            if row is None:
                return None
            claimed_by = uuid4().hex
            connection.execute(update(table).where(table.c.request_id == row["request_id"]).values(
                claimed_by=claimed_by, next_attempt_at=now + timedelta(minutes=2),
            ))
            return {**row, "claimed_by": claimed_by}

    def pending_review(self, request_id):
        table = SUPPLIER_CHANGE_TABLE
        with self.engine.connect() as connection:
            return connection.execute(select(table.c.before, table.c.requester_name).where(
                table.c.id == request_id, table.c.status == "pending",
            )).mappings().one_or_none()

    def _update(self, job, **values):
        table = SUPPLIER_REVIEW_NOTICE_TABLE
        with self.engine.begin() as connection:
            return bool(connection.execute(update(table).where(
                table.c.request_id == job["request_id"], table.c.claimed_by == job["claimed_by"],
                table.c.state == "pending",
            ).values(**values)).rowcount)

    def finish(self, job, state, *, last_error=None, feishu_message_id=None):
        self._update(job, state=state, claimed_by=None, last_error=last_error, feishu_message_id=feishu_message_id)

    def retry(self, job, error):
        failures = job["failure_count"] + 1
        self._update(job, state="failed" if failures >= 5 else "pending", claimed_by=None,
                     failure_count=failures, last_error=error,
                     next_attempt_at=datetime.now(timezone.utc) + timedelta(seconds=30 * 2 ** (failures - 1)))
