"""把单步骤节点的负责人配置挪到节点级。

用户 2026-11-16：一个节点下只有一个步骤时，等于这个步骤的功能和负责人
一起挪到节点上。

所以「判断要不要」的 02-01、定价的 10-01，配置要从步骤级搬到节点级；
步骤级那几条同时删掉，免得同一个节点两处都能配、互相打架。

多步骤节点的步骤配置一条不动。

    python scripts/promote_node_owners.py --dry
    python scripts/promote_node_owners.py
"""

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]

from sqlalchemy import text  # noqa: E402

from jinbankuai.domain.flow import MAIN_NODES, steps_of  # noqa: E402
from jinbankuai.storage.db import get_engine  # noqa: E402


def main() -> int:
    dry = "--dry" in sys.argv
    eng = get_engine()

    single = [n for n in MAIN_NODES if len(steps_of(n.name)) == 1]
    print("=== 单步骤节点 ===")
    for n in single:
        s = steps_of(n.name)[0]
        print(f"   {n.no} {n.name}  ←  {s.code} {s.name}")

    if not single:
        print("没有单步骤节点，不用迁移")
        return 0

    print("\n=== 现有步骤级配置 ===")
    todo: list[tuple[str, str, str, str, str | None]] = []
    for n in single:
        s = steps_of(n.name)[0]
        with eng.connect() as conn:
            rows = conn.execute(
                text(
                    "select scope, style_no, open_id, updated_by from jinbankuai.jbk_step_owner "
                    "where step_code = :c"
                ),
                {"c": s.code},
            ).fetchall()
        print(f"   {s.code} {s.name}: {len(rows)} 条")
        for scope, style_no, open_id, updated_by in rows:
            print(f"      scope={scope} style_no={style_no} open_id={open_id[:16]}...")
            todo.append((n.name, scope, style_no, open_id, updated_by))

    if not todo:
        print("\n   没有要搬的配置")
        return 0

    if dry:
        print(f"\n--dry 模式未写库，实际会搬 {len(todo)} 条")
        return 0

    with eng.begin() as conn:
        for node_name, scope, style_no, open_id, updated_by in todo:
            # 节点级已经存在同一个人就不重复插（唯一约束会挡）
            conn.execute(
                text(
                    """
                    insert into jinbankuai.jbk_step_owner
                        (scope, style_no, step_code, node, open_id, updated_by)
                    values (:scope, :style_no, null, :node, :oid, :by)
                    on conflict do nothing
                    """
                ),
                {
                    "scope": scope,
                    "style_no": style_no,
                    "node": node_name,
                    "oid": open_id,
                    "by": updated_by,
                },
            )
        # 步骤级配置搬完就删，避免两处都能配
        for n in single:
            s = steps_of(n.name)[0]
            conn.execute(
                text("delete from jinbankuai.jbk_step_owner where step_code = :c"),
                {"c": s.code},
            )

    print(f"\n已搬 {len(todo)} 条到节点级，步骤级配置已清空")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
