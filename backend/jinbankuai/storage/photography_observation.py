"""摄影共享目录下明确本款的非空照片文件，作为返图完成事实。

目录日期仅有日精度，不反推摄影机构签收、人员或精确返图时刻。
核验已到拍摄的旧款，以及已由拍照样启动的新版拍摄支线。
"""
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select

from jinbankuai.config import get_settings
from jinbankuai.domain.flow import PHOTO_SAMPLE, PHOTO_SAMPLE_SOURCE
from jinbankuai.storage.completed_details import IMAGE_SUFFIXES, LOCAL_ZONE, _directory_exists, scan_completed_details
from jinbankuai.storage.legacy_photography import (
    PHOTO, PHOTO_ACTOR, PHOTO_SOURCE, candidates, competing_codes, lock_for_legacy_matches,
    directory_entered_at, observation_status, record_observation,
)
from jinbankuai.storage.models import JbkNodeLog, JbkStyle


def sync_photography(db, *, dry_run=True, style_nos=None, source_checks=None):
    from jinbankuai.storage import meeting_workflow as flow
    settings = get_settings()
    if not dry_run and not settings.jinbankuai_write_enabled:
        raise RuntimeError("系统写入开关已关闭，未写入拍摄完成结果")
    styles = candidates(db, node=PHOTO, brand=settings.brand_code, version=flow.VERSION, style_nos=style_nos)
    root = Path(settings.jinbankuai_photography_dir)
    evidence, scanned = scan_completed_details(
        root, competing_codes(db, styles, settings.brand_code), evidence_for=set(styles),
        year_window=settings.jinbankuai_completion_year_window, require_images=True,
    )
    result = {"root": str(root), "candidates": len(styles), "scanned_directories": scanned, "matched": len(evidence),
              "completed": [], "already_done": [], "skipped": []}
    if source_checks is not None:
        source_checks.update(dict.fromkeys(styles.keys() - evidence.keys(), "no_match"))
    if not dry_run:
        lock_for_legacy_matches(db, evidence, styles)
    for style_no, proof in sorted(evidence.items()):
        query = select(JbkStyle).where(JbkStyle.style_no == style_no)
        if not dry_run:
            query = query.with_for_update().execution_options(populate_existing=True)
        style = db.scalar(query)
        if (style is None or style.brand_code != settings.brand_code or style.workflow_version != styles[style_no]
                or style.flow_status == "已取消"):
            result["skipped"].append(style_no)
            continue
        photo = flow.node(db, style.id, PHOTO)
        item = {"style_no": style_no, "evidence": str(proof.directory_path), "asset_path": str(proof.asset_path),
                "source_completion_date": proof.completion_date.isoformat(), "date_source": proof.date_source,
                "from_node": style.current_node, "workflow_version": style.workflow_version}
        legacy = style.workflow_version == 1
        if legacy:
            state = observation_status(style, PHOTO, photo, item["source_completion_date"])
            entered = style.node_enter_time or directory_entered_at(photo)
            if (state == "completed" and entered is not None
                    and proof.completion_date < entered.astimezone(LOCAL_ZONE).date()):
                state = "skipped"
            if state != "completed":
                result[state].append(item if state == "already_done" else style_no)
                continue
        else:
            if photo and photo.status == "passed":
                result["already_done"].append(item)
                continue
            sample = flow.node(db, style.id, PHOTO_SAMPLE)
            sample_date = ((sample.data or {}).get(PHOTO_SAMPLE_SOURCE, {}).get("completion_date")
                           if sample and sample.status == "passed" else None)
            if sample_date and item["source_completion_date"] < sample_date:
                result["skipped"].append(style_no)
                continue
        v2_blocked = not legacy and (photo is None or photo.status != "active" or flow.pending_start(db, style, PHOTO)
                                     or flow.forward_blockers(db, style))
        if (v2_blocked or not _directory_exists(proof.directory_path)
                or proof.asset_path is None or proof.asset_path.is_symlink() or proof.asset_path.is_junction()
                or not proof.asset_path.is_file() or proof.asset_path.suffix.lower() not in IMAGE_SUFFIXES
                or proof.asset_path.stat().st_size <= 0):
            result["skipped"].append(style_no)
            continue
        if not dry_run:
            now = datetime.now(timezone.utc)
            observed = now.isoformat(timespec="microseconds").replace("+00:00", "Z")
            fact = {
                "source": "photography_returned_directory", "root": str(root), "path": str(proof.directory_path),
                "relative_path": proof.relative_path, "asset_path": str(proof.asset_path),
                "source_completion_date": proof.completion_date.isoformat(), "date_source": proof.date_source,
                "observed_at": observed, "time_precision": "date",
            }
            if legacy:
                record_observation(db, style, PHOTO, photo, actor=PHOTO_ACTOR, when=now, source=PHOTO_SOURCE, evidence=fact)
            else:
                photo.status, photo.completed_at, photo.actor = "passed", None, PHOTO_ACTOR
                photo.revision += 1
                photo.data = {**(photo.data or {}), PHOTO_SOURCE: fact}
                flow._settle(db, style, PHOTO, when=now)
                style.local_updated_at = now
                db.add(JbkNodeLog(style_no=style_no, from_node=PHOTO, to_node=PHOTO, change_time=now,
                    source=PHOTO_SOURCE, operator=PHOTO_ACTOR["id"], remark="摄影目录存在本款真实照片，完成拍摄返图"))
                flow.reconcile(db, style)
            item["to_node"] = style.current_node
        result["completed"].append(item)
    if source_checks is not None:
        source_checks.update(dict.fromkeys(result["skipped"], "needs_review"))
    return result
