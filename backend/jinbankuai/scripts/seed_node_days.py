"""把 18 个节点定义写入 jbk_node_days，标准天数留空等业务填。

幂等：已存在的节点只更新名称，不覆盖已填的天数。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/seed_node_days.py
"""

import sys
from pathlib import Path


from sqlalchemy import select  # noqa: E402

from jinbankuai.domain.nodes import ALL_NODES  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkNodeDays  # noqa: E402


def main() -> int:
    db = get_session_factory()()
    try:
        existing = {r.node_no: r for r in db.execute(select(JbkNodeDays)).scalars().all()}
        added = updated = 0
        for node in ALL_NODES:
            row = existing.get(node.no)
            if row is None:
                db.add(
                    JbkNodeDays(
                        node_no=node.no,
                        node_name=node.name,
                        days=None,
                        is_critical=node.is_critical,
                        remark=node.source,
                    )
                )
                added += 1
            elif row.node_name != node.name:
                row.node_name = node.name
                updated += 1
        db.commit()
        total = db.execute(select(JbkNodeDays)).scalars().all()
        print(f"新增 {added} 个，改名 {updated} 个，当前共 {len(total)} 个节点")
        for r in total:
            print(f"  {r.node_no} {r.node_name}  days={r.days} critical={r.is_critical}")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
