"""Evaluate personal subscriptions in the background and deliver durable Feishu jobs."""

import logging
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from urllib.parse import quote, urlsplit
from uuid import UUID, uuid4

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from api.feishu_config import feishu_config
from config import load_settings
from storage.auth_repository import AuthRepository
from jinbankuai.config import get_settings
from jinbankuai.domain.flow import NODE_BY_NO, SHIPMENT_QUALITY, SHIPMENT_QUALITY_LABEL
from jinbankuai.domain.notifications import (
    CHINA_TIME, DIGEST_WINDOW, NotificationPreferences, delivery_mode, digest_slot, hede_recipient_id, next_digest,
)
from jinbankuai.storage.db import get_session_factory
from jinbankuai.storage.jinbankuai_repository import is_pending_style_no
from jinbankuai.storage.models import JbkNotificationDelivery, JbkNotificationPreference, JbkPerson
from jinbankuai.storage.notification_sender import DeliveryError, FeishuSender
from jinbankuai.storage.notification_settings import (
    ActiveTask, active_tasks, lock_setting, node_positions, style_rows, task_state, watch_key,
)

logger = logging.getLogger("jbk.notifications")
POLL_INTERVAL = 30
EVENT_LIFETIME = timedelta(minutes=45)  # Keep all retries within Feishu's one-hour UUID deduplication window.
RETRY_DELAYS = (1, 5, 15, 20)
MAX_LINES = 8
NODE_LINES_PER_MESSAGE = 20
Sender = Callable[[str, UUID, dict], str]


def _queue(db: Session, open_id: str, kind: str, payload: dict, now: datetime, expires_at=None) -> None:
    db.add(JbkNotificationDelivery(
        id=uuid4(), open_id=open_id, kind=kind, payload=payload,
        next_attempt_at=now, expires_at=expires_at or now + EVENT_LIFETIME,
    ))


def _entered_node(before: dict, after: dict) -> bool:
    if after["cancelled"]:
        return False
    legacy_entered = (after["current"] and not before["current"]) or after["log"] > before["log"]
    # A legacy directory may add a completion fact to the node that was already current.
    legacy_completion = after["legacy"] and before["current"] and before["fact"] is None
    fact_entered = bool(after["fact"] and after["fact"] != before["fact"] and not legacy_completion)
    return bool(legacy_entered or fact_entered)


def scan_recipient(db: Session, open_id: str, now: datetime, *, assignee_id: str | None = None) -> None:
    row = lock_setting(db, open_id, skip_locked=True)
    if row is None or not row.enabled:
        return
    prefs = NotificationPreferences.model_validate(row.preferences)
    state = dict(row.observed_state)

    if prefs.daily_time and (raw := state.get("next_digest")) and now >= datetime.fromisoformat(raw):
        slot = digest_slot(prefs.daily_time, now)
        day = slot.date().isoformat()
        if datetime.fromisoformat(raw) <= slot <= now < slot + DIGEST_WINDOW and state.get("digest_day") != day:
            _queue(db, open_id, "digest", {}, now, slot + DIGEST_WINDOW)
            state["digest_day"] = day
        state["next_digest"] = next_digest(prefs.daily_time, now).isoformat()

    if prefs.new_tasks or prefs.due_before_hours:
        prior_tasks = state.get("tasks", {})
        current_tasks = {}
        new, due = {}, {}
        for task in active_tasks(db, assignee_id or open_id):
            prior = prior_tasks.get(task.id)
            current = task_state(task, now, prior)
            if prefs.new_tasks and (prior is None or current["cycle"] != prior["cycle"]):
                new[task.id] = current["assignment"]
            if task.deadline and prefs.due_before_hours and now < task.deadline <= now + timedelta(hours=prefs.due_before_hours):
                deadline = task.deadline.astimezone(timezone.utc).isoformat()
                if current["due"] != deadline:
                    due[task.id] = [current["assignment"], deadline]
                    current["due"] = deadline
            current_tasks[task.id] = current
        if new:
            _queue(db, open_id, "new", {"tasks": new}, now)
        if due:
            _queue(db, open_id, "due", {"tasks": due}, now)
        state["tasks"] = current_tasks

    if prefs.watches:
        prior_nodes = state.get("nodes", {})
        current_nodes = node_positions(db, prefs.watches)
        reached = []
        for watch in prefs.watches:
            for no in watch.node_nos:
                key = watch_key(watch.style_id, no)
                previous = prior_nodes.get(key)
                current = current_nodes.get(key)
                if previous is not None and current is not None and _entered_node(previous, current):
                    reached.append([watch.style_id, no])
        for start in range(0, len(reached), NODE_LINES_PER_MESSAGE):
            _queue(db, open_id, "node", {"nodes": reached[start:start + NODE_LINES_PER_MESSAGE]}, now)
        state["nodes"] = current_nodes
    row.observed_state = state


def _node_name(name: str) -> str:
    return {"买手收板": "买手选款", "判断要不要": "商品组选款", SHIPMENT_QUALITY: SHIPMENT_QUALITY_LABEL}.get(name, name)


def _style_label(style_no: str, identity: str | None) -> str:
    if is_pending_style_no(style_no):
        return f"未建档款 {identity[:8] if identity else style_no}"
    return style_no


def _line(text: str, url: str | None = None, label: str = "查看款") -> list[dict]:
    result = [{"tag": "text", "text": text}]
    if url:
        result.append({"tag": "a", "text": label, "href": url})
    return result


def _site_url(base: str, path: str) -> str | None:
    try:
        parsed = urlsplit(base)
        if parsed.scheme in {"http", "https"} and parsed.hostname and not (parsed.username or parsed.password):
            return f"{parsed.scheme}://{parsed.netloc}/jinbankuai/{path}"
    except ValueError:
        pass
    return None


def _task_link(base: str, task: ActiveTask) -> str | None:
    return _site_url(base, f"tasks?style_no={quote(task.identity or task.style_no, safe='')}")


def _task_line(base: str, task: ActiveTask) -> list[dict]:
    text = f"{_style_label(task.style_no, task.identity)} · {_node_name(task.node)}"
    if task.step:
        text += f" · {task.step}"
    if task.deadline:
        text += f" · {task.deadline.astimezone(CHINA_TIME):%m-%d %H:%M} 截止"
    return _line(text + "　", _task_link(base, task), "办理")


def _task_message(db: Session, delivery: JbkNotificationDelivery, row: JbkNotificationPreference,
                  prefs: NotificationPreferences, base: str, now: datetime, assignee_id: str) -> dict | None:
    kind = delivery.kind
    if ((kind == "digest" and not prefs.daily_time)
            or (kind == "new" and not prefs.new_tasks)
            or (kind == "due" and not prefs.due_before_hours)):
        return None
    tasks = active_tasks(db, assignee_id)
    if kind == "digest":
        late = sum(task.deadline is not None and task.deadline <= now for task in tasks)
        title = f"进板块 · {now.astimezone(CHINA_TIME):%m-%d} 待办汇总"
        intro = f"待办 {len(tasks)} 项，已超期 {late} 项。"
    else:
        found = []
        assigned = row.observed_state.get("tasks", {})
        candidates = delivery.payload["tasks"]
        lead = timedelta(hours=prefs.due_before_hours or 0)
        reset_early = {}
        for task in tasks:
            candidate = candidates.get(task.id)
            current = assigned.get(task.id)
            if candidate is None or current is None or task.cycle != current["cycle"]:
                continue
            if kind == "new" and current["assignment"] == candidate:
                found.append(task)
            elif kind == "due" and current["assignment"] == candidate[0] and task.deadline:
                if task.deadline == datetime.fromisoformat(candidate[1]) and now < task.deadline:
                    if task.deadline <= now + lead:
                        found.append(task)
                    elif current["due"] == candidate[1]:
                        reset_early[task.id] = {**current, "due": None}
        if reset_early:
            row.observed_state = {**row.observed_state, "tasks": {**assigned, **reset_early}}
        if not found:
            return None
        tasks = found
        title = "进板块 · 新待办" if kind == "new" else "进板块 · 待办即将截止"
        intro = f"你有 {len(tasks)} 项新待办。" if kind == "new" else f"你有 {len(tasks)} 项待办即将截止（北京时间）。"
    tasks.sort(key=lambda t: (t.deadline is None, t.deadline))
    lines = [_line(intro)]
    lines.extend(_task_line(base, task) for task in tasks[:MAX_LINES])
    remaining = f"还有 {len(tasks) - MAX_LINES} 项。　" if len(tasks) > MAX_LINES else ""
    lines.append(_line(remaining, _site_url(base, "tasks"), "打开我的待办"))
    return {"title": title, "content": lines}


def _node_message(db: Session, delivery: JbkNotificationDelivery, prefs: NotificationPreferences,
                  base: str) -> dict | None:
    watched = {(watch.style_id, no) for watch in prefs.watches for no in watch.node_nos}
    pairs = [tuple(item) for item in delivery.payload["nodes"] if tuple(item) in watched]
    styles = style_rows(db, {style_id for style_id, _ in pairs})
    reached = [(styles[style_id], no) for style_id, no in pairs
               if style_id in styles and styles[style_id].flow_status != "已取消"]
    if not reached:
        return None
    lines = []
    for style, no in reached:
        label = _style_label(style.style_no, style.permanent_style_id)
        url = _site_url(base, f"styles/{quote(style.permanent_style_id or style.style_no, safe='')}")
        lines.append(_line(f"{label} 已进入{_node_name(NODE_BY_NO[no].name)}　", url))
    return {"title": "进板块 · 订阅款到达节点", "content": lines}


def _finish(delivery: JbkNotificationDelivery, outcome: str) -> None:
    delivery.outcome, delivery.next_attempt_at, delivery.payload = outcome, None, {}


def deliver(db: Session, open_id: str, delivery_id: UUID, now: datetime, base: str, send: Sender,
            *, hede_open_id: str | None = None) -> None:
    # Use the same lock order as save_preferences. Once a user saves an unsubscribe,
    # no earlier pending delivery can start sending with superseded settings.
    row = lock_setting(db, open_id, skip_locked=True)
    if row is None:
        return
    delivery = db.get(JbkNotificationDelivery, delivery_id)
    if (delivery is None or delivery.open_id != open_id
            or delivery.next_attempt_at is None or delivery.next_attempt_at > now):
        return
    if now >= delivery.expires_at:
        _finish(delivery, "failed")
        delivery.error_code = delivery.error_code or "expired"
        return
    active_recipient = hede_open_id if hede_recipient_id(open_id) is not None else db.scalar(
        select(JbkPerson.open_id).where(JbkPerson.open_id == open_id, JbkPerson.status == 1),
    )
    if not row.enabled or active_recipient is None:
        _finish(delivery, "skipped")
        return
    prefs = NotificationPreferences.model_validate(row.preferences)
    message = (
        _node_message(db, delivery, prefs, base) if delivery.kind == "node"
        else _task_message(db, delivery, row, prefs, base, now, active_recipient)
    )
    if message is None:
        _finish(delivery, "skipped")
        return
    delivery.attempts += 1
    try:
        delivery.message_id = send(active_recipient, delivery.id, message)
    except DeliveryError as exc:
        delivery.error_code = exc.code
        attempt = delivery.attempts
        if exc.retry and attempt <= len(RETRY_DELAYS):
            retry_at = now + timedelta(minutes=RETRY_DELAYS[attempt - 1])
            if retry_at < delivery.expires_at:
                delivery.next_attempt_at = retry_at
                return
        logger.warning("个人飞书通知投递失败 id=%s kind=%s error=%s", delivery.id, delivery.kind, exc.code)
        _finish(delivery, "failed")
    else:
        delivery.sent_at, delivery.error_code = now, None
        _finish(delivery, "sent")


def run_notifications() -> None:
    settings = get_settings()
    if delivery_mode(settings, hede=True) != "live":
        return
    main = load_settings(require_database=False)
    hede = feishu_config(main)
    hede_repository = AuthRepository(main.database_url) if hede and main.database_url else None
    legacy_enabled = delivery_mode(settings) == "live"
    if not legacy_enabled and hede_repository is None:
        return

    factory = get_session_factory()
    with factory() as db:
        preferences = JbkNotificationPreference
        recipients = {
            open_id: open_id for open_id in db.scalars(select(preferences.open_id).join(
                JbkPerson, JbkPerson.open_id == preferences.open_id,
            ).where(preferences.enabled, JbkPerson.status == 1))
        } if legacy_enabled else {}
        hede_keys = {
            user_id: key for key in db.scalars(select(preferences.open_id).where(
                preferences.enabled, preferences.open_id.startswith("hede-user:"),
            )) if (user_id := hede_recipient_id(key)) is not None
        } if hede_repository else {}
    if hede_repository and hede and hede_keys:
        try:
            current_ids = hede_repository.active_feishu_open_ids(hede.app_id, hede.tenant_key, set(hede_keys))
        except Exception as exc:
            logger.error("个人飞书通知无法读取赫德在职账号 (%s)", type(exc).__name__)
        else:
            recipients.update({hede_keys[user_id]: open_id for user_id, open_id in current_ids.items()})

    for recipient, assignee_id in recipients.items():
        try:
            with factory.begin() as db:
                scan_recipient(db, recipient, datetime.now(timezone.utc), assignee_id=assignee_id)
        except Exception as exc:
            logger.error("个人飞书通知生成失败 (%s)", type(exc).__name__)

    with factory() as db:
        delivery = JbkNotificationDelivery
        pending = select(delivery.open_id, delivery.id).where(delivery.next_attempt_at <= datetime.now(timezone.utc))
        hede_recipient = delivery.open_id.startswith("hede-user:")
        if not legacy_enabled:
            pending = pending.where(hede_recipient)
        if hede_repository is None:
            pending = pending.where(~hede_recipient)
        jobs = db.execute(pending.order_by(delivery.next_attempt_at).limit(100)).all()
    if jobs:
        with httpx.Client(follow_redirects=False) as client:
            send_legacy = FeishuSender(client, app_id=settings.jbk_feishu_app_id,
                                       app_secret=settings.jbk_feishu_app_secret) if legacy_enabled else None
            send_hede = FeishuSender(client, app_id=hede.app_id,
                                     app_secret=hede.app_secret) if hede and hede_repository else None
            for recipient, delivery_id in jobs:
                user_id = hede_recipient_id(recipient)
                send = send_hede if user_id is not None else send_legacy
                if send is None:
                    continue
                try:
                    hede_open_id = None
                    if user_id is not None and hede_repository and hede:
                        hede_open_id = hede_repository.active_feishu_open_ids(hede.app_id, hede.tenant_key, {user_id}).get(user_id)
                    with factory.begin() as db:
                        deliver(db, recipient, delivery_id, datetime.now(timezone.utc), settings.web_base_url, send,
                                hede_open_id=hede_open_id)
                except Exception as exc:
                    logger.error("个人飞书通知任务处理失败 id=%s (%s)", delivery_id, type(exc).__name__)
