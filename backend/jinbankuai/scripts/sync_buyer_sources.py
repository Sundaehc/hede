"""持续同步买手表（飞书多维表 tblR9C4BV75PF3iO）。

数据源：https://w0f6fg5k7tx.feishu.cn/wiki/Q34ywD1rvi95k8kEJ8Wc0uGfn7c
        &table=tblR9C4BV75PF3iO

和离线 zip 导入的关系：
- zip 是影刀导出的历史包，只导过一次（1437 条）
- 本脚本直接读飞书表，负责之后每天增量补齐
- 两者用同一个 source_key 格式，遇到同一条记录就更新，不会重复

同步口径：
- 按 record_id 定位来源，内容有变化才升版本，图片按内容 hash 去重
- 飞书删掉的记录：active 置 False，不物理删除（保留审计）
- 只同步表里的资料，不做款号绑定——绑定由人在建档草稿页做

用法：
    cd backend
    .venv/Scripts/python.exe scripts/sync_buyer_sources.py --dry
    .venv/Scripts/python.exe scripts/sync_buyer_sources.py
"""

import hashlib
import json
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path


import httpx  # noqa: E402
from sqlalchemy import func, select, update  # noqa: E402

from jinbankuai.config import get_settings  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkBuyerMedia, JbkBuyerSource, JbkBuyerStyleLink  # noqa: E402

FEISHU = "https://open.feishu.cn/open-apis"
APP_TOKEN = "MfpkblRXHadJ3SsHw6mcj6KynMg"
TABLE_ID = "tblR9C4BV75PF3iO"
# 与影刀导出包一致的来源前缀，保证老数据能对得上
KEY_PREFIX = f"feishu_bitable:cli_aac5de9223649bc4:{APP_TOKEN}:{TABLE_ID}:"
# 来源 UUID 由 source_key 派生，重复同步不变
UUID_NS = uuid.UUID("6f1b2c34-9a7e-4d55-9c8b-0e7d3a1f2b46")

ASSETS_DEST = get_settings().buyer_assets_dir

MIME_EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


def token() -> str:
    s = get_settings()
    r = httpx.post(
        f"{FEISHU}/auth/v3/tenant_access_token/internal",
        json={"app_id": s.feishu_app_id, "app_secret": s.feishu_app_secret},
        timeout=30,
    )
    r.raise_for_status()
    return r.json()["tenant_access_token"]


def text_of(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, list):
        parts = []
        for x in value:
            if isinstance(x, dict):
                parts.append(x.get("text") or x.get("name") or "")
            else:
                parts.append(str(x))
        joined = "".join(parts).strip()
        return joined or None
    if isinstance(value, dict):
        return str(value.get("text") or value.get("name") or "") or None
    return str(value).strip() or None


def fetch_records(tk: str) -> list[dict]:
    items: list[dict] = []
    page = ""
    with httpx.Client(timeout=90) as client:
        while True:
            params = {"page_size": 500}
            if page:
                params["page_token"] = page
            r = client.get(
                f"{FEISHU}/bitable/v1/apps/{APP_TOKEN}/tables/{TABLE_ID}/records",
                headers={"Authorization": f"Bearer {tk}"},
                params=params,
            )
            r.raise_for_status()
            d = r.json().get("data") or {}
            items.extend(d.get("items") or [])
            page = d.get("page_token", "")
            if not d.get("has_more"):
                break
    return items


def download(client: httpx.Client, tk: str, file_token: str, name: str) -> tuple[str, bytes, str] | None:
    """下载一张附件，返回 (sha256, bytes, ext)。失败返回 None。

    多维表附件必须带 extra=bitablePerm，否则飞书返回 400。
    """
    url = f"{FEISHU}/drive/v1/medias/{file_token}/download"
    extra = json.dumps({"bitablePerm": {"tableId": TABLE_ID, "rev": 0}})
    try:
        r = client.get(url, headers={"Authorization": f"Bearer {tk}"}, params={"extra": extra})
        if r.status_code != 200:
            print(f"    下载失败 {name}: HTTP {r.status_code}")
            return None
    except Exception as e:
        print(f"    下载异常 {name}: {str(e)[:60]}")
        return None
    data = r.content
    sha = hashlib.sha256(data).hexdigest()
    ext = Path(name).suffix.lower()
    if ext not in MIME_EXT.values():
        ctype = (r.headers.get("content-type") or "").split(";")[0].strip().lower()
        ext = MIME_EXT.get(ctype, ".jpg")
    return sha, data, ext


def main() -> int:
    dry = "--dry" in sys.argv
    tk = token()
    records = fetch_records(tk)
    print(f"飞书表记录数：{len(records)}")

    db = get_session_factory()()
    created = updated = skipped = image_ok = image_fail = 0
    seen_keys: set[str] = set()

    try:
        with httpx.Client(timeout=120, follow_redirects=True) as client:
            for rec in records:
                record_id = rec.get("record_id")
                fields = rec.get("fields") or {}
                if not record_id:
                    continue
                source_key = KEY_PREFIX + record_id
                seen_keys.add(source_key)

                buyer_label = text_of(fields.get("买手"))
                remark = text_of(fields.get("备注"))
                buyer_text = text_of(fields.get("买手文本"))
                ts = fields.get("时间")
                business_ms = int(ts) if isinstance(ts, (int, float)) else None
                images = fields.get("图片") or []
                if not isinstance(images, list):
                    images = []

                content_hash = hashlib.sha256(
                    json.dumps(
                        {
                            "buyer": buyer_label,
                            "remark": remark,
                            "text": buyer_text,
                            "time": business_ms,
                            "images": [i.get("file_token") for i in images if isinstance(i, dict)],
                        },
                        ensure_ascii=False,
                        sort_keys=True,
                    ).encode("utf-8")
                ).hexdigest()

                row = db.execute(
                    select(JbkBuyerSource).where(JbkBuyerSource.source_key == source_key)
                ).scalar_one_or_none()

                if row is None:
                    if dry:
                        created += 1
                        continue
                    row = JbkBuyerSource(
                        source_key=source_key,
                        source_record_uuid=str(uuid.uuid5(UUID_NS, source_key)),
                        source_revision=1,
                        event_id=str(uuid.uuid5(UUID_NS, f"{source_key}:1")),
                        content_hash=content_hash,
                        status="table_source_review",
                        active=True,
                        requires_review=True,
                        buyer_label=buyer_label,
                        buyer_text=buyer_text,
                        remark=remark,
                        business_time_ms=business_ms,
                        media_count=len(images),
                    )
                    db.add(row)
                    db.flush()
                    # 来源进系统就自动分配永久身份号（用户 2026-11-11）：
                    # 一个来源一个号，跟颜色无关；同意选款只是把号认领到款上
                    db.add(
                        JbkBuyerStyleLink(
                            source_key=source_key,
                            permanent_style_id=str(uuid.uuid4()),
                            style_no=None,
                            assignment_mode="auto",
                        )
                    )
                    created += 1
                    is_upgrade = False
                elif row.content_hash != content_hash:
                    # 字段没变、只是指纹口径不同（历史 zip 导入的），只补指纹不重下图
                    same = (
                        row.buyer_label == buyer_label
                        and row.remark == remark
                        and row.buyer_text == buyer_text
                        and row.business_time_ms == business_ms
                        and row.media_count == len(images)
                    )
                    if same:
                        if not dry:
                            row.content_hash = content_hash
                        skipped += 1
                        continue
                    if dry:
                        updated += 1
                        continue
                    row.source_revision += 1
                    row.event_id = str(uuid.uuid5(UUID_NS, f"{source_key}:{row.source_revision}"))
                    row.content_hash = content_hash
                    row.buyer_label = buyer_label
                    row.buyer_text = buyer_text
                    row.remark = remark
                    row.business_time_ms = business_ms
                    row.media_count = len(images)
                    row.active = True
                    updated += 1
                    is_upgrade = True
                else:
                    # 内容没变，但图片可能上次没下全（比如附件接口报错过），补一次
                    have = db.execute(
                        select(func.count())
                        .select_from(JbkBuyerMedia)
                        .where(
                            JbkBuyerMedia.source_key == source_key,
                            JbkBuyerMedia.is_current.is_(True),
                        )
                    ).scalar_one()
                    # 附件里可能同一文件挂两次，len(images) 比按 sha 去重后的张数多，
                    # 用 media_count（上次实际存下的张数）比，否则每轮都白下一遍
                    if have >= (row.media_count if row.media_count is not None else len(images)):
                        skipped += 1
                        continue
                    is_upgrade = False

                # 图片：整组重置后按当前附件恢复
                if is_upgrade:
                    db.execute(
                        update(JbkBuyerMedia)
                        .where(JbkBuyerMedia.source_key == source_key)
                        .values(is_current=False)
                    )
                for img in images:
                    if not isinstance(img, dict):
                        continue
                    file_token = img.get("file_token")
                    name = img.get("name") or "image.jpg"
                    if not file_token:
                        continue
                    got = download(client, tk, file_token, name)
                    if got is None:
                        image_fail += 1
                        continue
                    sha, data, ext = got
                    exists = db.execute(
                        select(JbkBuyerMedia).where(
                            JbkBuyerMedia.source_key == source_key,
                            JbkBuyerMedia.sha256 == sha,
                        )
                    ).scalar_one_or_none()
                    if exists is not None:
                        exists.is_current = True
                        image_ok += 1
                        continue
                    rel = f"{sha}{ext}"
                    dest = ASSETS_DEST / rel
                    if not dest.exists():
                        ASSETS_DEST.mkdir(parents=True, exist_ok=True)
                        dest.write_bytes(data)
                    db.add(
                        JbkBuyerMedia(
                            source_key=source_key,
                            sha256=sha,
                            image_key=file_token,
                            byte_size=len(data),
                            relative_path=rel,
                            is_current=True,
                        )
                    )
                    image_ok += 1

                # 记下实际存下的张数（按 sha 去重后），供下一轮判重
                if not dry:
                    actual = db.execute(
                        select(func.count())
                        .select_from(JbkBuyerMedia)
                        .where(
                            JbkBuyerMedia.source_key == source_key,
                            JbkBuyerMedia.is_current.is_(True),
                        )
                    ).scalar_one()
                    if actual and row.media_count != actual:
                        row.media_count = actual

                if created % 50 == 0 and created:
                    db.commit()

        # 飞书已删除的记录：置为失效，不物理删
        if not dry:
            all_rows = db.execute(select(JbkBuyerSource)).scalars().all()
            for row in all_rows:
                if row.source_key.startswith(KEY_PREFIX) and row.source_key not in seen_keys:
                    row.active = False
            db.commit()

        print(f"\n新增 {created} 条，更新 {updated} 条，无变化 {skipped} 条")
        print(f"图片：成功 {image_ok} 张，失败 {image_fail} 张")
        if dry:
            print("--dry 模式，未写入")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


