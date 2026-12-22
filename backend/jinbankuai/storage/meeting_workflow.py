"""专项会议业务事实。状态变更由调用方统一提交，真实款一律不在迁移中猜结论。"""
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo
import hashlib
import json

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from jinbankuai.domain.flow import (
    BARCODE_PRINT, FITTING_SAMPLE, MAIN_NODES, NODE_BY_NAME, ORDER_APPROVAL,
    PHOTO_SAMPLE, PHOTO_SAMPLE_PENDING, PHOTO_SAMPLE_SOURCE, QC_REGISTRATION, SHIPMENT_QUALITY, node_order, steps_of,
)
from jinbankuai.storage.models import (
    JbkStyle, JbkWorkflowNode, JbkWorkflowEvent, JbkNodeLog, JbkTask, JbkStyleStep, JbkArchiveRequest, JbkNodeDays,
)

VERSION = 2
OPEN = ("待接收", "处理中", "待处理", "待启动")
REVIEW = ("资料收集", ORDER_APPROVAL, "三方审版")
COMPOSITE_ACTIONS = {
    FITTING_SAMPLE: {"fitting_result": "试穿", "sample_confirmed": "签署确认样"},
    SHIPMENT_QUALITY: {"shipment_confirmed": "出货", "quality_confirmed": "质检"},
}
COMPOSITE_APPROVAL = {FITTING_SAMPLE: "fitting_sample_confirmed", SHIPMENT_QUALITY: "shipment_quality_confirmed"}
FITTING_SAMPLE_FEISHU = "fitting_sample_from_feishu"
MERGED_HISTORY = {label: name for name, actions in COMPOSITE_ACTIONS.items() for label in actions.values()}
EVENT_NODES = {
    "materials_imported": "资料收集", "internal_review": ORDER_APPROVAL, "third_party_review": "三方审版",
    "materials_from_feishu": "资料收集", "materials_corrected": "资料收集", FITTING_SAMPLE_FEISHU: FITTING_SAMPLE,
    "agency_received": "拍摄", "images_returned": "拍摄", "visual_received": "视觉制作",
    "price_confirmed": "定价", "goods_arrived": SHIPMENT_QUALITY, "qc_assigned": QC_REGISTRATION,
    **{event: name for name, event in COMPOSITE_APPROVAL.items()},
}
CORRECTION_FIELDS = {"internal_review": ("decision", "evidence"), "price_confirmed": ("price", "evidence"),
                     "qc_assigned": ("qc", "evidence")}
START_REQUIREMENTS = {
    "采购": ("三方审版", "建档"), QC_REGISTRATION: ("采购",), FITTING_SAMPLE: (QC_REGISTRATION,),
    PHOTO_SAMPLE: (FITTING_SAMPLE,), BARCODE_PRINT: (FITTING_SAMPLE,),
    "拍摄": (PHOTO_SAMPLE,), "视觉制作": ("拍摄",), "定价": ("建档",),
    SHIPMENT_QUALITY: (BARCODE_PRINT,), "入库上架": (SHIPMENT_QUALITY,),
}
# 通用完成不得替代人工确认、目录、日志或库存取证。
PROTECTED_NODES = set(EVENT_NODES.values()) | {"采购", PHOTO_SAMPLE, BARCODE_PRINT, "入库上架"}
RETIRED_EVENTS = {
    "visual_design_completed": "视觉制作旧小步骤已停用；以完成目录为准",
    "visual_assets_completed": "视觉制作旧小步骤已停用；以完成目录为准",
    "fitting_result": "请从「试穿/签署确认样」待办核对并提交",
    "sample_confirmed": "请从「试穿/签署确认样」待办核对并提交",
    "shipment_confirmed": "请从「质检」待办核对并提交",
    "quality_confirmed": "请从「质检」待办核对并提交",
    "photo_sample_ready": PHOTO_SAMPLE_PENDING,
    "barcode_printed": "条码预打须由采购首单的摘要修改记录自动核验",
}


class WorkflowConflict(ValueError):
    pass


def node(db, style_id, name):
    return db.scalar(select(JbkWorkflowNode).where(JbkWorkflowNode.style_id == style_id, JbkWorkflowNode.node == name))


def states(db, style_id):
    return {r.node: r for r in db.scalars(select(JbkWorkflowNode).where(JbkWorkflowNode.style_id == style_id))}


def passed(db, style, name):
    r = node(db, style.id, name)
    return r is not None and r.status == "passed"


def archive_waits_for_approval(db, style):
    if style.style_no.startswith("PENDING-"):
        return True
    materials = node(db, style.id, "资料收集")
    if materials is None:
        return False
    collected = (materials.data or {}).get("materials_collection") or {}
    return bool(collected.get("style_no")) and not passed(db, style, ORDER_APPROVAL)


def remaining_actions(name, data):
    actual = (data or {}).get("actions") or {}
    return [label for key, label in COMPOSITE_ACTIONS.get(name, {}).items()
            if (actual.get(key) or {}).get("status") != "passed"]


def start_requirements(name):
    """全部前置的稳定节点编号；支线画法不代替双条件放行。"""
    return [NODE_BY_NAME[n].no for n in START_REQUIREMENTS.get(name, ())]


def pending_start(db, style, name, *, node_states=None):
    dependencies = START_REQUIREMENTS.get(name, ())
    if node_states is None:
        return [n for n in dependencies if not passed(db, style, n)]
    return [n for n in dependencies if n not in node_states or node_states[n].status != "passed"]


def _current_task_link(name):
    # 拆分前的采购小步骤保留原状态，不被新大环节结算成已完成。
    return or_(JbkTask.step.is_(None), JbkTask.step.in_([s.name for s in steps_of(name)]))


def _lock(db, style_no):
    from jinbankuai.storage.jinbankuai_repository import get_style
    found = get_style(db, style_no)
    style = db.scalar(select(JbkStyle).where(JbkStyle.id == found.id).with_for_update().execution_options(populate_existing=True)) if found else None
    if style is None:
        raise WorkflowConflict("款不存在")
    if style.workflow_version != VERSION:
        raise WorkflowConflict("历史款尚未人工核对新流程映射；原记录保留，请先核对接入新流程")
    if style.flow_status == "已取消":
        raise WorkflowConflict("已取消的款不能继续办理")
    return style


def registered_qc_owners(qc):
    """Convert the recorded assignee to the public owner shape, without the registrar."""
    if not isinstance(qc, dict) or qc.get("id_type") != "open_id":
        return []
    open_id = qc.get("id")
    if not isinstance(open_id, str) or not open_id.strip():
        return []
    return [{"id": open_id, "id_type": "open_id", "name": qc.get("name") or "",
             "avatar_url": qc.get("avatar_url")}]


def _shipment_owners(registration):
    if registration is None or registration.status != "passed":
        return []
    return registered_qc_owners((registration.data or {}).get("qc"))


def shipment_owner_name(owners):
    return (owners[0]["name"] or None) if owners else None


def _set_shipment_task_owners(task, owners):
    task.owners = owners
    task.owner = shipment_owner_name(owners)


def open_node_tasks(db, style, name):
    from jinbankuai.storage import task_open
    r = node(db, style.id, name)
    if r is None or r.status != "active":
        return []
    steps = steps_of(name)
    targets = [(None, None)] if not steps else [
        (s.name if len(steps) > 1 else None, s.code)
        for s in task_open.current_stage_steps(db, style.style_no, name)
        if s.name not in task_open._done_step_names(db, style.style_no, name)
    ]
    shipment_owners = _shipment_owners(node(db, style.id, QC_REGISTRATION)) if name == SHIPMENT_QUALITY else None
    created = []
    for step, code in targets:
        # 稳定主键身份，改款号不重建待办；不依赖可能超64字符的中文串拼接。
        key = "sys:v2:" + hashlib.sha256(f"{style.id}:{name}:{step}".encode()).hexdigest()[:48]
        old = db.scalar(select(JbkTask).where(JbkTask.source_task_id == key))
        if old:
            # 拒绝后重审复用同一待办；历史事件另表只追加。
            if old.status == "未通过":
                old.status, old.done_at = "待处理", None
            if shipment_owners is not None and old.status in OPEN:
                _set_shipment_task_owners(old, shipment_owners)
            continue
        owners = shipment_owners if shipment_owners is not None else (
            task_open._owners(db, name, code, style.style_no) if code else []
        )
        task = JbkTask(source_task_id=key, style_no=style.style_no, node=name, step=step,
                       owner=owners[0].get("name") if owners else None, owners=owners,
                       status="待接收", created_at_task=r.entered_at)
        if shipment_owners is not None:
            _set_shipment_task_owners(task, shipment_owners)
        db.add(task)
        db.flush()
        created.append(task.id)
    return created


def activate(db, style, name, *, when=None, parent=None, clock=True):
    r = node(db, style.id, name)
    if r is None:
        when = when or datetime.now(timezone.utc)
        r = JbkWorkflowNode(style_id=style.id, node=name, status="active", revision=0,
                            entered_at=when, clock_started_at=when if clock else None, data={})
        db.add(r)
        db.add(JbkNodeLog(style_no=style.style_no, from_node=parent, to_node=name, change_time=when,
                          source="workflow_v2", remark=f"业务事实启动{name}"))
        db.flush()
    open_node_tasks(db, style, name)
    return r


def _settle(db, style, name, status="已完成", when=None):
    shipment_owners = _shipment_owners(node(db, style.id, QC_REGISTRATION)) if name == SHIPMENT_QUALITY else None
    for t in db.scalars(select(JbkTask).where(JbkTask.style_no == style.style_no, JbkTask.node == name,
                                              JbkTask.source_task_id.like("sys:v2:%"), _current_task_link(name),
                                              JbkTask.status.in_((*OPEN, "未通过")))):
        if shipment_owners is not None:
            _set_shipment_task_owners(t, shipment_owners)
        t.status = status
        t.done_at = when or datetime.now(timezone.utc)


def _complete(db, style, r, actor, when, *, decision="passed", data=None):
    r.status, r.completed_at, r.actor = decision, when, actor
    r.data = {**(r.data or {}), **(data or {})}
    if decision == "passed":
        _settle(db, style, r.node, "已完成", when)
    else:
        # 未通过保留可复审的同一待办，真实否决结论保存在只追加事件里。
        for task in db.scalars(select(JbkTask).where(JbkTask.style_no == style.style_no, JbkTask.node == r.node,
                                                     JbkTask.source_task_id.like("sys:v2:%"), _current_task_link(r.node),
                                                     JbkTask.status.in_((*OPEN, "未通过")))):
            task.status, task.done_at = "处理中", None


def _reopen_order_approval(db, style, when):
    review = node(db, style.id, ORDER_APPROVAL)
    if review is None:
        activate(db, style, ORDER_APPROVAL, when=when, parent="资料收集")
        return
    review.revision += 1
    review.status, review.completed_at, review.actor = "active", None, None
    review.entered_at = review.clock_started_at = when
    review.data = {}
    if style.current_node == "建档" and not passed(db, style, "建档"):
        style.current_node, style.node_enter_time = ORDER_APPROVAL, when
    for task in db.scalars(select(JbkTask).where(
        JbkTask.style_no == style.style_no, JbkTask.node == ORDER_APPROVAL,
        JbkTask.source_task_id.like("sys:v2:%"), _current_task_link(ORDER_APPROVAL),
    )):
        task.status, task.done_at, task.hours = "待处理", None, None
        task.created_at_task = when
    db.flush()
    open_node_tasks(db, style, ORDER_APPROVAL)


def _step(db, style, code, actor, when, evidence, status="已完成"):
    from jinbankuai.domain.flow import STEP_BY_CODE
    s = STEP_BY_CODE[code]
    row = db.scalar(select(JbkStyleStep).where(JbkStyleStep.style_no == style.style_no,
                                              JbkStyleStep.node == s.node, JbkStyleStep.step == s.name))
    if row is None:
        row = JbkStyleStep(style_no=style.style_no, node=s.node, step=s.name)
        db.add(row)
    row.status, row.done_at, row.operator, row.remark = status, when, actor.get("id"), evidence
    db.flush()
    from jinbankuai.storage import task_open
    task_open.on_step_done(db, style_no=style.style_no, node=s.node, step=s.name)


def procurement_requirements(db, style):
    """采购仅取三方通过和建档完成的独立事实，二者完成顺序不限。"""
    return pending_start(db, style, "采购")


def forward_blockers(db, style, node_states=None):
    # 两项采购事实齐全后，内部审版不能经通用阻塞再次成为采购门槛。
    # 内部否决结论、历史和可补办待办保留；三方否决始终暂停后续放行。
    lookup = (lambda name: node(db, style.id, name)) if node_states is None else node_states.get
    ready = all((r := lookup(name)) is not None and r.status == "passed" for name in ("三方审版", "建档"))
    candidates = ("三方审版",) if ready else (ORDER_APPROVAL, "三方审版")
    return [n for n in candidates if (r := lookup(n)) is not None and r.status == "rejected"]


def _move_forward(db, style, name, when):
    # 迟到资料或审版只补自己的事实；不倒退主线。
    current = NODE_BY_NAME.get(style.current_node or "")
    if not style.current_node or (current is not None and node_order(name) > node_order(style.current_node)):
        style.current_node, style.node_enter_time = name, when


def on_selection(db, style, *, when, operator):
    if style.workflow_version == 1:
        from jinbankuai.storage.legacy_photography import clear_on_adoption

        clear_on_adoption(db, style)
    style.workflow_version = VERSION
    activate(db, style, "资料收集", when=when, parent="判断要不要")
    activate(db, style, "三方审版", when=when, parent="判断要不要")
    if style.current_node in (None, "买手收板", "判断要不要"):
        style.current_node, style.node_enter_time = "资料收集", when
    style.local_updated_at = datetime.now(timezone.utc)


def on_archive(db, style, *, when, operator, actor=None):
    actor = actor or {"id": None, "name": operator}
    if node(db, style.id, "资料收集") is None:
        from jinbankuai.storage.models import JbkPickingDecision
        choice = db.scalar(select(JbkPickingDecision).where(JbkPickingDecision.style_no == style.style_no,
                            JbkPickingDecision.decision == "accept").order_by(JbkPickingDecision.decided_at).limit(1))
        if choice:
            on_selection(db, style, when=choice.decided_at, operator=operator)
    r = activate(db, style, "建档", when=when, parent=style.current_node)
    if r.status != "passed":
        _complete(db, style, r, actor, when)
    # 建档结果与采购前置的三方审版结果分别记录。
    activate(db, style, "定价", when=when, parent="建档")
    _move_forward(db, style, "建档", when)
    reconcile(db, style)


def reconcile(db, style):
    now = datetime.now(timezone.utc)
    db.flush()
    if style.workflow_version != VERSION or style.flow_status == "已取消":
        return
    # 资料与内部审版可继续补办；明确否决只暂停主线的后续放行。
    if passed(db, style, "资料收集"):
        activate(db, style, ORDER_APPROVAL, parent="资料收集")
    # 入库主线可先结束，摄影支线仍按自己的事实继续；不重开或倒退主线。
    if not forward_blockers(db, style):
        if passed(db, style, "拍照样"):
            activate(db, style, "拍摄", when=node(db, style.id, "拍照样").completed_at, parent="拍照样", clock=False)
        if passed(db, style, "拍摄"):
            photo = node(db, style.id, "拍摄")
            # 目录只证明完成到某日；视觉启动取系统首次识别时刻，不伪造返图精确时刻。
            observed = (photo.data or {}).get("photography_directory", {}).get("observed_at")
            when = photo.completed_at or (datetime.fromisoformat(observed) if observed else now)
            activate(db, style, "视觉制作", when=when, parent="拍摄", clock=False)
    # 完成主线仍允许补办审版，但不会因新条件重开采购或改写历史位置。
    if style.flow_status == "已完成":
        return
    blockers = forward_blockers(db, style)
    if blockers:
        style.flow_status = "阻塞"
        return
    if style.flow_status == "阻塞":
        style.flow_status = "进行中"
    if passed(db, style, "资料收集"):
        activate(db, style, ORDER_APPROVAL, parent="资料收集")
        _move_forward(db, style, ORDER_APPROVAL, now)
    if passed(db, style, ORDER_APPROVAL):
        activate(db, style, "建档", parent=ORDER_APPROVAL)
        _move_forward(db, style, "建档", now)
    # 已在采购之后却缺独立采购事实的历史，留待人工核对，不重开旧轮次。
    procurement = node(db, style.id, "采购")
    may_open = procurement is not None or not style.current_node or node_order(style.current_node) <= node_order("采购")
    if not procurement_requirements(db, style) and may_open:
        activate(db, style, "采购", parent="建档")
        _move_forward(db, style, "采购", now)
        # 审版/建档刚补齐时，也立即检查此前已同步的单据，不必再等下次小时同步。
        procurement = node(db, style.id, "采购")
        if procurement.status == "active" and not (procurement.data or {}).get("purchase_orders"):
            from jinbankuai.storage.models import JbkPurchaseOrder
            orders = list(db.scalars(select(JbkPurchaseOrder).where(JbkPurchaseOrder.style_no == style.style_no)))
            purchase_observed(db, style, orders)
    if passed(db, style, "采购"):
        # 旧款已到更下游却缺独立QC时，不重开旧阶段或复制旧小步骤结论。
        current = NODE_BY_NAME.get(style.current_node or "")
        if node(db, style.id, QC_REGISTRATION) or not style.current_node or (current and node_order(current.name) <= node_order(QC_REGISTRATION)):
            activate(db, style, QC_REGISTRATION, parent="采购")
            _move_forward(db, style, QC_REGISTRATION, now)
    if passed(db, style, QC_REGISTRATION):
        when = node(db, style.id, QC_REGISTRATION).completed_at
        activate(db, style, FITTING_SAMPLE, when=when, parent=QC_REGISTRATION)
        _move_forward(db, style, FITTING_SAMPLE, when)
    if passed(db, style, FITTING_SAMPLE):
        when = node(db, style.id, FITTING_SAMPLE).completed_at or now
        activate(db, style, PHOTO_SAMPLE, when=when, parent=FITTING_SAMPLE)
        activate(db, style, BARCODE_PRINT, when=when, parent=FITTING_SAMPLE)
        _move_forward(db, style, BARCODE_PRINT, when)
    if passed(db, style, BARCODE_PRINT):
        when = node(db, style.id, BARCODE_PRINT).completed_at
        if node(db, style.id, SHIPMENT_QUALITY) is None:
            activate(db, style, SHIPMENT_QUALITY, when=when, parent=BARCODE_PRINT, clock=False)
        _move_forward(db, style, SHIPMENT_QUALITY, when)
    if passed(db, style, SHIPMENT_QUALITY):
        when = node(db, style.id, SHIPMENT_QUALITY).completed_at or now
        activate(db, style, "入库上架", when=when, parent=SHIPMENT_QUALITY)
        _move_forward(db, style, "入库上架", when)
        from jinbankuai.storage.available_stock import observe_available_stock
        observe_available_stock(db, style)
    db.flush()


def start_time(db, style, name):
    r = node(db, style.id, name)
    return r.clock_started_at if r else None


def adopt(db, *, style_no, permanent_style_id, evidence, actor):
    from jinbankuai.storage.jinbankuai_repository import get_style
    found = get_style(db, style_no)
    style = db.scalar(select(JbkStyle).where(JbkStyle.id == found.id).with_for_update()) if found else None
    if style is None or style.permanent_style_id != permanent_style_id:
        raise WorkflowConflict("款与永久UUID不一致，不能迁移")
    if style.workflow_version == VERSION:
        return snapshot(db, style)
    if not evidence.strip() or style.flow_status in ("已完成", "已取消"):
        raise WorkflowConflict("仅允许核对有依据的进行中历史款，完成历史保持原状")
    old = style.current_node
    on_selection(db, style, when=datetime.now(timezone.utc), operator=actor.get("id"))
    if old in ("审版", "初次审核"):
        style.current_node, style.node_enter_time = "资料收集", datetime.now(timezone.utc)
    # 建档已有正式台账可作为保存事实；只取其真实时间，绝不合成审版通过。
    archive = db.scalar(select(JbkArchiveRequest).where(JbkArchiveRequest.style_no == style.style_no)
                        .order_by(JbkArchiveRequest.created_at, JbkArchiveRequest.id).limit(1))
    if archive:
        on_archive(db, style, when=archive.created_at, operator=archive.operator)
    db.add(JbkNodeLog(style_no=style.style_no, from_node=old, to_node=style.current_node,
                      change_time=datetime.now(timezone.utc), source="workflow_adopt",
                      operator=actor.get("id"), remark=evidence))
    return snapshot(db, style)


def apply_event(db: Session, *, style_no, request_id, expected_revision, event_type, payload, actor,
                occurred_at=None, from_task=False):
    if event_type not in EVENT_NODES and event_type not in RETIRED_EVENTS:
        raise WorkflowConflict("没有已确认的该类完成依据")
    if not request_id or len(request_id) > 64 or not actor.get("id"):
        raise WorkflowConflict("需要有效请求ID和真实登录账号")
    style = _lock(db, style_no)
    encoded = json.dumps({"style_id": style.id, "event_type": event_type, "payload": payload,
                          "expected_revision": expected_revision, "occurred_at": occurred_at.isoformat() if occurred_at else None},
                         sort_keys=True, ensure_ascii=False, default=str)
    fingerprint = hashlib.sha256(encoded.encode()).hexdigest()
    # 并发跨款相同request_id也必须顺序核对，不能等数据库抛500。
    from sqlalchemy import text
    db.execute(text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": "workflow:" + request_id})
    previous = db.scalar(select(JbkWorkflowEvent).where(JbkWorkflowEvent.request_id == request_id))
    if previous:
        if previous.fingerprint != fingerprint or (
            payload.get("correction_reason") is not None and previous.actor.get("id") != actor["id"]
        ):
            raise WorkflowConflict("request_id已用于不同业务内容")
        return {**previous.result, "style_no": style.style_no, "replayed": True}
    if event_type in RETIRED_EVENTS:
        raise WorkflowConflict(RETIRED_EVENTS[event_type] + "；原请求可回读")
    name = EVENT_NODES[event_type]
    if name in COMPOSITE_ACTIONS and event_type == COMPOSITE_APPROVAL[name] and not from_task:
        raise WorkflowConflict("请从本款独立待办核对并提交合并环节")
    if event_type == FITTING_SAMPLE_FEISHU:
        # Only the group scanner can submit this event; it is not in the public request schema.
        if (actor["id"] != "system:feishu_sample" or payload.get("permanent_style_id") != style.permanent_style_id
                or not payload.get("feishu_sample_evidence") or not payload.get("confirmation_date")):
            raise WorkflowConflict("飞书确认样依据必须由系统按永久身份核验")
    when = occurred_at or datetime.now(timezone.utc)
    if when.tzinfo is None or when.utcoffset() is None or when > datetime.now(timezone.utc):
        raise WorkflowConflict("业务时间必须带时区且不能在未来")
    when = when.astimezone(timezone.utc)
    r = node(db, style.id, name)
    if event_type == "visual_received" and r is None:
        if not passed(db, style, "拍摄"):
            raise WorkflowConflict("尚未记录摄影返图，不能用视觉收图代替")
        r = activate(db, style, name, when=when, parent="拍摄", clock=False)
    if r is None:
        raise WorkflowConflict("该环节尚未由真实前置业务启动")
    if event_type != "goods_arrived" and pending_start(db, style, name):
        raise WorkflowConflict("前置业务尚未通过：" + "、".join(pending_start(db, style, name)))
    if r.revision != expected_revision:
        raise WorkflowConflict(f"版本冲突，当前revision={r.revision}，请刷新核对")
    previous_node = style.current_node
    materials_correction = event_type == "materials_corrected"
    reason = payload.get("correction_reason")
    if reason is not None:
        if (event_type not in CORRECTION_FIELDS or not isinstance(reason, str)
                or not reason.strip() or len(reason) > 2000 or "\x00" in reason or occurred_at is not None):
            raise WorkflowConflict("请填写有效的更正原因")
        from jinbankuai.config import get_settings
        if style.brand_code != get_settings().brand_code:
            raise WorkflowConflict("只能更正当前品牌商品的办理记录")
        if r.status != "passed" and not (event_type == "internal_review" and r.status == "rejected"):
            raise WorkflowConflict("当前环节没有已提交的结果可更正")
        correction = {"reason": reason.strip(), "before": {key: (r.data or {}).get(key) for key in CORRECTION_FIELDS[event_type]},
                      "previous_actor": r.actor, "previous_completed_at": r.completed_at.isoformat() if r.completed_at else None}
        payload = {key: value for key, value in payload.items() if key != "correction_reason"}
    else:
        correction = None
    if r.status == "passed" and not (materials_correction or correction):
        raise WorkflowConflict("环节已完成；重复请求请使用原request_id回读")
    if (not correction and event_type not in ("materials_imported", "materials_corrected", "materials_from_feishu",
                                              "internal_review", "third_party_review", "goods_arrived")
            and forward_blockers(db, style)):
        raise WorkflowConflict("审版明确未通过，已暂停后续推进；请先处理审版结果")
    evidence = payload.get("evidence")
    if not isinstance(evidence, str) or not evidence.strip() or len(evidence) > 2000 or "\x00" in evidence:
        raise WorkflowConflict("业务依据须为1至2000字符的有效文本")
    evidence = evidence.strip()
    # 资料/审版可晚办，但实际业务时间不能早于该节点真实启动。
    if when < r.entered_at and event_type != "visual_received":
        raise WorkflowConflict("业务时间早于本环节启动时间，请核对")
    if event_type in ("materials_imported", "materials_corrected"):
        if payload.get("permanent_style_id") != style.permanent_style_id:
            raise WorkflowConflict("所填资料与当前永久 UUID 不一致")
        entry = payload.get("materials_collection") or {}
        if entry.get("source") not in ("manual", "workbook") or not entry.get("variants"):
            raise WorkflowConflict("请在资料收集工作区核对、校验并提交本款资料")
        if materials_correction:
            if r.status != "passed" or not payload.get("correction"):
                raise WorkflowConflict("请在资料收集页核对要更正的已提交资料")
            r.data = {key: value for key, value in payload.items() if key != "correction"}
            _reopen_order_approval(db, style, when)
        else:
            _complete(db, style, r, actor, when, data=payload)
    elif event_type == "materials_from_feishu":
        # Internal sender only. The public event schema does not accept this event.
        if actor["id"] != "system:feishu_materials" or payload.get("permanent_style_id") != style.permanent_style_id:
            raise WorkflowConflict("飞书附件必须核对本款永久身份")
        _complete(db, style, r, actor, when, data=payload)
    elif event_type in ("internal_review", "third_party_review"):
        result = payload.get("decision")
        if result not in ("pass", "reject"):
            raise WorkflowConflict("审版仅接受通过/未通过，不支持跳过或免审")
        if correction and correction["before"] == {"decision": result, "evidence": evidence}:
            raise WorkflowConflict("审批结果和依据均未变化，请核对要更正的内容")
        _complete(db, style, r, actor, when, decision="passed" if result == "pass" else "rejected", data=payload)
        if correction and event_type == "internal_review":
            for task in db.scalars(select(JbkTask).where(
                JbkTask.style_no == style.style_no, JbkTask.node == ORDER_APPROVAL,
                JbkTask.source_task_id.like("sys:v2:%"), _current_task_link(ORDER_APPROVAL),
            )):
                task.status, task.done_at = ("已完成", when) if result == "pass" else ("处理中", None)
    elif event_type in COMPOSITE_APPROVAL.values() or event_type == FITTING_SAMPLE_FEISHU:
        if payload.get("decision") != "pass":
            raise WorkflowConflict("本入口仅记录确认通过，未定义通用退回或取消")
        actions = {**((r.data or {}).get("actions") or {})}
        checked = []
        for action, label in COMPOSITE_ACTIONS[name].items():
            if (actions.get(action) or {}).get("status") != "passed":
                action_data = {"evidence": evidence, "decision": "pass"}
                if event_type == FITTING_SAMPLE_FEISHU:
                    action_data["completion_method"] = "feishu_sample_group"
                actions[action] = {"status": "passed", "completed_at": when.isoformat().replace("+00:00", "Z"),
                                   "actor": actor, "data": action_data}
                checked.append(label)
        _complete(db, style, r, actor, when, data={**payload, "actions": actions, "confirmed_actions": checked})
    elif event_type == "agency_received":
        if (r.data or {}).get("agency_received_at"):
            raise WorkflowConflict("已有签收记录，不能覆盖计时起点")
        r.clock_started_at = when
        r.data = {**(r.data or {}), "agency_received_at": when.isoformat(timespec="microseconds").replace("+00:00", "Z"), "receipt_evidence": evidence}
    elif event_type == "images_returned":
        if not (r.data or {}).get("agency_received_at") or r.clock_started_at is None or when < r.clock_started_at:
            raise WorkflowConflict("请先核对摄影机构真实签收时间；返图不能早于签收")
        _complete(db, style, r, actor, when, data={**payload, "images_returned_at": when.isoformat(timespec="microseconds").replace("+00:00", "Z")})
    elif event_type == "visual_received":
        photo = node(db, style.id, "拍摄")
        # 目录完成没有秒级返图时刻，只比较其可信来源日期。
        directory_date = (photo.data or {}).get("photography_directory", {}).get("source_completion_date") if photo else None
        if (not photo or photo.status != "passed" or (photo.completed_at and when < photo.completed_at)
                or (not photo.completed_at and directory_date and when.astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat() < directory_date)):
            raise WorkflowConflict("视觉收图时间不能早于摄影返图")
        if r.clock_started_at is not None:
            raise WorkflowConflict("已有视觉收图记录，不能覆盖计时起点")
        r.clock_started_at = when
        r.data = {**(r.data or {}), "visual_received_at": when.isoformat(timespec="microseconds").replace("+00:00", "Z"), "receipt_evidence": evidence}
    elif event_type == "price_confirmed":
        try:
            price = Decimal(str(payload.get("price")))
        except (ValueError, InvalidOperation):
            raise WorkflowConflict("请填写有效定价")
        if not price.is_finite() or price <= 0 or price >= Decimal("1000000000000000") or price.as_tuple().exponent < -2:
            raise WorkflowConflict("价格必须是正数，最多两位小数")
        _step(db, style, "10-01", actor, when, evidence)
        _complete(db, style, r, actor, when, data={**payload, "price": str(price)})
    elif event_type == "qc_assigned":
        from jinbankuai.storage.qc_registration import validate_assignment
        qc, context = validate_assignment(db, style, payload, correcting=bool(correction))
        if correction and (correction["before"]["qc"] or {}).get("id") == qc["id"] and correction["before"]["evidence"] == evidence:
            raise WorkflowConflict("QC 负责人和分配依据均未变化，请核对要更正的内容")
        _complete(db, style, r, actor, when, data={**payload, "qc": qc, "purchase_context": context})
        if correction:
            open_node_tasks(db, style, SHIPMENT_QUALITY)
    elif event_type == "goods_arrived":
        r.data = {**(r.data or {}), "goods_arrived_at": when.isoformat(timespec="microseconds").replace("+00:00", "Z"), "arrival_evidence": evidence}
    r.revision += 1
    if not materials_correction:
        r.actor = actor
    style.local_updated_at = datetime.now(timezone.utc)
    log_source = "feishu_sample_group" if event_type == FITTING_SAMPLE_FEISHU else "business_event"
    db.add(JbkNodeLog(style_no=style.style_no, from_node=name, to_node=name, change_time=when,
                      source=log_source, operator=actor["id"], remark=f"{event_type}: {evidence}"))
    db.flush()
    open_node_tasks(db, style, name)
    reconcile(db, style)
    result = {"request_id": request_id, "style_no": style.style_no, "permanent_style_id": style.permanent_style_id,
              "event_type": event_type, "node": name, "status": r.status, "revision": r.revision,
              "occurred_at": when.isoformat(timespec="microseconds").replace("+00:00", "Z"), "actor": actor,
              "previous_node": previous_node, "current_node": style.current_node, "replayed": False, "evidence": evidence}
    if payload.get("decision") is not None:
        result["decision"] = payload["decision"]
    if payload.get("task_id") is not None:
        result["task_id"] = payload["task_id"]
    if event_type in COMPOSITE_APPROVAL.values() or event_type == FITTING_SAMPLE_FEISHU:
        result["confirmed_actions"] = r.data["confirmed_actions"]
    if event_type == FITTING_SAMPLE_FEISHU:
        result["confirmation_date"] = payload["confirmation_date"]
    if event_type == "qc_assigned":
        result["qc"] = r.data["qc"]
        result["purchase_context"] = r.data["purchase_context"]
    if correction:
        payload = {**payload, "correction": correction}
        result["correction_reason"] = correction["reason"]
    if event_type == "price_confirmed":
        result["price"] = r.data["price"]
    db.add(JbkWorkflowEvent(style_id=style.id, request_id=request_id, fingerprint=fingerprint, node=name,
                            event_type=event_type, revision=r.revision, occurred_at=when, actor=actor,
                            payload=payload, result=result))
    db.flush()
    return result


def public_data(data):
    """Keep submitted data, remarks and attachments out of the public workflow timeline."""
    if data is None:
        return None
    hidden = ("factory_supplier", "collection_receipt", "catalog_draft", "manual_upload", "materials_collection", "feishu_sample_evidence",
              "correction", "correction_reason", "materials_bound_style_no", "materials_receipt_edited")
    if "manual_upload" in data or "materials_collection" in data:
        hidden += ("fields",)
    return {key: value for key, value in data.items() if key not in hidden}


def snapshot_nodes(db, style, rows):
    from jinbankuai.config import get_settings
    from jinbankuai.storage.legacy_photography import directory_entered_at

    standards = dict(db.execute(select(JbkNodeDays.node_name, JbkNodeDays.hours)).tuples().all())
    now = datetime.now(timezone.utc)
    ship = rows.get(SHIPMENT_QUALITY)
    photo = rows.get("拍摄")
    expedite = bool(ship and (ship.data or {}).get("goods_arrived_at") and not (photo and photo.status == "passed"))
    items = []
    for spec in MAIN_NODES:
        r = rows.get(spec.name)
        standard = standards.get(spec.name)
        standard = int(standard) if standard is not None else None
        elapsed = max(0, (now - r.clock_started_at).total_seconds() / 3600) if r and r.clock_started_at else None
        active = r is not None and r.status == "active"
        items.append({"node_no": spec.no, "node": spec.name, "status": r.status if r else "pending",
                      "start_requirements": start_requirements(spec.name),
                      "revision": r.revision if r else None, "enter_time": directory_entered_at(r),
                      "clock_started_at": r.clock_started_at if r else None, "completed_at": r.completed_at if r else None,
                      "actor": r.actor if r else None, "data": public_data(r.data) if r else None,
                      "warning_hours": None, "standard_hours": standard,
                      "is_warning": False,
                      "is_overdue": bool(active and elapsed is not None and standard is not None and elapsed >= standard),
                      "expedite": expedite if spec.name == "拍摄" else False})
        if spec.name == "定价":
            settings = get_settings()
            items[-1]["can_correct"] = bool(
                r and r.status == "passed" and style.workflow_version == VERSION and style.permanent_style_id
                and style.flow_status != "已取消" and style.brand_code == settings.brand_code
                and settings.jinbankuai_write_enabled
            )
    return items


def snapshot(db, style, *, node_states=None):
    from jinbankuai.storage.legacy_photography import LEGACY_MARKER

    if node_states is None:
        node_states = states(db, style.id)
    rows = node_states
    if style.workflow_version != VERSION:
        rows = {name: row for name, row in rows.items()
                if not ((row.data or {}).get(LEGACY_MARKER) and row.status == "pending")}
    items = snapshot_nodes(db, style, rows)
    from jinbankuai.storage.purchase_barcode import LOG_UNAVAILABLE, purchase_log_accessible
    barcode = rows.get(BARCODE_PRINT)
    unavailable_sources = [LOG_UNAVAILABLE] if barcode and barcode.status == "active" and not purchase_log_accessible(db) else []
    legacy = [{"node": r.node, "status": r.status, "revision": r.revision, "entered_at": r.entered_at,
               "completed_at": r.completed_at, "actor": r.actor, "data": public_data(r.data)}
              for r in rows.values() if r.node not in NODE_BY_NAME]
    pending = {name: pending_start(db, style, name, node_states=node_states) for name in START_REQUIREMENTS}
    return {"workflow_version": style.workflow_version, "migration_required": style.workflow_version != VERSION,
            "legacy_workflow_nodes": legacy,
            "split_mapping_required": any(MERGED_HISTORY.get(old["node"]) not in rows for old in legacy),
            "transition_pending": pending,
            "nodes": items, "procurement_pending": pending["采购"],
            "forward_blockers": forward_blockers(db, style, node_states),
            "expedite_images": any(item["expedite"] for item in items),
            "unavailable_sources": unavailable_sources}

def on_steps_changed(db, style, name, operator=None):
    """只结算已存在的真实动作；没有启动事实时不补启动、不倒退。"""
    from jinbankuai.storage import task_open
    r = node(db, style.id, name)
    if r is None or r.status != "active" or forward_blockers(db, style):
        return
    if name == "采购" and not (r.data or {}).get("purchase_orders"):
        return
    if not steps_of(name) or not task_open.node_all_steps_done(db, style_no=style.style_no, node=name):
        return
    rows = list(db.scalars(select(JbkStyleStep).where(JbkStyleStep.style_no == style.style_no,
                                                     JbkStyleStep.node == name)))
    names = {s.name for s in steps_of(name)}
    actual = [x for x in rows if x.step in names]
    when = max((x.done_at for x in actual), default=None) if actual and all(x.done_at for x in actual) else None
    r.status, r.completed_at = "passed", when
    r.actor = {"id": operator, "name": None} if operator else None
    _settle(db, style, name)
    reconcile(db, style)


def purchase_observed(db, style, orders):
    """只读同步进来的有效首单事实，不按历史库存重开补单流程。"""
    if procurement_requirements(db, style) or forward_blockers(db, style):
        return False
    r = node(db, style.id, "采购")
    if r is None or r.status != "active":
        return False
    facts = [{"id": po.id, "po_no": po.po_no, "order_date": po.order_date.isoformat(), "qty": str(po.qty)}
             for po in orders if po.po_no and po.order_date and po.qty is not None and po.qty > 0]
    facts.sort(key=lambda fact: (fact["order_date"], fact["po_no"], fact["id"]))
    if not facts:
        return False
    r.data = {**(r.data or {}), "purchase_orders": facts}
    # 原单日期只保存在事实；完成时刻是本次真实识别时刻，不伪造原下单时间。
    when = datetime.now(timezone.utc)
    _complete(db, style, r, {"id": "system:purchase_order", "name": "系统采购单核验"}, when)
    r.revision += 1
    db.add(JbkNodeLog(style_no=style.style_no, from_node="采购", to_node="采购", change_time=when,
                      source="purchase_observation", operator="system:purchase_order", remark="有效采购单确认完成采购"))
    reconcile(db, style)
    return True

def timeline(db, base_items, *, node_states, workflow_nodes, step_rows, documents, owner_config):
    """新流程的状态、时钟、人员分别取自己的事实；只保留买手/选款原审计展示。"""
    from jinbankuai.storage.models import JbkPerson, JbkStepOwner
    from jinbankuai.domain.flow import STAGE_BY_NO, documents_of
    step_state = {(r.node, r.step): r for r in step_rows}
    snapshot_by_node = {n["node"]: n for n in workflow_nodes}
    node_contacts = {}
    for name, open_id, person, avatar in db.execute(
        select(JbkStepOwner.node, JbkStepOwner.open_id, JbkPerson.name, JbkPerson.avatar_url)
        .outerjoin(JbkPerson, JbkPerson.open_id == JbkStepOwner.open_id)
        .where(JbkStepOwner.scope == "default", JbkStepOwner.step_code.is_(None), JbkStepOwner.open_id != "")
        .order_by(JbkStepOwner.id)
    ):
        node_contacts.setdefault(name, {}).setdefault(open_id, {
            "id": open_id, "id_type": "open_id", "name": person, "avatar_url": avatar,
        })
    out = []
    for spec in sorted(MAIN_NODES, key=lambda n: node_order(n.name)):
        base = next((n for n in base_items if n["node_name"] == spec.name), {})
        if spec.no in ("01", "02") and base:
            out.append(base)
            continue
        r = node_states.get(spec.name)
        public = snapshot_by_node[spec.name]
        status = {"passed": "done", "rejected": "failed", "active": "current"}.get(r.status, "pending") if r else "pending"
        clock = r.clock_started_at if r else None
        end = r.completed_at if r and status == "done" else datetime.now(timezone.utc)
        sample_evidence = (r.data or {}).get(PHOTO_SAMPLE_SOURCE) if r and status == "done" else None
        completion_precision = sample_evidence.get("time_precision") if sample_evidence else None
        # 已完成但真实结束时间未知（目录只识别存在）时，不用识别时刻合成耗时。
        hours = max(0, int((end - clock).total_seconds() // 3600)) if clock and end and completion_precision != "date" else None
        standard = public["standard_hours"]
        owners = (_shipment_owners(node_states.get(QC_REGISTRATION)) if spec.name == SHIPMENT_QUALITY
                  else list(node_contacts.get(spec.name, {}).values()))
        steps = []
        for s in steps_of(spec.name):
            own = step_state.get((spec.name, s.name))
            configured = owner_config.get(s.code, {})
            steps.append({"code": s.code, "name": s.name, "kind": s.kind, "stage": s.stage,
                          "status": own.status if own else "待处理", "done_at": own.done_at if own else None,
                          "operator": own.operator if own else None, "remark": own.remark if own else None,
                          "owners": configured.get("owners") or [], "owner_source": configured.get("source", "none"),
                          "owner_configurable": s.owner_configurable})
        docs = [{"code": d.code, "name": d.name, "doc_no": documents[d.code].doc_no if d.code in documents else None,
                 "data": documents[d.code].data if d.code in documents else None,
                 "exists": d.code in documents} for d in documents_of(spec.name)]
        out.append({"node_no": spec.no, "node_name": spec.name, "stage": spec.stage,
                    "stage_name": STAGE_BY_NO[spec.stage].name, "phase": "front" if spec.stage in ("S1", "S2") else "back",
                    "lane": spec.lane, "branch_from": spec.branch_from or None, "join_to": spec.join_to or None,
                    "start_requirements": start_requirements(spec.name),
                    "kind": spec.kind, "source": spec.source, "status": status,
                    "done_source": (PHOTO_SAMPLE_SOURCE if sample_evidence else
                                    "completion_directory" if (r.data or {}).get("completed_directory") else
                                    "photography_directory" if (r.data or {}).get("photography_directory") else
                                    "product_archive" if (r.data or {}).get("product_archive") else
                                    "inventory_available" if (r.data or {}).get("stock_evidence") else
                                    "purchase_order" if (r.data or {}).get("purchase_orders") else
                                    "purchase_edit_log" if (r.data or {}).get("barcode_evidence") else
                                    "feishu_sample_group" if (r.data or {}).get("feishu_sample_evidence") else "business_event")
                                   if r and r.status in ("passed", "rejected") else None,
                    "enter_time": r.entered_at if r else None, "clock_started_at": clock,
                    "leave_time": r.completed_at if r else None, "operator": (r.actor or {}).get("id") if r else None,
                    "completion_time_precision": completion_precision,
                    "actor": r.actor if r else None, "workflow_revision": r.revision if r else None,
                    "hours": hours, "days": hours // 24 if hours is not None else None,
                    "standard_hours": standard, "overdue_hours": hours - standard if hours is not None and standard is not None else None,
                    "is_stuck": public["is_overdue"],
                    "is_warning": public["is_warning"], "expedite": public["expedite"],
                    "owner": shipment_owner_name(owners) if spec.name == SHIPMENT_QUALITY else None,
                    "owners": owners, "steps": steps, "documents": docs,
                    "migration_pending": False, "workflow_version": VERSION})
    return out
