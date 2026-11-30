"""Deliver committed supplier review requests to the designated approver."""

import json
import logging
from threading import Event, Thread
from uuid import NAMESPACE_URL, uuid5

from api.feishu_client import FeishuAPIError, feishu_request
from api.routes.auth_feishu import FeishuConfig
from api.supplier_review_permissions import may_review_supplier_changes
from storage.supplier_review_notices import SupplierReviewNotices


logger = logging.getLogger(__name__)


def _send_review(config: FeishuConfig, request_id: int, review, recipient) -> str:
    login = feishu_request("POST", "/open-apis/auth/v3/tenant_access_token/internal", payload={
        "app_id": config.app_id, "app_secret": config.app_secret,
    })
    token = login.get("tenant_access_token")
    if not isinstance(token, str) or not token:
        raise FeishuAPIError("飞书未返回应用访问令牌")

    link = f"{config.origin}/suppliers"
    supplier = str(review["before"]["name"])[:200]
    requester = str(review["requester_name"])[:100]
    card = {
        "header": {"template": "blue", "title": {"tag": "plain_text", "content": "供应商变更待审核"}},
        "elements": [
            {"tag": "div", "text": {"tag": "plain_text", "content": (
                f"申请 #{request_id}\n供应商：{supplier}\n申请人：{requester}\n请在供应商管理中打开「变更审核」。"
            )}},
            {"tag": "action", "actions": [{
                "tag": "button", "text": {"tag": "plain_text", "content": "打开供应商管理"},
                "type": "primary", "url": link,
            }]},
        ],
    }
    message = feishu_request("POST", "/open-apis/im/v1/messages?receive_id_type=open_id", access_token=token, payload={
        "receive_id": recipient["open_id"], "msg_type": "interactive", "content": json.dumps(card, ensure_ascii=False),
        "uuid": str(uuid5(NAMESPACE_URL, f"{link}:{config.app_id}:supplier-review:{request_id}:{recipient['open_id']}")),
    })
    data = message.get("data")
    message_id = data.get("message_id") if isinstance(data, dict) else None
    if not isinstance(message_id, str) or not message_id:
        raise FeishuAPIError("飞书未返回消息编号")
    return message_id


class SupplierReviewNotifier:
    def __init__(self, config: FeishuConfig, auth_repository, notices: SupplierReviewNotices, recipient_user_id: int):
        self.config = config
        self.auth_repository = auth_repository
        self.notices = notices
        self.recipient_user_id = recipient_user_id
        self._stopped = Event()
        self._signal = Event()
        self._thread: Thread | None = None

    def start(self):
        if self._thread is None or not self._thread.is_alive():
            self._stopped.clear()
            self._thread = Thread(target=self._run, name="supplier-review-feishu", daemon=True)
            self._thread.start()

    def stop(self):
        self._stopped.set()
        self.wake()
        if self._thread is not None:
            self._thread.join(timeout=2)

    def wake(self):
        self._signal.set()

    def deliver(self, job):
        request_id = job["request_id"]
        if job["recipient_user_id"] != self.recipient_user_id:
            self.notices.finish(job, "skipped", last_error="通知对象已变更")
            return
        review = self.notices.pending_review(request_id)
        if review is None:
            self.notices.finish(job, "skipped", last_error="申请已处理")
            return
        recipient = self.auth_repository.get_feishu_recipient(
            self.config.app_id, self.config.tenant_key, self.recipient_user_id,
        )
        if not recipient or recipient["status"] != "active" or not recipient["open_id"] or not may_review_supplier_changes(recipient):
            reason = "指定账号不存在、停用、未绑定飞书或无审核权限"
            self.notices.finish(job, "skipped", last_error=reason)
            logger.warning("供应商变更申请 #%s 未发送飞书通知：%s", request_id, reason)
            return
        try:
            message_id = _send_review(self.config, request_id, review, recipient)
        except FeishuAPIError as error:
            self.notices.retry(job, str(error))
            logger.warning("供应商变更申请 #%s 飞书推送失败（第 %s 次）：%s", request_id, job["failure_count"] + 1, error)
        else:
            self.notices.finish(job, "sent", feishu_message_id=message_id)

    def _run(self):
        while not self._stopped.is_set():
            self._signal.clear()
            try:
                while not self._stopped.is_set():
                    job = self.notices.claim()
                    if job is None:
                        break
                    self.deliver(job)
            except Exception:
                logger.exception("供应商变更飞书通知处理失败")
            self._signal.wait(15)
