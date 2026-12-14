"""入库上架取证：数据库库存存在本货号且 available_qty != 0。

只读公用库存，不新增批次、采购数量、时间窗口或图片/定价完成条件。
只结算已到入库上架的款。旧款保留原流程版本，新流程仍检查前置事实。
"""
import json
from datetime import datetime, timezone

from sqlalchemy import and_, or_, select, text

from jinbankuai.config import get_settings
from jinbankuai.storage.models import JbkStyle, JbkWorkflowNode, JbkNodeLog

STOCK_NODE = "入库上架"
STOCK_SOURCE = "inventory_observation"
STOCK_TABLE = "public.jst_full_stock"
STOCK_ACTOR = {"id": "system:available_stock", "name": "系统库存可用数核验"}
STOCK_RULE = "数据库货号匹配且可用数不为0"


def _read_available_facts(db, style_nos):
    style_nos = [no for no in style_nos if no and not no.startswith("PENDING-")]
    if not style_nos:
        return {}
    # 先一次筛出有关库存，避免批处理中持有款锁逐款扫描库存表。
    # 款号按字面前缀匹配；存在更长的已知款号时，库存归给更长的款号。
    patterns = [no.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" for no in style_nos]
    schema = JbkStyle.__table__.schema
    rows = db.execute(text(f"""
        with matching_stock as materialized (
            select id, style_code, available_qty, sync_date
            from {STOCK_TABLE}
            where available_qty <> 0 and style_code like any(cast(:patterns as text[]))
        )
        select distinct on (candidate.style_no)
            candidate.style_no, stock.id, stock.style_code, stock.available_qty, stock.sync_date
        from matching_stock stock
        join unnest(cast(:style_nos as text[])) candidate(style_no)
          on left(stock.style_code, length(candidate.style_no)) = candidate.style_no
        where not exists (
            select 1 from "{schema}".jbk_style other
            where length(other.style_no) > length(candidate.style_no)
              and left(stock.style_code, length(other.style_no)) = other.style_no
        )
        order by candidate.style_no, stock.id
    """), {"patterns": patterns, "style_nos": style_nos}).mappings()
    return {
        row["style_no"]: {
            "source": STOCK_TABLE, "stock_id": row["id"], "style_code": row["style_code"],
            "available_qty": str(row["available_qty"]),
            "sync_date": row["sync_date"].isoformat() if row["sync_date"] else None,
        }
        for row in rows
    }


def read_available_fact(db, style_no):
    return _read_available_facts(db, [style_no]).get(style_no)


def lock_legacy_stock_sync(db):
    # 飞书、库存和摄影分别提交；共用旧款进度锁，避免飞书用提交前的旧快照覆写。
    db.execute(text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
               {"key": f"{JbkStyle.__table__.schema}:legacy_stock_sync"})


def legacy_stock_completed_styles(db):
    """有本次库存结算标记的旧款；飞书回退后保留日志，但不再使用旧结论。"""
    return set(db.scalars(select(JbkStyle.style_no).join(
        JbkNodeLog, and_(JbkNodeLog.style_no == JbkStyle.style_no,
                        JbkNodeLog.change_time == JbkStyle.local_updated_at)
    ).where(
        JbkStyle.workflow_version == 1, JbkStyle.current_node == STOCK_NODE,
        JbkStyle.flow_status == "已完成", JbkNodeLog.source == STOCK_SOURCE,
        JbkNodeLog.from_node == STOCK_NODE, JbkNodeLog.to_node == STOCK_NODE,
    )))


def _active_v2_node(db, style):
    from jinbankuai.storage import meeting_workflow as workflow

    r = workflow.node(db, style.id, STOCK_NODE)
    if r and r.status == "active" and not workflow.pending_start(db, style, STOCK_NODE) and not workflow.forward_blockers(db, style):
        return r
    return None


def _complete_stock(db, style, fact, workflow_node=None):
    when = datetime.now(timezone.utc)
    if workflow_node is not None:
        from jinbankuai.storage import meeting_workflow as workflow

        workflow._step(db, style, "13-03", STOCK_ACTOR, when, STOCK_RULE)
        workflow._complete(db, style, workflow_node, STOCK_ACTOR, when, data={"stock_evidence": fact})
        workflow_node.revision += 1
    style.current_node, style.flow_status = STOCK_NODE, "已完成"
    style.local_updated_at = when
    db.add(JbkNodeLog(
        style_no=style.style_no, from_node=STOCK_NODE, to_node=STOCK_NODE, change_time=when,
        source=STOCK_SOURCE, operator=STOCK_ACTOR["id"],
        remark=f"{STOCK_RULE}，完成{STOCK_NODE}；{json.dumps(fact, ensure_ascii=False)}",
    ))


def observe_available_stock(db, style):
    from jinbankuai.storage import meeting_workflow as workflow
    if not get_settings().jinbankuai_write_enabled or style.workflow_version != workflow.VERSION or style.flow_status in ("已完成", "已取消"):
        return False
    r = _active_v2_node(db, style)
    if r is None:
        return False
    fact = read_available_fact(db, style.style_no)
    if fact is None:
        return False
    _complete_stock(db, style, fact, r)
    return True


def advance_by_available_stock(db, *, dry_run=False):
    from jinbankuai.storage.meeting_workflow import VERSION

    settings = get_settings()
    result = {"completed": [], "pending": [], "dry_run": dry_run}
    if not dry_run:
        if not settings.jinbankuai_write_enabled:
            return result
        lock_legacy_stock_sync(db)
    active_listing = select(JbkWorkflowNode.id).where(
        JbkWorkflowNode.style_id == JbkStyle.id,
        JbkWorkflowNode.node == STOCK_NODE, JbkWorkflowNode.status == "active",
    ).exists()
    query = select(JbkStyle).where(
        JbkStyle.brand_code == settings.brand_code,
        or_(
            and_(JbkStyle.workflow_version == 1, JbkStyle.current_node == STOCK_NODE, JbkStyle.flow_status == "进行中"),
            and_(JbkStyle.workflow_version == VERSION, active_listing,
                 or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status.not_in(("已完成", "已取消")))),
        ),
    ).order_by(JbkStyle.id)
    candidates = db.execute(query.with_only_columns(JbkStyle.id, JbkStyle.style_no)).all()
    facts = _read_available_facts(db, (style_no for _, style_no in candidates))
    result["pending"] = [style_no for _, style_no in candidates if style_no not in facts]
    ids = [style_id for style_id, style_no in candidates if style_no in facts]
    if not ids:
        return result
    ready = query.where(JbkStyle.id.in_(ids))
    if not dry_run:
        ready = ready.with_for_update(of=JbkStyle).execution_options(populate_existing=True)
    for style in db.scalars(ready):
        fact = facts.get(style.style_no)
        if not fact:
            continue
        r = _active_v2_node(db, style) if style.workflow_version == VERSION else None
        if style.workflow_version == VERSION and r is None:
            result["pending"].append(style.style_no)
            continue
        if not dry_run:
            _complete_stock(db, style, fact, r)
        result["completed"].append(style.style_no)
    return result
