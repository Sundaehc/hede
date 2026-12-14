"""修 node_enter_time 被刷成同步时刻的历史数据。

背景：sync_from_feishu 原来在飞书取不到时间时兜底写 now()，
结果每跑一次同步，那些款的「进入当前节点时间」就被刷成当时那一刻，
停留时间永远显示 0，超期永远算不出来（用户 2026-11-13 要求修）。

同步逻辑已经改成「取不到就不覆盖」，这个脚本负责把已经被写坏的值补回来。

怎么认出假值：飞书的日期字段都落在零点，带时分秒的就是 now() 写进去的；
再加上同一分钟扎堆出现，就一定是批量同步刷的，不是人手填的。

    python scripts/repair_node_enter_time.py --dry
    python scripts/repair_node_enter_time.py
"""

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]

from sqlalchemy import text  # noqa: E402

from jinbankuai.storage.db import get_engine  # noqa: E402

# 同一分钟有这么多款，就不可能是巧合，一定是同步批量刷的
FAKE_THRESHOLD = 10

SUSPECT_SQL = """
    select date_trunc('minute', node_enter_time) as minute, count(1) as n
    from jinbankuai.jbk_style
    where node_enter_time is not null
      and node_enter_time::time <> '00:00:00'
    group by 1
    having count(1) >= :th
    order by 2 desc
"""

ROWS_SQL = """
    select s.style_no,
           (select max(l.change_time)
              from jinbankuai.jbk_node_log l
             where l.style_no = s.style_no
               and l.to_node = s.current_node) as log_t
    from jinbankuai.jbk_style s
    where date_trunc('minute', s.node_enter_time) = :m
      and s.node_enter_time::time <> '00:00:00'
"""


def main() -> int:
    dry = "--dry" in sys.argv
    with get_engine().begin() as conn:
        buckets = conn.execute(text(SUSPECT_SQL), {"th": FAKE_THRESHOLD}).fetchall()

        if not buckets:
            print("没有发现扎堆的假值，不用修")
            return 0

        print(f"发现 {len(buckets)} 个可疑时刻：")
        fixed = 0
        cleared = 0
        for minute, n in buckets:
            rows = conn.execute(text(ROWS_SQL), {"m": minute}).fetchall()
            to_log = [(r[0], r[1]) for r in rows if r[1] is not None]
            to_null = [r[0] for r in rows if r[1] is None]
            print(
                f"   {minute} 共 {n} 款 → 能用日志补 {len(to_log)} 款，"
                f"没有日志置空 {len(to_null)} 款"
            )
            if dry:
                continue

            for style_no, log_t in to_log:
                conn.execute(
                    text(
                        "update jinbankuai.jbk_style set node_enter_time = :t "
                        "where style_no = :s"
                    ),
                    {"t": log_t, "s": style_no},
                )
                fixed += 1
            for style_no in to_null:
                conn.execute(
                    text(
                        "update jinbankuai.jbk_style set node_enter_time = null "
                        "where style_no = :s"
                    ),
                    {"s": style_no},
                )
                cleared += 1

        if dry:
            print("\n--dry 模式未写库")
        else:
            print(f"\n已修：用日志补 {fixed} 款，置空 {cleared} 款")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
