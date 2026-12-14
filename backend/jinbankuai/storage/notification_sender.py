"""Send one Feishu robot IM to the opted-in, verified Feishu identity."""

import json
from uuid import UUID

import httpx

from jinbankuai.storage.feishu_materials_source import FeishuMaterialsError, get_tenant_token

MESSAGE_API = "https://open.feishu.cn/open-apis/im/v1/messages"
RETRYABLE_CODES = {230020, 230049, 99991400, 99991663, 99991668}


class DeliveryError(Exception):
    def __init__(self, code: str, *, retry: bool):
        super().__init__(code)
        self.code = code
        self.retry = retry


class FeishuSender:
    def __init__(self, client: httpx.Client, *, app_id: str, app_secret: str):
        self.client = client
        self.app_id = app_id
        self.app_secret = app_secret
        self.token: str | None = None

    def __call__(self, recipient: str, delivery_id: UUID, message: dict) -> str:
        if not recipient.startswith("ou_"):
            raise DeliveryError("invalid_open_id", retry=False)
        if self.token is None:
            try:
                self.token = get_tenant_token(
                    self.client, app_id=self.app_id, app_secret=self.app_secret,
                )
            except FeishuMaterialsError:
                raise DeliveryError("tenant_token", retry=True) from None
        try:
            response = self.client.post(
                MESSAGE_API, params={"receive_id_type": "open_id"},
                headers={"Authorization": f"Bearer {self.token}"},
                json={
                    "receive_id": recipient,
                    "msg_type": "post",
                    "content": json.dumps({"zh_cn": message}, ensure_ascii=False),
                    "uuid": str(delivery_id),
                },
                timeout=6.0,
            )
        except httpx.RequestError:
            raise DeliveryError("network", retry=True) from None
        try:
            body = response.json()
        except ValueError:
            body = {}
        code = body.get("code") if isinstance(body, dict) else None
        if response.status_code == 401 or code in (99991663, 99991668):
            self.token = None
        if not response.is_success or type(code) is not int or code != 0:
            retry = (response.status_code in {401, 408, 429} or response.status_code >= 500
                     or type(code) is not int and response.is_success
                     or type(code) is int and code in RETRYABLE_CODES)
            code_label = str(code) if type(code) is int and code != 0 else f"http_{response.status_code}"
            raise DeliveryError(code_label, retry=retry)
        data = body.get("data")
        message_id = data.get("message_id") if isinstance(data, dict) else None
        if not isinstance(message_id, str) or not 1 <= len(message_id) <= 128:
            raise DeliveryError("missing_message_id", retry=True)
        return message_id
