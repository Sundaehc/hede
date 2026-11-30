"""JSON requests to the Feishu Open Platform."""

import json
from http.client import HTTPSConnection, HTTPException as HTTPClientError


class FeishuAPIError(RuntimeError):
    pass


def feishu_request(method: str, path: str, *, payload=None, access_token=None):
    headers = {"Accept": "application/json"}
    if payload is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    connection = HTTPSConnection("open.feishu.cn", timeout=8)
    try:
        connection.request(method, path, body=json.dumps(payload) if payload is not None else None, headers=headers)
        response = connection.getresponse()
        parsed = json.loads(response.read(64 * 1024))
    except (OSError, HTTPClientError, ValueError):
        raise FeishuAPIError("飞书请求失败或响应无法读取") from None
    finally:
        connection.close()
    code = parsed.get("code", 0) if isinstance(parsed, dict) else None
    if response.status != 200 or code != 0 or parsed.get("error"):
        suffix = f"，错误码 {code}" if type(code) is int and code else ""
        raise FeishuAPIError(f"飞书请求失败（HTTP {response.status}{suffix}）")
    return parsed
