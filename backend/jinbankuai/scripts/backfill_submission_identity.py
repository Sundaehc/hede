"""给早期已提交、但没有永久身份号的提报补分配身份。

2026-11-17 加 jbk_buyer_submission.permanent_style_id 时没有回填，
因为当时库里一条已提交的提报都没有。以后如果出现（回滚、导入、
或者别的原因），跑这个脚本补上。

规则和提交时一致：
  - 已经有了就跳过，不覆盖
  - 没有就分配一个新 UUID，同时建 jbk_buyer_style_link
  - style_no 留空，等建档时再绑

    python scripts/backfill_submission_identity.py --dry
    python scripts/backfill_submission_identity.py
"""

import sys
from pathlib import Path
from uuid import uuid4

BACKEND = Path(__file__).resolve().parents[1]

from sqlalchemy import select  # noqa: E402

from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkBuyerStyleLink, JbkBuyerSubmission  # noqa: E402


def main() -> int:
    dry = "--dry" in sys.argv
    db = get_session_factory()()
    try:
        rows = db.execute(
            select(JbkBuyerSubmission).where(
                JbkBuyerSubmission.state == "submitted",
                JbkBuyerSubmission.permanent_style_id.is_(None),
            )
        ).scalars().all()

        if not rows:
            print("没有需要补的提报")
            return 0

        print(f"找到 {len(rows)} 条已提交但没身份号的提报")
        for row in rows:
            link = None
            if row.source_key:
                link = db.execute(
                    select(JbkBuyerStyleLink).where(
                        JbkBuyerStyleLink.source_key == row.source_key
                    )
                ).scalar_one_or_none()

            if link is not None:
                # 已经有链路，直接挂回草稿，不重新分号
                print(f"   {row.draft_uuid[:8]} → 复用已有身份 {link.permanent_style_id[:8]}")
                if not dry:
                    row.permanent_style_id = link.permanent_style_id
                continue

            pid = str(uuid4())
            print(f"   {row.draft_uuid[:8]} → 新分配 {pid[:8]}")
            if dry:
                continue
            if row.source_key:
                db.add(
                    JbkBuyerStyleLink(
                        source_key=row.source_key,
                        permanent_style_id=pid,
                        style_no=None,
                        confirmed_by=row.submitted_name,
                        assignment_mode="manual",
                    )
                )
            row.permanent_style_id = pid

        if dry:
            print("\n--dry 模式未写库")
        else:
            db.commit()
            print("\n完成")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
