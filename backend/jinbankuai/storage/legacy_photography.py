"""旧款目录核验只推进摄影支线，保留原来的主线和飞书任务。"""

import json
from zoneinfo import ZoneInfo

from sqlalchemy import and_, delete, func, or_, select

from jinbankuai.domain.flow import PHOTO_SAMPLE, PHOTO_SAMPLE_SOURCE, node_order
from jinbankuai.storage.available_stock import lock_legacy_stock_sync
from jinbankuai.storage.models import JbkNodeLog, JbkStyle, JbkWorkflowNode

PHOTO = "拍摄"
VISUAL = "视觉制作"
PHOTO_SOURCE = "photography_directory"
VISUAL_SOURCE = "completion_directory"
VISUAL_DATA_KEY = "completed_directory"
PHOTO_ACTOR = {"id": "system:photography_directory", "name": "系统摄影返图目录核验"}
VISUAL_ACTOR = {"id": "system:completed_directory", "name": "系统摄影完成目录核验"}
LEGACY_MARKER = "legacy_photography"
PHOTO_SOURCE_NODES = (PHOTO, "拍摄排期", "拍摄出图")
BRANCH_NODES = (PHOTO_SAMPLE, PHOTO, VISUAL)
LATER_NODES = ("定价", "出货/质检", "入库上架")


def candidates(db, *, node, brand, version, style_nos=None):
    own = select(JbkWorkflowNode.id).where(JbkWorkflowNode.style_id == JbkStyle.id, JbkWorkflowNode.node == node)
    observed = own.where(JbkWorkflowNode.status == "passed", JbkWorkflowNode.data.has_key(LEGACY_MARKER)).exists()
    v2_ready = own.where(JbkWorkflowNode.status.in_(("active", "passed"))).exists()
    positions = PHOTO_SOURCE_NODES if node == PHOTO else (VISUAL,)
    q = select(JbkStyle.style_no, JbkStyle.workflow_version).where(
        JbkStyle.brand_code == brand,
        or_(and_(JbkStyle.workflow_version == version, v2_ready,
                 JbkStyle.flow_status.is_distinct_from("已取消")),
            and_(JbkStyle.workflow_version == 1, JbkStyle.current_node.in_(positions),
                 JbkStyle.flow_status == "进行中", ~observed)),
    )
    if style_nos is not None:
        q = q.where(JbkStyle.style_no.in_(style_nos))
    return {style_no: workflow_version for style_no, workflow_version in db.execute(q)}


def competing_codes(db, style_nos, brand):
    """Include other known codes in the scan to reject mixed or another product's nested directories."""
    if not style_nos:
        return []
    wanted = {style_no.upper() for style_no in style_nos}
    other = db.scalars(select(JbkStyle.style_no).where(
        JbkStyle.brand_code == brand, func.upper(JbkStyle.style_no).not_in(wanted),
    ))
    return [*style_nos, *{code.upper(): code for code in other}.values()]


def lock_for_legacy_matches(db, evidence, candidate_versions):
    # 飞书与库存也用同一把锁。只在目录全部读完后锁，避免扫描共享盘时暂停同步。
    if any(candidate_versions[style_no] == 1 for style_no in evidence):
        lock_legacy_stock_sync(db)


def states_from_directory(db):
    """状态同步用。按数据库身份分组，不在飞书的逐款循环里查询。"""
    q = select(JbkWorkflowNode).join(JbkStyle, JbkStyle.id == JbkWorkflowNode.style_id).where(
        JbkStyle.workflow_version == 1, JbkWorkflowNode.node.in_(BRANCH_NODES),
        JbkWorkflowNode.data.has_key(LEGACY_MARKER),
    )
    result = {}
    for row in db.scalars(q):
        result.setdefault(row.style_id, {})[row.node] = row
    return result


def observation_status(style, name, row, source_date):
    if style.workflow_version != 1 or style.flow_status != "进行中":
        return "skipped"
    if style.current_node not in (PHOTO_SOURCE_NODES if name == PHOTO else (VISUAL,)):
        return "skipped"
    if row is not None:
        data = row.data or {}
        if not data.get(LEGACY_MARKER):
            return "skipped"
        if row.status == "passed":
            return "already_done"
        # 明确回退后须有更新的目录日期，不能拿同一轮旧文件再次完成。
        data_key = PHOTO_SOURCE if name == PHOTO else VISUAL_DATA_KEY
        previous = (data.get(data_key) or {}).get("source_completion_date")
        if previous and source_date <= previous:
            return "skipped"
    return "completed"


def record_observation(db, style, name, row, *, actor, when, source, evidence):
    """调用方已锁定款。目录日期不等于摄影签收/返图时刻。"""
    if row is None:
        row = JbkWorkflowNode(style_id=style.id, node=name, entered_at=style.node_enter_time or when, revision=0)
        db.add(row)
    elif row.status == "pending":
        row.entered_at = style.node_enter_time or when
    row.status, row.revision, row.actor, row.completed_at = "passed", row.revision + 1, actor, None
    data_key = PHOTO_SOURCE if name == PHOTO else VISUAL_DATA_KEY
    row.data = {**(row.data or {}), LEGACY_MARKER: True, data_key: evidence,
                "legacy_enter_time_known": style.node_enter_time is not None or directory_entered_at(row) is not None}
    if name == PHOTO:
        from jinbankuai.storage.meeting_workflow import node as workflow_node

        visual = workflow_node(db, style.id, VISUAL)
        if visual is None:
            db.add(JbkWorkflowNode(style_id=style.id, node=VISUAL, status="active", revision=0,
                                   entered_at=when, data={LEGACY_MARKER: True, "legacy_enter_time_known": True}))
        elif visual.status == "pending" and (visual.data or {}).get(LEGACY_MARKER):
            visual.status, visual.entered_at, visual.clock_started_at = "active", when, None
            visual.actor = None
            visual.data = {**visual.data, "legacy_enter_time_known": True}
        style.current_node, style.node_enter_time = VISUAL, when
        remark = "摄影目录存在本款真实照片，完成旧款拍摄并开启视觉制作"
    else:
        remark = "完成目录存在本货号目录，完成旧款视觉制作"
    style.local_updated_at = when
    db.add(JbkNodeLog(style_no=style.style_no, from_node=name, to_node=name, change_time=when,
                      source=source, operator=actor["id"],
                      remark=f"{remark}；{json.dumps(evidence, ensure_ascii=False)}"))


def directory_entered_at(row):
    if row and (not (row.data or {}).get(LEGACY_MARKER) or (row.data or {}).get("legacy_enter_time_known")):
        return row.entered_at
    return None


def preserve_on_feishu_sync(style, facts, *, node, status, entered_at):
    """旧来源仍在同一轮拍照样或拍摄时保留已经核验的本地进度。"""
    sample = facts.get(PHOTO_SAMPLE)
    photo, visual = facts.get(PHOTO), facts.get(VISUAL)
    if node == PHOTO_SAMPLE and sample is not None and sample.status == "passed":
        sample_data = sample.data or {}
        completion_date = sample_data.get(PHOTO_SAMPLE_SOURCE, {}).get("completion_date")
        same_round = not entered_at or not completion_date or (
            entered_at.astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat() <= completion_date
        )
        incoming_stale = not node or node_order(node) < node_order(style.current_node)
        if (same_round and status == "进行中" and incoming_stale
                and node_order(style.current_node) > node_order(PHOTO_SAMPLE)):
            return True
        if status != "已取消" and not same_round:
            sample.status = "pending"
    elif sample is not None and node in (PHOTO, VISUAL, *LATER_NODES) and (sample.data or {}).get("advanced_from_sample"):
        sample.data = {**sample.data, "advanced_from_sample": False}
    if status == "进行中" and style.current_node == VISUAL:
        if node == PHOTO and photo is not None and photo.status == "passed":
            # 飞书同环节报出更晚的新一轮时间时，不能把上一轮目录当作本轮证据。
            observed = (photo.data or {}).get(PHOTO_SOURCE, {})
            source_date = observed.get("source_completion_date")
            if (not entered_at or not source_date
                    or entered_at.astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat() <= source_date):
                return True
            for row in (photo, visual):
                if row is not None:
                    row.status = "pending"
            return False
        if node == VISUAL and visual is not None and visual.status in ("active", "passed"):
            return True
    if status != "已取消" and node and (node not in (PHOTO, VISUAL, *LATER_NODES)
                 or (node == PHOTO and style.current_node in LATER_NODES)):
        for name, row in facts.items():
            if name != PHOTO_SAMPLE or node not in (PHOTO_SAMPLE, PHOTO):
                row.status = "pending"
    return False


def clear_on_adoption(db, style):
    # 新版从自己的前置事实开始；旧目录依据仍保存在不可变的节点日志里。
    db.execute(delete(JbkWorkflowNode).where(JbkWorkflowNode.style_id == style.id,
                                            JbkWorkflowNode.node.in_(BRANCH_NODES),
                                            JbkWorkflowNode.data.has_key(LEGACY_MARKER)))
