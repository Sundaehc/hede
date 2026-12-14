"""按资料收集真实通过事实入列；按永久身份分页，不按来源或旧节点推断。"""
from collections import defaultdict

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import aliased

from jinbankuai.config import get_settings
from jinbankuai.domain.flow import ORDER_APPROVAL
from jinbankuai.storage import meeting_workflow as workflow
from jinbankuai.storage.models import (
    JbkBuyerSource, JbkBuyerStyleLink, JbkBuyerSubmission,
    JbkStyle, JbkTask, JbkWorkflowEvent, JbkWorkflowNode,
)


MATERIALS = aliased(JbkWorkflowNode)
CONCLUSION = aliased(JbkWorkflowNode)


def _base():
    return (select(JbkStyle, MATERIALS, CONCLUSION)
            .join(MATERIALS, and_(MATERIALS.style_id == JbkStyle.id,
                                  MATERIALS.node == "资料收集", MATERIALS.status == "passed"))
            .outerjoin(CONCLUSION, and_(CONCLUSION.style_id == JbkStyle.id, CONCLUSION.node == ORDER_APPROVAL))
            .where(JbkStyle.workflow_version == workflow.VERSION,
                   JbkStyle.brand_code == get_settings().brand_code))


def _sources(db, styles):
    """批量读当前身份的真实关联，不用买手名称推断提交账号。"""
    from jinbankuai.storage import jinbankuai_repository as repo
    by_identity = {s.permanent_style_id: s for s in styles if s.permanent_style_id}
    by_number = {s.style_no: s for s in styles}
    result, conflicts = defaultdict(list), set()
    if not styles:
        return result, conflicts
    rows = db.execute(select(JbkBuyerStyleLink, JbkBuyerSource)
                      .outerjoin(JbkBuyerSource, JbkBuyerSource.source_key == JbkBuyerStyleLink.source_key)
                      .where(or_(JbkBuyerStyleLink.permanent_style_id.in_(by_identity),
                                 JbkBuyerStyleLink.style_no.in_(by_number)))
                      .order_by(JbkBuyerStyleLink.id)).all()
    valid = []
    for link, source in rows:
        style = by_identity.get(link.permanent_style_id)
        numbered = by_number.get(link.style_no)
        if style is None or link.style_no != style.style_no or source is None:
            conflicts.update(s.id for s in (style, numbered) if s is not None)
            continue
        valid.append((style, link, source))
    keys = [source.source_key for _, _, source in valid]
    submissions = defaultdict(list)
    if keys:
        for submitted in db.scalars(select(JbkBuyerSubmission).where(
                JbkBuyerSubmission.source_key.in_(keys), JbkBuyerSubmission.state == "submitted")):
            submissions[submitted.source_key].append(submitted)
    people = repo._person_map(db, {r.submitted_open_id for group in submissions.values() for r in group
                                   if r.submitted_open_id})
    for style, link, source in valid:
        candidates = submissions[source.source_key]
        conflict = len(candidates) > 1 or bool(candidates and candidates[0].permanent_style_id != style.permanent_style_id)
        submission = None
        if len(candidates) == 1 and not conflict:
            row = candidates[0]
            submission = {"source_key": row.source_key, "submitted_at": row.submitted_at,
                          "actor": repo._buyer_submission_actor(row, people.get(row.submitted_open_id))}
        result[style.id].append({"source_key": source.source_key, "source_record_uuid": source.source_record_uuid,
                                 "source_revision": source.source_revision, "active": source.active,
                                 "buyer_label": source.buyer_label, "remark": source.remark,
                                 "submission": submission, "submission_conflict": conflict})
    return result, conflicts


def _payloads(db, rows, *, include_manual_materials=False):
    from jinbankuai.storage import jinbankuai_repository as repo
    from jinbankuai.storage.materials_collection import _upload, collection_data
    from jinbankuai.storage.task_open import node_owners
    owners = {name: node_owners(db, name) for name in ("资料收集", ORDER_APPROVAL)} if rows else {}
    styles = [style for style, _, _ in rows]
    sources, conflicts = _sources(db, styles)
    images = repo.style_image_map(db, [s.style_no for s in styles if s.id not in conflicts]) if styles else {}
    ids = [s.id for s in styles]
    latest = (select(func.max(JbkWorkflowEvent.id))
              .where(JbkWorkflowEvent.style_id.in_(ids), JbkWorkflowEvent.node == "资料收集")
              .group_by(JbkWorkflowEvent.style_id))
    events = {e.style_id: e for e in db.scalars(select(JbkWorkflowEvent)
              .where(JbkWorkflowEvent.id.in_(latest)))} if ids else {}
    result = []
    for style, materials, review in rows:
        pending_no = repo.is_pending_style_no(style.style_no)
        status = review.status if review and review.status in ("passed", "rejected") else "pending"
        reason = None
        if not style.permanent_style_id:
            reason = "缺少永久身份，需要核实"
        elif style.id in conflicts:
            reason = "资料关联与当前款身份不一致，需要核实"
        elif style.flow_status == "已取消":
            reason = "当前款已取消"
        elif review is None:
            reason = "尚未取得下单审批的独立待处理记录"
        elif status == "passed":
            reason = "本次下单审批已通过"
        event = events.get(style.id)
        method = {"materials_imported": "file_import", "materials_corrected": "file_import",
                  "materials_from_feishu": "feishu_group_file"}.get(
            event.event_type if event else None, "unknown")
        upload = _upload(style, materials)
        if (materials.data or {}).get("collection_receipt"):
            method = "feishu_group_file"
        submission = collection_data(materials.data)
        if submission and submission["source"] == "manual":
            method = "manual_entry"
        result.append({
            "permanent_style_id": style.permanent_style_id, "style_no": None if pending_no else style.style_no,
            "is_pending_style": pending_no, "flow_status": style.flow_status, "buyer_label": style.buyer,
            "image": {"url": images[style.style_no], "thumbnail_url": None} if images.get(style.style_no) else None,
            "sources": sources[style.id], "source_conflict": style.id in conflicts,
            "materials": {"status": "passed", "revision": materials.revision, "passed_at": materials.completed_at,
                          "actor": materials.actor, "node_owners": owners["资料收集"], "node_owner_role": "cc",
                          "completion_method": method,
                          "imported_fields": event.payload.get("fields") if (
                              event and method != "unknown" and (not submission or include_manual_materials)
                          ) else None,
                          "data_entry_status": ("manual_entry" if method == "manual_entry" else
                                                "group_file_received" if method == "feishu_group_file" else
                                                "manual_file_bound" if upload else "awaiting_frontend_spec"),
                          "remark": submission["remark"] if submission and include_manual_materials else None,
                          "workbook": {key: upload.get(key) for key in (
                              "filename", "sheet_name", "style_code", "factory_no", "variant_count",
                          )} if upload and include_manual_materials else None},
            "conclusion": {"status": status, "revision": review.revision if review else None,
                           "decision": (review.data or {}).get("decision") if review else None,
                           "entered_at": review.entered_at if review else None,
                           "decided_at": review.completed_at if review else None,
                           "actor": review.actor if review else None,
                           "node_owners": owners[ORDER_APPROVAL], "node_owner_role": "cc",
                           "evidence": (review.data or {}).get("evidence") if review else None},
            "can_submit": reason is None, "unavailable_reason": reason,
            "can_correct": bool(get_settings().jinbankuai_write_enabled and review and status in ("passed", "rejected")
                                and style.permanent_style_id and style.id not in conflicts and style.flow_status != "已取消"),
        })
    return result


def list_items(db, *, page=1, page_size=20, style_no=None, permanent_style_id=None,
               review_status=None, sort="materials_passed_at_desc", include_manual_materials=False):
    stmt = _base()
    if style_no:
        stmt = stmt.where(JbkStyle.style_no == style_no)
    if permanent_style_id:
        stmt = stmt.where(JbkStyle.permanent_style_id == permanent_style_id)
    if review_status == "pending":
        stmt = stmt.where((CONCLUSION.id.is_(None)) | (CONCLUSION.status == "active"))
    elif review_status is not None:
        stmt = stmt.where(CONCLUSION.status == review_status)
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    if sort == "materials_passed_at_asc":
        stmt = stmt.order_by(MATERIALS.completed_at.asc().nullslast(), JbkStyle.id.asc())
    else:
        stmt = stmt.order_by(MATERIALS.completed_at.desc().nullslast(), JbkStyle.id.desc())
    rows = db.execute(stmt.offset((page - 1) * page_size).limit(page_size)).all()
    return {"items": _payloads(db, rows, include_manual_materials=include_manual_materials),
            "total": total, "page": page, "page_size": page_size,
            "sort": sort, "review_status": review_status}


def detail(db, permanent_style_id, *, include_manual_materials=False):
    from jinbankuai.storage import jinbankuai_repository as repo
    from jinbankuai.storage.materials_collection import collection_data
    row = db.execute(_base().where(JbkStyle.permanent_style_id == permanent_style_id)).first()
    if row is None:
        return None
    style, _, _ = row
    data = _payloads(db, [row], include_manual_materials=include_manual_materials)[0]
    if include_manual_materials and (submission := collection_data(row[1].data)):
        data["materials"]["variants"] = submission["variants"]
    data["product_data"] = {"factory_no": style.factory_no, "material": style.material,
                            "cost": style.cost, "factory": style.factory, "source": "current_style_record"}
    # 审版同时查看正式商品记录与上传资料，不用上传值覆盖正式资料。
    data["buyer_sources"] = [repo.get_buyer_source(db, source["source_record_uuid"]) for source in data["sources"]]
    data["history"] = [{"request_id": e.request_id, "node": e.node, "event_type": e.event_type,
                         "revision": e.revision, "occurred_at": e.occurred_at, "recorded_at": e.recorded_at,
                         "actor": e.actor, "payload": workflow.public_data(e.payload),
                         "correction_reason": (e.payload.get("correction") or {}).get("reason") if include_manual_materials else None}
                        for e in db.scalars(select(JbkWorkflowEvent).where(
                            JbkWorkflowEvent.style_id == style.id,
                            JbkWorkflowEvent.node.in_(("资料收集", "审版结论", ORDER_APPROVAL, "三方审版")))
                            .order_by(JbkWorkflowEvent.id))]
    return data


def approve_task(db, *, task_id, permanent_style_id, request_id, expected_revision, remark, actor):
    approval_events = {"三方审版": "third_party_review", **workflow.COMPOSITE_APPROVAL}
    style = workflow._lock(db, permanent_style_id)
    if style.permanent_style_id != permanent_style_id or style.brand_code != get_settings().brand_code:
        raise workflow.WorkflowConflict("须使用当前款的永久身份办理")
    task = db.get(JbkTask, task_id, populate_existing=True)
    if task is None:
        raise workflow.WorkflowConflict("待办不存在")
    if (task.style_no != style.style_no or task.step is not None or not (task.source_task_id or "").startswith("sys:v2:")):
        raise workflow.WorkflowConflict("须使用当前款的独立办理待办")
    # 对迁移前的请求仅回放已记录的原动作；不会用旧动作再次推进。
    previous = db.scalar(select(JbkWorkflowEvent).where(JbkWorkflowEvent.request_id == request_id))
    if previous is not None:
        accepted_events = {*approval_events.values(), "shipment_confirmed", "quality_confirmed"}
        if (previous.style_id != style.id or (previous.payload or {}).get("task_id") != task.id
                or previous.event_type not in accepted_events):
            raise workflow.WorkflowConflict("请求ID与待办不符，请根据原请求回读")
        event_type = previous.event_type
    else:
        event_type = approval_events.get(task.node)
        if not event_type:
            raise workflow.WorkflowConflict("本节点没有独立人工通过入口")
        if task.status not in workflow.OPEN:
            raise workflow.WorkflowConflict("待办已经结束，请按原请求ID回读")
    payload = {"task_id": task.id, "decision": "pass", "completion_method": "task_approval",
               "evidence": remark.strip() or "在对应待办人工点击通过"}
    return workflow.apply_event(db, style_no=style.permanent_style_id, request_id=request_id,
                                expected_revision=expected_revision, event_type=event_type,
                                payload=payload, actor=actor, from_task=True)


def submit_decision(db, *, permanent_style_id, request_id, expected_revision, decision, evidence, actor,
                    correction_reason=None):
    style = workflow._lock(db, permanent_style_id)
    if style.permanent_style_id != permanent_style_id or style.brand_code != get_settings().brand_code:
        raise workflow.WorkflowConflict("须使用当前款的永久身份办理")
    if not workflow.passed(db, style, "资料收集"):
        raise workflow.WorkflowConflict("资料收集尚未真实通过，不能办理下单审批")
    _, conflicts = _sources(db, [style])
    if conflicts:
        raise workflow.WorkflowConflict("资料关联与当前款身份不一致，请先核实")
    payload = {"decision": decision, "evidence": evidence.strip()}
    if correction_reason is not None:
        payload["correction_reason"] = correction_reason.strip()
    result = workflow.apply_event(db, style_no=style.permanent_style_id, request_id=request_id,
                                  expected_revision=expected_revision, event_type="internal_review",
                                  payload=payload, actor=actor)
    return {**result, "decision": decision, "evidence": evidence.strip()}


def request_result(db, request_id):
    event = db.scalar(select(JbkWorkflowEvent).where(JbkWorkflowEvent.request_id == request_id))
    if event is None:
        return {"request_id": request_id, "state": "unknown", "result": None, "retry_allowed": False,
                "message": "暂未查到已提交结论，不能排除原请求仍在处理；保留原请求ID继续核对，不自动重发"}
    if event.event_type != "internal_review":
        raise workflow.WorkflowConflict("该请求ID属于其他业务，请使用对应结果接口核对")
    style = db.get(JbkStyle, event.style_id)
    result = {**event.result, "decision": event.payload.get("decision"),
              "evidence": event.payload.get("evidence"),
              "style_no": style.style_no if style else event.result.get("style_no"), "replayed": True}
    return {"request_id": request_id, "state": "recorded", "result": result, "retry_allowed": False,
            "message": "已查到正式提交的下单审批"}
