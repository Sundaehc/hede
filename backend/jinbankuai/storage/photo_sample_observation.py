"""Complete photo samples from the workbook after the style reaches the applicable stage."""

from collections import defaultdict
from datetime import datetime, timezone
import json
from pathlib import Path

from sqlalchemy import select, update

from jinbankuai.config import get_settings
from jinbankuai.domain.flow import FITTING_SAMPLE, PHOTO_SAMPLE, PHOTO_SAMPLE_SOURCE, normalize_node
from jinbankuai.storage import meeting_workflow as flow
from jinbankuai.storage.available_stock import lock_legacy_stock_sync
from jinbankuai.storage.legacy_photography import LEGACY_MARKER, LATER_NODES, PHOTO, VISUAL, directory_entered_at
from jinbankuai.storage.models import JbkNodeLog, JbkStyle, JbkTask, JbkWorkflowNode
from jinbankuai.storage.photo_sample_workbook import (
    ARRIVAL_HEADER, LOCAL_ZONE, SHEET, complete_arrivals, match_arrivals, read_arrivals,
)


ACTOR = {"id": "system:photo_sample_workbook", "name": "系统样品表核验"}


def _evidence(path, arrivals, completion, observed):
    return {
        "workbook": path.name,
        "sheet": SHEET,
        "column": ARRIVAL_HEADER,
        "observed_at": observed.isoformat(),
        "completion_date": completion.at.date().isoformat(),
        "time_precision": completion.precision,
        "arrivals": [
            {"sku": entry.sku, "row": entry.row, "at": entry.at.isoformat(), "precision": entry.precision}
            for entry in arrivals
        ],
    }


def _values(evidence):
    return [(row["sku"], row["at"], row["precision"]) for row in evidence.get("arrivals", ())]


def _record(db, style, sample, photo, evidence, *, completion, observed, legacy, move, operation):
    previous_date = sample.completed_at if sample else None
    entered = style.node_enter_time if move else None
    if sample is None:
        sample = JbkWorkflowNode(
            style_id=style.id, node=PHOTO_SAMPLE, revision=0, entered_at=entered or completion,
            data={LEGACY_MARKER: True, "legacy_enter_time_known": entered is not None},
        )
        db.add(sample)
    elif legacy and sample.status == "pending":
        sample.entered_at = entered or completion
        sample.data = {**sample.data, "legacy_enter_time_known": entered is not None}
    sample.data = {**(sample.data or {}), PHOTO_SAMPLE_SOURCE: evidence}
    sample.revision += 1
    if legacy:
        sample.status, sample.completed_at, sample.actor = "passed", completion, ACTOR
        if move:
            sample.data = {**sample.data, "advanced_from_sample": True}
            if photo is None:
                photo = JbkWorkflowNode(style_id=style.id, node=PHOTO, revision=0)
                db.add(photo)
            photo.status, photo.entered_at, photo.clock_started_at = "active", completion, None
            photo.completed_at, photo.actor = None, None
            photo.data = {**(photo.data or {}), LEGACY_MARKER: True, "legacy_enter_time_known": True}
            style.current_node, style.node_enter_time = PHOTO, None
            style.local_updated_at = observed
    else:
        flow._complete(db, style, sample, ACTOR, completion)
        if operation == "completed":
            flow.activate(db, style, PHOTO, when=completion, parent=PHOTO_SAMPLE, clock=False)

    if legacy or operation == "corrected":
        tasks = update(JbkTask).where(
            JbkTask.style_no == style.style_no, JbkTask.node == PHOTO_SAMPLE, JbkTask.step.is_(None)
        )
        if not legacy:
            tasks = tasks.where(JbkTask.source_task_id.like("sys:v2:%"))
        if operation == "corrected":
            tasks = tasks.where(JbkTask.status == "已完成", JbkTask.done_at == previous_date)
        else:
            tasks = tasks.where(JbkTask.status.in_(flow.OPEN))
        db.execute(tasks.values(status="已完成", done_at=completion))

    db.add(JbkNodeLog(
        style_no=style.style_no, from_node=PHOTO_SAMPLE, to_node=PHOTO if move else PHOTO_SAMPLE,
        change_time=observed, source=PHOTO_SAMPLE_SOURCE, operator=ACTOR["id"],
        remark=json.dumps(evidence, ensure_ascii=False),
    ))


def sync_photo_samples(db, *, dry_run=True, style_nos=None, source_checks=None):
    settings = get_settings()
    if not dry_run and not settings.jinbankuai_write_enabled:
        raise RuntimeError("系统写入开关已关闭，未结算拍照样")
    path = Path(settings.jinbankuai_photo_sample_workbook)
    observed = datetime.now(timezone.utc)
    variants = read_arrivals(path, now=observed)
    by_code = defaultdict(list)
    known_codes = dict(db.execute(select(JbkStyle.id, JbkStyle.style_no).where(
        JbkStyle.brand_code == settings.brand_code,
    )).tuples().all())
    for style_id, style_no in known_codes.items():
        by_code[style_no.strip().upper()].append(style_id)
    matched = match_arrivals(variants, by_code)
    result = {"matched": 0, "missing_dates": 0, "completed": [], "corrected": [], "advanced": [], "skipped": []}
    if source_checks is not None:
        checked = None if style_nos is None else set(style_nos)
        source_checks.update(
            (code, "no_match")
            for style_id, code in known_codes.items()
            if style_id not in matched and not code.startswith("PENDING-") and (checked is None or code in checked)
        )
    if not matched:
        return result

    styles = select(JbkStyle).where(
        JbkStyle.id.in_(matched), JbkStyle.brand_code == settings.brand_code,
        JbkStyle.flow_status.in_(("进行中", "已完成")),
    ).order_by(JbkStyle.id)
    if style_nos is not None:
        styles = styles.where(JbkStyle.style_no.in_(style_nos))
    if not dry_run:
        lock_legacy_stock_sync(db)
        styles = styles.with_for_update().execution_options(populate_existing=True)
    candidates = list(db.scalars(styles))
    states = defaultdict(dict)
    for row in db.scalars(select(JbkWorkflowNode).where(
        JbkWorkflowNode.style_id.in_([style.id for style in candidates]),
        JbkWorkflowNode.node.in_((PHOTO_SAMPLE, FITTING_SAMPLE, PHOTO)),
    )):
        states[row.style_id][row.node] = row

    for style in candidates:
        if style.style_no != known_codes[style.id]:
            result["skipped"].append(style.style_no)
            continue
        result["matched"] += 1
        arrivals = complete_arrivals(matched[style.id])
        if not arrivals:
            result["missing_dates"] += 1
            if source_checks is not None:
                source_checks[style.style_no] = "missing_date"
            continue
        completion = max(arrivals, key=lambda entry: (entry.at, entry.precision == "datetime"))
        evidence = _evidence(path, arrivals, completion, observed)
        node_states = states[style.id]
        sample, photo = node_states.get(PHOTO_SAMPLE), node_states.get(PHOTO)
        previous = (sample.data or {}).get(PHOTO_SAMPLE_SOURCE) if sample else None
        if previous and datetime.fromisoformat(previous["observed_at"]) > observed:
            continue
        legacy = style.workflow_version == 1
        current = normalize_node(style.current_node)
        move = legacy and current == PHOTO_SAMPLE and style.flow_status == "进行中"
        if legacy:
            if (not move and current not in (PHOTO, VISUAL, *LATER_NODES)
                    or sample is not None and not (sample.data or {}).get(LEGACY_MARKER)
                    or move and photo is not None and (
                        photo.status != "pending" or not (photo.data or {}).get(LEGACY_MARKER))):
                result["skipped"].append(style.style_no)
                continue
            entered = style.node_enter_time if move else directory_entered_at(sample)
        else:
            if (style.workflow_version != flow.VERSION or sample is None
                    or sample.status not in ("active", "passed")
                    or flow.pending_start(db, style, PHOTO_SAMPLE, node_states=node_states)
                    or sample.status == "active" and flow.forward_blockers(db, style)):
                result["skipped"].append(style.style_no)
                continue
            entered = sample.entered_at
        if entered and completion.at.date() < entered.astimezone(LOCAL_ZONE).date():
            result["skipped"].append(style.style_no)
            continue

        operation = "completed"
        if sample is not None and sample.status == "passed":
            if not previous or (_values(previous) == _values(evidence) and not move):
                continue
            operation = "corrected" if _values(previous) != _values(evidence) else "completed"
        elif previous and evidence["completion_date"] <= previous["completion_date"]:
            result["skipped"].append(style.style_no)
            continue
        if not dry_run:
            _record(db, style, sample, photo, evidence, completion=completion.at, observed=observed,
                    legacy=legacy, move=move, operation=operation)
        item = {"style_no": style.style_no, "completion_date": evidence["completion_date"], "skus": len(arrivals)}
        result[operation].append(item)
        if move:
            result["advanced"].append(item)
    if source_checks is not None:
        source_checks.update(dict.fromkeys(result["skipped"], "needs_review"))
    return result
