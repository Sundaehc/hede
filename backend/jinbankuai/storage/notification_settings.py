"""Subscription updates, plus snapshots from the same workflow used by My Tasks."""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import case, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from jinbankuai.domain.flow import LEGACY_MAP, NODE_BY_NO, normalize_node
from jinbankuai.domain.notifications import NodeWatch, NotificationPreferences, next_digest
from jinbankuai.storage.jinbankuai_repository import TASK_BASE_FROM_NODE_NO, _task_assignee_filter, task_view_subquery
from jinbankuai.storage.models import JbkNodeLog, JbkNotificationDelivery, JbkNotificationPreference, JbkStyle, JbkTask, JbkWorkflowNode


class SettingsConflict(Exception):
    pass


class UnknownWatchedStyle(Exception):
    pass


@dataclass(frozen=True)
class ActiveTask:
    id: str
    cycle: str | None
    style_no: str
    identity: str | None
    node: str
    step: str | None
    deadline: datetime | None


def _time_key(value: datetime | None) -> str | None:
    return value.astimezone(timezone.utc).isoformat() if value is not None else None


def active_tasks(db: Session, open_id: str) -> list[ActiveTask]:
    view = task_view_subquery("active", base_node_no=TASK_BASE_FROM_NODE_NO).where(_task_assignee_filter(open_id))
    stmt = view.with_only_columns(
        JbkTask.id, JbkTask.created_at_task, JbkTask.style_no, JbkStyle.permanent_style_id,
        JbkTask.node, JbkTask.step, view.selected_columns.enter_at, view.selected_columns.std_hours,
    ).order_by(JbkTask.id)
    tasks = []
    for task_id, created, style_no, identity, node, step, enter, hours in db.execute(stmt):
        deadline = enter + timedelta(seconds=int(hours * Decimal(3600))) if enter and hours and hours > 0 else None
        tasks.append(ActiveTask(str(task_id), _time_key(created), style_no, identity, node, step, deadline))
    return tasks


def watch_key(style_id: int, no: str) -> str:
    return f"{style_id}:{no}"


def style_rows(db: Session, style_ids: set[int]) -> dict[int, JbkStyle]:
    return {style.id: style for style in db.scalars(select(JbkStyle).where(JbkStyle.id.in_(style_ids)))} if style_ids else {}


def node_positions(db: Session, watches: list[NodeWatch]) -> dict[str, dict]:
    styles = style_rows(db, {watch.style_id for watch in watches})
    if not styles:
        return {}
    wanted = {NODE_BY_NO[no].name for watch in watches for no in watch.node_nos}
    facts = {
        (style_id, node): _time_key(entered)
        for style_id, node, entered in db.execute(select(
            JbkWorkflowNode.style_id, JbkWorkflowNode.node, JbkWorkflowNode.entered_at,
        ).where(JbkWorkflowNode.style_id.in_(styles), JbkWorkflowNode.node.in_(wanted),
                JbkWorkflowNode.status.in_(("active", "passed", "rejected"))))
    }

    legacy_style_nos = {style.style_no for style in styles.values() if style.workflow_version == 1}
    log_ids = {}
    if legacy_style_nos:
        # Ignore same-node result logs. The legacy sync also changes the current position without appending a log.
        raw_names = wanted | {old for old, current in LEGACY_MAP.items() if current in wanted}
        from_node = case(LEGACY_MAP, value=JbkNodeLog.from_node, else_=JbkNodeLog.from_node)
        to_node = case(LEGACY_MAP, value=JbkNodeLog.to_node, else_=JbkNodeLog.to_node)
        log_ids = {
            (style_no, node): log_id
            for style_no, node, log_id in db.execute(select(
                JbkNodeLog.style_no, to_node, func.max(JbkNodeLog.id),
            ).where(JbkNodeLog.style_no.in_(legacy_style_nos), JbkNodeLog.to_node.in_(raw_names),
                    from_node.is_distinct_from(to_node)).group_by(JbkNodeLog.style_no, to_node))
        }

    positions = {}
    for watch in watches:
        style = styles.get(watch.style_id)
        if style is None:
            continue
        for no in watch.node_nos:
            name = NODE_BY_NO[no].name
            legacy = style.workflow_version == 1
            cancelled = style.flow_status == "已取消"
            positions[watch_key(style.id, no)] = {
                "fact": facts.get((style.id, name)),
                "current": legacy and normalize_node(style.current_node) == name,
                "log": log_ids.get((style.style_no, name), 0),
                "legacy": legacy,
                "cancelled": cancelled,
            }
    return positions


def task_state(task: ActiveTask, at: datetime, old: dict | None) -> dict:
    if old is not None and old["cycle"] == task.cycle:
        return dict(old)
    return {"cycle": task.cycle, "assignment": _time_key(at), "due": None}


def lock_setting(db: Session, open_id: str, *, skip_locked: bool = False) -> JbkNotificationPreference | None:
    return db.scalar(select(JbkNotificationPreference).where(
        JbkNotificationPreference.open_id == open_id,
    ).with_for_update(skip_locked=skip_locked))


def save_preferences(db: Session, open_id: str, revision: int, wanted: NotificationPreferences,
                     now: datetime, *, assignee_id: str | None = None) -> JbkNotificationPreference:
    # Insertion and the row lock serialize overlapping first saves and scanner updates.
    db.execute(insert(JbkNotificationPreference).values(
        open_id=open_id, enabled=False, revision=0, preferences={}, observed_state={},
    ).on_conflict_do_nothing(index_elements=["open_id"]))
    row = lock_setting(db, open_id)
    if row is None or row.revision != revision:
        raise SettingsConflict
    previous = NotificationPreferences.model_validate(row.preferences)
    added_ids = {watch.style_id for watch in wanted.watches} - {watch.style_id for watch in previous.watches}
    if added_ids and len(style_rows(db, added_ids)) != len(added_ids):
        raise UnknownWatchedStyle
    if wanted == previous:
        return row

    state = dict(row.observed_state)
    if wanted.enabled:
        if wanted.watches != previous.watches or not previous.enabled:
            preserved = state.get("nodes", {}) if previous.enabled else {}
            state["nodes"] = {
                key: preserved.get(key, snapshot) for key, snapshot in node_positions(db, wanted.watches).items()
            }
        had_new = previous.enabled and previous.new_tasks
        needs_baseline = wanted.new_tasks and not had_new
        if needs_baseline:
            old_tasks = state.get("tasks", {})
            state["tasks"] = {
                task.id: task_state(task, now, old_tasks.get(task.id)) for task in active_tasks(db, assignee_id or open_id)
            }
        if wanted.daily_time and (not previous.enabled or wanted.daily_time != previous.daily_time):
            state["next_digest"] = _time_key(next_digest(wanted.daily_time, now))
    if not wanted.enabled or not wanted.daily_time:
        state.pop("next_digest", None)
    # A queued retry must not revive after the same rule is subscribed again.
    disabled = set()
    if not wanted.enabled:
        disabled.update(("new", "due", "node", "digest"))
    if not wanted.new_tasks:
        disabled.add("new")
    if not wanted.due_before_hours:
        disabled.add("due")
    if wanted.daily_time != previous.daily_time:
        disabled.add("digest")
    new_watch_keys = {watch_key(w.style_id, no) for w in wanted.watches for no in w.node_nos}
    removed_watch = any(watch_key(w.style_id, no) not in new_watch_keys for w in previous.watches for no in w.node_nos)
    if "due" in disabled and previous.enabled and previous.due_before_hours:
        # Preserve already-sent deadlines across a pause, but allow a reminder
        # that was still queued and is cancelled here to be evaluated on resume.
        tasks = dict(state.get("tasks", {}))
        pending = db.scalars(select(JbkNotificationDelivery.payload).where(
            JbkNotificationDelivery.open_id == open_id, JbkNotificationDelivery.kind == "due",
            JbkNotificationDelivery.next_attempt_at.is_not(None),
        ))
        for payload in pending:
            for key, (assignment, deadline) in payload["tasks"].items():
                task = tasks.get(key)
                if task and task["assignment"] == assignment and task["due"] == deadline:
                    tasks[key] = {**task, "due": None}
        state["tasks"] = tasks
    if disabled:
        db.execute(update(JbkNotificationDelivery).where(
            JbkNotificationDelivery.open_id == open_id,
            JbkNotificationDelivery.next_attempt_at.is_not(None),
            JbkNotificationDelivery.kind.in_(disabled),
        ).values(next_attempt_at=None, outcome="skipped", payload={}))
    if removed_watch and "node" not in disabled:
        for delivery in db.scalars(select(JbkNotificationDelivery).where(
            JbkNotificationDelivery.open_id == open_id, JbkNotificationDelivery.kind == "node",
            JbkNotificationDelivery.next_attempt_at.is_not(None),
        )):
            entries = [item for item in delivery.payload["nodes"] if watch_key(*item) in new_watch_keys]
            if entries:
                delivery.payload = {"nodes": entries}
            else:
                delivery.next_attempt_at, delivery.outcome, delivery.payload = None, "skipped", {}

    row.enabled, row.preferences, row.observed_state = wanted.enabled, wanted.model_dump(mode="json"), state
    row.revision += 1
    return row
