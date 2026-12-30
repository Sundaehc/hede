"""Private access history. Do not copy raw URLs, bodies, headers or responses into this log."""
from __future__ import annotations

import logging
import re
from time import monotonic

import orjson
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from api.page_access import api_page
from api.request_rate_limit import request_client_ip


logger = logging.getLogger(__name__)
_AUTH_EVENTS = {
    ("POST", "/auth/login"): "login",
    ("POST", "/auth/logout"): "logout",
    ("POST", "/auth/feishu/start"): "feishu_start",
    ("GET", "/auth/feishu/callback"): "feishu_login",
}
_SKIP = {
    "/auth/me", "/auth/options", "/auth/feishu/status", "/auth/feishu/events",
    "/jinbankuai/session", "/jinbankuai/status", "/stock-alerts/tasks/reminders",
    "/images/lookup", "/images/match-sku", "/images/refresh-product-images/status",
    "/health", "/docs", "/redoc", "/openapi.json", "/favicon.ico",
}
_PRODUCT_OPTIONS = {"/products/brands", "/products/{brand}/search-options"}
_TASK_PROGRESS = {
    "/inventory/import-template/tasks/{task_id}",
    "/inventory/import-purchase/tasks/{task_id}",
    "/inventory/export/jobs/{job_id}",
}
_SEARCH_KEYS = {
    "query", "q", "keyword", "search", "sku", "sku_prefix", "original_sku", "style_no",
    "product_code", "product_name", "supplier_name", "supplier", "suppliers", "document_number",
    "factory_code", "barcode", "color_barcode", "grade", "warehouse", "warehouses",
    "name_query", "style_code", "size_name", "color_name", "product_level", "group_name", "season_category",
}
_FILTER_KEYS = _SEARCH_KEYS | {
    "brand", "brands", "brand_scope", "year", "season", "date_start", "date_end", "snapshot_date",
    "document_type", "document_types", "counterparty_type", "platform", "kind", "status",
    "page", "page_size", "view", "sort_by", "sort_direction", "module",
}
_PRIVATE_TEXT = re.compile(
    r"(?i)(?:\b(?:bearer|basic)\s+|(?:password|passwd|secret|token|cookie|authorization|api[_-]?key|密码|口令)"
    r"""["'\s]*[:=：]|https?://)"""
)


def _text(value: object) -> str:
    text = " ".join(str(value).split()).replace("\x00", "")
    return "[redacted]" if _PRIVATE_TEXT.search(text) else text[:128]


def _column_filters(raw: str) -> dict:
    # Goods and fine-table filters can contain thousands of values and free-text columns.
    if len(raw) > 32768:
        return {"truncated": True}
    try:
        columns = orjson.loads(raw)
    except orjson.JSONDecodeError:
        return {}
    if not isinstance(columns, list) or not columns:
        return {}
    result = {"count": len(columns)}
    for column in columns[:8]:
        if not isinstance(column, dict):
            continue
        key = column.get("field")
        if not isinstance(key, str) or key not in _FILTER_KEYS:
            continue
        values = column.get("values") or [column.get("value")]
        if isinstance(values, list):
            result[key] = [_text(value) for value in values[:8] if isinstance(value, str)]
    return result


def _filters(request: Request, route: str) -> dict:
    if route == "/auth/admin/access-logs" or (route.startswith("/auth/") and not route.startswith("/auth/admin/")):
        return {}
    allowed = _FILTER_KEYS
    if route.startswith("/inventory/counterparty-ledger") or route == "/inventory/supplier-ledger/export":
        allowed = allowed | {"name"}
    fields = {}
    for key in request.query_params:
        if key in allowed:
            values = [_text(value) for value in request.query_params.getlist(key)[:8] if value.strip()]
            if values:
                fields[key] = values[0] if len(values) == 1 else values
    if route.startswith(("/fine-table", "/product-goods")) and (raw := request.query_params.get("filters")):
        if columns := _column_filters(raw):
            fields["columns"] = columns
    # For JSON search routes, the handler supplies only validated business fields.
    params = getattr(request.state, "audit_detail_filters", None)
    if params:
        fields.update(page=params["page"], page_size=params["page_size"],
                      product_code_count=params["product_code_count"],
                      product_code_values=[_text(v) if v is not None else None for v in params["product_code_values"]])
        if params["product_code"]:
            fields["product_code"] = _text(params["product_code"])
    return fields


def _event(request: Request, status: int, elapsed: int) -> dict | None:
    path = request.scope["path"]
    method = request.method
    state = request.state
    actor = getattr(state, "audit_actor", None) or getattr(state, "current_user", None) or {}
    event_type = _AUTH_EVENTS.get((method, path))
    # Authentication may short-circuit before routing. Never persist an unmatched raw path.
    route = getattr(request.scope.get("route"), "path", None)
    if not route:
        if event_type:
            route = path
        elif status in (401, 403, 429):
            route = api_page(request) or ("/jinbankuai" if path.startswith("/jinbankuai/") else "/unknown")
        else:
            return None

    outcome = "success" if status < 400 else "failed"
    details = {}
    # Only skip normal background reads. Never infer task success from HTTP 200.
    if method == "GET" and actor and 200 <= status < 300:
        progress = getattr(state, "audit_task_status", None) if route in _TASK_PROGRESS else None
        if not request.scope.get("query_string") and not getattr(state, "audit_log_ids", None):
            if route in _PRODUCT_OPTIONS or progress in {"queued", "running"}:
                return None
        if progress in {"succeeded", "ready", "cancelled", "failed"}:
            details["task_status"] = progress
            if progress == "failed":
                outcome = "failed"
    if event_type == "login":
        if not actor and (name := getattr(state, "audit_login_name", None)):
            details["attempted_username"] = _text(name)
    elif event_type in {"feishu_start", "feishu_login"}:
        mode = getattr(state, "audit_feishu_mode", None)
        if mode:
            details["mode"] = mode
        if event_type == "feishu_login":
            if mode == "bind":
                event_type = "feishu_bind"
            result = getattr(state, "audit_feishu_result", "failed")
            details["result"] = result
            if result not in {"signed_in", "bound"}:
                outcome = "skipped" if result == "already_signed_in" else "failed"
    elif not event_type:
        activity = getattr(state, "audit_activity", None)
        if activity and actor:
            event_type = activity["event"]
            details = {key: _text(value) if isinstance(value, str) else value
                       for key, value in activity.items() if key != "event"}
        else:
            if actor:
                for key, value in request.path_params.items():
                    if key in {"brand", "style_no", "sku"} or (
                        (key == "id" or key.endswith("_id")) and str(value).isdecimal()
                    ):
                        details[key] = _text(value)
                if fields := _filters(request, route):
                    details["filters"] = fields
            if method == "GET" and route in _TASK_PROGRESS:
                event_type = "view"
            elif "export" in route or request.query_params.get("purpose") == "export":
                event_type = "export"
            elif method in {"GET", "HEAD"} or route.endswith("/query"):
                filters = details.get("filters", {})
                searching = _SEARCH_KEYS.intersection(filters) or "columns" in filters or route.endswith("/query")
                event_type = "search" if searching else "view"
            else:
                event_type = "write"
    if ids := getattr(state, "audit_log_ids", None):
        details["operation_log_ids"] = ids
    if status == 403:
        outcome = "denied"
    elif status == 429:
        outcome = "rate_limited"

    return {
        "event_type": event_type, "outcome": outcome, "method": method, "route": route,
        "client_ip": request_client_ip(request), "status_code": status, "duration_ms": elapsed,
        "user_id": actor.get("id"), "username": actor.get("username"),
        "display_name": actor.get("display_name"), "role_code": actor.get("role_code"),
        "department_code": actor.get("department_code"), "details": details,
    }


class AccessAuditMiddleware:
    """Write after the response, including denials, without consuming streaming bodies."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] == "OPTIONS":
            await self.app(scope, receive, send)
            return
        path = scope["path"]
        if (path in _SKIP or path.startswith(("/images/serve/", "/public/"))
                or scope["method"] == "GET" and (
                    path == "/auth/me/page-tabs" or path.endswith(("/image", "/goods-image", "/goods-image-fallback"))
                )):
            await self.app(scope, receive, send)
            return
        status = 500
        scope.setdefault("state", {})["audit_log_ids"] = []
        start = monotonic()

        async def capture_status(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, capture_status)
        finally:
            try:
                event = _event(Request(scope), status, int((monotonic() - start) * 1000))
                if event is not None:
                    repo = scope["app"].state.operation_log_repository
                    await run_in_threadpool(repo.record_access, event)
            except Exception:
                # DB errors can contain parameter values. Do not print the exception.
                logger.warning("Failed to persist private access audit event")
