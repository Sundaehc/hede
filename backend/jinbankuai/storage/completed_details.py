"""只读摄影完成目录，按已确认的货号目录事实完成视觉制作大环节。

沿用 feishu_bitable_check 的本年/上年目录和日期规则，不要求文件非空。
只处理已到达的视觉节点；来源日期与系统识别时间分别保存，不猜负责人。
数据库变更由调用方统一提交；扫描或库存等依赖失败时整笔回滚。
"""
import os
import re
from collections import deque
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from jinbankuai.config import get_settings
from jinbankuai.storage.legacy_photography import (
    VISUAL, VISUAL_ACTOR, VISUAL_DATA_KEY, VISUAL_SOURCE, candidates, competing_codes, lock_for_legacy_matches,
    observation_status, record_observation,
)
from jinbankuai.storage.models import JbkNodeLog, JbkStyle

IGNORED_DIRS = {"ai视觉参考", "@eadir", "$recycle.bin", "system volume information"}
LOCAL_ZONE = ZoneInfo("Asia/Shanghai")
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".heic", ".bmp", ".cr2", ".cr3", ".nef", ".arw", ".dng"}


@dataclass(frozen=True)
class CompletionEvidence:
    style_no: str
    directory_path: Path
    relative_path: str
    completion_date: date
    date_source: str
    asset_path: Path | None = None


def _directory_exists(path: Path) -> bool:
    return not path.is_symlink() and not path.is_junction() and path.is_dir()


def _path_date(path: Path) -> date | None:
    """参考目录的 2026/5.21 或 20260521；无效日期不伪造成来源日期。"""
    parts = path.parts
    for i, part in enumerate(parts[:-1]):
        if re.fullmatch(r"20\d{2}", part):
            for child in parts[i + 1:]:
                match = re.fullmatch(r"(\d{1,2})\.(\d{1,2})", child)
                if not match:
                    continue
                try:
                    return date(int(part), int(match[1]), int(match[2]))
                except ValueError:
                    pass
    for part in parts:
        match = re.search(r"(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)", part)
        if match:
            try:
                return date(int(match[1]), int(match[2]), int(match[3]))
            except ValueError:
                pass
    return None


def scan_completed_details(
    root: Path, style_nos: list[str], *, year_window: int = 2, current_year: int | None = None,
    require_images: bool = False, evidence_for: set[str] | None = None,
) -> tuple[dict[str, CompletionEvidence], int]:
    """完整扫描后才允许写库；存在货号目录即命中，不读/要求图片文件。

    在参考算法基础上要求完整货号边界，混款目录不认领，跳过链接与缓存。
    多目录优先最新有效路径日期，其次最新目录修改日期；只输出日期精度。
    """
    if not _directory_exists(root):
        raise OSError("摄影完成根目录不可用或不是普通目录")
    codes: dict[str, str] = {}
    for style_no in style_nos:
        if not style_no or style_no.startswith("PENDING-"):
            continue
        code = style_no.upper()
        if code in codes and codes[code] != style_no:
            raise ValueError("存在大小写冲突的款号，不能自动匹配完成目录")
        codes[code] = style_no
    if not codes:
        return {}, 0
    alternatives = "|".join(re.escape(code) for code in sorted(codes, key=len, reverse=True))
    known_code = re.compile(r"(?<![A-Z0-9])(?:" + alternatives + r")(?![A-Z0-9])", re.IGNORECASE)
    year = current_year if current_year is not None else datetime.now(LOCAL_ZONE).year
    allowed_years = {str(year - i) for i in range(year_window)}
    evidence: dict[str, CompletionEvidence] = {}
    pending = deque([(root, None, None)])
    scanned = 0

    def remember(proof):
        old = evidence.get(proof.style_no)
        rank = (proof.date_source == "path_date", proof.completion_date)
        if old is None or rank > (old.date_source == "path_date", old.completion_date):
            evidence[proof.style_no] = proof

    while pending:
        folder, inherited, inherited_proof = pending.popleft()
        with os.scandir(folder) as iterator:
            entries = sorted(iterator, key=lambda item: item.name.casefold())
        scanned += 1
        for entry in entries:
            if entry.is_symlink() or entry.is_junction():
                continue
            if not entry.is_dir(follow_symlinks=False):
                if (require_images and inherited_proof and entry.is_file(follow_symlinks=False)
                        and Path(entry.name).suffix.lower() in IMAGE_SUFFIXES
                        and entry.stat(follow_symlinks=False).st_size > 0):
                    remember(CompletionEvidence(
                        inherited_proof.style_no, inherited_proof.directory_path, inherited_proof.relative_path,
                        inherited_proof.completion_date, inherited_proof.date_source, Path(entry.path),
                    ))
                continue
            if entry.name.casefold() in IGNORED_DIRS or entry.name.startswith("."):
                continue
            if folder == root and entry.name not in allowed_years:
                continue
            matched = {code.upper() for code in known_code.findall(entry.name)}
            if len(matched) > 1:
                continue
            explicit = codes[next(iter(matched))] if matched else None
            if explicit and inherited and explicit != inherited:
                continue
            path = Path(entry.path)
            proof = inherited_proof
            if explicit:
                proof = None
                if evidence_for is None or explicit in evidence_for:
                    relative = path.relative_to(root)
                    source_date = _path_date(relative)
                    proof = CompletionEvidence(
                        explicit, path, str(relative),
                        source_date or datetime.fromtimestamp(entry.stat(follow_symlinks=False).st_mtime, LOCAL_ZONE).date(),
                        "path_date" if source_date else "directory_modified_date",
                    )
                    if not require_images:
                        remember(proof)
            pending.append((path, explicit or inherited, proof))
    return evidence, scanned


def completed_roots(settings):
    """保留旧单路径配置；新增路径逐行填写，去重后完整扫描再写库。"""
    roots = [settings.jinbankuai_detail_completed_dir,
             *settings.jinbankuai_detail_extra_completed_dirs.splitlines()]
    return list(dict.fromkeys(Path(value.strip()) for value in roots if value.strip()))


def sync_completed_details(db: Session, *, dry_run: bool = True, style_nos=None, source_checks=None) -> dict:
    """完成独立视觉大节点，不创建或结算任何已取消的小步骤。"""
    from jinbankuai.storage import meeting_workflow as workflow

    settings = get_settings()
    if not dry_run and not settings.jinbankuai_write_enabled:
        raise RuntimeError("系统写入开关已关闭，未写入视觉完成结果")
    styles = candidates(db, node=VISUAL, brand=settings.brand_code, version=workflow.VERSION, style_nos=style_nos)
    codes = competing_codes(db, styles, settings.brand_code)
    evidence, scanned = {}, 0
    roots = completed_roots(settings)
    if not roots:
        raise ValueError("未配置视觉完成目录")
    for root in roots:
        found, count = scan_completed_details(root, codes, evidence_for=set(styles),
                                                year_window=settings.jinbankuai_completion_year_window)
        scanned += count
        for style_no, proof in found.items():
            old = evidence.get(style_no)
            if old is None or (proof.date_source == "path_date", proof.completion_date) > (old.date_source == "path_date", old.completion_date):
                evidence[style_no] = proof
    result = {"roots": [str(root) for root in roots], "candidates": len(styles), "scanned_directories": scanned,
              "matched": len(evidence), "completed": [], "already_done": [], "skipped": []}
    if source_checks is not None:
        source_checks.update(dict.fromkeys(styles.keys() - evidence.keys(), "no_match"))
    if not dry_run:
        lock_for_legacy_matches(db, evidence, styles)
    for style_no, proof in sorted(evidence.items()):
        statement = select(JbkStyle).where(JbkStyle.style_no == style_no)
        if not dry_run:
            statement = statement.with_for_update().execution_options(populate_existing=True)
        style = db.scalar(statement)
        if (style is None or style.brand_code != settings.brand_code or style.workflow_version != styles[style_no]
                or style.flow_status == "已取消"):
            result["skipped"].append(style_no)
            continue
        visual = workflow.node(db, style.id, VISUAL)
        item = {"style_no": style_no, "evidence": str(proof.directory_path), "source_completion_date": proof.completion_date.isoformat(),
                "date_source": proof.date_source, "from_node": style.current_node, "workflow_version": style.workflow_version}
        legacy = style.workflow_version == 1
        if legacy:
            state = observation_status(style, VISUAL, visual, item["source_completion_date"])
            if state != "completed":
                result[state].append(item if state == "already_done" else style_no)
                continue
        elif visual is not None and visual.status == "passed":
            result["already_done"].append(item)
            continue
        v2_blocked = not legacy and (visual is None or visual.status != "active" or workflow.pending_start(db, style, VISUAL)
                                     or workflow.forward_blockers(db, style))
        if v2_blocked or not _directory_exists(proof.directory_path):
            result["skipped"].append(style_no)
            continue
        if not dry_run:
            when = datetime.now(timezone.utc)
            observed_at = when.isoformat(timespec="microseconds").replace("+00:00", "Z")
            fact = {
                "source": "photography_completed_directory", "path": str(proof.directory_path),
                "relative_path": proof.relative_path, "source_completion_date": proof.completion_date.isoformat(),
                "date_source": proof.date_source, "observed_at": observed_at, "time_precision": "date",
            }
            if legacy:
                record_observation(db, style, VISUAL, visual, actor=VISUAL_ACTOR, when=when,
                                   source=VISUAL_SOURCE, evidence=fact)
            else:
                visual.status, visual.completed_at, visual.actor = "passed", None, VISUAL_ACTOR
                visual.revision += 1
                visual.data = {**(visual.data or {}), VISUAL_DATA_KEY: fact}
                # 待办在系统核实此事实时结算；它不是原始交付的精确时刻。
                workflow._settle(db, style, VISUAL, when=when)
                style.local_updated_at = when
                db.add(JbkNodeLog(style_no=style_no, from_node=VISUAL, to_node=VISUAL, change_time=when,
                                  source=VISUAL_SOURCE, operator=VISUAL_ACTOR["id"], remark="完成目录存在本货号目录，完成视觉制作"))
                workflow.reconcile(db, style)
            item["to_node"] = style.current_node
        result["completed"].append(item)
    if source_checks is not None:
        source_checks.update(dict.fromkeys(result["skipped"], "needs_review"))
    return result
