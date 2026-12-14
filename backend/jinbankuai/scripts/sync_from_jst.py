"""用聚水潭数据补「入库上架」「销售」节点日志。

- 入库：jst_purchase_inbound_daily 最早入库日 + 累计入库量；
- 销售：jst_daily_sales 最早销售日 + 累计净销量；
- 口径：public 只读，不覆盖飞书 current_node；
- 幂等：先删 source in ('inventory','jst') 的 13/14 日志再重建，11 到货保持不动。
"""

import sys
from datetime import date, datetime, time
from pathlib import Path


from sqlalchemy import select, text  # noqa: E402

from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkNodeLog, JbkStyle  # noqa: E402

INBOUND_SQL = text(
    """
    select style_color_code as code,
           min(inbound_date) as first_date,
           sum(inbound_quantity) as qty
    from public.jst_purchase_inbound_daily
    where style_color_code is not null
    group by style_color_code
    """
)

SALES_SQL = text(
    """
    select style_code as code,
           min(sales_date) as first_date,
           sum(net_sales_quantity) as qty
    from public.jst_daily_sales
    where style_code is not null
    group by style_code
    """
)


def to_dt(d) -> datetime | None:
    if d is None:
        return None
    if isinstance(d, str):
        d = date.fromisoformat(d)
    return datetime.combine(d, time.min).replace(tzinfo=datetime.now().astimezone().tzinfo)


def match(styles: list[str], rows) -> dict[str, tuple]:
    """按款号前缀匹配，取最早日期并累加数量。"""
    out: dict[str, tuple] = {}
    for code, first_date, qty in rows:
        if not code:
            continue
        for s in styles:
            if code.startswith(s):
                cur = out.get(s)
                if cur is None:
                    out[s] = (first_date, qty or 0)
                else:
                    out[s] = (
                        min(cur[0], first_date) if cur[0] and first_date else (cur[0] or first_date),
                        (cur[1] or 0) + (qty or 0),
                    )
                break
    return out


def main() -> int:
    Session = get_session_factory()
    db = Session()
    try:
        styles = db.execute(select(JbkStyle.style_no)).scalars().all()
        print(f"款数 {len(styles)}")

        inbound_rows = db.execute(INBOUND_SQL).fetchall()
        print(f"入库行 {len(inbound_rows)}")
        sales_rows = db.execute(SALES_SQL).fetchall()
        print(f"销售行 {len(sales_rows)}")

        inbound = match(styles, inbound_rows)
        sales = match(styles, sales_rows)

        removed = db.execute(
            text(
                "delete from jinbankuai.jbk_node_log "
                "where to_node in ('入库上架','销售') and source in ('inventory','jst')"
            )
        ).rowcount
        print(f"清除旧日志 {removed}")

        created = {"入库上架": 0, "销售": 0}
        for style_no, (first_date, qty) in inbound.items():
            db.add(
                JbkNodeLog(
                    style_no=style_no,
                    from_node=None,
                    to_node="入库上架",
                    change_time=to_dt(first_date),
                    source="jst",
                    remark=f"聚水潭入库 {first_date} 共 {qty} 件",
                )
            )
            created["入库上架"] += 1
        for style_no, (first_date, qty) in sales.items():
            db.add(
                JbkNodeLog(
                    style_no=style_no,
                    from_node=None,
                    to_node="销售",
                    change_time=to_dt(first_date),
                    source="jst",
                    remark=f"聚水潭销售 {first_date} 起 净销 {qty} 件",
                )
            )
            created["销售"] += 1
        db.commit()
        print(f"新增 入库上架 {created['入库上架']}，销售 {created['销售']}")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
