"""Group attachment receipt and product archive prefill are separate facts."""

from datetime import datetime, timedelta, timezone
from hashlib import sha256
from math import ceil
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit
import logging
import re

import httpx
from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.orm import aliased

from jinbankuai.config import get_settings
from jinbankuai.storage import catalog_generator as generator, feishu_materials_source as feishu
from jinbankuai.storage import feishu_materials_inbox as inbox
from jinbankuai.storage import materials_fields
from jinbankuai.storage import meeting_workflow as workflow
from jinbankuai.storage.db import get_session_factory
from jinbankuai.storage.models import JbkStyle, JbkWorkflowNode, SCHEMA

logger = logging.getLogger("jbk.sync")
ACTOR = {"id": "system:feishu_materials", "name": "系统接收飞书群资料"}
CACHE = get_settings().incoming_dir / "feishu_materials" / SCHEMA
_HASH = re.compile(r"[0-9a-f]{64}")
_NUMBER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}")
_UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
_DRAFT = "catalog_draft"
_RECEIPT = "collection_receipt"
_MAX_VARIANTS = 250
_REQUIRED_PREFILL = ("品名", "供应商名", "颜色", "颜色代码", "工厂货号", "鞋面材质", "工厂出货价", "成本价")


def group_url(settings=None):
    """链接仅给员工浏览；服务端取数只用明确配置的群 ID。"""
    url = (settings or get_settings()).jinbankuai_materials_feishu_group_url.strip()
    if not url or re.search(r"[\x00-\x20\x7f\\]", url):
        return None
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
        if (parts.scheme == "https" and parts.username is None and parts.password is None
                and parts.port in (None, 443)
                and (host == "feishu.cn" or host.endswith(".feishu.cn"))):
            return url
    except ValueError:
        pass
    return None


def _blob_path(digest):
    if not _HASH.fullmatch(digest):
        raise ValueError("资料文件校验值无效")
    return CACHE / f"{digest}.xlsx"


def _write_blob(content):
    digest = sha256(content).hexdigest()
    path = _blob_path(digest)
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(content)
            temporary.replace(path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    return digest


def _read_blob(digest):
    raw = _blob_path(digest).read_bytes()
    if sha256(raw).hexdigest() != digest:
        raise ValueError("缓存的资料文件校验失败")
    return raw


def _valid_number(number):
    return (isinstance(number, str) and _NUMBER.fullmatch(number) is not None
            and not number.upper().startswith("PENDING-"))


def _normalize_uuid(value):
    if not isinstance(value, str):
        return None
    value = value.strip().lower()
    return value if _UUID.fullmatch(value) else None


def _source_codes(source):
    """Index exact style and variant ownership before accepting any group."""
    groups = {}
    claimed_codes = set()
    claimed_ids = set()
    for number, records in source.records_by_style.items():
        codes = {number, *(row["full_code"] for row in records)}
        if codes & claimed_codes:
            raise generator.CatalogGeneratorError("资料表中同一个货号归属多个款")
        claimed_codes.update(codes)
        identity = _normalize_uuid(source.permanent_style_ids.get(number))
        if identity:
            if identity in claimed_ids:
                raise generator.CatalogGeneratorError("资料表中同一个永久身份对应多个款号")
            claimed_ids.add(identity)
        if records and all(_valid_number(code) for code in codes):
            groups[number] = codes
    return groups, claimed_ids


def _candidates(db, source):
    groups, explicit_ids = _source_codes(source)
    if not groups:
        return
    covered_codes = set().union(*groups.values())
    result = db.scalars(select(JbkStyle).where(or_(
        JbkStyle.style_no.in_(covered_codes),
        func.lower(JbkStyle.permanent_style_id).in_(explicit_ids),
    ))).all()
    by_no = {style.style_no: style for style in result}
    by_id = {}
    for style in result:
        identity = _normalize_uuid(style.permanent_style_id)
        if identity:
            by_id[identity] = style if identity not in by_id else None
    brand = get_settings().brand_code
    for number, codes in groups.items():
        supplied_id = source.permanent_style_ids.get(number)
        explicit = _normalize_uuid(supplied_id)
        if supplied_id is not None and not explicit:
            continue
        style = by_id.get(explicit) if explicit else by_no.get(number)
        if (style is None or not _normalize_uuid(style.permanent_style_id) or style.brand_code != brand
                or style.workflow_version != workflow.VERSION or style.flow_status in ("已完成", "已取消")):
            continue
        # 只按整款号找已经编号的款；PENDING 款须提供明确 UUID。
        if style.style_no != number and not style.style_no.startswith("PENDING-"):
            continue
        if any(code in by_no and by_no[code].id != style.id for code in codes):
            continue
        yield number, style.permanent_style_id, codes


def _codes_in_use(db, style_id, codes):
    receipt = JbkWorkflowNode.data[_RECEIPT]
    manual = JbkWorkflowNode.data["manual_upload"]
    if not codes:
        return False
    exact_codes = sorted({code.upper() for code in codes})
    official = select(JbkStyle.id).where(JbkStyle.id != style_id, func.upper(JbkStyle.style_no).in_(exact_codes)).exists()
    previous = select(JbkWorkflowNode.id).where(
        JbkWorkflowNode.node == "资料收集",
        JbkWorkflowNode.style_id != style_id,
        or_(func.upper(receipt["style_no"].astext).in_(exact_codes),
            receipt["item_codes"].has_any(array(sorted(set(codes) | set(exact_codes)))),
            manual["style_code"].astext.in_(exact_codes), manual["item_codes"].has_any(array(exact_codes))),
    ).exists()
    return db.scalar(select(or_(official, previous)))


def _lock_style(db, permanent_id):
    """Use permanent identity directly (get_style also accepts a product number)."""
    identity = _normalize_uuid(permanent_id)
    if not identity:
        return None
    rows = db.scalars(select(JbkStyle).where(
        func.lower(JbkStyle.permanent_style_id) == identity,
    ).with_for_update().execution_options(populate_existing=True)).all()
    if (len(rows) != 1 or rows[0].permanent_style_id != permanent_id
            or rows[0].brand_code != get_settings().brand_code
            or rows[0].flow_status in ("已完成", "已取消") or rows[0].workflow_version != workflow.VERSION):
        return None
    return rows[0]


def _receive(db, style_no, permanent_id, attachment, raw, records, codes, *, original_message_id):
    from jinbankuai.storage import materials_collection as materials

    style, node, links = materials._lock_submission(db, permanent_id, style_no, codes=codes)
    pending = style.style_no.startswith("PENDING-")
    if style.flow_status == "已完成" or (not pending and style.style_no != style_no):
        return False
    if _codes_in_use(db, style.id, codes):
        return False
    number = materials._target_style_no(db, style, node, style_no)
    when = datetime.fromtimestamp(attachment.created_at_ms / 1000, tz=timezone.utc)
    if node.status != "active" or when < node.entered_at:
        return False
    if len(records) > _MAX_VARIANTS:
        raise workflow.WorkflowConflict("单款色号超过 250 行，请在资料收集页核对后提交")
    names = {**{field: field for field in materials_fields.MATERIAL_FIELDS}, "outsole_material": "sole_material",
             "sku": "full_code", "factory_no": "factory_item_code", "color_name": "source_color_name",
             "color_code": "color_code", "product_name": "product_name", "cost": "cost", "heel_height": "heel_height",
             "shaft_height": "boot_height", "shaft_circumference": "boot_circumference", "inner_height_note": "inner_height",
             "size_range": "size_range", "shoe_box_spec": "shoe_box_spec", "toe_style": "shoe_tip_style",
             "closure_method": "closure_method", "shoe_upper": "shoe_upper"}
    material_rows = [{"row_number": record["row_number"], "factory": style.factory, **{
        key: str(record[source]) if record.get(source) is not None else None for key, source in names.items()
    }} for record in records]
    factory_numbers = {row["factory_no"] for row in material_rows if row.get("factory_no")}
    if any(materials._factory_check(style, factory)[1] for factory in factory_numbers):
        raise workflow.WorkflowConflict("飞书资料的工厂货号与本款不一致，请在资料收集页核对")
    try:
        final, issues = materials_fields.validated_rows(
            material_rows, materials_fields.attributes(db), imported=True)
    except materials_fields.DictionaryUnavailable as exc:
        raise workflow.WorkflowConflict(str(exc)) from exc
    if not final or issues:
        raise workflow.WorkflowConflict("飞书资料需要在站内核对并修正材质后再提交")
    evidence = "从指定飞书群收到本款同名返还表" if original_message_id else "从指定飞书群收到本款资料表"
    digest = _write_blob(raw)
    receipt = {
        "group_id": attachment.chat_id, "message_id": attachment.message_id,
        "filename": attachment.filename, "sha256": digest, "style_no": style_no, "item_codes": sorted(codes),
        "factory_no": next(iter(factory_numbers)) if len(factory_numbers) == 1 else None, "variant_count": len(final),
        "attachment_received_at": when.isoformat().replace("+00:00", "Z"),
    }
    if original_message_id:
        receipt["original_message_id"] = original_message_id
    summary = {}
    for key, field_label in materials_fields.MATERIAL_FIELDS.items():
        label = field_label.removesuffix("材质")
        terms = list(dict.fromkeys(row[key] for row in final if row.get(key)))
        if terms:
            summary[label] = "、".join(terms)[:256]
    fields = materials_fields.summarize_rows(final, receipt["factory_no"] or style.factory_no)
    if summary:
        fields["material"] = "，".join(f"{label}{value}" for label, value in summary.items())[:256]
    request_id = "fsm:" + sha256(f"{attachment.chat_id}:{attachment.message_id}:{permanent_id}".encode()).hexdigest()[:56]
    materials._bind_style_no(db, style, links, number)
    workflow.apply_event(db, style_no=permanent_id, request_id=request_id, expected_revision=node.revision,
                         event_type="materials_from_feishu", actor=ACTOR, occurred_at=when,
                         payload={"permanent_style_id": permanent_id, "evidence": evidence,
                                  "fields": fields, _RECEIPT: receipt, "materials_bound_style_no": pending,
                                  materials.COLLECTION: {"source": "workbook", "sha256": digest, "remark": None,
                                                         "style_no": number, "variants": final}})
    return True


def receive_workbook(db, attachment, raw, source, *, original_message_id=None):
    """Commit each matched style separately so unrelated rows and failed conversion cannot block it."""
    received = 0
    for number, permanent_id, codes in list(_candidates(db, source)):
        try:
            if _receive(db, number, permanent_id, attachment, raw, source.records_by_style[number], codes,
                        original_message_id=original_message_id):
                db.commit()
                received += 1
            else:
                db.rollback()
        except workflow.WorkflowConflict as exc:
            db.rollback()
            logger.warning("飞书资料未推进 %s：%s", attachment.message_id, exc)
    return received


def _save_draft(db, permanent_id, receipt, conversion):
    style = _lock_style(db, permanent_id)
    if not style:
        return False
    number = receipt["style_no"]
    if style.style_no.upper() != number.upper() and not style.style_no.startswith("PENDING-"):
        return False
    materials = workflow.node(db, style.id, "资料收集")
    if materials is None or materials.status != "passed" or (materials.data or {}).get(_RECEIPT) != receipt:
        return False
    if materials.data.get("materials_receipt_edited"):
        return False
    archive = workflow.node(db, style.id, "建档")
    if (archive is not None and archive.status == "passed") or (materials.data or {}).get(_DRAFT):
        return False
    rows = list(conversion.rows_by_style[number])
    if not rows or len(rows) > _MAX_VARIANTS:
        raise generator.CatalogGeneratorError("单款色号超过 250 行或没有可建档的货号")
    actual_codes = {row.get("货号") for row in rows}
    expected_codes = set(receipt["item_codes"])
    if (len(rows) != len(actual_codes) or not all(_valid_number(code) for code in actual_codes)
            or actual_codes | {number} != expected_codes):
        raise generator.CatalogGeneratorError("建档预填货号与已核对的飞书资料不一致")
    if _codes_in_use(db, style.id, expected_codes):
        return False
    draft = {
        "status": "ready", "style_no": number if style.style_no.startswith("PENDING-") else style.style_no,
        "permanent_style_id": permanent_id,
        "rows": rows, "template": "qdb_20261115", "generator_mode": conversion.mode,
        "source": receipt, "workbook_sha256": _write_blob(conversion.workbook),
        "missing_columns": sorted({key for row in rows for key in _REQUIRED_PREFILL
                                   if row.get(key) is None or str(row[key]).strip() in ("", "未匹配")}),
    }
    # Save the prefill on the received material without activating or passing the archive stage.
    materials.data = {**materials.data, _DRAFT: draft}
    return True


def generate_pending_drafts(db, *, generator_dir):
    """Retry generation from the stored return even after its message leaves the poll window."""
    archive = aliased(JbkWorkflowNode)
    rows = db.execute(select(JbkStyle.permanent_style_id, JbkWorkflowNode.data[_RECEIPT]).join(
        JbkStyle, JbkStyle.id == JbkWorkflowNode.style_id,
    ).outerjoin(archive, and_(archive.style_id == JbkStyle.id, archive.node == "建档")).where(
        JbkWorkflowNode.node == "资料收集", JbkWorkflowNode.status == "passed",
        JbkWorkflowNode.data.has_key(_RECEIPT), ~JbkWorkflowNode.data.has_key(_DRAFT),
        ~JbkWorkflowNode.data.has_key("materials_receipt_edited"),
        JbkStyle.brand_code == get_settings().brand_code, JbkStyle.workflow_version == workflow.VERSION,
        or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status.not_in(("已完成", "已取消"))),
        or_(archive.id.is_(None), archive.status != "passed"),
    ).order_by(JbkWorkflowNode.id).limit(100)).all()
    db.rollback()
    count = errors = 0
    for permanent_id, receipt in rows:
        try:
            raw = _read_blob(receipt["sha256"])
            parsed = generator.read_catalog_workbook(raw, receipt["filename"], generator_dir=generator_dir)
            groups, _ = _source_codes(parsed)
            number = receipt["style_no"]
            supplied_id = parsed.permanent_style_ids.get(number)
            if (groups.get(number) != set(receipt["item_codes"])
                    or (supplied_id is not None and _normalize_uuid(supplied_id) != _normalize_uuid(permanent_id))):
                raise generator.CatalogGeneratorError("重试读取的款号与资料收集记录不一致")
            conversion = generator.render_catalog_workbook(parsed, receipt["style_no"])
            if _save_draft(db, permanent_id, receipt, conversion):
                db.commit()
                count += 1
            else:
                db.rollback()
        except (generator.CatalogGeneratorError, generator.CatalogGeneratorConfigurationError,
                ValueError, OSError, KeyError) as exc:
            db.rollback()
            errors += 1
            logger.warning("飞书资料已经收到，建档生成待重试 %s：%s", receipt["message_id"], type(exc).__name__)
    return count, errors


def _factory_conflict(assigned, draft):
    if not assigned:
        return False
    rows = draft.get("rows") or []
    return not rows or any(str(row.get("供应商名") or "").strip() != assigned["name"] for row in rows)


def get_draft(db, style_no):
    """Read one exact proposed number, including a pending style's original UUID."""
    if not _valid_number(style_no):
        return None
    archive = aliased(JbkWorkflowNode)
    draft = JbkWorkflowNode.data[_DRAFT]
    result = db.execute(select(JbkStyle.id, archive.status, draft,
                               JbkWorkflowNode.data["factory_supplier"]).join(
        JbkStyle, JbkStyle.id == JbkWorkflowNode.style_id,
    ).outerjoin(archive, and_(archive.style_id == JbkStyle.id, archive.node == "建档")).where(
        JbkWorkflowNode.node == "资料收集", JbkWorkflowNode.status == "passed",
        draft["style_no"].astext == style_no, draft["permanent_style_id"].astext == JbkStyle.permanent_style_id,
        JbkStyle.brand_code == get_settings().brand_code, JbkStyle.workflow_version == workflow.VERSION,
        or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status != "已取消"),
        or_(JbkStyle.style_no == style_no, JbkStyle.style_no.startswith("PENDING-")),
    ).limit(2)).all()
    if len(result) != 1:
        return None
    style_id, status, found, assigned = result[0]
    if _codes_in_use(db, style_id, found["source"]["item_codes"]):
        return None
    # 原文件保留为历史，不能把换厂前的导入表作为新工厂的建档资料继续下发。
    if _factory_conflict(assigned, found):
        return {"factory_conflict": True}
    return {**found, "status": "completed" if status == "passed" else found["status"]}


def read_workbook(draft):
    return _read_blob(draft["workbook_sha256"])


def run():
    settings = get_settings()
    chat_id = settings.jinbankuai_materials_feishu_chat_id.strip()
    if not settings.jinbankuai_write_enabled or not chat_id or not group_url(settings):
        return "未启用（飞书群未配置或系统只读）"
    if not feishu.is_chat_id(chat_id):
        raise ValueError("资料收集须配置有效的飞书 oc_ 群 ID")
    try:
        start = datetime.fromisoformat(settings.jinbankuai_materials_feishu_since.strip().replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("资料收集需要明确配置启用时间，例如 2026-11-25T09:00:00+08:00") from None
    if start.utcoffset() is None or start.timestamp() <= 0:
        raise ValueError("资料收集启用时间必须带时区")
    generator_dir = settings.jinbankuai_catalog_generator_dir.strip()
    if not generator_dir:
        raise ValueError("未配置商品档案导入生成器目录")
    now = datetime.now(timezone.utc)
    minimum = max(start, now - timedelta(days=3))
    cutoff, end = int(minimum.timestamp()), int(now.timestamp())
    since_ms = ceil(start.timestamp() * 1000)
    with get_session_factory()() as db:
        drafts, errors = generate_pending_drafts(db, generator_dir=generator_dir)
        received = rejected = 0
        if cutoff < end:
            with httpx.Client(trust_env=False) as client:
                token = feishu.get_tenant_token(client, app_id=settings.jbk_feishu_app_id,
                                               app_secret=settings.jbk_feishu_app_secret)
                with inbox.open_inbox(CACHE / "attachment-index.sqlite3") as index:
                    first_seen = inbox.scan_start(index, chat_id, since_ms, cutoff)
                    attachments = feishu.list_workbook_attachments(
                        client, token=token, chat_id=chat_id, start_time=first_seen, end_time=end,
                    )
                    returned = inbox.record_posts(
                        index, chat_id, since_ms, attachments, scanned_until=end,
                        eligible_since_ms=ceil(minimum.timestamp() * 1000),
                    )
                for original, attachment in returned:
                    try:
                        raw = feishu.download_workbook(client, token=token, attachment=attachment)
                        source = generator.read_catalog_workbook(raw, attachment.filename, generator_dir=generator_dir)
                        received += receive_workbook(
                            db, attachment, raw, source, original_message_id=original.message_id,
                        )
                    except (generator.CatalogGeneratorError, feishu.FeishuAttachmentError) as exc:
                        db.rollback()
                        rejected += 1
                        logger.warning("跳过无效飞书附件 %s：%s", attachment.message_id, type(exc).__name__)
            new_drafts, new_errors = generate_pending_drafts(db, generator_dir=generator_dir) if received else (0, 0)
            drafts += new_drafts
            errors += new_errors
    return f"自动通过 {received} 款，生成建档草稿 {drafts} 款；待重试 {errors}，跳过附件 {rejected}"
