"""Scheduled entry points for the Hede deployment."""

import argparse
import logging

from sqlalchemy import text

from jinbankuai.config import get_settings
from jinbankuai.domain.notifications import delivery_mode
from jinbankuai.storage.db import get_engine


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job", choices=("sync", "notifications"))
    job = parser.parse_args().job
    settings = get_settings()
    if job == "sync":
        if not settings.jinbankuai_sync_enabled:
            return 0
        from jinbankuai.sync_scheduler import run_all

        run = run_all
    else:
        if delivery_mode(settings, hede=True) != "live":
            return 0
        from jinbankuai.notification_scheduler import run_notifications

        run = run_notifications
    key = {"job": f"{settings.jinbankuai_schema}:scheduler:{job}"}
    with get_engine().connect() as connection:
        acquired = connection.scalar(text("select pg_try_advisory_lock(hashtextextended(:job, 0))"), key)
        if not acquired:
            logging.info("进板块任务 %s 已在运行", job)
            return 0
        try:
            result = run()
        finally:
            connection.execute(text("select pg_advisory_unlock(hashtextextended(:job, 0))"), key)
    if isinstance(result, dict) and any(str(value).startswith("失败") for value in result.values()):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
