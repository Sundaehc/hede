"""业务完成后结算对应待办。

前端 2026-11-11 要求：业务子页做完，对应待办要后端原子结算，
不能靠前端再手工点一次「完成任务」。

规则（用户口径）：
  - 结算按「款 + 环节」精确匹配，不按整款所有任务无脑结算
  - 只结算还没结束的（待接收/处理中），已完成、已取消的不动
  - 结算时记一条节点日志说明是业务完成触发的，不是人工勾的
"""

from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from jinbankuai.storage.models import JbkNodeLog, JbkTask

OPEN_STATUS = ("待接收", "处理中", "待处理", "待启动")


def settle_tasks(
    db: Session,
    *,
    style_no: str,
    node: str,
    operator: str | None,
    reason: str,
) -> list[int]:
    """把某款某环节还没结束的待办结算掉，返回被结算的任务 id。

    不 commit，由调用方在同一个事务里提交。
    """
    if not style_no or not node:
        return []
    tasks = db.execute(
        select(JbkTask).where(
            JbkTask.style_no == style_no,
            JbkTask.node == node,
            JbkTask.status.in_(OPEN_STATUS),
        )
    ).scalars().all()
    if not tasks:
        return []

    now = datetime.now(timezone.utc)
    for t in tasks:
        t.status = "已完成"
        t.done_at = now

    db.add(
        JbkNodeLog(
            style_no=style_no,
            from_node=node,
            to_node=node,
            change_time=now,
            source="business",
            operator=operator,
            remark=f"{reason}，待办自动结算 {len(tasks)} 条",
        )
    )
    return [t.id for t in tasks]


def open_task_count(db: Session, *, style_no: str, node: str) -> int:
    """还没结算的待办条数，用来判断业务完成后还剩什么。"""
    from sqlalchemy import func

    return db.execute(
        select(func.count())
        .select_from(JbkTask)
        .where(
            JbkTask.style_no == style_no,
            JbkTask.node == node,
            JbkTask.status.in_(OPEN_STATUS),
        )
    ).scalar_one()
