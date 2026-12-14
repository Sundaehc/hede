"""用选款表的买手回填主档空缺。

主档「买手」这一列在飞书里基本没人填（295 个款里只有 1 个有值），
但选款表同款号上有买手，按款号精确匹配补上，不做模糊匹配。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/backfill_buyer.py           # 只看会改什么
    .venv/Scripts/python.exe scripts/backfill_buyer.py --apply   # 真正写入
"""

import sys
from pathlib import Path


from sqlalchemy import select  # noqa: E402

from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkSelection, JbkStyle  # noqa: E402


def main() -> int:
    apply = "--apply" in sys.argv
    Session = get_session_factory()
    db = Session()
    try:
        # 选款表里填了款号和买手的记录，同款号取第一条
        rows = db.execute(
            select(JbkSelection.style_no, JbkSelection.buyer)
            .where(JbkSelection.style_no.is_not(None), JbkSelection.style_no != "")
            .where(JbkSelection.buyer.is_not(None), JbkSelection.buyer != "")
            .order_by(JbkSelection.id)
        ).all()
        buyer_of: dict[str, str] = {}
        for style_no, buyer in rows:
            buyer_of.setdefault(style_no.strip(), buyer.strip())

        styles = db.execute(
            select(JbkStyle).where(JbkStyle.style_no.in_(list(buyer_of)))
        ).scalars().all()

        todo = [
            s for s in styles if not (s.buyer or "").strip() and buyer_of.get(s.style_no)
        ]
        print(f"选款表可回填款号：{len(buyer_of)} 个，主档匹配到 {len(styles)} 个，需要补买手 {len(todo)} 个")
        for s in todo:
            print(f"  {s.style_no}: {buyer_of[s.style_no]}")
            if apply:
                s.buyer = buyer_of[s.style_no]

        if apply and todo:
            db.commit()
            print(f"已写入 {len(todo)} 条")
        elif todo:
            print("未写入，加 --apply 才执行")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
