"""从 public.inventory_records 补「到货」「销售」节点日志。

规则：
- 只补 jbk_node_log，不覆盖飞书给的 current_node；
- 到货取该款最早「进货单」日期，销售取最早「批发销售单」日期；
- 已存在同款同节点日志则跳过，可重复执行。
"""

import sys
from datetime import datetime, time, timezone
from pathlib import Path


from sqlalchemy import select, text  # noqa: E402

from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkNodeLog, JbkStyle  # noqa: E402

TZ = timezone.utc


def to_dt(d) -> datetime | None:
    if d is None:
        return None
    if isinstance(d, str):
        d = datetime.fromisoformat(d).date()
    return datetime.combine(d, time.min).replace(tzinfo=timezone.utc)


def main() -> int:
    dry = "--dry" in sys.argv
    Session = get_session_factory()
    db = Session()
    try:
        # 长款号优先，避免短款号把长款号的货吃掉（R616317 不该匹配 R6163175D01）
        styles = sorted(
            [s for s in db.execute(select(JbkStyle.style_no)).scalars().all() if s],
            key=len,
            reverse=True,
        )
        print(f"款数 {len(styles)}")

        def match_style(code: str | None) -> str | None:
            """精确匹配：款号开头，尾部最多 2 位颜色码。

            原来是裸 startswith，`R6163175` 会把 `R6163175ABC` 也吃掉。
            """
            if not code:
                return None
            for sn in styles:
                if code.startswith(sn) and len(code) - len(sn) <= 2:
                    return sn
            return None

        rows = db.execute(
            text(
                """
                select d.product_code,
                       min(r.date) filter (
                           where r.document_type = '进货单' and r.deleted_at is null
                       ) as first_in,
                       min(r.date) filter (
                           where r.document_type = '批发销售单' and r.deleted_at is null
                       ) as first_sale
                from public.inventory_details d
                join public.inventory_records r on r.id = d.document_id
                group by d.product_code
                """
            )
        ).fetchall()
        print(f"货号 {len(rows)} 条")

        existing = {
            (r.style_no, r.to_node)
            for r in db.execute(
                select(JbkNodeLog.style_no, JbkNodeLog.to_node).where(
                    JbkNodeLog.to_node.in_(["到货", "入库上架", "销售"])
                )
            ).all()
        }

        created = {"到货": 0, "入库上架": 0, "销售": 0}
        for style_no in styles:
            first_in = first_sale = None
            for code, dt_in, dt_sale in rows:
                if match_style(code) != style_no:
                    continue
                if dt_in and (first_in is None or dt_in < first_in):
                    first_in = dt_in
                if dt_sale and (first_sale is None or first_sale < first_sale):
                    first_sale = dt_sale

            # 销售节点 2026-11-11 已删，「到货」也被 2026-11-13 的流程图并进入库上架，
            # 都别再往里补——补了会被归一成「入库上架」，在时间线上伪造绿点
            for node, dt, source in (
                ("入库上架", first_in, "进货单"),
            ):
                if dt is None or (style_no, node) in existing:
                    continue
                created[node] += 1
                if dry:
                    continue
                db.add(
                    JbkNodeLog(
                        style_no=style_no,
                        from_node=None,
                        to_node=node,
                        change_time=to_dt(dt),
                        source="inventory",
                        remark=f"{source} {dt}",
                    )
                )
        if not dry:
            db.commit()
        print(f"新增 到货 {created['到货']}，销售 {created['销售']}" + ("（dry）" if dry else ""))
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
