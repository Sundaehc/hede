"""导入买手资料包（events.jsonl + manifest.json + assets/）。

契约见 docs/买手资料包接入契约.md。幂等规则：
- event_id 已导入 -> 跳过（重复投递）
- source_key 已存在且 source_revision 不大于库内 -> 跳过（旧版本不覆盖新版）
- 同一 source_key 的图片按 (source_key, sha256) 去重，旧图保留供审计
- 图片按内容 hash 复制到 storage/buyer_assets/<sha256>.<ext>，已存在不重复写

用法：
    cd backend
    .venv/Scripts/python.exe scripts/import_buyer_bundle.py <包目录> --limit 10 --dry
    .venv/Scripts/python.exe scripts/import_buyer_bundle.py <包目录> --limit 10
    .venv/Scripts/python.exe scripts/import_buyer_bundle.py <包目录>
"""

import hashlib
import json
import sys
from pathlib import Path


from sqlalchemy import select, update  # noqa: E402

from uuid import uuid4  # noqa: E402

from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkBuyerMedia, JbkBuyerSource, JbkBuyerStyleLink  # noqa: E402

from jinbankuai.config import get_settings

ASSETS_DEST = get_settings().buyer_assets_dir
SUPPORTED_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif"}


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def text_of(value) -> str | None:
    if value is None:
        return None
    value = str(value).strip()
    return value or None


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print("用法: import_buyer_bundle.py <包目录> [--limit N] [--dry]")
        return 2
    bundle = Path(args[0])
    dry = "--dry" in sys.argv
    limit = None
    if "--limit" in sys.argv:
        limit = int(sys.argv[sys.argv.index("--limit") + 1])

    manifest_path = bundle / "manifest.json"
    events_path = bundle / "events.jsonl"
    if not manifest_path.exists() or not events_path.exists():
        print(f"包不完整，缺 manifest.json 或 events.jsonl: {bundle}")
        return 2

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 1:
        print(f"不支持的 schema_version: {manifest.get('schema_version')}")
        return 2

    raw = events_path.read_bytes()
    expected = manifest.get("events_sha256")
    if expected and sha256_bytes(raw) != expected:
        print("events.jsonl 的 SHA-256 与 manifest 不一致，拒绝导入")
        return 2

    events = [json.loads(line) for line in raw.decode("utf-8").splitlines() if line.strip()]
    if limit:
        events = events[:limit]
    print(f"包 {bundle.name}：manifest events={manifest.get('events')}，本次处理 {len(events)} 条")

    Session = get_session_factory()
    db = Session()
    media_errors: list[str] = []
    try:
        imported = skipped_event = skipped_rev = copied = 0
        for ev in events:
            event_id = ev.get("event_id")
            source_key = ev.get("source_key")
            record = ev.get("table_record") or {}
            if not event_id or not source_key:
                print("跳过缺少 event_id / source_key 的事件")
                continue

            exists = db.execute(
                select(JbkBuyerSource).where(JbkBuyerSource.event_id == event_id)
            ).scalar_one_or_none()
            if exists is not None:
                skipped_event += 1
                continue

            current = db.execute(
                select(JbkBuyerSource)
                .where(JbkBuyerSource.source_key == source_key)
                .with_for_update()
            ).scalar_one_or_none()
            revision = int(ev.get("source_revision") or 1)
            if current is not None and revision <= current.source_revision:
                skipped_rev += 1
                continue

            media = record.get("media") or []
            source_meta = record.get("source") or {}
            payload = {
                "source_key": source_key,
                "source_record_uuid": ev.get("source_record_uuid") or "",
                "source_revision": revision,
                "event_id": event_id,
                "content_hash": source_meta.get("content_hash"),
                "status": record.get("status"),
                "active": bool(record.get("active", True)),
                "requires_review": bool(record.get("requires_review", True)),
                "buyer_label": text_of(record.get("buyer_label")),
                "buyer_text": text_of(record.get("buyer_text")),
                "remark": text_of(record.get("remark")),
                "business_time_ms": record.get("business_time_ms") or source_meta.get("created_at_ms"),
                "record_created_at_ms": source_meta.get("created_at_ms"),
                "record_updated_at_ms": source_meta.get("updated_at_ms"),
                "media_count": len(media),
            }

            if not dry:
                is_upgrade = current is not None
                if current is None:
                    db.add(JbkBuyerSource(**payload))
                else:
                    for key, value in payload.items():
                        setattr(current, key, value)
                db.flush()

                # 新版本：先把该来源全部图片置历史，再按本次事件恢复当前图
                if is_upgrade:
                    db.execute(
                        update(JbkBuyerMedia)
                        .where(JbkBuyerMedia.source_key == source_key)
                        .values(is_current=False)
                    )
                for item in media:
                    sha = item.get("sha256")
                    rel = item.get("relative_path")
                    if not sha or not rel:
                        continue
                    has = db.execute(
                        select(JbkBuyerMedia).where(
                            JbkBuyerMedia.source_key == source_key, JbkBuyerMedia.sha256 == sha
                        )
                    ).scalar_one_or_none()
                    if has is not None:
                        # 换图/删图后又被引用回来时，恢复为当前
                        has.is_current = True
                        continue
                    db.add(
                        JbkBuyerMedia(
                            source_key=source_key,
                            sha256=sha,
                            image_key=item.get("image_key"),
                            mime_type=item.get("mime_type"),
                            byte_size=item.get("byte_size"),
                            relative_path=rel,
                            is_current=True,
                        )
                    )

            # 图片：校验并复制；任何一张失败整包拒绝，不提交部分来源
            for item in media:
                sha = item.get("sha256")
                rel = item.get("relative_path")
                if not sha or not rel:
                    media_errors.append(f"事件 {event_id} 的 media 缺 sha256/relative_path")
                    continue
                src = bundle / rel
                if not src.exists():
                    media_errors.append(f"缺图片文件：{rel}")
                    continue
                ext = Path(rel).suffix.lower()
                if ext not in SUPPORTED_EXT:
                    media_errors.append(f"不支持的图片类型：{rel}")
                    continue
                if sha256_file(src) != sha:
                    media_errors.append(f"图片 hash 不符：{rel}")
                    continue
                dest = ASSETS_DEST / f"{sha}{ext}"
                if dest.exists():
                    continue
                if not dry:
                    ASSETS_DEST.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(src.read_bytes())
                copied += 1

            # 导入事务内自动分号：未排除来源没有身份就建一个，已有身份沿用。
            # missing_image_review 旧载荷 active=false，也要分配或保留身份，不能当排除。
            if payload["status"] != "source_excluded":
                has_link = db.execute(
                    select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source_key)
                ).scalar_one_or_none()
                if has_link is None:
                    db.add(
                        JbkBuyerStyleLink(
                            source_key=source_key,
                            permanent_style_id=str(uuid4()),
                            assignment_mode="automatic_import",
                            human_review_performed=False,
                        )
                    )

            imported += 1

        if media_errors:
            db.rollback()
            print(f"媒体校验失败，整包拒绝导入（{len(media_errors)} 个问题）：")
            for item in media_errors[:20]:
                print(" -", item)
            print("（未写库）")
            return 2

        if dry:
            db.rollback()
        else:
            db.commit()
        print(
            f"导入 {imported} 条，重复事件跳过 {skipped_event} 条，"
            f"旧版本跳过 {skipped_rev} 条，新图片 {copied} 张"
        )
        print("（--dry 未写库）" if dry else "已提交")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
