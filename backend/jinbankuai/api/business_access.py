"""Verify the session before reading business request bodies or calling handlers."""

from starlette.concurrency import run_in_threadpool
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from jinbankuai.api.routes.auth import current_user

PRIVATE_RESPONSE = "private, no-store"


class BusinessAccessMiddleware:
    def __init__(self, app: ASGIApp, *, business_prefix: str, frontend_origins: list[str]):
        self.app = app
        self.business_prefix = business_prefix.rstrip("/")
        self.frontend_origins = frozenset(frontend_origins)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope["path"]
        root = scope.get("root_path", "").rstrip("/")
        if root and (path == root or path.startswith(root + "/")):
            path = path[len(root):]
        business = path == self.business_prefix or path.startswith(self.business_prefix + "/")
        authentication = path == "/api/auth" or path.startswith("/api/auth/")
        if not (business or authentication):
            await self.app(scope, receive, send)
            return

        async def send_private(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = PRIVATE_RESPONSE
                if not any(
                    part.strip().lower() in {"cookie", "*"}
                    for value in headers.getlist("vary") for part in value.split(",")
                ):
                    headers.append("Vary", "Cookie")
            await send(message)

        if business:
            request = Request(scope)
            try:
                user = await run_in_threadpool(current_user, request)
            except HTTPException as exc:
                await JSONResponse({"detail": exc.detail}, status_code=exc.status_code)(scope, receive, send_private)
                return
            if user is None:
                await JSONResponse(
                    {"detail": "请先用飞书登录，再访问进板块"},
                    status_code=401,
                )(scope, receive, send_private)
                return
            if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
                origin = request.headers.get("origin")
                if origin is not None and origin not in self.frontend_origins:
                    await JSONResponse(
                        {"detail": "请从进板块站内发起办理"},
                        status_code=403,
                    )(scope, receive, send_private)
                    return
        await self.app(scope, receive, send_private)
