"""采购入口重算及采购单观察：三方通过＋建档完成，旧历史不猜新结论。"""
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session
from jinbankuai.domain.flow import node_order
from jinbankuai.storage.models import JbkPurchaseOrder, JbkStyle, JbkWorkflowNode
from jinbankuai.storage import meeting_workflow as workflow

ORDER_NODE = "采购"


def styles_with_po(db: Session) -> list[str]:
    return list(db.scalars(select(JbkPurchaseOrder.style_no).where(JbkPurchaseOrder.style_no.is_not(None)).distinct()))


def advance_by_purchase_order(db: Session, *, dry_run: bool = False) -> dict:
    result = {"moved": [], "skipped": [], "observed": [], "opened": [], "pending_open": [],
              "target": "登记QC", "dry_run": dry_run}

    def has_node(name, status=None):
        query = select(JbkWorkflowNode.id).where(JbkWorkflowNode.style_id == JbkStyle.id,
                                                JbkWorkflowNode.node == name)
        if status:
            query = query.where(JbkWorkflowNode.status == status)
        return query.exists()

    # 同步时补查既有v2真实事实：不要求先有采购单才创建采购待办。
    ready_without_node = and_(JbkStyle.workflow_version == workflow.VERSION,
                             or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status.not_in(("已完成", "已取消"))),
                             has_node("三方审版", "passed"), has_node("建档", "passed"),
                             ~has_node(ORDER_NODE))
    with_po = styles_with_po(db)
    candidates = select(JbkStyle).where(or_(JbkStyle.style_no.in_(with_po), ready_without_node)).order_by(JbkStyle.id)
    for candidate in db.scalars(candidates):
        style = candidate
        if not dry_run:
            style = db.scalar(select(JbkStyle).where(JbkStyle.id == candidate.id).with_for_update().execution_options(populate_existing=True))
        reason = None
        if style.flow_status in ("已完成", "已取消"):
            reason = f"状态 {style.flow_status}"
        elif style.workflow_version != workflow.VERSION:
            reason = "历史流程待人工核对"
        elif pending := workflow.procurement_requirements(db, style):
            reason = "待核验：" + "、".join(pending)
        if reason:
            result["skipped"].append({"style_no": style.style_no, "why": reason})
            continue
        before = style.current_node
        r = workflow.node(db, style.id, ORDER_NODE)
        initialized = False
        if r is None:
            if style.current_node and node_order(style.current_node) > node_order(ORDER_NODE):
                result["skipped"].append({"style_no": style.style_no, "why": "历史位置已在采购之后，采购事实缺失待人工核对"})
                continue
            result["pending_open"].append(style.style_no)
            if dry_run:
                continue
            workflow.reconcile(db, style)
            r = workflow.node(db, style.id, ORDER_NODE)
            initialized = r is not None
            if initialized:
                result["opened"].append(style.style_no)
        orders = list(db.scalars(select(JbkPurchaseOrder).where(JbkPurchaseOrder.style_no == style.style_no)))
        valid = [po for po in orders if po.po_no and po.order_date and po.qty is not None and po.qty > 0]
        if r is not None and r.status == "active" and valid:
            result["observed"].append({"style_no": style.style_no, "purchase_orders": sorted({p.po_no for p in valid})})
            # reconcile已在同事务观察过订单，不重复结算同一动作。
            if not dry_run and not initialized:
                workflow.purchase_observed(db, style, valid)
        if not dry_run and before != style.current_node:
            result["moved"].append({"style_no": style.style_no, "from": before, "to": style.current_node})
    return result
