"""定时同步：商品主档/任务、买手选款、通讯录、买手表。

后端启动后由 main.py 的 lifespan 每 60 分钟跑一次。
脚本在 scripts/ 下且不是包，这里按文件路径加载，避免改目录结构。

单独跑某一次：
    cd backend
    .venv/Scripts/python.exe -c "from sync_scheduler import run_all; run_all()"
"""

import importlib.util
import logging
import re
import sys
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock

logger = logging.getLogger("jbk.sync")

SCRIPTS = Path(__file__).resolve().parent / "scripts"
JOBS = (
    "sync_contacts", "sync_from_feishu", "sync_selection", "sync_buyer_sources",
    "sync_purchase_orders", "sync_product_archive",
)
VISUAL_JOBS = ("sync_photo_samples", "sync_photography", "sync_completed_details")
STYLE_SOURCE_JOBS = {
    "建档": "sync_product_archive",
    "采购": "sync_purchase_orders",
    "试穿/签署确认样": "feishu_sample_group",
    "拍照样": "sync_photo_samples",
    "条码预打": "purchase_edit_log",
    "拍摄": "sync_photography",
    "视觉制作": "sync_completed_details",
    "入库上架": "available_stock",
}
_SYNC_HEALTH_LOCK = Lock()
_STYLE_CHECKS: dict[str, dict[str, str]] = {}
_SYNC_HEALTH = {
    "last_started_at": None,
    "last_completed_at": None,
    "last_success_at": None,
    "last_status": "unknown",
    "jobs": {},
}
_GENERIC_SYNC_ERROR = "失败详情请查看后端服务日志"


def _is_failed(status: str) -> bool:
    return any(token in status for token in ("失败:", "来源不可用", "日志不可读"))


def _parse_timestamp(value: str | None) -> datetime | None:
    if value is None:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _format_timestamp(value: datetime | str | None) -> str | None:
    if value is None:
        return None
    return value.isoformat() if isinstance(value, datetime) else value


def get_sync_health() -> dict:
    with _SYNC_HEALTH_LOCK:
        snapshot = deepcopy(_SYNC_HEALTH)
    jobs = {}
    for name, job in snapshot["jobs"].items():
        failed = _is_failed(job["last_status"])
        jobs[name] = {
            "last_attempt_at": job["last_attempt_at"],
            "last_success_at": job["last_success_at"],
            "last_status": "failed" if failed else "ok",
            "last_error": _GENERIC_SYNC_ERROR if failed else None,
        }
    return {
        "last_started_at": snapshot["last_started_at"],
        "last_completed_at": snapshot["last_completed_at"],
        "last_success_at": snapshot.get("last_success_at"),
        "last_status": snapshot.get("last_status", "unknown"),
        "last_error": (
            _GENERIC_SYNC_ERROR
            if snapshot.get("last_status") == "failed"
            else None
        ),
        "jobs": jobs,
    }


def get_style_source_checks(style_no: str, *, db=None) -> dict:
    """Expose the outcome of the last scheduled check without opening a source on request."""
    if db is not None:
        from sqlalchemy import text
        from jinbankuai.storage.models import SCHEMA

        # Older deployments have sync health rows without the per-style checks column.
        rows = db.execute(text(f'''
            SELECT job_name, last_status, last_attempt_at,
                   jsonb_extract_path(to_jsonb(health), 'style_checks', CAST(:style_no AS text)) AS result
            FROM "{SCHEMA}".jbk_sync_job_health AS health
            WHERE job_name = ANY(:jobs)
        '''), {"style_no": style_no, "jobs": list(STYLE_SOURCE_JOBS.values())}).mappings()
        by_job = {row["job_name"]: row for row in rows}
        return {node: {key: by_job[name][key] for key in ("last_attempt_at", "result")}
                | {"status": by_job[name]["last_status"]}
                for node, name in STYLE_SOURCE_JOBS.items() if name in by_job}
    with _SYNC_HEALTH_LOCK:
        jobs = _SYNC_HEALTH["jobs"]
        return {
            node: {
                "status": "failed" if _is_failed(jobs[name]["last_status"]) else "ok",
                "last_attempt_at": _parse_timestamp(jobs[name]["last_attempt_at"]).astimezone(timezone.utc)
                if jobs[name]["last_attempt_at"] else None,
                "result": _STYLE_CHECKS.get(name, {}).get(style_no),
            }
            for node, name in STYLE_SOURCE_JOBS.items()
            if name in jobs
        }


def _read_persisted_sync_health() -> list[dict]:
    from sqlalchemy import text

    from jinbankuai.storage.db import get_engine
    from jinbankuai.storage.models import SCHEMA

    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", SCHEMA):
        raise ValueError("Invalid workflow schema")
    with get_engine().connect() as connection:
        rows = connection.execute(text(f'''
            SELECT job_name, last_attempt_at, last_success_at, last_status,
                   last_run_started_at, last_run_completed_at
            FROM "{SCHEMA}".jbk_sync_job_health
        ''')).mappings()
        return [dict(row) for row in rows]


def restore_sync_health() -> None:
    persisted = _read_persisted_sync_health()
    run = next((row for row in persisted if row["job_name"] == "__run__"), None)
    jobs = {
        row["job_name"]: {
            "last_attempt_at": _format_timestamp(row["last_attempt_at"]),
            "last_success_at": _format_timestamp(row["last_success_at"]),
            "last_status": (
                f"失败: {_GENERIC_SYNC_ERROR}"
                if row["last_status"] == "failed"
                else "ok"
            ),
        }
        for row in persisted
        if row["job_name"] != "__run__"
    }
    restored = {
        "last_started_at": _format_timestamp(run["last_run_started_at"]) if run else None,
        "last_completed_at": _format_timestamp(run["last_run_completed_at"]) if run else None,
        "last_success_at": _format_timestamp(run["last_success_at"]) if run else None,
        "last_status": run["last_status"] if run else "unknown",
        "jobs": jobs,
    }
    with _SYNC_HEALTH_LOCK:
        current_started = _SYNC_HEALTH["last_started_at"]
        restored_started = restored["last_started_at"]
        if current_started is None or (
            restored_started is not None and restored_started >= current_started
        ):
            _SYNC_HEALTH.update(restored)


def _persist_sync_health(
    result: dict[str, str],
    started_at: str,
    completed_at: str,
    style_checks: dict,
) -> None:
    from sqlalchemy import bindparam, text
    from sqlalchemy.dialects.postgresql import JSONB

    from jinbankuai.storage.db import get_engine
    from jinbankuai.storage.models import SCHEMA

    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", SCHEMA):
        raise ValueError("Invalid workflow schema")
    statement = text(f'''
        INSERT INTO "{SCHEMA}".jbk_sync_job_health
            (job_name, last_attempt_at, last_success_at, last_status, last_error,
             last_run_started_at, last_run_completed_at, style_checks)
        VALUES
            (:job_name, :last_attempt_at, :last_success_at, :last_status, :last_error,
             :last_run_started_at, :last_run_completed_at, :style_checks)
        ON CONFLICT (job_name) DO UPDATE SET
            last_attempt_at = EXCLUDED.last_attempt_at,
            last_success_at = CASE
                WHEN EXCLUDED.last_status = 'ok' THEN EXCLUDED.last_success_at
                ELSE "{SCHEMA}".jbk_sync_job_health.last_success_at
            END,
            last_status = EXCLUDED.last_status,
            last_error = EXCLUDED.last_error,
            last_run_started_at = EXCLUDED.last_run_started_at,
            last_run_completed_at = EXCLUDED.last_run_completed_at,
            style_checks = EXCLUDED.style_checks,
            updated_at = now()
    ''').bindparams(bindparam("style_checks", type_=JSONB))
    run_failed = any(_is_failed(status) for status in result.values())
    rows = [
        {
            "job_name": name,
            "last_attempt_at": _parse_timestamp(started_at),
            "last_success_at": None if _is_failed(status) else _parse_timestamp(completed_at),
            "last_status": "failed" if _is_failed(status) else "ok",
            "last_error": _GENERIC_SYNC_ERROR if _is_failed(status) else None,
            "last_run_started_at": _parse_timestamp(started_at),
            "last_run_completed_at": _parse_timestamp(completed_at),
            "style_checks": style_checks.get(name),
        }
        for name, status in result.items()
    ]
    rows.append({
        "job_name": "__run__",
        "last_attempt_at": _parse_timestamp(started_at),
        "last_success_at": None if run_failed else _parse_timestamp(completed_at),
        "last_status": "failed" if run_failed else "ok",
        "last_error": _GENERIC_SYNC_ERROR if run_failed else None,
        "last_run_started_at": _parse_timestamp(started_at),
        "last_run_completed_at": _parse_timestamp(completed_at),
        "style_checks": None,
    })
    with get_engine().begin() as connection:
        connection.execute(statement, rows)


def _persist_sync_started(started_at: str) -> None:
    from sqlalchemy import text

    from jinbankuai.storage.db import get_engine
    from jinbankuai.storage.models import SCHEMA

    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", SCHEMA):
        raise ValueError("Invalid workflow schema")
    with get_engine().begin() as connection:
        connection.execute(
            text(f'''
                INSERT INTO "{SCHEMA}".jbk_sync_job_health
                    (job_name, last_attempt_at, last_status, last_error,
                     last_run_started_at, last_run_completed_at)
                VALUES ('__run__', :started_at, 'running', NULL, :started_at, NULL)
                ON CONFLICT (job_name) DO UPDATE SET
                    last_attempt_at = EXCLUDED.last_attempt_at,
                    last_status = 'running',
                    last_error = NULL,
                    last_run_started_at = EXCLUDED.last_run_started_at,
                    last_run_completed_at = NULL,
                    updated_at = now()
            '''),
            {"started_at": _parse_timestamp(started_at)},
        )


def _record_sync_started(started_at: str) -> None:
    with _SYNC_HEALTH_LOCK:
        _SYNC_HEALTH.update({
            "last_started_at": started_at,
            "last_completed_at": None,
            "last_status": "running",
        })
    try:
        _persist_sync_started(started_at)
    except Exception as exc:
        logger.error("同步开始状态未能持久化 (%s)", type(exc).__name__)


def _record_sync_result(result: dict[str, str], started_at: str, completed_at: str, style_checks: dict) -> None:
    run_failed = any(_is_failed(status) for status in result.values())
    with _SYNC_HEALTH_LOCK:
        jobs = deepcopy(_SYNC_HEALTH["jobs"])
        for name, status in result.items():
            previous = jobs.get(name, {})
            failed = _is_failed(status)
            jobs[name] = {
                "last_attempt_at": started_at,
                "last_status": status,
                "last_success_at": previous.get("last_success_at") if failed else completed_at,
            }
        _SYNC_HEALTH.update({
            "last_started_at": started_at,
            "last_completed_at": completed_at,
            "last_success_at": (
                _SYNC_HEALTH.get("last_success_at")
                if run_failed
                else completed_at
            ),
            "last_status": "failed" if run_failed else "ok",
            "jobs": jobs,
        })
        _STYLE_CHECKS.clear()
        _STYLE_CHECKS.update(style_checks)
    try:
        _persist_sync_health(result, started_at, completed_at, style_checks)
    except Exception as exc:
        logger.error("同步健康摘要未能持久化 (%s)", type(exc).__name__)


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    if spec is None or spec.loader is None:
        raise ImportError(f"找不到同步脚本 {name}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def _run_scripts(names, result, *, style_checks=None):
    for name in names:
        argv_backup = sys.argv
        try:
            sys.argv = [name]  # 防止脚本把后端的启动参数当 --dry
            if name == "sync_product_archive" or name in VISUAL_JOBS:
                sys.argv.append("--apply")
            mod = _load(name)
            checks = {} if style_checks is not None and name in VISUAL_JOBS else None
            return_code = mod.main(source_checks=checks) if checks is not None else mod.main()
            if isinstance(return_code, int) and return_code != 0:
                result[name] = f"失败: 返回码 {return_code}"
                logger.error("同步失败 %s，返回码 %s", name, return_code)
                continue
            if checks is not None:
                style_checks[name] = checks
            result[name] = "ok"
            logger.info("同步完成 %s", name)
        except Exception as exc:  # 单个任务失败不影响后续
            result[name] = f"失败: {exc}"
            logger.exception("同步失败 %s", name)
        finally:
            sys.argv = argv_backup


def run_all() -> dict[str, str]:
    """依次同步资料和完成目录，单个失败不影响其它。返回 {任务: ok/错误}。"""
    started_at = datetime.now(timezone.utc).isoformat()
    _record_sync_started(started_at)
    result: dict[str, str] = {}
    _run_scripts(JOBS, result)

    # 采购单同步是全删全写，status 会被清空，必须紧跟着回填到货状态
    try:
        argv_backup = sys.argv
        sys.argv = ["backfill_po_status"]
        try:
            _load("backfill_po_status").main()
            result["po_status"] = "ok"
        finally:
            sys.argv = argv_backup
    except Exception as exc:
        result["po_status"] = f"失败: {exc}"
        logger.exception("回填采购单到货状态失败")

    # 采购事实齐全后完成采购大环节，再启动独立登记QC。
    try:
        from jinbankuai.storage import auto_flow
        from jinbankuai.storage.db import get_session_factory

        db = get_session_factory()()
        try:
            moved = auto_flow.advance_by_purchase_order(db)
            db.commit()
            result["auto_advance"] = f"推进 {len(moved.get('moved') or [])} 个款"
            if moved.get("moved"):
                logger.info("有采购单自动推进 %s 个款", len(moved["moved"]))
        finally:
            db.close()
    except Exception as exc:
        result["auto_advance"] = f"失败: {exc}"
        logger.exception("自动推进失败")

    try:
        from jinbankuai.config import get_settings
        from jinbankuai.storage.feishu_sample_confirmation import advance_by_feishu_sample
        from jinbankuai.storage.db import get_session_factory
        settings = get_settings()
        if settings.jinbankuai_sample_feishu_chat_id.strip() and not settings.jinbankuai_sample_feishu_external_scheduler:
            with get_session_factory()() as db:
                fitting = advance_by_feishu_sample(db)
                db.commit()
            if fitting["source_unavailable"]:
                result["feishu_sample_group"] = f"来源不可用，保留确认样待办：{fitting.get('source_error', '请核对群配置')}"
                logger.warning("%s", result["feishu_sample_group"])
            else:
                result["feishu_sample_group"] = f"试穿/签署确认样完成 {len(fitting['completed'])} 个款"
                logger.info("%s", result["feishu_sample_group"])
    except Exception as exc:
        result["feishu_sample_group"] = f"失败: {exc}"
        logger.exception("飞书确认样取证失败")

    style_checks = {}
    _run_scripts(VISUAL_JOBS, result, style_checks=style_checks)

    try:
        from jinbankuai.storage.purchase_barcode import advance_by_purchase_edit_log
        from jinbankuai.storage.db import get_session_factory
        with get_session_factory()() as db:
            barcode = advance_by_purchase_edit_log(db)
            db.commit()
            result["purchase_edit_log"] = ("日志不可读，保留条码预打待办" if barcode["source_unavailable"]
                                           else f"条码预打完成 {len(barcode['completed'])} 个款")
    except Exception as exc:
        result["purchase_edit_log"] = f"失败: {exc}"
        logger.exception("采购单摘要自动核验失败")

    try:
        from jinbankuai.storage.available_stock import advance_by_available_stock
        from jinbankuai.storage.db import get_session_factory
        with get_session_factory()() as db:
            stock = advance_by_available_stock(db)
            db.commit()
            result["available_stock"] = f"入库上架完成 {len(stock['completed'])} 个款"
    except Exception as exc:
        result["available_stock"] = f"失败: {exc}"
        logger.exception("库存可用数自动核验失败")

    _record_sync_result(result, started_at, datetime.now(timezone.utc).isoformat(), style_checks)
    return result

