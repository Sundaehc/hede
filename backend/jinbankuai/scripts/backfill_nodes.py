"""按采购单回填前段节点（下单）。

数据源：jinbankuai.jbk_purchase_order 的最早 order_date。
只对「当前节点还没走到下单」的款推进，不倒退、不覆盖后段节点。
幂等：每次先删 source='purchase_order' 的日志，再按当前数据重建。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/backfill_nodes.py --dry
    .venv/Scripts/python.exe scripts/backfill_nodes.py
"""

import sys
from collections import defaultdict
from pathlib import Path


from sqlalchemy import delete, select  # noqa: E402

from jinbankuai.domain.nodes import node_order  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkNodeLog, JbkPurchaseOrder, JbkStyle  # noqa: E402

SOURCE = "purchase_order"
ORDER_NODE = "采购"
ORDER_ORDER = node_order(ORDER_NODE)


def main() -> int:
    dry = "--dry" in sys.argv
    Session = get_session_factory()
    db = Session()
    try:
        styles = db.execute(select(JbkStyle)).scalars().all()
        orders = db.execute(
            select(JbkPurchaseOrder.style_no, JbkPurchaseOrder.order_date).where(
                JbkPurchaseOrder.style_no.is_not(None)
            )
        ).all()

        first_order: dict[str, object] = {}
        for style_no, order_date in orders:
            if not style_no or order_date is None:
                continue
            cur = first_order.get(style_no)
            if cur is None or order_date < cur:
                first_order[style_no] = order_date
        print(f"款 {len(styles)} 个，有采购单的款 {len(first_order)} 个")

        if not dry:
            deleted = db.execute(delete(JbkNodeLog).where(JbkNodeLog.source == SOURCE)).rowcount
            print(f"清理旧日志：{deleted} 条")

        moved = skipped = 0
        for style in styles:
            if style.flow_status == "已取消":
                continue
            first = first_order.get(style.style_no)
            if first is None:
                continue

            cur = node_order(style.current_node) if style.current_node else -1
            if cur >= ORDER_ORDER:
                skipped += 1
                continue

            if dry:
                print(f"  推进 {style.style_no}: {style.current_node} -> {ORDER_NODE} @ {first}")
                moved += 1
                continue

            db.add(
                JbkNodeLog(
                    style_no=style.style_no,
                    from_node=style.current_node,
                    to_node=ORDER_NODE,
                    change_time=first,
                    source=SOURCE,
                    remark="采购单回填",
                )
            )
            style.current_node = ORDER_NODE
            style.node_enter_time = first
            if style.flow_status in (None, "待启动"):
                style.flow_status = "进行中"
            moved += 1

        if dry:
            db.rollback()
        else:
            db.commit()
        print(f"推进：{moved} 个款，已在后段跳过：{skipped} 个款")
        print("（--dry 模式未写库）" if dry else "已提交")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

