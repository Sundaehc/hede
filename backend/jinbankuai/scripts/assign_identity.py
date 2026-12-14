"""给所有款分配永久身份号。

规则（用户 2026-11-11）：款进系统就该自动分配，一个款一个，不随颜色变。

能复用的先复用：
  1. 选款表里同款号已有的身份号（58 个款）
  2. 来源映射表里已绑定到该款号的（1 个款）
剩下的新生成。
"""

import sys
import uuid
from pathlib import Path


from sqlalchemy import select, text  # noqa: E402

from jinbankuai.storage.db import get_engine, get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkStyle  # noqa: E402


def existing_map() -> dict[str, str]:
    """款号 -> 已存在的身份号。"""
    found: dict[str, str] = {}
    with get_engine().connect() as c:
        for style_no, pid in c.execute(
            text(
                "select style_no, permanent_style_id from jinbankuai.jbk_selection "
                "where style_no is not null and permanent_style_id is not null"
            )
        ).fetchall():
            found.setdefault(style_no, pid)
        for style_no, pid in c.execute(
            text(
                "select style_no, permanent_style_id from jinbankuai.jbk_buyer_style_link "
                "where style_no is not null and permanent_style_id is not null"
            )
        ).fetchall():
            found.setdefault(style_no, pid)
    return found


def main() -> int:
    known = existing_map()
    db = get_session_factory()()
    try:
        reused = created = 0
        used_ids = {
            pid for pid in db.execute(select(JbkStyle.permanent_style_id)).scalars().all() if pid
        }
        for style in db.execute(select(JbkStyle).order_by(JbkStyle.style_no)).scalars().all():
            if style.permanent_style_id:
                continue
            pid = known.get(style.style_no)
            if pid and pid not in used_ids:
                style.permanent_style_id = pid
                used_ids.add(pid)
                reused += 1
                continue
            pid = str(uuid.uuid4())
            while pid in used_ids:
                pid = str(uuid.uuid4())
            style.permanent_style_id = pid
            used_ids.add(pid)
            created += 1
        db.commit()
        total = db.execute(select(JbkStyle)).scalars().all()
        have = sum(1 for s in total if s.permanent_style_id)
        print(f"复用已有身份号 {reused} 个，新生成 {created} 个")
        print(f"现在 {have}/{len(total)} 个款有身份号")
        sample = total[:3]
        for s in sample:
            print(f"   {s.style_no} -> {s.permanent_style_id}")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
