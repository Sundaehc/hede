"""正式商品档案存在本款即完成建档；只读中台，不创建第二份商品档案。

来源对应用户提供的46列商品导入模板。货号/原始货号精确匹配本款，
或明确的本款+该行颜色代码；不凭工厂货号、照片、近似货号认领PENDING身份。
"""
from datetime import datetime, timezone

from sqlalchemy import or_, select, text

from jinbankuai.config import get_settings
from jinbankuai.storage.models import JbkBuyerSource, JbkBuyerStyleLink, JbkNodeLog, JbkPickingDecision, JbkStyle

SOURCE = "public.cbanner_womens_products"
# 运维最小只读授权和部署预检共用，不给应用账号写中台档案的权限。
SOURCE_COLUMNS = (
    "id", "sku", "original_sku", "color_code", "factory_sku", "product_name", "supplier_name",
    "upper_material", "lining_material", "outsole_material", "insole_material", "cost_price",
    "deleted_at", "created_at", "updated_at", "last_imported_at",
)


def read_archive_fact(db, style_no):
    if not style_no or style_no.startswith("PENDING-"):
        return None
    # LIKE仅用来缩小索引范围，最终是完整等值判断；%/_按货号字面量处理。
    pattern = style_no.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    rows = db.execute(text(f"""
        select {', '.join(f'p.{column}' for column in SOURCE_COLUMNS)}, pi.id AS product_identity_id
        from {SOURCE} p
        left join public.product_archive_identities pi
            on pi.source_table = 'cbanner_womens_products' and pi.source_product_id = p.id
               and pi.brand = 'cbanner_womens' and pi.is_active
        where p.deleted_at is null and (p.sku like :pattern or p.original_sku like :pattern)
          and (p.sku = :style_no or p.original_sku = :style_no
               or (nullif(trim(p.color_code), '') is not null
                   and (p.sku = :style_no || trim(p.color_code) or p.original_sku = :style_no || trim(p.color_code))))
        order by p.id
    """), {"style_no": style_no, "pattern": pattern}).mappings().all()
    if not rows:
        return None
    # 与系统已有更长正式款冲突的色码归属不自动认领。
    known = list(db.scalars(select(JbkStyle.style_no).where(
        JbkStyle.style_no != style_no, JbkStyle.style_no.startswith(style_no, autoescape=True),
    )))
    rows = [r for r in rows if not any(
        len(other) > len(style_no) and other.startswith(style_no)
        and any(code == other or code == other + (r["color_code"] or "").strip()
                for code in (r["sku"], r["original_sku"])) for other in known
    )]
    if not rows:
        return None
    return {"source": SOURCE, "style_no": style_no, "matched_count": len(rows), "records": [
        {key: ((value.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
                if value.tzinfo else value.isoformat(sep=" ")) if isinstance(value, datetime)
                else str(value) if key == "cost_price" and value is not None else value)
         for key, value in r.items()} for r in rows
    ]}


def _eligible(db, style):
    from jinbankuai.storage import meeting_workflow as flow
    if (style.workflow_version != flow.VERSION or style.brand_code != get_settings().brand_code
            or style.flow_status in ("已完成", "已取消") or not style.permanent_style_id
            or style.style_no.startswith("PENDING-") or flow.archive_waits_for_approval(db, style)):
        return False
    archive = flow.node(db, style.id, "建档")
    if archive is not None:
        return archive.status == "active" and not flow.forward_blockers(db, style)
    # 提前建档沿用人工保存语义，但必须存在当前版本的同意和精确身份绑定。
    decision = db.scalar(select(JbkPickingDecision).where(
        JbkPickingDecision.permanent_style_id == style.permanent_style_id,
        JbkPickingDecision.style_no == style.style_no, JbkPickingDecision.decision == "accept",
    ).order_by(JbkPickingDecision.decided_at.desc()).limit(1))
    if decision is None or flow.forward_blockers(db, style):
        return False
    source = db.scalar(select(JbkBuyerSource).where(JbkBuyerSource.source_key == decision.source_key))
    link = db.scalar(select(JbkBuyerStyleLink).where(
        JbkBuyerStyleLink.source_key == decision.source_key,
        JbkBuyerStyleLink.permanent_style_id == style.permanent_style_id,
        JbkBuyerStyleLink.style_no == style.style_no,
    ).limit(1))
    return bool(source and source.active and source.source_revision == decision.source_revision and link)


def _fill_blanks(style, fact):
    records = fact["records"]
    def unique(key):
        return list(dict.fromkeys(str(r[key]).strip() for r in records if r.get(key) is not None and str(r[key]).strip()))
    # 资料只补空；成本价与工厂出货价不同，不用cost字段替代cost_price。
    for attr, key, limit in (("factory_no", "factory_sku", 256), ("factory", "supplier_name", 128)):
        value = "、".join(unique(key))
        if value and len(value) <= limit and not getattr(style, attr):
            setattr(style, attr, value)
    if not style.material:
        parts = []
        for key, label in (("upper_material", "鞋面"), ("lining_material", "内里"),
                           ("outsole_material", "大底"), ("insole_material", "鞋垫")):
            values = unique(key)
            if values:
                parts.append(label + "、".join(values))
        value = "，".join(parts)
        if value and len(value) <= 256:
            style.material = value
    prices = unique("cost_price")
    if style.cost is None and len(prices) == 1:
        from decimal import Decimal
        price = Decimal(prices[0])
        if price.is_finite() and 0 <= price < Decimal("10000000000000000") and price.as_tuple().exponent >= -2:
            style.cost = price


def advance_by_product_archive(db, *, dry_run=True):
    from jinbankuai.storage import meeting_workflow as flow
    if not dry_run and not get_settings().jinbankuai_write_enabled:
        raise RuntimeError("系统写入开关已关闭，未写入建档识别结果")
    result = {"source": SOURCE, "dry_run": dry_run, "completed": [], "pending": [], "skipped": []}
    candidates = list(db.scalars(select(JbkStyle).where(
        JbkStyle.brand_code == get_settings().brand_code, JbkStyle.workflow_version == flow.VERSION,
        or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status.not_in(("已完成", "已取消"))),
    ).order_by(JbkStyle.id)))
    for candidate in candidates:
        style = candidate if dry_run else db.scalar(select(JbkStyle).where(JbkStyle.id == candidate.id)
            .with_for_update().execution_options(populate_existing=True))
        if not _eligible(db, style):
            result["skipped"].append(style.style_no)
            continue
        fact = read_archive_fact(db, style.style_no)
        if fact is None:
            result["pending"].append(style.style_no)
            continue
        item = {"style_no": style.style_no, "matched_count": fact["matched_count"],
                "record_ids": [r["id"] for r in fact["records"]], "from_node": style.current_node}
        if not dry_run:
            now = datetime.now(timezone.utc)
            actor = {"id": "system:product_archive", "name": "系统商品档案核验"}
            _fill_blanks(style, fact)
            flow.on_archive(db, style, when=now, operator=actor["id"], actor=actor)
            node = flow.node(db, style.id, "建档")
            node.revision += 1
            node.data = {**(node.data or {}), "product_archive": {**fact,
                "observed_at": now.isoformat(timespec="microseconds").replace("+00:00", "Z"),
                "completion_time_basis": "system_observed_at"}}
            style.local_updated_at = now
            db.add(JbkNodeLog(style_no=style.style_no, from_node="建档", to_node="建档", change_time=now,
                source="product_archive", operator=actor["id"], remark="正式商品档案存在本款有效记录，完成建档"))
            item["to_node"] = style.current_node
        result["completed"].append(item)
    return result
