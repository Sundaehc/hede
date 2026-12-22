"""Atomic actions. A source line keeps its original quantity and date throughout both stages."""
from datetime import timedelta
from hashlib import sha256
import json
from urllib.parse import urlsplit
from uuid import uuid4

import sqlalchemy as sa
from fastapi import HTTPException
from pydantic import TypeAdapter

from jinbankuai.config import get_settings
from jinbankuai.storage.purchase_demands import (
    ACTION, FILE, MANUAL, STEP, STOCK, fields, initial_review_state, lock_ids, public_line, source_rows,
)
from jinbankuai.storage.purchase_details import snapshot_lines
from jinbankuai.storage.purchase_excel import excel_fields, parse_excel, validate_attachment

JSON_VALUE = TypeAdapter(dict)
MAX_BATCH = 20 * 1024 * 1024
CONFLICT = "请求编号已使用或提交内容已变化，请先核对原结果"
STALE = "待审范围、阶段或版本已变化，请重新加载原申请"


def _avatar(user):
    url = user.get("avatar_url")
    try:
        parsed = urlsplit(url) if isinstance(url, str) else None
        if parsed and parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password:
            return url
    except ValueError:
        pass
    return None


def _operation(db, user, key, source, kind, body, *, action=None, note=""):
    fingerprint = sha256(json.dumps(body, sort_keys=True, ensure_ascii=False,
                                    separators=(",", ":"), default=str).encode()).hexdigest()
    lock_ids(db, key, source)
    previous = db.execute(sa.select(ACTION).where(ACTION.c.request_id == key)).mappings().one_or_none()
    if previous:
        if (previous["actor_id"], previous["kind"], previous["source_request_id"], previous["fingerprint"]) != (
                user["open_id"], kind, source, fingerprint):
            raise HTTPException(409, CONFLICT)
        return None, previous["receipt"]
    if db.scalar(sa.select(STOCK.c.request_id).where(STOCK.c.request_id == key).limit(1)):
        raise HTTPException(409, CONFLICT)
    # The source lock serializes independent row confirmations and gives an unambiguous event order.
    latest = db.scalar(sa.select(sa.func.max(ACTION.c.occurred_at)).where(ACTION.c.source_request_id == source))
    now = db.scalar(sa.select(sa.func.clock_timestamp()))
    if latest:
        now = max(now, latest + timedelta(microseconds=1))
    return dict(request_id=key, source_request_id=source, kind=kind, fingerprint=fingerprint,
                actor_id=user["open_id"], actor_name=user["name"], avatar=_avatar(user), occurred_at=now,
                action=action or kind, note=note), None


def _record(db, op, receipt):
    # Immutable JSON ensures a retry after the next stage still reads the original outcome.
    payload = JSON_VALUE.dump_python(receipt, mode="json")
    db.execute(ACTION.insert().values(**op, receipt=payload))
    return payload


def read_receipt(db, user, request_id):
    row = db.execute(sa.select(ACTION.c.receipt, ACTION.c.actor_id).where(
        ACTION.c.request_id == request_id, ACTION.c.kind != "upload")).one_or_none()
    if row is None:
        raise HTTPException(404, {"code": "purchase_request_not_found", "message": "未找到该采购请求"})
    if row.actor_id != user["open_id"]:
        raise HTTPException(403, "只能核对本人原操作")
    return row.receipt


def _files(files):
    if not 1 <= len(files) <= 10:
        raise HTTPException(422, "每次请选择 1 至 10 个文件")
    if sum(len(data) for _, data in files) > MAX_BATCH:
        raise HTTPException(413, "每批文件合计不能超过 20 MiB")
    return [dict(name=name, size=len(data), sha256=sha256(data).hexdigest()) for name, data in files]


def create(db, user, access, key, expected, files):
    access.check_write("create", expected)
    if len(files) != 1:
        raise HTTPException(422, "新增需求请上传一份采购需求模板")
    meta = _files(files)[0]
    op, replay = _operation(db, user, key, key, "create", meta)
    if replay is not None:
        return replay
    name, data = files[0]
    lines = parse_excel(name, data)
    summary = excel_fields(lines)
    create_now = get_settings().jinbankuai_purchase_create_on_upload
    if create_now:
        # The manual table keeps the source fields. Sizes belong to its linked immutable create receipt.
        allocations = [line.pop("size_breakdown") for line in lines]
        for n, line in enumerate(lines, 1):
            line["line_no"] = n
        details = snapshot_lines(db, lines, allocations)
    receipt = _record(db, op, dict(kind="create", request_id=key, submitted_at=op["occurred_at"],
                                   line_count=len(lines) if create_now else 0,
                                   status="created" if create_now else "uploaded",
                                   **({"next_stage": "confirming", "line_details": details} if create_now else {}),
                                   file=fields(meta, ("name", "size")), fields=summary))
    db.execute(FILE.insert().values(**meta, upload_id=key, position=1, scope_no=0,
                                    fields=summary, content=data, id=uuid4()))
    if create_now:
        db.execute(MANUAL.insert(), [dict(**line, request_id=key, applicant_open_id=user["open_id"],
                                          applicant_name=user["name"], submitted_at=op["occurred_at"])
                                     for line in lines])
        # Link each line to the actual create event. No submission or approval is fabricated.
        db.execute(STEP.insert(), [dict(request_id=key, line_no=n, submission_id=key)
                                   for n in range(1, len(lines) + 1)])
    return receipt


def _pending(rows, scope, line_no):
    if not rows:
        raise HTTPException(404, "未找到采购申请")
    if rows[0]["source"] != "stocking_request" or scope != "request" or line_no is not None:
        raise HTTPException(409, "仅运营备货按整份申请初审，商品组新增需求直接进入采购确认")
    eligible, revision, locked = initial_review_state(rows)
    if not eligible:
        raise HTTPException(409, STALE)
    targets = [dict(line_no=r["line_no"], expected_revision=r["revision"]) for r in eligible]
    return eligible, revision, targets, locked


def _panel(db, access, source, scope, line_no):
    if not access.team:
        raise HTTPException(403, "未获采购审核资料查看权限")
    rows = source_rows(db, source)
    selected, revision, targets, locked = _pending(rows, scope, line_no)
    allowed = not locked and all(access.can_review(r) for r in selected)
    f, a = FILE.c, ACTION.c
    files = db.execute(sa.select(f.id, f.name, f.size, f.upload_id, f.fields)
                       .join(ACTION, a.request_id == f.upload_id)
                       .where(a.source_request_id == source, a.kind == "upload", f.scope_no == (line_no or 0))
                       .order_by(a.occurred_at, f.position)).mappings().all()
    info = [{"label": "本次待审明细", "value": len(selected)},
            {"label": "本次申请数量（双）", "value": sum(r["quantity"] for r in selected)}]
    for i, file in enumerate(files, 1):
        info.extend(dict(label=f"附件 {i} · {k['label']}", value=k["value"]) for k in file["fields"])
    key = dict(scope="request", targets=targets) if scope else dict(line_no=line_no)
    return dict(request_id=source, revision=revision, fields=info, can_submit=allowed, can_upload=allowed,
                attachments=[fields(r, ("id", "name", "size", "upload_id")) for r in files],
                temporary=False, max_upload_bytes=MAX_BATCH, size_breakdown_required=True, **key)


def panel(db, access, key):
    # Avoid returning an obsolete panel across a concurrent submission.
    lock_ids(db, key.request_id)
    return _panel(db, access, key.request_id, key.scope, key.line_no)


def attach(db, user, access, key, upload_id, expected, revision, files):
    access.check_write("review", expected)
    metadata = _files(files)
    body = dict(**key.model_dump(), revision=revision, files=metadata)
    op, replay = _operation(db, user, upload_id, key.request_id, "upload", body)
    if replay is not None:
        return replay
    result = _panel(db, access, key.request_id, key.scope, key.line_no)
    if not result["can_upload"]:
        raise HTTPException(403, "无权为该申请上传审核附件")
    if result["revision"] != revision:
        raise HTTPException(409, STALE)
    saved = []
    for n, ((name, data), meta) in enumerate(zip(files, metadata), 1):
        lines = validate_attachment(name, data)
        summary = excel_fields(lines) if lines else []
        row = dict(id=uuid4(), upload_id=upload_id, scope_no=key.line_no or 0, position=n,
                   fields=summary, content=data, **meta)
        saved.append(row)
        result["attachments"].append(fields(row, ("id", "name", "size", "upload_id")))
        i = len(result["attachments"])
        result["fields"].extend(dict(label=f"附件 {i} · {k['label']}", value=k["value"]) for k in summary)
    receipt = _record(db, op, result)
    db.execute(FILE.insert(), saved)
    return receipt


def _act(db, user, access, body, *, final):
    access.check_write("confirm" if final else "review", body.expected_reviewer_open_id)
    kind = "confirmation" if final else "submission"
    # Omitted optional fields must not change the digest of a pre-size request on retry.
    payload = body.model_dump(mode="json", exclude_unset=True)
    op, replay = _operation(db, user, body.request_id, body.source_request_id, kind, payload,
                            action=body.action, note=body.review_note)
    if replay is not None:
        return replay
    rows = source_rows(db, body.source_request_id)
    if not rows:
        raise HTTPException(404, "未找到采购申请")
    approved = body.action == "submit"
    now = op["occurred_at"] = max(op["occurred_at"], rows[0]["submitted_at"])
    header = dict(kind=kind, action=body.action, request_id=body.request_id)
    if final:
        row = next((r for r in rows if r["line_no"] == body.line_no), None)
        if row is None or row["status"] != "confirming" or row["revision"] != body.expected_revision:
            raise HTTPException(409, STALE)
        if not access.can_confirm(row):
            raise HTTPException(403, "仅独立采购确认人可办理，申请人与初审人不得终审")
        if body.approved_quantity > row["quantity"]:
            raise HTTPException(422, "核准数量不能超过原申请数量")
        decision = dict(approved_quantity=body.approved_quantity if approved else None,
                        approved_arrival_date=body.approved_arrival_date if approved else None,
                        demand_no=f"XQ-{body.request_id.hex.upper()}" if approved else None)
        item = dict(public_line(row, access), status="approved" if approved else "rejected",
                    revision=row["revision"] + 1, reviewer_name=user["name"], reviewed_at=now,
                    review_note=body.review_note, confirmation_action=body.action, confirmation_note=body.review_note,
                    can_confirm=False, **decision)
        receipt = _record(db, op, dict(**header, item=item))
        changed = db.execute(STEP.update().where(STEP.c.request_id == body.source_request_id,
                            STEP.c.line_no == body.line_no, STEP.c.submission_id == row["submission_id"],
                            STEP.c.confirmation_id.is_(None)).values(confirmation_id=body.request_id, **decision))
        if changed.rowcount != 1:
            raise HTTPException(409, STALE)
        return receipt

    scope = getattr(body, "scope", None)
    eligible, revision, targets, locked = _pending(rows, scope, getattr(body, "line_no", None))
    if locked:
        raise HTTPException(409, "这份申请已有办理记录，剩余明细仅供查看，不能再次初审")
    if body.expected_revision != revision or [t.model_dump(exclude={"size_breakdown"}) for t in body.targets] != targets:
        raise HTTPException(409, STALE)
    if not all(access.can_review(r) for r in eligible):
        raise HTTPException(403, "无权初审该申请或属于本人申请")
    allocations = [target.get("size_breakdown") for target in payload["targets"]]
    if approved:
        header["line_details"] = snapshot_lines(db, eligible, allocations)
    elif any("size_breakdown" in target for target in payload["targets"]):
        raise HTTPException(422, "驳回时请只填写原因，不提交配码")
    items = []
    for row in eligible:
        item = dict(public_line(row, access), can_review=False, revision=row["revision"] + 1,
                    approved_quantity=None, approved_arrival_date=None, demand_no=None)
        if approved:
            item.update(status="confirming", can_confirm=False, forwarded_at=now, forwarded_by=user["name"],
                        forward_note=body.review_note, confirmation_action=None, confirmation_note=None,
                        reviewer_name=None, reviewed_at=None, review_note=None)
        else:
            item.update(status="rejected", reviewer_name=user["name"], reviewed_at=now, review_note=body.review_note)
        items.append(item)
    target = dict(scope="request", items=items) if scope else dict(item=items[0])
    receipt = _record(db, op, dict(**header, **target))
    db.execute(STEP.insert(), [dict(request_id=body.source_request_id, line_no=r["line_no"], submission_id=body.request_id)
                               for r in eligible])
    return receipt


def submit(db, user, access, body):
    return _act(db, user, access, body, final=False)


def confirm(db, user, access, body):
    return _act(db, user, access, body, final=True)
