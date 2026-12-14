"""按共享样品表的到样日期自动结算拍照样。"""
import argparse
import sys
from pathlib import Path


from jinbankuai.storage.db import get_session_factory
from jinbankuai.storage.photo_sample_observation import sync_photo_samples


def main(*, source_checks=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="保存核验结果")
    mode.add_argument("--dry", action="store_true", help="只读预览（默认）")
    parser.add_argument("--style-no", action="append", help="仅核验指定款号，可重复传入")
    args = parser.parse_args()
    with get_session_factory()() as db:
        result = sync_photo_samples(db, dry_run=not args.apply, style_nos=args.style_no, source_checks=source_checks)
        if args.apply:
            db.commit()

    action = "已" if args.apply else "预计"
    print(f"{action}完成拍照样 {len(result['completed'])} 款，更新日期 {len(result['corrected'])} 款，"
          f"{action}推进拍摄 {len(result['advanced'])} 款")
    print(f"匹配在途及历史款 {result['matched']} 款，到样日期缺失或有歧义 {result['missing_dates']} 款，"
          f"等待前置或轮次核对 {len(result['skipped'])} 款")
    for item in result["advanced"]:
        print(f"  {item['style_no']}  {item['completion_date']}  {item['skus']} 色")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
