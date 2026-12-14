"""从 public.gj_merged_product_info 给款表补工厂货号。

规则：goods_code 形如 R6163175D06（款号+颜色码），按款号前缀匹配，
一个款多个工厂货号用「、」连（跟 inner_no 的写法一致）。
"""

import sys
from collections import defaultdict
from pathlib import Path


from sqlalchemy import select, text  # noqa: E402

from jinbankuai.storage.db import get_engine, get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkStyle  # noqa: E402


def collect() -> dict[str, list[str]]:
    db = get_session_factory()()
    try:
        styles = [s.style_no for s in db.execute(select(JbkStyle)).scalars().all()]
    finally:
        db.close()

    style_set = set(styles)
    pats = [s + "%" for s in styles]
    by_style: dict[str, list[str]] = defaultdict(list)
    with get_engine().connect() as c:
        rows = c.execute(
            text(
                "select goods_code, factory_code from public.gj_merged_product_info "
                "where goods_code like any(:pats) and factory_code is not null and factory_code <> ''"
            ),
            {"pats": pats},
        ).fetchall()
    for goods_code, factory_code in rows:
        code = (goods_code or "").strip()
        factory_code = (factory_code or "").strip()
        if not code or not factory_code:
            continue
        for cut in (len(code), 10, 9, 8, 7):
            prefix = code[:cut]
            if prefix in style_set:
                if factory_code not in by_style[prefix]:
                    by_style[prefix].append(factory_code)
                break
    return by_style


def main() -> int:
    by_style = collect()
    db = get_session_factory()()
    try:
        filled = 0
        longest = 0
        for style in db.execute(select(JbkStyle)).scalars().all():
            nos = by_style.get(style.style_no)
            if not nos:
                continue
            joined = "、".join(nos)
            longest = max(longest, len(joined))
            if style.factory_no == joined:
                continue
            style.factory_no = joined
            filled += 1
        db.commit()
        miss = [s for s in db.execute(select(JbkStyle.style_no)).scalars().all() if s not in by_style]
        print(f"补了 {filled} 个款的工厂货号")
        print(f"最长货号串 {longest} 字符")
        print(f"仍补不到 {len(miss)} 个: {miss[:10]}")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
