"""摄影完成目录存在本货号目录 -> 完成已启动的视觉制作大环节。"""

import argparse
import sys
from pathlib import Path


from jinbankuai.storage.completed_details import sync_completed_details  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402


def main(*, source_checks=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="写入目录依据并完成视觉大环节")
    mode.add_argument("--dry", action="store_true", help="只读预览（默认）")
    parser.add_argument("--style-no", action="append", help="只核验指定完整款号；可重复传入")
    args = parser.parse_args()
    with get_session_factory()() as db:
        try:
            result = sync_completed_details(db, dry_run=not args.apply, style_nos=args.style_no, source_checks=source_checks)
            if args.apply:
                db.commit()
            else:
                db.rollback()
        except Exception:
            db.rollback()
            raise
    print(f"待核验：{result['candidates']} 款；扫描目录：{result['scanned_directories']}，匹配货号目录：{result['matched']} 款")
    print(f"{'已完成' if args.apply else '可完成'} 视觉制作：{len(result['completed'])} 款；原已完成：{len(result['already_done'])} 款；跳过：{len(result['skipped'])} 款")
    for item in result["completed"]:
        target = f" → {item['to_node']}" if "to_node" in item else ""
        print(f"  {item['style_no']}  {item['from_node']}{target}  {item['evidence']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
