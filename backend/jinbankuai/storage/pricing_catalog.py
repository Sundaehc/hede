"""Read-only pricing catalog based on independent archived and priced facts."""

from sqlalchemy import and_, func, select, true
from sqlalchemy.orm import Session, aliased

from jinbankuai.config import get_settings
from jinbankuai.storage import jinbankuai_repository as repo
from jinbankuai.storage.models import JbkStyle, JbkWorkflowNode


def _catalog_order(columns):
    return columns.archive_completed_at.desc().nulls_last(), columns.permanent_style_id


def list_products(
    db: Session,
    *,
    pricing_status: str,
    style_no: str | None,
    permanent_style_id: str | None,
    page: int,
    page_size: int,
) -> tuple[list[dict], int]:
    archive = aliased(JbkWorkflowNode, name="archive_fact")
    price = aliased(JbkWorkflowNode, name="price_fact")
    # 款永久身份、(style_id, node) 均有唯一约束；图片只在分页后补充，不放大清单行数。
    filtered = (
        select(
            JbkStyle.permanent_style_id,
            JbkStyle.style_no,
            JbkStyle.factory,
            JbkStyle.cost,
            archive.completed_at.label("archive_completed_at"),
            price.id.is_not(None).label("priced"),
            price.data["price"].astext.label("price"),
            price.completed_at.label("priced_at"),
            price.actor.label("priced_by"),
        )
        .select_from(JbkStyle)
        .join(archive, and_(
            archive.style_id == JbkStyle.id,
            archive.node == "建档",
            archive.status == "passed",
        ))
        .outerjoin(price, and_(
            price.style_id == JbkStyle.id,
            price.node == "定价",
            price.status == "passed",
        ))
        .where(func.trim(JbkStyle.permanent_style_id) != "")
    )
    if style_no is not None:
        filtered = filtered.where(JbkStyle.style_no == style_no)
    if permanent_style_id is not None:
        filtered = filtered.where(JbkStyle.permanent_style_id == permanent_style_id)
    if pricing_status == "priced":
        filtered = filtered.where(price.id.is_not(None))
    elif pricing_status == "unpriced":
        filtered = filtered.where(price.id.is_(None))

    eligible = filtered.cte("eligible_pricing_products")
    # A single statement gives the page and total from the same database snapshot,
    # including when a requested page has no rows.
    count = select(func.count().label("total")).select_from(eligible).subquery()
    batch = (
        select(eligible)
        .order_by(*_catalog_order(eligible.c))
        .offset((page - 1) * page_size)
        .limit(page_size)
        .subquery("pricing_page")
    )
    rows = db.execute(
        select(count.c.total, *batch.c)
        .select_from(count.outerjoin(batch, true()))
        .order_by(*_catalog_order(batch.c))
    ).mappings().all()
    total = rows[0]["total"]
    visible = [row for row in rows if row["style_no"] is not None]
    images = repo.style_image_map(db, [row["style_no"] for row in visible])
    brand_name = get_settings().brand_name
    items = []
    for row in visible:
        image_url = images.get(row["style_no"])
        items.append({
            "permanent_style_id": row["permanent_style_id"],
            "style_no": row["style_no"],
            "image": {"url": image_url, "thumbnail_url": image_url} if image_url else None,
            "brand_name": brand_name,
            "factory": row["factory"],
            "cost": row["cost"],
            "archive_completed_at": row["archive_completed_at"],
            "pricing_status": "priced" if row["priced"] else "unpriced",
            "price": row["price"],
            "priced_at": row["priced_at"],
            "priced_by": row["priced_by"],
        })
    return items, total
