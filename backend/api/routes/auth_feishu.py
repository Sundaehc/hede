"""Feishu OAuth for existing Hede accounts."""

from dataclasses import dataclass, field
from http.client import HTTPSConnection, HTTPException as HTTPClientError
import json
import logging
import secrets
from typing import Literal
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

from api.operation_log_utils import write_operation_log
from api.routes.auth import AuthRoute, get_current_user_from_request, require_permission, set_session_cookie
from storage.auth_repository import SESSION_COOKIE_NAME, hash_session_token


router = APIRouter(prefix="/auth/feishu", route_class=AuthRoute)
admin_router = APIRouter(prefix="/auth/admin", route_class=AuthRoute)
CALLBACK_PATH = "/api/auth/feishu/callback"
OAUTH_COOKIE = "hede_feishu_flow"
OAUTH_HOST = "open.feishu.cn"
OAUTH_REDIRECT_HEADERS = {"Referrer-Policy": "no-referrer"}
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class FeishuConfig:
    app_id: str
    app_secret: str = field(repr=False)
    tenant_key: str
    redirect_uri: str
    origin: str
    secure: bool


def _config(request: Request) -> FeishuConfig | None:
    settings = getattr(request.app.state, "settings", None)
    app_id = getattr(settings, "feishu_app_id", "")
    secret = getattr(settings, "feishu_app_secret", "")
    tenant = getattr(settings, "feishu_tenant_key", "")
    uri = getattr(settings, "feishu_redirect_uri", "")
    if not all((app_id, secret, tenant, uri)):
        return None
    try:
        url = urlsplit(uri)
        valid_scheme = url.scheme == "https" or (
            url.scheme == "http" and url.hostname in {"127.0.0.1", "localhost", "::1"}
        )
        port = url.port
    except ValueError:
        return None
    if not valid_scheme or not url.hostname or url.username is not None or url.password is not None:
        return None
    if url.path != CALLBACK_PATH or url.query or url.fragment:
        return None
    host = f"[{url.hostname}]" if ":" in url.hostname else url.hostname
    default_port = 443 if url.scheme == "https" else 80
    origin = f"{url.scheme}://{host}" + (f":{port}" if port is not None and port != default_port else "")
    return FeishuConfig(app_id, secret, tenant, uri, origin, url.scheme == "https")


class FeishuStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["login", "bind"]
    password: str = Field(default="", max_length=1024, repr=False)


class FeishuOAuthError(RuntimeError):
    pass


def _feishu_request(method: str, path: str, *, payload=None, access_token=None):
    headers = {"Accept": "application/json"}
    if payload is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    connection = HTTPSConnection(OAUTH_HOST, timeout=8)
    try:
        connection.request(method, path, body=json.dumps(payload) if payload is not None else None, headers=headers)
        response = connection.getresponse()
        if response.status != 200:
            raise FeishuOAuthError()
        parsed = json.loads(response.read(64 * 1024))
    except (OSError, HTTPClientError, ValueError) as error:
        raise FeishuOAuthError() from error
    finally:
        connection.close()
    if not isinstance(parsed, dict) or parsed.get("code", 0) != 0 or parsed.get("error"):
        raise FeishuOAuthError()
    return parsed


def _avatar_url(user: dict) -> str | None:
    for name in ("avatar_thumb", "avatar_url", "avatar_middle", "avatar_big"):
        value = user.get(name)
        if not isinstance(value, str) or not 0 < len(value) <= 4096 or any(character.isspace() for character in value):
            continue
        try:
            url = urlsplit(value)
            if (url.scheme == "https" and url.hostname and url.username is None and url.password is None
                and url.port in (None, 443) and not any(ord(character) < 32 or character == "\\" for character in value)):
                return value
        except ValueError:
            continue
    return None


def _feishu_user(config: FeishuConfig, code: str) -> tuple[str, str, str | None]:
    token = _feishu_request("POST", "/open-apis/authen/v2/oauth/token", payload={
        "grant_type": "authorization_code", "client_id": config.app_id, "client_secret": config.app_secret,
        "code": code, "redirect_uri": config.redirect_uri,
    }).get("access_token")
    if not isinstance(token, str) or not token:
        raise FeishuOAuthError()
    user = _feishu_request("GET", "/open-apis/authen/v1/user_info", access_token=token).get("data")
    if not isinstance(user, dict):
        raise FeishuOAuthError()
    open_id, tenant = user.get("open_id"), user.get("tenant_key")
    if not isinstance(open_id, str) or not open_id or not isinstance(tenant, str) or not tenant:
        raise FeishuOAuthError()
    return open_id, tenant, _avatar_url(user)


def _log_binding_change(request: Request, user_id: int, summary: str) -> None:
    try:
        write_operation_log(request, module="user", action="update", entity_type="auth_user",
                            entity_id=user_id, summary=summary)
    except Exception:
        logger.exception("Feishu binding changed but the operation log could not be saved")


@router.get("/status")
def status(request: Request):
    config = _config(request)
    if config is None:
        return {"enabled": False, "bound": False}
    user = get_current_user_from_request(request)
    repo = request.app.state.auth_repository
    return {"enabled": True, "bound": bool(user and repo.feishu_open_id(config.app_id, config.tenant_key, user["id"]))}


@router.post("/start")
def start(request: Request, response: Response, body: FeishuStart):
    config = _config(request)
    if config is None:
        raise HTTPException(503, "飞书登录尚未配置")
    if request.headers.get("origin") != config.origin:
        raise HTTPException(403, "请从已配置的中台网址使用飞书登录")
    repo = request.app.state.auth_repository
    user = get_current_user_from_request(request)
    session = request.cookies.get(SESSION_COOKIE_NAME)
    user_id = None
    if body.mode == "bind":
        if not user or not session:
            raise HTTPException(401, "请先使用中台账号登录")
        user_id = int(user["id"])
        if not repo.confirm_password(user_id, body.password):
            raise HTTPException(403, "中台账号密码不正确")
        if repo.feishu_open_id(config.app_id, config.tenant_key, user_id):
            raise HTTPException(409, "中台账号已绑定飞书，如需更换请联系管理员")
    elif user:
        raise HTTPException(409, "当前已登录，请先退出中台账号")

    state, browser_secret = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    repo.create_feishu_attempt(state, browser_secret, config.app_id, body.mode, user_id, session if user_id else None)
    response.set_cookie(OAUTH_COOKIE, browser_secret, max_age=600, path="/api/auth/feishu",
                        httponly=True, secure=config.secure, samesite="lax")
    query = urlencode({"client_id": config.app_id, "redirect_uri": config.redirect_uri,
                       "response_type": "code", "state": state})
    return {"authorize_url": f"https://accounts.feishu.cn/open-apis/authen/v1/authorize?{query}"}


@router.get("/callback")
def callback(request: Request, state: str = "", code: str = "", error: str = ""):
    config = _config(request)
    if config is None:
        raise HTTPException(503, "飞书登录尚未配置")
    repo = request.app.state.auth_repository
    secret = request.cookies.get(OAUTH_COOKIE)
    attempt = repo.take_feishu_attempt(state, secret, config.app_id) if secret and 1 <= len(state) <= 128 else None
    if attempt is None:
        path = "/account-settings" if get_current_user_from_request(request) else "/login"
        return RedirectResponse(f"{config.origin}{path}?feishu=expired", status_code=303, headers=OAUTH_REDIRECT_HEADERS)

    binding = attempt["mode"] == "bind"
    path = "/account-settings" if binding else "/login"

    def redirect(result: str = "", *, destination: str = path):
        query = f"?feishu={result}" if result else ""
        response = RedirectResponse(f"{config.origin}{destination}{query}", status_code=303, headers=OAUTH_REDIRECT_HEADERS)
        response.delete_cookie(OAUTH_COOKIE, path="/api/auth/feishu", httponly=True,
                               secure=config.secure, samesite="lax")
        return response

    if error or not code or len(code) > 2048:
        return redirect("cancelled")
    session = request.cookies.get(SESSION_COOKIE_NAME)
    current = get_current_user_from_request(request)
    if binding and (not current or not session or current["id"] != attempt["user_id"]
                    or hash_session_token(session) != attempt["session_hash"]):
        return redirect("expired", destination="/account-settings" if current else "/login")
    if not binding and current:
        return redirect("", destination="/products")
    try:
        open_id, tenant, avatar_url = _feishu_user(config, code)
    except FeishuOAuthError:
        return redirect("failed")
    if tenant != config.tenant_key:
        return redirect("tenant")
    if binding:
        if not repo.bind_feishu(config.app_id, tenant, open_id, current["id"], session, avatar_url=avatar_url):
            return redirect("conflict")
        request.state.current_user = current
        _log_binding_change(request, current["id"], "绑定飞书账号")
        return redirect("bound")

    session = repo.create_feishu_session(config.app_id, tenant, open_id,
        ip_address=request.client.host if request.client else None, user_agent=request.headers.get("user-agent"),
        avatar_url=avatar_url)
    if not session:
        return redirect("unavailable")
    response = redirect(destination="/products")
    set_session_cookie(response, session[0], secure=config.secure)
    return response


@admin_router.delete("/users/{user_id}/feishu")
def admin_unbind(request: Request, user_id: int):
    request.state.current_user = require_permission(request, "system.admin")
    config = _config(request)
    if config is None:
        raise HTTPException(503, "飞书登录尚未配置")
    repo = request.app.state.auth_repository
    if repo.unbind_feishu(config.app_id, config.tenant_key, user_id):
        _log_binding_change(request, user_id, "解除飞书绑定并撤销中台登录会话")
    return {"bound": False, "message": "已解除飞书绑定"}
