"""把「已同意选款但还没有款号」的历史来源补上进度。

用户 2026-11-17：正式款号只有建档时才会产生，选款同意后不能因为没款号就停在原地。
2026-11-17 之后的同意会当场建占位款；这个脚本处理**在此之前**已经同意、
但当时只记了 `recorded` 没建款的历史记录。

做法和实时路径完全一致：按永久身份建 `PENDING-<uuid前12位>` 占位款，
写「判断要不要-选中」已完成，主节点推进到审版，再按审版小步骤放待办。
不猜任何业务结论，不伪造审核已完成。

用法：
    python scripts/backfill_pending_styles.py            # 只报告，不改
    python scripts/backfill_pending_styles.py --apply    # 真写
"""

import argparse
import sys
from pathlib import Path


from sqlalchemy import select  # noqa: E402

from jinbankuai.storage import jinbankuai_repository as repo  # noqa: E402
from jinbankuai.storage import task_open  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import (  # noqa: E402
    JbkBuyerSource,
    JbkBuyerStyleLink,
    JbkPickingDecision,
)


def find_candidates(db) -> list[dict]:
    """已同意、身份还在、但库里没有对应款记录的来源。"""
    rows = db.execute(
        select(JbkBuyerSource, JbkBuyerStyleLink, JbkPickingDecision)
        .join(JbkBuyerStyleLink, JbkBuyerStyleLink.source_key == JbkBuyerSource.source_key)
        .join(JbkPickingDecision, JbkPickingDecision.source_key == JbkBuyerSource.source_key)
        .where(
            JbkBuyerSource.active.is_(True),
            JbkPickingDecision.decision == "accept",
            (JbkBuyerStyleLink.style_no.is_(None)) | (JbkBuyerStyleLink.style_no == ""),
        )
        .distinct(JbkBuyerSource.source_key)
        .order_by(JbkBuyerSource.source_key, JbkPickingDecision.source_revision.desc())
    ).all()

    out = []
    for source, link, decision in rows:
        if not link.permanent_style_id:
            continue
        exists = db.execute(
            select(JbkBuyerStyleLink).where(
                JbkBuyerStyleLink.permanent_style_id == link.permanent_style_id,
                JbkBuyerStyleLink.style_no.is_not(None),
                JbkBuyerStyleLink.style_no != "",
            )
        ).first()
        if exists is not None:
            continue
        out.append(
            {
                "source_key": source.source_key,
                "source_record_uuid": source.source_record_uuid,
                "permanent_style_id": link.permanent_style_id,
                "decided_at": decision.decided_at,
                "buyer_label": source.buyer_label,
            }
        )
    return sorted(out, key=lambda item: item["decided_at"])


def apply_one(db, item: dict) -> dict:
    """按实时路径建占位款并推进到审版。"""
    link = db.execute(
        select(JbkBuyerStyleLink).where(
            JbkBuyerStyleLink.source_key == item["source_key"]
        )
    ).scalar_one_or_none()
    if link is None:
        return {"source_key": item["source_key"], "result": "link_missing"}

    style = repo._ensure_style_for_link(
        db, link, operator_name="系统回填", node="判断要不要"
    )
    repo._apply_picking_pass(
        db,
        style,
        "系统回填",
        "历史已同意的来源，按永久身份补建进度",
        done_at=item["decided_at"],
    )
    db.flush()
    return {
        "source_key": item["source_key"],
        "result": "created",
        "style_no": style.style_no,
        "current_node": style.current_node,
        "tasks": len(
            task_open.open_tasks(
                db, style_no=style.style_no, node=style.current_node or "", reason="回填补建"
            )
        ),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="补建无款号历史来源的进度")
    parser.add_argument("--apply", action="store_true", help="真写；不加只报告")
    args = parser.parse_args()

    db = get_session_factory()()
    try:
        items = find_candidates(db)
        print(f"待补来源 {len(items)} 条")
        if not items:
            print("没有需要补的")
            return 0

        for it in items:
            print(
                f"  {it['source_key']}  身份={str(it['permanent_style_id'])[:8]}  "
                f"买手={it['buyer_label']}  同意于={it['decided_at']}"
            )

        if not args.apply:
            print("\n只报告，没写库。要写加 --apply")
            return 0

        print()
        ok = failed = 0
        for it in items:
            try:
                r = apply_one(db, it)
                db.commit()
                if r["result"] == "created":
                    ok += 1
                    print(f"  ✅ {r['source_key']} -> {r['style_no']}（{r['current_node']}）")
                else:
                    failed += 1
                    print(f"  ⚠️ {r['source_key']} -> {r['result']}")
            except Exception as e:  # noqa: BLE001
                db.rollback()
                failed += 1
                print(f"  ❌ {it['source_key']}: {type(e).__name__}: {str(e)[:120]}")
        print(f"\n完成 {ok} 条，跳过/失败 {failed} 条")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
