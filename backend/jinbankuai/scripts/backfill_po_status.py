"""按入库单回写采购单到货状态。

口径（先按 identity 整体判断，同 identity 多单暂不分摊，等王伟规则）：
- 该 identity 的采购总量 = 所有采购单行 qty 之和
- 该 identity 的入库总量 = 进货单明细 quantity 之和（deleted_at is null）
- 入库量 0            -> 未到货
- 0 < 入库量 < 采购量   -> 部分到货
- 入库量 >= 采购量      -> 已到货

幂等：每次全量重算 status，不依赖上次结果。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/backfill_po_status.py --dry
    .venv/Scripts/python.exe scripts/backfill_po_status.py
"""

import sys
from collections import defaultdict
from pathlib import Path


from sqlalchemy import select, text  # noqa: E402

from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkPurchaseOrder  # noqa: E402

INBOUND_SQL = """
select d.product_identity_id as pid, sum(d.quantity) as in_qty
from public.inventory_details d
join public.inventory_records r on r.id = d.document_id
where r.document_type = '进货单' and r.deleted_at is null
  and d.product_identity_id is not null
group by 1
"""


def main() -> int:
    dry = "--dry" in sys.argv
    Session = get_session_factory()
    db = Session()
    try:
        rows = db.execute(select(JbkPurchaseOrder)).scalars().all()
        inbound = {
            r.pid: float(r.in_qty or 0)
            for r in db.execute(text(INBOUND_SQL)).mappings().all()
        }
        print(f"采购单行 {len(rows)}，入库 identity {len(inbound)}")

        po_total: dict[int, float] = defaultdict(float)
        for po in rows:
            if po.product_identity_id is not None:
                po_total[po.product_identity_id] += float(po.qty or 0)

        counts = {"已到货": 0, "部分到货": 0, "未到货": 0}
        for po in rows:
            pid = po.product_identity_id
            if pid is None:
                status = "未到货"
            else:
                arrived = inbound.get(pid, 0.0)
                ordered = po_total[pid]
                if arrived <= 0:
                    status = "未到货"
                elif ordered > 0 and arrived >= ordered:
                    status = "已到货"
                else:
                    status = "部分到货"
            counts[status] += 1
            if not dry:
                po.status = status

        if dry:
            db.rollback()
        else:
            db.commit()
        print("状态分布:", counts)
        print("（--dry 模式未写库）" if dry else "已提交")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
