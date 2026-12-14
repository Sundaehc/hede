"""摄影共享目录存在本款照片 -> 完成已启动的拍摄，开启视觉制作。"""
import argparse
import sys
from pathlib import Path


from jinbankuai.storage.photography_observation import sync_photography
from jinbankuai.storage.db import get_session_factory


def main(*, source_checks=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="记录目录及照片依据，完成拍摄")
    mode.add_argument("--dry", action="store_true", help="只读预览（默认）")
    parser.add_argument("--style-no", action="append", help="只核验指定完整款号；可重复传入")
    args = parser.parse_args()
    with get_session_factory()() as db:
        try:
            result = sync_photography(db, dry_run=not args.apply, style_nos=args.style_no, source_checks=source_checks)
            if args.apply:
                db.commit()
            else:
                db.rollback()
        except Exception:
            db.rollback()
            raise
    print(f"待核验：{result['candidates']} 款；扫描目录：{result['scanned_directories']}，有本款照片：{result['matched']} 款")
    print(f"{'已完成' if args.apply else '可完成'}拍摄：{len(result['completed'])} 款；原已完成：{len(result['already_done'])} 款；跳过：{len(result['skipped'])} 款")
    for item in result["completed"]:
        print(f"  {item['style_no']}  {item['asset_path']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
