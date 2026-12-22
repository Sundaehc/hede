"""操作日志中间件：记所有写请求，谁在系统里干了什么。

用户 2026-11-11：想要一个所有人的操作日志，谁在系统里干了什么。

记什么：
  谁（登录 session 里的姓名 + open_id）
  什么时候
  对什么（从路径里取款号/来源 uuid）
  做了什么（按路径推动作语义）
  结果（状态码；业务结论由独立台账记录）

只记录写请求和登录回调；日常读取、资料预览与校验不记。
请求体只留白名单业务标识，不保存上传内容和登录凭证。
"""

import logging
import json
import re
from typing import Any

from fastapi import Request
from starlette.concurrency import run_in_threadpool
from starlette.middleware.base import BaseHTTPMiddleware

from jinbankuai.api.routes.auth import current_user
from jinbankuai.storage.db import get_session_factory
from jinbankuai.storage.models import JbkOperationLog

WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
SKIP_PREFIX = ("/docs", "/openapi", "/redoc", "/api/auth/", "/api/jinbankuai/assets")
MAX_BODY = 2000

# 路径 -> (动作语义, 目标类型)
ROUTES = [
    (re.compile(r"^/api/jinbankuai/qc-registrations/([^/]+)/assign$"), "qc_registration.assign", "style"),
    (re.compile(r"^/api/jinbankuai/review-conclusions/([^/]+)/decision$"), "review_conclusion.decide", "style"),
    (re.compile(r"^/api/jinbankuai/tasks/(\d+)/approve$"), "task.approve", "task"),
    (re.compile(r"^/api/jinbankuai/purchase-requests/([^/]+)/\d+/decision$"), "purchase_demand.review", "stocking_request"),
    (re.compile(r"^/api/jinbankuai/tasks/(\d+)/step$"), "task.link", "task"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/materials/import$"), "materials.import", "style"),
    (re.compile(r"^/api/jinbankuai/materials-collection/([^/]+)/submit$"), "materials.import", "identity"),
    (re.compile(r"^/api/jinbankuai/materials-collection/([^/]+)/submit-manual$"), "materials.manual", "identity"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/workflow/events$"), "workflow.event", "style"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/workflow/adopt$"), "workflow.adopt", "style"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/archive$"), "archive.save", "style"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/node$"), "node.move", "style"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/step$"), "step.update", "style"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/document$"), "document.update", "style"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/steps/([^/]+)/owners$"), "step.owners", "style"),
    (re.compile(r"^/api/jinbankuai/styles/([^/]+)/owners$"), "style.owners", "style"),
    # 真实路由是 /decide 和 /confirm（前端 2026-11-11 指出原先写成 /decision 匹配不到，
    # 会掉到兜底的 http.decide，target 也丢了）
    (re.compile(r"^/api/jinbankuai/buyer-owners/([^/]+)$"), "buyer.assign_owner", "draft"),
    (re.compile(r"^/api/jinbankuai/materials-collection/([^/]+)/factory$"), "materials.factory", "identity"),
    (re.compile(r"^/api/jinbankuai/buyer-sources/([^/]+)/operations-mark/cancel$"), "picking.operations_cancel", "source"),
    (re.compile(r"^/api/jinbankuai/buyer-sources/([^/]+)/decide$"), "picking.decide", "source"),
    (re.compile(r"^/api/jinbankuai/buyer-sources/([^/]+)/operations-mark$"), "picking.operations_mark", "source"),
    (re.compile(r"^/api/jinbankuai/buyer-sources/([^/]+)/confirm$"), "picking.confirm", "source"),
    (re.compile(r"^/api/jinbankuai/identity/([^/]+)/release$"), "identity.release", "identity"),
    (re.compile(r"^/api/jinbankuai/buyer-style-links/([^/]+)/bind-style$"), "identity.bind", "identity"),
    (re.compile(r"^/api/jinbankuai/flow/nodes/([^/]+)/owners$"), "flow.node_owners", "node"),
    (re.compile(r"^/api/jinbankuai/flow/steps/([^/]+)/owners$"), "flow.owners", "step"),
    (re.compile(r"^/api/jinbankuai/tasks/(\d+)/complete$"), "task.complete", "task"),
    (re.compile(r"^/api/jinbankuai/buyer-submissions/([^/]+)/submit$"), "buyer.submit", "draft"),
    (re.compile(r"^/api/jinbankuai/buyer-submissions/([^/]+)/copy$"), "buyer.copy", "draft"),
    (re.compile(r"^/api/jinbankuai/buyer-submissions/([^/]+)/revise$"), "buyer.revise", "draft"),
]
AUTH_ROUTES = {
    ("GET", "/api/auth/feishu/callback"): "auth.feishu_login",
    ("POST", "/api/auth/dev-login"): "auth.dev_login",
    ("POST", "/api/auth/logout"): "auth.logout",
}
logger = logging.getLogger(__name__)


def _match(path: str, method: str = "POST") -> tuple[str | None, str | None, str | None]:
    purchase_paths = {"": "create", "/attachments": "upload", "/submissions": "submit", "/confirmations": "confirm"}
    tail = path.removeprefix("/api/jinbankuai/purchase-requests")
    if tail != path and tail in purchase_paths:
        return "purchase." + purchase_paths[tail], "demand", None
    if path == "/api/jinbankuai/notification-settings":
        return "notifications.preferences", None, None
    if path == "/api/jinbankuai/styles/batch/node":
        return "node.batch", None, None
    if path == "/api/jinbankuai/styles/batch/step":
        return "step.batch", None, None
    buyer_prefix = "/api/jinbankuai/buyer-submissions"
    if path == buyer_prefix:
        return "buyer.create", "draft", None
    if path == buyer_prefix + "/media":
        return "buyer.media", None, None
    if path.startswith(buyer_prefix + "/") and path.count("/") == 4:
        return {"PATCH": "buyer.edit", "DELETE": "buyer.delete"}.get(method, "buyer.request"), "draft", path.split("/")[-1]
    if path.startswith("/api/jinbankuai/import/"):
        return "import." + path.split("/")[-1][:50], None, None
    for pat, action, kind in ROUTES:
        m = pat.match(path)
        if m:
            return action, kind, m.group(1) if kind else None
    # 兜底：用路径尾段当动作，至少能看出打了哪个接口
    tail = path.rstrip("/").split("/")[-1] if path else None
    return f"http.{tail[:58]}" if tail else None, None, None


def _summary(body: bytes) -> Any:
    if not body:
        return None
    if len(body) > MAX_BODY:
        return {"_truncated": True, "bytes": len(body)}
    try:
        data = json.loads(body)
    except (ValueError, UnicodeError):
        return None
    if isinstance(data, dict):
        # 只留可查询的业务标识，不收文件、正文、凭证或任意嵌套对象。
        keys = ("node", "step", "status", "event_type", "action", "result", "doc_type", "decision")
        return {key: data[key][:64] for key in keys if isinstance(data.get(key), str)}
    return None


def _save(entry):
    with get_session_factory()() as db:
        db.add(JbkOperationLog(**entry))
        db.commit()


def audit_context(request, *, style_id=None, node=None, step=None, status=None, target=None):
    """Only supplied by a handler after it has resolved the exact business subject."""
    data = {key: value for key, value in {
        "audit_style_id": style_id, "node": node, "step": step, "status": status,
    }.items() if value is not None}
    if target is not None:
        request.state.audit_target = target
    request.state.audit_detail = data


class OperationLogMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if not request.url.path.startswith("/jinbankuai/"):
            return await call_next(request)
        # Preserve log keys and historical frontend filters after dropping the proxy prefix.
        path = "/api" + request.url.path
        method = request.method.upper()
        auth_action = AUTH_ROUTES.get((method, path))
        if not auth_action and (method not in WRITE_METHODS or path.startswith(SKIP_PREFIX)):
            return await call_next(request)

        # Material checks are read only. Record submission identity and outcome without
        # including the workbook, the collected product fields or the private remark.
        materials_path = re.fullmatch(r"/api/jinbankuai/materials-collection/[^/]+/(preview|validate|submit|submit-manual|factory)", path)
        if method == "POST" and materials_path and materials_path.group(1) in ("preview", "validate"):
            return await call_next(request)
        body = b""
        if not auth_action and not materials_path and request.headers.get("content-type", "").startswith("application/json"):
            try:
                body = await request.body()
            except Exception:
                body = b""

        code = 500
        try:
            response = await call_next(request)
            code = response.status_code
            return response
        finally:
            try:
                # On login the actual actor is the account that just completed authorization,
                # never a browser-provided name or the session that happened to be present before.
                if auth_action in ("auth.feishu_login", "auth.dev_login"):
                    user = getattr(request.state, "audit_login_user", {})
                else:
                    user = await run_in_threadpool(current_user, request) or {}
                action, _, target = (auth_action, None, None) if auth_action else _match(path, method)
                detail = None if auth_action else {**(_summary(body) or {}), **getattr(request.state, "audit_detail", {})}
                if detail is not None and user.get("main_user"):
                    detail["hede_user_id"] = user["main_user"]["id"]
                if user:
                    await run_in_threadpool(_save, {
                        "operator_open_id": (user.get("open_id") or "")[:64] or None,
                        "operator_name": (user.get("name") or "")[:64] or None,
                        "method": method, "path": path[:255], "action": action,
                        "target": (getattr(request.state, "audit_target", None) or target or "")[:64] or None,
                        "status_code": code, "detail": detail or None,
                        "client_ip": request.client.host if request.client else None,
                    })
            except Exception:
                # An audit failure cannot change the result of a committed write.
                logger.warning("Could not save an operation log entry")
