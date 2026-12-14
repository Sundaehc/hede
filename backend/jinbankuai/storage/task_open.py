"""系统生成待办、结算步骤，并按流程定义自动推进。

节点级负责人只用于抄送，执行人只取步骤级配置。单步骤节点仍合并成一行
节点待办，但执行人取那个真实步骤；无步骤或未配置执行人时建未分配待办。
同阶段并行，前一阶段成功完成才释放下一阶段；未通过保留真实结果，不放行。
所有写入由调用方在同一个事务里提交。
"""

from datetime import datetime, timezone

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from jinbankuai.domain.flow import (
    MAIN_NODES, NODE_BY_NAME, NODE_BY_NO, ORDER_APPROVAL, PHOTO_SAMPLE_SOURCE, SHIPMENT_QUALITY,
    next_node_name, node_order, normalize_node, steps_of,
)
from jinbankuai.storage.models import (
    JbkArchiveRequest, JbkNodeLog, JbkPerson, JbkPickingDecision,
    JbkStepOwner, JbkStyle, JbkStyleStep, JbkTask,
)

SYS_PREFIX = "sys:"
OPEN_STATUS = ("待接收", "处理中", "待处理", "待启动")
# 步骤到了这些状态就算走完了，可以放行同一节点的下一个阶段
STEP_DONE_STATUS = ("已完成", "通过", "跳过")
AUDIT_NODES = ("资料收集", ORDER_APPROVAL, "三方审版", "定价", "拍照样", "拍摄", "视觉制作", "条码预打")


def can_handle_node(flow_status: str | None, node: str) -> bool:
    """主线完成后仍允许迟到审版、独立定价和摄影支线继续办理。"""
    return flow_status != "已取消" and (flow_status != "已完成" or node in AUDIT_NODES)


def is_historical_pricing_review(flow_status, workflow_version, node, task_status) -> bool:
    return workflow_version == 1 and flow_status == "已完成" and node == "定价" and task_status in OPEN_STATUS


def parallel_start_time(db: Session, style: JbkStyle, node: str) -> datetime | None:
    """支线只取自己的启动证据，不借用采购/拍摄的进入时间。"""
    if style.workflow_version == 2:
        from jinbankuai.storage.meeting_workflow import start_time
        return start_time(db, style, node)
    times = []
    spec = NODE_BY_NAME[node]
    if spec.branch_from == "04":
        archived = db.scalar(select(func.min(JbkArchiveRequest.created_at)).where(
            JbkArchiveRequest.style_no == style.style_no,
        ))
        if archived is not None:
            times.append(archived)
    entered = db.scalar(select(func.min(JbkNodeLog.change_time)).where(
        JbkNodeLog.style_no == style.style_no,
        JbkNodeLog.to_node == node,
        JbkNodeLog.source.is_distinct_from(PHOTO_SAMPLE_SOURCE),
        or_(JbkNodeLog.from_node.is_(None), JbkNodeLog.from_node != node),
    ))
    if entered is not None:
        times.append(entered)
    if times:
        return min(times)
    # 兼容历史串行停在定价的款；不知道早期启动时间时保持空值。
    return style.node_enter_time if normalize_node(style.current_node) == node else None


def node_started(db: Session, style: JbkStyle, node: str) -> bool:
    if style.workflow_version == 2:
        from jinbankuai.storage.meeting_workflow import node as own_node
        return own_node(db, style.id, node) is not None
    spec = NODE_BY_NAME.get(node)
    current = normalize_node(style.current_node)
    if spec is None:
        return False
    if current in NODE_BY_NAME and node_order(node) <= node_order(current):
        return True
    return spec.lane == "parallel" and parallel_start_time(db, style, node) is not None


def start_parallel_tasks(db: Session, *, style_no: str, after_node: str, operator: str | None) -> list[int]:
    """父节点真实完成后放出支线；重复保存不重开、不改首次启动时间。"""
    style = db.scalar(select(JbkStyle).where(JbkStyle.style_no == style_no).with_for_update())
    if style is not None and style.workflow_version == 2:
        from jinbankuai.storage.meeting_workflow import reconcile
        reconcile(db, style)
        return []
    if style is None or not _node_completed(db, style_no=style_no, node=after_node):
        return []
    created = []
    for spec in MAIN_NODES:
        if spec.lane != "parallel" or NODE_BY_NO[spec.branch_from].name != after_node:
            continue
        if not can_handle_node(style.flow_status, spec.name):
            continue
        logged = db.scalar(select(JbkNodeLog.id).where(
            JbkNodeLog.style_no == style_no, JbkNodeLog.to_node == spec.name,
            or_(JbkNodeLog.from_node.is_(None), JbkNodeLog.from_node != spec.name),
        ).limit(1))
        if logged is None:
            db.add(JbkNodeLog(
                style_no=style_no, from_node=after_node, to_node=spec.name,
                change_time=parallel_start_time(db, style, spec.name) or datetime.now(timezone.utc),
                source="auto", operator=operator, remark=f"{after_node}完成，并行启动{spec.name}",
            ))
            db.flush()
        created.extend(open_tasks(db, style_no=style_no, node=spec.name, operator=operator, reason="并行启动"))
    return created


def pending_shipment_requirements(db: Session, style_no: str) -> list[str]:
    """出货只认条码的真实完成事实，旧流程先留待人工核对。"""
    style = db.scalar(select(JbkStyle).where(JbkStyle.style_no == style_no))
    if style is not None and style.workflow_version == 2:
        from jinbankuai.storage.meeting_workflow import pending_start
        return pending_start(db, style, SHIPMENT_QUALITY)
    # 旧款的出货不能因新规则静默放行，需先人工核对接入。
    return ["历史流程待核对"]


def node_move_error(db: Session, style: JbkStyle, target: str) -> str | None:
    """人工/CSV 推进跨越汇合口也须核验；既有下游款不回退。"""
    db.refresh(style, with_for_update=True)
    if style.workflow_version == 2:
        return "新流程由业务事实推进，请使用对应业务入口，不能通过改节点跳过依据"
    if target != normalize_node(style.current_node):
        return "历史款请先核对接入会议新流程，不能通过人工改节点推定新审版完成"
    return None


def _done_step_names(db: Session, style_no: str, node: str) -> set[str]:
    """这个款在这个节点下已经走完的步骤名。"""
    rows = db.execute(
        select(JbkStyleStep.step).where(
            JbkStyleStep.style_no == style_no,
            JbkStyleStep.node == node,
            JbkStyleStep.status.in_(STEP_DONE_STATUS),
        )
    ).scalars().all()
    return set(rows)


def current_stage_steps(db: Session, style_no: str, node: str) -> list:
    """这个节点现在轮到哪一阶段的步骤。

    步骤分阶段（用户 2026-11-17）：同阶段并行，一起出现；
    一个阶段全部做完才轮到下一个阶段。所以这里只返回最早那个
    还有没做完的步骤的阶段。
    """
    steps = steps_of(node)
    if len(steps) <= 1:
        return steps
    done = _done_step_names(db, style_no, node)
    for stage in sorted({s.stage for s in steps}):
        group = [s for s in steps if s.stage == stage]
        if any(s.name not in done for s in group):
            return group
    return []


def _owners(db: Session, node: str, step_code: str | None, style_no: str | None = None) -> list[dict]:
    """读取有效负责人，单款步骤覆盖优先于默认配置。没配返回空。

    step_code 传 None 取节点级负责人。
    """
    cond = JbkStepOwner.step_code.is_(None) if step_code is None else JbkStepOwner.step_code == step_code
    stmt = (
        select(JbkStepOwner.open_id, JbkPerson.name, JbkPerson.avatar_url)
        .outerjoin(JbkPerson, JbkPerson.open_id == JbkStepOwner.open_id)
        .where(JbkStepOwner.node == node, cond)
        .order_by(JbkStepOwner.id)
    )
    rows = []
    if step_code and style_no:
        rows = db.execute(stmt.where(JbkStepOwner.scope == "style", JbkStepOwner.style_no == style_no)).all()
    if not rows:
        rows = db.execute(stmt.where(JbkStepOwner.scope == "default")).all()
    seen: set[str] = set()
    out: list[dict] = []
    for open_id, name, avatar in rows:
        if not open_id or open_id in seen:
            continue
        seen.add(open_id)
        out.append(
            {
                "id": open_id,
                "id_type": "open_id",
                "name": name,
                "avatar_url": avatar,
            }
        )
    return out


def node_owners(db: Session, node: str) -> list[dict]:
    """节点级负责人只用于飞书抄送，不作为执行人。"""
    return _owners(db, node, None)


def settle_task(
    db: Session, *, style_no: str, node: str, step: str | None = None
) -> int:
    """这个款这一步做完了，把对应的待办结算掉。返回结算了几条。

    结算只把待办标成已完成，不动原始任务的其它字段。
    """
    stmt = select(JbkTask).where(
        JbkTask.style_no == style_no,
        JbkTask.node == node,
        JbkTask.status.in_(OPEN_STATUS),
    )
    style = db.scalar(select(JbkStyle).where(JbkStyle.style_no == style_no))
    if style is not None and style.workflow_version == 2:
        # 新事实只结算本版本明确启动的任务，不改写历史来源的未关联待办。
        stmt = stmt.where(JbkTask.source_task_id.like("sys:v2:%"))
    stmt = stmt.where(JbkTask.step.is_(None) if step is None else JbkTask.step == step)
    now = datetime.now(timezone.utc)
    n = 0
    for task in db.execute(stmt).scalars():
        task.status = "已完成"
        task.done_at = now
        n += 1
    return n


def on_step_done(db: Session, *, style_no: str, node: str, step: str) -> list[int]:
    """某一步完成后调这个：结算这一步的待办，必要时放出下一阶段的待办。"""
    steps = steps_of(node)
    style = db.execute(select(JbkStyle).where(JbkStyle.style_no == style_no)).scalar_one_or_none()
    if style is None or not can_handle_node(style.flow_status, node):
        return []

    done = _done_step_names(db, style_no, node)
    # 先把已经做完的那些步骤的待办都结掉
    for s in steps:
        if s.name in done:
            settle_task(db, style_no=style_no, node=node, step=s.name)
            if len(steps) == 1:
                settle_task(db, style_no=style_no, node=node)

    # 只看刚做完这一步所在的阶段：同一阶段还有没做完的，就等着
    finished = next((x for x in steps if x.name == step), None)
    if finished is None:
        return []
    group = [x for x in steps if x.stage == finished.stage]
    if any(x.name not in done for x in group):
        return []

    # 这一阶段清完了，把下一阶段的待办建出来
    return open_tasks(db, style_no=style_no, node=node, reason="上一阶段完成")


def open_tasks(
    db: Session,
    *,
    style_no: str,
    node: str,
    operator: str | None = None,
    reason: str = "",
) -> list[int]:
    """建这个款该节点的待办，返回新建的任务 id。已有未结束的就跳过。"""
    if not style_no or not node:
        return []

    node = normalize_node(node) or node
    style = db.execute(
        select(JbkStyle).where(JbkStyle.style_no == style_no).with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if style is None or not can_handle_node(style.flow_status, node):
        return []
    if node not in NODE_BY_NAME:
        return []
    if style.workflow_version == 2:
        from jinbankuai.storage.meeting_workflow import open_node_tasks
        return open_node_tasks(db, style, node)

    steps = steps_of(node)
    if not node_started(db, style, node):
        return []
    done = _done_step_names(db, style_no, node)
    if steps and all(s.name in done for s in steps):
        return []
    if not steps and _node_completed(db, style_no=style_no, node=node):
        return []
    # 只有一个步骤的节点，按「一步等于整个节点」处理
    per_step = len(steps) > 1

    targets: list[tuple[str | None, str | None]] = []
    if per_step:
        # 串行的节点只建当前阶段的待办，后面阶段等前面做完再出现
        for s in current_stage_steps(db, style_no, node):
            if s.name not in done:
                targets.append((s.name, s.code))
    else:
        targets.append((None, steps[0].code if steps else None))

    now = datetime.now(timezone.utc)
    created: list[int] = []
    for step_name, step_code in targets:
        # 没配负责人也建待办，只是标成「未分配」。
        # 用户 2026-11-17：正式款号只有建档时才有，同意选款后要能立即在
        # 我的待办里办理初次审核，不能因为某个节点还没配负责人就整条流程停住。
        owners = _owners(db, node, step_code, style_no) if step_code else []

        suffix = f":{step_name}" if step_name else ""
        source_id = f"{SYS_PREFIX}{style_no}:{node}{suffix}"

        exists = db.execute(
            select(JbkTask.id).where(
                (JbkTask.source_task_id == source_id)
                | (
                    (JbkTask.style_no == style_no)
                    & (JbkTask.node == node)
                    & (JbkTask.step.is_(None) if step_name is None else JbkTask.step == step_name)
                    & JbkTask.status.in_(OPEN_STATUS)
                ),
            )
        ).first()
        if exists is not None:
            continue

        task = JbkTask(
            source_task_id=source_id,
            style_no=style_no,
            node=node,
            step=step_name,
            owner=owners[0].get("name") if owners else None,
            owners=owners or [],
            status="待接收",
            created_at_task=now,
        )
        db.add(task)
        db.flush()
        created.append(task.id)

    return created


def node_step_names(node: str) -> list[str]:
    from jinbankuai.domain.flow import STEP_BY_CODE

    return [s.name for s in STEP_BY_CODE.values() if s.node == node]


def node_all_steps_done(db: Session, *, style_no: str, node: str) -> bool:
    """这个节点下定义的所有小步骤是不是都做完了。

    没有小步骤的节点（01 买手收板、04 建档、08A 拍照样、11 出货）不在此列，
    它们的完成由各自的业务动作判定，不靠步骤。
    """
    names = node_step_names(node)
    if not names:
        return False
    done = _done_step_names(db, style_no, node)
    return all(n in done for n in names)


def _node_completed(db: Session, *, style_no: str, node: str) -> bool:
    style = db.scalar(select(JbkStyle).where(JbkStyle.style_no == style_no))
    if style is not None and style.workflow_version == 2 and node != "判断要不要":
        from jinbankuai.storage.meeting_workflow import passed
        return passed(db, style, node)
    # 两个已有业务入口继续只认各自的正式结果，旧通用任务不能替代选款/建档。
    if node == "建档":
        return db.execute(select(JbkArchiveRequest.id).where(
            JbkArchiveRequest.style_no == style_no,
        ).limit(1)).first() is not None
    if node == "判断要不要":
        accepted = db.execute(select(JbkPickingDecision.id).where(
            JbkPickingDecision.style_no == style_no,
            JbkPickingDecision.decision == "accept",
        ).limit(1)).first() is not None
        return accepted and node_all_steps_done(db, style_no=style_no, node=node)
    if steps_of(node):
        return node_all_steps_done(db, style_no=style_no, node=node)
    # 无小步骤时只认该节点待办的真实完成，不把「没有步骤」当作自动完成。
    return db.execute(
        select(JbkTask.id).where(
            JbkTask.style_no == style_no,
            JbkTask.node == node,
            JbkTask.step.is_(None),
            JbkTask.status == "已完成",
        ).limit(1)
    ).first() is not None


def try_advance_node(
    db: Session,
    *,
    style_no: str,
    node: str,
    operator: str | None,
) -> str | None:
    """按已完成的步骤/节点待办推进，进入终点后仍需完成终点的全部步骤。

    同一款先加行锁再检查条件；重复或并发事件不会重复推进。后续节点若已有
    真实完成记录则继续重算，没有完成证据就停下。提前建档后迟到的审版完成
    只释放后续审版待办，绝不把主线从采购或更后面拉回去。
    """
    node = normalize_node(node) or node
    style = db.execute(
        select(JbkStyle).where(JbkStyle.style_no == style_no).with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if style is None or not can_handle_node(style.flow_status, node):
        return None
    if style.workflow_version == 2:
        from jinbankuai.storage.meeting_workflow import on_steps_changed, reconcile
        on_steps_changed(db, style, node, operator)
        reconcile(db, style)
        return style.current_node
    if not _node_completed(db, style_no=style_no, node=node):
        return None

    if node == "建档":
        start_parallel_tasks(db, style_no=style_no, after_node=node, operator=operator)

    if style.flow_status == "已完成":
        nxt = next_node_name(node)
        if nxt in AUDIT_NODES:
            open_tasks(db, style_no=style_no, node=nxt, operator=operator, reason="审版补办完成")
        return None

    current = normalize_node(style.current_node)
    if current != node:
        if node == "定价" and current == "拍摄":
            # 定价后完成时重新核验拍摄，双方完成才跨过汇合口。
            node = current
        elif node == "拍摄" and current == "定价":
            # 兼容旧串行款；保留旧位置直到双方真完成，不猜摄影已完成。
            node = current
        else:
            nxt = next_node_name(node)
            if current and node_order(node) < node_order(current) and nxt and steps_of(nxt):
                open_tasks(db, style_no=style_no, node=nxt, operator=operator, reason="前序步骤补办完成")
            return None

    advanced = None
    while _node_completed(db, style_no=style_no, node=node):
        node_steps = steps_of(node)
        for step in node_steps:
            settle_task(db, style_no=style_no, node=node, step=step.name)
        if len(node_steps) <= 1:
            settle_task(db, style_no=style_no, node=node)
        nxt = next_node_name(node)
        if nxt == SHIPMENT_QUALITY and pending_shipment_requirements(db, style_no):
            break
        now = datetime.now(timezone.utc)
        style.local_updated_at = now
        if nxt is None:
            style.flow_status = "已完成"
            remark = f"{node}全部小步骤完成，流程完成"
        else:
            style.current_node = nxt
            style.node_enter_time = now
            remark = f"{node}完成，自动进入{nxt}"
        db.add(
            JbkNodeLog(
                style_no=style_no,
                from_node=node,
                to_node=nxt or node,
                change_time=now,
                source="auto",
                operator=operator,
                remark=remark,
            )
        )
        db.flush()
        advanced = nxt or node
        if nxt is None:
            break
        open_tasks(db, style_no=style_no, node=nxt, operator=operator, reason=remark)
        if node == "建档":
            start_parallel_tasks(db, style_no=style_no, after_node=node, operator=operator)
        node = nxt
    return advanced
