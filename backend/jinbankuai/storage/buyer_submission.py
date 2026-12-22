"""买手手动提报：图文草稿与提交待选款。

用户 2026-11-13 定的边界：
  - 草稿只落 jbk_buyer_submission，不进待选款、不算同意、不推进主流程
  - 上传人和提交人只认服务端 session，提报后的负责人单独授权改派
  - 提交成功才生成一条 jbk_buyer_source，走原有的核对/同意/建档链路
  - 同一 request_id 重复提交只产出一条来源，不重复发布

手动来源和自动采集怎么区分：source_key 用 manual:{draft_uuid}，
加 source_type 标记（不动现有 status 语义，避免影响现有筛选）。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import re
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from jinbankuai.config import get_settings
from jinbankuai.storage import suppliers
from jinbankuai.storage.models import (
    JbkBuyerMedia,
    JbkBuyerSource,
    JbkBuyerStyleLink,
    JbkBuyerSubmission,
    JbkBuyerSubmissionOwner,
    JbkBuyerSubmissionSupplier,
)
from jinbankuai.storage.style_images import image_mime
from storage.us3_image_storage import UCloudUS3ImageStorage, US3ImageStorageError

# 手动来源的 status：等人工核对，和自动采集的取值区分开
MANUAL_STATUS = "manual_pending"
MAX_MEDIA = 10
MAX_TEXT = 5000
MAX_TITLE = 200
ALLOWED_MIME = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}
MAX_BYTES = 10 * 1024 * 1024

_ASSETS = get_settings().buyer_assets_dir
_ASSET_MIME = {ext: mime for mime, ext in ALLOWED_MIME.items()} | {
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _clean_text(value: str | None, limit: int) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    return text[:limit]


def _media_list(raw) -> list[str]:
    """只留 64 位十六进制的 sha256，顺序即展示顺序。"""
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for item in raw:
        if isinstance(item, str) and valid_asset_hash(item) and item not in out:
            out.append(item)
        if len(out) >= MAX_MEDIA:
            break
    return out


def valid_asset_hash(sha: str) -> bool:
    return bool(re.fullmatch(r"[0-9a-f]{64}", sha))


def _media_schema() -> str:
    schema = JbkBuyerMedia.__table__.schema
    if not schema or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", schema):
        raise ValueError("Invalid media storage schema")
    return schema


def _scoped_assets(assets_dir: Path) -> Path:
    return assets_dir / "by-schema" / _media_schema()


def _asset_relative_path(sha: str) -> str:
    if not valid_asset_hash(sha):
        raise ValueError("Invalid media hash")
    return f"jinbankuai/buyer_assets/by-schema/{_media_schema()}/{sha}"


def _asset_key(storage: UCloudUS3ImageStorage, relative: str) -> str:
    return f"{storage.image_prefix}/{relative}" if storage.image_prefix else relative


def _find_asset(directory: Path, sha: str) -> Path | None:
    for ext in _ASSET_MIME:
        candidate = directory / f"{sha}{ext}"
        if candidate.is_file():
            return candidate
    return None


def _referenced_media(db: Session, sha: str) -> bool:
    # Both models are bound to the current schema. A filename alone gives no access
    # to the historical shared directory.
    by_source = select(JbkBuyerMedia.id).where(JbkBuyerMedia.sha256 == sha).exists()
    by_draft = select(JbkBuyerSubmission.id).where(
        JbkBuyerSubmission.media_sha256.contains([sha])
    ).exists()
    return bool(db.scalar(select(by_source | by_draft)))


def asset_path(db: Session, sha: str, *, assets_dir: Path | None = None) -> Path | None:
    """Find a scoped upload or a historical file referenced by this environment."""
    if not valid_asset_hash(sha):
        return None
    root = _ASSETS if assets_dir is None else assets_dir
    scoped = _find_asset(_scoped_assets(root), sha)
    if scoped is not None:
        return scoped
    legacy = _find_asset(root, sha)
    return legacy if legacy is not None and _referenced_media(db, sha) else None


def stage_asset(storage: UCloudUS3ImageStorage, data: bytes, mime: str) -> str:
    """手动提报只写 US3。同一环境、同一内容共用一个对象。"""
    if not 0 < len(data) <= MAX_BYTES or mime not in ALLOWED_MIME or image_mime(data) != mime:
        raise ValueError("Invalid buyer image")
    sha = hashlib.sha256(data).hexdigest()
    key = _asset_key(storage, _asset_relative_path(sha))
    if storage.head_object(key) != (mime, len(data)):
        storage.upload_bytes(key, data, mime)
    return sha


@dataclass(frozen=True)
class BuyerAsset:
    mime: str
    size: int
    relative_path: str
    path: Path | None = None
    data: bytes | None = None


def _us3_asset(storage: UCloudUS3ImageStorage, sha: str, *, download: bool) -> BuyerAsset | None:
    relative = _asset_relative_path(sha)
    key = _asset_key(storage, relative)
    if not download:
        info = storage.head_object(key)
        if info is None:
            return None
        mime, size = info
        if mime not in ALLOWED_MIME or not 0 < size <= MAX_BYTES:
            raise US3ImageStorageError("Invalid buyer image metadata")
        return BuyerAsset(mime, size, relative)

    data = storage.download_bytes(key, max_bytes=MAX_BYTES)
    if data is None:
        return None
    mime = image_mime(data)
    if not mime or mime not in ALLOWED_MIME or hashlib.sha256(data).hexdigest() != sha:
        raise US3ImageStorageError("Invalid buyer image content")
    return BuyerAsset(mime, len(data), relative, data=data)


def get_asset(
    db: Session, sha: str, storage: UCloudUS3ImageStorage | None, *, download: bool = False,
) -> BuyerAsset | None:
    """提报校验只取元数据；查看时取回原图并校验哈希。老图片沿用原有目录权限。"""
    if not valid_asset_hash(sha):
        return None
    unavailable = None
    if storage is not None:
        try:
            asset = _us3_asset(storage, sha, download=download)
            if asset is not None:
                return asset
        except US3ImageStorageError as exc:
            unavailable = exc
    path = asset_path(db, sha)
    if path is not None:
        try:
            return BuyerAsset(_ASSET_MIME[path.suffix], path.stat().st_size, f"assets/{path.name}", path=path)
        except FileNotFoundError:
            pass
    if unavailable is not None:
        raise unavailable
    return None


def _resolve_media(
    db: Session, assigned: list[str], storage: UCloudUS3ImageStorage | None,
) -> tuple[dict[str, BuyerAsset], str | None]:
    files = {}
    for sha in assigned:
        asset = get_asset(db, sha, storage)
        if asset is None:
            return {}, sha
        files[sha] = asset
    return files, None


def submitted_owner(row: JbkBuyerSubmission, assignment: JbkBuyerSubmissionOwner | None) -> dict:
    """历史提报没有改派字段时，仍归原上传人。"""
    if assignment is not None:
        return {"open_id": assignment.owner_open_id, "name": assignment.owner_name}
    return {"open_id": row.created_open_id, "name": row.created_name}


def _submitted_view(db: Session, row: JbkBuyerSubmission) -> dict:
    assignment = db.get(JbkBuyerSubmissionOwner, row.draft_uuid) if row.state == "submitted" else None
    return _view(row, assignment)


def _view(row: JbkBuyerSubmission, assignment: JbkBuyerSubmissionOwner | None = None) -> dict:
    return {
        "draft_uuid": row.draft_uuid,
        "title": row.title,
        "text": row.text,
        "supplier": _supplier(row.supplier),
        "media": [
            {
                "sha256": sha,
                "url": f"/api/jinbankuai/buyer-assets/{sha}",
                "position": i,
            }
            for i, sha in enumerate(row.media_sha256 or [])
        ],
        "media_count": len(row.media_sha256 or []),
        "revision": row.revision,
        "state": row.state,
        "owner": submitted_owner(row, assignment) if row.state == "submitted" else None,
        "owner_revision": assignment.owner_revision if assignment else 0,
        "created_by": {
            "open_id": row.created_open_id,
            "name": row.created_name,
            "avatar_url": row.created_avatar,
        },
        "updated_by": (
            {"open_id": row.updated_open_id, "name": row.updated_name}
            if row.updated_open_id
            else None
        ),
        "submitted_by": (
            {"open_id": row.submitted_open_id, "name": row.submitted_name}
            if row.submitted_open_id
            else None
        ),
        "submitted_at": row.submitted_at,
        "source_key": row.source_key,
        "source_record_uuid": row.source_record_uuid,
        "permanent_style_id": row.permanent_style_id,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _supplier(row: JbkBuyerSubmissionSupplier | None) -> dict | None:
    return {"id": row.supplier_id, "name": row.name, "factory_code": row.factory_code} if row else None


def _set_supplier(row: JbkBuyerSubmission, supplier: dict | None) -> None:
    if not supplier:
        row.supplier = None
    elif row.supplier:
        row.supplier.supplier_id = supplier["id"]
        row.supplier.name = supplier["name"]
        row.supplier.factory_code = supplier["factory_code"]
    else:
        row.supplier = JbkBuyerSubmissionSupplier(
            supplier_id=supplier["id"], name=supplier["name"], factory_code=supplier["factory_code"],
        )


def source_suppliers(db: Session, source_keys: list[str]) -> dict[str, dict]:
    keys = [key for key in source_keys if key.startswith("manual:")]
    if not keys:
        return {}
    rows = db.execute(select(JbkBuyerSubmission.source_key, JbkBuyerSubmissionSupplier).join(
        JbkBuyerSubmissionSupplier, JbkBuyerSubmissionSupplier.draft_uuid == JbkBuyerSubmission.draft_uuid,
    ).where(JbkBuyerSubmission.source_key.in_(keys), JbkBuyerSubmission.state == "submitted"))
    return {key: _supplier(row) for key, row in rows}


def _content_hash(row: JbkBuyerSubmission, media: list[str]) -> str:
    content = [row.title or "", row.text or ""]
    if row.supplier:
        content.append(row.supplier.supplier_id)
    return hashlib.sha256("|".join([*content, *media]).encode("utf-8")).hexdigest()


def create_draft(
    db: Session,
    *,
    title: str | None,
    text: str | None,
    media_sha256: list[str] | None,
    open_id: str,
    name: str | None,
    avatar: str | None,
    supplier_id: str | None = None,
    storage: UCloudUS3ImageStorage | None = None,
) -> dict:
    """建草稿，附上已核对的供应商选项。"""
    media = _media_list(media_sha256 or [])
    _, unknown_media = _resolve_media(db, media, storage)
    if unknown_media:
        return {"reason": "media_missing", "sha256": unknown_media}
    title = _clean_text(title, MAX_TITLE)
    text = _clean_text(text, MAX_TEXT)
    supplier = suppliers.get(db, supplier_id) if supplier_id is not None else None
    if supplier_id is not None and supplier is None:
        return {"reason": "unknown_supplier"}
    if not (title or text or media or supplier):
        return {"reason": "empty_draft"}

    row = JbkBuyerSubmission(
        draft_uuid=str(uuid4()),
        title=title,
        text=text,
        media_sha256=media,
        revision=1,
        state="draft",
        created_open_id=open_id,
        created_name=name,
        created_avatar=avatar,
        updated_open_id=open_id,
        updated_name=name,
    )
    _set_supplier(row, supplier)
    db.add(row)
    db.commit()
    db.refresh(row)
    return {"reason": None, "draft": _view(row)}


def update_draft(
    db: Session,
    *,
    draft_uuid: str,
    expected_revision: int,
    title: str | None,
    text: str | None,
    media_sha256: list[str] | None,
    open_id: str,
    name: str | None,
    supplier_id: str | None = None,
    change_supplier: bool = False,
    storage: UCloudUS3ImageStorage | None = None,
) -> dict:
    """改草稿。版本对不上直接拒，不覆盖别人刚改的。"""
    row = db.execute(
        select(JbkBuyerSubmission).where(JbkBuyerSubmission.draft_uuid == draft_uuid).with_for_update()
    ).scalar_one_or_none()
    if row is None:
        return {"reason": "draft_not_found"}
    if row.state != "draft":
        return {"reason": "not_editable", "state": row.state}
    if row.revision != expected_revision:
        return {
            "reason": "revision_conflict",
            "expected": expected_revision,
            "current": row.revision,
        }

    media = _media_list(media_sha256) if media_sha256 is not None else None
    added = [sha for sha in media or [] if sha not in (row.media_sha256 or [])]
    _, unknown_media = _resolve_media(db, added, storage)
    if unknown_media:
        return {"reason": "media_missing", "sha256": unknown_media}
    if change_supplier:
        supplier = suppliers.get(db, supplier_id) if supplier_id is not None else None
        if supplier_id is not None and supplier is None:
            return {"reason": "unknown_supplier"}
        _set_supplier(row, supplier)
    if title is not None:
        row.title = _clean_text(title, MAX_TITLE)
    if text is not None:
        row.text = _clean_text(text, MAX_TEXT)
    if media is not None:
        row.media_sha256 = media
    row.revision = row.revision + 1
    row.updated_open_id = open_id
    row.updated_name = name
    db.commit()
    db.refresh(row)
    return {"reason": None, "draft": _view(row)}


def get_draft(db: Session, draft_uuid: str) -> dict | None:
    row = db.execute(
        select(JbkBuyerSubmission).where(JbkBuyerSubmission.draft_uuid == draft_uuid)
    ).scalar_one_or_none()
    return _submitted_view(db, row) if row else None


def list_drafts(
    db: Session,
    *,
    open_id: str | None = None,
    state: str | None = None,
    mine_only: bool = False,
    page: int = 1,
    page_size: int = 20,
) -> tuple[list[dict], int]:
    """草稿列表。

    项目原则是「权限全看」，默认不按登录人过滤，方便互相核对补位。
    mine_only=true 时才只看自己建的。
    """
    stmt = select(JbkBuyerSubmission)
    if mine_only and open_id:
        stmt = stmt.where(JbkBuyerSubmission.created_open_id == open_id)
    if state:
        stmt = stmt.where(JbkBuyerSubmission.state == state)
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.add_columns(JbkBuyerSubmissionOwner).outerjoin(JbkBuyerSubmissionOwner)
        .order_by(JbkBuyerSubmission.updated_at.desc(), JbkBuyerSubmission.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return [_view(row, assignment) for row, assignment in rows], total


def delete_draft(
    db: Session, *, draft_uuid: str, expected_revision: int, open_id: str | None = None
) -> dict:
    """删草稿。已提交的不能删，提交结果要可追溯。

    权限全看，任何人都能删草稿；但已提交的永远删不掉。
    只回收无引用的旧本地上传。US3 对象可能被其它尚未保存的提报复用。
    """
    row = db.execute(
        select(JbkBuyerSubmission).where(JbkBuyerSubmission.draft_uuid == draft_uuid)
    ).scalar_one_or_none()
    if row is None:
        return {"reason": "draft_not_found"}
    if row.state == "submitted":
        return {"reason": "already_submitted"}
    if row.revision != expected_revision:
        return {"reason": "revision_conflict", "current": row.revision}
    orphans = list(row.media_sha256 or [])
    db.delete(row)
    db.commit()
    freed = reclaim_media(db, orphans)
    return {"reason": None, "reclaimed": freed}


def reclaim_media(db: Session, sha_list: list[str]) -> int:
    """只回收当前环境上传的无引用图片；历史共享文件保持原样。"""
    assets = _scoped_assets(_ASSETS)
    removed = 0
    for sha in sha_list:
        if not valid_asset_hash(sha) or _referenced_media(db, sha):
            continue
        for ext in _ASSET_MIME:
            path = assets / f"{sha}{ext}"
            if path.is_file():
                path.unlink()
                removed += 1
    return removed


def copy_draft(
    db: Session,
    *,
    draft_uuid: str,
    open_id: str,
    name: str | None,
    avatar: str | None,
    storage: UCloudUS3ImageStorage | None = None,
) -> dict:
    """复制成新草稿，原稿和它的来源关系都不动。"""
    row = db.execute(
        select(JbkBuyerSubmission).where(JbkBuyerSubmission.draft_uuid == draft_uuid)
    ).scalar_one_or_none()
    if row is None:
        return {"reason": "draft_not_found"}
    return create_draft(
        db,
        title=(row.title + "（副本）") if row.title else "（副本）",
        text=row.text,
        media_sha256=list(row.media_sha256 or []),
        supplier_id=row.supplier.supplier_id if row.supplier else None,
        open_id=open_id,
        name=name,
        avatar=avatar,
        storage=storage,
    )


def revise_submitted(
    db: Session,
    *,
    draft_uuid: str,
    expected_revision: int,
    title: str | None,
    text: str | None,
    media_sha256: list[str] | None,
    open_id: str,
    name: str | None,
    supplier_id: str | None = None,
    change_supplier: bool = False,
    storage: UCloudUS3ImageStorage | None = None,
) -> dict:
    """已经提交的提报要改：改内容、把来源版本加一、重新要人核对。

    不动已有的同意记录（jbk_picking_decision），只把来源标成要重看，
    这样历史审计还在，人也能一眼看出改过了。
    """
    row = db.execute(
        select(JbkBuyerSubmission).where(JbkBuyerSubmission.draft_uuid == draft_uuid).with_for_update()
    ).scalar_one_or_none()
    if row is None:
        return {"reason": "draft_not_found"}
    if row.state != "submitted":
        return {"reason": "not_submitted", "state": row.state}
    if row.revision != expected_revision:
        return {"reason": "revision_conflict", "current": row.revision}

    media = _media_list(media_sha256) if media_sha256 is not None else None
    files, unknown_media = _resolve_media(db, media or [], storage)
    if unknown_media:
        return {"reason": "media_missing", "sha256": unknown_media}
    if change_supplier:
        supplier = suppliers.get(db, supplier_id) if supplier_id is not None else None
        if supplier_id is not None and supplier is None:
            return {"reason": "unknown_supplier"}
        _set_supplier(row, supplier)
    if title is not None:
        row.title = _clean_text(title, MAX_TITLE)
    if text is not None:
        row.text = _clean_text(text, MAX_TEXT)
    if media is not None:
        row.media_sha256 = media
    row.revision = row.revision + 1
    row.updated_open_id = open_id
    row.updated_name = name

    source = db.execute(
        select(JbkBuyerSource).where(JbkBuyerSource.source_key == row.source_key)
    ).scalar_one_or_none()
    if source is not None:
        if media is not None:
            _sync_source_media(db, source.source_key, files)
        media = list(row.media_sha256 or [])
        source.source_revision = row.revision
        source.content_hash = _content_hash(row, media)
        source.buyer_text = row.text
        source.remark = row.title
        source.media_count = len(media)
        source.requires_review = True
        source.record_updated_at_ms = int(_now().timestamp() * 1000)

    db.commit()
    db.refresh(row)
    return {"reason": None, "draft": _submitted_view(db, row)}


EVENT_ID_MAX = 64


def _event_id(draft_uuid: str, request_id: str) -> str:
    """定长事件编号。

    `manual:{draft}:{request}` 拼起来最长 80 字符，超过 event_id 的 varchar(64)，
    会在写入时抛 500（前端 2026-11-17 报告的真实故障）。
    改成对「草稿 + 请求」整体做 sha256，固定 47 字符，且同样输入永远同样输出，
    幂等回读照样能对上。
    """
    digest = hashlib.sha256(f"{draft_uuid}:{request_id}".encode("utf-8")).hexdigest()
    return f"manual:{digest[:40]}"


def _sync_source_media(db: Session, source_key: str, files: dict[str, BuyerAsset]) -> None:
    """提交和修订共用。保留历史记录，新增图片也进入待选款。"""
    existing = {
        row.sha256: row for row in db.scalars(
            select(JbkBuyerMedia).where(JbkBuyerMedia.source_key == source_key)
        )
    }
    for row in existing.values():
        row.is_current = row.sha256 in files
    for sha, asset in files.items():
        row = existing.get(sha)
        if row is None:
            row = JbkBuyerMedia(
                source_key=source_key, sha256=sha, image_key=f"manual:{sha[:16]}", is_current=True,
            )
            db.add(row)
        row.mime_type = asset.mime
        row.byte_size = asset.size
        row.relative_path = asset.relative_path


def submit_draft(
    db: Session,
    *,
    draft_uuid: str,
    expected_revision: int,
    request_id: str,
    open_id: str,
    name: str | None,
    storage: UCloudUS3ImageStorage | None = None,
) -> dict:
    """提交草稿 → 生成一条手动来源，进现有待选款。

    建来源并分配永久身份号。负责人默认取草稿上传人，实际提交人另记，选款结论由商品组办理。
    """
    row = db.execute(
        select(JbkBuyerSubmission).where(JbkBuyerSubmission.draft_uuid == draft_uuid).with_for_update()
    ).scalar_one_or_none()
    if row is None:
        return {"reason": "draft_not_found"}

    # 同一个 request_id 已经提交过：直接回读，不重复发布
    if row.request_id and row.request_id == request_id and row.state == "submitted":
        return {"reason": None, "draft": _submitted_view(db, row), "idempotent": True}
    if row.state == "submitted":
        return {"reason": "already_submitted", "draft": _submitted_view(db, row)}
    if row.revision != expected_revision:
        return {"reason": "revision_conflict", "current": row.revision}

    media = _media_list(row.media_sha256 or [])
    if not (row.title or row.text or media):
        return {"reason": "empty_draft"}
    # 草稿可以没图，提交不行（用户 2026-11-17：至少一张鞋款照片）
    if not media:
        return {"reason": "no_media"}
    files, unknown_media = _resolve_media(db, media, storage)
    if unknown_media:
        return {"reason": "media_missing", "sha256": unknown_media}
    if row.supplier is not None:
        supplier = suppliers.get(db, row.supplier.supplier_id)
        if supplier is None:
            return {"reason": "unknown_supplier"}
        _set_supplier(row, supplier)

    source_key = f"manual:{row.draft_uuid}"
    exists = db.execute(
        select(JbkBuyerSource).where(JbkBuyerSource.source_key == source_key)
    ).scalar_one_or_none()
    if exists is not None:
        # 之前已经建过来源（比如上次提交后回滚），直接挂上，不建第二条
        source = exists
    else:
        source = JbkBuyerSource(
            source_key=source_key,
            source_record_uuid=row.draft_uuid,
            source_revision=row.revision,
            event_id=_event_id(row.draft_uuid, request_id),
            content_hash=_content_hash(row, media),
            status=MANUAL_STATUS,
            active=True,
            requires_review=True,
            buyer_label=row.created_name,
            buyer_text=row.text,
            remark=row.title,
            business_time_ms=int(_now().timestamp() * 1000),
            record_created_at_ms=int(_now().timestamp() * 1000),
            record_updated_at_ms=int(_now().timestamp() * 1000),
            media_count=len(media),
        )
        db.add(source)
        db.flush()

    _sync_source_media(db, source.source_key, files)

    # 提交就分永久身份号（用户 2026-11-13：提交时由后端分配）。
    # 手动提报没有款号，先分号、款号留空，建档时再绑上。
    link = db.execute(
        select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source.source_key)
    ).scalar_one_or_none()
    if link is None:
        link = JbkBuyerStyleLink(
            source_key=source.source_key,
            permanent_style_id=str(uuid4()),
            style_no=None,
            confirmed_by=name,
            assignment_mode="manual",
        )
        db.add(link)
        db.flush()

    row.permanent_style_id = link.permanent_style_id
    row.state = "submitted"
    row.request_id = request_id
    row.submitted_open_id = open_id
    row.submitted_name = name
    row.submitted_at = _now()
    row.source_key = source.source_key
    row.source_record_uuid = source.source_record_uuid
    try:
        db.commit()
    except IntegrityError:
        # request_id 是全局幂等键，被另一份草稿用过就冲突了。
        # 回读那一条，告诉调用方是重复请求，不是 500。
        db.rollback()
        other = db.execute(
            select(JbkBuyerSubmission).where(JbkBuyerSubmission.request_id == request_id)
        ).scalar_one_or_none()
        if other is not None and other.draft_uuid != draft_uuid:
            return {"reason": "request_conflict", "draft_uuid": other.draft_uuid}
        return {"reason": "request_conflict"}
    db.refresh(row)
    return {"reason": None, "draft": _submitted_view(db, row), "idempotent": False}


def get_submit_result(db: Session, *, request_id: str) -> dict | None:
    """按 request_id 回读提交结果，断网重试时用。"""
    row = db.execute(
        select(JbkBuyerSubmission).where(JbkBuyerSubmission.request_id == request_id)
    ).scalar_one_or_none()
    if row is None:
        return None
    return _submitted_view(db, row)
