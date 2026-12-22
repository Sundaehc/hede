"""手工提报后的买手归属，不改变原始上传、提交或审批记录。"""

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from jinbankuai.config import get_settings
from jinbankuai.storage.buyer_submission import submitted_owner, valid_asset_hash
from jinbankuai.storage.models import (
    SCHEMA, JbkBuyerSource, JbkBuyerStyleLink, JbkBuyerSubmission,
    JbkBuyerSubmissionOwner, JbkBuyerSubmissionSupplier, JbkOperationLog, JbkPerson, JbkStyle,
)

ACTION = "buyer.owner_assigned"


class AssignmentError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.detail = {"code": code, "message": message}


def _person(db: Session, open_id: str, *, lock: bool):
    if get_settings().jinbankuai_schema == "jinbankuai" and not open_id.startswith("ou_"):
        return None
    stmt = select(JbkPerson).where(JbkPerson.open_id == open_id, JbkPerson.status == 1)
    return db.scalar(stmt.with_for_update(read=True) if lock else stmt)


def can_assign(db: Session, user: dict, *, lock: bool = False) -> bool:
    settings = get_settings()
    actor = user["open_id"]
    allowed = {value.strip() for value in settings.jinbankuai_buyer_owner_editor_open_ids.split(",") if value.strip()}
    if not user.get("can_edit_buyer", True) or not settings.jinbankuai_write_enabled or len(allowed) > 2 or actor not in allowed:
        return False
    if settings.jinbankuai_schema == "jinbankuai" and user.get("is_test"):
        return False
    return _person(db, actor, lock=lock) is not None


def list_submitted(db: Session, *, user: dict, page: int, page_size: int, q: str) -> dict:
    sub = JbkBuyerSubmission
    owner = JbkBuyerSubmissionOwner
    stmt = select(sub, owner).outerjoin(owner).where(
        sub.state == "submitted", sub.source_key == "manual:" + sub.draft_uuid,
    )
    keyword = q.strip()
    if keyword:
        stmt = stmt.where(or_(
            sub.title.icontains(keyword, autoescape=True), sub.text.icontains(keyword, autoescape=True),
            sub.created_name.icontains(keyword, autoescape=True), owner.owner_name.icontains(keyword, autoescape=True),
            sub.permanent_style_id.icontains(keyword, autoescape=True),
            sub.supplier.has(JbkBuyerSubmissionSupplier.name.icontains(keyword, autoescape=True)),
        ))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.execute(stmt.order_by(sub.submitted_at.desc().nulls_last(), sub.id.desc())
                      .offset((page - 1) * page_size).limit(page_size))
    items = []
    for row, assignment in rows:
        cover = next((sha for sha in row.media_sha256 or [] if isinstance(sha, str) and valid_asset_hash(sha)), None)
        items.append({
            "draft_uuid": row.draft_uuid, "permanent_style_id": row.permanent_style_id,
            "title": row.title, "remark": (row.text or "")[:120], "submitted_at": row.submitted_at,
            "supplier_name": row.supplier.name if row.supplier else None,
            "cover": f"/api/jinbankuai/buyer-assets/{cover}" if cover else None,
            "uploader_name": row.created_name, "owner": submitted_owner(row, assignment),
            "owner_revision": assignment.owner_revision if assignment else 0, "revision": row.revision,
        })
    return {"items": items, "total": total, "page": page, "page_size": page_size,
            "can_assign": can_assign(db, user)}


def _receipt(db: Session, request_id: str):
    # Both the audit fact and the reassignment commit together. A concurrent read waits
    # for the first submission of this request to finish, including on another worker.
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(f"{SCHEMA}:buyer-owner:{request_id}", 0))))
    return db.scalar(select(JbkOperationLog).where(
        JbkOperationLog.action == ACTION, JbkOperationLog.detail["request_id"].astext == request_id,
    ))


def get_receipt(db: Session, *, user: dict, request_id: str) -> dict:
    prior = _receipt(db, request_id)
    if prior is None or prior.operator_open_id != user["open_id"]:
        raise AssignmentError(404, "buyer_owner_not_found", "未查到本人的修改记录，请刷新已提报清单核对。")
    return prior.detail


def _locked_source(db: Session, row: JbkBuyerSubmission, previous: dict):
    source = db.scalar(select(JbkBuyerSource).where(JbkBuyerSource.source_key == row.source_key).with_for_update())
    if (source is None or not source.active or source.source_record_uuid != row.draft_uuid
            or source.source_record_uuid != row.source_record_uuid or source.source_revision != row.revision
            or (source.buyer_label and source.buyer_label != previous["name"])):
        raise AssignmentError(409, "source_conflict", "提报与选款来源不一致，请核对后再修改。")
    return source


def _locked_style(db: Session, row: JbkBuyerSubmission, previous: dict):
    # Use the same lock as picking. A later selection inherits buyer_label when it creates the style.
    identity = row.permanent_style_id
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(f"{SCHEMA}:picking-style:{identity}", 0))))
    link = JbkBuyerStyleLink
    links = db.scalars(select(link).where(or_(link.permanent_style_id == identity, link.source_key == row.source_key))
                       .order_by(link.id).with_for_update()).all()
    if len(links) != 1 or links[0].source_key != row.source_key or links[0].permanent_style_id != identity:
        raise AssignmentError(409, "identity_conflict", "款式与提报的关联不唯一，请先核对。")
    styles = db.scalars(select(JbkStyle).where(JbkStyle.permanent_style_id == identity).with_for_update()).all()
    if not styles and not links[0].style_no:
        return None
    if (len(styles) != 1 or styles[0].brand_code != get_settings().brand_code
            or (links[0].style_no and links[0].style_no != styles[0].style_no)
            or (styles[0].buyer and styles[0].buyer != (previous["name"] or "")[:64])):
        raise AssignmentError(409, "style_conflict", "款式或现有买手与提报不一致，请先核对。")
    return styles[0]


def assign(db: Session, *, user: dict, draft_uuid: str, request_id: str, expected_actor_open_id: str,
           expected_revision: int, expected_owner_revision: int, owner_open_id: str) -> dict:
    actor = user["open_id"]
    if actor != expected_actor_open_id or not can_assign(db, user, lock=True):
        raise AssignmentError(403, "buyer_owner_forbidden", "当前账号无权修改提报负责人。")
    prior = _receipt(db, request_id)
    if prior is not None:
        if (prior.operator_open_id != actor or prior.target != draft_uuid
                or prior.detail["expected_revision"] != expected_revision
                or prior.detail["expected_owner_revision"] != expected_owner_revision
                or prior.detail["owner"]["open_id"] != owner_open_id):
            raise AssignmentError(409, "request_conflict", "请求编号已用于其他修改，请刷新后核对。")
        return prior.detail

    row = db.scalar(select(JbkBuyerSubmission).where(JbkBuyerSubmission.draft_uuid == draft_uuid).with_for_update())
    if row is None:
        raise AssignmentError(404, "draft_not_found", "未查到这份提报。")
    if row.state != "submitted" or row.source_key != f"manual:{draft_uuid}" or not row.permanent_style_id:
        raise AssignmentError(409, "not_submitted", "仅可修改已提交并分配永久身份号的手工提报。")
    assignment = db.get(JbkBuyerSubmissionOwner, draft_uuid, with_for_update=True)
    current_revision = assignment.owner_revision if assignment else 0
    if row.revision != expected_revision or current_revision != expected_owner_revision:
        raise AssignmentError(409, "revision_conflict", "提报内容或负责人已变化，请刷新后核对。")
    previous = submitted_owner(row, assignment)
    if previous["open_id"] == owner_open_id:
        raise AssignmentError(409, "same_owner", "所选人员已经是当前负责人。")
    target = _person(db, owner_open_id, lock=True)
    if target is None or not (target.name or "").strip():
        raise AssignmentError(422, "invalid_owner", "请重新选择在职且有姓名的飞书联系人。")
    source = _locked_source(db, row, previous)
    style = _locked_style(db, row, previous)
    if assignment is None:
        assignment = JbkBuyerSubmissionOwner(draft_uuid=draft_uuid)
        db.add(assignment)
    assignment.owner_open_id = target.open_id
    assignment.owner_name = target.name
    assignment.owner_revision = current_revision + 1
    source.buyer_label = target.name
    if style is not None:
        style.buyer = target.name

    detail = {
        "request_id": request_id, "draft_uuid": draft_uuid, "audit_permanent_style_id": row.permanent_style_id,
        "expected_revision": expected_revision, "expected_owner_revision": expected_owner_revision,
        "previous_owner": previous, "owner": submitted_owner(row, assignment), "owner_revision": assignment.owner_revision,
    }
    db.add(JbkOperationLog(
        action=ACTION, operator_open_id=actor, operator_name=(user.get("name") or "")[:64] or None,
        target=draft_uuid, method="PUT", path=f"{get_settings().api_prefix}/buyer-owners/{draft_uuid}",
        status_code=200, detail=detail,
    ))
    db.commit()
    return detail
