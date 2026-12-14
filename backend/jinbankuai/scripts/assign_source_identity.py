"""给还没有永久身份号的来源补一个。

用户 2026-11-11：来源进系统就该自动分配身份号，不该等人同意。
同步脚本以后新建来源会直接分配，这个脚本补历史数据。
"""

import sys
import uuid
from pathlib import Path


from sqlalchemy import select  # noqa: E402

from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkBuyerSource, JbkBuyerStyleLink  # noqa: E402


def main() -> int:
    dry = "--dry" in sys.argv
    db = get_session_factory()()
    try:
        missing = db.execute(
            select(JbkBuyerSource)
            .outerjoin(JbkBuyerStyleLink, JbkBuyerStyleLink.source_key == JbkBuyerSource.source_key)
            .where(JbkBuyerStyleLink.id.is_(None))
            .order_by(JbkBuyerSource.imported_at)
        ).scalars().all()
        print(f"没有身份号的来源：{len(missing)} 条")
        if dry:
            for s in missing[:10]:
                print(f"   {s.source_record_uuid[:8]} {s.buyer_label}")
            return 0

        used = {
            pid
            for pid in db.execute(select(JbkBuyerStyleLink.permanent_style_id)).scalars().all()
            if pid
        }
        for s in missing:
            pid = str(uuid.uuid4())
            while pid in used:
                pid = str(uuid.uuid4())
            used.add(pid)
            db.add(
                JbkBuyerStyleLink(
                    source_key=s.source_key,
                    permanent_style_id=pid,
                    style_no=None,
                    assignment_mode="auto",
                )
            )
        db.commit()
        print(f"已分配 {len(missing)} 个身份号")
        left = db.execute(
            select(JbkBuyerSource)
            .outerjoin(JbkBuyerStyleLink, JbkBuyerStyleLink.source_key == JbkBuyerSource.source_key)
            .where(JbkBuyerStyleLink.id.is_(None))
        ).scalars().all()
        print(f"仍没有的：{len(left)} 条")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
