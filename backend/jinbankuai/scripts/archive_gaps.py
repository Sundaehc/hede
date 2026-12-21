"""建档缺项清单：按 4 个必填项扫全部款，缺什么列出来。

必填（用户 2026-11-10 口径）：成本、材质、工厂货号、图片

用法：
    python scripts/archive_gaps.py              打印统计 + 前 20 条
    python scripts/archive_gaps.py --fill-factory-no   先从买手表补工厂货号
    python scripts/archive_gaps.py --csv out.csv       导出全量
"""

import argparse
import csv
import sys
from collections import Counter
from pathlib import Path


from sqlalchemy import select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from config import load_settings  # noqa: E402
from jinbankuai.storage.jinbankuai_repository import us3_style_covers  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkSelection, JbkStyle  # noqa: E402
from storage.us3_image_storage import UCloudUS3ImageStorage  # noqa: E402

# 必填项 -> 说明
REQUIRED = ("cost", "material", "factory_no", "image")
LABEL = {
    "cost": "成本",
    "material": "材质",
    "factory_no": "工厂货号",
    "image": "图片",
}


def fill_factory_no(db: Session) -> int:
    """从买手表把工厂货号补到款表。一个款多个货号用「、」连。"""
    by_style: dict[str, list[str]] = {}
    for sel in db.execute(
        select(JbkSelection).where(JbkSelection.factory_no.isnot(None))
    ).scalars().all():
        no = (sel.factory_no or "").strip()
        if not no or not sel.style_no:
            continue
        bucket = by_style.setdefault(sel.style_no, [])
        if no not in bucket:
            bucket.append(no)

    filled = 0
    for style in db.execute(select(JbkStyle)).scalars().all():
        if (style.factory_no or "").strip():
            continue
        nos = by_style.get(style.style_no)
        if not nos:
            continue
        style.factory_no = "、".join(nos)
        filled += 1
    db.commit()
    return filled


def scan(db: Session) -> list[dict]:
    styles = db.execute(select(JbkStyle).order_by(JbkStyle.style_no)).scalars().all()
    covers = us3_style_covers(db, [s.style_no for s in styles])
    rows = []
    for style in styles:
        missing = []
        if style.cost is None:
            missing.append("cost")
        if not (style.material or "").strip():
            missing.append("material")
        if not (style.factory_no or "").strip():
            missing.append("factory_no")
        if not covers.get(style.style_no):
            missing.append("image")
        if not missing:
            continue
        rows.append({
            "style_no": style.style_no,
            "node": style.current_node,
            "missing": missing,
            "missing_label": "、".join(LABEL[m] for m in missing),
        })
    return rows


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fill-factory-no", action="store_true", help="先从买手表补工厂货号")
    ap.add_argument("--csv", help="导出全量明细到这个路径")
    args = ap.parse_args()

    db = get_session_factory()()
    try:
        db.info["us3_image_storage"] = UCloudUS3ImageStorage.from_settings(load_settings(require_database=False))
        if args.fill_factory_no:
            n = fill_factory_no(db)
            print(f"从买手表补了 {n} 个款的工厂货号")

        total = db.execute(select(JbkStyle)).scalars().all()
        rows = scan(db)

        print(f"\n款总数 {len(total)}，有缺项 {len(rows)}，齐全 {len(total) - len(rows)}")
        counter = Counter()
        for r in rows:
            for m in r["missing"]:
                counter[m] += 1
        print("\n按项统计：")
        for key in REQUIRED:
            print(f"  {LABEL[key]:6s} 缺 {counter[key]:3d} 款")

        # 缺 2 项以上的最该先补
        multi = [r for r in rows if len(r["missing"]) > 1]
        print(f"\n缺 2 项及以上：{len(multi)} 款")
        for r in multi[:15]:
            print(f"  {r['style_no']:14s} 缺 {r['missing_label']}")

        if args.csv:
            path = Path(args.csv)
            with path.open("w", newline="", encoding="utf-8-sig") as fh:
                w = csv.writer(fh)
                w.writerow(["款号", "当前节点", "缺项", "缺项数"])
                for r in rows:
                    w.writerow([r["style_no"], r["node"] or "", r["missing_label"], len(r["missing"])])
            print(f"\n已导出 {len(rows)} 条到 {path}")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
