"""Handle encrypted Feishu Contact 2.0 events on the existing API origin."""

import base64
import hashlib
import hmac
import json
import logging
import time

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from api.routes.auth_feishu import feishu_config
from storage.feishu_offboarding import offboard_employee


FEISHU_EVENTS_PATH = "/auth/feishu/events"
USER_DELETED = "contact.user.deleted_v3"
USER_UPDATED = "contact.user.updated_v3"
MAX_EVENT_BYTES = 64 * 1024
MAX_SIGNATURE_AGE_SECONDS = 300
INVALID_EVENT = "无法验证飞书事件"
logger = logging.getLogger(__name__)
router = APIRouter()


def _json_object(raw: bytes | bytearray) -> dict:
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value


def _verify_signature(headers, raw: bytes | bytearray, encrypt_key: str) -> None:
    timestamp = headers.get("x-lark-request-timestamp", "")
    nonce = headers.get("x-lark-request-nonce", "")
    signature = headers.get("x-lark-signature", "")
    if (
        not timestamp.isascii() or not timestamp.isdigit() or len(timestamp) > 12
        or abs(time.time() - int(timestamp)) > MAX_SIGNATURE_AGE_SECONDS
        or not 1 <= len(nonce) <= 128 or not signature.isascii() or len(signature) != 64
    ):
        raise HTTPException(403, "飞书事件签名无效或已过期")
    expected = hashlib.sha256((timestamp + nonce + encrypt_key).encode("utf-8") + raw).hexdigest()
    if not hmac.compare_digest(signature, expected):
        raise HTTPException(403, "飞书事件签名无效或已过期")


def _decrypt_event(encrypted: str, encrypt_key: str) -> dict:
    # Feishu prefixes the AES-CBC ciphertext with its 16-byte IV.
    from cryptography.hazmat.primitives import padding
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    ciphertext = base64.b64decode(encrypted, validate=True)
    if len(ciphertext) < 32 or len(ciphertext) % 16:
        raise ValueError("Invalid encrypted event length")
    key = hashlib.sha256(encrypt_key.encode("utf-8")).digest()
    cipher = Cipher(algorithms.AES(key), modes.CBC(ciphertext[:16])).decryptor()
    plaintext = cipher.update(ciphertext[16:]) + cipher.finalize()
    unpad = padding.PKCS7(128).unpadder()
    return _json_object(unpad.update(plaintext) + unpad.finalize())


def _check_token(token: object, expected: str) -> None:
    if not isinstance(token, str) or not hmac.compare_digest(
        token.encode("utf-8", "surrogatepass"), expected.encode("utf-8"),
    ):
        raise HTTPException(403, INVALID_EVENT)


def _departure_open_id(event_type: str, event: object) -> str | None:
    member = event.get("object") if isinstance(event, dict) else None
    if not isinstance(member, dict):
        raise HTTPException(400, "飞书成员事件缺少人员信息")
    status = member.get("status")
    if event_type == USER_UPDATED and (
        not isinstance(status, dict) or status.get("is_resigned") is not True
    ):
        return None
    open_id = member.get("open_id")
    if not isinstance(open_id, str) or not open_id.strip() or len(open_id) > 200:
        raise HTTPException(400, "飞书离职事件缺少 open_id")
    return open_id


@router.post(FEISHU_EVENTS_PATH, include_in_schema=False)
async def receive_feishu_event(request: Request):
    settings = request.app.state.settings
    config = feishu_config(settings)
    token = getattr(settings, "feishu_event_verification_token", "")
    encrypt_key = getattr(settings, "feishu_event_encrypt_key", "")
    if not getattr(settings, "feishu_offboarding_enabled", False) or not config or not config.secure or not token or not encrypt_key:
        raise HTTPException(503, "飞书离职联动尚未配置")

    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_EVENT_BYTES:
            raise HTTPException(413, "飞书事件体过大")
        raw.extend(chunk)
    signed = "x-lark-signature" in request.headers
    try:
        payload = _json_object(raw)
        encrypted = payload.get("encrypt")
        if signed:
            _verify_signature(request.headers, raw, encrypt_key)
        if isinstance(encrypted, str) and encrypted:
            payload = _decrypt_event(encrypted, encrypt_key)
    except (ValueError, RecursionError):
        raise HTTPException(403, INVALID_EVENT) from None

    # The URL challenge can arrive without a signature and never changes data.
    if payload.get("type") == "url_verification":
        _check_token(payload.get("token"), token)
        challenge = payload.get("challenge")
        if not isinstance(challenge, str) or not 1 <= len(challenge) <= 1024:
            raise HTTPException(400, "飞书回调验证内容无效")
        return {"challenge": challenge}

    if not isinstance(encrypted, str) or not encrypted or not signed:
        raise HTTPException(403, INVALID_EVENT)
    header = payload.get("header")
    if payload.get("schema") != "2.0" or not isinstance(header, dict):
        raise HTTPException(400, "仅支持飞书事件 2.0")
    _check_token(header.get("token"), token)
    if header.get("app_id") != config.app_id or header.get("tenant_key") != config.tenant_key:
        raise HTTPException(403, "飞书事件应用或企业不匹配")
    event_type = header.get("event_type")
    if event_type not in (USER_DELETED, USER_UPDATED):
        return {}
    event_id = header.get("event_id")
    if not isinstance(event_id, str) or not event_id.strip() or len(event_id) > 200:
        raise HTTPException(400, "飞书事件缺少事件编号")
    open_id = _departure_open_id(event_type, payload.get("event"))
    if open_id is None:
        return {}
    engine = request.app.state.auth_repository.engine
    try:
        outcome = await run_in_threadpool(
            offboard_employee, engine, config.app_id, config.tenant_key, open_id, source=event_type, event_id=event_id,
        )
    except SQLAlchemyError as error:
        logger.warning("飞书离职事件暂未处理，等待重试（%s）", type(error).__name__)
        raise HTTPException(503, "离职事件暂未处理，请重试") from None
    if outcome == "protected":
        logger.warning("收到共享超级管理员绑定的飞书离职事件，需人工核对")
    return {}
