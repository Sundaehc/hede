"""Per-line size snapshots belong to the initial decision, never to the final quantity."""
from collections.abc import Iterable

import sqlalchemy as sa
from fastapi import HTTPException
from sqlalchemy.orm import Session

from jinbankuai.domain.purchase_sizes import validate_sizes, with_ratios
from jinbankuai.storage.purchase_demands import ACTION

_ARCHIVE = sa.text("""
    select sku, color_code from public.cbanner_womens_products
    where deleted_at is null and sku = any(cast(:codes as text[]))
""")


def archive_styles(db: Session, goods: Iterable[str]) -> dict[str, str | None]:
    """Use the archive's explicit colour suffix, only on one exact active SKU match."""
    codes = list(dict.fromkeys(goods))
    styles = {}
    if codes:
        for sku, color in db.execute(_ARCHIVE, {"codes": codes}):
            suffix = (color or "").strip()
            if sku in styles or not suffix or not sku.endswith(suffix):
                styles[sku] = None
            else:
                styles[sku] = sku.removesuffix(suffix).strip() or None
    return styles


def snapshot_lines(db: Session, rows, allocations) -> list[dict]:
    """Validate the entire submission before storing its immutable receipt and stage links."""
    details = []
    for row, sizes in zip(rows, allocations, strict=True):
        n, quantity = row["line_no"], row["quantity"]
        try:
            entries = validate_sizes(sizes, quantity)
        except ValueError as exc:
            raise HTTPException(422, f"第 {n} 行配码有误，{exc}") from exc
        details.append(dict(line_no=n, goods_no=row["goods_no"], quantity=quantity, size_breakdown=with_ratios(entries)))
    styles = archive_styles(db, (r["goods_no"] for r in details))
    for detail in details:
        detail["style_no"] = styles.get(detail["goods_no"])
    return details


def read_line_details(db: Session, rows) -> list[dict]:
    """Batch-read only the linked first-stage snapshots. Never infer sizes for older lines."""
    sources = {r["request_id"] for r in rows}
    events = {r["submission_id"] for r in rows if r["submission_id"] is not None}
    saved = {}
    if events:
        a = ACTION.c
        stmt = sa.select(a.source_request_id, a.request_id, a.receipt["line_details"]).where(
            a.source_request_id.in_(sources), a.request_id.in_(events),
            sa.or_(a.kind == "create", (a.kind == "submission") & (a.action == "submit")))
        for source, event, details in db.execute(stmt):
            for detail in details or ():
                key = (source, event, detail["line_no"], detail["goods_no"], detail["quantity"])
                saved[key] = detail
    snapshots = [saved.get((r["request_id"], r["submission_id"], r["line_no"], r["goods_no"], r["quantity"]), {})
                 for r in rows]
    # A missing archive at filing time can be completed later without changing the historical receipt.
    current = archive_styles(db, (row["goods_no"] for row, item in zip(rows, snapshots) if not item.get("style_no")))
    return [dict(style_no=item.get("style_no") or current.get(row["goods_no"]),
                 size_breakdown=item.get("size_breakdown")) for row, item in zip(rows, snapshots)]
