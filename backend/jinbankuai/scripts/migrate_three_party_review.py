"""三方审版从「审版」独立成支线：迁移旧记录。

原动作：node='审版', step='三方审版（总部/允硕/赫德）', code='03-04'
新位置：node='三方审版'（独立支线，排在 03 和 04 之间）
动作 code 03-04 不变，负责人、时间、操作人、备注全部保留。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/migrate_three_party_review.py --dry
    .venv/Scripts/python.exe scripts/migrate_three_party_review.py
"""

import sys
from pathlib import Path


from sqlalchemy import text  # noqa: E402

from jinbankuai.storage.db import get_engine  # noqa: E402

OLD_NODE = "审版"
NEW_NODE = "三方审版"
STEP = "三方审版（总部/允硕/赫德）"
CODE = "03-04"


def main() -> int:
    dry = "--dry" in sys.argv
    engine = get_engine()

    with engine.begin() as conn:
        rows = conn.execute(
            text(
                "select node, step, count(1) from jinbankuai.jbk_style_step "
                "where step = :s group by node, step"
            ),
            {"s": STEP},
        ).fetchall()
        print("=== 迁移前 ===")
        print(f"  动作记录: {[tuple(r) for r in rows] or '无'}")

        owners = conn.execute(
            text(
                "select node, step_code, count(1) from jinbankuai.jbk_step_owner "
                "where step_code = :c group by node, step_code"
            ),
            {"c": CODE},
        ).fetchall()
        print(f"  负责人: {[tuple(r) for r in owners] or '无'}")

        if dry:
            print("\n--dry 模式，未写入")
            return 0

        print("\n=== 开始迁移 ===")
        n = conn.execute(
            text(
                "update jinbankuai.jbk_style_step set node = :new "
                "where step = :s and node = :old"
            ),
            {"new": NEW_NODE, "s": STEP, "old": OLD_NODE},
        ).rowcount
        print(f"  动作记录 node: {n}")

        m = conn.execute(
            text(
                "update jinbankuai.jbk_step_owner set node = :new "
                "where step_code = :c and node = :old"
            ),
            {"new": NEW_NODE, "c": CODE, "old": OLD_NODE},
        ).rowcount
        print(f"  负责人 node: {m}")

        # 节点定长表里没有三方审版这一行的话补一行，方便配标准天数
        exists = conn.execute(
            text("select count(1) from jinbankuai.jbk_node_days where node_name = :n"),
            {"n": NEW_NODE},
        ).scalar_one()
        if not exists:
            conn.execute(
                text(
                    "insert into jinbankuai.jbk_node_days (node_no, node_name, days, is_critical) "
                    "values ('03A', :n, null, false)"
                ),
                {"n": NEW_NODE},
            )
            print("  标准天数表: 补了一行 03A")

        print("\n=== 迁移后 ===")
        rows = conn.execute(
            text(
                "select node, step, count(1) from jinbankuai.jbk_style_step "
                "where step = :s group by node, step"
            ),
            {"s": STEP},
        ).fetchall()
        print(f"  动作记录: {[tuple(r) for r in rows] or '无'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
