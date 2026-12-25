from __future__ import annotations

import base64
import binascii
import ctypes
from ctypes import wintypes
from dataclasses import dataclass
import ipaddress
import json
import logging
from logging.handlers import RotatingFileHandler
from math import isclose
import os
from pathlib import Path
import re
import sys
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlsplit


DEFAULT_PRINTER_NAME = "TSCTTP-244 Pro"
DEFAULT_PORT = 18120
LABEL_WIDTH_MM = 80
LABEL_HEIGHTS_MM = (50, 60)
DOTS_PER_MM = 8
LABEL_WIDTH_DOTS = LABEL_WIDTH_MM * DOTS_PER_MM
LABEL_ROW_BYTES = LABEL_WIDTH_DOTS // 8
LABEL_HEIGHT_BY_BYTES = {LABEL_ROW_BYTES * h * DOTS_PER_MM: h for h in LABEL_HEIGHTS_MM}
LABEL_BITMAP_BYTES = LABEL_ROW_BYTES * 60 * DOTS_PER_MM
DEFAULT_ALLOWED_ORIGINS = (
    "https://platform.hedespace.com",
    "http://127.0.0.1:3001",
    "http://localhost:3001",
)
SERVICE_NAME = "HedePrintAgent"
AGENT_VERSION = "1.14"
SERVICE_DISPLAY_NAME = "Hede 鞋盒标签打印服务"
SERVICE_DESCRIPTION = "接收 Hede 系统鞋盒标签并发送到本机 TSC 打印机。"
CONFIG_FILE_NAME = "config.json"
PRINT_JOB_RETENTION_SECONDS = 3600
MAX_TRACKED_PRINT_JOBS = 512
PRINT_BATCH_SIZE = 50
PRINT_DISPATCH_TIMEOUT_SECONDS = 30 * 60
QUEUE_POLL_INTERVAL_SECONDS = 0.2
QUEUE_CANCEL_TIMEOUT_SECONDS = 2


class PrintCancelled(Exception):
    pass


class QueueInterrupted(Exception):
    """Windows removed a batch without reporting completion."""


@dataclass
class PrintJob:
    request_id: str
    origin: str | None
    created_at: float
    cancelled: threading.Event
    registered: bool = False
    has_unsent_batches: bool = False
    printer_name: str | None = None
    spooler_id: int | None = None
    tray_cancel_status: str | None = None
    tray_cancel_running: bool = False

    @property
    def document_name(self) -> str:
        return f"Hede 鞋盒标签 {self.request_id}"


class PrintJobRegistry:
    def __init__(self):
        self.lock = threading.RLock()
        self.dispatch_lock = threading.Lock()
        self.jobs: dict[tuple[str | None, str], PrintJob] = {}
        self.current_tray_id: str | None = None
        self.last_tray_id: str | None = None
        self.tray_jobs: dict[str, tuple[str | None, str]] = {}
        self.tray_cancel_slots = threading.BoundedSemaphore(2)

    def _get_or_create(self, request_id: str, origin: str | None) -> PrintJob:
        key = (origin, request_id)
        if key not in self.jobs:
            now = time.monotonic()
            self.jobs = {key: job for key, job in self.jobs.items()
                         if now - job.created_at < PRINT_JOB_RETENTION_SECONDS}
            self.tray_jobs = {token: key for token, key in self.tray_jobs.items() if key in self.jobs}
            if len(self.jobs) >= MAX_TRACKED_PRINT_JOBS:
                raise ValueError("打印任务过多，请稍后重试")
            self.jobs[key] = PrintJob(request_id, origin, now, threading.Event())
        return self.jobs[key]

    def register(self, request_id: str, origin: str | None) -> PrintJob:
        with self.lock:
            job = self._get_or_create(request_id, origin)
            if job.cancelled.is_set():
                raise PrintCancelled()
            if job.registered:
                raise ValueError("该打印任务已提交，请勿重复发送")
            job.registered = True
            return job

    def cancel(self, request_id: str, origin: str | None) -> str:
        with self.lock:
            known = (origin, request_id) in self.jobs
            job = self._get_or_create(request_id, origin)
            job.cancelled.set()
            logging.getLogger(SERVICE_NAME).info("网页请求取消，任务=%s，作业=%s", request_id, job.spooler_id)
        return self._cancel_job(job, known=known)

    def _cancel_job(self, job: PrintJob, *, known: bool = True) -> str:
        with self.lock:
            job.cancelled.set()
            printer_name, spooler_id = job.printer_name, job.spooler_id
            has_unsent_batches = job.has_unsent_batches
        # Keep a cancellation record even when /cancel arrives before /print.
        if printer_name is None or spooler_id is None:
            return "cancelled" if known and job.registered else "not_received"
        status = cancel_spooled_print_job(printer_name, spooler_id, job.document_name)
        return "remaining_cancelled" if has_unsent_batches and status == "not_in_queue" else status

    @contextmanager
    def tray_dispatch(self, job: PrintJob):
        # A separate ID lets an open tray window cancel only the task it displayed.
        token = os.urandom(16).hex()
        with self.lock:
            self.tray_jobs[token] = (job.origin, job.request_id)
            self.current_tray_id = token
            self.last_tray_id = token
        try:
            yield
        finally:
            with self.lock:
                self.current_tray_id = None
                job.has_unsent_batches = False

    def cancel_from_tray(self, token: str) -> str:
        with self.lock:
            key = self.tray_jobs.get(token)
            if key is None:
                return "not_received"
            job = self.jobs[key]
            if time.monotonic() - job.created_at >= PRINT_JOB_RETENTION_SECONDS:
                return "not_received"
            if token != self.last_tray_id and not job.cancelled.is_set():
                return "not_in_queue"
            job.cancelled.set()
            logging.getLogger(SERVICE_NAME).info("托盘请求取消，任务=%s，作业=%s", job.request_id, job.spooler_id)
            if job.tray_cancel_running:
                return "queue_pending"
            if job.tray_cancel_status in {"cancelled", "not_in_queue", "remaining_cancelled"}:
                return job.tray_cancel_status
            if job.printer_name is None or job.spooler_id is None:
                job.tray_cancel_status = "cancelled"
                return "cancelled"
            if not self.tray_cancel_slots.acquire(blocking=False):
                job.tray_cancel_status = "queue_unconfirmed"
                return job.tray_cancel_status
            job.tray_cancel_status = "queue_pending"
            job.tray_cancel_running = True
            worker = threading.Thread(target=self._cancel_tray_queue, args=(job,), daemon=True)
            try:
                worker.start()
            except RuntimeError:
                self.tray_cancel_slots.release()
                job.tray_cancel_running = False
                job.tray_cancel_status = "queue_unconfirmed"
            return job.tray_cancel_status

    def _cancel_tray_queue(self, job: PrintJob) -> None:
        status = "queue_unconfirmed"
        try:
            status = self._cancel_job(job)
        except OSError:
            logging.getLogger(SERVICE_NAME).exception("Windows 未能确认撤销托盘打印任务")
        finally:
            with self.lock:
                job.tray_cancel_status = status
                job.tray_cancel_running = False
                self.tray_cancel_slots.release()
            logging.getLogger(SERVICE_NAME).info("托盘 Windows 作业撤销结果：%s", status)


def _request_id(payload: dict[str, Any], *, required: bool = False) -> str | None:
    value = payload.get("request_id")
    if value is None and not required:
        return None
    if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{32}", value):
        raise ValueError("打印任务编号格式不正确")
    return value


@dataclass(frozen=True)
class AgentConfig:
    printer_name: str
    port: int
    gap_mm: float
    direction: int
    invert_bitmap: bool
    allowed_origins: frozenset[str]


def _config_int(name: str, value: Any, default: int, minimum: int, maximum: int) -> int:
    raw_value = str(value).strip() if value is not None else ""
    try:
        value = int(raw_value) if raw_value else default
    except ValueError as exc:
        raise ValueError(f"{name} 必须是整数") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} 必须在 {minimum} 到 {maximum} 之间")
    return value


def _config_float(name: str, value: Any, default: float, minimum: float, maximum: float) -> float:
    raw_value = str(value).strip() if value is not None else ""
    try:
        value = float(raw_value) if raw_value else default
    except ValueError as exc:
        raise ValueError(f"{name} 必须是数字") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} 必须在 {minimum} 到 {maximum} 之间")
    return value


def _config_bool(name: str, value: Any, default: bool) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    normalized = str(value).strip().casefold()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ValueError(f"{name} 必须是 true 或 false")


def _default_config_path() -> Path:
    configured_path = os.getenv("HEDE_PRINT_AGENT_CONFIG", "").strip()
    if configured_path:
        return Path(configured_path).expanduser()
    if getattr(sys, "frozen", False):
        sibling_path = Path(sys.executable).resolve().with_name("HedePrintAgent.config.json")
        if sibling_path.exists():
            return sibling_path
    program_data = Path(os.getenv("PROGRAMDATA", r"C:\ProgramData"))
    return program_data / SERVICE_NAME / CONFIG_FILE_NAME


def _read_config_file(config_path: Path) -> dict[str, Any]:
    if not config_path.exists():
        return {}
    try:
        payload = json.loads(config_path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"无法读取配置文件 {config_path}：{exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError(f"配置文件 {config_path} 必须是 JSON 对象")
    return payload


def load_config(config_path: str | Path | None = None) -> AgentConfig:
    payload = _read_config_file(Path(config_path) if config_path else _default_config_path())
    origins_value = os.getenv("HEDE_PRINT_ALLOWED_ORIGINS")
    if origins_value is None:
        configured_origins_value = payload.get("allowed_origins", DEFAULT_ALLOWED_ORIGINS)
        if isinstance(configured_origins_value, str):
            origin_values = configured_origins_value.split(",")
        elif isinstance(configured_origins_value, (list, tuple)):
            origin_values = configured_origins_value
        else:
            raise ValueError("allowed_origins 必须是字符串数组")
    else:
        origin_values = origins_value.split(",")
    configured_origins = {
        str(value).strip().rstrip("/")
        for value in origin_values
        if str(value).strip()
    }
    printer_name = os.getenv("TSC_PRINTER_NAME")
    if printer_name is None:
        printer_name = str(payload.get("printer_name", DEFAULT_PRINTER_NAME))
    return AgentConfig(
        printer_name=printer_name.strip() or DEFAULT_PRINTER_NAME,
        port=_config_int(
            "TSC_PRINT_AGENT_PORT",
            os.getenv("TSC_PRINT_AGENT_PORT", payload.get("port")),
            DEFAULT_PORT,
            1,
            65_535,
        ),
        gap_mm=_config_float(
            "TSC_LABEL_GAP_MM",
            os.getenv("TSC_LABEL_GAP_MM", payload.get("gap_mm")),
            2.0,
            0.0,
            20.0,
        ),
        direction=_config_int(
            "TSC_PRINT_DIRECTION",
            os.getenv("TSC_PRINT_DIRECTION", payload.get("direction")),
            1,
            0,
            1,
        ),
        invert_bitmap=_config_bool(
            "TSC_INVERT_BITMAP",
            os.getenv("TSC_INVERT_BITMAP", payload.get("invert_bitmap")),
            True,
        ),
        allowed_origins=frozenset(configured_origins or DEFAULT_ALLOWED_ORIGINS),
    )


def is_origin_allowed(origin: str | None, configured_origins: frozenset[str]) -> bool:
    if not origin:
        return True
    normalized = origin.strip().rstrip("/")
    if normalized in configured_origins:
        return True
    try:
        parsed = urlsplit(normalized)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            return False
        if parsed.hostname == "localhost":
            return True
        return ipaddress.ip_address(parsed.hostname).is_private
    except ValueError:
        return False


def _number(value: Any, field_name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{field_name} 格式不正确")
    try:
        return float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field_name} 格式不正确") from exc


def decode_label_bitmaps(payload: Any) -> list[bytes]:
    if not isinstance(payload, dict):
        raise ValueError("请求内容必须是 JSON 对象")
    paper_width = _number(payload.get("paper_width_mm"), "paper_width_mm")
    paper_height = _number(payload.get("paper_height_mm"), "paper_height_mm")
    height_mm = next((h for h in LABEL_HEIGHTS_MM if isclose(paper_height, h, abs_tol=0.01)), None)
    if height_mm is None or not isclose(paper_width, LABEL_WIDTH_MM, abs_tol=0.01):
        raise ValueError("打印服务支持 80×50 mm 和 80×60 mm 鞋盒标签")
    height_dots = height_mm * DOTS_PER_MM
    bitmap_bytes = LABEL_ROW_BYTES * height_dots

    labels = payload.get("labels")
    if not isinstance(labels, list) or not labels:
        raise ValueError("没有可打印的标签")

    decoded_labels: list[bytes] = []
    for index, label in enumerate(labels, start=1):
        if not isinstance(label, dict):
            raise ValueError(f"第 {index} 张标签格式不正确")
        if label.get("width") != LABEL_WIDTH_DOTS or label.get("height") != height_dots:
            raise ValueError(f"第 {index} 张标签必须是 {LABEL_WIDTH_DOTS}×{height_dots} 点阵")
        encoded = label.get("data_base64")
        if not isinstance(encoded, str) or not encoded:
            raise ValueError(f"第 {index} 张标签没有点阵数据")
        try:
            bitmap = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError(f"第 {index} 张标签的点阵编码无效") from exc
        if len(bitmap) != bitmap_bytes:
            raise ValueError(
                f"第 {index} 张标签点阵长度不正确，应为 {bitmap_bytes} 字节"
            )
        decoded_labels.append(bitmap)
    return decoded_labels


def _format_mm(value: float) -> str:
    return f"{value:.2f}".rstrip("0").rstrip(".")


def build_tspl_job(
    bitmaps: list[bytes],
    *,
    gap_mm: float,
    direction: int,
    invert_bitmap: bool = True,
) -> bytes:
    commands: list[bytes] = []
    if not bitmaps:
        return b""
    height_mm = LABEL_HEIGHT_BY_BYTES.get(len(bitmaps[0]))
    if height_mm is None:
        raise ValueError("标签点阵长度不正确")
    for bitmap in bitmaps:
        if len(bitmap) != len(bitmaps[0]):
            raise ValueError("标签点阵长度不正确")
        printer_bitmap = bytes(value ^ 0xFF for value in bitmap) if invert_bitmap else bitmap
        commands.extend(
            [
                f"SIZE {LABEL_WIDTH_MM} mm,{height_mm} mm\r\n".encode("ascii"),
                f"GAP {_format_mm(gap_mm)} mm,0 mm\r\n".encode("ascii"),
                f"DIRECTION {direction}\r\n".encode("ascii"),
                b"REFERENCE 0,0\r\n",
                b"CLS\r\n",
                f"BITMAP 0,0,{LABEL_ROW_BYTES},{height_mm * DOTS_PER_MM},0,".encode("ascii"),
                printer_bitmap,
                b"\r\nPRINT 1,1\r\n",
            ]
        )
    return b"".join(commands)


class DOC_INFO_1W(ctypes.Structure):
    _fields_ = [
        ("pDocName", wintypes.LPWSTR),
        ("pOutputFile", wintypes.LPWSTR),
        ("pDatatype", wintypes.LPWSTR),
    ]


class SYSTEMTIME(ctypes.Structure):
    _fields_ = [(field, wintypes.WORD) for field in (
        "wYear", "wMonth", "wDayOfWeek", "wDay", "wHour", "wMinute", "wSecond", "wMilliseconds",
    )]


class JOB_INFO_1W(ctypes.Structure):
    _fields_ = [
        ("JobId", wintypes.DWORD),
        ("pPrinterName", wintypes.LPWSTR),
        ("pMachineName", wintypes.LPWSTR),
        ("pUserName", wintypes.LPWSTR),
        ("pDocument", wintypes.LPWSTR),
        ("pDatatype", wintypes.LPWSTR),
        ("pStatus", wintypes.LPWSTR),
        ("Status", wintypes.DWORD),
        ("Priority", wintypes.DWORD),
        ("Position", wintypes.DWORD),
        ("TotalPages", wintypes.DWORD),
        ("PagesPrinted", wintypes.DWORD),
        ("Submitted", SYSTEMTIME),
    ]


class PRINTER_INFO_4W(ctypes.Structure):
    _fields_ = [
        ("pPrinterName", wintypes.LPWSTR),
        ("pServerName", wintypes.LPWSTR),
        ("Attributes", wintypes.DWORD),
    ]


PRINTER_ENUM_LOCAL = 0x00000002
PRINTER_ENUM_CONNECTIONS = 0x00000004
ERROR_INSUFFICIENT_BUFFER = 122
JOB_CONTROL_DELETE = 5
JOB_STATUS_DELETING = 0x0004
JOB_STATUS_PRINTED = 0x0080
JOB_STATUS_DELETED = 0x0100
JOB_STATUS_COMPLETE = 0x1000


def _load_winspool():
    if os.name != "nt":
        raise OSError("Hede 打印服务只能运行在 Windows 上")
    winspool = ctypes.WinDLL("winspool.drv", use_last_error=True)
    winspool.OpenPrinterW.argtypes = [wintypes.LPWSTR, ctypes.POINTER(wintypes.HANDLE), ctypes.c_void_p]
    winspool.OpenPrinterW.restype = wintypes.BOOL
    winspool.ClosePrinter.argtypes = [wintypes.HANDLE]
    winspool.ClosePrinter.restype = wintypes.BOOL
    winspool.StartDocPrinterW.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p]
    winspool.StartDocPrinterW.restype = wintypes.DWORD
    winspool.EndDocPrinter.argtypes = [wintypes.HANDLE]
    winspool.EndDocPrinter.restype = wintypes.BOOL
    winspool.AbortPrinter.argtypes = [wintypes.HANDLE]
    winspool.AbortPrinter.restype = wintypes.BOOL
    winspool.GetJobW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD,
        ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
    ]
    winspool.GetJobW.restype = wintypes.BOOL
    winspool.SetJobW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD,
    ]
    winspool.SetJobW.restype = wintypes.BOOL
    winspool.StartPagePrinter.argtypes = [wintypes.HANDLE]
    winspool.StartPagePrinter.restype = wintypes.BOOL
    winspool.EndPagePrinter.argtypes = [wintypes.HANDLE]
    winspool.EndPagePrinter.restype = wintypes.BOOL
    winspool.WritePrinter.argtypes = [
        wintypes.HANDLE,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    ]
    winspool.WritePrinter.restype = wintypes.BOOL
    winspool.EnumPrintersW.argtypes = [
        wintypes.DWORD,
        wintypes.LPWSTR,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(wintypes.DWORD),
    ]
    winspool.EnumPrintersW.restype = wintypes.BOOL
    return winspool


def _raise_last_windows_error(action: str) -> None:
    error_code = ctypes.get_last_error()
    if error_code:
        detail = ctypes.FormatError(error_code).strip()
        raise OSError(error_code, f"{action}失败：{detail}")
    raise OSError(f"{action}失败")


def list_visible_printers() -> list[str]:
    winspool = _load_winspool()
    flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS
    bytes_needed = wintypes.DWORD()
    printers_returned = wintypes.DWORD()
    winspool.EnumPrintersW(
        flags,
        None,
        4,
        None,
        0,
        ctypes.byref(bytes_needed),
        ctypes.byref(printers_returned),
    )
    error_code = ctypes.get_last_error()
    if not bytes_needed.value:
        if error_code not in {0, ERROR_INSUFFICIENT_BUFFER}:
            _raise_last_windows_error("枚举打印机")
        return []

    buffer = ctypes.create_string_buffer(bytes_needed.value)
    if not winspool.EnumPrintersW(
        flags,
        None,
        4,
        ctypes.cast(buffer, ctypes.c_void_p),
        bytes_needed.value,
        ctypes.byref(bytes_needed),
        ctypes.byref(printers_returned),
    ):
        _raise_last_windows_error("枚举打印机")
    printers = ctypes.cast(buffer, ctypes.POINTER(PRINTER_INFO_4W))
    return sorted(
        {
            printers[index].pPrinterName.strip()
            for index in range(printers_returned.value)
            if printers[index].pPrinterName and printers[index].pPrinterName.strip()
        },
        key=str.casefold,
    )


def _normalized_printer_name(value: str) -> str:
    return re.sub(r"[^0-9a-z]+", "", value.casefold())


def check_printer(printer_name: str) -> str:
    winspool = _load_winspool()
    printer_handle = wintypes.HANDLE()
    if winspool.OpenPrinterW(printer_name, ctypes.byref(printer_handle), None):
        winspool.ClosePrinter(printer_handle)
        return printer_name

    first_error_code = ctypes.get_last_error()
    first_error_detail = (
        ctypes.FormatError(first_error_code).strip() if first_error_code else "未知错误"
    )
    visible_printers = list_visible_printers()
    configured_normalized = _normalized_printer_name(printer_name)
    candidates = [
        name
        for name in visible_printers
        if name.casefold() == printer_name.casefold()
        or _normalized_printer_name(name) == configured_normalized
    ]
    seen: set[str] = set()
    for candidate in candidates:
        if candidate.casefold() in seen:
            continue
        seen.add(candidate.casefold())
        printer_handle = wintypes.HANDLE()
        if winspool.OpenPrinterW(candidate, ctypes.byref(printer_handle), None):
            winspool.ClosePrinter(printer_handle)
            return candidate
    raise OSError(
        first_error_code,
        f"打开打印机 {printer_name} 失败：{first_error_detail}",
    )


def _open_printer(printer_name: str):
    winspool = _load_winspool()
    printer_handle = wintypes.HANDLE()
    if not winspool.OpenPrinterW(printer_name, ctypes.byref(printer_handle), None):
        _raise_last_windows_error(f"打开打印机 {printer_name}")
    return winspool, printer_handle


def _spooled_job_status(winspool, handle, spooler_id: int, document_name: str) -> int | None:
    needed = wintypes.DWORD()
    winspool.GetJobW(handle, spooler_id, 1, None, 0, ctypes.byref(needed))
    if not needed.value:
        if ctypes.get_last_error() in (2, 87):
            return None
        _raise_last_windows_error("查询打印任务")
    buffer = ctypes.create_string_buffer(needed.value)
    if not winspool.GetJobW(handle, spooler_id, 1, buffer, needed.value, ctypes.byref(needed)):
        if ctypes.get_last_error() in (2, 87):
            return None
        _raise_last_windows_error("查询打印任务")
    job = ctypes.cast(buffer, ctypes.POINTER(JOB_INFO_1W)).contents
    # Windows can reuse job IDs. Only act on this request's document.
    return job.Status if job.pDocument == document_name else None


def cancel_spooled_print_job(printer_name: str, spooler_id: int, document_name: str) -> str:
    winspool, printer_handle = _open_printer(printer_name)
    try:
        status = _spooled_job_status(winspool, printer_handle, spooler_id, document_name)
        if status is None:
            return "not_in_queue"
        if status & JOB_STATUS_DELETED:
            return "cancelled"
        if not status & JOB_STATUS_DELETING:
            if status & (JOB_STATUS_PRINTED | JOB_STATUS_COMPLETE):
                return "not_in_queue"
            if not winspool.SetJobW(printer_handle, spooler_id, 0, None, JOB_CONTROL_DELETE):
                if ctypes.get_last_error() in (2, 87):
                    return "not_in_queue"
                _raise_last_windows_error("取消打印任务")
        deadline = time.monotonic() + QUEUE_CANCEL_TIMEOUT_SECONDS
        while True:
            status = _spooled_job_status(winspool, printer_handle, spooler_id, document_name)
            if status is None or status & JOB_STATUS_DELETED:
                return "cancelled"
            if time.monotonic() >= deadline:
                return "queue_pending"
            time.sleep(QUEUE_POLL_INTERVAL_SECONDS)
    finally:
        winspool.ClosePrinter(printer_handle)


def send_raw_to_printer(
    printer_name: str, payload: bytes,
    job: PrintJob | None = None, registry: PrintJobRegistry | None = None,
    *, more_batches: bool = False,
) -> None:
    winspool, printer_handle = _open_printer(printer_name)
    document_started = False
    try:
        document_info = DOC_INFO_1W(job.document_name if job else "Hede 鞋盒标签", None, "RAW")
        if job is not None and job.cancelled.is_set():
            raise PrintCancelled()
        spooler_id = winspool.StartDocPrinterW(printer_handle, 1, ctypes.byref(document_info))
        if not spooler_id:
            _raise_last_windows_error("创建打印任务")
        document_started = True
        if job is not None and registry is not None:
            with registry.lock:
                job.printer_name = printer_name
                job.spooler_id = spooler_id
                job.has_unsent_batches = more_batches
        if job is not None and job.cancelled.is_set():
            raise PrintCancelled()
        if not winspool.StartPagePrinter(printer_handle):
            _raise_last_windows_error("开始打印页面")
        buffer = ctypes.create_string_buffer(payload)
        bytes_written = wintypes.DWORD()
        if job is not None and job.cancelled.is_set():
            raise PrintCancelled()
        if not winspool.WritePrinter(
            printer_handle,
            ctypes.cast(buffer, ctypes.c_void_p),
            len(payload),
            ctypes.byref(bytes_written),
        ):
            _raise_last_windows_error("写入打印数据")
        if bytes_written.value != len(payload):
            raise OSError(f"打印数据未完整写入：{bytes_written.value}/{len(payload)} 字节")
        if job is not None and job.cancelled.is_set():
            raise PrintCancelled()
        if not winspool.EndPagePrinter(printer_handle):
            _raise_last_windows_error("结束打印页面")
        if job is not None and job.cancelled.is_set():
            raise PrintCancelled()
        if not winspool.EndDocPrinter(printer_handle):
            _raise_last_windows_error("提交打印任务")
        document_started = False
    except BaseException:
        if document_started:
            if not winspool.AbortPrinter(printer_handle):
                logging.getLogger(SERVICE_NAME).warning("Windows 未能确认中止当前 RAW 打印作业")
        raise
    finally:
        winspool.ClosePrinter(printer_handle)


def _wait_for_batch(printer_name: str, job: PrintJob, deadline: float) -> None:
    winspool, handle = _open_printer(printer_name)
    deleting_since = None
    try:
        while not job.cancelled.is_set():
            status = _spooled_job_status(winspool, handle, job.spooler_id, job.document_name)
            if job.cancelled.is_set():
                raise PrintCancelled()
            # Status is a bitmask. A completed job can be marked for cleanup in
            # the same poll. Only a completion flag can resolve a pending deletion.
            if status is not None and status & (JOB_STATUS_PRINTED | JOB_STATUS_COMPLETE):
                if deleting_since is not None or status & (JOB_STATUS_DELETING | JOB_STATUS_DELETED):
                    logging.getLogger(SERVICE_NAME).info(
                        "批次已完成，队列清理，任务=%s，作业=%s，状态=0x%04X",
                        job.request_id, job.spooler_id, status)
                return
            if status is None and deleting_since is None:
                return
            now = time.monotonic()
            if status is not None and status & JOB_STATUS_DELETING and deleting_since is None:
                deleting_since = now
            if (status is None or status & JOB_STATUS_DELETED
                    or (deleting_since is not None and now - deleting_since >= QUEUE_CANCEL_TIMEOUT_SECONDS)):
                raise QueueInterrupted("作业已消失" if status is None else f"状态=0x{status:04X}")
            if now >= deadline:
                raise OSError("Windows 打印队列等待超时，已停止发送剩余标签，请检查打印机和队列")
            job.cancelled.wait(QUEUE_POLL_INTERVAL_SECONDS)
        raise PrintCancelled()
    finally:
        winspool.ClosePrinter(handle)


def dispatch_paced_print(printer_name: str, bitmaps: list[bytes], config: AgentConfig,
                         job: PrintJob, registry: PrintJobRegistry) -> None:
    deadline = time.monotonic() + PRINT_DISPATCH_TIMEOUT_SECONDS
    while not registry.dispatch_lock.acquire(timeout=QUEUE_POLL_INTERVAL_SECONDS):
        if job.cancelled.is_set():
            raise PrintCancelled()
        if time.monotonic() >= deadline:
            raise OSError("打印服务正忙，本次任务尚未发送")
    try:
        with registry.tray_dispatch(job):
            for offset in range(0, len(bitmaps), PRINT_BATCH_SIZE):
                if job.cancelled.is_set():
                    raise PrintCancelled()
                if time.monotonic() >= deadline:
                    raise OSError("打印等待超时，已停止发送剩余标签")
                batch = bitmaps[offset:offset + PRINT_BATCH_SIZE]
                payload = build_tspl_job(batch, gap_mm=config.gap_mm, direction=config.direction,
                                         invert_bitmap=config.invert_bitmap)
                send_raw_to_printer(printer_name, payload, job, registry,
                                    more_batches=offset + len(batch) < len(bitmaps))
                end = offset + len(batch)
                logging.getLogger(SERVICE_NAME).info(
                    "已提交至 Windows，任务=%s，作业=%s，第 %d–%d 张，共 %d 张",
                    job.request_id, job.spooler_id, offset + 1, end, len(bitmaps))
                try:
                    _wait_for_batch(printer_name, job, deadline)
                except QueueInterrupted as exc:
                    logging.getLogger(SERVICE_NAME).warning(
                        "Windows 队列中断，任务=%s，作业=%s，%s，第 %d–%d 张，共 %d 张",
                        job.request_id, job.spooler_id, exc, offset + 1, end, len(bitmaps))
                    remaining = f"后续 {len(bitmaps) - end} 张未发送。" if end < len(bitmaps) else ""
                    raise QueueInterrupted(
                        f"Windows 打印队列报告任务被移除，第 {offset + 1}–{end} 张未确认完成。"
                        f"{remaining}请先核对实际出纸和打印队列，只补打缺少的标签。"
                    ) from exc
    finally:
        registry.dispatch_lock.release()


class PrintAgentServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], config: AgentConfig):
        super().__init__(server_address, PrintAgentHandler)
        self.config = config
        self.print_jobs = PrintJobRegistry()
        self.tray_lock = threading.Lock()
        self.active_prints = 0
        self.tray_printer = config.printer_name

    def tray_status(self) -> dict[str, Any]:
        with self.tray_lock, self.print_jobs.lock:
            registry = self.print_jobs
            status = {"printer": self.tray_printer, "active_prints": self.active_prints}
            if registry.current_tray_id:
                status["current_job"] = registry.current_tray_id
            key = registry.tray_jobs.get(registry.last_tray_id)
            if key is not None:
                job = registry.jobs[key]
                if time.monotonic() - job.created_at < PRINT_JOB_RETENTION_SECONDS:
                    status["last_job"] = registry.last_tray_id
                    status["cancel_status"] = job.tray_cancel_status
            return status


class PrintAgentHandler(BaseHTTPRequestHandler):
    server: PrintAgentServer
    protocol_version = "HTTP/1.1"
    server_version = f"HedePrintAgent/{AGENT_VERSION}"

    def _origin(self) -> str | None:
        return self.headers.get("Origin")

    def _origin_allowed(self) -> bool:
        return is_origin_allowed(self._origin(), self.server.config.allowed_origins)

    def _cors_headers(self) -> dict[str, str]:
        origin = self._origin()
        headers = {
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Access-Control-Allow-Private-Network": "true",
            "Vary": "Origin, Access-Control-Request-Private-Network",
        }
        if origin and self._origin_allowed():
            headers["Access-Control-Allow-Origin"] = origin
        return headers

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in self._cors_headers().items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def _reject_disallowed_origin(self) -> bool:
        if self._origin_allowed():
            return False
        self._send_json(403, {"ok": False, "error": "当前网页来源不允许使用本机打印服务"})
        return True

    def _is_desktop_request(self) -> bool:
        return (self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"
                and self._origin() is None and self.headers.get("Sec-Fetch-Site") is None)

    def do_OPTIONS(self) -> None:  # noqa: N802
        if self._reject_disallowed_origin():
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        for name, value in self._cors_headers().items():
            self.send_header(name, value)
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/tray-status":
            # Only the local desktop helper needs the print activity status.
            if not self._is_desktop_request():
                self.send_error(403)
            else:
                self._send_json(200, self.server.tray_status())
            return
        if self._reject_disallowed_origin():
            return
        if self.path != "/health":
            self._send_json(404, {"ok": False, "error": "接口不存在"})
            return
        try:
            resolved_printer = check_printer(self.server.config.printer_name)
        except OSError as exc:
            try:
                visible_printers = list_visible_printers()
            except OSError:
                visible_printers = []
            logging.getLogger(SERVICE_NAME).warning(
                "打印机检查失败，配置=%s，可见打印机=%s，错误=%s",
                self.server.config.printer_name,
                visible_printers,
                exc,
            )
            self._send_json(
                503,
                {
                    "ok": False,
                    "printer": self.server.config.printer_name,
                    "error": str(exc),
                    "visible_printers": visible_printers,
                },
            )
            return
        with self.server.tray_lock:
            self.server.tray_printer = resolved_printer
        self._send_json(
            200,
            {
                "ok": True,
                "printer": resolved_printer,
                "configured_printer": self.server.config.printer_name,
                "version": AGENT_VERSION,
                "status": "ready",
                "capabilities": ["cancel_print_job", "paced_print", "tray_status", "label_80x50"],
                "paper_sizes_mm": [[LABEL_WIDTH_MM, h] for h in LABEL_HEIGHTS_MM],
            },
        )

    def do_POST(self) -> None:  # noqa: N802
        if self._reject_disallowed_origin():
            return
        if self.path not in ("/print", "/print-paced", "/cancel", "/tray-cancel"):
            self._send_json(404, {"ok": False, "error": "接口不存在"})
            return
        if self.path == "/tray-cancel" and not self._is_desktop_request():
            self.send_error(403)
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"ok": False, "error": "Content-Length 格式不正确"})
            return
        if content_length <= 0:
            self._send_json(400, {"ok": False, "error": "请求内容为空"})
            return
        if self.path in {"/cancel", "/tray-cancel"} and content_length > 1024:
            self._send_json(413, {"ok": False, "error": "打印数据过大"})
            return

        printing = False
        try:
            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("打印请求必须是 JSON 对象")
            request_id = _request_id(payload, required=self.path != "/print")
            if self.path == "/tray-cancel":
                status = self.server.print_jobs.cancel_from_tray(request_id)
                if status != "not_received":
                    logging.getLogger(SERVICE_NAME).info("托盘撤销打印：%s", status)
                self._send_json(200, {"ok": True, "status": status})
                return
            if self.path == "/cancel":
                status = self.server.print_jobs.cancel(request_id, self._origin())
                self._send_json(200, {"ok": True, "status": status})
                return
            job = self.server.print_jobs.register(request_id, self._origin()) if request_id else None
            bitmaps = decode_label_bitmaps(payload)
            resolved_printer = check_printer(self.server.config.printer_name)
            with self.server.tray_lock:
                self.server.tray_printer = resolved_printer
                self.server.active_prints += 1
                printing = True
            if self.path == "/print-paced":
                dispatch_paced_print(resolved_printer, bitmaps, self.server.config, job, self.server.print_jobs)
            else:
                raw_job = build_tspl_job(bitmaps, gap_mm=self.server.config.gap_mm,
                                         direction=self.server.config.direction,
                                         invert_bitmap=self.server.config.invert_bitmap)
                if job is not None:
                    send_raw_to_printer(resolved_printer, raw_job, job, self.server.print_jobs)
                else:
                    send_raw_to_printer(resolved_printer, raw_job)
        except QueueInterrupted as exc:
            self._send_json(409, {"ok": False, "code": "queue_interrupted", "error": str(exc)})
            return
        except PrintCancelled:
            self._send_json(409, {"ok": False, "code": "cancelled",
                                  "error": "已收到网页或托盘的取消请求。请核对实际出纸，打印机可能继续输出已接收的标签。"})
            return
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"ok": False, "error": "请求不是有效的 JSON"})
            return
        except ValueError as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})
            return
        except OSError as exc:
            logging.getLogger(SERVICE_NAME).exception("打印任务失败：%s", exc)
            self._send_json(503, {"ok": False, "error": str(exc)})
            return
        finally:
            if printing:
                with self.server.tray_lock:
                    self.server.active_prints -= 1

        self._send_json(
            200,
            {
                "ok": True,
                "printed": len(bitmaps),
                "printer": resolved_printer,
            },
        )

    def log_message(self, message_format: str, *args: object) -> None:
        logging.getLogger(SERVICE_NAME).info(
            "%s %s", self.client_address[0], message_format % args
        )


def _default_log_path() -> Path:
    program_data = Path(os.getenv("PROGRAMDATA", r"C:\ProgramData"))
    return program_data / SERVICE_NAME / "logs" / "service.log"


def configure_logging(*, service_mode: bool) -> logging.Logger:
    logger = logging.getLogger(SERVICE_NAME)
    logger.setLevel(logging.INFO)
    logger.handlers.clear()
    formatter = logging.Formatter("%(asctime)s %(levelname)s %(message)s")
    if service_mode:
        log_path = _default_log_path()
        log_path.parent.mkdir(parents=True, exist_ok=True)
        handler: logging.Handler = RotatingFileHandler(
            log_path,
            maxBytes=5 * 1024 * 1024,
            backupCount=5,
            encoding="utf-8",
        )
    else:
        handler = logging.StreamHandler()
    handler.setFormatter(formatter)
    logger.addHandler(handler)
    return logger


def create_server(config: AgentConfig) -> PrintAgentServer:
    return PrintAgentServer(("127.0.0.1", config.port), config)


class SERVICE_STATUS(ctypes.Structure):
    _fields_ = [
        ("dwServiceType", wintypes.DWORD),
        ("dwCurrentState", wintypes.DWORD),
        ("dwControlsAccepted", wintypes.DWORD),
        ("dwWin32ExitCode", wintypes.DWORD),
        ("dwServiceSpecificExitCode", wintypes.DWORD),
        ("dwCheckPoint", wintypes.DWORD),
        ("dwWaitHint", wintypes.DWORD),
    ]


SERVICE_WIN32_OWN_PROCESS = 0x00000010
SERVICE_STOPPED = 0x00000001
SERVICE_START_PENDING = 0x00000002
SERVICE_STOP_PENDING = 0x00000003
SERVICE_RUNNING = 0x00000004
SERVICE_ACCEPT_STOP = 0x00000001
SERVICE_ACCEPT_SHUTDOWN = 0x00000004
SERVICE_CONTROL_STOP = 0x00000001
SERVICE_CONTROL_SHUTDOWN = 0x00000005
NO_ERROR = 0
ERROR_FAILED_SERVICE_CONTROLLER_CONNECT = 1063

SERVICE_MAIN_FUNCTION = ctypes.WINFUNCTYPE(None, wintypes.DWORD, ctypes.POINTER(wintypes.LPWSTR))
HANDLER_FUNCTION = ctypes.WINFUNCTYPE(None, wintypes.DWORD)


class SERVICE_TABLE_ENTRY(ctypes.Structure):
    _fields_ = [
        ("lpServiceName", wintypes.LPWSTR),
        ("lpServiceProc", SERVICE_MAIN_FUNCTION),
    ]


class WindowsServiceHost:
    def __init__(self) -> None:
        self._advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
        self._status_handle = wintypes.HANDLE()
        self._server: PrintAgentServer | None = None
        self._stopping = threading.Event()
        self._service_main_callback = SERVICE_MAIN_FUNCTION(self._service_main)
        self._control_handler_callback = HANDLER_FUNCTION(self._control_handler)
        self._configure_api()

    def _configure_api(self) -> None:
        self._advapi32.StartServiceCtrlDispatcherW.argtypes = [
            ctypes.POINTER(SERVICE_TABLE_ENTRY)
        ]
        self._advapi32.StartServiceCtrlDispatcherW.restype = wintypes.BOOL
        self._advapi32.RegisterServiceCtrlHandlerW.argtypes = [
            wintypes.LPWSTR,
            HANDLER_FUNCTION,
        ]
        self._advapi32.RegisterServiceCtrlHandlerW.restype = wintypes.HANDLE
        self._advapi32.SetServiceStatus.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(SERVICE_STATUS),
        ]
        self._advapi32.SetServiceStatus.restype = wintypes.BOOL

    def _set_status(
        self,
        state: int,
        *,
        controls: int = 0,
        exit_code: int = NO_ERROR,
        wait_hint: int = 0,
    ) -> None:
        if not self._status_handle:
            return
        status = SERVICE_STATUS(
            SERVICE_WIN32_OWN_PROCESS,
            state,
            controls,
            exit_code,
            0,
            0,
            wait_hint,
        )
        self._advapi32.SetServiceStatus(self._status_handle, ctypes.byref(status))

    def _control_handler(self, control_code: int) -> None:
        if control_code not in {SERVICE_CONTROL_STOP, SERVICE_CONTROL_SHUTDOWN}:
            return
        self._set_status(SERVICE_STOP_PENDING, wait_hint=10_000)
        self._stopping.set()
        server = self._server
        if server is not None:
            threading.Thread(target=server.shutdown, daemon=True).start()

    def _service_main(self, _argc: int, _argv: ctypes.POINTER(wintypes.LPWSTR)) -> None:
        logger = configure_logging(service_mode=True)
        self._status_handle = self._advapi32.RegisterServiceCtrlHandlerW(
            SERVICE_NAME,
            self._control_handler_callback,
        )
        if not self._status_handle:
            logger.error("注册 Windows 服务控制器失败：%s", ctypes.get_last_error())
            return
        self._set_status(SERVICE_START_PENDING, wait_hint=10_000)
        exit_code = NO_ERROR
        try:
            config = load_config()
            self._server = create_server(config)
            logger.info(
                "服务启动，打印机=%s，地址=127.0.0.1:%s，标签=80x50/80x60mm，间隙=%smm，反色=%s",
                config.printer_name,
                config.port,
                _format_mm(config.gap_mm),
                config.invert_bitmap,
            )
            self._set_status(
                SERVICE_RUNNING,
                controls=SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN,
            )
            self._server.serve_forever()
        except Exception:
            exit_code = 1
            logger.exception("打印服务运行失败")
        finally:
            if self._server is not None:
                self._server.server_close()
            logger.info("打印服务已停止")
            self._set_status(SERVICE_STOPPED, exit_code=exit_code)

    def run(self) -> None:
        service_table = (SERVICE_TABLE_ENTRY * 2)(
            SERVICE_TABLE_ENTRY(SERVICE_NAME, self._service_main_callback),
            SERVICE_TABLE_ENTRY(None, SERVICE_MAIN_FUNCTION()),
        )
        if self._advapi32.StartServiceCtrlDispatcherW(service_table):
            return
        error_code = ctypes.get_last_error()
        if error_code == ERROR_FAILED_SERVICE_CONTROLLER_CONNECT:
            raise SystemExit("该参数只能由 Windows 服务控制器启动，请先运行安装脚本。")
        _raise_last_windows_error("连接 Windows 服务控制器")


def run_console() -> None:
    logger = configure_logging(service_mode=False)
    try:
        config = load_config()
    except ValueError as exc:
        raise SystemExit(f"配置错误：{exc}") from exc

    logger.info("Hede 本机打印服务")
    logger.info("打印机：%s", config.printer_name)
    logger.info("标签：80×50 / 80×60 mm，间隙：%s mm", _format_mm(config.gap_mm))
    logger.info("地址：http://127.0.0.1:%s", config.port)
    server = create_server(config)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        logger.info("打印服务已停止")
    finally:
        server.server_close()


def main() -> None:
    if "--service" in sys.argv[1:]:
        if os.name != "nt":
            raise SystemExit("Windows 服务模式只能在 Windows 上运行。")
        WindowsServiceHost().run()
        return
    run_console()


if __name__ == "__main__":
    main()
