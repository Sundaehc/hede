"""把库里残留的旧节点名洗成现行 13 节点名。

同步脚本写入前已经走 normalize_node，正常不会再有旧名；
但历史数据里还留着少量（例如 jbk_task.node = 「到货」）。

这些值会带来一个很隐蔽的问题：按节点名去 join 节点表时匹配不上，
节点编号取不到，那一条就会被「从审版开始」的范围条件静默丢掉，
既不报错也不显示，很难发现。

    python scripts/normalize_legacy_nodes.py --dry
    python scripts/normalize_legacy_nodes.py
"""

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]

from sqlalchemy import text  # noqa: E402

from jinbankuai.domain.flow import NODE_BY_NAME, normalize_node  # noqa: E402
from jinbankuai.storage.db import get_engine  # noqa: E402

COLUMNS = [
    ("jbk_style", "current_node"),
    ("jbk_node_log", "from_node"),
    ("jbk_node_log", "to_node"),
    ("jbk_task", "node"),
    ("jbk_node_days", "node_name"),
    ("jbk_style_step", "node"),
]


def main() -> int:
    dry = "--dry" in sys.argv
    eng = get_engine()

    print("=== 找出所有不在现行定义里的节点名 ===")
    fixes: list[tuple[str, str, str, str, int]] = []
    for table, col in COLUMNS:
        with eng.connect() as conn:
            rows = conn.execute(
                text(
                    f"select {col}, count(1) from jinbankuai.{table} "
                    f"where {col} is not null group by 1"
                )
            ).fetchall()
        for value, n in rows:
            if value in NODE_BY_NAME:
                continue
            target = normalize_node(value)
            print(f"   {table}.{col} = 「{value}」({n} 行) → 「{target}」")
            if target is None:
                print(f"      ⚠ 归一后还是空的，这个值不认识，先不动，需要人工确认")
                continue
            fixes.append((table, col, value, target, n))

    if not fixes:
        print("   没有需要洗的旧名")
        return 0

    if dry:
        print(f"\n--dry 模式未写库，实际会改 {sum(x[4] for x in fixes)} 行")
        return 0

    with eng.begin() as conn:
        for table, col, old, new, _ in fixes:
            r = conn.execute(
                text(f"update jinbankuai.{table} set {col} = :n where {col} = :o"),
                {"n": new, "o": old},
            )
            print(f"   {table}.{col}: 「{old}」→「{new}」{r.rowcount} 行")

    print("\n完成")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
