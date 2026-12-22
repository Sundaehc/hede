"""Validate and bind manually entered or imported materials to a permanent shoe identity."""

from datetime import datetime, timezone
from hashlib import sha256
from hmac import compare_digest, digest
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import time
from uuid import UUID

from sqlalchemy import and_, exists, func, or_, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import aliased

from jinbankuai.config import get_settings
from jinbankuai.storage import feishu_materials, jinbankuai_repository as repo, materials_fields as fields, meeting_workflow as workflow, suppliers
from jinbankuai.storage.materials_workbook import CODE, ParsedWorkbook, parse_workbook
from jinbankuai.storage.models import (
    JbkBuyerStyleLink, JbkBuyerSubmission, JbkBuyerSubmissionSupplier,
    JbkPurchaseOrder, JbkStyle, JbkWorkflowEvent, JbkWorkflowNode, SCHEMA,
)

NAME = "资料收集"
EVENT = "materials_imported"
CORRECTED = "materials_corrected"
FACTORY_CHANGED = "materials_factory_changed"
FACTORY_SUPPLIER = "factory_supplier"
UPLOAD = "manual_upload"
COLLECTION = "materials_collection"
CACHE = get_settings().incoming_dir / "manual_materials" / SCHEMA
PREVIEW_TTL_SECONDS = 30 * 60


def _file_details(entry, *, style_code=None, download_url=None):
    if not entry:
        return None
    return {key: entry.get(key) for key in (
        "filename", "sha256", "sheet_name", "factory_no", "variant_count", "stated_uuid",
    )} | {"style_code": entry.get("style_code") or style_code, "download_url": download_url}


def _base():
    other = aliased(JbkStyle)
    return (select(JbkStyle, JbkWorkflowNode)
            .join(JbkWorkflowNode, and_(JbkWorkflowNode.style_id == JbkStyle.id, JbkWorkflowNode.node == NAME))
            .where(JbkStyle.workflow_version == workflow.VERSION,
                   JbkStyle.brand_code == get_settings().brand_code,
                   JbkStyle.permanent_style_id.op("~")(
                       r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"),
                   ~exists(select(other.id).where(other.id != JbkStyle.id,
                                                 func.lower(other.permanent_style_id) == JbkStyle.permanent_style_id)),
                   or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status != "已取消"),
                   JbkWorkflowNode.status.in_(("active", "passed"))))


def _upload(style, state):
    data = state.data or {}
    url = f"{get_settings().api_prefix}/materials-collection/{style.permanent_style_id}/workbook"
    if entry := data.get(UPLOAD):
        return _file_details(entry, download_url=url)
    if entry := data.get("collection_receipt"):
        return _file_details(entry, style_code=entry.get("style_no"), download_url=url)
    if data.get("filename") and data.get("sha256"):
        return {"filename": data["filename"], "sha256": data["sha256"], "sheet_name": data.get("sheet_name"),
                "style_code": None, "factory_no": None, "variant_count": 1}
    return None


def collection_data(node_data):
    """Return the final submitted fields, with a fallback for older workbook bindings."""
    data = node_data or {}
    if submitted := data.get(COLLECTION):
        return {key: submitted.get(key) for key in ("source", "sha256", "remark", "variants")}
    if upload := data.get(UPLOAD):
        return {"source": "workbook", "sha256": upload["sha256"], "remark": None,
                "variants": upload.get("variants", [])}
    return None


def _original_suppliers():
    # The submitted supplier is a snapshot, never a write target for factory changes.
    return (select(JbkBuyerStyleLink.permanent_style_id, JbkBuyerStyleLink.style_no, JbkBuyerSubmissionSupplier)
            .select_from(JbkBuyerSubmissionSupplier)
            .join(JbkBuyerSubmission, JbkBuyerSubmission.draft_uuid == JbkBuyerSubmissionSupplier.draft_uuid)
            .join(JbkBuyerStyleLink, JbkBuyerStyleLink.source_key == JbkBuyerSubmission.source_key)
            .where(JbkBuyerSubmission.state == "submitted",
                   JbkBuyerSubmission.permanent_style_id == JbkBuyerStyleLink.permanent_style_id))


def _factory_suppliers(db, rows):
    result, missing = {}, {}
    for style, node in rows:
        saved = (node.data or {}).get(FACTORY_SUPPLIER)
        if saved:
            if saved.get("name") == style.factory:
                result[style.permanent_style_id] = saved
        elif style.factory:
            missing[style.permanent_style_id] = style
    if missing:
        matches = {}
        for identity, number, supplier in db.execute(_original_suppliers().where(
                JbkBuyerStyleLink.permanent_style_id.in_(missing))):
            style = missing[identity]
            if style.style_no == number and style.factory == supplier.name:
                matches.setdefault(identity, set()).add((supplier.supplier_id, supplier.name, supplier.factory_code))
        # Never guess an ID from a name shared by multiple source suppliers.
        for identity, values in matches.items():
            if len(values) == 1:
                key, name, code = values.pop()
                result[identity] = {"id": key, "name": name, "factory_code": code}
    return result


def _payloads(db, rows, *, include_upload=False, include_collection=False):
    factories = _factory_suppliers(db, rows) if include_upload else {}
    images = repo.style_image_choices(db, [style.style_no for style, _ in rows])
    return [{
        "permanent_style_id": style.permanent_style_id,
        "style_no": None if repo.is_pending_style_no(style.style_no) else style.style_no,
        "image": images.get(style.style_no), "buyer_label": style.buyer,
        "brand_name": get_settings().brand_name,
        "factory": style.factory, "factory_no": style.factory_no, "current_node": style.current_node,
        "factory_supplier": factories.get(style.permanent_style_id),
        "can_edit_factory": include_upload and get_settings().jinbankuai_write_enabled and state.status in ("active", "passed"),
        "status": "completed" if state.status == "passed" else "pending",
        "revision": state.revision, "entered_at": state.entered_at, "completed_at": state.completed_at,
        "can_submit": state.status == "active" and get_settings().jinbankuai_write_enabled,
        "unavailable_reason": "资料收集已完成" if state.status == "passed" else (
            None if get_settings().jinbankuai_write_enabled else "此运行环境暂未开启办理"),
        "upload": _upload(style, state) if include_upload else None,
        "collection": collection_data(state.data) if include_collection else None,
    } for style, state in rows]


def list_items(db, *, status, page, page_size, style_no=None, permanent_style_id=None, factory=None, include_upload=False):
    stmt = _base()
    if style_no is not None:
        stmt = stmt.where(JbkStyle.style_no == style_no)
    if permanent_style_id is not None:
        stmt = stmt.where(JbkStyle.permanent_style_id == permanent_style_id)
    if factory and (keyword := factory.strip()):
        saved = JbkWorkflowNode.data[FACTORY_SUPPLIER]
        supplier_code = exists(_original_suppliers().where(
            JbkBuyerStyleLink.permanent_style_id == JbkStyle.permanent_style_id,
            JbkBuyerStyleLink.style_no == JbkStyle.style_no, JbkBuyerSubmissionSupplier.name == JbkStyle.factory,
            JbkBuyerSubmissionSupplier.factory_code.icontains(keyword, autoescape=True)))
        stmt = stmt.where(or_(JbkStyle.factory.icontains(keyword, autoescape=True),
                              JbkStyle.factory_no.icontains(keyword, autoescape=True),
                              and_(saved["name"].astext == JbkStyle.factory,
                                   saved["factory_code"].astext.icontains(keyword, autoescape=True)),
                              and_(saved["id"].astext.is_(None), supplier_code)))
    if status != "all":
        stmt = stmt.where(JbkWorkflowNode.status == ("passed" if status == "completed" else "active"))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.execute(stmt.order_by(
        (JbkWorkflowNode.status != "active").asc(), JbkWorkflowNode.entered_at.desc(), JbkStyle.id.desc(),
    ).offset((page - 1) * page_size).limit(page_size)).all()
    return {"items": _payloads(db, rows, include_upload=include_upload), "total": total,
            "page": page, "page_size": page_size}


def _load(db, identity, *, lock=False):
    try:
        canonical = str(UUID(identity))
    except (TypeError, ValueError, AttributeError) as exc:
        raise workflow.WorkflowConflict("必须使用当前款的永久 UUID") from exc
    if canonical != identity:
        raise workflow.WorkflowConflict("必须使用当前款的永久 UUID")
    stmt = _base().where(JbkStyle.permanent_style_id == identity)
    if lock:
        style_id = db.scalar(stmt.with_only_columns(JbkStyle.id).with_for_update(of=JbkStyle))
        if style_id is None:
            return None
        # A concurrent submission may have changed the joined node while we waited for the style lock.
        stmt = stmt.where(JbkStyle.id == style_id).execution_options(populate_existing=True)
    return db.execute(stmt).one_or_none()


def detail(db, identity, *, include_upload=False):
    row = _load(db, identity)
    if row is None:
        return None
    style, node = row
    result = _payloads(db, [row], include_upload=include_upload, include_collection=include_upload)[0]
    writable = include_upload and get_settings().jinbankuai_write_enabled
    result["can_correct"] = writable and node.status == "passed"
    result["can_edit_style_no"] = writable and _can_edit_style_no(db, style, node)
    return result


def corrections(db, identity, *, page, page_size):
    row = _load(db, identity)
    if row is None:
        return None
    query = select(JbkWorkflowEvent).where(JbkWorkflowEvent.style_id == row[0].id,
                                          JbkWorkflowEvent.event_type.in_((CORRECTED, FACTORY_CHANGED)))
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    history = db.scalars(query.order_by(JbkWorkflowEvent.id.desc()).offset((page - 1) * page_size).limit(page_size))
    items = []
    for event in history:
        change = event.payload["correction"]
        if event.event_type == FACTORY_CHANGED:
            items.append({"request_id": event.request_id, "occurred_at": event.occurred_at,
                          "actor": event.actor, "reason": change["reason"], "event_type": FACTORY_CHANGED,
                          "before": change["before"], "after": change["after"]})
            continue
        before = change["before"]
        before_receipt = before.get("collection_receipt") or {}
        after_receipt = event.payload.get("collection_receipt") or {}
        items.append({
            "request_id": event.request_id, "occurred_at": event.occurred_at, "actor": event.actor, "reason": change["reason"],
            "before": {"style_no": change["previous_style_no"], "collection": collection_data(before),
                       "upload": before.get(UPLOAD) or _file_details(before_receipt, style_code=before_receipt.get("style_no")),
                       "fields": before.get("fields")},
            "after": {"style_no": event.result["style_no"], "collection": collection_data(event.payload),
                      "upload": event.payload.get(UPLOAD) or _file_details(after_receipt, style_code=after_receipt.get("style_no"))},
        })
    return {"items": items, "total": total, "page": page, "page_size": page_size}


def _identified(row):
    if row is None:
        raise workflow.WorkflowConflict("未找到该永久 UUID 的资料收集记录，请从待办重新打开本款")
    return row


def _verify_revision(node, revision, *, correcting=None):
    status_matches = correcting is None or node.status == ("passed" if correcting else "active")
    if not status_matches or node.revision != revision:
        raise workflow.WorkflowConflict("资料收集状态或版本已变化，请刷新后核对")


def _can_edit_style_no(db, style, node):
    pending = repo.is_pending_style_no(style.style_no)
    if style.flow_status == "已完成" or (not pending and not (node.data or {}).get("materials_bound_style_no")):
        return False
    if workflow.passed(db, style, "建档") or workflow.passed(db, style, "采购"):
        return False
    return pending or not db.scalar(select(exists().where(func.upper(JbkPurchaseOrder.style_no) == style.style_no.upper())))


def _target_style_no(db, style, node, value):
    supplied = value.strip()
    proposed = supplied.upper()
    if proposed == style.style_no.upper() and not repo.is_pending_style_no(style.style_no):
        return style.style_no
    if not supplied.isascii() or not CODE.fullmatch(proposed) or repo.is_pending_style_no(proposed):
        raise workflow.WorkflowConflict("请填写正式货号，使用 1–32 位字母、数字或 ._-，并以字母或数字开头")
    if not _can_edit_style_no(db, style, node):
        raise workflow.WorkflowConflict("该款已有正式建档、采购或原始货号关联，请核对绑定后再修改货号")
    if feishu_materials._codes_in_use(db, style.id, {proposed}) or db.scalar(select(exists().where(
        func.upper(JbkBuyerStyleLink.style_no) == proposed,
        JbkBuyerStyleLink.permanent_style_id != style.permanent_style_id,
    ))):
        raise workflow.WorkflowConflict("该正式货号已归属其他商品，请核对货号")
    if not repo.is_pending_style_no(style.style_no):
        from jinbankuai.storage.archive_observation import read_archive_fact
        try:
            with db.begin_nested():
                original_exists = bool(read_archive_fact(db, style.style_no))
                target_exists = bool(read_archive_fact(db, proposed))
        except DBAPIError as exc:
            raise workflow.WorkflowConflict("暂时无法核对商品中台档案，不能更换货号，请稍后重试") from exc
        if original_exists or target_exists:
            raise workflow.WorkflowConflict("原货号或新货号已有商品中台档案，请先核对中台的货号绑定")
        if db.scalar(select(exists().where(func.upper(JbkPurchaseOrder.style_no) == proposed))):
            raise workflow.WorkflowConflict("新货号已有采购记录，请先核对采购单的货号绑定")
    return proposed


def _lock_submission(db, identity, style_no, *, codes=(), file_digest=None):
    numbers = {code.strip().upper() for code in (*codes, style_no or "") if code.strip()}
    keys = [f"feishu-materials:{SCHEMA}:{code}" for code in numbers]
    if file_digest:
        keys.append(f"manual-materials:{SCHEMA}:{file_digest}")
    for key in [*sorted(keys), f"{SCHEMA}:picking-style:{identity}"]:
        db.execute(text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": key})
    links = list(db.scalars(select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.permanent_style_id == identity)
                            .order_by(JbkBuyerStyleLink.id).with_for_update()))
    style, node = _identified(_load(db, identity, lock=True))
    return style, node, links


def _bind_style_no(db, style, links, number):
    old = style.style_no
    if any(link.style_no not in (None, old, number) for link in links):
        raise workflow.WorkflowConflict("买手来源和当前商品的货号关联不一致，请先核实")
    if old != number:
        style.style_no = number
        db.flush()
        repo.rename_style_no(db, old_no=old, new_no=number, preserve_binding_history=True)
    for link in links:
        link.style_no = number


def _verify_identity(db, style, parsed: ParsedWorkbook, *, target=None):
    if parsed.stated_uuid is not None and parsed.stated_uuid != style.permanent_style_id:
        raise workflow.WorkflowConflict("工作簿所列永久 UUID 与当前款不一致")
    if target is not None and parsed.style_code and parsed.style_code != target.upper():
        raise workflow.WorkflowConflict("工作簿的款号与填写的正式货号不一致，请核对同一款的编号")
    upload = JbkWorkflowNode.data[UPLOAD]
    receipt = JbkWorkflowNode.data["collection_receipt"]
    other = db.scalar(select(exists().where(
        JbkWorkflowNode.style_id != style.id, JbkWorkflowNode.node == NAME,
        or_(upload["sha256"].astext == parsed.sha256, receipt["sha256"].astext == parsed.sha256,
            JbkWorkflowNode.data["sha256"].astext == parsed.sha256),
    )))
    if other:
        raise workflow.WorkflowConflict("同一个工作簿已绑定其他永久 UUID，请核对本款资料")
    if parsed.codes and feishu_materials._codes_in_use(db, style.id, parsed.codes):
        raise workflow.WorkflowConflict("工作簿里的款号或货号已归属其他永久 UUID，请勿重复绑定")


def _matched_factory_no(style):
    return (style.factory_no or "").strip() or None


def _factory_check(style, original, *, correction=None):
    """A workbook edit can match the selected style, never change the style record."""
    expected = _matched_factory_no(style)
    candidate = original if correction is None else correction.strip()
    if correction is not None and expected is None:
        message = "本款没有可核对的工厂货号，请保留原表值"
    elif expected is not None and candidate is not None and candidate.casefold() != expected.casefold():
        message = "工厂货号与本款记录不一致。确认是同一款后，请在网页改为本款登记的工厂货号"
    else:
        return (expected if correction is not None else candidate), []
    return None, [{"row_number": 0, "field": "factory_no", "value": candidate or None,
                   "code": "mismatch", "message": message}]


def _preview_token(secret, issued_at, actor_id, style, revision, parsed):
    claims = json.dumps([
        "materials-workbook-preview", SCHEMA, issued_at, actor_id, style.permanent_style_id,
        style.style_no, style.factory_no, revision, parsed.sha256, parsed.filename,
    ], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return f"{issued_at}.{digest(secret.encode('utf-8'), claims, 'sha256').hex()}"


def _verify_preview(token, secret, actor_id, style, revision, parsed):
    issued_at = int(token.partition(".")[0])
    now = int(time())
    if issued_at > now or now - issued_at >= PREVIEW_TTL_SECONDS:
        raise workflow.WorkflowConflict("资料预览已过期，请重新预览")
    if not compare_digest(token, _preview_token(secret, issued_at, actor_id, style, revision, parsed)):
        raise workflow.WorkflowConflict("资料预览与当前款、文件或账号不一致，请重新预览")


def preview(db, identity, revision, raw, filename, *, actor_id, secret):
    style, node = _identified(_load(db, identity))
    _verify_revision(node, revision)
    parsed = parse_workbook(raw, filename)
    _verify_identity(db, style, parsed, target=None if _can_edit_style_no(db, style, node) else style.style_no)
    _, factory_issues = _factory_check(style, parsed.factory_no)
    dictionary = _read_dictionary(db)
    _, issues = fields.validated_rows(parsed.variants, dictionary, imported=True)
    return {**parsed.upload(), "permanent_style_id": identity, "revision": node.revision,
            "variants": parsed.variants, "warnings": parsed.warnings,
            "matched_factory_no": _matched_factory_no(style),
            "issues": factory_issues + issues, "dictionary_available": dictionary is not None,
            "preview_token": _preview_token(secret, int(time()), actor_id, style, revision, parsed)}


def _read_dictionary(db):
    try:
        return fields.attributes(db)
    except fields.DictionaryUnavailable:
        return None


def _clean_remark(remark):
    if remark is None:
        return ""
    if len(remark) > fields.MAX_REMARK or fields.CONTROL.search(remark):
        raise workflow.WorkflowConflict(f"备注最多 {fields.MAX_REMARK} 字，且不能含无效字符")
    return remark.strip()


def _digest(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def _input_rows(edits):
    # Routes reject unknown fields rather than letting an edit replace an original identity.
    return sorted([{
        "row_number": row["row_number"],
        **{field: ((value.strip() or None) if value is not None else None)
           for field, value in row.items() if field in fields.EDITABLE_FIELDS},
    } for row in edits], key=lambda row: row["row_number"])


def _manual_rows(style, variants):
    return [{**row, "sku": None, "factory": style.factory, "factory_no": style.factory_no} for row in variants]


def _validate_manual(db, style, node, variants, remark, *, style_no, reason, required):
    previous = node.data or {}
    original = collection_data(previous) if reason else None
    upload = ((previous.get(UPLOAD) or previous.get("collection_receipt"))
              if original and original["source"] == "workbook" and original["variants"] else None)
    issues = []
    if upload:
        original_number = upload.get("style_code") or upload.get("style_no")
        if original_number and original_number.upper() != style_no.upper():
            raise workflow.WorkflowConflict("原 Excel 仍使用旧货号，请上传货号已更正的工作簿")
        before = {row["row_number"]: row for row in original["variants"]}
        if set(before) != {row["row_number"] for row in variants}:
            raise workflow.WorkflowConflict("请按原 Excel 行号修改已收集资料。调整颜色行时请重新导入 Excel")
        entries = [{**before[row["row_number"]], **row} for row in variants]
        for row in entries:
            for field in fields.MATERIAL_FIELDS:
                if before[row["row_number"]].get(field) and not row.get(field):
                    issues.append({"row_number": row["row_number"], "field": field, "value": None,
                                   "code": "required", "message": "原资料已填写此材质，请改选符合实际的值"})
    else:
        entries = _manual_rows(style, variants)
    dictionary = fields.attributes(db) if required else _read_dictionary(db)
    final, field_issues = fields.validated_rows(entries, dictionary, imported=bool(upload))
    issues.extend(field_issues)
    value = {"source": "workbook" if upload else "manual", "permanent_style_id": style.permanent_style_id,
             "revision": node.revision,
             "style_no": style_no, "correction_reason": reason, "remark": remark, "variants": final}
    return value, upload, issues, dictionary is not None, _digest(value) if not issues and dictionary is not None else None


def validate(db, identity, revision, variants, remark, *, source, style_no, factory_no=None, correction_reason=None):
    style, node = _identified(_load(db, identity))
    reason = _correction_reason(correction_reason)
    _verify_revision(node, revision, correcting=bool(reason))
    number = _target_style_no(db, style, node, style_no)
    clean_remarks = _clean_remark(remark)
    variants = _input_rows(variants)
    if source == "manual":
        if factory_no is not None:
            raise workflow.WorkflowConflict("仅导入 Excel 时可核对修正工厂货号")
        checked, _, issues, available, checksum = _validate_manual(
            db, style, node, variants, clean_remarks, style_no=number, reason=reason, required=False,
        )
        collection_source = checked["source"]
    else:
        # This check only verifies the edited form. Submit also reopens the original
        # workbook and binds its bytes, original identities and the preview token.
        _, factory_issues = _factory_check(style, None, correction=factory_no)
        dictionary = _read_dictionary(db)
        _, issues = fields.validated_rows(variants, dictionary, imported=True)
        issues = factory_issues + issues
        available, checksum = dictionary is not None, None
        collection_source = "workbook"
    return {"issues": issues, "dictionary_available": available, "can_submit": available and not issues, "sha256": checksum,
            "style_no": number, "collection_source": collection_source}


def _correction_reason(value):
    if value is None:
        return None
    reason = _clean_remark(value)
    if not reason:
        raise workflow.WorkflowConflict("请填写更正原因")
    return reason


def _blob_path(digest):
    if not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
        raise ValueError("资料文件校验值无效")
    return CACHE / f"{digest}.xlsx"


def _retain(raw, digest):
    path = _blob_path(digest)
    if path.is_file() and sha256(path.read_bytes()).hexdigest() == digest:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = None
    try:
        with NamedTemporaryFile(dir=path.parent, delete=False) as handle:
            temp = Path(handle.name)
            handle.write(raw)
        temp.replace(path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def workbook(db, identity):
    row = _load(db, identity)
    if row is None or row[1].status != "passed":
        return None
    saved = row[1].data or {}
    try:
        if upload := saved.get(UPLOAD):
            raw = _blob_path(upload["sha256"]).read_bytes()
        elif upload := saved.get("collection_receipt"):
            raw = feishu_materials._read_blob(upload["sha256"])
        else:
            return None
    except (ValueError, KeyError, OSError):
        return None
    return (raw, upload["filename"]) if sha256(raw).hexdigest() == upload["sha256"] else None


def change_factory(db, identity, *, actor, request_id, expected_actor_open_id, expected_revision,
                   expected_factory, expected_supplier_id, supplier_id, supplier_name, factory_code, reason):
    if not get_settings().jinbankuai_write_enabled or not actor.get("id") or actor["id"] != expected_actor_open_id:
        raise workflow.WorkflowConflict("账号或办理权限已变化，请重新登录后核对")
    reason = _correction_reason(reason)
    if not reason:
        raise workflow.WorkflowConflict("请填写工厂变更原因")
    style, node, _ = _lock_submission(db, identity, None)
    proposed = {"id": supplier_id, "name": supplier_name, "factory_code": factory_code}
    fingerprint = _digest([FACTORY_CHANGED, identity, actor["id"], expected_revision, expected_factory,
                           expected_supplier_id, proposed, reason])
    db.execute(text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": "workflow:" + request_id})
    previous = db.scalar(select(JbkWorkflowEvent).where(JbkWorkflowEvent.request_id == request_id))
    if previous is not None:
        if (previous.style_id != style.id or previous.event_type != FACTORY_CHANGED
                or previous.fingerprint != fingerprint or previous.actor.get("id") != actor["id"]):
            raise workflow.WorkflowConflict("原请求已用于不同款、工厂、原因、账号或版本")
        return {**previous.result, "replayed": True}
    _verify_revision(node, expected_revision)
    old = _factory_suppliers(db, [(style, node)]).get(identity) or {}
    if style.factory != expected_factory or old.get("id") != expected_supplier_id:
        raise workflow.WorkflowConflict("当前工厂已变化，请刷新后核对")
    try:
        supplier = suppliers.get(db, supplier_id)
    except DBAPIError as exc:
        raise workflow.WorkflowConflict("暂无法核对中台供应商，未更换工厂，请稍后重试") from exc
    if not supplier or supplier != proposed or len(supplier["name"]) > 128:
        raise workflow.WorkflowConflict("工厂已失效、信息已变化或名称过长，请重新选择")
    if supplier == old or (not old and supplier["name"] == style.factory):
        raise workflow.WorkflowConflict("工厂没有变化，请选择新工厂")
    now = datetime.now(timezone.utc)
    number = None if repo.is_pending_style_no(style.style_no) else style.style_no
    before = {"style_no": number, "fields": {"factory": style.factory, "factory_code": old.get("factory_code"),
                                              "supplier_id": old.get("id")}}
    after = {"style_no": number, "fields": {"factory": supplier["name"], "factory_code": supplier["factory_code"],
                                             "supplier_id": supplier["id"]}}
    # This is an independent edit. Preserve the submitted document, node owner, completion and approval facts.
    style.factory = supplier["name"]
    style.local_updated_at = now
    node.data = {**(node.data or {}), FACTORY_SUPPLIER: supplier}
    node.revision += 1
    # 只使旧的待审表单失效，不重开或修改已审批结论。
    if node.status == "passed":
        review = workflow.node(db, style.id, workflow.ORDER_APPROVAL)
        if review and review.status == "active":
            review.revision += 1
    result = {"request_id": request_id, "permanent_style_id": identity, "event_type": FACTORY_CHANGED,
              "node": NAME, "status": node.status, "revision": node.revision, "previous_factory": expected_factory,
              "supplier": supplier, "occurred_at": now.isoformat().replace("+00:00", "Z"), "replayed": False}
    db.add(JbkWorkflowEvent(style_id=style.id, request_id=request_id, fingerprint=fingerprint, node=NAME,
                            event_type=FACTORY_CHANGED, revision=node.revision, occurred_at=now, actor=actor,
                            payload={"correction": {"reason": reason, "before": before, "after": after}}, result=result))
    db.flush()
    return result


def _recorded_result(event, style_no):
    submitted = event.payload.get(COLLECTION) or event.payload[UPLOAD]
    return {**event.result, "style_no": submitted.get("style_no") or style_no,
            "sha256": submitted["sha256"], "replayed": True}


def request_result(db, request_id, *, actor_id):
    event = db.scalar(select(JbkWorkflowEvent).where(JbkWorkflowEvent.request_id == request_id))
    if event is None or (event.actor or {}).get("id") != actor_id:
        return {"request_id": request_id, "state": "unknown", "result": None, "retry_allowed": False,
                "message": "暂未查到本次资料收集提交。保留原请求 ID 继续核对，不自动重发"}
    if event.event_type == FACTORY_CHANGED:
        return {"request_id": request_id, "state": "recorded", "retry_allowed": False,
                "result": {**event.result, "replayed": True}, "message": "已查到本次工厂变更"}
    if event.event_type not in (EVENT, CORRECTED) or not any((event.payload or {}).get(key) for key in (COLLECTION, UPLOAD)):
        raise workflow.WorkflowConflict("该请求 ID 属于其他办理入口")
    style = db.get(JbkStyle, event.style_id)
    return {"request_id": request_id, "state": "recorded", "retry_allowed": False,
            "result": _recorded_result(event, style.style_no if style else event.result.get("style_no")),
            "message": "已查到本次资料收集提交"}


def _record(db, style, node, links, request_id, actor, evidence, submitted, upload=None, *, factory_no=None, reason=None):
    fields_summary = fields.summarize_rows(submitted["variants"], factory_no or (
        submitted["variants"][0].get("factory_no") if upload else None
    ) or style.factory_no)
    old_number = style.style_no
    number = submitted["style_no"]
    previous = node.data or {}
    payload = {"permanent_style_id": style.permanent_style_id, "evidence": evidence,
               "fields": fields_summary, COLLECTION: submitted,
               "materials_bound_style_no": repo.is_pending_style_no(old_number) or bool(previous.get("materials_bound_style_no"))}
    if previous.get(FACTORY_SUPPLIER):
        # A later workbook/correction may contain a historical factory. Keep the separately verified supplier.
        payload[FACTORY_SUPPLIER] = previous[FACTORY_SUPPLIER]
        fields_summary["factory"] = style.factory
    if upload is not None:
        if "message_id" in upload:
            payload["collection_receipt"] = upload
            payload["materials_receipt_edited"] = True
        else:
            payload[UPLOAD] = upload
    if reason:
        old_submission = collection_data(previous)
        if (old_number == number and old_submission
                and old_submission["source"] == submitted["source"]
                and old_submission["variants"] == submitted["variants"]
                and (old_submission["remark"] or "") == submitted["remark"]
                and (previous.get(UPLOAD) or previous.get("collection_receipt") or {}).get("sha256") == (upload or {}).get("sha256")):
            raise workflow.WorkflowConflict("资料没有变化，请核对要更正的内容")
        payload["correction"] = {"reason": reason, "previous_style_no": None if repo.is_pending_style_no(old_number) else old_number,
                                 "before": {key: previous[key] for key in (
                                     COLLECTION, UPLOAD, "fields", "collection_receipt", "sha256", "filename",
                                 ) if key in previous}}
    _bind_style_no(db, style, links, number)
    result = workflow.apply_event(db, style_no=style.permanent_style_id, request_id=request_id,
                                  expected_revision=node.revision, event_type=CORRECTED if reason else EVENT,
                                  payload=payload, actor=actor)
    return {**result, "sha256": submitted["sha256"]}


def _same_request(previous, style, revision, actor, reason):
    return (previous.style_id == style.id and previous.event_type == (CORRECTED if reason else EVENT)
            and (previous.actor or {}).get("id") == actor["id"] and previous.revision == revision + 1)


def _workbook_rows(parsed, edits):
    edited = {}
    for row in edits:
        index = row["row_number"]
        if index in edited:
            raise workflow.WorkflowConflict(f"Excel 第 {index} 行重复修订")
        edited[index] = row
    if edited.keys() - {row["row_number"] for row in parsed.variants}:
        raise workflow.WorkflowConflict("不能添加或移动 Excel 原资料行；请核对工作簿后重新预览")
    combined, issues = [], []
    for row in parsed.variants:
        record = {**row, **edited.get(row["row_number"], {})}
        for field in fields.MATERIAL_FIELDS:
            if row.get(field) and not record.get(field):
                issues.append({"row_number": row["row_number"], "field": field, "value": None,
                               "code": "required", "message": "原表已填写此材质，请改选字典中符合实际的值"})
        combined.append(record)
    return combined, issues


def submit(db, identity, revision, request_id, preview_digest, preview_token, raw, filename, *, actor, secret,
           style_no, edits=(), remark=None, factory_no=None, correction_reason=None):
    remark = _clean_remark(remark)
    edits = _input_rows(edits)
    factory_no = factory_no.strip() if factory_no is not None else None
    reason = _correction_reason(correction_reason)
    input_hash = _digest([edits, remark, factory_no, style_no.strip().upper(), reason])
    if sha256(raw).hexdigest() != preview_digest:
        raise workflow.WorkflowConflict("提交的文件与刚才预览的不同，请重新预览")
    parsed = parse_workbook(raw, filename)
    style, node, links = _lock_submission(db, identity, style_no, codes=parsed.codes, file_digest=parsed.sha256)
    previous = db.scalar(select(JbkWorkflowEvent).where(JbkWorkflowEvent.request_id == request_id))
    if previous is not None:
        existing = (previous.payload or {}).get(UPLOAD) or {}
        submitted = (previous.payload or {}).get(COLLECTION) or {}
        if (not _same_request(previous, style, revision, actor, reason) or existing.get("sha256") != preview_digest
                or existing.get("filename") != parsed.filename or submitted.get("input_hash") != input_hash):
            raise workflow.WorkflowConflict("原请求已用于不同款、文件、修订内容、备注、办理账号或版本")
        return _recorded_result(previous, style.style_no)
    _verify_revision(node, revision, correcting=bool(reason))
    number = _target_style_no(db, style, node, style_no)
    _verify_identity(db, style, parsed, target=number)
    _verify_preview(preview_token, secret, actor["id"], style, revision, parsed)
    final_factory_no, factory_issues = _factory_check(style, parsed.factory_no, correction=factory_no)
    if factory_issues:
        raise fields.MaterialIssue(factory_issues)
    combined, import_issues = _workbook_rows(parsed, edits)
    if factory_no is not None:
        for row in combined:
            row["factory_no"] = final_factory_no
    final, issues = fields.validated_rows(combined, fields.attributes(db), imported=True)
    if import_issues or issues:
        raise fields.MaterialIssue(import_issues + issues)
    upload = {**parsed.upload(), "item_codes": sorted(parsed.codes)}
    submitted = {"source": "workbook", "sha256": parsed.sha256, "input_hash": input_hash,
                 "style_no": number, "remark": remark, "variants": final}
    result = _record(db, style, node, links, request_id, actor, "在资料收集页核对并提交本款 Excel",
                     submitted, upload, factory_no=final_factory_no, reason=reason)
    _retain(raw, parsed.sha256)
    return result


def submit_manual(db, identity, revision, request_id, preview_digest, variants, remark, *, actor,
                  style_no, correction_reason=None):
    remark = _clean_remark(remark)
    variants = _input_rows(variants)
    reason = _correction_reason(correction_reason)
    input_hash = _digest([variants, remark, style_no.strip().upper(), reason])
    style, node, links = _lock_submission(db, identity, style_no)
    previous = db.scalar(select(JbkWorkflowEvent).where(JbkWorkflowEvent.request_id == request_id))
    if previous is not None:
        submitted = (previous.payload or {}).get(COLLECTION) or {}
        if (not _same_request(previous, style, revision, actor, reason)
                or submitted.get("sha256") != preview_digest or submitted.get("input_hash") != input_hash):
            raise workflow.WorkflowConflict("原请求已用于不同款、表单、办理账号或版本")
        return _recorded_result(previous, style.style_no)
    _verify_revision(node, revision, correcting=bool(reason))
    number = _target_style_no(db, style, node, style_no)
    checked, upload, issues, _, checksum = _validate_manual(
        db, style, node, variants, remark, style_no=number, reason=reason, required=True,
    )
    if issues:
        raise fields.MaterialIssue(issues)
    if checksum != preview_digest:
        raise workflow.WorkflowConflict("所填资料与刚才校验的内容不一致，请重新校验")
    submitted = {"source": checked["source"], "sha256": checksum, "input_hash": input_hash,
                 "style_no": number, "remark": remark, "variants": checked["variants"]}
    evidence = "在资料收集页核对并更正本款资料" if reason else "在资料收集页核对并手工填写本款资料"
    return _record(db, style, node, links, request_id, actor, evidence, submitted, upload, reason=reason)
