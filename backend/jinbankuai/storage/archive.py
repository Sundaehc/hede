"""建档：保存资料并完成建档环节。

用户口径：
  - 2026-11-10：建档页填完 = 建档这个环节做完
- 2026-11-13：节点改名「建档」，取消两个小步骤
  - 2026-11-11：款号商品组自己新建，绑定身份号相当于「认领」

一次提交做完：
  1. 核对来源还在、版本没变、选款结论仍是同意
  2. 建/更新款资料
  3. 关联永久身份号（= 认领）
  4. 写 04-01 编内部货号、04-02 维护货品参数 两个动作 = 已完成
  5. 主流程推进到「采购」
  6. 记 request_id，重复提交读这一条
"""

from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from jinbankuai.domain.flow import node_order, normalize_node
from jinbankuai.storage.db import get_settings
from jinbankuai.storage import task_open, task_settle
from jinbankuai.storage.models import (
    JbkArchiveRequest,
    JbkBuyerSource,
    JbkBuyerStyleLink,
    JbkIdentityClaim,
    JbkNodeLog,
    JbkPickingDecision,
    JbkStyle,
    JbkStyleStep,
    SCHEMA,
)

ARCHIVE_NODE = "建档"
NEXT_NODE = "采购"
# 用户 2026-11-13 取消建档小步骤：整个环节只有一次正式保存，
# 不再拆「编内部货号」「维护货品参数」，所以这里没有步骤可写
ARCHIVE_STEPS: tuple[str, ...] = ()

# 必填项（用户 2026-11-10 口径）：成本、材质、工厂货号、图片
REQUIRED_LABEL = {
    "cost": "成本",
    "material": "材质",
    "factory_no": "工厂货号",
    "image": "图片",
}


def scan_gaps(*, only_multi: bool = False) -> dict:
    """扫全部款，列出缺项。"""
    from jinbankuai.storage import style_images
    from jinbankuai.storage.db import get_session_factory

    db = get_session_factory()()
    try:
        styles = db.execute(select(JbkStyle).order_by(JbkStyle.style_no)).scalars().all()
        covers = style_images.images_for([s.style_no for s in styles])
        by_field = {k: 0 for k in REQUIRED_LABEL}
        items = []
        for style in styles:
            missing = []
            if style.cost is None:
                missing.append("cost")
            if not (style.material or "").strip():
                missing.append("material")
            if not (style.factory_no or "").strip():
                missing.append("factory_no")
            if not covers.get(style.style_no):
                missing.append("image")
            if not missing:
                continue
            for m in missing:
                by_field[m] += 1
            if only_multi and len(missing) < 2:
                continue
            items.append({
                "style_no": style.style_no,
                "node": style.current_node,
                "missing": missing,
                "missing_label": "、".join(REQUIRED_LABEL[m] for m in missing),
            })
        # complete 按全量算，不受 only_multi 影响
        with_gap_all = sum(1 for _ in items) if not only_multi else None
        return {
            "total_styles": len(styles),
            "complete": (len(styles) - with_gap_all) if with_gap_all is not None else 0,
            "with_gap": len(items),
            "by_field": by_field,
            "items": items,
        }
    finally:
        db.close()


def _style_step(db: Session, style_no: str, node: str, step: str) -> JbkStyleStep:
    row = db.execute(
        select(JbkStyleStep).where(
            JbkStyleStep.style_no == style_no,
            JbkStyleStep.node == node,
            JbkStyleStep.step == step,
        )
    ).scalar_one_or_none()
    if row is None:
        row = JbkStyleStep(style_no=style_no, node=node, step=step)
        db.add(row)
    return row


def _replay(db: Session, request_id: str) -> dict | None:
    """同一个 request_id 再提交，读上次结果。

    只回放同一笔：来源、款号、身份号有一样对不上就当新请求的不同内容，不静默顶替。
    """
    row = db.execute(
        select(JbkArchiveRequest).where(JbkArchiveRequest.request_id == request_id)
    ).scalar_one_or_none()
    if row is None:
        return None
    return {
        "style_no": row.style_no,
        "permanent_style_id": row.permanent_style_id,
        "created": False,
        "node": row.node,
        "node_moved": row.node_moved,
        "steps_done": row.steps_done or [],
        "replayed": True,
        "request_id": row.request_id,
        "ledger": {
            "source_record_uuid": row.source_record_uuid,
            "source_key": row.source_key,
            "style_no": row.style_no,
            "permanent_style_id": row.permanent_style_id,
        },
    }


def replay_archive(db: Session, request_id: str) -> dict | None:
    """供回读接口用，跟重复提交走同一份数据。"""
    return _replay(db, request_id)


def release_claim(
    db: Session, *, permanent_style_id: str, reason: str | None, operator: str | None
) -> dict:
    """撤回认领：把这个身份号从款上解下来。

    用户 2026-11-11：能撤回，不限时间。
    只解绑，不动款资料、动作记录和节点——认出错了是「这号不归这个款」，
    不是把这个款的资料抹掉。
    """
    links = db.execute(
        select(JbkBuyerStyleLink).where(
            JbkBuyerStyleLink.permanent_style_id == permanent_style_id
        )
    ).scalars().all()
    if not links:
        return {"reason": "identity_not_found", "permanent_style_id": permanent_style_id}

    previous = next((r.style_no for r in links if r.style_no), None)
    if previous is None:
        return {
            "reason": "not_claimed",
            "permanent_style_id": permanent_style_id,
            "released_from": None,
        }

    now = datetime.now(timezone.utc)
    for r in links:
        # confirmed_at 是 NOT NULL，语义上是「这条来源被确认过的时间」，
        # 撤回只解除款号归属，不动它
        r.style_no = None
        r.confirmed_by = None
    db.add(
        JbkIdentityClaim(
            permanent_style_id=permanent_style_id,
            style_no=None,
            previous_style_no=previous,
            action="release",
            operator=operator,
            reason=reason,
        )
    )
    db.commit()
    return {
        "permanent_style_id": permanent_style_id,
        "released_from": previous,
        "reason": None,
    }


def claim_history(db: Session, permanent_style_id: str) -> list[dict]:
    """这个身份号的认领/撤回记录，新的在前。"""
    rows = db.execute(
        select(JbkIdentityClaim)
        .where(JbkIdentityClaim.permanent_style_id == permanent_style_id)
        .order_by(JbkIdentityClaim.created_at.desc(), JbkIdentityClaim.id.desc())
    ).scalars().all()
    return [
        {
            "action": r.action,
            "style_no": r.style_no,
            "previous_style_no": r.previous_style_no,
            "operator": r.operator,
            "reason": r.reason,
            "created_at": r.created_at,
        }
        for r in rows
    ]


def save_archive(
    db: Session,
    *,
    style_no: str,
    factory_no: str,
    material: str,
    cost,
    factory: str | None,
    permanent_style_id: str | None,
    source_record_uuid: str,
    expected_revision: int,
    request_id: str,
    operator: str | None,
    actor: dict | None = None,
) -> dict:
    """保存建档资料。款不存在就建，已存在就更新。

    动任何数据之前先把该拦的都拦掉：重复请求、来源失效、版本变了、
    结论不是同意、身份被别的款认领。全部通过才动手。
    """
    now = datetime.now(timezone.utc)
    settings = get_settings()

    # 1. 幂等：同一个 request_id 回放上次结果，但内容必须还是同一笔
    replay = _replay(db, request_id)
    if replay is not None:
        ledger = replay["ledger"]
        if (
            ledger["source_record_uuid"] != source_record_uuid
            or ledger["style_no"] != style_no
            or (ledger["permanent_style_id"] or None) != (permanent_style_id or None)
        ):
            return {
                "reason": "request_id_reused",
                "request_id": request_id,
                "ledger": ledger,
                "submitted": {
                    "source_record_uuid": source_record_uuid,
                    "style_no": style_no,
                    "permanent_style_id": permanent_style_id,
                },
            }
        return replay

    # 2. 来源必须还在、还有效（行锁，和认领撤回互斥）
    source = db.execute(
        select(JbkBuyerSource)
        .where(JbkBuyerSource.source_record_uuid == source_record_uuid)
        .with_for_update()
    ).scalar_one_or_none()
    if source is None or not source.active:
        return {"reason": "source_not_found", "source_record_uuid": source_record_uuid}

    # 3. 版本必须和前端看到的一致
    if source.source_revision != expected_revision:
        return {
            "reason": "revision_conflict",
            "expected": expected_revision,
            "current": source.source_revision,
        }

    # 4. 选款结论必须还是同意，且同意的是这个版本、这个身份
    decision = db.execute(
        select(JbkPickingDecision)
        .where(JbkPickingDecision.source_key == source.source_key)
        .order_by(JbkPickingDecision.source_revision.desc())
        .limit(1)
    ).scalar_one_or_none()
    if decision is None or decision.decision != "accept":
        return {"reason": "not_accepted", "source_record_uuid": source_record_uuid}
    if decision.source_revision != source.source_revision:
        return {
            "reason": "decision_outdated",
            "decided_revision": decision.source_revision,
            "current": source.source_revision,
        }
    if permanent_style_id and decision.permanent_style_id != permanent_style_id:
        return {
            "reason": "identity_mismatch",
            "decided": decision.permanent_style_id,
            "submitted": permanent_style_id,
        }

    # 资料绑定与正式建档按同一永久身份串行读取款号和来源关联。
    if decision.permanent_style_id:
        db.execute(select(func.pg_advisory_xact_lock(
            func.hashtextextended(f"{SCHEMA}:picking-style:{decision.permanent_style_id}", 0),
        )))

    # 5. 身份必须是当前关联的那个，不能拿选款历史顶上
    #    （认领撤回后 link 上已经没有款号，但身份号还在，这里以 link 为准）
    current_links = db.execute(
        select(JbkBuyerStyleLink)
        .where(JbkBuyerStyleLink.source_key == source.source_key)
        .with_for_update()
    ).scalars().all()
    if permanent_style_id:
        if not current_links:
            return {
                "reason": "identity_not_linked",
                "permanent_style_id": permanent_style_id,
                "source_record_uuid": source_record_uuid,
            }
        linked_ids = {r.permanent_style_id for r in current_links}
        if permanent_style_id not in linked_ids:
            return {
                "reason": "identity_mismatch",
                "decided": ",".join(sorted(linked_ids)),
                "submitted": permanent_style_id,
            }

    # 6. 身份占用：一个永久身份号只能对一个款（认领冲突）
    if permanent_style_id:
        # 建档前占位款也是这个身份自己挂的，改号是正常路径，不算被别人占了
        from jinbankuai.storage.jinbankuai_repository import is_pending_style_no

        holders = [
            r for r in db.execute(
                select(JbkBuyerStyleLink).where(
                    JbkBuyerStyleLink.permanent_style_id == permanent_style_id
                )
            ).scalars().all()
            if r.style_no
            and r.style_no != style_no
            and not is_pending_style_no(r.style_no)
        ]
        if holders:
            return {
                "reason": "identity_bound_to_other_style",
                "style_no": style_no,
                "permanent_style_id": permanent_style_id,
                "bound_to": holders[0].style_no,
                "steps_done": [],
                "node_moved": False,
            }

        # 6b. 款自己身上挂的身份号也得是这一个，不能换号
        holder_style = db.execute(
            select(JbkStyle).where(JbkStyle.style_no == style_no)
        ).scalar_one_or_none()
        if (
            holder_style is not None
            and holder_style.permanent_style_id
            and holder_style.permanent_style_id != permanent_style_id
        ):
            return {
                "reason": "style_taken_by_other_identity",
                "style_no": style_no,
                "permanent_style_id": permanent_style_id,
                "occupied_by": holder_style.permanent_style_id,
            }

    # 建档前已经有占位款（PENDING-xxx）的，这里改号继承，不新建第二条
    # （用户 2026-11-17：款号绑定到原永久身份，继承原选款、审核、待办及历史）
    from jinbankuai.storage.jinbankuai_repository import is_pending_style_no, rename_style_no

    pending_style = None
    if permanent_style_id:
        pending_style = db.execute(
            select(JbkStyle)
            .where(
                JbkStyle.permanent_style_id == permanent_style_id,
                JbkStyle.style_no.like("PENDING-%"),
            )
            .with_for_update()
        ).scalar_one_or_none()

    from jinbankuai.storage import meeting_workflow
    if not permanent_style_id:
        selected_style = db.scalar(select(JbkStyle).where(JbkStyle.permanent_style_id == decision.permanent_style_id)
                                   .with_for_update().execution_options(populate_existing=True))
        if selected_style is not None and selected_style.workflow_version == meeting_workflow.VERSION:
            return {"reason": "materials_approval_required"}
    subject = pending_style or db.scalar(select(JbkStyle).where(JbkStyle.style_no == style_no)
                                         .with_for_update().execution_options(populate_existing=True))
    if subject is not None and subject.workflow_version == meeting_workflow.VERSION:
        if meeting_workflow.archive_waits_for_approval(db, subject):
            return {"reason": "materials_approval_required"}
        if meeting_workflow.forward_blockers(db, subject):
            return {"reason": "review_rejected"}
    renamed = {}
    if pending_style is not None and pending_style.style_no != style_no:
        old_no = pending_style.style_no
        pending_style.style_no = style_no
        db.flush()
        renamed = rename_style_no(db, old_no=old_no, new_no=style_no)

    style = db.execute(
        select(JbkStyle).where(JbkStyle.style_no == style_no).with_for_update()
    ).scalar_one_or_none()
    created = style is None
    if style is None:
        style = JbkStyle(
            style_no=style_no,
            brand_code=settings.brand_code,
            current_node=ARCHIVE_NODE,
            flow_status="进行中",
        )
        db.add(style)

    style.factory_no = factory_no
    style.material = material
    style.cost = cost
    if factory:
        style.factory = factory
    if permanent_style_id and not style.permanent_style_id:
        # 款进系统就该有身份号；这里补上的是要认领的那个
        style.permanent_style_id = permanent_style_id

    # 永久身份号：上面预检过了没被别人占，这里直接认领（绑定 = 认领）
    bound_id = None
    if permanent_style_id:
        for r in db.execute(
            select(JbkBuyerStyleLink).where(
                JbkBuyerStyleLink.permanent_style_id == permanent_style_id
            )
        ).scalars().all():
            r.style_no = style_no
            r.confirmed_at = now
            r.confirmed_by = operator
        bound_id = permanent_style_id
        db.add(
            JbkIdentityClaim(
                permanent_style_id=permanent_style_id,
                style_no=style_no,
                action="claim",
                operator=operator,
                reason=ARCHIVE_NODE,
            )
        )

    # 建档不再拆小步骤（用户 2026-11-13）：环节完成就看主节点有没有推到采购，
    # 下面 moved=True 就是完成；steps_done 恒为空数组，旧前端读它不会报错
    steps_done: list[str] = []

    # 推进：还没过建档才推
    moved = False
    cur = normalize_node(style.current_node) if style.current_node else None
    if style.workflow_version != 2 and (cur is None or node_order(cur) <= node_order(ARCHIVE_NODE)):
        prev = cur
        style.current_node = NEXT_NODE
        style.node_enter_time = now
        style.local_updated_at = now
        # 记两跳而不是直接 prev -> 采购：否则时间线上「建档」这一格
        # 永远没有进入时间，看起来像没发生过（用户 2026-11-17 反馈）。
        # 没走建档的款是补建档，两跳都落在这一次保存的时刻，停留就是 0 小时。
        if prev != ARCHIVE_NODE:
            db.add(
                JbkNodeLog(
                    style_no=style_no,
                    from_node=prev,
                    to_node=ARCHIVE_NODE,
                    change_time=now,
                    source="manual",
                    operator=operator,
                    remark=f"{ARCHIVE_NODE}保存（补建档）",
                )
            )
        db.add(
            JbkNodeLog(
                style_no=style_no,
                from_node=ARCHIVE_NODE,
                to_node=NEXT_NODE,
                change_time=now,
                source="manual",
                operator=operator,
                remark=f"{ARCHIVE_NODE}保存，推进到采购",
            )
        )
        moved = True
        # 进入采购了，给采购负责人建待办（用户 2026-11-13：待办由系统生成）
        task_open.open_tasks(
            db,
            style_no=style_no,
            node=NEXT_NODE,
            operator=operator,
            reason=f"{ARCHIVE_NODE}保存自动进入采购",
        )
        task_open.try_advance_node(db, style_no=style_no, node=NEXT_NODE, operator=operator)

    # 建档业务做完了，这个款「建档」的待办自动结算，
    # 不靠前端再手工点一次完成任务
    settled = task_settle.settle_tasks(
        db,
        style_no=style_no,
        node=ARCHIVE_NODE,
        operator=operator,
        reason=f"{ARCHIVE_NODE}保存",
    )

    # 记下这次请求，重复提交读这条
    archive_request = JbkArchiveRequest(
        request_id=request_id,
        source_key=source.source_key,
        source_record_uuid=source_record_uuid,
        source_revision=source.source_revision,
        permanent_style_id=bound_id,
        style_no=style_no,
        node=style.current_node,
        node_moved=moved,
        steps_done=steps_done,
        operator=operator,
        created_at=now,
    )
    db.add(archive_request)
    db.flush()
    if style.workflow_version == 2:
        from jinbankuai.storage.meeting_workflow import on_archive
        before = style.current_node
        on_archive(db, style, when=now, operator=operator, actor=actor)
        moved = before != style.current_node
        archive_request.node_moved = moved
    # 用户 2026-11-18：建档完成即启动定价，与采购至拍摄并行。
    # 正式保存、建档台账、两路待办在同一事务中，失败全部回滚。
    task_open.start_parallel_tasks(db, style_no=style_no, after_node=ARCHIVE_NODE, operator=operator)
    task_open.try_advance_node(db, style_no=style_no, node="定价", operator=operator)
    archive_request.node = style.current_node

    return {
        "style_no": style_no,
        "permanent_style_id": bound_id,
        "created": created,
        "node": style.current_node,
        "node_moved": moved,
        "steps_done": steps_done,
        "settled_tasks": settled,
        "replayed": False,
        "request_id": request_id,
    }
