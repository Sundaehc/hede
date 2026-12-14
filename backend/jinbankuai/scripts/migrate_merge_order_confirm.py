"""把「数量配码」「下单」合并成「下单确认」节点。

流程变更（2026-11-10 业务确定）：原主节点 05 数量配码、06 下单 合并为
05 下单确认，内部保留两个动作：
    05-01 数量配码（原名：配码确认）
    06-01 下单    （原名：上传下单数量）

迁移内容：
- jbk_style.current_node
- jbk_task.node
- jbk_node_log.from_node / to_node
- jbk_style_step.node / step
- jbk_step_owner.node / step_code
- jbk_node_days：两行合并成一行（05 下单确认）

旧的时间、操作人、日志 id 全部保留，不做删除，只改名称。
天数不求和：合并后的节点停留天数由时间线自然算出。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/migrate_merge_order_confirm.py --dry
    .venv/Scripts/python.exe scripts/migrate_merge_order_confirm.py
"""

import sys
from pathlib import Path


from sqlalchemy import text  # noqa: E402

from jinbankuai.storage.db import get_engine  # noqa: E402

OLD_NODES = ("数量配码", "配码", "下单")
NEW_NODE = "下单确认"
NEW_NO = "05"

# 动作旧名 -> 新名
STEP_RENAME = {
    "配码确认": "数量配码",
    "上传下单数量": "下单",
}


def main() -> int:
    dry = "--dry" in sys.argv
    engine = get_engine()

    with engine.begin() as conn:
        print("=== 迁移前 ===")
        for label, sql, args in [
            (
                "款 current_node",
                "select current_node, count(1) from jinbankuai.jbk_style "
                "where current_node = any(:old) group by current_node",
                {"old": list(OLD_NODES)},
            ),
            (
                "任务 node",
                "select node, count(1) from jinbankuai.jbk_task "
                "where node = any(:old) group by node",
                {"old": list(OLD_NODES)},
            ),
            (
                "节点日志",
                "select count(1) from jinbankuai.jbk_node_log "
                "where from_node = any(:old) or to_node = any(:old)",
                {"old": list(OLD_NODES)},
            ),
            (
                "动作记录",
                "select node, step, count(1) from jinbankuai.jbk_style_step "
                "where node = any(:old) group by node, step",
                {"old": list(OLD_NODES)},
            ),
        ]:
            rows = conn.execute(text(sql), args).fetchall()
            print(f"  {label}: {[tuple(r) for r in rows] or '无'}")

        if dry:
            print("\n--dry 模式，未写入")
            return 0

        print("\n=== 开始迁移 ===")

        n = conn.execute(
            text("update jinbankuai.jbk_style set current_node = :new where current_node = any(:old)"),
            {"new": NEW_NODE, "old": list(OLD_NODES)},
        ).rowcount
        print(f"  款 current_node: {n}")

        n = conn.execute(
            text("update jinbankuai.jbk_task set node = :new where node = any(:old)"),
            {"new": NEW_NODE, "old": list(OLD_NODES)},
        ).rowcount
        print(f"  任务 node: {n}")

        n = conn.execute(
            text(
                "update jinbankuai.jbk_node_log set from_node = :new "
                "where from_node = any(:old)"
            ),
            {"new": NEW_NODE, "old": list(OLD_NODES)},
        ).rowcount
        m = conn.execute(
            text(
                "update jinbankuai.jbk_node_log set to_node = :new "
                "where to_node = any(:old)"
            ),
            {"new": NEW_NODE, "old": list(OLD_NODES)},
        ).rowcount
        print(f"  节点日志 from/to: {n} / {m}")

        n = conn.execute(
            text("update jinbankuai.jbk_style_step set node = :new where node = any(:old)"),
            {"new": NEW_NODE, "old": list(OLD_NODES)},
        ).rowcount
        print(f"  动作记录 node: {n}")

        for old, new in STEP_RENAME.items():
            n = conn.execute(
                text(
                    "update jinbankuai.jbk_style_step set step = :new "
                    "where step = :old and node = :node"
                ),
                {"new": new, "old": old, "node": NEW_NODE},
            ).rowcount
            print(f"  动作记录 step {old} -> {new}: {n}")

        n = conn.execute(
            text("update jinbankuai.jbk_step_owner set node = :new where node = any(:old)"),
            {"new": NEW_NODE, "old": list(OLD_NODES)},
        ).rowcount
        print(f"  负责人 node: {n}")

        # 标准天数：两行合一，取更长的那个（都不求和），已经配过值才合并
        rows = conn.execute(
            text(
                "select id, node_no, node_name, days from jinbankuai.jbk_node_days "
                "where node_name = any(:old) order by node_no"
            ),
            {"old": list(OLD_NODES)},
        ).fetchall()
        if rows:
            keep = rows[0][0]
            days = [r[3] for r in rows if r[3] is not None]
            merged_days = max(days) if days else None
            conn.execute(
                text(
                    "update jinbankuai.jbk_node_days set node_no = :no, node_name = :name, "
                    "days = :days where id = :id"
                ),
                {"no": NEW_NO, "name": NEW_NODE, "days": merged_days, "id": keep},
            )
            drop_ids = [r[0] for r in rows[1:]]
            if drop_ids:
                conn.execute(
                    text("delete from jinbankuai.jbk_node_days where id = any(:ids)"),
                    {"ids": drop_ids},
                )
            print(f"  标准天数: 保留 1 行（days={merged_days}），删除 {len(drop_ids)} 行")
        else:
            print("  标准天数: 无需处理")

        print("\n=== 迁移后 ===")
        rows = conn.execute(
            text(
                "select current_node, count(1) from jinbankuai.jbk_style "
                "where current_node = :new group by current_node"
            ),
            {"new": NEW_NODE},
        ).fetchall()
        print(f"  款 current_node=下单确认: {[tuple(r) for r in rows] or '无'}")
        rows = conn.execute(
            text("select node_no, node_name, days from jinbankuai.jbk_node_days order by node_no")
        ).fetchall()
        print(f"  标准天数表: {[(r[0], r[1]) for r in rows]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
