"""进板块查询与持久化。

规范 6.1：筛选、聚合、计数、分页优先在数据库完成。
超期天数、停留天数都在 SQL 里算，不拉到 Python 循环。
"""

from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import TypedDict
import uuid
from urllib.parse import quote
from uuid import uuid4

from sqlalchemy import and_, case, cast, delete, false, func, literal, or_, select, text, tuple_
from sqlalchemy.dialects.postgresql import JSONB, aggregate_order_by
from sqlalchemy.exc import IntegrityError, ProgrammingError
from sqlalchemy.orm import Session

from jinbankuai.config import get_settings
from jinbankuai.domain.flow import (
    BACKFLOWS,
    BARCODE_PRINT,
    FITTING_SAMPLE,
    LEGACY_FITTING_LABELS,
    LEGACY_MAP,
    MAIN_NODES,
    NODE_BY_NAME,
    NODE_BY_NO,
    ORDER_APPROVAL,
    PHOTO_SAMPLE,
    PHOTO_SAMPLE_PENDING,
    PHOTO_SAMPLE_SOURCE,
    QC_REGISTRATION,
    SHIPMENT_QUALITY,
    SHIPMENT_QUALITY_LABEL,
    STAGE_BY_NO,
    STEP_ALIAS,
    STEP_BY_CODE,
    TIMER_BASES,
    documents_of,
    node_filter_values,
    node_order,
    normalize_node,
    step_name,
    steps_of,
    task_business,
)
from jinbankuai.domain.picking_platform import picking_platform, platform_options
from jinbankuai.storage import archive_observation, buyer_submission, contact_directory, meeting_workflow, purchase_snapshot, style_images
from jinbankuai.storage import task_open
from jinbankuai.storage.available_stock import LISTING_ACTORS, STOCK_NODE, STOCK_SOURCE
from jinbankuai.storage.legacy_photography import LEGACY_MARKER, PHOTO, PHOTO_SOURCE, VISUAL, VISUAL_SOURCE, directory_entered_at
from jinbankuai.storage.models import (
    JbkArchiveRequest,
    JbkWorkflowNode,
    JbkArrivalDiff,
    JbkBuyerMedia,
    JbkBuyerSource,
    JbkBuyerSubmission,
    JbkBuyerStyleLink,
    JbkDepartment,
    JbkDocument,
    JbkNodeDays,
    JbkNodeLog,
    JbkOperationLog,
    JbkPerson,
    JbkPersonJobTitle,
    JbkPickingDecision,
    JbkPickingMarkState,
    JbkPickingOperationsMark,
    JbkPickingRequest,
    JbkPurchaseOrder,
    JbkSelection,
    JbkStyle,
    JbkStyleBinding,
    JbkStepOwner,
    JbkStyleStep,
    JbkTask,
    SCHEMA,
)

PICKING_SOURCE_STATUSES = ("table_source_review", "missing_image_review", "manual_pending")


def _stay_hours_expr(entered_at):
    """已停留小时数（向下取整）。用户 2026-11-13 要求按小时制：

    10.1 15:00 进入、标准 2 天，就到 10.3 15:00 截止，不是按自然日翻篇。
    """
    return func.floor(
        func.extract("epoch", func.now() - entered_at) / Decimal(3600)
    )


def _standard_days_subquery():
    """节点标准天数，按节点名关联。hours 是权威值，days 保留兼容。"""
    return (
        select(JbkNodeDays.node_name, JbkNodeDays.days, JbkNodeDays.hours)
        .subquery("nd")
    )


def _registered_qc_record():
    """Same product's committed QC assignment; no fallback to the registrar or CC."""
    qc = JbkWorkflowNode.data["qc"]
    return (
        select(qc)
        .where(
            JbkWorkflowNode.style_id == JbkStyle.id,
            JbkWorkflowNode.node == QC_REGISTRATION,
            JbkWorkflowNode.status == "passed",
            qc["id_type"].astext == "open_id",
            func.jsonb_typeof(qc["id"]) == "string",
            func.trim(qc["id"].astext) != "",
        )
        .correlate(JbkStyle)
        .scalar_subquery()
    )


def _owner_name_filter(use_qc, qc_record, stored_name):
    return case((use_qc, func.nullif(func.jsonb_extract_path_text(qc_record, "name"), "")), else_=stored_name)


NODE_CONTACT_NAMES = tuple(name for name in NODE_BY_NAME if name != SHIPMENT_QUALITY)


def _configured_node_contacts():
    """One row per current node: contacts for display and filtering, not task assignees."""
    name = func.nullif(JbkPerson.name, "")
    order = JbkStepOwner.id
    person = func.jsonb_build_object(
        literal("id"), JbkStepOwner.open_id, literal("id_type"), literal("open_id"),
        literal("name"), func.coalesce(name, ""), literal("avatar_url"), JbkPerson.avatar_url,
    )
    return (
        select(
            JbkStepOwner.node,
            func.jsonb_agg(aggregate_order_by(person, order), type_=JSONB).label("owners"),
            func.string_agg(name, aggregate_order_by(literal("、"), order)).label("owner"),
            func.array_agg(name).label("names"),
        )
        .outerjoin(JbkPerson, JbkPerson.open_id == JbkStepOwner.open_id)
        .where(
            JbkStepOwner.scope == "default",
            JbkStepOwner.style_no.is_(None),
            JbkStepOwner.step_code.is_(None),
            JbkStepOwner.node.in_(NODE_CONTACT_NAMES),
        )
        .group_by(JbkStepOwner.node)
        .subquery("node_contacts")
    )


def list_styles(
    db: Session,
    *,
    node: str | None = None,
    status: str | None = None,
    owner: str | None = None,
    style_no: str | None = None,
    exact_style_no: bool = False,
    include_canceled: bool = False,
    permanent_style_id: str | None = None,
    archived: bool | None = None,
    workflow_version: int | None = None,
    exclude_picking: bool = False,
    overdue_only: bool = False,
    page: int = 1,
    page_size: int = 20,
    include_images: bool = True,
) -> tuple[list[dict], int]:
    nd = _standard_days_subquery()
    # 时间由实际收图才开始；已由目录结算的视觉也不能继续累加超期。
    current_fact = JbkWorkflowNode.__table__.alias("current_fact")
    since = case(
        (and_(current_fact.c.id.is_not(None), current_fact.c.status == "active"), current_fact.c.clock_started_at),
        (current_fact.c.id.is_not(None), None),
        else_=JbkStyle.node_enter_time,
    )
    stay = _stay_hours_expr(since).label("stay_hours")
    node_contacts = _configured_node_contacts()
    aliases = {old: new for old, new in LEGACY_MAP.items() if old not in NODE_BY_NAME}
    current_node = case(aliases, value=JbkStyle.current_node, else_=JbkStyle.current_node)
    uses_node_contacts = and_(
        current_node.in_(NODE_CONTACT_NAMES),
        or_(JbkStyle.flow_status.is_(None), JbkStyle.flow_status.notin_(("已完成", "已取消"))),
    )
    current_shipment = and_(JbkStyle.workflow_version == 2, current_node == SHIPMENT_QUALITY)
    qc_record = _registered_qc_record()
    # Unknown legacy nodes and pre-adoption shipment keep their historical display.
    # A current node with no configuration never inherits a historic task or operator.
    display_owner = _owner_name_filter(
        current_shipment, qc_record, case((uses_node_contacts, node_contacts.c.owner), else_=JbkStyle.owner)
    )

    stmt = (
        select(
            JbkStyle,
            stay,
            nd.c.days.label("standard_days"),
            nd.c.hours.label("standard_hours"),
            uses_node_contacts.label("uses_node_contacts"),
            node_contacts.c.owners.label("configured_owners"),
            node_contacts.c.owner.label("configured_owner"),
            current_shipment.label("uses_registered_qc"),
            case((current_shipment, qc_record)).label("shipment_qc"),
            current_fact.c.status.label("current_workflow_status"),
        )
        .outerjoin(current_fact, and_(
            current_fact.c.style_id == JbkStyle.id, current_fact.c.node == current_node,
            or_(JbkStyle.workflow_version == 2, and_(
                JbkStyle.workflow_version == 1, current_node == VISUAL, current_fact.c.data.has_key(LEGACY_MARKER),
            )),
        ))
        .outerjoin(nd, nd.c.node_name == current_node)
        .outerjoin(node_contacts, node_contacts.c.node == current_node)
    )
    # 列表由接口指定版本，单款详情按身份读取，保留历史流程记录。
    if workflow_version is not None:
        stmt = stmt.where(JbkStyle.workflow_version == workflow_version)
    if not include_canceled:
        stmt = stmt.where(JbkStyle.flow_status != "已取消")
    if node:
        stmt = stmt.where(current_node.in_(node_filter_values(node)))
    if exclude_picking:
        stmt = stmt.where(or_(
            JbkStyle.current_node.is_(None),
            JbkStyle.current_node.notin_(("买手收板", "买手选款", "判断要不要", "商品组选款")),
        ))
    if status:
        stmt = stmt.where(JbkStyle.flow_status == status)
    if owner:
        stmt = stmt.where(or_(
            display_owner == owner,
            and_(uses_node_contacts, func.array_position(node_contacts.c.names, owner).is_not(None)),
        ))
    if style_no:
        stmt = stmt.where(
            JbkStyle.style_no == style_no
            if exact_style_no
            else JbkStyle.style_no.ilike(f"%{style_no}%")
        )
    # 按永久身份查：建档前没有正式款号，只能靠这个定位（用户 2026-11-17）
    if permanent_style_id:
        stmt = stmt.where(JbkStyle.permanent_style_id == permanent_style_id)
    # archived=false 只看还没建档的占位款
    if archived is not None:
        if archived:
            stmt = stmt.where(~JbkStyle.style_no.like(f"{PENDING_PREFIX}%"))
        else:
            stmt = stmt.where(JbkStyle.style_no.like(f"{PENDING_PREFIX}%"))

    # 超期过滤放在子查询外层，避免重复写表达式
    sub = stmt.subquery()
    outer = select(sub)
    if overdue_only:
        # 已完成/已取消的款不算超期：它们的 stay_hours 在 Python 层会被置空，
        # 但 SQL 里还有值，不排掉就会出现「超期但停留是 null」的行
        outer = outer.where(
            sub.c.flow_status.notin_(("已完成", "已取消")),
            sub.c.standard_hours.is_not(None),
            sub.c.stay_hours >= sub.c.standard_hours,
        )

    # total 必须按已过滤的条件算，不能用过滤前的 stmt
    # 精确款号在库里唯一，第一页已经足够确认总数。
    single_style = exact_style_no and bool(style_no) and page == 1
    total = None if single_style else db.execute(select(func.count()).select_from(outer.subquery())).scalar_one()

    # 进行中和阻塞的款优先，再按停留小时倒序。时长相同或缺失时按主键稳定分页。
    # 注意外层 FROM 是子查询，这里必须引用 sub.c 而不是 JbkStyle
    status_rank = case(
        (sub.c.flow_status.in_(("进行中", "阻塞")), 0),
        else_=1,
    )
    outer = (
        outer.order_by(status_rank, sub.c.stay_hours.desc().nullslast(), sub.c.id)
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    rows = db.execute(outer).all()

    brand_label = get_settings().brand_name
    perm = permanent_map(db, [r._mapping["style_no"] for r in rows if not r._mapping["permanent_style_id"]])
    images = style_image_choices(db, [r._mapping["style_no"] for r in rows]) if include_images else {}
    items = []
    for r in rows:
        m = r._mapping
        # 系统流转进入入库上架后还有真实小步骤要办理，不能仅凭节点名冒充已完成。
        # 飞书同步的历史完成状态仍由同步入口写入 flow_status。
        flow_status = m["flow_status"]
        stay_hours = int(m["stay_hours"]) if m["stay_hours"] is not None else None
        # 已完成/已取消的款没有"停留"概念，不能拿最后事件时间算天数
        if flow_status in ("已完成", "已取消"):
            stay_hours = None
        std_hours = int(m["standard_hours"]) if m["standard_hours"] is not None else None
        overdue_hours = None
        if stay_hours is not None and std_hours is not None:
            overdue_hours = stay_hours - std_hours
        # 天数字段保留，前端还没切小时之前继续能用
        stay_days = stay_hours // 24 if stay_hours is not None else None
        std = m["standard_days"]
        overdue = overdue_hours // 24 if overdue_hours is not None else None
        owners, owner_name = m["owners"] or [], m["owner"]
        if m["uses_registered_qc"]:
            owners = meeting_workflow.registered_qc_owners(m["shipment_qc"])
            owner_name = meeting_workflow.shipment_owner_name(owners)
        elif m["uses_node_contacts"]:
            owners, owner_name = m["configured_owners"] or [], m["configured_owner"]
        items.append(
            {
                "style_no": m["style_no"],
                "inner_no": m["inner_no"],
                "brand_name": brand_label,
                "buyer": m["buyer"],
                "factory": m["factory"],
                "cost": m["cost"],
                "channel": m["channel"],
                "current_node": m["current_node"],
                "current_node_status": (
                    "已完成" if m["current_workflow_status"] == "passed" and m["current_node"] == VISUAL else None
                ),
                "workflow_version": m["workflow_version"],
                "migration_required": m["workflow_version"] != 2,
                "node_enter_time": m["node_enter_time"],
                "stay_days": stay_days,
                "stay_hours": stay_hours,
                "standard_days": std,
                "standard_hours": std_hours,
                "overdue_days": overdue,
                "overdue_hours": overdue_hours,
                "is_stuck": bool(overdue_hours is not None and overdue_hours >= 0),
                "owner": owner_name,
                "owners": owners,
                "flow_status": flow_status,
                "local_updated_at": m["local_updated_at"],
                # 占位款（建档前）自己身上就挂着身份号，优先用它；
                # 老款没有就回退到来源关联表里的
                "permanent_style_id": m["permanent_style_id"] or perm.get(m["style_no"]),
                "is_archived": not is_pending_style_no(m["style_no"]),
                "image": images.get(m["style_no"]),
            }
        )
    return items, len(items) if total is None else total


class StyleImageChoice(TypedDict):
    url: str
    thumbnail_url: str
    fallback_urls: list[str]


def style_image_choices(db: Session, style_nos: list[str]) -> dict[str, StyleImageChoice]:
    """商品进度和待办共用同款取图顺序，只处理当前页的去重款号。"""
    if not style_nos:
        return {}
    style_nos = list(dict.fromkeys(style_nos))
    formal = [no for no in style_nos if not is_pending_style_no(no)]
    extra_colors = _catalog_extra_colors(db, formal) if formal else {}
    covers = us3_style_covers(db, formal, extra_colors)
    stock = _stock_style_images(db, formal, extra_colors)
    buyer = _buyer_style_images(db, style_nos)

    images: dict[str, StyleImageChoice] = {}
    prefix = get_settings().api_prefix
    for no in style_nos:
        main = None
        if no in covers:
            stem, _ = covers[no]
            color = stem[len(no):]
            query = f"?color={quote(color, safe='')}" if color else "?exact_style=true"
            main = f"{prefix}/styles/{quote(no, safe='')}/image{query}"
        urls = list(dict.fromkeys(url for url in (main, stock.get(no), buyer.get(no)) if url))
        if urls:
            original = urls[0]
            thumbnail = original
            if original == main:
                thumbnail = f"{original}&thumbnail=true"
            elif original == buyer.get(no):
                thumbnail = f"{original}?thumbnail=true"
            images[no] = {"url": original, "thumbnail_url": thumbnail, "fallback_urls": urls[1:]}
    return images


def _catalog_extra_colors(db: Session, style_nos: list[str]) -> dict[str, set[str]]:
    """少数正式款使用非两位色码，只接受商品档案明确记录的 SKU 与色码组合。"""
    if not style_nos:
        return {}
    params = {"nos": style_nos}
    if len(style_nos) <= 12:
        # 少量款号用已有的 trigram 索引。
        params["patterns"] = [
            "%" + no.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            for no in style_nos
        ]
        candidates = """
            candidate_codes as (
                select trim(original_sku) as code, trim(color_code) as color
                from public.cbanner_womens_products
                where deleted_at is null and original_sku like any(:patterns)
                union all
                select trim(sku), trim(color_code)
                from public.cbanner_womens_products
                where deleted_at is null and sku like any(:patterns)
            )
        """
    else:
        # 一页款号先筛出少量非标准色码，再核对两个档案货号，避免多次扫描档案。
        candidates = """
            catalog as materialized (
                select trim(original_sku) as original_code, trim(sku) as code, trim(color_code) as color
                from public.cbanner_womens_products
                where deleted_at is null and length(trim(color_code)) not in (0, 2)
            ),
            candidate_codes as (
                select codes.code, catalog.color
                from catalog
                cross join lateral (values (catalog.original_code), (catalog.code)) as codes(code)
            )
        """
    rows = db.execute(text(f"""
        with {candidates}
        select distinct left(code, -length(color)) as style_no, color
        from candidate_codes
        where length(color) not in (0, 2)
          and right(code, length(color)) = color
          and left(code, -length(color)) = any(:nos)
    """), params).all()
    colors: dict[str, set[str]] = {}
    for no, color in rows:
        colors.setdefault(no, set()).add(color)
    return colors


def us3_style_covers(
    db: Session, style_nos: list[str], extra_colors: dict[str, set[str]] | None = None,
    *, color: str | None = None,
) -> dict[str, tuple[str, str]]:
    """列表和取图共用匹配规则，只认当前环境的正式款，排除与独立款号重名的颜色货号。"""
    storage = db.info.get("us3_image_storage")
    formal = [no for no in style_nos if no and not is_pending_style_no(no)]
    if not storage or not formal:
        return {}
    if extra_colors is None:
        standard = color and len(color) == 2 and color.isascii() and color.isalnum()
        extra_colors = {} if standard else _catalog_extra_colors(db, formal)
    matches = style_images.images_for(storage, formal, extra_colors)
    if not matches:
        return {}
    candidates = {stem for items in matches.values() for stem, _ in items}
    brands = dict(db.execute(select(JbkStyle.style_no, JbkStyle.brand_code).where(
        JbkStyle.style_no.in_(candidates.union(matches)),
    )).all())
    brand = get_settings().brand_code
    covers = {}
    for no, items in matches.items():
        if brands.get(no) != brand:
            continue
        for stem, key in items:
            if color and stem != (no + color).upper():
                continue
            if stem != no.upper() and stem in brands:
                continue
            covers[no] = (stem, key)
            break
    return covers


def stock_goods_image(db: Session, goods_no: str) -> str | None:
    """备货申请的货号已包含色码，不扩展前缀或回退到其他颜色。"""
    return db.scalar(text("""
        select trim(image_url) from public.jst_full_stock
        where style_code = :goods_no and trim(image_url) ~* '^https?://[^/[:space:]]'
        order by sync_date desc nulls last, id desc
        limit 1
    """), {"goods_no": goods_no})


def _stock_style_images(
    db: Session, style_nos: list[str], extra_colors: dict[str, set[str]],
) -> dict[str, str]:
    """取聚水潭同款的最新商品图，只匹配款号本身或有依据的颜色 SKU。"""
    if not style_nos:
        return {}
    schema = JbkStyle.__table__.schema
    extra_skus = [(no, no + color) for no in style_nos for color in extra_colors.get(no, ())]
    # Bound each prefix lookup by the collation's two-character alphanumeric range.
    # OFFSET 0 keeps the lookup per requested style, using the existing style_code index.
    rows = db.execute(
        text(f"""
            with candidates as (
                select style_code as style_no, image_url, sync_date, id
                from public.jst_full_stock
                where style_code = any(:nos)
                union all
                select wanted.style_no, stock.image_url, stock.sync_date, stock.id
                from unnest(cast(:nos as text[])) as wanted(style_no)
                cross join lateral (
                    select f.image_url, f.sync_date, f.id
                    from public.jst_full_stock f
                    where f.style_code between wanted.style_no || least('00', 'AA', 'aa')
                                           and wanted.style_no || greatest('99', 'ZZ', 'zz')
                      and left(f.style_code, -2) = wanted.style_no
                      and right(f.style_code, 2) ~ '^[A-Za-z0-9]{{2}}$'
                      and not exists (
                          select 1 from {schema}.jbk_style other where other.style_no = f.style_code
                      )
                    offset 0
                ) stock
                union all
                select known.style_no, f.image_url, f.sync_date, f.id
                from unnest(cast(:extra_nos as text[]), cast(:extra_skus as text[])) as known(style_no, sku)
                join public.jst_full_stock f on f.style_code = known.sku
                where not exists (
                    select 1 from {schema}.jbk_style other where other.style_no = f.style_code
                )
            )
            select distinct on (style_no) style_no, trim(image_url)
            from candidates
            where trim(image_url) ~* '^https?://[^/[:space:]]'
            order by style_no, sync_date desc nulls last, id desc
        """),
        {
            "nos": style_nos,
            "extra_nos": [no for no, _ in extra_skus],
            "extra_skus": [sku for _, sku in extra_skus],
        },
    ).all()
    return dict(rows)


def _buyer_style_images(db: Session, style_nos: list[str]) -> dict[str, str]:
    """按永久身份取买手当前提报图；建档改货号后仍能找到原图。"""
    rows = db.execute(
        select(JbkStyle.style_no, JbkBuyerMedia.sha256)
        .join(
            JbkBuyerStyleLink,
            JbkBuyerStyleLink.permanent_style_id == JbkStyle.permanent_style_id,
        )
        .join(JbkBuyerSource, JbkBuyerSource.source_key == JbkBuyerStyleLink.source_key)
        .join(JbkBuyerMedia, JbkBuyerMedia.source_key == JbkBuyerSource.source_key)
        .where(
            JbkStyle.style_no.in_(style_nos),
            JbkBuyerMedia.is_current.is_(True),
        )
        .distinct(JbkStyle.style_no)
        .order_by(JbkStyle.style_no, JbkBuyerSource.id.desc(), JbkBuyerMedia.id)
    ).all()
    prefix = get_settings().api_prefix
    return {no: f"{prefix}/buyer-assets/{sha}" for no, sha in rows}


def permanent_map(db: Session, style_nos: list[str]) -> dict[str, str]:
    """款号 -> 永久身份号。一个款多条来源时取最早那条。"""
    if not style_nos:
        return {}
    rows = db.execute(
        select(JbkBuyerStyleLink.style_no, JbkBuyerStyleLink.permanent_style_id)
        .where(JbkBuyerStyleLink.style_no.in_(style_nos))
        .order_by(JbkBuyerStyleLink.id)
    ).all()
    out: dict[str, str] = {}
    for r in rows:
        out.setdefault(r.style_no, r.permanent_style_id)
    return out


def get_style(db: Session, style_no: str) -> JbkStyle | None:
    """按款号取款；款号查不到再按永久身份号兜一次。

    建档前只有占位款号（PENDING-xxx），前端拿到的是永久身份号，
    所以 UUID 也要能直接打开同一行（用户 2026-11-17）。
    """
    style = db.execute(
        select(JbkStyle).where(JbkStyle.style_no == style_no)
    ).scalar_one_or_none()
    if style is not None:
        return style
    # 再按永久身份号找（建档前的占位款，前端只知道 UUID）
    return db.execute(
        select(JbkStyle).where(JbkStyle.permanent_style_id == style_no)
    ).scalar_one_or_none()


# 「基础资料」环节落在审版节点下的两个动作
BASIC_INFO_STEPS = ("资料收集", "材质确认")


def list_departments(db: Session) -> list[dict]:
    rows = db.execute(select(JbkDepartment).order_by(JbkDepartment.name)).scalars().all()
    return [
        {
            "open_department_id": d.open_department_id,
            "name": d.name,
            "parent_open_department_id": d.parent_open_department_id,
            "member_count": d.member_count,
        }
        for d in rows
    ]


def _person_search_stmt():
    return (
        select(JbkPerson, JbkDepartment.name.label("dept_name"), JbkPersonJobTitle.job_title)
        .outerjoin(JbkDepartment, JbkDepartment.open_department_id == JbkPerson.primary_department_id)
        .outerjoin(JbkPersonJobTitle, JbkPersonJobTitle.open_id == JbkPerson.open_id)
    )


def _person_item(
    person: JbkPerson, department_name: str | None, job_title: str | None, department_names: dict[str, str | None],
) -> dict:
    department_ids = person.department_ids or []
    names = [department_name, *(department_names.get(dep) for dep in department_ids)]
    return {
        "open_id": person.open_id,
        "name": person.name,
        "avatar_url": person.avatar_url,
        "job_title": job_title,
        "department_ids": department_ids,
        "department_names": list(dict.fromkeys(name for name in names if name)),
        "primary_department_id": person.primary_department_id,
        "primary_department_name": department_name,
        "status": person.status,
    }


def _person_items(db: Session, stmt) -> list[dict]:
    rows = db.execute(stmt).all()
    department_ids = {dep for person, _, _ in rows for dep in (person.department_ids or [])}
    department_names = {}
    if department_ids:
        department_names = dict(db.execute(select(JbkDepartment.open_department_id, JbkDepartment.name)
                                   .where(JbkDepartment.open_department_id.in_(department_ids))).all())
    return [_person_item(person, department, title, department_names) for person, department, title in rows]


def list_persons(
    db: Session, *, q: str | None = None, department_id: str | None = None,
    open_id: str | None = None, job_title: str | None = None,
) -> list[dict]:
    """人员清单，带主部门名称和飞书职务。"""
    conditions = [JbkPerson.status == 1]
    if department_id:
        conditions.append(JbkPerson.primary_department_id == department_id)
    if open_id is not None:
        conditions.append(JbkPerson.open_id == open_id)
    query = (q or "").strip()
    if query:
        conditions.append(contact_directory.keyword_match(db, query, *conditions))
    stmt = _person_search_stmt().where(*conditions)
    if job_title is not None:
        stmt = stmt.where(JbkPersonJobTitle.job_title == job_title)
    stmt = stmt.order_by(JbkDepartment.name, JbkPerson.name)
    return _person_items(db, stmt)


def list_flow_owner_persons(
    db: Session,
    *,
    page: int,
    page_size: int,
    q: str | None = None,
    department_id: str | None = None,
) -> tuple[list[dict], int]:
    """负责人选择只查当前库中已同步且在职的飞书联系人。"""
    conditions = [JbkPerson.status == 1, func.trim(JbkPerson.open_id) != ""]
    if department_id:
        conditions.append(JbkPerson.primary_department_id == department_id)
    query = (q or "").strip()
    if query:
        conditions.append(contact_directory.keyword_match(db, query, *conditions))
    stmt = _person_search_stmt().where(*conditions)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    people = stmt.order_by(JbkDepartment.name, JbkPerson.name, JbkPerson.open_id).offset(
        (page - 1) * page_size
    ).limit(page_size)
    return _person_items(db, people), total


def _selection_dict(s: JbkSelection) -> dict:
    return {
        "source_key": s.source_key,
        "permanent_style_id": s.permanent_style_id,
        "factory_no": s.factory_no,
        "style_no": s.style_no,
        "buyer": s.buyer,
        "category": s.category,
        "channel": s.channel,
        "material": s.material,
        "colors": s.colors,
        "cost": float(s.cost) if s.cost is not None else None,
        "cost_by_color": s.cost_by_color,
        "approval_1": s.approval_1,
        "approval_2": s.approval_2,
        "audit_status": s.audit_status,
        "approval_remark": s.approval_remark,
        "price_confirm": s.price_confirm,
        "price_remark": s.price_remark,
        "order_confirm": s.order_confirm,
        "final_order": s.final_order,
        "demand_qty": s.demand_qty,
        "total_qty": float(s.total_qty) if s.total_qty is not None else None,
        "ops_selection": s.ops_selection,
        "order_advice": s.order_advice,
        "mold_invest": s.mold_invest,
        "lead_time": s.lead_time,
        "data_status": s.data_status,
        "buyer_text": s.buyer_text,
        "remark": s.remark,
        "record_created_at": s.record_created_at,
    }


def list_selections(
    db: Session,
    *,
    page: int = 1,
    page_size: int = 20,
    q: str | None = None,
    approval: str | None = None,
    data_status: str | None = None,
) -> tuple[list[dict], int]:
    """买手选款清单：工厂货号、买手、审批状态。"""
    conds = []
    if q:
        conds.append(
            or_(
                JbkSelection.factory_no.ilike(f"%{q}%"),
                JbkSelection.buyer.ilike(f"%{q}%"),
                JbkSelection.style_no.ilike(f"%{q}%"),
            )
        )
    if approval:
        conds.append(JbkSelection.approval_1 == approval)
    if data_status:
        conds.append(JbkSelection.data_status == data_status)

    total = db.execute(select(func.count()).select_from(JbkSelection).where(*conds)).scalar_one()
    stmt = (
        select(JbkSelection)
        .where(*conds)
        .order_by(JbkSelection.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    rows = db.execute(stmt).scalars().all()
    return [_selection_dict(s) for s in rows], int(total)


def get_selection(db: Session, permanent_style_id: str) -> dict | None:
    obj = db.execute(
        select(JbkSelection).where(JbkSelection.permanent_style_id == permanent_style_id)
    ).scalars().first()
    return _selection_dict(obj) if obj else None


def get_selection_by_style_no(db: Session, style_no: str) -> dict | None:
    obj = db.execute(
        select(JbkSelection).where(JbkSelection.style_no == style_no)
    ).scalars().first()
    return _selection_dict(obj) if obj else None


def get_basic_info(db: Session, style_no: str) -> dict:
    """流程图上的「基础资料」环节：人填资料 + 审规范 + 两级审批。

    不是 16 个主节点之一，作业落在「审版」节点的两个动作上：
    资料收集、材质确认。写操作走 POST /styles/{style_no}/step。
    """
    sel = db.execute(
        select(JbkSelection).where(JbkSelection.style_no == style_no)
    ).scalars().first()
    fill_rows = db.execute(
        select(JbkStyleStep).where(
            JbkStyleStep.style_no == style_no,
            JbkStyleStep.node == "审版",
            JbkStyleStep.step.in_(BASIC_INFO_STEPS),
        )
    ).scalars().all()
    fill_state = {r.step: r for r in fill_rows}
    fill_steps = [
        {
            "name": name,
            "status": fill_state[name].status if name in fill_state else "待处理",
            "done_at": fill_state[name].done_at if name in fill_state else None,
            "operator": fill_state[name].operator if name in fill_state else None,
        }
        for name in BASIC_INFO_STEPS
    ]

    done_times = [f["done_at"] for f in fill_steps if f["status"] == "已完成" and f["done_at"]]
    all_done = all(f["status"] == "已完成" for f in fill_steps)
    started = bool(done_times) or sel is not None

    if not started:
        status = "pending"
    elif all_done:
        status = "done"
    else:
        status = "current"

    # 谁填的：取最后一次完成的人；没有就取买手
    last_operator = None
    if done_times:
        latest = max(
            (f for f in fill_steps if f["done_at"]), key=lambda f: f["done_at"]
        )
        last_operator = latest["operator"]
    leave = max(done_times) if all_done else None
    if leave is None:
        # 没走完动作时，款进入「审版」的时间也算一个参考点
        leave = db.execute(
            select(JbkNodeLog.change_time)
            .where(JbkNodeLog.style_no == style_no, JbkNodeLog.to_node == "审版")
            .order_by(JbkNodeLog.change_time)
            .limit(1)
        ).scalar_one_or_none()

    return {
        "has_record": sel is not None or bool(fill_rows),
        "status": status,
        "enter_time": sel.record_created_at if sel else None,
        "leave_time": leave,
        "days": _basic_info_days(sel.record_created_at if sel else None, leave if all_done else None),
        "owner": last_operator or (sel.buyer if sel else None),
        "approval_1": sel.approval_1 if sel else None,
        "approval_1_by": "申泰龙/胡杨楠",
        "approval_2": sel.approval_2 if sel else None,
        "approval_2_by": "卢嘉诚",
        "data_status": sel.data_status if sel else None,
        "fill_steps": fill_steps,
    }


def _basic_info_days(enter: datetime | None, leave: datetime | None) -> int | None:
    """和主节点天数口径一致：已结束算到 leave，未结束算到今天。"""
    if enter is None:
        return None
    end = leave or datetime.now(timezone.utc)
    return max((end - enter).days, 0)


def buyer_selection_stats(db: Session) -> list[dict]:
    """买手战绩：提交、一级/二级通过、下单确认、下单数量。

    身份号是统计单位；提交的款不一定建档，所以用选款表自身算。
    """
    rows = db.execute(
        select(
            JbkSelection.buyer,
            func.count().label("submitted"),
            func.count().filter(JbkSelection.approval_1 == "通过").label("passed_1"),
            func.count().filter(JbkSelection.approval_2 == "通过").label("passed_2"),
            func.count().filter(JbkSelection.approval_1 == "不通过").label("rejected_1"),
            func.count().filter(JbkSelection.order_confirm == "是").label("ordered"),
            func.sum(JbkSelection.total_qty).label("qty"),
        )
        .where(JbkSelection.buyer.is_not(None))
        .group_by(JbkSelection.buyer)
        .order_by(func.count().desc())
    ).all()
    out = []
    for buyer, submitted, passed_1, passed_2, rejected_1, ordered, qty in rows:
        out.append(
            {
                "buyer": buyer,
                "submitted": int(submitted or 0),
                "passed_1": int(passed_1 or 0),
                "passed_2": int(passed_2 or 0),
                "rejected_1": int(rejected_1 or 0),
                "ordered": int(ordered or 0),
                "qty": float(qty) if qty is not None else None,
                "pass_rate_1": round((passed_1 or 0) / submitted, 4) if submitted else None,
                "pass_rate_2": round((passed_2 or 0) / submitted, 4) if submitted else None,
                "order_rate": round((ordered or 0) / submitted, 4) if submitted else None,
            }
        )
    return out


def list_node_logs(db: Session, style_no: str, limit: int = 50) -> list[dict]:
    """节点变更审计：谁、什么时候、从哪到哪。"""
    rows = db.execute(
        select(JbkNodeLog)
        .where(JbkNodeLog.style_no == style_no)
        .order_by(JbkNodeLog.change_time.desc())
        .limit(limit)
    ).scalars().all()
    return [
        {
            "style_no": r.style_no,
            "from_node": r.from_node,
            "to_node": r.to_node,
            "change_time": r.change_time,
            "source": r.source,
            "operator": r.operator,
            "remark": r.remark,
        }
        for r in rows
    ]


def upsert_step(
    db: Session,
    *,
    style_no: str,
    node: str,
    step: str,
    status: str,
    operator: str | None,
    remark: str | None,
    business_evidence: bool = False,
    unknown_done_at: bool = False,
) -> JbkStyleStep:
    """动作/检查点状态：没有就建，有就更新。

    节点名和动作名都先归一到当前定义（数量配码/下单合并后的旧名会落到「下单确认」）。
    """
    node = normalize_node(node) or node
    step = step_name(node, step)
    # 同款所有步骤完成事件按款串行，避免并发的最后两步都读到未完成状态。
    style = db.execute(
        select(JbkStyle).where(JbkStyle.style_no == style_no).with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    from jinbankuai.storage import meeting_workflow as workflow
    if node not in NODE_BY_NAME or step not in {s.name for s in steps_of(node)}:
        raise TaskCompletionConflict("该旧步骤已停用，仅保留历史记录")
    if node == "判断要不要" and get_settings().jinbankuai_picking_roles_enabled:
        raise TaskCompletionConflict("请通过待选款的商品组选款入口办理")
    if style is not None and style.workflow_version == 2:
        if node in workflow.PROTECTED_NODES and not business_evidence:
            raise TaskCompletionConflict("请通过专用业务依据办理，通用步骤不能代替资料、审版、定价或可售结果")
        if not business_evidence and (not task_open.node_started(db, style, node) or workflow.forward_blockers(db, style)):
            raise TaskCompletionConflict("该环节尚未启动或审版未通过，不能继续推进")
    if node == "定价" and (style is None or not task_open.node_started(db, style, node)):
        raise TaskCompletionConflict("定价尚未启动，请先完成正式建档")
    old_names = [k for k, v in STEP_ALIAS.items() if v == step]
    row = db.execute(
        select(JbkStyleStep).where(
            JbkStyleStep.style_no == style_no,
            JbkStyleStep.node == node,
            JbkStyleStep.step.in_([step, *old_names]),
        )
    ).first()
    row = row[0] if row else None
    now = datetime.now(timezone.utc)
    if row is None:
        row = JbkStyleStep(style_no=style_no, node=node, step=step)
        db.add(row)
    row.status = status
    # 完成/通过记完成时间；未通过也记，是真实结果时间；处理中/待启动不记
    row.done_at = now if not unknown_done_at and status in ("已完成", "通过", "未通过", "跳过") else None
    row.operator = operator
    row.remark = remark

    # 这一步做完了，结算它的待办；整阶段都做完就把下一阶段放出来
    # （用户 2026-11-17：串行的小步骤做完才出现下一步）
    if status in ("已完成", "通过", "未通过", "跳过"):
        db.flush()
        task_open.on_step_done(db, style_no=style_no, node=node, step=step)
        # 这个小步骤可能是该节点的最后一步，全做完就把主节点推到下一个
        task_open.try_advance_node(
            db, style_no=style_no, node=node, operator=operator
        )
    return row


def upsert_document(
    db: Session,
    *,
    style_no: str,
    doc_type: str,
    doc_no: str | None,
    data: dict | None,
    operator: str | None,
) -> JbkDocument:
    """单据：一个款一个单号唯一。"""
    row = db.execute(
        select(JbkDocument).where(
            JbkDocument.style_no == style_no, JbkDocument.doc_type == doc_type
        )
    ).scalar_one_or_none()
    if row is None:
        row = JbkDocument(style_no=style_no, doc_type=doc_type)
        db.add(row)
    row.doc_no = doc_no
    row.data = data
    row.operator = operator
    return row


def get_stock(db: Session, style_no: str) -> dict | None:
    """当前库存：聚水潭全量库存按款号前缀聚合（含颜色码的同一款）。"""
    row = db.execute(
        text(
            """
            select coalesce(sum(actual_stock_qty), 0) as actual,
                   coalesce(sum(available_qty), 0) as available,
                   coalesce(sum(order_occupy_qty), 0) as occupied,
                   coalesce(sum(purchase_in_transit_qty), 0) as in_transit,
                   coalesce(sum(sales_7d_qty), 0) as sales_7d,
                   max(sync_date) as sync_date
            from public.jst_full_stock
            where style_code like :pat
            """
        ),
        {"pat": f"{style_no}%"},
    ).mappings().first()
    if row is None or row["sync_date"] is None:
        return None
    return {
        "actual": float(row["actual"]),
        "available": float(row["available"]),
        "occupied": float(row["occupied"]),
        "in_transit": float(row["in_transit"]),
        "sales_7d": float(row["sales_7d"]),
        "sync_date": row["sync_date"].isoformat(),
    }


def get_jst_progress(db: Session, style_no: str) -> dict:
    """实时查询聚水潭和管家婆的到货、入库进度。

    不落库，接口直接用，避免同步滞后。
    """
    row = db.execute(
        text(
            """
            select
              (select min(r.date)
                 from public.inventory_details d
                 join public.inventory_records r on r.id = d.document_id
                where d.product_code like :pat
                  and r.document_type = '进货单'
                  and r.deleted_at is null) as arrival,
              inbound.inbound_date, inbound.inbound_qty
            from (
                select min(inbound_date) as inbound_date, sum(inbound_quantity) as inbound_qty
                from public.jst_purchase_inbound_daily
                where style_color_code like :pat
            ) inbound
            """
        ),
        {"pat": f"{style_no}%"},
    ).mappings().first()

    def as_dt(v):
        if v is None:
            return None
        if isinstance(v, str):
            try:
                v = date.fromisoformat(v)
            except ValueError:
                return None
        if isinstance(v, date) and not isinstance(v, datetime):
            return datetime.combine(v, time.min).replace(tzinfo=timezone.utc)
        return v if isinstance(v, datetime) else None

    if row is None:
        return {}
    return {
        "到货": {"date": as_dt(row["arrival"])},
        "入库上架": {"date": as_dt(row["inbound_date"]), "qty": row["inbound_qty"]},
    }


def _buyer_submission_actor(row, person: dict | None) -> dict:
    """只使用实际提交账号；创建人与提交人相同时才回退创建头像。"""
    return {
        "id": row.submitted_open_id,
        "name": row.submitted_name,
        "avatar_url": (person or {}).get("avatar_url") or (
            row.created_avatar
            if row.submitted_open_id and row.submitted_open_id == row.created_open_id
            else None
        ),
    }


def _legacy_completion_source(db: Session, style_no: str, node: str) -> str | None:
    """Verify legacy milestones against the same source criteria as automatic progression."""
    if node == "采购":
        matched = db.scalar(select(select(JbkPurchaseOrder.id).where(
            JbkPurchaseOrder.style_no == style_no, *purchase_snapshot.valid_order_condition(),
        ).exists()))
        return "purchase_order" if matched else None
    try:
        # A missing grant or schema change in the catalog must not hide the rest of the timeline.
        with db.begin_nested():
            return "product_archive" if archive_observation.read_archive_fact(db, style_no) else None
    except ProgrammingError as exc:
        if getattr(exc.orig, "sqlstate", None) not in {"42501", "42P01", "42703"}:
            raise
        return None


def build_timeline(db: Session, style: JbkStyle, *, node_states=None, workflow_nodes=None) -> list[dict]:
    """时间线：主节点 + 节点内动作 + 单据。

    主节点内动作不另占主时间线。定价从建档完成后并行启动，
    时间和结果取本支线，不从主流程位置猜定价已完成。
    """
    if style.workflow_version == meeting_workflow.VERSION:
        if node_states is None:
            node_states = meeting_workflow.states(db, style.id)
        if workflow_nodes is None:
            workflow_nodes = meeting_workflow.snapshot_nodes(db, style, node_states)
    std_hours = (
        dict(db.execute(select(JbkNodeDays.node_name, JbkNodeDays.hours)).tuples().all())
        if workflow_nodes is None
        else {n["node"]: n["standard_hours"] for n in workflow_nodes}
    )
    logs = db.execute(
        select(JbkNodeLog).where(JbkNodeLog.style_no == style.style_no).order_by(JbkNodeLog.change_time)
    ).scalars().all()

    passed: dict[str, datetime] = {}
    # 这个节点是谁经手的：节点日志里记了操作人的，负责人就用它兜底。
    # 没有对应待办的历史款（比如飞书直接同步过来的）不然永远是「待补充」
    log_operator: dict[str, str] = {}
    stock_completion = None
    legacy_closed = style.workflow_version == 1 and style.flow_status == "已完成" and style.current_node == STOCK_NODE
    legacy_photo = {}
    if style.workflow_version == 1:
        legacy_photo = {
            row.node: row for row in db.scalars(select(JbkWorkflowNode).where(
                JbkWorkflowNode.style_id == style.id, JbkWorkflowNode.node.in_((PHOTO_SAMPLE, PHOTO, VISUAL)),
                JbkWorkflowNode.data.has_key(LEGACY_MARKER), JbkWorkflowNode.status.in_(("active", "passed")),
            ))
        }
    for lg in logs:
        if lg.source in (PHOTO_SAMPLE_SOURCE, PHOTO_SOURCE, VISUAL_SOURCE):
            # 系统首次识别是完成依据，不能当成节点进入时间或人工负责人。
            continue
        if style.workflow_version == 1 and lg.source in LISTING_ACTORS:
            if legacy_closed and lg.change_time == style.local_updated_at and lg.to_node == STOCK_NODE:
                stock_completion = lg
            # 库存观察是完成时间，不是进入本节点的时间。
            continue
        if lg.to_node:
            # 聚水潭销售记录当初被归一成「入库上架」，会在时间线上伪造一个终点绿点。
            # 销售节点已不是必经流程，历史留存但不进时间线。
            if lg.source == "jst" and (lg.remark or "").startswith("聚水潭销售"):
                continue
            key = normalize_node(lg.to_node)
            # 同一节点可能多次进入（回流），进入时间取最早一次
            if key not in passed or lg.change_time < passed[key]:
                passed[key] = lg.change_time
            if lg.operator and key not in log_operator:
                log_operator[key] = lg.operator

    # 选款结论：一个款可能命中多条来源，取最近一次结论作展示
    pick_row = db.execute(
        select(JbkPickingDecision)
        .where(JbkPickingDecision.style_no == style.style_no)
        .order_by(JbkPickingDecision.decided_at.desc())
    ).scalars().first()
    picking_decision = None
    if pick_row is not None:
        actor_person = (
            _person_map(db, {pick_row.actor_open_id}).get(pick_row.actor_open_id)
            if pick_row.actor_open_id
            else None
        )
        picking_decision = {
            "decision": pick_row.decision,
            "actor": {
                "id": pick_row.actor_open_id,
                "id_type": "feishu" if pick_row.actor_type == "feishu" else "anonymous",
                "name": pick_row.actor_name,
                "avatar_url": (actor_person or {}).get("avatar_url"),
            },
            "decided_at": pick_row.decided_at,
            "permanent_style_id": pick_row.permanent_style_id,
            "source_revision": pick_row.source_revision,
            "source_key": pick_row.source_key,
            "source_record_uuid": pick_row.source_record_uuid,
        }

    # 只展示与该款真实关联、已提交的手动提报；不以买手标签推断提交账号。
    submission_links = db.execute(
        select(JbkBuyerSubmission, JbkBuyerStyleLink)
        .join(JbkBuyerStyleLink, JbkBuyerStyleLink.source_key == JbkBuyerSubmission.source_key)
        .where(
            or_(
                JbkBuyerStyleLink.style_no == style.style_no,
                JbkBuyerStyleLink.permanent_style_id == style.permanent_style_id
                if style.permanent_style_id else False,
            ),
            JbkBuyerSubmission.state == "submitted",
        )
    ).all()
    buyer_submission = None
    buyer_submission_conflict = len(submission_links) > 1
    if len(submission_links) == 1:
        row, link = submission_links[0]
        # 款号和永久身份都必须一致；单条命中也不能把串款关联展示为真实提报。
        buyer_submission_conflict = not (
            style.permanent_style_id
            and row.permanent_style_id == link.permanent_style_id == style.permanent_style_id
            and link.style_no == style.style_no
        )
        if not buyer_submission_conflict:
            person = _person_map(db, {row.submitted_open_id}).get(row.submitted_open_id) if row.submitted_open_id else None
            buyer_submission = {
                "source_key": row.source_key,
                "submitted_at": row.submitted_at,
                "actor": _buyer_submission_actor(row, person),
            }

    # 每个节点的负责人取其最近一条任务，名称与头像一起返回
    tasks = db.execute(
        select(JbkTask)
        .where(JbkTask.style_no == style.style_no)
        .order_by(JbkTask.created_at_task.desc().nullslast())
    ).scalars().all()
    task_owner: dict[str, str] = {}
    task_owners: dict[str, list] = {}
    for t in tasks:
        key = normalize_node(t.node)
        if not key:
            continue
        if key not in task_owner:
            task_owner[key] = t.owner
            task_owners[key] = t.owners or []

    # 节点内动作状态与单据
    step_rows = db.execute(
        select(JbkStyleStep).where(JbkStyleStep.style_no == style.style_no)
    ).scalars().all()
    # 旧动作名（配码确认/上传下单数量）归一，合并后的两动作都能对上
    step_state = {
        (normalize_node(r.node) or r.node, step_name(r.node, r.step)): r for r in step_rows
    }
    step_owners = _effective_step_owners(db, style.style_no)
    doc_rows = db.execute(
        select(JbkDocument).where(JbkDocument.style_no == style.style_no)
    ).scalars().all()
    doc_by_type = {r.doc_type: r for r in doc_rows}

    current_node = normalize_node(style.current_node)
    current_order = node_order(current_node) if current_node else 999
    progress = get_jst_progress(db, style.style_no) if style.workflow_version != 2 else {}

    items: list[dict] = []
    for n in sorted(MAIN_NODES, key=lambda x: node_order(x.name)):
        enter = passed.get(n.name)
        # 到货和入库直接用实时数据，比同步日志新
        real = progress.get(n.name)
        from_data = False
        if real and real.get("date"):
            enter = real["date"]
            from_data = True
        if n.name == current_node and enter is None:
            enter = style.node_enter_time

        node_steps = steps_of(n.name)
        single_row = (
            step_state.get((n.name, node_steps[0].name)) if len(node_steps) == 1 else None
        )
        photo_rows = [step_state.get((n.name, s.name)) for s in node_steps] if n.name == "拍摄" else []
        photo_done = bool(photo_rows) and all(
            r is not None and r.status in task_open.STEP_DONE_STATUS for r in photo_rows
        )
        stock_done = stock_completion is not None and n.name == STOCK_NODE
        observed_branch = legacy_photo.get(n.name)
        sample_evidence = ((observed_branch.data or {}).get(PHOTO_SAMPLE_SOURCE)
                           if observed_branch is not None and n.name == PHOTO_SAMPLE else None)

        if stock_done:
            enter = style.node_enter_time or passed.get(n.name)
            status = "done"
            done_source = "inventory_available" if stock_completion.source == STOCK_SOURCE else stock_completion.source
        elif observed_branch is not None:
            enter = directory_entered_at(observed_branch)
            if observed_branch.status == "passed":
                status = "done"
                done_source = {PHOTO_SAMPLE: PHOTO_SAMPLE_SOURCE, PHOTO: PHOTO_SOURCE, VISUAL: VISUAL_SOURCE}[n.name]
            else:
                status, done_source = "current", "branch_started"
        elif n.lane == "parallel":
            enter = task_open.parallel_start_time(db, style, n.name) if style.workflow_version != 2 else None
            if single_row is not None and single_row.status in task_open.STEP_DONE_STATUS:
                status = "skipped" if single_row.status == "跳过" else "done"
                done_source = "own_record"
            elif single_row is not None and single_row.status == "未通过":
                status, done_source = "failed", "own_record"
            elif style.workflow_version != 2 and (enter is not None or (
                current_node in NODE_BY_NAME and node_order(n.name) <= current_order
            )):
                status, done_source = "current", "branch_started"
            else:
                status, done_source = "pending", None
        elif photo_done:
            # 拍摄已做完但汇合口仍在等定价，展示真实拍摄结果。
            status, done_source = "done", "own_record"
        elif len(node_steps) == 1 and single_row is not None:
            # 只有一个动作的环节，大环节的状态和完成账号直接跟随这个动作
            # （用户 2026-11-16：单小环节合并，状态和账号跟随原小环节）
            if single_row.status == "未通过":
                status, done_source = "failed", "own_record"
            elif single_row.status in ("通过", "已完成"):
                status, done_source = "done", "own_record"
            elif single_row.status == "跳过":
                status, done_source = "skipped", "own_record"
            else:
                status, done_source = "current", "own_record"
            if single_row.done_at and status in ("done", "failed", "skipped"):
                enter = single_row.done_at
        elif n.lane == "independent":
            # 独立支线：只看父节点是否启动 + 自己的记录，不参与主流程推进
            parent = normalize_node(
                NODE_BY_NO[n.branch_from].name if n.branch_from in NODE_BY_NO else None
            )
            parent_started = bool(parent) and (
                parent in passed
                or parent == current_node
                or (bool(current_node) and node_order(parent) < current_order)
            )
            own_row = step_state.get((n.name, steps_of(n.name)[0].name)) if steps_of(n.name) else None
            if not parent_started:
                status, done_source = "pending", None
                enter = None
            elif own_row is None:
                # 父节点已启动但还没有自己的记录：处理中
                status, done_source = "current", "branch_started"
                enter = passed.get(parent) or enter
            elif own_row.status == "未通过":
                status, done_source = "failed", "own_record"
                enter = own_row.done_at or enter
            elif own_row.status in ("通过", "已完成"):
                status, done_source = "done", "own_record"
                enter = own_row.done_at or enter
            elif own_row.status == "跳过":
                status, done_source = "skipped", "own_record"
                enter = own_row.done_at or enter
            else:
                status, done_source = "current", "own_record"
                enter = own_row.done_at or enter
        elif n.name == current_node:
            # 终点节点且款已完成：不能再按"当前"一直往上累加小时
            if n.name == TERMINAL_NODE and style.flow_status == "已完成":
                status = "done"
                done_source = "terminal"
            else:
                status = "current"
                done_source = None
        elif enter is not None:
            status = "done"
            done_source = "data" if from_data else "log"
        elif current_node and node_order(n.name) < current_order:
            status = "done"
            done_source = "progress"
        else:
            status = "pending"
            done_source = None

        if (style.workflow_version == 1 and style.flow_status != "已取消"
                and status == "done" and done_source in ("progress", "log") and n.name in ("建档", "采购")):
            done_source = _legacy_completion_source(db, style.style_no, n.name) or done_source

        # 合并节点的历史小环节记录不代表新节点已通过。
        if style.workflow_version != 2 and n.name in (FITTING_SAMPLE, SHIPMENT_QUALITY):
            status = "current" if n.name == current_node else "pending"
            done_source = None
            enter = style.node_enter_time if status == "current" else None

        if legacy_closed and status == "current":
            status, done_source, enter = "pending", None, None

        leave = None
        days = None
        hours = None
        if stock_done:
            leave = stock_completion.change_time
        elif sample_evidence:
            leave = observed_branch.completed_at
        elif n.lane == "parallel" and status in ("done", "failed", "skipped"):
            leave = single_row.done_at if single_row is not None else None
        elif photo_done:
            leave = max(r.done_at for r in photo_rows) if all(r.done_at for r in photo_rows) else None
        if enter is not None:
            if stock_done:
                end = leave
            elif sample_evidence:
                end = leave if sample_evidence.get("time_precision") == "datetime" else None
            elif observed_branch is not None:
                # 目录只有日期，视觉的 48 小时也要从实际收图计算。
                end = None
            elif n.lane == "parallel":
                if status in ("done", "failed", "skipped"):
                    end = leave
                else:
                    end = datetime.now(timezone.utc)
            elif photo_done:
                # 成品目录只能证明已完成，未知的历史交付时间仍留空。
                end = leave
            elif status == "done":
                nxt = min(
                    (
                        t
                        for nm, t in passed.items()
                        if nm != n.name and node_order(nm) > node_order(n.name)
                        and nm in NODE_BY_NAME and NODE_BY_NAME[nm].lane != "parallel"
                    ),
                    default=None,
                )
                leave = nxt
                if nxt is not None:
                    end = nxt
                else:
                    # 终点节点后面没有下一节点，不能拿"现在"当离开时间，
                    # 否则已完成款的小时数会一直往上涨
                    own = [
                        lg.change_time
                        for lg in logs
                        if lg.to_node and normalize_node(lg.to_node) == n.name
                        and not (style.workflow_version == 1 and lg.source in LISTING_ACTORS)
                    ]
                    end = max(own) if own else enter
            else:
                end = datetime.now(timezone.utc)
            if end is not None:
                delta = end - enter
                days = max(delta.days, 0)
                hours = max(int(delta.total_seconds() // 3600), 0)

        steps = []
        for s in steps_of(n.name):
            row = step_state.get((n.name, s.name))
            eff = step_owners.get(s.code, {"owners": [], "source": "none"})
            if stock_done:
                step_status = "已完成"
            elif row is not None:
                step_status = row.status
            elif n.lane == "independent":
                # 父节点启动即视为已启动；不拿父节点的完成状态代填结果
                step_status = "待启动" if status == "pending" else "处理中"
            else:
                step_status = "待处理"
            steps.append(
                {
                    "name": s.name,
                    "kind": s.kind,
                    "status": step_status,
                    "done_at": stock_completion.change_time if stock_done else row.done_at if row else None,
                    "operator": stock_completion.operator if stock_done else row.operator if row else None,
                    "code": s.code,
                    "owners": eff["owners"],
                    "owner_source": eff["source"],
                }
            )

        documents = []
        for d in documents_of(n.name):
            row = doc_by_type.get(d.code)
            documents.append(
                {
                    "code": d.code,
                    "name": d.name,
                    "exists": row is not None,
                    "doc_no": row.doc_no if row else None,
                    "data": row.data if row else None,
                    "created_at": row.created_at if row else None,
                }
            )

        stage = STAGE_BY_NO.get(n.stage)
        items.append(
            {
                "node_no": n.no,
                "node_name": n.name,
                "stage": n.stage,
                "stage_name": stage.name if stage else None,
                "phase": "front" if n.stage in ("S1", "S2") else "back",
                "lane": n.lane,
                "branch_from": n.branch_from or None,
                "join_to": n.join_to or None,
                "kind": n.kind,
                "status": status,
                "done_source": done_source,
                "actor": LISTING_ACTORS[stock_completion.source] if stock_done else observed_branch.actor if observed_branch else None,
                # 只有一个动作的环节，实际完成账号就是那个动作的操作人
                "operator": (
                    stock_completion.operator if stock_done else
                    (observed_branch.actor or {}).get("id") if observed_branch else
                    single_row.operator if single_row is not None else None
                ),
                # 告诉前端这一步能不能按「大环节」处理：单动作且已对接后端就合并
                "migration_pending": False,
                "enter_time": enter,
                "leave_time": leave,
                "completion_time_precision": sample_evidence.get("time_precision") if sample_evidence else None,
                "days": days,
                "hours": hours,
                "standard_hours": std_hours.get(n.name),
                "overdue_hours": (
                    hours - std_hours[n.name]
                    if hours is not None and std_hours.get(n.name) is not None
                    else None
                ),
                "is_stuck": bool(
                    status == "current" and hours is not None
                    and std_hours.get(n.name) is not None
                    and hours - std_hours[n.name] >= 0
                ),
                "owner": task_owner.get(n.name) or log_operator.get(n.name),
                "owners": task_owners.get(n.name, []),
                "steps": steps,
                "documents": documents,
                "source": n.source,
                "picking_decision": picking_decision if n.name == "判断要不要" else None,
                "buyer_submission": buyer_submission if n.name == "买手收板" else None,
                "buyer_submission_conflict": buyer_submission_conflict if n.name == "买手收板" else False,
                "is_backflow": False,
            }
        )
    if style.workflow_version == 2:
        return meeting_workflow.timeline(
            db, items, node_states=node_states, workflow_nodes=workflow_nodes,
            step_rows=step_rows, documents=doc_by_type, owner_config=step_owners,
        )
    # 历史审版记录只读：不把旧父节点进度推成拆分新环节完成。
    for item in items:
        if item["node_name"] in ("资料收集", ORDER_APPROVAL, "三方审版"):
            item.update(status="pending", done_source=None, enter_time=None, leave_time=None,
                        hours=None, days=None, overdue_hours=None, is_stuck=False,
                        owner=None, owners=[], steps=[], migration_pending=True)
    if style.flow_status not in ("已完成", "已取消"):
        # 旧款可能有多个并行节点处于进行中。各节点用自己的配置，不能都拿主档的同一个人。
        active = [item for item in items if item["status"] == "current" and item["node_name"] in NODE_CONTACT_NAMES]
        if active:
            contacts = _configured_node_contacts()
            by_node = {
                row.node: row for row in db.execute(select(contacts).where(
                    contacts.c.node.in_([item["node_name"] for item in active])
                ))
            }
            for item in active:
                config = by_node.get(item["node_name"])
                item.update(owner=config.owner if config else None, owners=config.owners if config else [])
    return items


def build_backflows(db: Session, style_no: str) -> list[dict]:
    logs = db.execute(
        select(JbkNodeLog)
        .where(JbkNodeLog.style_no == style_no)
        .where(JbkNodeLog.from_node.is_not(None))
        .order_by(JbkNodeLog.change_time)
    ).scalars().all()

    out = []
    for lg in logs:
        if lg.from_node and lg.to_node and node_order(lg.to_node) < node_order(lg.from_node):
            out.append(
                {
                    "from_node": lg.from_node,
                    "to_node": lg.to_node,
                    "reason": lg.remark or "回流",
                    "time": lg.change_time,
                }
            )
    if not out:
        out = [{"from_node": b["from"], "to_node": b["to"], "reason": b["reason"], "time": None} for b in BACKFLOWS[:0]]
    return out


TASK_OPEN_STATUS = ("待接收", "处理中", "待处理", "待启动")
TASK_CLOSED_FLOW = ("已完成", "已取消")
HISTORICAL_TASK_REASONS = {
    "fitting": "旧试穿任务仍未结束。请到款详情核对当时的试穿及签样记录。",
    "pricing": "整款已完成，旧定价任务仍未结束。请核对正式定价记录。",
}


def _use_registered_qc_for_task():
    return and_(
        JbkStyle.workflow_version == 2,
        JbkTask.node == SHIPMENT_QUALITY,
        JbkTask.step.is_(None),
        JbkTask.source_task_id.like("sys:v2:%"),
        JbkTask.status.in_(TASK_OPEN_STATUS),
    )


def _task_owner_names_for_filter():
    return _owner_name_filter(_use_registered_qc_for_task(), _registered_qc_record(), JbkTask.owner)


def _stored_task_assignee_filter(open_id: str):
    return cast(JbkTask.owners, JSONB).contains([{"id": open_id, "id_type": "open_id"}])


def _task_assignee_filter(open_id: str):
    return case(
        (_use_registered_qc_for_task(), func.jsonb_extract_path_text(_registered_qc_record(), "id") == open_id),
        else_=_stored_task_assignee_filter(open_id),
    )


def list_task_assignees(db: Session) -> list[dict]:
    directory = select(JbkPerson.open_id, JbkPerson.name, JbkDepartment.name.label("department_name")).outerjoin(
        JbkDepartment, JbkDepartment.open_department_id == JbkPerson.primary_department_id,
    ).where(JbkPerson.status == 1, JbkPerson.open_id != "", JbkPerson.name.is_not(None), JbkPerson.name != "")
    directory = directory.order_by(func.coalesce(JbkDepartment.name, ""), JbkPerson.name, JbkPerson.open_id)
    return [dict(row) for row in db.execute(directory).mappings()]


def _task_owner_values(row):
    task = row[0]
    if not row.use_registered_qc:
        return task.owner, task.owners or []
    owners = meeting_workflow.registered_qc_owners(row.shipment_qc)
    return meeting_workflow.shipment_owner_name(owners), owners


def task_view_subquery(view: str | None = None, base_node_no: str | None = None):
    """任务的业务可办理状态、起算时间、该任务自己的超期。

    用户 2026-11-13 定的口径：
      进行中 = 已到这一步、需要处理且尚未完成
      超期   = 上述任务超过规定时间
      已完成 / 已取消 / 尚未轮到 的不出现

    「可办理」要求原始任务未结束且节点已经轮到。主流程完成后，尚未办完的
    审版/三方审版仍可补办；已取消的款不可办理。
    超期用该节点自己的标准小时算，采购标准为空所以永远不算超期。

    全部在 SQL 里算，前端分页和总数才准；不能在 Python 侧过滤当前页。
    """
    node_ord = select(
        JbkNodeDays.node_name.label("node_name"),
        JbkNodeDays.node_no.label("node_no"),
        JbkNodeDays.hours.label("std_hours"),
    ).subquery()
    retired_node_no = case(RETIRED_TASK_NODE_NOS, value=JbkTask.node)
    task_node_no = func.coalesce(retired_node_no, node_ord.c.node_no)

    # 款当前节点：节点序号决定任务「轮到没轮到」
    style_cur = (
        select(
            JbkStyle.style_no.label("style_no"),
            JbkStyle.current_node.label("current_node"),
            JbkStyle.flow_status.label("flow_status"),
            JbkStyle.node_enter_time.label("node_enter_time"),
            node_ord.c.node_no.label("cur_node_no"),
        )
        .join(node_ord, node_ord.c.node_name == JbkStyle.current_node, isouter=True)
        .subquery()
    )

    # 历史节点的进入时间只能从节点日志取；当前节点优先用款的 node_enter_time
    log_enter = (
        select(
            JbkNodeLog.style_no.label("style_no"),
            JbkNodeLog.to_node.label("to_node"),
            func.max(JbkNodeLog.change_time).label("enter_at"),
            func.min(case(
                (or_(JbkNodeLog.from_node.is_(None), JbkNodeLog.from_node != JbkNodeLog.to_node),
                 JbkNodeLog.change_time),
                else_=None,
            )).label("branch_enter_at"),
        )
        .where(JbkNodeLog.to_node.is_not(None))
        .group_by(JbkNodeLog.style_no, JbkNodeLog.to_node)
        .subquery()
    )
    archive_start = select(
        JbkArchiveRequest.style_no.label("style_no"),
        func.min(JbkArchiveRequest.created_at).label("enter_at"),
    ).group_by(JbkArchiveRequest.style_no).subquery()
    pricing_enter = func.coalesce(
        func.least(archive_start.c.enter_at, log_enter.c.branch_enter_at),
        case((JbkStyle.current_node == "定价", JbkStyle.node_enter_time), else_=None),
    )
    pricing_source = case(
        (or_(archive_start.c.enter_at.is_not(None), log_enter.c.branch_enter_at.is_not(None)), "branch_started"),
        (and_(JbkStyle.current_node == "定价", JbkStyle.node_enter_time.is_not(None)), "node_current"),
        else_=None,
    )
    started = and_(
        JbkStyle.id.is_not(None),
        or_(
            and_(node_ord.c.node_no.is_not(None), style_cur.c.cur_node_no.is_not(None),
                 node_ord.c.node_no <= style_cur.c.cur_node_no),
            and_(JbkTask.node == "定价", pricing_enter.is_not(None)),
        ),
    )

    legacy_closed = func.coalesce(and_(JbkStyle.workflow_version == 1, JbkStyle.flow_status == "已完成",
                                       JbkStyle.current_node == STOCK_NODE), False)
    legacy_started = and_(started, ~legacy_closed, JbkTask.node.in_(list(NODE_BY_NAME)), ~func.coalesce(and_(
        JbkWorkflowNode.status == "passed", JbkWorkflowNode.data.has_key(LEGACY_MARKER),
    ), False))
    # 拆分停用的小步骤即使仍有sys:v2历史任务，也不能成为新大环节的可办行。
    current_link = or_(*[
        and_(JbkTask.node == n.name, or_(
            JbkTask.step.is_(None) if len(steps_of(n.name)) <= 1 else false(),
            JbkTask.step.in_([s.name for s in steps_of(n.name)]),
        )) for n in MAIN_NODES
    ])
    materials = JbkWorkflowNode.__table__.alias("archive_materials")
    approval = JbkWorkflowNode.__table__.alias("archive_approval")
    waiting_for_approval = and_(JbkTask.node == "建档", or_(
        JbkStyle.style_no.startswith(PENDING_PREFIX, autoescape=True),
        and_(select(materials.c.id).where(
            materials.c.style_id == JbkStyle.id, materials.c.node == "资料收集",
            materials.c.data["materials_collection"]["style_no"].astext.is_not(None),
        ).exists(), ~select(approval.c.id).where(
            approval.c.style_id == JbkStyle.id, approval.c.node == ORDER_APPROVAL, approval.c.status == "passed",
        ).exists()),
    ))
    own_started = and_(JbkWorkflowNode.id.is_not(None), JbkWorkflowNode.status.in_(("active", "rejected")),
                       JbkTask.source_task_id.like("sys:v2:%"), current_link, ~func.coalesce(waiting_for_approval, False))
    started = case((JbkStyle.workflow_version == 2, own_started), else_=and_(legacy_started, current_link))
    # 明确未通过只开放审版整改，不在待办里放出后续可办状态。
    started = and_(started, or_(JbkStyle.flow_status != "阻塞", JbkTask.node.in_(("资料收集", ORDER_APPROVAL, "三方审版"))))
    historical_review = case(
        (and_(~legacy_closed, JbkStyle.workflow_version == 1, JbkStyle.flow_status == "已完成", JbkTask.node == "定价",
              JbkTask.status.in_(TASK_OPEN_STATUS)), "pricing"),
        (and_(~legacy_closed, JbkStyle.workflow_version == 1, JbkStyle.flow_status.is_distinct_from("已取消"),
              JbkTask.node.in_(LEGACY_FITTING_LABELS), JbkTask.status.in_(TASK_OPEN_STATUS)), "fitting"),
        else_=None,
    )

    # 起算时间优先用节点日志：飞书同步在取不到时间时会写 now()，
    # node_enter_time 可能被刷成同步那一刻，直接拿来算停留会永远显示 0。
    #
    # 退回 node_enter_time 有个前提：它记的是「款当前节点」的进入时间。
    # 任务节点和款当前节点不是同一个时，拿它就是拿别的环节的时间冒充
    # （用户 2026-11-16 要求核对，实测有 148 条踩了这个坑）。
    # 这种情况宁可为空，让前端显示 —，也不给一个来路不对的日期。
    enter_at = case((JbkTask.node == "定价", pricing_enter), else_=func.coalesce(
        log_enter.c.enter_at,
        case(
            (JbkTask.node == JbkStyle.current_node, JbkStyle.node_enter_time),
            else_=None,
        ),
    ))
    owns_clock = or_(
        JbkStyle.workflow_version == 2,
        and_(JbkTask.node == VISUAL, JbkWorkflowNode.data.has_key(LEGACY_MARKER)),
    )
    enter_at = case((or_(legacy_closed, historical_review.is_not(None)), None),
                    (owns_clock, JbkWorkflowNode.clock_started_at), else_=enter_at)
    stay_hours = func.floor(
        func.extract("epoch", func.now() - enter_at) / Decimal(3600)
    )

    use_registered_qc = _use_registered_qc_for_task()
    stmt = (
        select(
            JbkTask,
            task_node_no.label("task_node_no"),
            retired_node_no.is_not(None).label("retired_node"),
            case((historical_review.is_(None), node_ord.c.std_hours)).label("std_hours"),
            historical_review.label("historical_review"),
            style_cur.c.current_node.label("style_current_node"),
            style_cur.c.flow_status.label("style_flow_status"),
            style_cur.c.cur_node_no.label("cur_node_no"),
            JbkStyle.permanent_style_id.label("permanent_style_id"),
            JbkWorkflowNode.revision.label("workflow_revision"),
            JbkWorkflowNode.status.label("workflow_status"),
            JbkWorkflowNode.data["actions"].label("workflow_actions"),
            use_registered_qc.label("use_registered_qc"),
            case((use_registered_qc, _registered_qc_record())).label("shipment_qc"),
            case((
                JbkTask.node == "建档",
                select(JbkWorkflowNode.data["catalog_draft"]["style_no"].astext)
                .where(
                    JbkWorkflowNode.style_id == JbkStyle.id,
                    JbkWorkflowNode.node == "资料收集",
                    JbkWorkflowNode.status == "passed",
                    JbkWorkflowNode.data["catalog_draft"]["permanent_style_id"].astext == JbkStyle.permanent_style_id,
                    or_(
                        JbkStyle.style_no.startswith("PENDING-", autoescape=True),
                        JbkWorkflowNode.data["catalog_draft"]["style_no"].astext == JbkStyle.style_no,
                    ),
                )
                .correlate(JbkStyle).scalar_subquery(),
            )).label("draft_style_no"),
            JbkStyle.workflow_version.label("workflow_version"),
            started.label("node_started"),
            enter_at.label("enter_at"),
            case(
                (historical_review.is_not(None), None),
                (and_(owns_clock, JbkWorkflowNode.clock_started_at.is_not(None)), "branch_started"),
                (owns_clock, None),
                (JbkTask.node == "定价", pricing_source),
                (log_enter.c.enter_at.is_not(None), "log"),
                (
                    and_(
                        JbkTask.node == JbkStyle.current_node,
                        JbkStyle.node_enter_time.is_not(None),
                    ),
                    "node_current",
                ),
                else_=None,
            ).label("enter_source"),
            stay_hours.label("stay_hours"),
        )
        .outerjoin(JbkStyle, JbkStyle.style_no == JbkTask.style_no)
        .outerjoin(JbkWorkflowNode, and_(JbkWorkflowNode.style_id == JbkStyle.id, JbkWorkflowNode.node == JbkTask.node))
        .outerjoin(style_cur, style_cur.c.style_no == JbkTask.style_no)
        .outerjoin(node_ord, node_ord.c.node_name == JbkTask.node)
        .outerjoin(archive_start, archive_start.c.style_no == JbkTask.style_no)
        .outerjoin(
            log_enter,
            and_(
                log_enter.c.style_no == JbkTask.style_no,
                log_enter.c.to_node == JbkTask.node,
            ),
        )
    )

    # 基础范围用子查询里的 node_ord，不能拿 JbkNodeDays 原表去比，
    # 那样会把整张节点表再 join 一遍，行数放大 13 倍
    if base_node_no:
        stmt = stmt.where(task_node_no >= base_node_no)

    if view is None:
        return stmt
    if view == "review":
        return stmt.where(historical_review.is_not(None))

    # 审版允许迟到补办，其余节点要求主流程尚未结束。
    stmt = stmt.where(
        JbkTask.status.in_(TASK_OPEN_STATUS),
        historical_review.is_(None),
        or_(
            JbkStyle.flow_status.is_(None),
            JbkStyle.flow_status.notin_(TASK_CLOSED_FLOW),
            and_(JbkStyle.flow_status == "已完成", JbkTask.node.in_(task_open.AUDIT_NODES)),
        ),
        started,
    )
    if view == "overdue":
        stmt = stmt.where(
            node_ord.c.std_hours.is_not(None),
            stay_hours.is_not(None),
            stay_hours - node_ord.c.std_hours >= 0,
        )
    return stmt


def list_tasks(
    db: Session,
    *,
    owner: str | None = None,
    assignee_open_id: str | None = None,
    status: str | None = None,
    style_no: str | None = None,
    view: str | None = None,
    page: int = 1,
    page_size: int = 20,
    include_private_entries: bool = False,
) -> tuple[list[dict], int, str]:
    """任务列表。view=active|overdue 时按业务状态筛，返回 id 与字段的 dict。

    不传 view 就还是老的原始行为，只按 status / owner / style_no 等值过滤。
    """
    if view not in (None, "active", "overdue"):
        raise ValueError(f"unknown view: {view}")

    stmt = task_view_subquery(view)
    if assignee_open_id is not None:
        stmt = stmt.where(_task_assignee_filter(assignee_open_id))
    if owner:
        stmt = stmt.where(_task_owner_names_for_filter() == owner)
    if style_no:
        stmt = stmt.where(JbkTask.style_no == style_no)
    if view is None and status:
        stmt = stmt.where(JbkTask.status == status)

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    # 老视图按创建时间倒序；新视图按进入时间正序，最该先处理的排前面
    order_by = (
        JbkTask.created_at_task.asc().nullslast()
        if view is not None
        else JbkTask.created_at_task.desc().nullslast()
    )
    rows = db.execute(
        stmt.order_by(order_by).offset((page - 1) * page_size).limit(page_size)
    ).all()
    return [_task_row(r, include_private_entries=include_private_entries) for r in rows], total, view


# 从「审版」开始算基础范围：买手收板、判断要不要属于选款阶段，不进待办基础数据
TASK_BASE_FROM_NODE_NO = "03"
LEGACY_TASK_GROUP = "legacy"
RETIRED_TASK_NODE_NOS = {
    "审版结论": "03B",
    **dict.fromkeys(LEGACY_FITTING_LABELS, "07A"),
    "签署确认样": "07B",
    "出货": "11",
    "质检": "12",
}


def task_summary_nodes():
    return [node for node in MAIN_NODES if node.no >= TASK_BASE_FROM_NODE_NO]


def _step_lookup(node: str) -> dict[str, object]:
    """节点下 步骤名 -> 步骤定义。"""
    return {s.name: s for s in steps_of(node)}


def _link_of(node: str, step_name: str | None) -> str:
    """这一行和真实小步骤的关联情况。

    linked     任务本身就挂在这个步骤上，是真的
    unlinked   历史任务没有步骤关联，不能猜是哪个步骤
    node_level 这个节点本身就没有步骤可拆（0 步或合并成一步）
    """
    steps = steps_of(node)
    if step_name:
        # 步骤名必须在现行定义里，否则给不出稳定 code，不能算真关联
        return "linked" if step_name in {s.name for s in steps} else "unlinked"
    return "node_level" if len(steps) <= 1 else "unlinked"


def list_task_rows(
    db: Session,
    *,
    view: str | None = None,
    owner: str | None = None,
    assignee_open_id: str | None = None,
    style_no: str | None = None,
    node_no: str | None = None,
    page: int = 1,
    page_size: int = 20,
    include_private_entries: bool = False,
) -> tuple[list[dict], int, list[dict]]:
    """待办逐行：一行对应一个真实任务，带上它关联的小步骤。

    用户 2026-11-16 定：
      - 基础数据从「审版」往后，选款阶段（买手收板、判断要不要）排除
      - 状态筛选照旧，只影响筛选不影响基础范围
      - 多小步骤每步一行，不合并
      - 历史任务没有真实步骤关联就不猜、不复制，标记 unlinked

    一个任务在库里本来就只对应一个步骤（系统生成为每个步骤各建一条），
    所以这里任务和展示行是一对一，分页直接在 SQL 侧算，总数和页一致。
    """
    if view not in (None, "active", "overdue", "review"):
        raise ValueError(f"unknown view: {view}")

    # 基础范围：审版及之后。节点编号是字符串，03 < 03A < 04 正好是流程顺序
    stmt = task_view_subquery(view, base_node_no=TASK_BASE_FROM_NODE_NO)

    if assignee_open_id is not None:
        stmt = stmt.where(_task_assignee_filter(assignee_open_id))
    if owner:
        stmt = stmt.where(_task_owner_names_for_filter() == owner)
    if style_no:
        try:
            permanent_id = str(uuid.UUID(style_no))
        except ValueError:
            permanent_id = None
        stmt = stmt.where(JbkTask.style_no == style_no if permanent_id is None else or_(
            JbkTask.style_no == style_no, JbkStyle.permanent_style_id == permanent_id,
        ))

    nodes = task_summary_nodes()
    raw_node = stmt.selected_columns.task_node_no
    group = case((and_(~stmt.selected_columns.retired_node, raw_node.in_([node.no for node in nodes])), raw_node),
                 else_=LEGACY_TASK_GROUP)
    scoped = stmt.with_only_columns(group.label("node_group"), maintain_column_froms=True).subquery()
    counts = dict(db.execute(
        select(scoped.c.node_group, func.count()).group_by(scoped.c.node_group)
    ).tuples().all())
    node_counts = [
        {"node_no": node.no, "node_name": node.name, "count": counts.get(node.no, 0)}
        for node in nodes
    ]
    if counts.get(LEGACY_TASK_GROUP):
        node_counts.append({"node_no": LEGACY_TASK_GROUP, "node_name": "历史环节", "count": counts[LEGACY_TASK_GROUP]})
    if node_no:
        stmt = stmt.where(group == node_no)
    total = counts.get(node_no, 0) if node_no else sum(counts.values())
    rows = db.execute(
        stmt.order_by(
            JbkTask.created_at_task.asc().nullslast(),
            JbkTask.id.asc(),  # 同一时刻用 id 兜底，保证跨页不重不漏
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    # 这些款的步骤真实状态，按 款号+节点+步骤名 取
    pairs = [(r[0].style_no, r[0].node, r[0].step) for r in rows if r[0].step]
    step_state: dict[tuple[str, str, str], object] = {}
    if pairs:
        for row in db.execute(
            select(JbkStyleStep).where(
                JbkStyleStep.style_no.in_({p[0] for p in pairs}),
                JbkStyleStep.node.in_({p[1] for p in pairs}),
                JbkStyleStep.step.in_({p[2] for p in pairs}),
            )
        ).scalars():
            step_state[(row.style_no, row.node, row.step)] = row

    images = style_image_choices(db, [r[0].style_no for r in rows])
    barcode_source_readable = None
    if any(r[0].node == BARCODE_PRINT and r.node_started and r[0].status in TASK_OPEN_STATUS for r in rows):
        from jinbankuai.storage.purchase_barcode import purchase_log_accessible
        barcode_source_readable = purchase_log_accessible(db)
    return [
        _task_row_by_step(
            r, step_state, image=images.get(r[0].style_no),
            include_private_entries=include_private_entries,
            barcode_source_readable=barcode_source_readable,
        )
        for r in rows
    ], total, node_counts


def _task_business(row, node, *, actionable, include_private_entries, barcode_source_readable=None):
    if row.historical_review:
        return {"type": "history", "entry": None, "capability": "historical",
                "waiting_reason": HISTORICAL_TASK_REASONS[row.historical_review]}
    if row.retired_node:
        return {"type": "history", "entry": None, "capability": "historical"}
    spec = task_business(node)
    if node == "资料收集" and (
        row.workflow_version != 2 or not actionable or not row.permanent_style_id or row.workflow_status != "active"
    ):
        return {**spec, "entry": None}
    if node == PHOTO_SAMPLE and actionable:
        return {**spec, "waiting_reason": PHOTO_SAMPLE_PENDING}
    if row.workflow_version != 2:
        return spec
    if actionable:
        from jinbankuai.storage.meeting_workflow import remaining_actions
        actions = remaining_actions(node, {"actions": row.workflow_actions})
        if actions:
            values = {**spec, "remaining_actions": actions}
            if node == FITTING_SAMPLE and get_settings().jinbankuai_sample_feishu_chat_id.strip():
                values["waiting_reason"] = "等待核验飞书确认样群记录，也可人工核对通过"
            return values
        if node == BARCODE_PRINT:
            reason = ("采购单修改日志暂不可读取，请联系管理员开通只读权限" if barcode_source_readable is False
                      else "等待采购首单的摘要修改记录显示已打")
            return {**spec, "waiting_reason": reason}
    if node == "建档":
        if actionable and include_private_entries and row.draft_style_no:
            entry = f"{get_settings().api_prefix}/archive-drafts/{quote(row.draft_style_no, safe='')}/view"
            return {**spec, "entry": entry, "capability": "review_archive_draft"}
        return {**spec, "entry": None}
    return spec


def _task_row_by_step(
    row, step_state: dict, *, image: StyleImageChoice | None, include_private_entries=False,
    barcode_source_readable=None,
) -> dict:
    """把一行任务摊成「一步一行」的展示数据。"""
    task: JbkTask = row[0]
    # 库里可能有旧节点名残留（同步侧已归一，但历史脏数据还在）。
    # 不归一的话 steps_of 取不到、node_no 也是空，这一行会被范围条件悄悄丢掉。
    node = task.node if row.retired_node else normalize_node(task.node) or task.node
    steps = steps_of(node)
    lookup = _step_lookup(node)

    step_name = task.step
    link = _link_of(node, step_name)
    # linked 才给步骤，unlinked 必须留空：前端按这个关系校验，给错会直接报错
    step_def = lookup.get(step_name) if link == "linked" else None

    # 单步骤/零步骤节点合并成一行大环节，但真有一个步骤时把它的 code 带出来
    if link != "unlinked" and step_def is None and len(steps) == 1:
        step_def = steps[0]

    step_row = (
        step_state.get((task.style_no, task.node, step_name)) if step_name else None
    )

    std_h = row.std_hours
    stay_h = int(row.stay_hours) if row.stay_hours is not None else None
    overdue_h = stay_h - std_h if stay_h is not None and std_h is not None else None
    is_overdue = bool(overdue_h is not None and overdue_h >= 0)

    actionable = bool(
        not row.historical_review
        and task.status in TASK_OPEN_STATUS
        and task_open.can_handle_node(row.style_flow_status, node)
        and row.node_started
    )
    owner, owners = _task_owner_values(row)
    return {
        "task_id": task.id,
        "source_task_id": task.source_task_id,
        "style_no": task.style_no,
        "permanent_style_id": row.permanent_style_id,
        # 建档前只有 PENDING- 占位号，前端靠这个字段决定显示「未建档」还是正式款号
        "is_archived": not is_pending_style_no(task.style_no),
        "image": image,
        "node_no": row.task_node_no,
        "node_name": node,
        "step_code": step_def.code if step_def else None,
        "step_name": step_def.name if step_def else None,
        "link_status": link,
        "workflow_revision": row.workflow_revision,
        "workflow_status": row.workflow_status,
        "workflow_version": row.workflow_version,
        "business": _task_business(row, node, actionable=actionable, include_private_entries=include_private_entries,
                                   barcode_source_readable=barcode_source_readable),
        "task_status": task.status,
        "step_status": step_row.status if step_row is not None else None,
        "business_status": _task_business_status(row.historical_review, actionable, is_overdue),
        "is_actionable": actionable,
        "is_overdue": is_overdue,
        "owner": owner,
        "owners": owners,
        "created_at_task": task.created_at_task,
        "done_at": task.done_at,
        "enter_at": row.enter_at,
        "enter_source": row.enter_source,
        "standard_hours": std_h,
        "stay_hours": stay_h,
        "overdue_hours": overdue_h,
    }


def _task_business_status(historical_review: str | None, actionable: bool, is_overdue: bool) -> str | None:
    if historical_review:
        return "待核对"
    if actionable:
        return "超期" if is_overdue else "进行中"
    return None


def _task_row(row, *, include_private_entries=False) -> dict:
    """把带业务字段的查询行摊平成字典，供 schema 直接吃。"""
    task: JbkTask = row[0]
    std_h = row.std_hours
    stay_h = int(row.stay_hours) if row.stay_hours is not None else None
    overdue_h = (
        stay_h - std_h
        if stay_h is not None and std_h is not None
        else None
    )
    is_overdue = bool(overdue_h is not None and overdue_h >= 0)

    # 与逐步骤待办和 SQL 筛选保持同一口径。
    node = task.node if row.retired_node else normalize_node(task.node) or task.node
    actionable = bool(
        not row.historical_review
        and task.status in TASK_OPEN_STATUS
        and task_open.can_handle_node(row.style_flow_status, node)
        and row.node_started
    )
    owner, owners = _task_owner_values(row)
    return {
        "task": task,
        "owner": owner,
        "owners": owners,
        "permanent_style_id": row.permanent_style_id,
        "business": _task_business(row, node, actionable=actionable, include_private_entries=include_private_entries),
        "business_status": _task_business_status(row.historical_review, actionable, is_overdue),
        "is_actionable": actionable,
        "is_overdue": is_overdue,
        "standard_hours": std_h,
        "stay_hours": stay_h,
        "overdue_hours": overdue_h,
        "enter_at": row.enter_at,
        "node_no": row.task_node_no,
        "stay_days": (max(stay_h, 0) // 24) if stay_h is not None else None,
        "standard_days": std_h,
        "overdue_days": (overdue_h // 24) if overdue_h is not None else None,
    }


class TaskCompletionConflict(ValueError):
    """任务当前不可办理，或没有真实步骤/业务完成依据。"""


def complete_task(db: Session, task_id: int, result: str, remark: str, operator: str = "") -> JbkTask | None:
    task = db.get(JbkTask, task_id)
    if task is None:
        return None
    style = db.execute(
        select(JbkStyle).where(JbkStyle.style_no == task.style_no).with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    task = db.execute(
        select(JbkTask).where(JbkTask.id == task_id).with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if task is None:
        return None
    target_status = "已完成" if result == "pass" else "已取消"
    if task.status not in TASK_OPEN_STATUS:
        if task.status == target_status:
            return task
        raise TaskCompletionConflict("任务已结束，请回读核对原办理结果")

    if task.node in RETIRED_TASK_NODE_NOS:
        raise TaskCompletionConflict("旧环节任务仅供查看，请使用当前环节待办办理")
    node = normalize_node(task.node) or task.node
    if style is not None and style.workflow_version == 1 and style.flow_status == "已完成" and style.current_node == STOCK_NODE:
        raise TaskCompletionConflict("历史款已入库上架结案，原任务仅供查看")
    if style is not None and task_open.is_historical_pricing_review(
        style.flow_status, style.workflow_version, node, task.status,
    ):
        raise TaskCompletionConflict("整款已完成，请先核对正式定价记录")
    from jinbankuai.storage import meeting_workflow as workflow
    if node not in NODE_BY_NAME or (style is not None and style.workflow_version == 2 and node in workflow.PROTECTED_NODES):
        raise TaskCompletionConflict("此任务需在专用业务入口办理；已取消步骤仅保留历史")
    if style is not None and style.workflow_version == 2 and workflow.forward_blockers(db, style):
        raise TaskCompletionConflict("审版明确未通过，后续推进已暂停")
    if style is None or not task_open.can_handle_node(style.flow_status, node):
        raise TaskCompletionConflict("款不存在或流程已结束，不能办理此任务")
    if style.workflow_version == 1 and node in (PHOTO, VISUAL):
        observation = workflow.node(db, style.id, node)
        if observation and observation.status == "passed" and (observation.data or {}).get(LEGACY_MARKER):
            raise TaskCompletionConflict("目录已核验完成此环节，原飞书任务仅供查看")
    if not task_open.node_started(db, style, node):
        raise TaskCompletionConflict("任务所在环节尚未启动，不能提前办理")
    steps = steps_of(node)
    real_step = next((s for s in steps if s.name == step_name(node, task.step)), None) if task.step else None
    if (task.step and real_step is None) or (not task.step and len(steps) > 1):
        raise TaskCompletionConflict("历史任务未关联真实小步骤，请先人工核对关联")
    if not task.step and len(steps) == 1:
        real_step = steps[0]
    if node in ("判断要不要", "建档"):
        raise TaskCompletionConflict("请通过选款同意或正式建档保存办理该环节")
    if real_step is not None and real_step not in task_open.current_stage_steps(db, task.style_no, node):
        raise TaskCompletionConflict("该步骤尚未轮到或已经完成，请回读当前阶段")

    task.status = target_status
    task.done_at = datetime.now(timezone.utc)
    db.add(
        JbkNodeLog(
            style_no=task.style_no,
            from_node=node,
            to_node=node if result == "pass" else None,
            change_time=task.done_at,
            source="task_complete" if result == "pass" else "task_cancel",
            operator=operator,
            remark=remark or f"任务{task.status}",
        )
    )
    # 这条任务真挂在某个小步骤上的，办完就得把步骤状态也写上，
    # 否则步骤永远停在进行中，同阶段的下一个小步骤不会出现
    # （用户 2026-11-17：小步骤做完才出下一步）
    if real_step is not None:
        upsert_step(
            db,
            style_no=task.style_no,
            node=node,
            step=real_step.name,
            status="已完成" if result == "pass" else "未通过",
            operator=operator or None,
            remark=remark,
        )
    elif result == "pass":
        db.flush()
        task_open.try_advance_node(db, style_no=task.style_no, node=node, operator=operator or None)
    db.commit()
    db.refresh(task)
    return task


def node_stats(db: Session) -> list[dict]:
    """每个节点的流经款数、任务行数、平均耗时、超期数。

    count 是**去重后的款数**，一个款回流到同一节点会有多行任务，所以另给 task_rows。
    """
    rows = db.execute(
        select(
            JbkTask.node,
            func.count(func.distinct(JbkTask.style_no)).label("style_cnt"),
            func.count().label("task_rows"),
            func.avg(JbkTask.hours).label("avg_hours"),
            func.max(JbkTask.hours).label("max_hours"),
        )
        .where(JbkTask.node.is_not(None))
        .group_by(JbkTask.node)
    ).all()

    out = []
    for r in rows:
        n = NODE_BY_NAME.get(r.node)
        out.append(
            {
                "node_no": n.no if n else "99",
                "node_name": r.node,
                "count": int(r.style_cnt),
                "task_rows": int(r.task_rows),
                "avg_days": (Decimal(r.avg_hours) / Decimal(24)).quantize(Decimal("0.1")) if r.avg_hours else None,
                "max_days": int(Decimal(r.max_hours) / 24) if r.max_hours else None,
                "overdue_count": 0,
            }
        )
    return sorted(out, key=lambda x: x["node_no"])


def buyer_stats(db: Session) -> list[dict]:
    rows = db.execute(
        select(JbkStyle.buyer, func.count().label("pushed"))
        .where(JbkStyle.buyer.is_not(None))
        .group_by(JbkStyle.buyer)
    ).all()
    return [
        {"buyer": r.buyer, "pushed": int(r.pushed), "ordered": 0, "conversion": None}
        for r in rows
    ]


def list_missing(db: Session, page: int = 1, page_size: int = 20) -> tuple[list[dict], int]:
    """缺项：成本、内部货号、工厂、买手为空。"""
    cond = or_(
        JbkStyle.cost.is_(None),
        JbkStyle.inner_no.is_(None),
        JbkStyle.factory.is_(None),
        JbkStyle.buyer.is_(None),
    )
    stmt = select(JbkStyle).where(cond, JbkStyle.flow_status != "已取消")
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(stmt.order_by(JbkStyle.id).offset((page - 1) * page_size).limit(page_size)).scalars().all()
    images = style_image_choices(db, [row.style_no for row in rows])

    items = []
    for s in rows:
        miss = []
        if s.cost is None:
            miss.append("成本")
        if not s.inner_no:
            miss.append("内部货号")
        if not s.factory:
            miss.append("工厂")
        if not s.buyer:
            miss.append("买手")
        items.append(
            {"style_no": s.style_no, "brand_name": s.brand_code, "missing_fields": miss, "owner": s.owner,
             "permanent_style_id": s.permanent_style_id, "is_archived": not is_pending_style_no(s.style_no),
             "image": images.get(s.style_no)}
        )
    return items, total


def missing_summary(db: Session) -> dict:
    """缺项分组统计：按字段分别计数，外加「任一缺项」的款数。"""
    scope = JbkStyle.flow_status != "已取消"
    row = db.execute(
        select(
            func.count().label("total"),
            func.count().filter(JbkStyle.cost.is_(None)).label("cost"),
            func.count().filter(JbkStyle.inner_no.is_(None)).label("inner_no"),
            func.count().filter(JbkStyle.factory.is_(None)).label("factory"),
            func.count().filter(JbkStyle.buyer.is_(None)).label("buyer"),
        ).where(scope)
    ).one()

    any_missing = db.execute(
        select(func.count()).select_from(
            select(JbkStyle.id)
            .where(
                scope,
                or_(
                    JbkStyle.cost.is_(None),
                    JbkStyle.inner_no.is_(None),
                    JbkStyle.factory.is_(None),
                    JbkStyle.buyer.is_(None),
                ),
            )
            .subquery()
        )
    ).scalar_one()

    return {
        "total": row.total,
        "missing_count": any_missing,
        "by_field": {
            "成本": row.cost,
            "内部货号": row.inner_no,
            "工厂": row.factory,
            "买手": row.buyer,
        },
    }


TERMINAL_NODE = "入库上架"


def _at_terminal(node: str | None) -> bool:
    """当前节点是不是终点（入库上架）。"""
    from jinbankuai.domain.flow import normalize_node

    return bool(node) and normalize_node(node) == TERMINAL_NODE


def _sku_of(po) -> str | None:
    """从历史或当前的 source_id 取 SKU。"""
    if not po.source_id or "|" not in po.source_id:
        return None
    return po.source_id.split("|", 1)[1] or None


def list_purchase_orders(
    db: Session,
    *,
    page: int = 1,
    page_size: int = 20,
    brand: str | None = None,
    style_no: str | None = None,
) -> tuple[list[dict], int]:
    """采购单明细列表。

    传 style_no 时按当前正式款号**精确**匹配（不走 LIKE，避免款号前缀相近的串款），
    返回该款全部采购单明细：首单、补单、同款多颜色一起给，不按商品当前节点或
    完成状态截断——商品入库上架后新同步的补单照样查得到。

    identity_status 是按中台商品身份汇总的到货状态，**不代表本单**：
    入库明细只有 product_identity_id，没有采购单号，多单的到货量没法分摊到单。
    所以按款查时本单的 status 返回 null，不要让历史入库冒充新单已到货。
    """
    stmt = select(JbkPurchaseOrder)
    if brand:
        stmt = stmt.where(JbkPurchaseOrder.brand == brand)
    if style_no:
        stmt = stmt.where(JbkPurchaseOrder.style_no == style_no)
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(
            JbkPurchaseOrder.delivery_date.asc().nullslast(),
            JbkPurchaseOrder.id.asc(),  # 同交期的稳定次序，翻页不重不漏
        )
        .offset((page - 1) * page_size).limit(page_size)
    ).scalars().all()

    today = datetime.now(timezone.utc).date()
    perm = permanent_map(db, [po.style_no for po in rows])
    # 用户 2026-11-17：只要每个款首单的入库日期，补单不重复算。
    # 首单按该款订单里下单日期最早的那张定，同单号多颜色算同一单。
    first_no = _first_order_no(db, [po.style_no for po in rows])
    inbound = _inbound_map(db, [po for po in rows if first_no.get(po.style_no) == po.po_no])
    items = []
    for po in rows:
        is_first = first_no.get(po.style_no) == po.po_no
        inbound_info = inbound.get(po.source_id, {}) if is_first else {}
        remain = (po.delivery_date - today).days if po.delivery_date else None
        items.append(
            {
                "po_no": po.po_no,
                "style_no": po.style_no,
                "sku": _sku_of(po),
                "supplier": po.supplier,
                "order_date": po.order_date,
                "delivery_date": po.delivery_date,
                "remain_days": remain,
                "qty": po.qty,
                # 只有首单带入库信息，补单留空，避免同一个入库被算好几次
                "is_first_order": is_first,
                "inbound_date": inbound_info.get("date"),
                "inbound_qty": inbound_info.get("qty"),
                "inbound_source": inbound_info.get("source"),
                "status": None if style_no else po.status,
                "identity_status": po.status,
                "brand": po.brand,
                "product_identity_id": po.product_identity_id,
                "source_record_id": po.source_record_id,
                "source_detail_ids": po.source_detail_ids,
                "permanent_style_id": perm.get(po.style_no),
            }
        )
    return items, total


def _first_order_no(db: Session, style_nos: list[str]) -> dict[str, str]:
    """每款的首单单号：下单日期最早的那张，同天取单号小的。"""
    nos = sorted({s for s in style_nos if s})
    if not nos:
        return {}
    rows = db.execute(
        select(JbkPurchaseOrder.style_no, JbkPurchaseOrder.po_no)
        .where(JbkPurchaseOrder.style_no.in_(nos))
        .where(JbkPurchaseOrder.order_date.is_not(None))
        .order_by(JbkPurchaseOrder.style_no, JbkPurchaseOrder.order_date, JbkPurchaseOrder.po_no)
    ).all()
    out: dict[str, str] = {}
    for style_no, po_no in rows:
        out.setdefault(style_no, po_no)
    return out


INBOUND_WINDOW_DAYS = 90


def _inbound_map(db: Session, rows: list[JbkPurchaseOrder]) -> dict[str, dict]:
    """每张采购单的实际入库日期和数量。

    聚水潭的入库历史里没有 JHDD 单号（它记的是自己的纯数字单号），
    所以**没法按单号精确关联**，只能按 SKU（style_color_code）+ 时间窗口推算：
    取这单下单之后 90 天内、同 SKU 的最早一次入库。

    局限说清楚：同一 SKU 多次采购时，后面的单会看到前面单的货。
    所以这个值是「这批货什么时候开始到的」参考，不是逐单精确台账。
    """
    if not rows:
        return {}
    payload: dict[str, tuple[str, datetime.date]] = {}
    for po in rows:
        sku = _sku_of(po)
        if not sku or not po.order_date:
            continue
        payload[po.source_id] = (sku, po.order_date)
    if not payload:
        return {}

    skus = sorted({sku for sku, _ in payload.values()})
    since = min(d for _, d in payload.values())
    found = db.execute(
        text(
            """
            select style_color_code, inbound_date, sum(quantity)
            from public.jst_purchase_inbound_history
            where style_color_code = any(:skus) and inbound_date >= :since
            group by style_color_code, inbound_date
            order by style_color_code, inbound_date
            """
        ),
        {"skus": skus, "since": since},
    ).fetchall()

    by_sku: dict[str, list[tuple[datetime.date, Decimal]]] = {}
    for sku, day, qty in found:
        by_sku.setdefault(sku, []).append((day, qty))

    out: dict[str, dict] = {}
    for source_id, (sku, order_date) in payload.items():
        window = [
            (day, qty)
            for day, qty in by_sku.get(sku, [])
            if order_date <= day <= order_date + timedelta(days=INBOUND_WINDOW_DAYS)
        ]
        if not window:
            out[source_id] = {"date": None, "qty": None, "source": None}
            continue
        first_day = window[0][0]
        total = sum((q for _, q in window), Decimal(0))
        out[source_id] = {
            "date": first_day,
            "qty": total,
            "source": "sku_window" if len(window) > 1 else "sku_exact",
        }
    return out


def list_arrival_diffs(db: Session, po_no: str) -> list[JbkArrivalDiff]:
    return list(
        db.execute(select(JbkArrivalDiff).where(JbkArrivalDiff.po_no == po_no)).scalars().all()
    )


# ---------- 买手资料包 ----------

ASSET_URL = "/api/jinbankuai/buyer-assets/{sha256}"


def _link_map(db: Session, keys: list[str]) -> dict[str, str]:
    if not keys:
        return {}
    rows = db.execute(
        select(JbkBuyerStyleLink.source_key, JbkBuyerStyleLink.permanent_style_id).where(
            JbkBuyerStyleLink.source_key.in_(keys)
        )
    ).all()
    return {r.source_key: r.permanent_style_id for r in rows}


def _decision_map(db: Session, keys: list[str]) -> dict[str, dict]:
    if not keys:
        return {}
    rows = db.execute(
        select(JbkPickingDecision)
        .where(JbkPickingDecision.source_key.in_(keys))
        .distinct(JbkPickingDecision.source_key)
        .order_by(JbkPickingDecision.source_key, JbkPickingDecision.source_revision.desc())
    ).scalars().all()
    return {r.source_key: _decision_dict(r) for r in rows}


def _cover_map(db: Session, keys: list[str]) -> dict[str, dict]:
    """列表封面：每个来源当前版本的第一张图 + 当前图数量。

    列表页只靠这个渲染缩略图，不用逐行读详情。
    """
    if not keys:
        return {}
    rows = db.execute(
        select(JbkBuyerMedia.source_key, JbkBuyerMedia.sha256)
        .where(JbkBuyerMedia.source_key.in_(keys), JbkBuyerMedia.is_current.is_(True))
        .order_by(JbkBuyerMedia.source_key, JbkBuyerMedia.id)
    ).all()
    out: dict[str, dict] = {}
    for r in rows:
        item = out.get(r.source_key)
        if item is None:
            out[r.source_key] = {
                "sha256": r.sha256,
                "url": ASSET_URL.format(sha256=r.sha256),
                "current_media_count": 1,
            }
        else:
            item["current_media_count"] += 1
    return out


def list_buyer_sources(
    db: Session,
    *,
    include_operations: bool = False,
    status: str | None = None,
    active: bool | None = None,
    selection_status: str = "all",
    page: int = 1,
    page_size: int = 20,
) -> tuple[list[dict], int]:
    """买手来源列表。

    selection_status（用户 2026-11-12）：
      all       不按选款结论限制（默认）
      selected  该来源有持久化的 decision=accept 记录
      pending   没有这条记录

    以 source_key 对应的持久化同意记录为准，不看永久身份号在不在、有没有建档、
    资料 status。用 EXISTS 而不是 join，避免一条来源出现多行把 total 撑大。
    """
    stmt = select(JbkBuyerSource)
    if status:
        stmt = stmt.where(JbkBuyerSource.status == status)
    if active is not None:
        stmt = stmt.where(JbkBuyerSource.active.is_(active))
    if selection_status in ("selected", "pending"):
        accepted = select(JbkPickingDecision.id).where(
            JbkPickingDecision.source_key == JbkBuyerSource.source_key,
            JbkPickingDecision.decision == "accept",
        )
        stmt = stmt.where(
            accepted.exists() if selection_status == "selected" else ~accepted.exists()
        )
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(JbkBuyerSource.imported_at.desc(), JbkBuyerSource.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).scalars().all()
    links = _link_map(db, [s.source_key for s in rows])
    decisions = _decision_map(db, [s.source_key for s in rows])
    covers = _cover_map(db, [s.source_key for s in rows])
    factories = buyer_submission.source_suppliers(db, [s.source_key for s in rows])
    marks = _operations_summary_map(db, rows) if include_operations else {}
    items = [
        {
            "source_key": s.source_key,
            "source_record_uuid": s.source_record_uuid,
            "source_revision": s.source_revision,
            "status": s.status,
            "active": s.active,
            "requires_review": s.requires_review,
            "buyer_label": s.buyer_label,
            "supplier": factories.get(s.source_key),
            "remark": s.remark,
            "business_time_ms": s.business_time_ms,
            "media_count": s.media_count,
            "permanent_style_id": links.get(s.source_key),
            "decision": decisions.get(s.source_key),
            "cover_media": covers.get(s.source_key),
            "operations_marks": marks.get((s.source_key, s.source_revision), []) if include_operations else None,
        }
        for s in rows
    ]
    return items, total


def list_archive_candidates(
    db: Session, *, page: int = 1, page_size: int = 20
) -> tuple[list[dict], int]:
    """已同意选款、可以建档的来源。

    只含 active 且结论是 accept 的来源，一条来源一行。
    同一永久身份号的不同来源也各占一行，不合并——建档是逐条办的。
    """
    accepted = (
        select(JbkPickingDecision.source_key)
        .where(JbkPickingDecision.decision == "accept")
        .subquery()
    )
    stmt = select(JbkBuyerSource).where(
        JbkBuyerSource.active.is_(True),
        JbkBuyerSource.source_key.in_(select(accepted.c.source_key)),
    )
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(JbkBuyerSource.imported_at.desc(), JbkBuyerSource.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).scalars().all()

    keys = [s.source_key for s in rows]
    links = _link_map(db, keys)
    decisions = _decision_map(db, keys)
    covers = _cover_map(db, keys)
    factories = buyer_submission.source_suppliers(db, keys)
    # link 表里存的款号（_link_map 只回身份号）
    style_of_link = {
        r.source_key: r.style_no
        for r in db.execute(
            select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key.in_(keys))
        ).scalars().all()
    } if keys else {}
    # 来源绑的款号是不是真的建过档：有款号且款表里有这条
    # 注意用的是 style_of_link（款号），不是 links（身份号）
    style_nos = [v for v in style_of_link.values() if v]
    archived = set(
        db.execute(
            select(JbkStyle.style_no).where(JbkStyle.style_no.in_(style_nos))
        ).scalars().all()
    ) if style_nos else set()
    # v2按真实建档事实，不能把提前导入的材质当建档完成，也不能漏掉资料尚空的正式档案。
    bound = set(db.scalars(select(JbkStyle.style_no).outerjoin(
        JbkWorkflowNode, and_(JbkWorkflowNode.style_id == JbkStyle.id, JbkWorkflowNode.node == "建档"),
    ).where(JbkStyle.style_no.in_(style_nos), or_(
        and_(JbkStyle.workflow_version == 2, JbkWorkflowNode.status == "passed"),
        and_(JbkStyle.workflow_version != 2, JbkStyle.material.isnot(None)),
    )))) if style_nos else set()

    items = []
    for s in rows:
        decision = decisions.get(s.source_key)
        link_style = style_of_link.get(s.source_key)
        stale = False
        if decision:
            # 同意的版本或身份跟当前来源对不上，就要重新核对
            stale = (
                decision.get("source_revision") != s.source_revision
                or decision.get("permanent_style_id") != links.get(s.source_key)
            )
        items.append({
            "source_key": s.source_key,
            "source_record_uuid": s.source_record_uuid,
            "source_revision": s.source_revision,
            "status": s.status,
            "active": s.active,
            "requires_review": s.requires_review,
            "buyer_label": s.buyer_label,
            "supplier": factories.get(s.source_key),
            "remark": s.remark,
            "business_time_ms": s.business_time_ms,
            "media_count": s.media_count,
            "permanent_style_id": links.get(s.source_key),
            "decision": decision,
            "cover_media": covers.get(s.source_key),
            "style_no": link_style,
            "has_style_record": bool(link_style and link_style in archived),
            "archive_done": bool(link_style and link_style in bound),
            "needs_recheck": stale,
        })
    return items, total


def build_archive_prefill(db: Session, *, source_key: str) -> dict | None:
    """从候选一键建档：把这个来源建档时要填的东西一次给全（用户 2026-11-17）。

    包括身份号、来源版本、图片、商品档案带出的资料、已有款资料。
    前端拿着这些直接渲染表单，保存时原样回传给 save_archive。
    """
    from jinbankuai.storage import product_archive

    source = db.execute(
        select(JbkBuyerSource).where(JbkBuyerSource.source_key == source_key)
    ).scalar_one_or_none()
    if source is None:
        return None

    link = db.execute(
        select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source_key)
    ).scalar_one_or_none()
    style_no = link.style_no if link else None
    permanent_style_id = link.permanent_style_id if link else None

    media = [
        {
            "sha256": m.sha256,
            "url": ASSET_URL.format(sha256=m.sha256),
            "mime_type": m.mime_type,
            "is_current": bool(m.is_current),
        }
        for m in db.execute(
            select(JbkBuyerMedia)
            .where(JbkBuyerMedia.source_key == source_key, JbkBuyerMedia.is_current.is_(True))
            .order_by(JbkBuyerMedia.id)
        ).scalars()
    ]

    style = None
    if style_no:
        row = db.execute(select(JbkStyle).where(JbkStyle.style_no == style_no)).scalar_one_or_none()
        if row is not None:
            style = {
                "style_no": row.style_no,
                "factory_no": row.factory_no,
                "material": row.material,
                "cost": row.cost,
                "factory": row.factory,
                "brand_code": row.brand_code,
                "current_node": row.current_node,
                "flow_status": row.flow_status,
            }

    # 商品档案只能按款号查；手动提报还没款号时这里就是空的，不用猜
    archive = product_archive.lookup(style_no, db=db) if style_no else None

    return {
        "source_key": source.source_key,
        "source_record_uuid": source.source_record_uuid,
        "source_revision": source.source_revision,
        "status": source.status,
        "active": source.active,
        "buyer_label": source.buyer_label,
        "supplier": buyer_submission.source_suppliers(db, [source.source_key]).get(source.source_key),
        "buyer_text": source.buyer_text,
        "remark": source.remark,
        "permanent_style_id": permanent_style_id,
        "style_no": style_no,
        "media": media,
        "existing_style": style,
        "product_archive": archive,
        # 保存时原样回传，不用前端自己拼
        "submit": {
            "style_no": style_no,
            "permanent_style_id": permanent_style_id,
            "source_record_uuid": source.source_record_uuid,
            "expected_revision": source.source_revision,
        },
    }


def get_buyer_source(
    db: Session, source_record_uuid: str, *, include_operations: bool = False, actor_open_id: str | None = None,
) -> dict | None:
    source = db.execute(
        select(JbkBuyerSource).where(JbkBuyerSource.source_record_uuid == source_record_uuid)
    ).scalar_one_or_none()
    if source is None:
        return None
    media = db.execute(
        select(JbkBuyerMedia)
        .where(JbkBuyerMedia.source_key == source.source_key)
        .order_by(JbkBuyerMedia.is_current.desc(), JbkBuyerMedia.id.asc())
    ).scalars().all()
    link = db.execute(
        select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source.source_key)
    ).scalar_one_or_none()
    operations = own_cancelled_at = own_platform = options = None
    if include_operations:
        operations, own_cancelled_at, own_platform = _operations_marks(db, source, actor_open_id)
        if actor_open_id and not own_platform:
            options = platform_options(get_settings().jinbankuai_picking_platform_departments)
    return {
        "source_key": source.source_key,
        "source_record_uuid": source.source_record_uuid,
        "source_revision": source.source_revision,
        "status": source.status,
        "active": source.active,
        "requires_review": source.requires_review,
        "buyer_label": source.buyer_label,
        "supplier": buyer_submission.source_suppliers(db, [source.source_key]).get(source.source_key),
        "buyer_text": source.buyer_text,
        "remark": source.remark,
        "business_time_ms": source.business_time_ms,
        "media_count": source.media_count,
        "permanent_style_id": link.permanent_style_id if link else None,
        "decision": get_picking_decision(db, source.source_key),
        "operations_marks": operations,
        "own_mark_cancelled_at": own_cancelled_at,
        "own_platform": own_platform,
        "platform_options": options,
        "media": [
            {
                "sha256": m.sha256,
                "image_key": m.image_key,
                "mime_type": m.mime_type,
                "byte_size": m.byte_size,
                "url": ASSET_URL.format(sha256=m.sha256),
                "is_current": m.is_current,
            }
            for m in media
        ],
    }


def confirm_buyer_source(
    db: Session,
    source_record_uuid: str,
    *,
    style_no: str | None = None,
    permanent_style_id: str | None = None,
    expected_revision: int | None = None,
    confirmed_by: str | None = None,
) -> dict:
    """确认来源 -> 永久 UUID。

    返回 {"reason": 错误码} 表示拒绝；成功返回 created / permanent_style_id。
    并发重复确认由 source_key 唯一约束兜底，撞约束后重查返回已有映射。
    """
    source = db.execute(
        select(JbkBuyerSource)
        .where(JbkBuyerSource.source_record_uuid == source_record_uuid)
        .with_for_update()
    ).scalar_one_or_none()
    if source is None:
        return {"reason": "not_found"}
    # manual_pending 是买手手动提报提交后的状态（用户 2026-11-13），
    # 它和自动采集的两种待审状态走同一套同意流程，否则手动来源永远流不到建档
    if not source.active or source.status not in PICKING_SOURCE_STATUSES:
        return {"reason": "invalid_status"}
    if expected_revision is not None and expected_revision != source.source_revision:
        return {"reason": "revision_mismatch"}
    if permanent_style_id is not None:
        try:
            uuid.UUID(str(permanent_style_id))
        except ValueError:
            return {"reason": "bad_uuid"}

    link = db.execute(
        select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source.source_key)
    ).scalar_one_or_none()
    if link is not None:
        return {
            "source_key": source.source_key,
            "permanent_style_id": link.permanent_style_id,
            "style_no": link.style_no,
            "created": False,
        }

    pid = permanent_style_id or str(uuid4())
    db.add(
        JbkBuyerStyleLink(
            source_key=source.source_key,
            permanent_style_id=pid,
            style_no=style_no,
            confirmed_by=confirmed_by,
            assignment_mode="manual",
        )
    )
    try:
        db.commit()
    except IntegrityError:
        # 并发下另一个请求先写入，回读已有映射
        db.rollback()
        again = db.execute(
            select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source.source_key)
        ).scalar_one_or_none()
        if again is None:
            raise
        return {
            "source_key": again.source_key,
            "permanent_style_id": again.permanent_style_id,
            "style_no": again.style_no,
            "created": False,
        }
    return {
        "source_key": source.source_key,
        "permanent_style_id": pid,
        "style_no": style_no,
        "created": True,
    }


def list_buyer_links(db: Session, permanent_style_id: str) -> list[dict]:
    rows = db.execute(
        select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.permanent_style_id == permanent_style_id)
    ).scalars().all()
    return [
        {
            "source_key": r.source_key,
            "permanent_style_id": r.permanent_style_id,
            "style_no": r.style_no,
            "confirmed_by": r.confirmed_by,
        }
        for r in rows
    ]


def _decision_dict(row: JbkPickingDecision | None) -> dict | None:
    if row is None:
        return None
    return {
        "decision": row.decision,
        "source_revision": row.source_revision,
        "permanent_style_id": row.permanent_style_id,
        "style_no": row.style_no,
        "decided_at": row.decided_at,
        "remark": row.remark,
        "actor": {
            "type": row.actor_type,
            "open_id": row.actor_open_id,
            "name": row.actor_name,
        },
    }


def get_picking_decision(db: Session, source_key: str) -> dict | None:
    row = db.scalar(
        select(JbkPickingDecision).where(JbkPickingDecision.source_key == source_key)
        .order_by(JbkPickingDecision.source_revision.desc()).limit(1)
    )
    return _decision_dict(row)


def _picking_decision_for_revision(db: Session, source: JbkBuyerSource) -> JbkPickingDecision | None:
    return db.scalar(select(JbkPickingDecision).where(
        JbkPickingDecision.source_key == source.source_key,
        JbkPickingDecision.source_revision == source.source_revision,
    ))


def _mark_platforms(db: Session, open_ids: set[str]) -> dict[str, str | None]:
    if not open_ids:
        return {}
    overrides = get_settings().jinbankuai_picking_platform_departments
    rows = db.execute(select(JbkPerson.open_id, JbkPerson.primary_department_id, JbkDepartment.name).outerjoin(
        JbkDepartment, JbkDepartment.open_department_id == JbkPerson.primary_department_id,
    ).where(JbkPerson.status == 1, JbkPerson.open_id.in_(open_ids)))
    return {actor: picking_platform(department, dept_id, overrides) for actor, dept_id, department in rows}


def _mark_rows(*columns):
    # 旧标记无状态行仍有效。旧程序改写了标记后，过期状态不能隐藏或错误归属新标记。
    mark, state = JbkPickingOperationsMark, JbkPickingMarkState
    return select(*columns).select_from(mark).outerjoin(state, and_(
        mark.source_key == state.source_key, mark.source_revision == state.source_revision,
        mark.actor_open_id == state.actor_open_id, mark.confirmed_at == state.confirmed_at,
    ))


def _operations_summary_map(db: Session, sources: list[JbkBuyerSource]) -> dict[tuple[str, int], list[dict]]:
    """一次读取当前页各来源当前版的有效标记。卡片不返回飞书 ID、备注或撤销明细。"""
    if not sources:
        return {}
    mark, state = JbkPickingOperationsMark, JbkPickingMarkState
    rows = db.execute(_mark_rows(
        mark.source_key, mark.source_revision, mark.actor_open_id, mark.actor_name, mark.kind, state.platform,
    ).where(
        tuple_(mark.source_key, mark.source_revision).in_([(s.source_key, s.source_revision) for s in sources]),
        state.cancelled_at.is_(None),
    ).order_by(mark.confirmed_at, mark.actor_open_id)).all()
    fallback = _mark_platforms(db, {m.actor_open_id for m in rows if not m.platform})
    result: dict[tuple[str, int], list[dict]] = {}
    for row in rows:
        result.setdefault((row.source_key, row.source_revision), []).append({
            "actor_name": row.actor_name, "kind": row.kind, "platform": row.platform or fallback.get(row.actor_open_id),
        })
    return result


def _operations_mark_dict(mark: JbkPickingOperationsMark, platform: str | None) -> dict:
    return {
        "kind": mark.kind,
        "platform": platform,
        "remark": mark.remark,
        "actor_open_id": mark.actor_open_id,
        "actor_name": mark.actor_name,
        "confirmed_at": mark.confirmed_at,
    }


def _operations_marks(
    db: Session, source: JbkBuyerSource, actor_open_id: str | None,
) -> tuple[list[dict], datetime | None, str | None]:
    mark, state = JbkPickingOperationsMark, JbkPickingMarkState
    rows = db.execute(_mark_rows(mark, state.platform, state.cancelled_at).where(
        mark.source_key == source.source_key,
        mark.source_revision == source.source_revision,
        or_(state.cancelled_at.is_(None), mark.actor_open_id == actor_open_id),
    ).order_by(mark.confirmed_at, mark.actor_open_id)).all()
    actors = {m.actor_open_id for m, platform, cancelled_at in rows if not platform and not cancelled_at}
    if actor_open_id:
        actors.add(actor_open_id)
    fallback = _mark_platforms(db, actors)
    active = [_operations_mark_dict(m, platform or fallback.get(m.actor_open_id))
              for m, platform, cancelled_at in rows if cancelled_at is None]
    own_cancelled_at = next((at for m, _, at in rows if m.actor_open_id == actor_open_id), None)
    return active, own_cancelled_at, fallback.get(actor_open_id)


def _cancelled_receipt(source: JbkBuyerSource, state: JbkPickingMarkState) -> dict:
    return {
        "cancelled": True, "source_record_uuid": source.source_record_uuid,
        "source_revision": source.source_revision, "cancelled_at": state.cancelled_at,
    }


def save_picking_operations_mark(
    db: Session,
    source_record_uuid: str,
    *,
    expected_revision: int,
    expected_confirmed_at: datetime | None,
    actor_open_id: str,
    actor_name: str,
    kind: str | None = None,
    remark: str | None = None,
    platform: str | None = None,
    expected_actor_open_id: str | None = None,
    expected_cancelled_at: datetime | None = None,
    cancel: bool = False,
) -> dict:
    # 前端传入的账号只用于核对会话。始终由会话与当前来源版本定位本人的行。
    if (cancel or expected_actor_open_id is not None) and expected_actor_open_id != actor_open_id:
        return {"reason": "actor_changed"}
    source = db.scalar(select(JbkBuyerSource).where(
        JbkBuyerSource.source_record_uuid == source_record_uuid,
    ).with_for_update())
    if source is None:
        return {"reason": "not_found"}
    if source.source_revision != expected_revision:
        return {"reason": "revision_mismatch"}
    if not source.active or source.status not in PICKING_SOURCE_STATUSES:
        return {"reason": "invalid_status"}

    remark = (remark or "").strip() or None
    key = source.source_key, source.source_revision, actor_open_id
    mark = db.get(JbkPickingOperationsMark, key)
    state = db.get(JbkPickingMarkState, key)
    matches = state is not None and mark is not None and state.confirmed_at == mark.confirmed_at
    cancelled_at = state.cancelled_at if matches else None
    saved_platform = state.platform if matches else None
    if cancel:
        if mark is None or expected_confirmed_at is None or mark.confirmed_at != expected_confirmed_at:
            return {"reason": "mark_changed"}
        if cancelled_at is not None:
            return _cancelled_receipt(source, state)
        platform = saved_platform or _mark_platforms(db, {actor_open_id}).get(actor_open_id)
    else:
        if kind not in ("demand", "exclusive"):
            raise ValueError("缺少运营标记类型")
        assigned = _mark_platforms(db, {actor_open_id}).get(actor_open_id)
        if (assigned and platform and platform != assigned) or (
            not assigned and platform and platform not in platform_options(get_settings().jinbankuai_picking_platform_departments)
        ):
            return {"reason": "platform_changed"}
        platform = assigned or platform or (saved_platform if not cancelled_at else None)
        # 旧客户端未提交操作者核对字段。新版无法从主部门确认时，要求本人明确选择。
        if expected_actor_open_id and not platform:
            return {"reason": "platform_changed"}
        if (mark is not None and cancelled_at is None and mark.kind == kind and mark.remark == remark
                and platform == (saved_platform or assigned)):
            return {"mark": _operations_mark_dict(mark, platform)}
        # 取消后保留原确认时间供重复取消核对。只有看过这次取消才能重新选择，防止迟到的 PUT 复活旧标记。
        active_at = mark.confirmed_at if mark and cancelled_at is None else None
        if expected_confirmed_at != active_at or expected_cancelled_at != cancelled_at:
            return {"reason": "mark_changed"}
    if _picking_decision_for_revision(db, source) is not None:
        return {"reason": "already_decided"}

    now = datetime.now(timezone.utc)
    if mark is not None:
        now = max(now, (cancelled_at or mark.confirmed_at) + timedelta(microseconds=1))
    else:
        mark = JbkPickingOperationsMark(
            source_key=source.source_key, source_revision=source.source_revision, actor_open_id=actor_open_id,
        )
        db.add(mark)
    if state is None:
        state = JbkPickingMarkState(
            source_key=source.source_key, source_revision=source.source_revision, actor_open_id=actor_open_id,
        )
        db.add(state)
    if not cancel:
        mark.kind, mark.remark, mark.actor_name = kind, remark, actor_name[:64]
        mark.confirmed_at = now
    state.platform, state.confirmed_at, state.cancelled_at = platform, mark.confirmed_at, now if cancel else None
    result = _cancelled_receipt(source, state) if cancel else {"mark": _operations_mark_dict(mark, platform)}
    link = db.scalar(select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source.source_key))
    db.add(JbkOperationLog(
        operator_open_id=actor_open_id, operator_name=actor_name[:64], method="POST" if cancel else "PUT",
        path=f"/api/jinbankuai/buyer-sources/{source_record_uuid}/operations-mark" + ("/cancel" if cancel else ""),
        action="picking.operations_cancelled" if cancel else "picking.operations_applied",
        target=source_record_uuid, status_code=200, created_at=now,
        detail={"audit_permanent_style_id": link.permanent_style_id if link else None,
                "source_revision": source.source_revision, "kind": mark.kind, "platform": platform,
                "confirmed_at": mark.confirmed_at.isoformat()},
    ))
    db.commit()
    return result


def _picking_replay(db: Session, source_key: str, decision: JbkPickingDecision) -> dict:
    return {
        "source_key": source_key,
        "created": False,
        "node_result": {
            "node": "判断要不要",
            "status": self_node_status(db, decision.style_no),
            "step": "选中",
        },
        "decision": _decision_dict(decision),
    }


def decide_picking(
    db: Session,
    source_record_uuid: str,
    *,
    decision: str = "accept",
    expected_revision: int | None = None,
    expected_permanent_style_id: str | None = None,
    request_id: str,
    remark: str | None = None,
    actor_type: str = "anonymous",
    actor_open_id: str | None = None,
    actor_name: str | None = None,
) -> dict:
    """同一事务保存指定版本的结论、请求记录和流程结果。"""
    if decision != "accept":
        return {"reason": "bad_decision"}

    db.execute(select(func.pg_advisory_xact_lock(
        func.hashtextextended(f"{SCHEMA}:picking-request:{request_id}", 0),
    )))
    source = db.execute(
        select(JbkBuyerSource)
        .where(JbkBuyerSource.source_record_uuid == source_record_uuid)
        .with_for_update()
    ).scalar_one_or_none()
    if source is None:
        return {"reason": "not_found"}

    prior = db.scalar(select(JbkPickingRequest).where(JbkPickingRequest.request_id == request_id))
    recorded = (
        db.get(JbkPickingDecision, prior.decision_id) if prior.decision_id is not None else None
    ) if prior is not None else db.scalar(
        select(JbkPickingDecision).where(JbkPickingDecision.request_id == request_id)
    )
    if prior is not None or recorded is not None:
        if recorded is None or recorded.source_key != source.source_key:
            return {"reason": "request_conflict"}
        if expected_revision is not None and expected_revision != recorded.source_revision:
            return {"reason": "request_conflict"}
        if expected_permanent_style_id and expected_permanent_style_id != recorded.permanent_style_id:
            return {"reason": "request_conflict"}
        return _picking_replay(db, source.source_key, recorded)

    if not source.active or source.status not in PICKING_SOURCE_STATUSES:
        return {"reason": "invalid_status"}
    if expected_revision is not None and expected_revision != source.source_revision:
        return {"reason": "revision_mismatch"}

    current_media = db.execute(
        select(func.count())
        .select_from(JbkBuyerMedia)
        .where(JbkBuyerMedia.source_key == source.source_key, JbkBuyerMedia.is_current.is_(True))
    ).scalar_one()
    if not current_media:
        return {"reason": "no_current_media"}

    link = db.execute(
        select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source.source_key)
    ).scalar_one_or_none()
    if link is None:
        return {"reason": "no_identity"}
    if expected_permanent_style_id and expected_permanent_style_id != link.permanent_style_id:
        return {"reason": "identity_mismatch"}

    existing = _picking_decision_for_revision(db, source)
    if existing is not None:
        if existing.permanent_style_id != link.permanent_style_id:
            return {"reason": "identity_mismatch"}
        _record_request(db, request_id, source.source_key, existing, reused=True)
        db.commit()
        return _picking_replay(db, source.source_key, existing)

    now = datetime.now(timezone.utc)
    db.execute(select(func.pg_advisory_xact_lock(
        func.hashtextextended(f"{SCHEMA}:picking-style:{link.permanent_style_id}", 0),
    )))
    style = _style_of_link(db, link)
    if style is None:
        style = _ensure_style_for_link(db, link, operator_name=actor_name)
    db.refresh(style, with_for_update=True)
    if style.permanent_style_id and style.permanent_style_id != link.permanent_style_id:
        return {"reason": "identity_mismatch"}
    row = JbkPickingDecision(
        source_key=source.source_key,
        source_record_uuid=source.source_record_uuid,
        permanent_style_id=link.permanent_style_id,
        style_no=style.style_no,
        decision=decision,
        source_revision=source.source_revision,
        request_id=request_id,
        actor_type=actor_type,
        actor_open_id=actor_open_id,
        actor_name=actor_name,
        decided_at=now,
        remark=(remark or "").strip() or None,
    )
    db.add(row)
    before_node = style.current_node
    supplier = buyer_submission.source_suppliers(db, [source.source_key]).get(source.source_key)
    if source.source_key == f"manual:{source.source_record_uuid}" and source.buyer_label and not style.buyer:
        style.buyer = source.buyer_label[:64]
    if supplier and not style.factory:
        style.factory = supplier["name"][:128]
    node_result = _apply_picking_pass(
        db, style, actor_name, "待选款同意：商品组选款通过", done_at=row.decided_at
    )
    db.add(JbkOperationLog(
        operator_open_id=actor_open_id, operator_name=actor_name, method="POST",
        path=f"/api/jinbankuai/buyer-sources/{source_record_uuid}/decide",
        action="picking.applied", target=source_record_uuid, status_code=200, created_at=now,
        detail={
            "audit_style_id": style.id, "audit_permanent_style_id": link.permanent_style_id,
            "decision_request_id": request_id, "from_node": before_node, "to_node": style.current_node,
        },
    ))

    db.flush()
    _record_request(db, request_id, source.source_key, row, reused=False)
    db.commit()

    return {
        "reason": None,
        "source_key": source.source_key,
        "created": True,
        "node_result": node_result,
        "decision": _decision_dict(row),
    }


def _record_request(
    db: Session, request_id: str | None, source_key: str, decision: JbkPickingDecision, *, reused: bool
) -> None:
    if not request_id:
        return
    db.add(
        JbkPickingRequest(
            request_id=request_id,
            source_key=source_key,
            decision_id=decision.id,
            reused=reused,
        )
    )


def get_picking_request(db: Session, request_id: str) -> dict | None:
    """回读已提交的请求登记；缺记录不能排除在途事务，缺结论返回 unknown 待核实。"""
    req = db.execute(
        select(JbkPickingRequest).where(JbkPickingRequest.request_id == request_id)
    ).scalar_one_or_none()
    if req is None:
        return None
    decision = db.get(JbkPickingDecision, req.decision_id) if req.decision_id is not None else None
    return {
        "request_id": req.request_id,
        "source_key": req.source_key,
        "reused": req.reused,
        "accepted_at": req.created_at,
        "status": "done" if decision is not None else "unknown",
        "decision": _decision_dict(decision),
    }


def _apply_picking_pass(
    db: Session,
    style: JbkStyle,
    operator_name: str | None,
    remark: str,
    done_at: datetime | None = None,
) -> dict:
    """把「商品组选款通过」写进款：动作完成 + 必要时推进到审版。

    done_at 传原选款结论的完成时间。先同意、后建档绑款号时，动作时间仍是
    当初同意的那一刻，不变成绑定时刻；主节点推进时间另记 now。
    """
    now = datetime.now(timezone.utc)
    step = db.execute(
        select(JbkStyleStep).where(
            JbkStyleStep.style_no == style.style_no,
            JbkStyleStep.node == "判断要不要",
            JbkStyleStep.step == "选中",
        )
    ).scalar_one_or_none()
    if (step is not None and step.status == "已完成" and style.workflow_version == 2
            and meeting_workflow.node(db, style.id, "资料收集") is not None
            and meeting_workflow.node(db, style.id, "三方审版") is not None):
        return {"node": "判断要不要", "status": "done", "step": "选中"}
    if step is None:
        step = JbkStyleStep(style_no=style.style_no, node="判断要不要", step="选中")
        db.add(step)
    step.status = "已完成"
    # 有原结论时间就用它；否则保留已有时间；都没有才落 now
    step.done_at = done_at or step.done_at or now
    step.operator = operator_name
    step.remark = remark

    if style.workflow_version == 2 or style.current_node in (None, "买手收板", "判断要不要"):
        from jinbankuai.storage.meeting_workflow import on_selection
        on_selection(db, style, when=done_at or now, operator=operator_name)
        return {"node": "判断要不要", "status": "done", "step": "选中"}
    # 历史已前行款不从旧节点位置合成新状态。
    return {"node": "判断要不要", "status": self_node_status(db, style.style_no), "step": "选中"}



def self_node_status(db: Session, style_no: str | None) -> str:
    """款「判断要不要」的权威状态：done / current / pending / recorded。"""
    if not style_no:
        return "recorded"
    style = db.execute(select(JbkStyle).where(JbkStyle.style_no == style_no)).scalar_one_or_none()
    if style is None:
        return "recorded"
    cur = normalize_node(style.current_node) if style.current_node else None
    step = db.execute(
        select(JbkStyleStep).where(
            JbkStyleStep.style_no == style_no,
            JbkStyleStep.node == "判断要不要",
            JbkStyleStep.step == "选中",
        )
    ).scalar_one_or_none()
    step_done = bool(step and step.status == "已完成")
    if cur and node_order(cur) > node_order("判断要不要") and step_done:
        return "done"
    if cur == "判断要不要":
        return "current"
    if step_done:
        return "done"
    return "pending"


PENDING_PREFIX = "PENDING-"


def is_pending_style_no(style_no: str | None) -> bool:
    """建档前占位款号。正式款号只在建档时产生（用户 2026-11-17）。"""
    return bool(style_no) and style_no.startswith(PENDING_PREFIX)


def pending_style_no(permanent_style_id: str) -> str:
    return PENDING_PREFIX + permanent_style_id.replace("-", "")[:12].upper()


def _ensure_style_for_link(
    db: Session,
    link: JbkBuyerStyleLink,
    *,
    operator_name: str | None,
    node: str = "判断要不要",
) -> JbkStyle:
    """拿到这条来源对应的款；没有就按永久身份建一条**建档前占位款**。

    选款同意时可能还没有正式货号。占位款号 PENDING-xxx 用于跟进待办和时间线，
    资料收集提交时补上正式货号，同一条记录继承全部历史。
    """
    if link.style_no:
        existing = db.execute(
            select(JbkStyle).where(JbkStyle.style_no == link.style_no)
        ).scalar_one_or_none()
        if existing is not None:
            return existing

    # 先看这个身份是不是已经建过占位款（并发或重复同意时复用，不建第二条）
    by_id = db.execute(
        select(JbkStyle).where(JbkStyle.permanent_style_id == link.permanent_style_id)
    ).scalar_one_or_none()
    if by_id is not None:
        link.style_no = by_id.style_no
        return by_id

    settings = get_settings()
    temp_no = pending_style_no(link.permanent_style_id)
    # 极端情况下占位号被占（同一个 UUID 前缀碰撞），加长到全量
    if db.execute(select(JbkStyle).where(JbkStyle.style_no == temp_no)).scalar_one_or_none():
        temp_no = PENDING_PREFIX + link.permanent_style_id.replace("-", "").upper()

    style = JbkStyle(
        style_no=temp_no,
        brand_code=settings.brand_code,
        permanent_style_id=link.permanent_style_id,
        current_node=node,
        flow_status="进行中",
        node_enter_time=datetime.now(timezone.utc),
        owner=operator_name,
    )
    db.add(style)
    db.flush()
    link.style_no = temp_no
    return style


# 建档改号时要跟着改的关联表（这些表按款号挂流水，没有外键，只能手动同步）
STYLE_NO_FOLLOW_TABLES = (
    "jbk_node_log",
    "jbk_style_step",
    "jbk_task",
    "jbk_step_owner",
    "jbk_document",
    "jbk_picking_decision",
    "jbk_identity_claim",
    "jbk_archive_request",
    "jbk_style_binding",
    "jbk_arrival_diff",
)


def rename_style_no(db: Session, *, old_no: str, new_no: str, preserve_binding_history: bool = False) -> dict:
    """把占位款号改成正式款号，同一条款记录不变，历史全部继承。

    用户 2026-11-17：不能新建第二条进度，也不能丢掉建档前的审核和流转历史。
    这些表没有外键，所以逐张同步；只改这个款自己的流水。
    """
    moved = {}
    for name in STYLE_NO_FOLLOW_TABLES:
        if preserve_binding_history and name in ("jbk_identity_claim", "jbk_archive_request", "jbk_style_binding"):
            continue
        table = JbkStyle.metadata.tables[f"{SCHEMA}.{name}"]
        result = db.execute(table.update().where(table.c.style_no == old_no).values(style_no=new_no))
        if result.rowcount:
            moved[name] = result.rowcount
    return moved


def _style_of_link(db: Session, link: JbkBuyerStyleLink | None) -> JbkStyle | None:
    """只按已关联的正式款号找款，不猜。"""
    if link is None or not link.style_no:
        return None
    return db.execute(select(JbkStyle).where(JbkStyle.style_no == link.style_no)).scalar_one_or_none()


# ---------- 小环节负责人 ----------


def _person_map(db: Session, open_ids: set[str]) -> dict[str, dict]:
    if not open_ids:
        return {}
    rows = db.execute(select(JbkPerson).where(JbkPerson.open_id.in_(open_ids))).scalars().all()
    return {
        p.open_id: {
            "id": p.open_id,
            "id_type": "open_id",
            "name": p.name,
            "avatar_url": p.avatar_url,
        }
        for p in rows
    }


def _owner_rows(db: Session, *, scope: str, style_no: str | None = None) -> list[JbkStepOwner]:
    if scope == "style":
        return db.execute(
            select(JbkStepOwner).where(
                JbkStepOwner.scope == "style", JbkStepOwner.style_no == style_no
            )
        ).scalars().all()
    return db.execute(
        select(JbkStepOwner).where(JbkStepOwner.scope == "default")
    ).scalars().all()


def flow_definition(db: Session) -> dict:
    """完整流程定义：含独立支线，含没有任务记录的；每个节点的真实小环节。

    默认负责人只认配置表，没配就是空数组，不拿节点负责人顶。
    """
    from jinbankuai.storage.meeting_workflow import start_requirements
    defaults = _owner_rows(db, scope="default")
    by_code: dict[str, list[str]] = {}
    # 节点级负责人只用于飞书抄送，不作为步骤执行人。
    by_node: dict[str, list[str]] = {}
    for row in defaults:
        if row.step_code is None and row.node != SHIPMENT_QUALITY:
            by_node.setdefault(row.node, []).append(row.open_id)
        elif row.step_code is not None:
            by_code.setdefault(row.step_code, []).append(row.open_id)
    people = _person_map(db, {r.open_id for r in defaults})

    # 全局标准小时按节点名从配置表取，采购是 null（图上没给它时长），
    # 前端要能区分「没配置」和「真实 0」
    std_hours = {
        r.node_name: r.hours
        for r in db.execute(select(JbkNodeDays.node_name, JbkNodeDays.hours)).all()
    }
    completion_modes = {
        "建档": "product_archive_or_save", "拍摄": "photography_directory_or_evidence",
        "视觉制作": "completed_directory", "入库上架": "inventory_available",
        **dict.fromkeys(("三方审版", SHIPMENT_QUALITY), "manual_task_approval"),
        FITTING_SAMPLE: "feishu_sample_group_or_manual",
        PHOTO_SAMPLE: PHOTO_SAMPLE_SOURCE, BARCODE_PRINT: "purchase_edit_log",
        **dict.fromkeys(("资料收集", ORDER_APPROVAL, "采购", "定价", "登记QC"), "business_evidence"),
    }
    nodes = []
    for n in sorted(MAIN_NODES, key=lambda x: node_order(x.name)):
        stage = STAGE_BY_NO.get(n.stage)
        steps = [
            {
                "code": s.code,
                "name": s.name,
                "kind": s.kind,
                "node": n.name,
                # 同一 stage 的步骤并行，不同 stage 串行（用户 2026-11-17）
                "stage": s.stage,
                "has_default_owners": bool(by_code.get(s.code)),
                "owner_configurable": s.owner_configurable,
                "owners": [people.get(oid, {"id": oid, "id_type": "open_id", "name": None, "avatar_url": None})
                           for oid in by_code.get(s.code, [])],
            }
            for s in steps_of(n.name)
        ]
        nodes.append(
            {
                "node_no": n.no,
                "node_name": n.name,
                "stage": n.stage,
                "stage_name": stage.name if stage else None,
                "lane": n.lane,
                "branch_from": n.branch_from or None,
                "start_requirements": start_requirements(n.name),
                "join_to": n.join_to or None,
                "kind": n.kind,
                "workflow_version": 2,
                "completion_mode": completion_modes.get(n.name, "business_action"),
                "display_name": SHIPMENT_QUALITY_LABEL if n.name == SHIPMENT_QUALITY else None,
                "timer_basis": TIMER_BASES.get(n.name, "本环节真实启动") if std_hours.get(n.name) is not None else None,
                "warning_hours": None,
                "standard_hours": std_hours.get(n.name),
                "owner_from_node_no": NODE_BY_NAME[QC_REGISTRATION].no if n.name == SHIPMENT_QUALITY else None,
                # 节点级负责人只用于抄送，步骤执行人取步骤 owners。
                "has_node_owners": bool(by_node.get(n.name)),
                "node_owners": [
                    people.get(oid, {"id": oid, "id_type": "open_id", "name": None, "avatar_url": None})
                    for oid in by_node.get(n.name, [])
                ],
                # 这一步是不是「一步顶整个节点」：前端据此合并显示
                "merged_single_step": len(steps) <= 1,
                "steps": steps,
            }
        )
    return {"nodes": nodes, "step_count": sum(len(x["steps"]) for x in nodes)}


def _effective_step_owners(db: Session, style_no: str | None) -> dict[str, dict]:
    """小环节 -> {owners, source}。单款覆盖优先于默认。"""
    defaults = _owner_rows(db, scope="default")
    overrides = _owner_rows(db, scope="style", style_no=style_no) if style_no else []

    def group(rows: list[JbkStepOwner]) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        for r in rows:
            out.setdefault(r.step_code, []).append(r.open_id)
        return out

    default_map = group(defaults)
    override_map = group(overrides)
    people = _person_map(db, {r.open_id for r in defaults} | {r.open_id for r in overrides})

    result: dict[str, dict] = {}
    for code in STEP_BY_CODE:
        if code in override_map:
            ids, source = override_map[code], "override"
        elif code in default_map:
            ids, source = default_map[code], "default"
        else:
            ids, source = [], "none"
        result[code] = {
            "owners": [
                people.get(oid, {"id": oid, "id_type": "open_id", "name": None, "avatar_url": None})
                for oid in ids
            ],
            "source": source,
        }
    return result


def link_task_step(
    db: Session,
    *,
    task_id: int,
    step_code: str,
    operator: str | None = None,
    reason: str | None = None,
) -> dict:
    """人工把一条历史任务关联到它真正属于的小步骤（用户 2026-11-16 要求）。

    只用在这里：历史任务没有步骤记录、飞书那边也没有稳定字段可以恢复，
    与其按负责人或名字猜，不如让人核对后明确指定。

    规矩：
      - 已经有步骤关联的任务不许再改，避免覆盖真实关联
      - 步骤必须属于这个任务所在的节点，不许跨环节乱挂
      - 只补 task.step，不动原始状态、时间、负责人，也不推进流程
      - 写操作日志留审计，谁在什么时候把它挂到了哪一步
    """
    task = db.get(JbkTask, task_id)
    if task is None:
        return {"reason": "task_not_found", "task_id": task_id}

    node = normalize_node(task.node) or task.node
    if task.step:
        return {
            "reason": "already_linked",
            "task_id": task_id,
            "current_step": task.step,
        }

    step = STEP_BY_CODE.get(step_code)
    if step is None:
        return {"reason": "unknown_step", "step_code": step_code}
    if step.node != node:
        return {
            "reason": "step_node_mismatch",
            "step_code": step_code,
            "step_node": step.node,
            "task_node": node,
        }

    before = task.step
    task.step = step.name
    db.add(
        JbkOperationLog(
            operator_name=operator,
            method="POST",
            path=f"/tasks/{task_id}/step",
            action="link_task_step",
            target=f"task:{task_id}",
            status_code=200,
            detail={
                "style_no": task.style_no,
                "node": node,
                "before_step": before,
                "after_step": step.name,
                "step_code": step.code,
                "reason": reason,
                "source": "manual",
            },
        )
    )
    db.commit()

    return {
        "reason": None,
        "task_id": task_id,
        "style_no": task.style_no,
        "node": node,
        "step_code": step.code,
        "step_name": step.name,
        "linked_by": operator,
        "manual": True,
    }


def list_step_link_candidates(
    db: Session, *, node: str | None = None, assignee_open_id: str | None = None, limit: int = 200
) -> list[dict]:
    """还需要人工关联步骤的任务：多步骤节点、但任务自己没有 step。"""
    stmt = (
        select(JbkTask)
        .where(JbkTask.step.is_(None))
        .order_by(JbkTask.created_at_task.asc().nullslast(), JbkTask.id.asc())
    )
    if node:
        stmt = stmt.where(JbkTask.node == normalize_node(node))
    if assignee_open_id is not None:
        stmt = stmt.where(_stored_task_assignee_filter(assignee_open_id))
    out: list[dict] = []
    for task in db.execute(stmt.limit(limit * 4)).scalars():
        name = normalize_node(task.node) or task.node
        steps = steps_of(name)
        if len(steps) <= 1:
            # 单步骤/零步骤节点本来就没有可拆的步骤，不算待关联
            continue
        out.append(
            {
                "task_id": task.id,
                "style_no": task.style_no,
                "node": name,
                "task_status": task.status,
                "created_at_task": task.created_at_task,
                "owner": task.owner,
                "candidate_steps": [
                    {"code": s.code, "name": s.name} for s in steps
                ],
            }
        )
        if len(out) >= limit:
            break
    return out


def _validate_owner_contacts(db: Session, wanted: list[str]) -> dict | None:
    """Hold the selected directory rows until the owner settings are saved."""
    if not wanted:
        return None
    statuses = dict(db.execute(
        select(JbkPerson.open_id, JbkPerson.status).where(JbkPerson.open_id.in_(wanted))
        .order_by(JbkPerson.open_id).with_for_update(read=True)
    ).all())
    missing = [oid for oid in wanted if oid not in statuses]
    if missing:
        return {"reason": "unknown_person", "missing": missing}
    if any(statuses[oid] != 1 or not oid.strip() for oid in wanted):
        return {"reason": "person_not_active"}
    return None


def save_node_owners(
    db: Session,
    *,
    node: str,
    open_ids: list[str],
    scope: str = "default",
    style_no: str | None = None,
    operator: str | None = None,
) -> dict:
    """保存节点级负责人（用户 2026-11-16）。

    节点级配置只用于飞书状态抄送，不改变步骤执行人，也不生成节点执行待办。

    传空数组表示清空。
    """
    # 编号（04）和名字（建档）都收
    raw = NODE_BY_NO[node].name if node in NODE_BY_NO else node
    name = normalize_node(raw)
    if name not in NODE_BY_NAME:
        return {"reason": "unknown_node", "node": node}
    if name == SHIPMENT_QUALITY:
        return {"reason": "owner_from_qc", "node": name}
    if scope == "style":
        if not style_no:
            return {"reason": "style_required"}
        exists = db.execute(
            select(JbkStyle.style_no).where(JbkStyle.style_no == style_no)
        ).scalar_one_or_none()
        if exists is None:
            return {"reason": "style_not_found"}

    wanted = list(dict.fromkeys(x for x in open_ids if x))
    scope_condition = [
        JbkStepOwner.scope == scope,
        JbkStepOwner.style_no == (style_no if scope == "style" else None),
    ]
    cond = [*scope_condition, JbkStepOwner.node == name, JbkStepOwner.step_code.is_(None)]
    problem = _validate_owner_contacts(db, wanted)
    if problem:
        return problem
    db.execute(delete(JbkStepOwner).where(*cond))

    now = datetime.now(timezone.utc)
    for oid in wanted:
        db.add(
            JbkStepOwner(
                scope=scope,
                style_no=style_no if scope == "style" else None,
                step_code=None,
                node=name,
                open_id=oid,
                updated_by=operator,
                updated_at=now,
            )
        )
    db.commit()

    rows = db.execute(
        select(JbkStepOwner.open_id, JbkStepOwner.person_name)
        .where(*cond)
        .order_by(JbkStepOwner.id)
    ).all()
    people = _person_map(db, {r[0] for r in rows})
    return {
        "reason": None,
        "scope": scope,
        "node": name,
        "style_no": style_no,
        "owners": [
            people.get(oid, {"id": oid, "id_type": "open_id", "name": None, "avatar_url": None})
            for oid, _ in rows
        ],
    }


def save_step_owners(
    db: Session,
    *,
    scope: str,
    step_code: str,
    open_ids: list[str],
    style_no: str | None = None,
    operator: str | None = None,
) -> dict:
    """保存小环节负责人。scope=default 是全局默认，scope=style 是单款覆盖。

    传空数组表示清空：单款清空后回到默认。
    """
    step = STEP_BY_CODE.get(step_code)
    if step is None:
        return {"reason": "unknown_step", "step_code": step_code}
    if not step.owner_configurable:
        # 商品组选款这类按完成账号留痕的动作，不允许预设负责人
        return {"reason": "owner_not_configurable", "step_code": step_code}
    if scope == "style":
        if not style_no:
            return {"reason": "style_required"}
        exists = db.execute(
            select(JbkStyle.style_no).where(JbkStyle.style_no == style_no)
        ).scalar_one_or_none()
        if exists is None:
            return {"reason": "style_not_found"}

    wanted = list(dict.fromkeys(x for x in open_ids if x))
    scope_condition = [
        JbkStepOwner.scope == scope,
        JbkStepOwner.style_no == (style_no if scope == "style" else None),
    ]
    cond = [*scope_condition, JbkStepOwner.step_code == step_code]
    problem = _validate_owner_contacts(db, wanted)
    if problem:
        return problem
    db.execute(delete(JbkStepOwner).where(*cond))

    now = datetime.now(timezone.utc)
    for oid in wanted:
        db.add(
            JbkStepOwner(
                scope=scope,
                style_no=style_no if scope == "style" else None,
                step_code=step_code,
                node=step.node,
                open_id=oid,
                updated_by=operator,
                updated_at=now,
            )
        )
    db.commit()
    effective = _effective_step_owners(db, style_no)
    return {
        "reason": None,
        "scope": scope,
        "step_code": step_code,
        "style_no": style_no,
        "owners": effective[step_code]["owners"],
        "source": effective[step_code]["source"],
    }


def bind_style(
    db: Session,
    permanent_style_id: str,
    *,
    style_no: str,
    expected_source_revision: int | None = None,
    operator: str | None = None,
) -> dict:
    """永久身份号绑定正式款号。

    同一 UUID 的所有来源一起绑，不新建款；已有结论在同一事务里挂到款号，
    不必重新点同意。冲突一律拒绝，不猜也不换号。
    """
    links = db.execute(
        select(JbkBuyerStyleLink)
        .where(JbkBuyerStyleLink.permanent_style_id == permanent_style_id)
        .with_for_update()
    ).scalars().all()
    if not links:
        return {"reason": "not_found"}

    style = db.execute(select(JbkStyle).where(JbkStyle.style_no == style_no)).scalar_one_or_none()
    if style is None:
        return {"reason": "style_not_found"}

    if expected_source_revision is not None:
        revs = db.execute(
            select(JbkBuyerSource.source_key, JbkBuyerSource.source_revision).where(
                JbkBuyerSource.source_key.in_([l.source_key for l in links])
            )
        ).all()
        changed = [k for k, v in revs if v != expected_source_revision]
        if changed:
            return {"reason": "revision_mismatch"}

    # 这个 UUID 已经绑了别的款号：不静默改
    conflicts = [l.source_key for l in links if l.style_no and l.style_no != style_no]
    if conflicts:
        return {"reason": "style_conflict", "conflicts": conflicts}

    # 这个款号已经属于别的 UUID：不抢
    others = db.execute(
        select(JbkBuyerStyleLink.permanent_style_id).where(
            JbkBuyerStyleLink.style_no == style_no,
            JbkBuyerStyleLink.permanent_style_id != permanent_style_id,
        )
    ).scalars().all()
    if others:
        return {"reason": "style_taken", "taken_by": others[0]}

    already = all(l.style_no == style_no for l in links)
    for l in links:
        l.style_no = style_no

    decision = db.execute(
        select(JbkPickingDecision)
        .where(JbkPickingDecision.permanent_style_id == permanent_style_id)
        .order_by(JbkPickingDecision.decided_at.desc())
        .limit(1)
    ).scalars().first()
    if decision is not None:
        decision.style_no = style_no

    binding = db.execute(
        select(JbkStyleBinding).where(
            JbkStyleBinding.permanent_style_id == permanent_style_id,
            JbkStyleBinding.style_no == style_no,
            JbkStyleBinding.action == "bind",
        )
    ).scalar_one_or_none()
    if binding is None:
        db.add(
            JbkStyleBinding(
                permanent_style_id=permanent_style_id,
                style_no=style_no,
                action="bind",
                operator=operator,
                remark="绑定正式款号",
            )
        )

    node_result = {"node": "判断要不要", "status": self_node_status(db, style_no), "step": "选中"}
    if decision is not None and decision.decision == "accept":
        # 旧结论的操作人是谁就记谁，不追认给绑定人
        node_result = _apply_picking_pass(
            db,
            style,
            decision.actor_name,
            "身份绑定：沿用已有选款结论",
            done_at=decision.decided_at,
        )

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return {"reason": "conflict_retry"}

    return {
        "reason": None,
        "permanent_style_id": permanent_style_id,
        "style_no": style_no,
        "already_bound": already,
        "source_count": len(links),
        "node_result": node_result,
        "decision": _decision_dict(decision),
    }




def list_operation_logs(
    db: Session,
    *,
    operator: str | None = None,
    action: str | None = None,
    target: str | None = None,
    page: int = 1,
    page_size: int = 50,
) -> list[dict]:
    """操作日志：谁在系统里干了什么（用户 2026-11-11）。"""
    from jinbankuai.storage.models import JbkOperationLog

    stmt = select(JbkOperationLog)
    if operator:
        like = f"%{operator}%"
        stmt = stmt.where(
            or_(
                JbkOperationLog.operator_name.ilike(like),
                JbkOperationLog.operator_open_id.ilike(like),
            )
        )
    if action:
        stmt = stmt.where(JbkOperationLog.action == action)
    if target:
        stmt = stmt.where(JbkOperationLog.target == target)
    stmt = stmt.order_by(JbkOperationLog.created_at.desc(), JbkOperationLog.id.desc())
    stmt = stmt.offset((page - 1) * page_size).limit(page_size)

    rows = db.execute(stmt).scalars().all()
    return [
        {
            "id": r.id,
            "operator_open_id": r.operator_open_id,
            "operator_name": r.operator_name,
            "method": r.method,
            "path": r.path,
            "action": r.action,
            "target": r.target,
            "status_code": r.status_code,
            "detail": r.detail,
            "client_ip": r.client_ip,
            "created_at": r.created_at,
        }
        for r in rows
    ]
