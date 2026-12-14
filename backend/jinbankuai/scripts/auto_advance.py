"""有采购单的款自动过掉下单确认。

用户 2026-11-11：有采购单就可以推了。

单独跑：
    .venv/Scripts/python.exe scripts/auto_advance.py
    .venv/Scripts/python.exe scripts/auto_advance.py --dry
"""

import sys
from pathlib import Path


from jinbankuai.storage import auto_flow  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402


def main() -> int:
    dry = "--dry" in sys.argv
    db = get_session_factory()()
    try:
        result = auto_flow.advance_by_purchase_order(db, dry_run=dry)
        if dry:
            db.rollback()
        else:
            db.commit()
        moved = result["moved"]
        print(f"目标节点：{result['target']}")
        print(f"{'可推进' if dry else '已推进'}：{len(moved)} 个款")
        for m in moved[:10]:
            print(f"   {m['style_no']}  {m['from']} → {m['to']}")
        if len(moved) > 10:
            print(f"   ……还有 {len(moved) - 10} 个")
        if result["skipped"]:
            print(f"跳过：{len(result['skipped'])} 个（已完成/已取消）")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
