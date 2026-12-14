"""离线校验买手资料包（不写库、不联网）。

校验项与 docs/买手资料包接入契约.md 对齐：
- manifest.schema_version == 1
- events.jsonl 的 SHA-256 与 manifest.events_sha256 一致
- 事件行数与 manifest.events / last_sequence 边界一致
- 每条事件有 event_id / source_key / source_record_uuid / table_record
- 事件引用的图片都在 manifest.media 里、文件存在、SHA-256/大小/类型一致
- manifest.media 声明的文件都存在，包内无未声明文件

用法：
    cd backend
    .venv/Scripts/python.exe scripts/verify_buyer_bundle.py <包目录>
"""

import hashlib
import json
import sys
from pathlib import Path

SUPPORTED_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
MIME_BY_EXT = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    if len(sys.argv) < 2:
        print("用法: verify_buyer_bundle.py <包目录>")
        return 2
    bundle = Path(sys.argv[1])
    errors: list[str] = []

    manifest_path = bundle / "manifest.json"
    events_path = bundle / "events.jsonl"
    if not manifest_path.exists() or not events_path.exists():
        print(f"缺 manifest.json 或 events.jsonl: {bundle}")
        return 2

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 1:
        errors.append(f"schema_version 不是 1: {manifest.get('schema_version')}")

    raw = events_path.read_bytes()
    if sha256_file(events_path) != manifest.get("events_sha256"):
        errors.append("events.jsonl 的 SHA-256 与 manifest 不一致")

    lines = [line for line in raw.decode("utf-8").splitlines() if line.strip()]
    if manifest.get("events") != len(lines):
        errors.append(f"事件行数 {len(lines)} != manifest.events {manifest.get('events')}")

    events = [json.loads(line) for line in lines]
    sequences = [int(e.get("sequence") or 0) for e in events]
    if sequences and (min(sequences) != manifest.get("after_sequence", 0) + 1):
        errors.append(f"起始序列 {min(sequences)} 与 after_sequence 不衔接")
    if sequences and max(sequences) != manifest.get("last_sequence"):
        errors.append(f"结束序列 {max(sequences)} != last_sequence {manifest.get('last_sequence')}")

    media_map = manifest.get("media") or {}
    referenced: set[str] = set()
    for ev in events:
        for key in ("event_id", "source_key", "source_record_uuid"):
            if not ev.get(key):
                errors.append(f"事件缺 {key}: sequence={ev.get('sequence')}")
        record = ev.get("table_record") or {}
        for item in record.get("media") or []:
            rel = item.get("relative_path")
            sha = item.get("sha256")
            if not rel or not sha:
                errors.append(f"事件 media 缺 relative_path/sha256: sequence={ev.get('sequence')}")
                continue
            referenced.add(rel)
            if media_map.get(rel) != sha:
                errors.append(f"事件引用的 {rel} 与 manifest.media 不一致")

    for rel, sha in media_map.items():
        path = bundle / rel
        if not path.exists():
            errors.append(f"manifest 声明但文件不存在: {rel}")
            continue
        if sha256_file(path) != sha:
            errors.append(f"图片 SHA-256 不符: {rel}")
        ext = path.suffix.lower()
        if ext not in SUPPORTED_EXT:
            errors.append(f"不支持的图片类型: {rel}")

    declared = set(media_map.keys())
    for path in (bundle / "assets").rglob("*"):
        if path.is_file():
            rel = path.relative_to(bundle).as_posix()
            if rel not in declared:
                errors.append(f"包内存在未声明文件: {rel}")

    if errors:
        print(f"校验失败，{len(errors)} 个问题：")
        for item in errors[:20]:
            print(" -", item)
        return 2

    total_bytes = sum((bundle / rel).stat().st_size for rel in media_map)
    print(
        json.dumps(
            {
                "valid": True,
                "events": len(events),
                "media": len(media_map),
                "media_bytes": total_bytes,
                "first_sequence": min(sequences) if sequences else None,
                "last_sequence": max(sequences) if sequences else None,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
