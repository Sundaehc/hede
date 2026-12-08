"""Reconcile bound accounts with explicit departure statuses from Feishu Contact."""

import logging
from datetime import datetime, timedelta, timezone
from threading import Event, Thread
from urllib.parse import quote

from sqlalchemy import text

from api.feishu_client import FeishuAPIError, feishu_request
from storage.feishu_offboarding import bound_employee_ids, offboard_employee


TASK_NAME = "check_feishu_offboarding_daily"
BUSINESS_TIMEZONE = timezone(timedelta(hours=8))
logger = logging.getLogger(__name__)


def _tenant_token(config) -> str:
    reply = feishu_request("POST", "/open-apis/auth/v3/tenant_access_token/internal", payload={
        "app_id": config.app_id, "app_secret": config.app_secret,
    })
    token = reply.get("tenant_access_token")
    if not isinstance(token, str) or not token:
        raise FeishuAPIError("飞书未返回应用访问令牌")
    return token


def _is_resigned(open_id: str, token: str) -> bool:
    path = f"/open-apis/contact/v3/users/{quote(open_id, safe='')}?user_id_type=open_id"
    response = feishu_request("GET", path, access_token=token)
    data = response.get("data")
    member = data.get("user") if isinstance(data, dict) else None
    status = member.get("status") if isinstance(member, dict) else None
    if (
        not isinstance(status, dict) or type(status.get("is_resigned")) is not bool
        or member.get("open_id") != open_id
    ):
        raise FeishuAPIError("飞书未返回对应成员的有效离职状态")
    return status["is_resigned"]


def check_bound_employees(config, engine, stopped: Event) -> dict[str, int]:
    members = bound_employee_ids(engine, config.app_id, config.tenant_key)
    result = {"bound": len(members), "checked": 0, "offboarded": 0, "unverified": 0}
    if not members or stopped.is_set():
        return result
    token = _tenant_token(config)
    for open_id in members:
        if stopped.is_set():
            break
        try:
            resigned = _is_resigned(open_id, token)
        except FeishuAPIError:
            result["unverified"] += 1
            continue
        if stopped.is_set():
            break
        result["checked"] += 1
        if resigned:
            outcome = offboard_employee(
                engine, config.app_id, config.tenant_key, open_id, source=TASK_NAME,
            )
            result["offboarded"] += outcome == "offboarded"
    return result


class FeishuOffboardingCheck:
    def __init__(self, config, engine, statuses):
        self.config = config
        self.engine = engine
        self.statuses = statuses
        self._stopped = Event()
        self._thread: Thread | None = None

    def start(self):
        if self._thread is None or not self._thread.is_alive():
            self._stopped.clear()
            self._thread = Thread(target=self._run, name="feishu-offboarding-check", daemon=True)
            self._thread.start()

    def stop(self):
        self._stopped.set()
        if self._thread is not None:
            self._thread.join(timeout=2)

    def run_due(self):
        now = datetime.now(BUSINESS_TIMEZONE)
        if now.hour < 8:
            return
        business_date = now.date()
        with self.engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
            if not connection.scalar(text("SELECT pg_try_advisory_lock(20261207, 96)")):
                return
            try:
                if self.statuses.is_success(TASK_NAME, business_date):
                    return
                self.statuses.mark_running(TASK_NAME, business_date)
                try:
                    result = check_bound_employees(self.config, self.engine, self._stopped)
                    if self._stopped.is_set():
                        status, message = "skipped", "服务停止，待下次重新核对"
                    elif result["unverified"]:
                        status, message = "failed", f"{result['unverified']} 个绑定账号无法核验，将重试"
                    else:
                        status, message = "success", f"核对 {result['checked']} 个绑定账号，停用 {result['offboarded']} 个"
                except Exception as error:
                    logger.warning("飞书离职核对失败（%s）", type(error).__name__)
                    status, message = "failed", "离职核对失败，请检查飞书通讯录权限或服务日志"
                    result = None
                self.statuses.mark_finished(TASK_NAME, business_date, status=status, message=message, result=result)
            finally:
                connection.execute(text("SELECT pg_advisory_unlock(20261207, 96)"))

    def _run(self):
        while not self._stopped.is_set():
            try:
                self.run_due()
            except Exception as error:
                logger.warning("飞书离职核对任务暂不可用（%s）", type(error).__name__)
            self._stopped.wait(15 * 60)
