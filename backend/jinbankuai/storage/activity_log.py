"""Read business facts and system activity without copying history into another table."""
from sqlalchemy import BigInteger, String, and_, case, cast, func, literal, or_, select, union_all
from sqlalchemy.orm import aliased

from jinbankuai.domain.flow import LEGACY_MAP, NODE_BY_NAME, ORDER_APPROVAL, PHOTO_SAMPLE, PHOTO_SAMPLE_SOURCE, QC_REGISTRATION, STEPS, STEP_BY_CODE, node_order
from jinbankuai.storage.meeting_workflow import EVENT_NODES
from jinbankuai.storage.models import (
    JbkArchiveRequest, JbkBuyerSource, JbkBuyerStyleLink, JbkBuyerSubmission, JbkIdentityClaim,
    JbkNodeLog, JbkOperationLog, JbkPerson, JbkPickingDecision, JbkStyle, JbkStyleBinding, JbkTask, JbkWorkflowEvent,
)


NODE_MODULE = {
    "资料收集": "materials", ORDER_APPROVAL: "review", "三方审版": "review",
    QC_REGISTRATION: "qc", "定价": "pricing", "判断要不要": "picking", "买手收板": "buyer",
    "建档": "archive",
}
NODE_ALIASES = {alias: name for alias, name in LEGACY_MAP.items() if alias not in NODE_BY_NAME}
NODE_SEARCH_NAMES = {"买手收板": "买手选款", "判断要不要": "商品组选款", "审版": "初次审核"}
STEP_NAMES = sorted({"资料收集", "材质确认", *(s.name for s in STEPS)})
STEP_RESULTS = ("待处理", "待启动", "处理中", "已完成", "通过", "未通过", "跳过")
EVENT_LABELS = {
    "materials_from_feishu": "从飞书收集资料",
    "materials_corrected": "更正资料收集",
    "materials_factory_changed": "更换工厂",
    "internal_review": "提交下单审批",
    "third_party_review": "提交三方审版",
    "qc_assigned": "登记 QC",
    "price_confirmed": "确认定价",
    "fitting_sample_confirmed": "确认试穿与签样",
    "fitting_sample_from_feishu": "从飞书核验确认样",
    "shipment_quality_confirmed": "确认出货与质检",
    "goods_arrived": "登记大货到货",
    "agency_received": "登记摄影签收",
    "images_returned": "登记摄影返图",
    "visual_received": "登记视觉收图",
}
REQUEST_LABELS = {
    "auth.feishu_login": "飞书登录", "auth.dev_login": "测试账号登录", "auth.logout": "退出登录",
    "workflow.adopt": "核对历史款接入新版流程", "workflow.event": "提交流程结果",
    "qc_registration.assign": "登记 QC", "review_conclusion.decide": "提交下单审批",
    "materials.import": "导入 Excel", "materials.manual": "手工提交资料",
    "archive.save": "保存建档", "node.move": "更新流程节点", "node.batch": "批量更新节点",
    "step.update": "更新小环节", "step.applied": "批量更新小环节", "step.batch": "批量更新小环节",
    "document.update": "登记单据", "document.applied": "导入单据", "style.applied": "导入款信息",
    "import.steps": "导入小环节", "import.documents": "导入单据", "import.styles": "导入款信息",
    "step.owners": "设置单款步骤负责人", "style.owners": "设置单款负责人",
    "flow.owners": "设置默认步骤负责人", "flow.node_owners": "设置环节负责人",
    "picking.decide": "同意选款", "picking.applied": "同意选款", "picking.confirm": "确认款身份",
    "picking.operations_mark": "确认运营标记", "picking.operations_applied": "确认运营标记",
    "identity.bind": "绑定正式款号", "identity.release": "撤回款身份认领",
    "task.approve": "办理待办", "task.complete": "处理待办", "task.link": "关联历史待办",
    "link_task_step": "关联历史待办",
    "buyer.create": "保存提报草稿", "buyer.edit": "编辑提报草稿", "buyer.delete": "删除提报草稿",
    "buyer.copy": "复制提报草稿", "buyer.submit": "提交买手提报", "buyer.revise": "修改已提交提报",
    "buyer.media": "上传买手提报图片",
    "purchase.create": "Excel 新增采购需求", "purchase.upload": "上传采购审核附件",
    "purchase.submit": "整单初审采购需求", "purchase.confirm": "逐行采购确认",
    "purchase_demand.review": "历史采购需求审核",
    "buyer.assign_owner": "改派提报负责人", "buyer.owner_assigned": "改派提报负责人",
    "materials.factory": "更换工厂",
    "picking.operations_cancel": "取消运营标记", "picking.operations_cancelled": "取消运营标记",
}
REQUEST_MODULES = {
    "qc_registration.assign": "qc", "review_conclusion.decide": "review",
    "materials.import": "materials", "materials.manual": "materials", "materials.factory": "materials",
    "picking.operations_cancel": "picking", "picking.operations_cancelled": "picking",
    "archive.save": "archive", "identity.bind": "archive", "identity.release": "archive",
    "picking.decide": "picking", "picking.applied": "picking", "picking.confirm": "picking",
    "picking.operations_mark": "picking", "picking.operations_applied": "picking",
    "flow.owners": "settings", "flow.node_owners": "settings", "step.owners": "settings", "style.owners": "settings",
    **{key: "buyer" for key in REQUEST_LABELS if key.startswith("buyer.")},
}
STYLE_REQUESTS = (
    "workflow.adopt", "workflow.event", "archive.save", "node.move", "step.update", "document.update",
    "step.owners", "style.owners", "step.applied", "document.applied", "style.applied",
)
IDENTITY_REQUESTS = ("materials.factory", "materials.import", "materials.manual", "qc_registration.assign", "review_conclusion.decide", "identity.bind", "identity.release")
TASK_REQUESTS = ("task.approve", "task.complete", "task.link", "link_task_step")
# Successful requests to these entry points already have a durable business record. Keep
# the request only if it failed; replays are not a second completion.
FACT_REQUESTS = (
    "materials.import", "materials.manual", "workflow.event", "workflow.adopt", "qc_registration.assign",
    "review_conclusion.decide", "task.approve", "task.complete", "task.link", "picking.decide",
    "picking.operations_mark", "picking.operations_cancel", "materials.factory", "buyer.assign_owner",
    "buyer.submit", "archive.save", "identity.bind", "identity.release", "node.move", "node.batch",
)
BATCH_REQUESTS = ("step.batch", "import.steps", "import.documents", "import.styles")
NODE_ORDERS = {name: node_order(name) for name in NODE_BY_NAME}
OBSERVED_NODES = {
    "inventory_observation": "按库存完成上架",
    "purchase_inbound_observation": "按采购入库记录完成上架",
    "purchase_observation": "核验采购单并完成采购",
    "product_archive": "核验商品档案",
    PHOTO_SAMPLE_SOURCE: "核验样品表并记录拍照样到样",
    "photography_directory": "核验摄影目录并完成拍摄",
    "completion_directory": "核验完成目录并完成视觉制作",
    "purchase_edit_log": "核验采购单摘要并完成条码预打",
    "inventory": "同步入库记录",
    "jst": "同步聚水潭入库记录",
    "purchase_order": "同步采购单记录",
    "feishu_task": "同步飞书任务完成记录",
    "product_db": "同步商品档案记录",
    "feishu": "同步飞书流程记录",
}

# Timeline backfills use the original business date. They do not prove who performed an action.
HISTORY_SOURCES = {
    "feishu_task": "飞书历史", "purchase_order": "采购单历史", "inventory": "库存历史", "jst": "聚水潭历史",
}

# Only expose fixed descriptions of the rules, never remarks, payloads or file locations.
NODE_BASIS = {
    "inventory_observation": "货号匹配且库存可用数大于零",
    "purchase_inbound_observation": "匹配到有效的采购入库记录",
    "purchase_observation": "匹配到有效采购单",
    "product_archive": "商品档案中存在本款的有效记录",
    PHOTO_SAMPLE_SOURCE: "样品表中记录了本款到样时间",
    "photography_directory": "摄影目录中存在本款返图",
    "completion_directory": "视觉完成目录中存在本款记录",
    "purchase_edit_log": "采购首单摘要新增已打标记",
    "inventory": "历史库存单据日期",
    "jst": "聚水潭首次采购入库日期",
    "purchase_order": "历史采购单的最早下单日期",
    "feishu_task": "飞书历史任务的完成时间",
    "product_db": "商品档案同步记录",
    "feishu": "飞书流程同步记录",
    "workflow_v2": "已满足环节启动条件",
    "auto": "当前环节已满足自动流转条件",
    "business": "对应业务已完成，关联待办自动结算",
}


def _named(mapping, expr, default=None):
    return case(mapping, value=expr, else_=default)


def _by_identity(identity):
    """Only join to a unique existing identity. Never assign an ambiguous old record."""
    subject = aliased(JbkStyle)
    return select(func.min(subject.id)).where(subject.permanent_style_id == identity).having(
        func.count() == 1
    ).correlate_except(subject).scalar_subquery()


def _by_linked_identity(identity):
    subject, link = aliased(JbkStyle), aliased(JbkBuyerStyleLink)
    return select(func.min(subject.id)).join(link, link.style_no == subject.style_no).where(
        link.permanent_style_id == identity,
        or_(subject.permanent_style_id.is_(None), subject.permanent_style_id == identity),
    ).having(func.count(func.distinct(subject.id)) == 1).correlate_except(subject, link).scalar_subquery()


def _by_identity_ref(reference):
    identity = case((reference.op("~*")(
        r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"
    ), func.lower(reference)), else_=reference)
    return func.coalesce(_by_identity(identity), _by_linked_identity(identity))


def _by_style_no(style_no):
    subject = aliased(JbkStyle)
    return select(subject.id).where(subject.style_no == style_no).correlate_except(subject).scalar_subquery()


def _user_account(account):
    return or_(and_(account.startswith("ou_", autoescape=True), func.length(account) > 3),
               and_(account.startswith("dev_test:", autoescape=True), func.length(account) > 9))


def _account_execution(account):
    # Authenticated writes carry an open ID. A name alone in an old request is not sufficient.
    return case(
        (account.startswith("system:"), "automatic"),
        (_user_account(account), "manual"),
        else_="unknown",
    )


def _named_operator(operator):
    # Archive and identity ledgers store the session name (or ID) in a single operator column.
    return and_(operator.is_not(None), func.lower(func.trim(operator)).not_in((
        "", "系统", "未知", "匿名", "—", "system", "unknown", "anonymous", "simulation", "ou_", "dev_test:",
    )), ~operator.startswith("on_", autoescape=True), ~operator.startswith("oc_", autoescape=True))


def _ledger_execution(operator):
    return case((operator.startswith("system:"), "automatic"), (_named_operator(operator), "manual"),
                else_="unknown")


def _operator_name(operator, person):
    return case((_user_account(operator), person.name), else_=operator)


def _trigger_name(triggered, operator, person):
    return case((and_(triggered, _named_operator(operator), ~operator.startswith("system:")),
                 _operator_name(operator, person)))


def _entry(prefix, pk, when, action, label, *, actors, node=None, step=None, module=None,
           execution=None, trigger_name=None, execution_basis=None,
           system=False, subject=False, identity=None, reference=None, outcome=None, source=None, move=(None, None)):
    def string(value):
        return cast(value, String) if hasattr(value, "compile") else literal(value, String)

    def normalized(value):
        return _named(NODE_ALIASES, value, value) if hasattr(value, "compile") else value

    node = normalized(node)
    if execution is None:
        execution = _account_execution(actors[0]) if actors[0] is not None else _ledger_execution(actors[1])
    return select(
        func.concat(prefix, ":", pk).label("id"), when.label("created_at"),
        string(action).label("action"), string(label).label("label"),
        string(None if system else module if module is not None else _named(NODE_MODULE, node, "workflow")).label("module"),
        string(actors[0]).label("operator_open_id"), string(actors[1]).label("operator_name"),
        (JbkStyle.id if subject else cast(None, BigInteger)).label("style_id"),
        (JbkStyle.style_no if subject else literal(None, String)).label("style_no"),
        string(func.coalesce(JbkStyle.permanent_style_id, identity) if subject and identity is not None
               else JbkStyle.permanent_style_id if subject else identity).label("permanent_style_id"),
        string(reference).label("reference"), string(node).label("node"), string(step).label("step"),
        string(normalized(move[0])).label("from_node"), string(normalized(move[1])).label("to_node"),
        string(outcome).label("outcome"), string(source).label("source"),
        string(execution).label("execution_type"), string(trigger_name).label("trigger_name"),
        string(execution_basis).label("execution_basis"),
    )


def _workflow_entries():
    e = JbkWorkflowEvent
    actor = e.actor["id"].astext
    manual = e.payload["materials_collection"]["source"].astext == "manual"
    materials_label = case((manual, "手工提交资料"), else_="导入 Excel")
    # Existing rows have no reliable before value.
    moved = and_(e.result.has_key("previous_node"),
                 e.result["previous_node"].astext.is_distinct_from(e.result["current_node"].astext))
    outcome = _named({"passed": "已完成", "rejected": "未通过", "active": "已登记"}, e.result["status"].astext)
    return _entry(
        "event", e.id, e.recorded_at, e.event_type,
        _named({**EVENT_LABELS, "materials_imported": materials_label,
                "internal_review": case((e.payload.has_key("correction"), "更正下单审批"), else_=EVENT_LABELS["internal_review"]),
                "price_confirmed": case((e.payload.has_key("correction"), "更正定价"), else_=EVENT_LABELS["price_confirmed"]),
                "qc_assigned": case((e.payload.has_key("correction"), "更正 QC 负责人"), else_=EVENT_LABELS["qc_assigned"])},
               e.event_type, "记录流程结果"),
        actors=(actor, e.actor["name"].astext), node=e.node, subject=True,
        reference=case((e.event_type == "materials_corrected", e.payload["correction"]["previous_style_no"].astext)),
        move=(case((moved, e.result["previous_node"].astext)), case((moved, e.result["current_node"].astext))),
        outcome=case((e.event_type == "materials_factory_changed", "已更换"), else_=outcome),
        source=case((actor.startswith("system:"), "系统核验"), else_="业务记录"),
        execution_basis=_named({"system:feishu_materials": "飞书资料群中收到本款资料",
                                "system:feishu_sample": "飞书群中核验到本款确认样记录"}, actor),
    ).select_from(e).join(JbkStyle, JbkStyle.id == e.style_id)


def _node_entries():
    n = JbkNodeLog
    person = aliased(JbkPerson)
    before = _named(NODE_ALIASES, n.from_node, n.from_node)
    after = _named(NODE_ALIASES, n.to_node, n.to_node)
    changed = and_(after.is_not(None), after.is_distinct_from(before))
    synced = n.source.in_(tuple(OBSERVED_NODES))
    branch_start = and_(n.source == "auto", n.remark.contains("并行启动"))
    # The timeline rebuild used the task owner, which is not evidence that they did the work.
    history = n.source.in_(tuple(HISTORY_SOURCES))
    # Legacy archive saves generated up to two "manual" hops. Match their durable save as well
    # as the exact transition so a user-entered remark cannot relabel a manual move.
    a = JbkArchiveRequest
    saves = select(a.style_no, a.created_at, a.operator).where(a.node_moved.is_(True)).distinct().subquery()
    archive_hop = saves.c.style_no.is_not(None)
    triggered = or_(n.source.in_(("auto", "business")), archive_hop)
    system = or_(synced, triggered, n.source == "workflow_v2", n.operator.startswith("system:"))
    manual = and_(~archive_hop, n.source.in_(("manual", "import", "task_complete", "task_cancel", "workflow_adopt")))
    execution = case((history, "history"), (system, "automatic"),
                     (and_(manual, _named_operator(n.operator)), "manual"), else_="unknown")
    name = _operator_name(n.operator, person)
    # Automatic advancement / settlement can retain a preceding user's name or ID.
    # Never infer the trigger from the task owner.
    trigger = _trigger_name(triggered, n.operator, person)
    cancelled = or_(n.source == "task_cancel", and_(n.source == "manual", n.to_node.is_(None)))
    completed = or_(n.source == "task_complete", and_(
        n.source == "manual", n.from_node == n.to_node, n.remark == "任务已完成",
    ))
    task = or_(cancelled, completed, n.source == "business")
    label = _named({
        **OBSERVED_NODES, "workflow_v2": "自动开启环节", "workflow_adopt": "核对历史款接入新版流程",
        "business": "自动结算待办",
    }, n.source, case(
        (cancelled, "取消待办"), (completed, "完成待办"), (branch_start, "自动开启并行环节"),
        (changed, "变更流程节点"), (n.source == "auto", "自动结算环节"),
        else_="更新环节记录",
    ))
    # A Feishu timeline row used the task owner, not the person who actually did the work.
    # A stock / purchase history row is evidence, not a workflow transition.
    sample_observed = n.source == PHOTO_SAMPLE_SOURCE
    show_move = and_(changed, or_(sample_observed, ~func.coalesce(or_(synced, branch_start), False)),
                     n.source.is_distinct_from("workflow_v2"))
    from_order = _named(NODE_ORDERS, before)
    to_order = _named(NODE_ORDERS, after)
    transition = case(
        (n.source == "workflow_adopt", label),
        (sample_observed, label),
        (and_(show_move, to_order < from_order), "打回节点"),
        (and_(show_move, to_order > from_order), "推进节点"),
        else_=label,
    )
    return _entry(
        "node", n.id, n.change_time, n.source, transition,
        actors=(case((and_(manual, n.operator.startswith("ou_", autoescape=True)), n.operator)),
                case((history, None), (system, "系统"), (manual, name))),
        execution=execution, trigger_name=trigger,
        execution_basis=case((archive_hop, "建档保存后按流程自动推进"),
                             (branch_start, "前序环节完成，满足并行启动条件"), else_=_named(NODE_BASIS, n.source)),
        node=case((sample_observed, PHOTO_SAMPLE), else_=func.coalesce(n.to_node, n.from_node)), subject=True,
        module=case((task, "tasks"), else_=_named(NODE_MODULE, func.coalesce(after, before), "workflow")),
        move=(case((show_move, n.from_node)), case((show_move, n.to_node))),
        outcome=case((cancelled, "已取消"), (completed, "已完成"),
                     (n.source.in_(("business", "inventory_observation", "purchase_inbound_observation",
                                    "purchase_observation", "product_archive",
                                    PHOTO_SAMPLE_SOURCE, "photography_directory", "completion_directory", "purchase_edit_log")), "已完成"),
                     (show_move, "已更新")),
        source=_named(HISTORY_SOURCES, n.source, case((system, "系统记录"), else_="节点记录")),
    ).select_from(n).outerjoin(JbkStyle, JbkStyle.style_no == n.style_no).outerjoin(
        person, person.open_id == n.operator
    ).outerjoin(saves, and_(
        n.source == "manual", n.style_no == saves.c.style_no, n.change_time == saves.c.created_at,
        n.operator.is_not_distinct_from(saves.c.operator),
        or_(and_(n.to_node == "建档", n.from_node.is_distinct_from("建档"), n.remark == "建档保存（补建档）"),
            and_(n.from_node == "建档", n.to_node == "采购", n.remark == "建档保存，推进到采购")),
    )).where(
        # These are companion logs for a workflow event (shown with its recorded actor instead).
        func.coalesce(n.source, "").not_in(("business_event", "feishu_sample_group")),
        or_(n.source.is_distinct_from("jst"), n.to_node.is_distinct_from("销售")),
        or_(n.source.is_distinct_from("jst"), ~func.coalesce(n.remark.startswith("聚水潭销售"), False)),
    )


def _business_ledgers():
    p, b, a, i, binding = JbkPickingDecision, JbkBuyerSubmission, JbkArchiveRequest, JbkIdentityClaim, JbkStyleBinding
    # save_archive writes a claim as a side effect. A release always has its own user action,
    # even if its user-supplied reason happens to be the same as the fixed archive marker.
    claim_person = aliased(JbkPerson)
    archive_claim = and_(i.action == "claim", i.reason.in_(("建档", "正式建档")))
    durable_decision = select(JbkOperationLog.id).where(
        JbkOperationLog.action == "picking.applied", JbkOperationLog.target == p.source_record_uuid,
        JbkOperationLog.detail["decision_request_id"].astext == p.request_id,
    ).exists()
    return [
        _entry("picking", p.id, p.decided_at, "picking.decide", "同意选款",
               actors=(p.actor_open_id, p.actor_name), module="picking", node="判断要不要",
               subject=True, identity=p.permanent_style_id, reference=p.source_record_uuid,
               outcome="已通过", source="业务记录")
        .select_from(p).outerjoin(JbkStyle, JbkStyle.id == func.coalesce(
            _by_style_no(p.style_no), _by_identity_ref(p.permanent_style_id))).where(~durable_decision),
        _entry("submission", b.id, b.submitted_at, "buyer.submit", "提交买手提报",
               actors=(b.submitted_open_id, b.submitted_name), module="buyer", node="买手收板",
               subject=True, identity=b.permanent_style_id, reference=b.draft_uuid,
               outcome="已提交", source="业务记录")
        .select_from(b).outerjoin(JbkStyle, JbkStyle.id == _by_identity_ref(b.permanent_style_id))
        .where(b.submitted_at.is_not(None)),
        _entry("archive", a.id, a.created_at, "archive.save", "保存建档", actors=(None, a.operator),
               module="archive", node="建档", subject=True, identity=a.permanent_style_id, reference=a.style_no,
               outcome="已保存", source="业务记录")
        .select_from(a).outerjoin(JbkStyle, JbkStyle.id == func.coalesce(
            _by_style_no(a.style_no), _by_identity_ref(a.permanent_style_id))),
        _entry("identity", i.id, i.created_at, func.concat("identity.", i.action),
               case((i.action == "release", "撤回款身份认领"), else_="认领款身份"),
               actors=(None, case((archive_claim, "系统"), else_=_operator_name(i.operator, claim_person))),
               execution=case((archive_claim, "automatic"), (i.action == "release", _ledger_execution(i.operator)),
                              else_="unknown"),
               trigger_name=_trigger_name(archive_claim, i.operator, claim_person),
               execution_basis=case((archive_claim, "保存建档时自动关联永久身份号")),
               module="archive", subject=True, identity=i.permanent_style_id,
               reference=func.coalesce(i.style_no, i.previous_style_no), outcome="已记录", source="业务记录")
        .select_from(i).outerjoin(claim_person, claim_person.open_id == i.operator).outerjoin(JbkStyle, JbkStyle.id == func.coalesce(
            _by_style_no(func.coalesce(i.style_no, i.previous_style_no)), _by_identity_ref(i.permanent_style_id))),
        _entry("binding", binding.id, binding.created_at, "identity.bind", "绑定正式款号",
               actors=(None, binding.operator), module="archive", subject=True, identity=binding.permanent_style_id,
               reference=binding.style_no, outcome="已绑定", source="业务记录")
        .select_from(binding).outerjoin(JbkStyle, JbkStyle.id == _by_style_no(binding.style_no))
        .where(binding.action == "bind"),
    ]


def _request_entries(*, system):
    log = JbkOperationLog
    success = log.status_code.between(200, 299)
    auth_path = or_(log.path.startswith("/api/auth/"), log.path.startswith("/api/jinbankuai/auth/"))
    http_system = or_(auth_path, ~log.path.startswith("/api/jinbankuai/") & log.action.is_distinct_from("link_task_step"))
    action = case(
        (and_(auth_path, log.path.endswith("/dev-login")), "auth.dev_login"),
        (and_(auth_path, log.path.endswith("/logout")), "auth.logout"),
        (and_(auth_path, log.path.endswith("/feishu/callback")), "auth.feishu_login"),
        (and_(log.action == "http.owners", log.path.startswith("/api/jinbankuai/flow/nodes/")), "flow.node_owners"),
        (and_(log.action == "http.submit", log.path.startswith("/api/jinbankuai/buyer-submissions/")), "buyer.submit"),
        (and_(log.action == "http.buyer-submissions", log.path == "/api/jinbankuai/buyer-submissions"), "buyer.create"),
        (and_(log.action == "http.media", log.path == "/api/jinbankuai/buyer-submissions/media"), "buyer.media"),
        (and_(log.action == "http.copy", log.path.startswith("/api/jinbankuai/buyer-submissions/")), "buyer.copy"),
        (and_(log.action == "http.revise", log.path.startswith("/api/jinbankuai/buyer-submissions/")), "buyer.revise"),
        (and_(log.method == "PATCH", log.path.op("~")(r"^/api/jinbankuai/buyer-submissions/[^/]+$")), "buyer.edit"),
        (and_(log.method == "DELETE", log.path.op("~")(r"^/api/jinbankuai/buyer-submissions/[^/]+$")), "buyer.delete"),
        (and_(log.action == "http.bind-style", log.path.startswith("/api/jinbankuai/buyer-style-links/")), "identity.bind"),
        else_=log.action,
    )
    event_type = func.coalesce(log.detail["event_type"].astext, log.detail["request"]["event_type"].astext)
    labels = case(
        (action == "workflow.event", _named(EVENT_LABELS, event_type, REQUEST_LABELS["workflow.event"])),
        else_=_named(REQUEST_LABELS, action, case((auth_path, "登录相关请求"), else_="系统请求" if system else "业务请求")),
    )
    outcome = case(
        (and_(action == "auth.feishu_login", log.status_code == 302), "已登录"),
        (and_(action == "auth.dev_login", success), "已登录"),
        (and_(action == "auth.logout", success, log.operator_open_id.is_not(None)), "已退出"),
        (and_(action == "auth.logout", success), "无有效会话"),
        (log.status_code == 401, "会话无效"),
        (log.status_code == 403, "请求被拒绝"),
        (log.status_code >= 400, "请求失败"),
        (success, "请求成功"),
    )
    if system:
        # Older path-only login audits didn't capture the account that the callback authorized.
        has_auth_actor = or_(~auth_path, log.action.in_(("auth.feishu_login", "auth.dev_login", "auth.logout")))
        return _entry("request", log.id, log.created_at, action, labels, system=True,
                      actors=(case((has_auth_actor, log.operator_open_id)), case((has_auth_actor, log.operator_name))),
                      outcome=outcome, source="系统记录"
                      ).select_from(log).where(http_system)

    target = func.coalesce(log.target, case(
        (action == "buyer.submit", func.split_part(log.path, "/", 5)),
        (action.in_(("buyer.edit", "buyer.revise", "buyer.delete")), func.split_part(log.path, "/", 5)),
        (action == "flow.node_owners", func.split_part(log.path, "/", 6)),
        (action == "identity.bind", func.split_part(log.path, "/", 5)),
    ))
    task_target = case((action == "link_task_step", func.substr(target, 6)), else_=target)
    task_id = case((task_target.op("~")(r"^[0-9]{1,18}$"), cast(task_target, BigInteger)))
    raw_style = case((action.in_(STYLE_REQUESTS) | log.path.endswith("/materials/import"), target),
                     (action == "link_task_step", log.detail["style_no"].astext))
    reference_identity = case((action.in_(IDENTITY_REQUESTS) & ~log.path.endswith("/materials/import"), target))
    identity = func.coalesce(log.detail["audit_permanent_style_id"].astext, reference_identity,
                             JbkBuyerSubmission.permanent_style_id, JbkBuyerStyleLink.permanent_style_id)
    stored_id = log.detail["audit_style_id"].astext
    style_id = func.coalesce(
        case((stored_id.op("~")(r"^[0-9]{1,18}$"), cast(stored_id, BigInteger))),
        _by_style_no(func.coalesce(JbkTask.style_no, raw_style)),
        _by_identity_ref(func.coalesce(identity, case((action.in_(STYLE_REQUESTS), target)))),
    )
    requested_step = func.coalesce(log.detail["step"].astext, log.detail["request"]["step"].astext)
    request_step = case(
        (and_(action.in_(("task.approve", "task.complete", "task.link", "link_task_step")), JbkTask.step.in_(STEP_NAMES)), JbkTask.step),
        (and_(action.in_(("step.update", "step.applied", "flow.owners", "step.owners")), requested_step.in_(STEP_NAMES)), requested_step),
        (action == "flow.owners", _named({code: step.name for code, step in STEP_BY_CODE.items()}, target)),
    )
    request_status = log.detail["status"].astext
    supplied_node = func.coalesce(log.detail["node"].astext, log.detail["request"]["node"].astext)
    request_node = func.coalesce(
        JbkTask.node, case((supplied_node.in_(tuple(NODE_BY_NAME) + tuple(NODE_ALIASES)), supplied_node)),
        case(
            (action == "flow.node_owners", _named({n.no: name for name, n in NODE_BY_NAME.items()}, target)),
            (action == "flow.owners", _named({code: step.node for code, step in STEP_BY_CODE.items()}, target)),
            (action == "workflow.event", _named(EVENT_NODES, event_type)),
            (action == "qc_registration.assign", QC_REGISTRATION),
            (action == "review_conclusion.decide", ORDER_APPROVAL),
            (action.in_(("materials.import", "materials.manual", "materials.factory")), "资料收集"),
            (_named(REQUEST_MODULES, action) == "picking", "判断要不要"),
        ),
    )
    module = _named(REQUEST_MODULES, action, case(
        (action.in_(TASK_REQUESTS), "tasks"),
        (and_(action.in_(("step.update", "step.applied")), request_step == "资料收集"), "materials"),
        else_=_named(NODE_MODULE, _named(NODE_ALIASES, request_node, request_node), "workflow"),
    ))
    return _entry(
        "request", log.id, log.created_at, action, labels, module=module, node=request_node, step=request_step,
        actors=(log.operator_open_id, log.operator_name), subject=True, identity=identity, reference=target,
        # The durable task-link row records only the login name and an explicit manual source.
        execution=case((and_(log.action == "link_task_step", log.detail["source"].astext == "manual",
                             log.operator_open_id.is_(None)), _ledger_execution(log.operator_name)),
                       else_=_account_execution(log.operator_open_id)),
        outcome=case(
            (and_(success, action == "picking.applied"), "已通过"),
            (and_(success, action == "picking.operations_applied"), "已保存"),
            (and_(success, action == "picking.operations_cancelled"), "已取消"),
            (and_(success, action == "buyer.owner_assigned"), "已改派"),
            (and_(success, action.in_(("step.update", "step.applied")), request_status.in_(STEP_RESULTS)), request_status),
            (and_(success, action.in_(("step.applied", "document.applied", "style.applied", "document.update",
                                      "flow.owners", "flow.node_owners", "step.owners"))), "已保存"),
            else_=outcome,
        ),
        source="操作记录",
        move=(case((action == "picking.applied", log.detail["from_node"].astext)),
              case((action == "picking.applied", log.detail["to_node"].astext))),
    ).select_from(log).outerjoin(JbkTask, and_(action.in_(TASK_REQUESTS), JbkTask.id == task_id)).outerjoin(
        JbkBuyerSubmission, and_(action.in_(("buyer.create", "buyer.edit", "buyer.revise", "buyer.submit", "buyer.copy",
                                            "buyer.assign_owner", "buyer.owner_assigned")),
                                 JbkBuyerSubmission.draft_uuid == target)
    ).outerjoin(JbkBuyerSource, and_(action.in_(("picking.confirm", "picking.decide", "picking.operations_mark",
                                               "picking.operations_applied", "picking.operations_cancel",
                                               "picking.operations_cancelled")),
                                    JbkBuyerSource.source_record_uuid == target)).outerjoin(
        JbkBuyerStyleLink, JbkBuyerStyleLink.source_key == JbkBuyerSource.source_key
    ).outerjoin(JbkStyle, JbkStyle.id == style_id).where(
        ~http_system,
        or_(~func.coalesce(action.in_(FACT_REQUESTS), False), ~func.coalesce(success, False)),
        # Successful aggregate imports/edits are represented by their actual per-product rows.
        or_(~func.coalesce(action.in_(BATCH_REQUESTS), False), ~func.coalesce(success, False)),
    )


def list_activity(db, *, category, module=None, style_reference=None, execution_type=None, q=None, page=1, page_size=20,
                  operator_open_id=None):
    if category == "system":
        entries = _request_entries(system=True).subquery()
    else:
        entries = union_all(_workflow_entries(), _node_entries(), *_business_ledgers(), _request_entries(system=False)).subquery()
    c = entries.c
    stmt = select(entries)
    if execution_type is not None:
        stmt = stmt.where(c.execution_type == execution_type)
    if module:
        # The task workspace includes dedicated approval events as well as manual task records.
        condition = c.module == module
        if module == "tasks":
            condition = or_(condition, c.action.in_(("fitting_sample_confirmed", "shipment_quality_confirmed", "third_party_review")),
                            and_(c.action == "manual", c.to_node.is_not(None), c.from_node.is_distinct_from(c.to_node)))
        stmt = stmt.where(condition)
    if style_reference:
        ref = literal(style_reference, String)
        stmt = stmt.where(c.style_id == func.coalesce(_by_style_no(ref), _by_identity_ref(ref)))
    if operator_open_id:
        stmt = stmt.where(c.operator_open_id == operator_open_id)
    if q and (q := q.strip()):
        stmt = stmt.where(or_(*(field.icontains(q, autoescape=True) for field in (
            c.style_no, c.permanent_style_id, c.operator_name, c.operator_open_id, c.node, c.label,
            c.action, c.reference, c.from_node, c.to_node, c.outcome, c.step, c.trigger_name, c.execution_basis,
            _named(NODE_SEARCH_NAMES, c.node), _named(NODE_SEARCH_NAMES, c.from_node), _named(NODE_SEARCH_NAMES, c.to_node),
        ))))
    rows = db.execute(stmt.order_by(c.created_at.desc().nullslast(), c.id.desc()).offset((page - 1) * page_size)
                      .limit(page_size + 1)).mappings().all()
    return {"items": rows[:page_size], "has_more": len(rows) > page_size}


def record_applied_item(db, *, actor, style, action, path, node=None, step=None, status=None):
    """Store the successful item inside a bulk write's own transaction."""
    db.add(JbkOperationLog(
        operator_open_id=actor.get("open_id"), operator_name=actor.get("name"),
        method="POST", path=path, action=action, target=style.style_no, status_code=200,
        detail={"audit_style_id": style.id, "node": node, "step": step, "status": status},
    ))
