"""Advance barcode printing from an actual purchase order summary edit."""
from datetime import datetime, timezone
from enum import Enum, auto
import re
import unicodedata

from sqlalchemy import or_, select, text
from sqlalchemy.exc import DBAPIError

from jinbankuai.config import get_settings
from jinbankuai.domain.flow import BARCODE_PRINT
from jinbankuai.storage import purchase_snapshot
from jinbankuai.storage.models import JbkNodeLog, JbkPurchaseOrder, JbkStyle, JbkWorkflowNode

SOURCE = "public.operation_logs"
RESTRICTED_SOURCE = "public.jbk_purchase_summary_edits"
ORDER_SOURCE = "public.inventory_records"
LOG_UNAVAILABLE = "purchase_edit_log"
LOG_COLUMNS = ("id", "action", "entity_id", "entity_type", "summary", "changed_fields", "before_data", "after_data", "created_at")
PURCHASE_ENTITY_TYPES = ("inventory_record", "inventory_records", "purchase_order", "purchase_orders", "采购单", "进货订单")
SUMMARY_FIELDS = ("summary", "摘要")
EDIT_ACTIONS = {"edit", "update", "edit_record", "update_record", "编辑", "修改", "编辑单据", "修改单据"}
NON_EDIT_ACTIONS = re.compile(r"(^|_)(import|create|insert|add|delete|remove|cancel|export)(_|$)|导入|新增|删除|取消|导出")
# Examples: 已打, 已打12.2, 已打印条码 2026-12-02.
_MARK = r"(?<!并非)(?<!取消)(?<!尚未)(?<!不是)(?<![未非])已打(?:印)?(?:条码)?\s*(?:\d{1,4}(?:[./-]\d{1,2}){1,2}|\d{1,2}月\d{1,2}日?)?"
PRINTED_MARK = re.compile(_MARK + r"[\s。.!！、,，;；]*$")
PRIOR_MARK = re.compile(_MARK + r"(?=[\s。.!！、,，;；]|$)")
MARK_CLAUSE = re.compile(r"[。;；、,，\n!?！？]")
NONFINAL_CONTEXT = re.compile(
    r"部分|一半|半数|样品|样码|样单|只(?:有|打|印|完成)|仅|未(?:全|完全|整批|确认|打完|印完)|"
    r"待(?:确认|核实|核对)|不确定|是否|可能|如果|预计|还未|尚未|并未|并非|而非|不是|取消|作废"
)


class SummaryEdit(Enum):
    UNRELATED = auto()
    UNREADABLE = auto()
    READABLE = auto()


def _purchase_log_source(db):
    for source in (RESTRICTED_SOURCE, SOURCE):
        readable = db.scalar(text("""
            select count(*)=:column_count and coalesce(bool_and(has_column_privilege(attrelid, attnum, 'SELECT')), false)
            from pg_catalog.pg_attribute
            where attrelid=to_regclass(:source) and attname::text=any(cast(:cols as text[]))
              and attnum>0 and not attisdropped
        """), {"source": source, "column_count": len(LOG_COLUMNS), "cols": list(LOG_COLUMNS)})
        if readable:
            return source
    return None


def purchase_log_accessible(db):
    return _purchase_log_source(db) is not None


def first_order_number(facts):
    dated = [(fact.get("order_date"), fact.get("po_no")) for fact in facts]
    dated = [(day, no) for day, no in dated if day and no]
    if not dated:
        return None
    first_day = min(day for day, _ in dated)
    first = {no for day, no in dated if day == first_day}
    # Do not let a same-day reorder satisfy a first order whose identity is ambiguous.
    return next(iter(first)) if len(first) == 1 else None


def _is_summary_field(value):
    return isinstance(value, str) and value.strip().casefold() in SUMMARY_FIELDS


def _summary(snapshot):
    if isinstance(snapshot, dict):
        for field, value in snapshot.items():
            if _is_summary_field(field):
                return True, value
    return False, None


def _change_values(change):
    if isinstance(change, dict):
        for before_key, after_key in (("old_value", "new_value"), ("oldValue", "newValue"), ("old", "new"), ("before", "after"), ("from", "to")):
            if before_key in change and after_key in change:
                return True, change[before_key], change[after_key]
    return False, None, None


def summary_change(row, order_no):
    """Distinguish a known summary edit with missing values from an unrelated log."""
    action = str(row.get("action") or "").strip().casefold().replace("-", "_")
    message = str(row.get("summary") or "").strip()
    known_message = message.startswith((f"编辑单据 {order_no}：", f"编辑单据 {order_no}:"))
    if NON_EDIT_ACTIONS.search(action):
        return SummaryEdit.UNRELATED, None, None

    found_before, before = _summary(row.get("before_data"))
    found_after, after = _summary(row.get("after_data"))
    changes = row.get("changed_fields")
    declared = _is_summary_field(changes) or (known_message and "摘要" in message)
    fields_known = False
    pairs = []
    if found_before and found_after:
        pairs.append((before, after))
    elif found_before or found_after:
        declared = True
    if isinstance(changes, dict):
        found, value = _summary(changes)
        if found:
            declared = True
            readable, old, new = _change_values(value)
            if readable:
                pairs.append((old, new))
        fields_known = bool(changes) and not any(
            key in changes for key in ("field", "field_name", "key", "name", "label")
        )
        changes = [changes]
    if isinstance(changes, list):
        for change in changes:
            field_names = (change,) if isinstance(change, str) else (
                [change.get(key) for key in ("field", "field_name", "key", "name", "label")]
                if isinstance(change, dict) else ()
            )
            fields_known |= any(isinstance(field, str) and field.strip() for field in field_names)
            if any(_is_summary_field(field) for field in field_names):
                declared = True
                readable, old, new = _change_values(change)
                if readable:
                    pairs.append((old, new))
    if not pairs and not declared:
        # With no usable list of changed fields, a later edit might have removed the marker.
        if (action in EDIT_ACTIONS or known_message) and not fields_known:
            return SummaryEdit.UNREADABLE, None, None
        return SummaryEdit.UNRELATED, None, None
    if not pairs or action not in EDIT_ACTIONS:
        return SummaryEdit.UNREADABLE, None, None
    old, new = pairs[0]
    if (any(part is not None and not isinstance(part, str) for pair in pairs for part in pair)
            or any(pair != (old, new) for pair in pairs)
            or (found_before and before != old) or (found_after and after != new)):
        return SummaryEdit.UNREADABLE, None, None
    return SummaryEdit.READABLE, old, new


def printed(summary, *, prior=False):
    if not isinstance(summary, str):
        return False
    value = unicodedata.normalize("NFKC", summary).strip()
    pattern = PRIOR_MARK if prior else PRINTED_MARK
    return any(not NONFINAL_CONTEXT.search(MARK_CLAUSE.split(value[:marker.start()])[-1][-24:])
               for marker in pattern.finditer(value))


def qualifying_edit(rows, order_no, *, now):
    """Rows are newest first. Removal of the marker takes precedence over an older addition."""
    for row in rows:
        when = row.get("created_at")
        if not isinstance(when, datetime) or when.tzinfo is None or when > now:
            continue
        kind, before, after = summary_change(row, order_no)
        if kind is SummaryEdit.UNREADABLE:
            return None
        if kind is SummaryEdit.UNRELATED or before == after:
            continue
        # A later edit to an already-marked summary is not the event that added the mark.
        if not printed(after, prior=True):
            return None
        if printed(after) and not printed(before, prior=True):
            return row
    return None


def _style_order(db, style):
    from jinbankuai.storage import meeting_workflow as workflow
    purchase = workflow.node(db, style.id, "采购")
    facts = (purchase.data or {}).get("purchase_orders") if purchase and purchase.status == "passed" else None
    first = first_order_number(facts or [])
    if not first:
        return None
    purchase_snapshot.lock_purchase_sync(db)
    now = [{"po_no": row.po_no, "order_date": row.order_date.isoformat()}
           for row in db.scalars(select(JbkPurchaseOrder).where(JbkPurchaseOrder.style_no == style.style_no,
                                *purchase_snapshot.valid_order_condition()))]
    return first if first_order_number(now) == first else None


def read_barcode_fact(db, style, *, source=None):
    source = source or _purchase_log_source(db)
    order_no = _style_order(db, style) if source else None
    if not order_no:
        return None
    try:
        # Data-source permission can change after the batch starts. Leave this task pending without rolling back the batch.
        with db.begin_nested():
            records = db.execute(text(f"""
                select id from {ORDER_SOURCE} where document_number=:order_no
                  and document_type='进货订单' and deleted_at is null limit 2
            """), {"order_no": order_no}).scalars().all()
            if len(records) != 1:
                return None
            record_id = str(records[0])
            rows = db.execute(text(f"""
                select id, action, summary, changed_fields, before_data, after_data, created_at
                from {source}
                where entity_id=:record_id
                  and (lower(entity_type)=any(cast(:types as text[]))
                       or starts_with(summary, :edit_prefix)
                       or starts_with(summary, :edit_prefix_ascii))
                order by created_at desc nulls last, id desc
            """), {"record_id": record_id, "types": list(PURCHASE_ENTITY_TYPES), "edit_prefix": f"编辑单据 {order_no}：",
                   "edit_prefix_ascii": f"编辑单据 {order_no}:"}).mappings().all()
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) in ("42501", "42P01", "42703"):
            return None
        raise
    edit = qualifying_edit(rows, order_no, now=datetime.now(timezone.utc))
    if edit is None:
        return None
    return {"source": source, "log_id": str(edit["id"]), "document_id": record_id, "po_no": order_no,
            "modified_at": edit["created_at"].astimezone(timezone.utc).isoformat().replace("+00:00", "Z")}


def advance_by_purchase_edit_log(db, *, dry_run=False):
    from jinbankuai.storage import meeting_workflow as workflow
    result = {"completed": [], "pending": [], "source_unavailable": False}
    if not dry_run and not get_settings().jinbankuai_write_enabled:
        return result
    source = _purchase_log_source(db)
    if source is None:
        result["source_unavailable"] = True
        return result
    query = select(JbkStyle).join(JbkWorkflowNode, JbkWorkflowNode.style_id == JbkStyle.id).where(
        JbkStyle.workflow_version == workflow.VERSION, JbkStyle.brand_code == get_settings().brand_code,
        or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status.not_in(("已完成", "已取消"))),
        JbkWorkflowNode.node == BARCODE_PRINT, JbkWorkflowNode.status == "active").order_by(JbkStyle.id)
    for style in db.scalars(query if dry_run else query.with_for_update(of=JbkStyle).execution_options(populate_existing=True)):
        r = workflow.node(db, style.id, BARCODE_PRINT)
        ready = r and r.status == "active" and not workflow.pending_start(db, style, BARCODE_PRINT) and not workflow.forward_blockers(db, style)
        fact = read_barcode_fact(db, style, source=source) if ready else None
        if not fact:
            result["pending"].append(style.style_no)
            continue
        result["completed"].append(style.style_no)
        if dry_run:
            continue
        now = datetime.now(timezone.utc)
        when = max(r.entered_at, datetime.fromisoformat(fact["modified_at"]))
        actor = {"id": "system:purchase_edit_log", "name": "系统采购单日志核验"}
        workflow._complete(db, style, r, actor, when, data={"barcode_evidence": fact})
        r.revision += 1
        style.local_updated_at = now
        db.add(JbkNodeLog(style_no=style.style_no, from_node=BARCODE_PRINT, to_node=BARCODE_PRINT, change_time=when,
                          source=LOG_UNAVAILABLE, operator=actor["id"], remark="采购首单摘要新增已打标记"))
        workflow.reconcile(db, style)
    return result
