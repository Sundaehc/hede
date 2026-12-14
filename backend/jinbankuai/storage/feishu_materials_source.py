"""Read .xlsx attachments from one configured Feishu group via the IM API."""

import json
import re
from dataclasses import dataclass

import httpx

from jinbankuai.storage.materials_import import MAX_BYTES

_API = "https://open.feishu.cn/open-apis"
_TIMEOUT = 20.0
_PAGE_SIZE = 50
_MAX_PAGES = 40
_CHAT_ID = re.compile(r"oc_[A-Za-z0-9_-]{1,96}")
_MESSAGE_ID = re.compile(r"om_[A-Za-z0-9_-]{1,96}")
# 飞书文件标识有 UUID 和 file_v2_ 两种常见形式；只接受安全的路径段。
_FILE_KEY = re.compile(r"[A-Za-z0-9_-]{1,150}")
_TIMESTAMP_MS = re.compile(r"[0-9]{1,13}")
_SENDER_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_USER_ID_TYPES = {"open_id", "union_id", "user_id"}


class FeishuMaterialsError(RuntimeError):
    """Configuration, permission, or upstream failure; the caller can retry."""


class FeishuAttachmentError(FeishuMaterialsError):
    """The attachment itself cannot be used; keep scanning subsequent files."""


@dataclass(frozen=True)
class WorkbookAttachment:
    chat_id: str
    message_id: str
    file_key: str
    filename: str
    created_at_ms: int
    sender_id: str | None = None
    sender_id_type: str | None = None


def _matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def is_chat_id(value: str) -> bool:
    return _matches(_CHAT_ID, value)


def _check_http(response, action):
    if not response.is_success:
        raise FeishuMaterialsError(f"{action}失败（HTTP {response.status_code}）")


def _json_response(response, action):
    _check_http(response, action)
    try:
        payload = response.json()
    except ValueError:
        raise FeishuMaterialsError(f"{action}失败（响应不是有效 JSON）") from None
    code = payload.get("code") if isinstance(payload, dict) else None
    if type(code) is not int or code != 0:
        # 上游错误正文可能回显所传参数；只保留诊断用的数字错误码。
        code_label = str(code) if type(code) is int else "响应缺少错误码"
        raise FeishuMaterialsError(f"{action}失败（{code_label}）")
    return payload


def get_tenant_token(client: httpx.Client, *, app_id: str, app_secret: str) -> str:
    if not app_id.strip() or not app_secret.strip():
        raise FeishuMaterialsError("资料收集需要配置飞书应用凭证")
    try:
        response = client.post(
            f"{_API}/auth/v3/tenant_access_token/internal",
            json={"app_id": app_id, "app_secret": app_secret},
            follow_redirects=False, timeout=_TIMEOUT,
        )
    except httpx.RequestError:
        raise FeishuMaterialsError("连接飞书应用认证接口失败") from None
    token = _json_response(response, "获取飞书应用令牌").get("tenant_access_token")
    if not isinstance(token, str) or re.fullmatch(r"[A-Za-z0-9_.~+/=-]{1,4096}", token) is None:
        raise FeishuMaterialsError("飞书响应未返回有效应用令牌")
    return token


def _is_workbook_name(filename):
    return (isinstance(filename, str) and 5 < len(filename) <= 255
            and not filename.startswith("~$") and filename.lower().endswith(".xlsx")
            and all(ch not in "/\\" and ord(ch) >= 32 for ch in filename))


def _human_sender(message):
    sender = message.get("sender")
    if isinstance(sender, dict) and sender.get("sender_type") == "user":
        sender_id, id_type = sender.get("id"), sender.get("id_type")
        if _matches(_SENDER_ID, sender_id) and isinstance(id_type, str) and id_type in _USER_ID_TYPES:
            return sender_id, id_type
    return None, None


def _parse_attachment(message, chat_id, start_ms, end_ms):
    if (not isinstance(message, dict) or message.get("msg_type") != "file"
            or message.get("chat_id") != chat_id or message.get("deleted") or message.get("parent_id")
            or message.get("upper_message_id")):
        return None
    message_id = message.get("message_id")
    if not _matches(_MESSAGE_ID, message_id):
        return None
    created_at_ms = message.get("create_time")
    if _matches(_TIMESTAMP_MS, created_at_ms):
        created_at_ms = int(created_at_ms)
    if type(created_at_ms) is not int or not start_ms <= created_at_ms < end_ms:
        return None
    body = message.get("body")
    content = body.get("content") if isinstance(body, dict) else None
    if not isinstance(content, str):
        return None
    try:
        file_data = json.loads(content)
    except ValueError:
        return None
    if not isinstance(file_data, dict):
        return None
    filename, file_key = file_data.get("file_name"), file_data.get("file_key")
    if not _is_workbook_name(filename) or not _matches(_FILE_KEY, file_key):
        return None
    # 保留身份未知的文件消息占用原顺位，避免把后续附件误作第二份。
    return WorkbookAttachment(chat_id, message_id, file_key, filename, created_at_ms, *_human_sender(message))


def list_workbook_attachments(
    client: httpx.Client, *, token: str, chat_id: str, start_time: int, end_time: int,
) -> list[WorkbookAttachment]:
    """Read the exact group, in a half-open time range expressed in Unix seconds."""
    if not is_chat_id(chat_id):
        raise FeishuMaterialsError("资料收集需要配置飞书 oc_ 开头的群 ID")
    if (type(start_time) is not int or type(end_time) is not int
            or not 0 < start_time < end_time < 10_000_000_000):
        raise FeishuMaterialsError("飞书消息查询需要有效的秒级起止时间")
    params = {
        "container_id_type": "chat", "container_id": chat_id, "page_size": str(_PAGE_SIZE),
        "start_time": str(start_time), "end_time": str(end_time), "sort_type": "ByCreateTimeAsc",
    }
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json; charset=utf-8"}
    seen_pages = set()
    attachments = {}
    for _ in range(_MAX_PAGES):
        try:
            response = client.get(f"{_API}/im/v1/messages", params=params, headers=headers,
                                  follow_redirects=False, timeout=_TIMEOUT)
        except httpx.RequestError:
            raise FeishuMaterialsError("连接飞书群消息接口失败") from None
        data = _json_response(response, "读取飞书群消息").get("data")
        if not isinstance(data, dict) or type(data.get("has_more")) is not bool:
            raise FeishuMaterialsError("飞书群消息响应缺少分页信息")
        items = data.get("items")
        if items is None and not data["has_more"]:
            items = []
        if not isinstance(items, list):
            raise FeishuMaterialsError("飞书群消息响应缺少有效消息列表")
        for message in items:
            item = _parse_attachment(message, chat_id, start_time * 1000, end_time * 1000)
            if item is not None:
                if item.message_id in attachments and attachments[item.message_id] != item:
                    raise FeishuMaterialsError("同一飞书消息的附件信息不一致，未取件")
                attachments[item.message_id] = item
        if not data["has_more"]:
            return sorted(attachments.values(), key=lambda a: (a.created_at_ms, a.message_id, a.file_key))
        page = data.get("page_token")
        if not isinstance(page, str) or not page or page in seen_pages:
            raise FeishuMaterialsError("飞书群消息分页标记缺失或重复")
        seen_pages.add(page)
        params["page_token"] = page
    raise FeishuMaterialsError("飞书群消息超过分页上限，请缩小查询时间范围")


def download_workbook(client: httpx.Client, *, token: str, attachment: WorkbookAttachment) -> bytes:
    if (not is_chat_id(attachment.chat_id) or not _matches(_MESSAGE_ID, attachment.message_id)
            or not _matches(_FILE_KEY, attachment.file_key)
            or not _is_workbook_name(attachment.filename)):
        raise FeishuAttachmentError("飞书资料附件缺少有效的消息或文件标识")
    url = f"{_API}/im/v1/messages/{attachment.message_id}/resources/{attachment.file_key}"
    headers = {"Authorization": f"Bearer {token}", "Accept-Encoding": "identity",
               "Content-Type": "application/json; charset=utf-8"}
    try:
        with client.stream("GET", url, params={"type": "file"}, headers=headers,
                           follow_redirects=False, timeout=_TIMEOUT) as response:
            _check_http(response, "下载飞书资料附件")
            if response.headers.get("content-encoding", "identity").lower() != "identity":
                raise FeishuMaterialsError("飞书资料附件返回了意外的 HTTP 压缩编码")
            raw = bytearray()
            for chunk in response.iter_bytes(chunk_size=65536):
                if len(raw) + len(chunk) > MAX_BYTES:
                    raise FeishuAttachmentError(f"飞书资料附件超过 {MAX_BYTES // (1024 * 1024)} MiB")
                raw.extend(chunk)
            if "json" in response.headers.get("content-type", "").lower():
                # 某些资源请求返回 HTTP 200 的业务错误；保留原因，允许重试。
                _json_response(httpx.Response(response.status_code, content=bytes(raw)), "下载飞书资料附件")
                raise FeishuMaterialsError("飞书资料附件接口未返回文件")
    except httpx.RequestError:
        raise FeishuMaterialsError("连接飞书资料附件接口失败") from None
    if not raw.startswith(b"PK\x03\x04"):
        raise FeishuAttachmentError("飞书资料附件为空或不是有效的 XLSX 文件")
    return bytes(raw)
