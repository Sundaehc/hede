"""Read human-authored sample messages from a configured Feishu group."""

import re
from dataclasses import dataclass

import httpx

from jinbankuai.storage.feishu_materials_source import (
    _API,
    _MAX_PAGES,
    _MESSAGE_ID,
    _PAGE_SIZE,
    _TIMEOUT,
    _TIMESTAMP_MS,
    _json_response,
    _matches,
    FeishuMaterialsError,
    is_chat_id,
)

_TYPES = frozenset(("text", "post", "image"))
_THREAD_ID = re.compile(r"omt_[A-Za-z0-9_-]{1,96}")


@dataclass(frozen=True)
class SampleMessage:
    message_id: str
    chat_id: str
    msg_type: str
    content: str
    created_at_ms: int
    updated_at_ms: int | None = None
    parent_id: str | None = None
    root_id: str | None = None
    thread_id: str | None = None
    upper_message_id: str | None = None
    edited: bool | None = None


def _milliseconds(value):
    if _matches(_TIMESTAMP_MS, value):
        value = int(value)
    if type(value) is not int or not 0 < value < 10_000_000_000_000:
        raise FeishuMaterialsError("飞书确认样消息的时间无效")
    return value


def _optional_id(row, field, pattern):
    value = row.get(field)
    if value is None or value == "":
        return None
    if not _matches(pattern, value):
        raise FeishuMaterialsError("飞书确认样消息的关联标识无效")
    return value


def _sample_message(row, chat_id, start_ms, end_ms):
    if not isinstance(row, dict) or not isinstance(row.get("msg_type"), str):
        raise FeishuMaterialsError("飞书确认样消息格式无效")
    kind = row["msg_type"]
    if kind not in _TYPES:
        return None, None
    message_id = row.get("message_id")
    if not _matches(_MESSAGE_ID, message_id) or row.get("chat_id") != chat_id:
        raise FeishuMaterialsError("飞书确认样消息的标识或所属群不一致")
    deleted = row.get("deleted", False)
    if type(deleted) is not bool:
        raise FeishuMaterialsError("飞书确认样消息的撤回标记无效")
    if deleted:
        return message_id, None
    sender = row.get("sender")
    sender_type = sender.get("sender_type") if isinstance(sender, dict) else None
    if not isinstance(sender_type, str) or not sender_type:
        raise FeishuMaterialsError("飞书确认样消息的发送者类型无效")
    if sender_type != "user":
        return message_id, None
    created = _milliseconds(row.get("create_time"))
    if not start_ms <= created < end_ms:
        return message_id, None
    changed = row.get("update_time")
    updated = _milliseconds(changed) if changed not in (None, "") else None
    edited = row.get("updated")
    if ((edited is not None and type(edited) is not bool)
            or (updated is not None and updated < created) or (edited is True and updated is None)):
        raise FeishuMaterialsError("飞书确认样消息的编辑时间无效")
    body = row.get("body")
    content = body.get("content") if isinstance(body, dict) else None
    if not isinstance(content, str) or not content:
        raise FeishuMaterialsError("飞书确认样消息正文格式无效")
    return message_id, SampleMessage(
        message_id, chat_id, kind, content, created, updated,
        parent_id=_optional_id(row, "parent_id", _MESSAGE_ID),
        root_id=_optional_id(row, "root_id", _MESSAGE_ID),
        thread_id=_optional_id(row, "thread_id", _THREAD_ID),
        upper_message_id=_optional_id(row, "upper_message_id", _MESSAGE_ID),
        edited=edited,
    )


def list_sample_messages(
    client: httpx.Client, *, token: str, chat_id: str, start_time: int, end_time: int,
) -> list[SampleMessage]:
    """Read the whole half-open Unix-seconds window, or raise without partial results.

    The chat API returns top-level messages and thread roots. Relationship fields
    supplied by Feishu are preserved; this adapter does not crawl thread replies.
    """
    if not is_chat_id(chat_id):
        raise FeishuMaterialsError("确认样取证需要配置飞书 oc_ 开头的群 ID")
    if (type(start_time) is not int or type(end_time) is not int
            or not 0 < start_time < end_time < 10_000_000_000):
        raise FeishuMaterialsError("确认样消息查询需要有效的秒级起止时间")

    params = {
        "container_id_type": "chat", "container_id": chat_id, "page_size": str(_PAGE_SIZE),
        "start_time": str(start_time), "end_time": str(end_time), "sort_type": "ByCreateTimeAsc",
    }
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json; charset=utf-8"}
    seen_pages = set()
    messages = {}
    for _ in range(_MAX_PAGES):
        try:
            response = client.get(
                f"{_API}/im/v1/messages", params=params, headers=headers,
                follow_redirects=False, timeout=_TIMEOUT,
            )
        except httpx.RequestError:
            raise FeishuMaterialsError("连接飞书确认样群消息接口失败") from None
        data = _json_response(response, "读取飞书确认样群消息").get("data")
        if not isinstance(data, dict) or type(data.get("has_more")) is not bool:
            raise FeishuMaterialsError("飞书确认样群消息响应缺少分页信息")
        items = data.get("items")
        if items is None and not data["has_more"]:
            items = []
        if not isinstance(items, list):
            raise FeishuMaterialsError("飞书确认样群消息响应缺少有效消息列表")
        for row in items:
            message_id, message = _sample_message(row, chat_id, start_time * 1000, end_time * 1000)
            if message_id is not None:
                # 两页内容冲突时不使用早先版本，尤其不能用已经撤回的原文。
                if message_id in messages and messages[message_id] != message:
                    raise FeishuMaterialsError("同一飞书确认样消息在分页中出现冲突")
                messages[message_id] = message
        if not data["has_more"]:
            return sorted(
                (message for message in messages.values() if message is not None),
                key=lambda message: (message.created_at_ms, message.message_id),
            )
        page = data.get("page_token")
        if not isinstance(page, str) or not page.strip() or page in seen_pages:
            raise FeishuMaterialsError("飞书确认样群消息分页标记缺失或重复")
        seen_pages.add(page)
        params["page_token"] = page
    raise FeishuMaterialsError("飞书确认样群消息超过分页上限，请缩小查询时间范围")
