"""采购真实通过后的产品级QC清单与分配；不从主节点、抄送配置猜业务事实。"""
import re
from collections import defaultdict
from datetime import timezone

from sqlalchemy import and_, cast, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import aliased

from jinbankuai.config import get_settings
from jinbankuai.domain.flow import SHIPMENT_QUALITY
from jinbankuai.storage import contact_directory, meeting_workflow as workflow, purchase_snapshot
from jinbankuai.storage.models import (
    JbkDepartment, JbkPerson, JbkPersonJobTitle, JbkPurchaseOrder, JbkStyle, JbkWorkflowEvent, JbkWorkflowNode,
)

PROCUREMENT = aliased(JbkWorkflowNode)
QC = aliased(JbkWorkflowNode)


def _base():
    return (select(JbkStyle, PROCUREMENT, QC)
            .outerjoin(PROCUREMENT, and_(PROCUREMENT.style_id == JbkStyle.id, PROCUREMENT.node == "采购"))
            .outerjoin(QC, and_(QC.style_id == JbkStyle.id, QC.node == "登记QC"))
            .where(JbkStyle.brand_code == get_settings().brand_code))


def personnel_scope(db, *, lock=False):
    """优先显式部门ID配置；默认只解析唯一、完整命名的QC组，不按人名猜选。"""
    configured = [s.strip() for s in get_settings().jinbankuai_qc_department_ids.split(",") if s.strip()]
    stmt = select(JbkDepartment)
    stmt = stmt.where(JbkDepartment.open_department_id.in_(configured)) if configured else stmt.where(JbkDepartment.name == "QC组")
    if lock:
        stmt = stmt.with_for_update(read=True)
    rows = list(db.scalars(stmt.execution_options(populate_existing=True)))
    status = "available"
    if configured and {r.open_department_id for r in rows} != set(configured):
        status = "invalid_configuration"
    elif not rows:
        status = "unavailable"
    elif not configured and len(rows) != 1:
        status = "ambiguous"
    result = {"status": status, "source": "configured_departments" if configured else "unique_qc_department",
            "departments": [{"id": d.open_department_id, "name": d.name} for d in rows] if status == "available" else [],
            "employment_status": 1, "include_descendants": False, "assignee_count": 1,
            "factory_default": None}
    result["eligible_person_count"] = db.scalar(select(func.count()).select_from(JbkPerson).where(
        JbkPerson.status == 1, _member_condition(result))) if status == "available" else 0
    return result


def _member_condition(scope):
    ids = [d["id"] for d in scope["departments"]]
    return or_(JbkPerson.primary_department_id.in_(ids),
               *(cast(JbkPerson.department_ids, JSONB).contains([dep]) for dep in ids))


def _person(db, row):
    ids = set(row.department_ids or []) | ({row.primary_department_id} if row.primary_department_id else set())
    departments = list(db.scalars(select(JbkDepartment).where(JbkDepartment.open_department_id.in_(ids))
                                  .order_by(JbkDepartment.open_department_id))) if ids else []
    return {"id": row.open_id, "id_type": "open_id", "name": row.name, "avatar_url": row.avatar_url,
            "status": row.status, "primary_department_id": row.primary_department_id,
            "departments": [{"id": d.open_department_id, "name": d.name} for d in departments],
            "contact_synced_at": row.synced_at.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z") if row.synced_at else None}


def list_persons(db, *, page=1, page_size=20, q=None):
    scope = personnel_scope(db)
    if scope["status"] != "available":
        return {"items": [], "total": 0, "page": page, "page_size": page_size, "scope": scope}
    conditions = [JbkPerson.status == 1, _member_condition(scope)]
    query = (q or "").strip()
    if query:
        conditions.append(contact_directory.keyword_match(db, query, *conditions))
    stmt = select(JbkPerson, JbkPersonJobTitle.job_title).outerjoin(
        JbkPersonJobTitle, JbkPersonJobTitle.open_id == JbkPerson.open_id,
    ).where(*conditions)
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.execute(stmt.order_by(JbkPerson.name.asc().nullslast(), JbkPerson.id)
                      .offset((page - 1) * page_size).limit(page_size)).all()
    items = [{**_person(db, person), "job_title": title} for person, title in rows]
    return {"items": items, "total": total, "page": page, "page_size": page_size, "scope": scope}


def require_person(db, open_id):
    scope = personnel_scope(db, lock=True)
    if scope["status"] != "available":
        raise workflow.WorkflowConflict("QC人员范围尚不可用，不能使用普通全员或抄送配置替代")
    qc = db.scalar(select(JbkPerson).where(JbkPerson.open_id == open_id, JbkPerson.status == 1,
                                        _member_condition(scope)).with_for_update(read=True)
                   .execution_options(populate_existing=True))
    if qc is None:
        raise workflow.WorkflowConflict("所选账号不在当前在职QC人员范围，请刷新人员列表核对")
    return _person(db, qc)


def _state(row):
    return {"status": row.status if row else "missing", "revision": row.revision if row else None,
            "entered_at": row.entered_at if row else None, "completed_at": row.completed_at if row else None,
            "actor": row.actor if row else None}


def _reasons(db, style, procurement, qc, valid_count, *, scope, node_states=None):
    reasons = []
    if style.workflow_version != workflow.VERSION:
        reasons.append("legacy_workflow_requires_review")
    if not style.permanent_style_id or not style.style_no or style.style_no.startswith("PENDING-"):
        reasons.append("permanent_identity_or_formal_style_missing")
    if style.flow_status in ("已完成", "已取消"):
        reasons.append("flow_closed")
    if procurement is None or procurement.status != "passed":
        reasons.append("procurement_not_passed")
    if qc is None:
        reasons.append("qc_node_missing")
    elif qc.status == "passed":
        reasons.append("qc_already_assigned")
    elif qc.status not in ("active", "rejected"):
        reasons.append("qc_node_not_active")
    if workflow.forward_blockers(db, style, node_states):
        reasons.append("review_rejected")
    if not valid_count:
        reasons.append("valid_purchase_order_missing")
    if scope["status"] != "available":
        reasons.append("qc_personnel_scope_unavailable")
    elif not scope["eligible_person_count"]:
        reasons.append("qc_personnel_empty")
    return reasons


def _item(db, row, *, valid_count, scope, node_states=None):
    style, procurement, qc = row
    reasons = _reasons(db, style, procurement, qc, valid_count, scope=scope, node_states=node_states)
    return {"permanent_style_id": style.permanent_style_id, "style_no": style.style_no,
            "brand_code": style.brand_code, "factory": style.factory, "factory_no": style.factory_no,
            "current_node": style.current_node, "flow_status": style.flow_status, "workflow_version": style.workflow_version,
            "migration_required": style.workflow_version != workflow.VERSION,
            "procurement": _state(procurement), "registration": _state(qc),
            "assignment_scope": "style", "valid_purchase_detail_count": valid_count,
            "is_candidate": style.workflow_version == workflow.VERSION and style.flow_status not in ("已完成", "已取消")
                            and procurement is not None and procurement.status == "passed" and (qc is None or qc.status != "passed"),
            "can_assign": not reasons, "unavailable_reasons": reasons,
            "assigned_person": (qc.data or {}).get("qc") if qc and qc.status == "passed" else None}


def list_items(db, *, page=1, page_size=20, style_no=None, permanent_style_id=None,
               sort="procurement_completed_at_asc", registration_status="pending"):
    stmt = _base().where(JbkStyle.workflow_version == workflow.VERSION, PROCUREMENT.status == "passed")
    if registration_status == "assigned":
        stmt = stmt.where(QC.status == "passed")
    else:
        stmt = stmt.where(or_(QC.id.is_(None), QC.status != "passed"),
                          or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status.not_in(("已完成", "已取消"))))
    if style_no:
        stmt = stmt.where(JbkStyle.style_no == style_no)
    if permanent_style_id:
        stmt = stmt.where(JbkStyle.permanent_style_id == permanent_style_id)
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    ascending = sort == "procurement_completed_at_asc"
    stmt = stmt.order_by(PROCUREMENT.completed_at.asc().nullslast() if ascending else PROCUREMENT.completed_at.desc().nullslast(),
                         JbkStyle.id.asc() if ascending else JbkStyle.id.desc())
    rows = db.execute(stmt.offset((page - 1) * page_size).limit(page_size)).all()
    scope = personnel_scope(db)
    node_states = defaultdict(dict)
    if rows:
        for r in db.scalars(select(JbkWorkflowNode).where(JbkWorkflowNode.style_id.in_([s.id for s, _, _ in rows]),
                                                        JbkWorkflowNode.node.in_(("三方审版", workflow.ORDER_APPROVAL, "建档")))):
            node_states[r.style_id][r.node] = r
    counts = dict(db.execute(select(JbkPurchaseOrder.style_no, func.count())
                            .where(JbkPurchaseOrder.style_no.in_([s.style_no for s, _, _ in rows]),
                                   *purchase_snapshot.valid_order_condition())
                            .group_by(JbkPurchaseOrder.style_no)).all()) if rows else {}
    from jinbankuai.storage.jinbankuai_repository import style_image_choices
    images = style_image_choices(db, [row[0].style_no for row in rows])
    return {"items": [{**_item(db, row, valid_count=counts.get(row[0].style_no, 0), scope=scope,
                              node_states=node_states[row[0].id]), "image": images.get(row[0].style_no)} for row in rows],
            "total": total, "page": page, "page_size": page_size, "sort": sort,
            "history_policy": "independent_v2_facts_only"}


def detail(db, permanent_style_id):
    rows = db.execute(_base().where(JbkStyle.permanent_style_id == permanent_style_id)).all()
    if not rows:
        return None
    if len(rows) != 1:
        raise workflow.WorkflowConflict("永久身份关联多个款，请先核实，不能猜测分配对象")
    row = rows[0]
    context = purchase_snapshot.read_context(db, row[0])
    scope = personnel_scope(db)
    data = _item(db, row, valid_count=context["valid_detail_count"], scope=scope)
    data["can_correct"] = (get_settings().jinbankuai_write_enabled
                           and data["unavailable_reasons"] == ["qc_already_assigned"]
                           and not workflow.passed(db, row[0], SHIPMENT_QUALITY))
    data["purchase_context"] = context
    data["personnel_scope"] = scope
    data["history"] = [{"request_id": e.request_id, "revision": e.revision, "actor": e.actor,
                        "occurred_at": e.occurred_at, "payload": e.payload, "qc": e.result.get("qc")}
                       for e in db.scalars(select(JbkWorkflowEvent).where(JbkWorkflowEvent.style_id == row[0].id,
                                        JbkWorkflowEvent.event_type == "qc_assigned").order_by(JbkWorkflowEvent.id))]
    return data


def validate_assignment(db, style, payload, *, correcting=False):
    """通用业务事件和页面专用入口共用相同的人员、采购、身份限制。"""
    if style.brand_code != get_settings().brand_code or not style.permanent_style_id or style.style_no.startswith("PENDING-"):
        raise workflow.WorkflowConflict("请先核对当前品牌的永久身份和正式款号")
    if style.flow_status in ("已完成", "已取消"):
        raise workflow.WorkflowConflict("流程已结束，不能继续分配QC")
    if correcting and (workflow.passed(db, style, SHIPMENT_QUALITY) or workflow.forward_blockers(db, style)):
        raise workflow.WorkflowConflict("当前质检或审版状态不允许更正 QC 负责人")
    expected = payload.get("expected_purchase_token")
    if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
        raise workflow.WorkflowConflict("请先读取登记QC详情，核对采购与工厂并携带expected_purchase_token")
    context = purchase_snapshot.read_context(db, style)
    if context["token"] != expected:
        raise workflow.WorkflowConflict("采购资料或工厂已经变化，请刷新详情重新核对，不自动重发")
    if not workflow.passed(db, style, "采购") or not context["valid_detail_count"]:
        raise workflow.WorkflowConflict("当前没有可核对的有效采购单，不能放行")
    open_id = payload.get("qc_open_id")
    if not isinstance(open_id, str) or not open_id.strip() or len(open_id) > 64 or "\x00" in open_id:
        raise workflow.WorkflowConflict("请选择一位真实QC账号")
    return require_person(db, open_id), context


def assign(db, *, permanent_style_id, request_id, expected_revision, expected_purchase_token, qc_open_id, evidence,
           actor, correction_reason=None):
    style = workflow._lock(db, permanent_style_id)
    if style.permanent_style_id != permanent_style_id or style.brand_code != get_settings().brand_code:
        raise workflow.WorkflowConflict("须使用当前品牌款的永久身份办理QC分配")
    payload = {"qc_open_id": qc_open_id, "expected_purchase_token": expected_purchase_token,
               "evidence": evidence, "assignment_scope": "style"}
    if correction_reason is not None:
        payload["correction_reason"] = correction_reason.strip()
    return workflow.apply_event(db, style_no=permanent_style_id, request_id=request_id, expected_revision=expected_revision,
                                event_type="qc_assigned", actor=actor, payload=payload)
