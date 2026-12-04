from __future__ import annotations

from concurrent.futures import CancelledError, Future, ThreadPoolExecutor
from dataclasses import dataclass, field
import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Lock, Thread
from time import monotonic
from typing import Callable
from uuid import UUID, uuid4

from fastapi import HTTPException
from starlette.responses import FileResponse, JSONResponse


EXPORT_TTL = 30 * 60
MAX_PENDING_EXPORTS = 8
MAX_RETAINED_EXPORTS = 32
EXCEL_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
EXPORT_HEADERS = {"Cache-Control": "no-store", "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff"}
logger = logging.getLogger(__name__)


@dataclass
class ExportJob:
    id: UUID
    owner: int
    status: str = "queued"
    filename: str | None = None
    error: str | None = None
    expires_at: float | None = None
    downloads: int = 0
    cancelled: Event = field(default_factory=Event)
    future: Future | None = None
    authorize_download: Callable[[object], None] | None = None

    def public_status(self) -> dict:
        return {"id": str(self.id), "status": self.status, "filename": self.filename, "error": self.error}

    def check_cancelled(self) -> None:
        if self.cancelled.is_set():
            raise CancelledError


class InventoryExportJobs:
    def __init__(self):
        self.directory = TemporaryDirectory(prefix="hede-inventory-export-")
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="inventory-export")
        self.lock = Lock()
        self.jobs: dict[UUID, ExportJob] = {}
        self.stopped = Event()
        self.cleanup_thread = Thread(target=self._cleanup_loop, name="inventory-export-cleanup", daemon=True)
        self.cleanup_thread.start()

    def close(self):
        self.stopped.set()
        self.cleanup_thread.join()
        self.executor.shutdown(wait=True, cancel_futures=True)
        self.directory.cleanup()

    def _path(self, job_id: UUID) -> Path:
        return Path(self.directory.name) / f"{job_id}.xlsx"

    def _cleanup_loop(self):
        while not self.stopped.wait(60):
            with self.lock:
                self._purge_expired()

    def _purge_expired(self):
        now = monotonic()
        for job_id, job in list(self.jobs.items()):
            if job.expires_at is None or now < job.expires_at or job.downloads:
                continue
            try:
                self._path(job_id).unlink(missing_ok=True)
            except OSError:
                logger.warning("Could not remove expired inventory export %s", job_id, exc_info=True)
                continue
            del self.jobs[job_id]

    def submit(self, owner: int, build: Callable[[Path, Callable[[], None]], str], *, authorize_download: Callable[[object], None] | None = None) -> dict:
        with self.lock:
            self._purge_expired()
            if self.stopped.is_set():
                raise HTTPException(503, "导出服务暂不可用，请稍后再试")
            pending = [job for job in self.jobs.values() if job.status in {"queued", "running"}]
            if any(job.owner == owner for job in pending):
                raise HTTPException(409, "已有导出在等待或生成，请等待完成后再提交")
            if len(pending) >= MAX_PENDING_EXPORTS or len(self.jobs) >= MAX_RETAINED_EXPORTS:
                raise HTTPException(429, "当前导出较多，请稍后再试")
            job = ExportJob(uuid4(), owner, authorize_download=authorize_download)
            self.jobs[job.id] = job
            try:
                job.future = self.executor.submit(self._run, job, build)
            except RuntimeError as error:
                del self.jobs[job.id]
                raise HTTPException(503, "导出服务暂不可用，请稍后再试") from error
            return job.public_status()

    def _run(self, job: ExportJob, build: Callable[[Path, Callable[[], None]], str]):
        with self.lock:
            if job.cancelled.is_set():
                return
            job.status = "running"
        filename = None
        error = None
        try:
            filename = build(self._path(job.id), job.check_cancelled)
        except CancelledError:
            pass
        except HTTPException as exc:
            error = str(exc.detail)
        except Exception:
            logger.exception("Inventory export failed: %s", job.id)
            error = "生成 Excel 失败，请重试"
        finally:
            with self.lock:
                job.future = None
                if job.cancelled.is_set():
                    filename = None
                    error = None
                if not filename:
                    self._remove_file(job.id)
                job.filename = filename
                job.error = error
                if not job.cancelled.is_set():
                    job.status = "ready" if filename else "failed"
                job.expires_at = monotonic() + EXPORT_TTL

    def _remove_file(self, job_id: UUID) -> None:
        try:
            self._path(job_id).unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not remove inventory export %s", job_id, exc_info=True)

    def _get(self, owner: int, job_id: UUID) -> ExportJob:
        self._purge_expired()
        job = self.jobs.get(job_id)
        if job is None or job.owner != owner or (job.expires_at is not None and job.expires_at <= monotonic()):
            raise HTTPException(404, "导出任务已过期或不存在，请重新导出")
        return job

    def status(self, owner: int, job_id: UUID) -> dict:
        with self.lock:
            return self._get(owner, job_id).public_status()

    def cancel(self, owner: int, job_id: UUID) -> dict:
        with self.lock:
            job = self._get(owner, job_id)
            if job.status in {"cancelled", "failed"}:
                return job.public_status()
            was_running = job.status == "running"
            job.cancelled.set()
            job.status = "cancelled"
            job.filename = None
            if not was_running:
                if job.future is not None:
                    job.future.cancel()
                    job.future = None
                if not job.downloads:
                    self._remove_file(job_id)
                job.expires_at = monotonic() + EXPORT_TTL
            return job.public_status()

    def download(self, owner: int, job_id: UUID, *, user: object = None) -> FileResponse:
        return ExportDownload(self, owner, job_id, user)


class ExportDownload(FileResponse):
    def __init__(self, jobs: InventoryExportJobs, owner: int, job_id: UUID, user: object = None):
        self.jobs = jobs
        self.owner = owner
        self.job_id = job_id
        # Acquire the download lease when ASGI actually starts sending the response.
        with jobs.lock:
            job = jobs._get(owner, job_id)
            if job.authorize_download:
                job.authorize_download(user)
            if job.status != "ready":
                raise HTTPException(409, "导出文件尚未生成")
            super().__init__(jobs._path(job_id), media_type=EXCEL_MEDIA_TYPE, filename=job.filename, headers=EXPORT_HEADERS)

    async def __call__(self, scope, receive, send):
        try:
            with self.jobs.lock:
                job = self.jobs._get(self.owner, self.job_id)
                if job.status != "ready":
                    raise HTTPException(409, "导出文件不可下载")
                job.downloads += 1
        except HTTPException as error:
            await JSONResponse({"detail": error.detail}, status_code=error.status_code)(scope, receive, send)
            return
        try:
            await super().__call__(scope, receive, send)
        finally:
            with self.jobs.lock:
                job.downloads -= 1
                if not job.downloads and job.cancelled.is_set():
                    self.jobs._remove_file(job.id)
