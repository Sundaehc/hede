"""从 inventory_records + inventory_details 同步进货订单到 jbk_purchase_order。

口径：
- 只读 public schema，document_type='进货订单'，deleted_at is null
- 同一主单、商品身份、SKU 聚合，同时保留全部明细 ID
- source_id = 中台单据ID:商品身份ID|SKU，唯一，重复执行不重复插入
- 已绑定中台身份的明细按档案品牌和货号取证，未绑定时仅在品牌明确时按历史规则匹配
- 13 位纯数字是条码，款号留空
- 品牌按供应商优先、仓库兜底判断；status 先留空

用法：
    cd backend
    .venv/Scripts/python.exe scripts/sync_purchase_orders.py
"""

import sys
from datetime import date
from decimal import Decimal
from pathlib import Path


from sqlalchemy import delete, select, text  # noqa: E402

from jinbankuai.domain.brands import detect_brand  # noqa: E402
from jinbankuai.config import get_settings
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkPurchaseOrder, JbkStyle  # noqa: E402

SOURCE_SQL = """
select r.id as record_id, r.document_number, r.supplier,
       r.date_value, r.extra_fields->>'delivery_date' as delivery_date,
       r.total_count, r.warehouse
from public.inventory_records r
where r.document_type = '进货订单' and r.deleted_at is null
"""

DETAIL_SQL = """
select d.id as detail_id, d.document_id as record_id, d.product_code, d.quantity, d.product_identity_id,
       pi.brand as identity_brand, pi.sku as identity_sku, pi.original_sku as identity_original_sku
from public.inventory_details d
join public.inventory_records r on r.id = d.document_id
left join public.product_archive_identities pi on pi.id = d.product_identity_id and pi.is_active
where r.document_type = '进货订单' and r.deleted_at is null
"""


def parse_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def extract_style(product_code: str | None, style_nos: list[str]) -> tuple[str | None, str]:
    """返回 (款号, 来源)。来源：match / strip / barcode / empty / unknown。"""
    if not product_code:
        return None, "empty"
    for style_no in style_nos:  # 已按长度倒序，长款号优先
        if product_code.startswith(style_no):
            return style_no, "match"
    if product_code.isdigit() and len(product_code) >= 13:
        return None, "barcode"
    # 款号 + 2 位颜色码（颜色码可能含字母，如 K3、E2）
    if 10 <= len(product_code) <= 14:
        return product_code[:-2], "strip"
    return None, "unknown"


def main() -> int:
    Session = get_session_factory()
    db = Session()
    settings = get_settings()
    try:
        from jinbankuai.storage.purchase_snapshot import lock_purchase_sync
        lock_purchase_sync(db, exclusive=True)
        style_nos = sorted(
            list(db.scalars(select(JbkStyle.style_no).where(JbkStyle.brand_code == settings.brand_code))),
            key=len,
            reverse=True,
        )
        records = db.execute(text(SOURCE_SQL)).mappings().all()
        details = db.execute(text(DETAIL_SQL)).mappings().all()
        print(f"源：进货订单 {len(records)} 单，明细 {len(details)} 行，款主表 {len(style_nos)} 款")

        by_record = {r["record_id"]: r for r in records}
        deleted = db.execute(delete(JbkPurchaseOrder)).rowcount
        print(f"清理旧数据：{deleted} 行")

        agg: dict[tuple[int, str | None, int | None], list] = {}
        for d in details:
            key = (d["record_id"], d["product_code"], d["product_identity_id"])
            agg.setdefault(key, []).append(d)

        counts = {"match": 0, "strip": 0, "barcode": 0, "empty": 0, "unknown": 0}
        brand_counts: dict[str, int] = {}
        rows = 0
        for (record_id, product_code, product_identity_id), source_rows in agg.items():
            rec = by_record.get(record_id)
            if rec is None:
                continue
            source = source_rows[0]
            brand = detect_brand(rec["supplier"], rec["warehouse"])
            style_no, how = None, "unknown"
            if source["identity_brand"] == "cbanner_womens":
                brand = settings.brand_name
                known = {style for code in (source["identity_sku"], source["identity_original_sku"])
                         for style, _ in [extract_style(code, style_nos)] if style in style_nos}
                if len(known) == 1:
                    style_no, how = known.pop(), "match"
            elif product_identity_id is None and brand == settings.brand_name:
                style_no, how = extract_style(product_code, style_nos)
                if style_no not in style_nos:
                    style_no = None
            counts[how] += 1
            brand_counts[brand] = brand_counts.get(brand, 0) + 1
            db.add(
                JbkPurchaseOrder(
                    po_no=rec["document_number"],
                    style_no=style_no,
                    supplier=rec["supplier"],
                    order_date=rec["date_value"],
                    delivery_date=parse_date(rec["delivery_date"]),
                    qty=sum((Decimal(row["quantity"] or 0) for row in source_rows), Decimal(0)),
                    status=None,
                    brand=brand,
                    source_id=f"{record_id}:{product_identity_id or ''}|{product_code or ''}",
                    source_record_id=record_id,
                    source_detail_ids=sorted(row["detail_id"] for row in source_rows),
                    product_identity_id=product_identity_id,
                )
            )
            rows += 1
        db.commit()
        print(f"写入：{rows} 行（去重后）")
        print(f"款号来源：{counts}")
        print(f"品牌分布：{brand_counts}")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
