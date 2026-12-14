"""Reconcile 07A against the configured Feishu group; read-only unless --apply."""

import argparse
import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]

from jinbankuai.config import get_settings
from jinbankuai.storage.db import get_session_factory
from jinbankuai.storage.feishu_sample_confirmation import advance_by_feishu_sample
from jinbankuai.storage.models import SCHEMA


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--schema", required=True, choices=("jinbankuai_test", "jinbankuai"))
    parser.add_argument("--apply", action="store_true", help="commit matched group evidence (default: preview)")
    parser.add_argument("--background", action="store_true", help="check the active schema and report only counts")
    args = parser.parse_args()
    settings = get_settings()
    if settings.jinbankuai_schema != args.schema or SCHEMA != args.schema:
        parser.error("--schema 必须与运行环境、模型的 schema 一致")
    if args.apply and not settings.jinbankuai_write_enabled:
        parser.error("本环境未开启工作流写入")
    if args.background and args.schema == "jinbankuai" and not settings.jinbankuai_sample_feishu_external_scheduler:
        parser.error("正式后台任务需显式接管确认样同步")
    try:
        with get_session_factory()() as db:
            if args.background:
                from alembic.script import ScriptDirectory
                from sqlalchemy import text

                head = ScriptDirectory(str(BACKEND / "alembic")).get_current_head()
                if db.scalar(text(f'SELECT version_num FROM "{SCHEMA}".alembic_version')) != head:
                    print(json.dumps({"schema": SCHEMA, "status": "migration_mismatch"}))
                    return 2
            result = advance_by_feishu_sample(db, dry_run=not args.apply)
            if args.apply and not result["source_unavailable"]:
                db.commit()
            else:
                db.rollback()
    except Exception as exc:
        if not args.background:
            raise
        # A Windows task log must not contain connection strings, SQL parameters, or group messages.
        print(json.dumps({"schema": SCHEMA, "status": "error", "error_type": type(exc).__name__}))
        return 2
    unavailable = result["source_unavailable"]
    applied = args.apply and not unavailable
    if args.background:
        result = {
            "status": "source_unavailable" if result["source_unavailable"] else "ok",
            "messages": result["message_count"], "completed_count": len(result["completed"]),
            "pending_count": len(result["pending"]),
            "source_error": result.get("source_error"),
        }
    print(json.dumps({"schema": SCHEMA, "applied": applied, **result}, ensure_ascii=False))
    return int(unavailable)


if __name__ == "__main__":
    raise SystemExit(main())
