"""从已同步的任务记录重建节点时间线。

做三件事：
1. 用任务的完成时间生成 jbk_node_log（时间线的数据来源）
2. 把当前节点的负责人回填到款主表
3. 把当前节点的进入时间校准到最近一次事件

幂等：只重建 source='feishu_task' 的日志，手工产生的日志不动。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/rebuild_timeline.py
"""

import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path


from sqlalchemy import delete, select  # noqa: E402

from jinbankuai.domain.nodes import node_order  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkNodeLog, JbkStyle, JbkTask  # noqa: E402

SOURCE = "feishu_task"


def main() -> int:
    Session = get_session_factory()
    db = Session()
    try:
        # 1. 清掉上次自动生成的日志
        deleted = db.execute(delete(JbkNodeLog).where(JbkNodeLog.source == SOURCE)).rowcount
        print(f"清理旧日志：{deleted} 条")

        styles = {s.style_no: s for s in db.execute(select(JbkStyle)).scalars().all()}
        tasks = db.execute(select(JbkTask)).scalars().all()
        print(f"款 {len(styles)} 个，任务 {len(tasks)} 条")

        # 2. 按款聚合任务
        by_style: dict[str, list[JbkTask]] = defaultdict(list)
        for t in tasks:
            if t.style_no:
                by_style[t.style_no].append(t)

        logs_added = 0
        owner_filled = 0
        time_fixed = 0

        for style_no, tlist in by_style.items():
            style = styles.get(style_no)
            if style is None:
                continue

            # 已完成且有完成时间的任务，按时间排序
            done = sorted(
                [t for t in tlist if t.done_at and t.status == "已完成"],
                key=lambda x: x.done_at,
            )

            prev_node = None
            for t in done:
                db.add(
                    JbkNodeLog(
                        style_no=style_no,
                        from_node=prev_node,
                        to_node=t.node,
                        change_time=t.done_at,
                        source=SOURCE,
                        operator=t.owner,
                        remark=f"任务完成（{t.role or '—'}）",
                    )
                )
                logs_added += 1
                prev_node = t.node

            # 3. 当前节点的负责人：优先取该节点未完成任务，其次取已完成
            cur = style.current_node
            if cur:
                same = [t for t in tlist if t.node == cur]
                if same:
                    active = [t for t in same if t.status in ("待接收", "处理中")]
                    pick = sorted(active or same, key=lambda x: x.created_at_task or datetime.min.replace(tzinfo=timezone.utc), reverse=True)[0]
                    if pick.owner and not style.owner:
                        style.owner = pick.owner
                        owner_filled += 1

                # 4. 当前节点进入时间：该节点最近一次事件；没有就用最早的未完成
                events = [t.done_at or t.created_at_task for t in tlist if t.node == cur and (t.done_at or t.created_at_task)]
                if events:
                    style.node_enter_time = max(events)
                    time_fixed += 1

        db.commit()
        print(f"生成时间线日志：{logs_added} 条")
        print(f"回填负责人：{owner_filled} 个款")
        print(f"校准进入时间：{time_fixed} 个款")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
