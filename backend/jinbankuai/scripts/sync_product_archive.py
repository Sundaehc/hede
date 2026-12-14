"""中台正式商品档案存在本款 -> 完成建档，开启定价并重算采购。"""
import argparse
import sys
from pathlib import Path


from jinbankuai.storage.archive_observation import advance_by_product_archive
from jinbankuai.storage.db import get_session_factory


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="按已有关联身份完成建档")
    mode.add_argument("--dry", action="store_true", help="只读预览（默认）")
    args = parser.parse_args()
    with get_session_factory()() as db:
        try:
            result = advance_by_product_archive(db, dry_run=not args.apply)
            if args.apply:
                db.commit()
            else:
                db.rollback()
        except Exception:
            db.rollback()
            raise
    print(f"{'已完成' if args.apply else '可完成'}建档：{len(result['completed'])} 款；待档案：{len(result['pending'])} 款；未满足识别条件：{len(result['skipped'])} 款")
    for item in result["completed"]:
        print(f"  {item['style_no']}：命中{item['matched_count']}条正式档案，档案ID {item['record_ids']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
