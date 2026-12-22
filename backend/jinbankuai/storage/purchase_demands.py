"""Read models shared by stocking, the review queue, receipts and the progress timeline."""

from uuid import UUID

import sqlalchemy as sa
from fastapi import HTTPException
from sqlalchemy.orm import Session

from jinbankuai.storage.db import Base
from jinbankuai.storage.models import JbkPurchaseDemandDecision, JbkStockingRequest, SCHEMA
from jinbankuai.storage.purchase_schema_v1 import demand_tables

ACTION, MANUAL, STEP, FILE = demand_tables(Base.metadata, SCHEMA)
STOCK = JbkStockingRequest.__table__
LEGACY = JbkPurchaseDemandDecision.__table__
IDENTITY = ("request_id", "applicant_open_id", "applicant_name", "submitted_at")
DETAIL = ("line_no", "goods_no", "quantity", "expected_arrival_date")
ORIGINAL = (*IDENTITY, *DETAIL, "channel", "category", "description")
FINAL = ("reviewer_name", "reviewed_at", "review_note", "approved_quantity", "approved_arrival_date", "demand_no")
FORWARD = ("forwarded_at", "forwarded_by", "forward_note", "confirmation_action", "confirmation_note")


def _demand_lines():
    def originals(t, name):
        return sa.select(*(t.c[k] for k in ORIGINAL), sa.literal(name).label("source"))

    src = originals(STOCK, "stocking_request").union_all(originals(MANUAL, "manual")).subquery("source_lines")
    first, last = ACTION.alias("initial"), ACTION.alias("terminal")
    done = last.c.request_id.is_not(None)
    rejected = first.c.action == "reject"
    direct = ((src.c.source == "manual") & (first.c.kind == "create") &
              (first.c.request_id == src.c.request_id) & (first.c.actor_id == src.c.applicant_open_id))
    sent = direct | (first.c.action == "submit")
    status = sa.case((last.c.action == "submit", "approved"), (done | rejected, "rejected"),
                     (sent, "confirming"), else_=sa.func.coalesce(LEGACY.c.decision, "pending"))
    # The legacy table lacks a demand number and approved values. Never synthesize those fields.
    legacy = LEGACY.c.decision.is_not(None) & first.c.request_id.is_(None)
    columns = [
        status.label("status"), legacy.label("legacy_decision"), direct.label("direct_to_confirmation"),
        sa.case((done, 3), (legacy | first.c.request_id.is_not(None), 2), else_=1).label("revision"),
        first.c.request_id.label("submission_id"), first.c.actor_id.label("submitter_id"),
        first.c.avatar.label("initial_avatar"), last.c.avatar.label("final_avatar"),
        sa.case((sent, first.c.occurred_at)).label("forwarded_at"),
        sa.case((sent, first.c.actor_name)).label("forwarded_by"),
        sa.case((first.c.action == "submit", first.c.note)).label("forward_note"),
        last.c.action.label("confirmation_action"), last.c.note.label("confirmation_note"),
        STEP.c.approved_quantity, STEP.c.approved_arrival_date, STEP.c.demand_no,
    ]
    for key, name, old in (("actor_name", "reviewer_name", "reviewer_name"),
                           ("occurred_at", "reviewed_at", "reviewed_at"), ("note", "review_note", "remark")):
        columns.append(sa.case((done, last.c[key]), (rejected, first.c[key]), (legacy, LEGACY.c[old])).label(name))
    joined = (src.outerjoin(STEP, (STEP.c.request_id == src.c.request_id) & (STEP.c.line_no == src.c.line_no))
              .outerjoin(first, first.c.request_id == STEP.c.submission_id)
              .outerjoin(last, last.c.request_id == STEP.c.confirmation_id)
              .outerjoin(LEGACY, (LEGACY.c.request_id == src.c.request_id) & (LEGACY.c.line_no == src.c.line_no)
                         & (src.c.source == "stocking_request")))
    return sa.select(src, *columns).select_from(joined).subquery("demand_lines")


LINES = _demand_lines()


def lock_ids(db: Session, *ids: UUID):
    # Request identifiers share one namespace with existing stocking submissions. Always lock in key order.
    for key in sorted({str(i) for i in ids}):
        db.execute(sa.select(sa.func.pg_advisory_xact_lock(sa.func.hashtextextended(f"{SCHEMA}:purchase:{key}", 0))))


def source_rows(db, source_id):
    return db.execute(sa.select(LINES).where(LINES.c.request_id == source_id).order_by(LINES.c.line_no)).mappings().all()


def by_applicant(db, applicant, instant):
    c = LINES.c
    rows = db.execute(sa.select(LINES).where(c.source == "stocking_request", c.applicant_open_id == applicant,
                                              c.submitted_at == instant).order_by(c.line_no)).mappings().all()
    if not rows:
        raise HTTPException(404, "未找到该备货申请")
    return rows


def batch_status(rows):
    statuses = {row["status"] for row in rows}
    if "rejected" in statuses:
        return "rejected"
    return next(iter(statuses)) if len(statuses) == 1 else "partial"


def batch_reviewer(rows):
    # A summary shows the most recent actual decision maker. The timeline preserves all identities.
    return max((r for r in rows if r["reviewed_at"]), key=lambda r: (r["reviewed_at"], r["line_no"]),
               default={}).get("reviewer_name")


def initial_review_state(rows):
    # Check the whole request, including rows outside a goods filter. Older requests can
    # have a mix of reviewed and pending rows, but an initial review cannot be repeated.
    pending = [r for r in rows if r["status"] == "pending"]
    handled = len(rows) - len(pending)
    locked = handled > 0 or any(r["submission_id"] is not None or r["legacy_decision"] for r in rows)
    # Later confirmations do not change the version of the remaining pending set.
    return pending, 1 + handled, locked


def fields(row, keys):
    return {k: row[k] for k in keys}


def detail_line(row):
    return fields(row, (*DETAIL, "status", *FORWARD, *FINAL))


def public_line(row, access):
    output = fields(row, (*ORIGINAL, "source", "status", "revision"))
    output["can_review"] = access.can_review(row)
    if row["status"] != "pending":
        output.update(fields(row, FINAL))
    if row["forwarded_at"] is not None:
        output.update(fields(row, FORWARD), can_confirm=access.can_confirm(row))
    if row["direct_to_confirmation"]:
        output["direct_to_confirmation"] = True
    if row["legacy_decision"]:
        output["legacy_decision"] = True
    return output


def timeline(rows):
    events, initial = [], {}
    for row in rows:
        forwarded = row["forwarded_at"] is not None
        if row["submission_id"] and not row["direct_to_confirmation"]:
            event = initial.get(row["submission_id"])
            if event is None:
                event = dict(stage="submission", scope="request", line_nos=[],
                             result="approved" if forwarded else "rejected",
                             action="提交采购确认" if forwarded else "已驳回",
                             actor_name=row["forwarded_by"] if forwarded else row["reviewer_name"],
                             occurred_at=row["forwarded_at"] if forwarded else row["reviewed_at"],
                             actor_avatar_url=row["initial_avatar"])
                initial[row["submission_id"]] = event
                events.append(event)
            event["line_nos"].append(row["line_no"])
        if row["legacy_decision"] or row["confirmation_action"]:
            events.append(dict(stage="review" if row["legacy_decision"] else "confirmation", result=row["status"],
                               action="审核通过" if row["status"] == "approved" else "已驳回",
                               line_no=row["line_no"], goods_no=row["goods_no"], actor_name=row["reviewer_name"],
                               occurred_at=row["reviewed_at"], actor_avatar_url=row["final_avatar"]))
    return sorted(events, key=lambda e: e["occurred_at"])


def _page(db, keys, query):
    """One PostgreSQL statement for the page, its full line sets and the total, including empty pages."""
    matches = keys.cte("matching_keys")
    ordering = [matches.c.sort_time.desc(), matches.c.request_id, matches.c.scope_no]
    page = (sa.select(matches).order_by(*ordering).offset((query.page - 1) * query.page_size)
            .limit(query.page_size).subquery("page_keys"))
    count = sa.select(sa.func.count().label("total")).select_from(matches).subquery("page_total")
    join = (page.c.request_id == LINES.c.request_id) & ((page.c.scope_no == 0) | (page.c.scope_no == LINES.c.line_no))
    stmt = (sa.select(LINES, count.c.total, page.c.scope_no)
            .select_from(count.outerjoin(page.join(LINES, join), sa.true()))
            .order_by(page.c.sort_time.desc(), page.c.request_id, page.c.scope_no, LINES.c.line_no))
    result = db.execute(stmt).mappings().all()
    return result[0]["total"], [r for r in result if r["request_id"] is not None]


def _by_request(rows):
    groups = {}
    for r in rows:
        groups.setdefault((r["request_id"], r["scope_no"]), []).append(r)
    return groups.values()


def stocking_page(db, query, *, applicant_open_id=None):
    s = STOCK.c
    filters = []
    if applicant_open_id is not None:
        filters.append(s.applicant_open_id == applicant_open_id)
    for name in ("category", "channel"):
        if value := getattr(query, name):
            filters.append(s[name] == value)
    if query.goods_no:
        filters.append(s.goods_no.icontains(query.goods_no, autoescape=True))
    if query.applicant_name:
        filters.append(s.applicant_name.contains(query.applicant_name, autoescape=True))
    heads = (sa.select(s.request_id, s.applicant_open_id, s.submitted_at).where(*filters).distinct().cte("heads"))
    page = (sa.select(heads).order_by(heads.c.submitted_at.desc(), heads.c.applicant_open_id.desc())
            .offset((query.page - 1) * query.page_size).limit(query.page_size).subquery("page"))
    total = sa.select(sa.func.count().label("total")).select_from(heads).subquery("total")
    c = LINES.c
    stmt = (sa.select(c.request_id, c.applicant_open_id, c.applicant_name, c.submitted_at, c.channel, c.category,
                      c.goods_no, c.quantity, c.expected_arrival_date, c.status, c.reviewed_at, c.line_no,
                      c.reviewer_name, total.c.total, sa.literal(0).label("scope_no"))
            .select_from(total.outerjoin(page.join(LINES, (page.c.request_id == c.request_id)
                                                  & (c.source == "stocking_request")), sa.true()))
            .order_by(page.c.submitted_at.desc(), page.c.applicant_open_id.desc(), c.line_no))
    result = db.execute(stmt).mappings().all()
    items = []
    for rows in _by_request(r for r in result if r["request_id"] is not None):
        items.append(dict(**fields(rows[0], (*IDENTITY, "channel", "category", "goods_no")),
                          line_count=len(rows), total_quantity=sum(r["quantity"] for r in rows),
                          first_arrival_date=min(r["expected_arrival_date"] for r in rows),
                          last_arrival_date=max(r["expected_arrival_date"] for r in rows),
                          status=batch_status(rows), reviewer_name=batch_reviewer(rows)))
    return result[0]["total"], items


def demand_page(db, access, query, view):
    c = LINES.c
    grouped = view == "pending" and query.scope == "request"
    legacy = view == "pending" and not grouped
    conditions = [] if access.team else [c.applicant_open_id == access.actor]
    if view == "pending":
        conditions.extend([c.status == "pending", c.source == "stocking_request"])
        sort_time = c.submitted_at
    else:
        if view == "confirmations":
            conditions.append(c.forwarded_at.is_not(None))
            sort_time = c.forwarded_at
        else:
            sort_time = c.reviewed_at
            conditions.append(c.status.in_(["approved", "rejected"]))
            if view == "orders":
                conditions.extend([c.status == "approved", c.demand_no.is_not(None)])
    if query.source:
        conditions.append(c.source == query.source)
    if query.goods_no:
        conditions.append(c.goods_no.icontains(query.goods_no, autoescape=True))
    if query.applicant_name:
        conditions.append(c.applicant_name.contains(query.applicant_name, autoescape=True))
    if getattr(query, "status", None):
        conditions.append(c.status == query.status)
    if getattr(query, "demand_no", None):
        conditions.append(c.demand_no.icontains(query.demand_no, autoescape=True))
    scope = sa.case((c.source == "stocking_request", 0), else_=c.line_no) if grouped else c.line_no
    keys = sa.select(c.request_id, scope.label("scope_no"), sort_time.label("sort_time")).where(*conditions).distinct()
    total, rows = _page(db, keys, query)
    items = []
    for group in _by_request(rows):
        first = group[0]
        if legacy:
            items.append(fields(first, (*IDENTITY, *DETAIL, "source", "status")))
        elif first["scope_no"] == 0:
            pending, revision, locked = initial_review_state(group)
            items.append(dict(**fields(first, (*IDENTITY, "source", "channel", "category", "description")),
                              status="pending", scope="request", revision=revision, line_count=len(group),
                              lines=[fields(r, (*DETAIL, "revision")) for r in pending],
                              review_locked=locked, can_read_review_panel=access.team,
                              can_review=not locked and bool(pending) and all(access.can_review(r) for r in pending)))
        else:
            items.append(public_line(first, access))
    output = dict(page=query.page, page_size=query.page_size, total=total, items=items)
    if grouped:
        output["scope"] = "request"
    return output
