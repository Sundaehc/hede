"""Use matching Feishu group records to complete the first-order fitting/signoff node."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from uuid import UUID

import httpx
from sqlalchemy import or_, select

from jinbankuai.config import get_settings
from jinbankuai.domain.flow import FITTING_SAMPLE
from jinbankuai.storage import meeting_workflow as workflow, purchase_snapshot
from jinbankuai.storage.feishu_materials_source import FeishuMaterialsError, get_tenant_token, is_chat_id
from jinbankuai.storage.feishu_sample_parser import SampleClaim, normalize_code, normalize_factory, parse_sample
from jinbankuai.storage.feishu_sample_source import SampleMessage, list_sample_messages
from jinbankuai.storage.models import JbkPurchaseOrder, JbkStyle, JbkWorkflowNode
from jinbankuai.storage.purchase_barcode import first_order_number

SOURCE = "feishu_sample_group"
EVIDENCE = "feishu_sample_evidence"
CHINA_TZ = timezone(timedelta(hours=8))
ACTOR = {"id": "system:feishu_sample", "name": "系统飞书确认样核验"}
_FEISHU_WINDOW_SECONDS = 14 * 86400
_MAX_LOOKBACK = timedelta(days=180)


@dataclass(frozen=True)
class MatchedRecord:
    when: datetime
    sent_at: datetime
    message: SampleMessage
    claim: SampleClaim
    code: str

    @property
    def business_day(self):
        return self.claim.reported_day or self.when.astimezone(CHINA_TZ).date()


def _time(ms):
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc)


def _iso(when):
    return when.isoformat().replace("+00:00", "Z")


def _canonical_uuid(value):
    try:
        return str(UUID(value)) if value else None
    except ValueError:
        return None


def _candidate_query(brand, style_ids):
    query = select(JbkStyle, JbkWorkflowNode).join(
        JbkWorkflowNode, JbkWorkflowNode.style_id == JbkStyle.id,
    ).where(
        JbkStyle.brand_code == brand, JbkStyle.workflow_version == workflow.VERSION,
        or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status.not_in(("已完成", "已取消"))),
        JbkWorkflowNode.node == FITTING_SAMPLE, JbkWorkflowNode.status == "active",
    ).order_by(JbkStyle.id)
    return query.where(JbkStyle.id.in_(style_ids)) if style_ids is not None else query


def _identity_index(db):
    # Include other, already completed and inactive styles when detecting historical collisions.
    by_factory_no, by_style_no = defaultdict(dict), defaultdict(dict)
    uuids = Counter()
    rows = db.execute(select(JbkStyle.id, JbkStyle.style_no, JbkStyle.factory_no, JbkStyle.factory,
                             JbkStyle.brand_code, JbkStyle.permanent_style_id))
    for pk, style_no, factory_no, factory, brand_code, uuid in rows:
        if identity := _canonical_uuid(uuid):
            uuids[identity] += 1
        key = (brand_code, normalize_factory(factory))
        if code := normalize_code(factory_no):
            by_factory_no[code][pk] = key
        if code := normalize_code(style_no):
            by_style_no[code][pk] = key
    return by_factory_no, by_style_no, uuids


def _read_messages(settings, chat_id, start, end):
    with httpx.Client(timeout=20, follow_redirects=False) as client:
        token = get_tenant_token(client, app_id=settings.jbk_feishu_app_id, app_secret=settings.jbk_feishu_app_secret)
        # Bound each pagination window, even if an old pending style needs a long history.
        messages = []
        while start < end:
            stop = min(start + _FEISHU_WINDOW_SECONDS, end)
            messages.extend(list_sample_messages(client, token=token, chat_id=chat_id, start_time=start, end_time=stop))
            start = stop
        return messages


def _claims_by_style(messages, chat_id, indexes, now, earliest, brand_code):
    by_factory_no, by_style_no, _ = indexes
    claims = defaultdict(list)
    for message in messages:
        if message.chat_id != chat_id:
            continue
        sent_at = _time(message.created_at_ms)
        when = _time(message.updated_at_ms) if message.updated_at_ms and message.edited is not False else sent_at
        if sent_at < earliest or when < sent_at or when > now:
            continue
        message_day = sent_at.astimezone(CHINA_TZ).date()
        claim = parse_sample(message, message_day=message_day)
        if (not claim or claim.decision == "review"
                or (claim.brand and claim.brand.replace(" ", "") not in ("千百度", "千百度女鞋"))):
            continue
        factory = normalize_factory(claim.factory)
        for code in claim.codes:
            matches = {}
            if claim.code_kind in ("factory", "either"):
                matches.update(by_factory_no.get(code, {}))
            if claim.code_kind in ("style", "either"):
                matches.update(by_style_no.get(code, {}))
            matches = {pk: brand for pk, (brand, name) in matches.items()
                       if (not factory or name == factory) and (not claim.brand or brand == brand_code)}
            if len(matches) == 1:
                (pk, brand), = matches.items()
                if brand == brand_code:
                    claims[pk].append(MatchedRecord(when, sent_at, message, claim, code))
            elif claim.invalidates_prior:
                # With no discriminator a newer negative must not be bypassed using older evidence.
                for pk, brand in matches.items():
                    if brand == brand_code:
                        claims[pk].append(MatchedRecord(when, sent_at, message, claim, code))
    return claims


def _first_order_window(db, style, purchase):
    if not purchase or purchase.status != "passed":
        return None
    original = first_order_number((purchase.data or {}).get("purchase_orders") or [])
    if not original:
        return None
    orders = db.execute(select(JbkPurchaseOrder.po_no, JbkPurchaseOrder.order_date).where(
        JbkPurchaseOrder.style_no == style.style_no, *purchase_snapshot.valid_order_condition(),
    )).all()
    live = [{"po_no": no, "order_date": day.isoformat()} for no, day in orders]
    if first_order_number(live) != original:
        return None
    first_day = min(day for no, day in orders if no == original)
    next_day = min((day for no, day in orders if no != original), default=None)
    return original, first_day, next_day


def _first_confirmation(db, style, node, records):
    all_nodes = workflow.states(db, style.id)
    qc = all_nodes.get("登记QC")
    if not qc or qc.status != "passed" or not qc.completed_at:
        return None
    if workflow.forward_blockers(db, style, all_nodes):
        return None
    order_window = _first_order_window(db, style, all_nodes.get("采购"))
    if not order_window:
        return None
    first_order, first_day, reorder_day = order_window
    threshold = max(node.entered_at, qc.completed_at)
    earliest_day = max(first_day, threshold.astimezone(CHINA_TZ).date())
    style_code, factory_code = normalize_code(style.style_no), normalize_code(style.factory_no)
    factory = normalize_factory(style.factory)
    first = None
    for record in sorted(records, key=lambda x: (x.business_day, x.sent_at, x.claim.invalidates_prior,
                                                 x.when, x.message.message_id)):
        claim = record.claim
        code_ok = ((claim.code_kind != "style" and factory_code == record.code)
                   or (claim.code_kind != "factory" and style_code == record.code))
        observed_day = record.when.astimezone(CHINA_TZ).date()
        if (not code_ok or (claim.factory and normalize_factory(claim.factory) != factory)
                or record.sent_at < threshold or not earliest_day <= record.business_day <= observed_day):
            continue
        if reorder_day and observed_day >= reorder_day:
            continue  # 群消息无采购单号，补单开始后的记录不能用来确定或推翻首单结果。
        # 只用明确否决作废旧依据；只报试穿次数和问进展不会覆盖已确认记录。
        if claim.invalidates_prior:
            first = None
        elif claim.decision == "pass" and first is None:
            first = record
    return (first, first_order) if first else None


def _apply_candidate(db, style, node, selection, *, dry_run=False):
    record, first_order = selection
    when, sent_at, message, claim = record.when, record.sent_at, record.message, record.claim
    if not dry_run:
        event_key = sha256(f"{message.chat_id}:{message.message_id}:{style.id}".encode()).hexdigest()[:48]
        evidence = {
            "chat_id": message.chat_id, "message_id": message.message_id, "message_type": message.msg_type,
            "edited_at": _iso(when) if when != sent_at else None, "sent_at": _iso(sent_at),
            "matched_code": record.code, "code_kind": claim.code_kind,
            "factory_no": style.factory_no, "factory": claim.factory or style.factory, "first_order_no": first_order,
            "record_format": claim.format, "conclusion": claim.conclusion, "colors": claim.colors, "notes": claim.notes,
            "reported_day": claim.reported_day.isoformat() if claim.reported_day else None,
        }
        try:
            # 正文可能只有日期，节点精确时间仍用可核验的飞书时间戳。
            with db.begin_nested():
                result = workflow.apply_event(
                    db, style_no=style.style_no, request_id=f"feishu-07a:{event_key}", expected_revision=node.revision,
                    event_type=workflow.FITTING_SAMPLE_FEISHU, occurred_at=when, actor=ACTOR,
                    payload={"decision": "pass", "permanent_style_id": style.permanent_style_id, "completion_method": SOURCE,
                             "confirmation_date": record.business_day.isoformat(),
                             "evidence": "已核验飞书确认样群中本款的首次有效记录", EVIDENCE: evidence},
                )
        except workflow.WorkflowConflict:
            return False
        return not result["replayed"]
    return True


def advance_by_feishu_sample(db, *, messages=None, chat_id=None, dry_run=False, style_ids=None):
    """Observe the configured group, with optional read-only preview. Caller controls commit."""
    settings = get_settings()
    result = {"completed": [], "pending": [], "source_unavailable": False, "message_count": 0}
    if not dry_run and not settings.jinbankuai_write_enabled:
        return result
    chat_id = settings.jinbankuai_sample_feishu_chat_id.strip() if chat_id is None else chat_id
    if not is_chat_id(chat_id):
        result["source_unavailable"] = True
        return result
    query = _candidate_query(settings.brand_code, style_ids)
    candidates = db.execute(query).all()
    if not candidates:
        return result
    now = datetime.now(timezone.utc)
    earliest = max(min(node.entered_at for _, node in candidates), now - _MAX_LOOKBACK)
    if messages is None:
        try:
            messages = _read_messages(settings, chat_id, int(earliest.timestamp()), int(now.timestamp()) + 1)
        except FeishuMaterialsError as exc:
            result.update(source_unavailable=True, source_error=str(exc), pending=[s.style_no for s, _ in candidates])
            return result
    messages = list(messages)
    result["message_count"] = len(messages)
    if not messages:
        result["pending"] = [s.style_no for s, _ in candidates]
        return result
    indexes = _identity_index(db)
    claims = _claims_by_style(messages, chat_id, indexes, now, earliest, settings.brand_code)
    applicable = {s.id for s, _ in candidates if any(c.claim.decision == "pass" for c in claims.get(s.id, ()))}
    locked = {}
    if applicable:
        if not dry_run:
            # Take style locks before the shared purchase lock, in the same order as manual QC.
            ids = db.scalars(select(JbkStyle.id).where(JbkStyle.id.in_(applicable))
                             .order_by(JbkStyle.id).with_for_update()).all()
            locked_query = _candidate_query(settings.brand_code, ids).execution_options(populate_existing=True)
            locked = {s.id: (s, r) for s, r in db.execute(locked_query)}
            indexes = _identity_index(db)
            claims = _claims_by_style(messages, chat_id, indexes, now, earliest, settings.brand_code)
        purchase_snapshot.lock_purchase_sync(db)
    for style, node in candidates:
        if style.id not in applicable:
            result["pending"].append(style.style_no)
            continue
        if not dry_run:
            if style.id not in locked:
                continue  # Concurrent manual completion wins and is left intact.
            style, node = locked[style.id]
        style_claims = claims.get(style.id)
        if not style_claims or indexes[2][_canonical_uuid(style.permanent_style_id)] != 1:
            result["pending"].append(style.style_no)
            continue
        if node.status != "active":
            continue
        identity = _canonical_uuid(style.permanent_style_id)
        if identity != style.permanent_style_id or style.style_no.startswith("PENDING-"):
            result["pending"].append(style.style_no)
            continue
        selection = _first_confirmation(db, style, node, style_claims)
        if selection and _apply_candidate(db, style, node, selection, dry_run=dry_run):
            result["completed"].append(style.style_no)
            continue
        result["pending"].append(style.style_no)
    return result
