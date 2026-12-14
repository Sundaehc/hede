"""采购核对摘要：按稳定业务字段指纹，不依赖每小时重建的明细行ID。"""
from decimal import Decimal
import hashlib
import json

from sqlalchemy import select, text

from jinbankuai.storage.models import JbkPurchaseOrder, JbkStyle


def lock_purchase_sync(db, *, exclusive=False):
    """分配持共享事务锁，采购全量同步持排他锁，避免读完校验后单据被替换。"""
    fn = "pg_advisory_xact_lock" if exclusive else "pg_advisory_xact_lock_shared"
    db.execute(text(f"select {fn}(hashtextextended(:key, 0))"),
               {"key": f"{JbkStyle.__table__.schema}:purchase_sync"})


def valid_order_condition():
    return (JbkPurchaseOrder.po_no.is_not(None), JbkPurchaseOrder.po_no != "",
            JbkPurchaseOrder.order_date.is_not(None), JbkPurchaseOrder.qty > 0)


def is_valid_order(row):
    return bool(row.po_no and row.order_date and row.qty is not None and row.qty > 0)


def read_context(db, style):
    lock_purchase_sync(db)
    rows = list(db.scalars(select(JbkPurchaseOrder).where(JbkPurchaseOrder.style_no == style.style_no)
                           .execution_options(populate_existing=True)))
    details = [{"po_no": p.po_no, "supplier": p.supplier,
                "order_date": p.order_date.isoformat() if p.order_date else None,
                "delivery_date": p.delivery_date.isoformat() if p.delivery_date else None,
                "qty": format(Decimal(p.qty).normalize(), "f") if p.qty is not None else None,
                "source_id": p.source_id, "product_identity_id": p.product_identity_id, "brand": p.brand,
                "source_record_id": p.source_record_id, "source_detail_ids": p.source_detail_ids}
               for p in rows]
    details.sort(key=lambda row: json.dumps(row, ensure_ascii=False, sort_keys=True))
    content = {"style_id": style.id, "permanent_style_id": style.permanent_style_id,
               "style_no": style.style_no, "factory": style.factory, "factory_no": style.factory_no,
               "details": details}
    token = hashlib.sha256(json.dumps(content, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    return {"token": token, "detail_count": len(details),
            "valid_detail_count": sum(is_valid_order(p) for p in rows),
            "order_count": len({p.po_no for p in rows if p.po_no}),
            "valid_order_count": len({p.po_no for p in rows if is_valid_order(p)}),
            "suppliers": sorted({p.supplier for p in rows if p.supplier}),
            "assignment_scope": "style"}
