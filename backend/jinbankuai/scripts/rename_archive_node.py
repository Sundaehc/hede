"""把「正式建档」改名为「建档」，并清掉取消掉的两个小步骤。

用户 2026-11-13 定：原「正式建档」改叫「建档」，不再拆
「编内部货号」「维护货品参数」两个小步骤，整个环节只保留一次正式保存。

节点名存在数据库里是中文，改名必须同步洗数据，否则历史日志、
任务归属、标准时长配置都会对不上新名字。

只改名称，不动任何时间、身份号、操作记录。

    python scripts/rename_archive_node.py --dry
    python scripts/rename_archive_node.py
"""

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]

from sqlalchemy import text  # noqa: E402

from jinbankuai.storage.db import get_engine  # noqa: E402

OLD = "正式建档"
NEW = "建档"

# (表, 列)：所有存主节点中文名的位置
NODE_COLUMNS = [
    ("jbk_style", "current_node"),
    ("jbk_node_log", "from_node"),
    ("jbk_node_log", "to_node"),
    ("jbk_task", "node"),
    ("jbk_node_days", "node_name"),
    ("jbk_step_owner", "node"),
    ("jbk_style_step", "node"),
]

# 取消的两个小步骤
DROPPED_STEPS = ("编内部货号", "维护货品参数")


def main() -> int:
    dry = "--dry" in sys.argv
    eng = get_engine()

    print("=== 改名 ===")
    total = 0
    for table, col in NODE_COLUMNS:
        with eng.connect() as conn:
            n = conn.execute(
                text(f"select count(1) from jinbankuai.{table} where {col} = :o"),
                {"o": OLD},
            ).scalar()
        print(f"   {table}.{col:<14} {n} 条")
        total += n

    print(f"\n   合计 {total} 条需要改")
    if total == 0:
        print("   已经是新名了")
    elif not dry:
        for table, col in NODE_COLUMNS:
            with eng.begin() as conn:
                r = conn.execute(
                    text(
                        f"update jinbankuai.{table} set {col} = :n where {col} = :o"
                    ),
                    {"n": NEW, "o": OLD},
                )
                if r.rowcount:
                    print(f"   已改 {table}.{col}: {r.rowcount} 条")

    print("\n=== 清掉取消的小步骤记录 ===")
    with eng.connect() as conn:
        states = conn.execute(
            text(
                "select node, step, status, count(1) from jinbankuai.jbk_style_step "
                "where step = any(:steps) group by 1,2,3"
            ),
            {"steps": list(DROPPED_STEPS)},
        ).fetchall()
        owners = conn.execute(
            text(
                "select step_code, count(1) from jinbankuai.jbk_step_owner "
                "where step_code in ('04-01','04-02') group by 1"
            )
        ).fetchall()

    for node, step, status, n in states:
        print(f"   step 记录 {node}/{step} {status}: {n} 条")
    for code, n in owners:
        print(f"   负责人配置 {code}: {n} 条")
    if not states and not owners:
        print("   没有需要清的记录")

    if dry:
        print("\n--dry 模式未写库")
        return 0

    # 负责人配置：这两个步骤已经不存在，配置留着也没用，直接删
    with eng.begin() as conn:
        r = conn.execute(
            text(
                "delete from jinbankuai.jbk_step_owner "
                "where step_code in ('04-01','04-02')"
            )
        )
        if r.rowcount:
            print(f"   已删负责人配置 {r.rowcount} 条")

    print("\n完成。step 记录按用户要求只读留存，没有删除。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
