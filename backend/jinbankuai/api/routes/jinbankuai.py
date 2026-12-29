"""进板块路由。

统一前缀 /api/jinbankuai，返回 {data, message}。
错误通过 HTTPException 抛出，detail 写业务原因。
"""

import csv
import io
import json
import stat
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, HTMLResponse, Response
from sqlalchemy.orm import Session

from jinbankuai.api.oplog import audit_context
from jinbankuai.api.routes.auth import TEST_PREFIX, can_view_all_tasks, current_user, picking_role, require_business_session
from jinbankuai.api.routes.auth import require_task_actor, require_workflow_event
from jinbankuai.api.schemas import (
    ActivityExecution,
    ActivityLogPage,
    ActivityModule,
    ApiResponse,
    WorkflowEventRequest,
    WorkflowAdoptRequest,
    ArchiveCandidateItem,
    ArchiveGapResult,
    ArchiveSaveRequest,
    ArchiveSaveResult,
    ArrivalDiffItem,
    BatchNodeRequest,
    BatchStepRequest,
    BindStyleRequest,
    BindStyleResult,
    BuyerConfirmRequest,
    BuyerConfirmResult,
    BuyerLinkItem,
    BuyerSelectionStatItem,
    BuyerSourceDetail,
    BuyerSourceItem,
    BuyerStatItem,
    BuyerSubmissionSaveRequest,
    BuyerSubmissionSubmitRequest,
    BuyerSubmissionUpdateRequest,
    ClaimLogItem,
    ClaimResult,
    DepartmentItem,
    DocumentUpsertRequest,
    FlowDefinition,
    FlowNodeDef,
    MissingItem,
    MissingSummary,
    NodeLogItem,
    NodeMoveRequest,
    NodeStatItem,
    PageData,
    PersonItem,
    FlowOwnerContactPage,
    PickingDecisionItem,
    PickingDecisionRequest,
    PickingDecisionResult,
    PickingNodeResult,
    PickingOperationsCancelRequest,
    PickingOperationsCancelled,
    PickingOperationsMark,
    PickingOperationsRequest,
    PickingRequestResult,
    PricingProductItem,
    ProductArchiveInfo,
    PurchaseOrderItem,
    ReleaseClaimRequest,
    SelectionItem,
    StepOwnersRequest,
    StepOwnersResult,
    StepUpdateRequest,
    StyleDetail,
    StyleItem,
    StyleTimelineData,
    SupplierOption,
    TaskAssigneeOption,
    TaskBusiness,
    TaskCompleteRequest,
    TaskItem,
    TaskLinkStepRequest,
    TaskScope,
    TaskStepPage,
    TaskStepRow,
)
from jinbankuai.config import get_settings
from jinbankuai.domain.flow import (
    DOCUMENTS,
    NODE_BY_NAME,
    NODE_BY_NO,
    STEP_BY_CODE,
    find_step,
    normalize_node,
    steps_of,
)
from jinbankuai.storage import jinbankuai_repository as repo
from jinbankuai.storage import archive, buyer_submission, meeting_workflow, pricing_catalog, product_archive, style_images, suppliers, task_open
from jinbankuai.storage.activity_log import list_activity, record_applied_item
from jinbankuai.storage.db import get_db
from jinbankuai.storage.models import JbkNodeLog, JbkStyle
from storage.us3_image_storage import UCloudUS3ImageStorage, US3ImageStorageError

TERMINAL_NODE = "入库上架"

router = APIRouter()


def _operator(request: Request) -> str | None:
    """操作人取登录 session，不接受浏览器传名字。"""
    user = current_user(request)
    return (user or {}).get("name") or (user or {}).get("open_id")


def _require_login(request: Request) -> dict:
    return require_business_session(request)


def _require_task_supervisor(user: dict) -> None:
    if not can_view_all_tasks(user):
        raise HTTPException(status_code=403, detail="当前账号只能查看自己的待办")


def _task_view_assignee(request: Request, scope: TaskScope, assignee_open_id: str | None) -> str | None:
    user = _require_login(request)
    if scope == "mine" and assignee_open_id is None:
        return user["open_id"]
    _require_task_supervisor(user)
    if scope == "all" and assignee_open_id is None:
        return None
    if scope == "person" and assignee_open_id is not None:
        return assignee_open_id
    raise HTTPException(status_code=422, detail="仅在指定人员视角时传入人员 ID")


def _require_write() -> None:
    """写入开关：默认关闭，数据以飞书为准；打开后系统内操作才生效。"""
    if not get_settings().jinbankuai_write_enabled:
        raise HTTPException(
            status_code=403,
            detail="写入功能未启用：当前以飞书为准，系统只读。需要时设置 JINBANKUAI_WRITE_ENABLED=true",
        )


def _page(items, total, page, page_size):
    return ApiResponse(data=PageData(items=items, total=total, page=page, page_size=page_size))


@router.get(
    "/archive-gaps",
    response_model=ApiResponse[ArchiveGapResult],
    summary="建档缺项清单：成本/材质/工厂货号/图片",
)
def archive_gaps(only_multi: bool = Query(False, description="只看缺 2 项及以上的"), db: Session = Depends(get_db)):
    """按 4 个必填项扫全部款。必填口径由用户定，不在这里改。"""
    data = archive.scan_gaps(db, only_multi=only_multi)
    return ApiResponse(data=ArchiveGapResult(**data))


@router.get("/styles", response_model=ApiResponse[PageData[StyleItem]], summary="款进度列表")
def list_styles(
    node: str | None = Query(None, description="当前节点"),
    status: str | None = Query(None, description="流程状态"),
    owner: str | None = Query(None, description="当前环节显示的负责人姓名（精确匹配）"),
    style_no: str | None = Query(None, description="款号模糊搜索"),
    permanent_style_id: str | None = Query(
        None, description="永久身份号：建档前没有正式款号，用这个定位"
    ),
    archived: bool | None = Query(
        None, description="true=只看已建档，false=只看建档前（占位款），不传就全部"
    ),
    workflow_version: Literal["1", "2"] = Query("2", description="流程版本：2 新流程（默认），1 历史流程"),
    exclude_picking: bool = Query(False, description="排除当前处于买手选款或商品组选款的款"),
    overdue: bool = Query(False, description="只看超期"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    db: Session = Depends(get_db),
):
    items, total = repo.list_styles(
        # 旧节点名归一：前端、书签、飞书同步可能还在传「正式建档」
        db, node=normalize_node(node), status=status, owner=owner, style_no=style_no,
        permanent_style_id=permanent_style_id, archived=archived, exclude_picking=exclude_picking,
        workflow_version=int(workflow_version), overdue_only=overdue, page=page, page_size=page_size,
    )
    return _page(items, total, page, page_size)


@router.get("/pricing-products", response_model=ApiResponse[PageData[PricingProductItem]], summary="已通过建档的定价产品清单")
def list_pricing_products(
    pricing_status: Literal["all", "unpriced", "priced"] = "all",
    style_no: str | None = Query(None, min_length=1, max_length=32, description="完整款号，精确匹配"),
    permanent_style_id: str | None = Query(None, min_length=1, max_length=64, description="永久身份号，精确匹配"),
    page: int = Query(1, ge=1, le=2147483647),
    page_size: int = Query(20, ge=1, le=200),
    db: Session = Depends(get_db),
):
    if style_no is not None and permanent_style_id is not None:
        raise HTTPException(status_code=422, detail="款号和永久身份号只能选择一个筛选")
    items, total = pricing_catalog.list_products(
        db, pricing_status=pricing_status, style_no=style_no,
        permanent_style_id=permanent_style_id, page=page, page_size=page_size,
    )
    return _page(items, total, page, page_size)


def _require_style(db: Session, style_no: str) -> JbkStyle:
    # style_no 参数既可以是款号，也可以是永久身份号（建档前只有 UUID）
    style = repo.get_style(db, style_no)
    if style is None:
        raise HTTPException(status_code=404, detail=f"没有找到款号 {style_no}")
    return style


def _style_progress(db: Session, style: JbkStyle, *, include_images: bool, node_states=None, workflow_nodes=None):
    timeline = repo.build_timeline(db, style, node_states=node_states, workflow_nodes=workflow_nodes)
    items, _ = repo.list_styles(
        db, style_no=style.style_no, exact_style_no=True, include_canceled=True, page=1, page_size=1,
        include_images=include_images,
    )
    cur = items[0] if items else None
    if cur and style.flow_status not in ("已完成", "已取消"):
        current_node = normalize_node(style.current_node)
        for item in timeline:
            if item["node_name"] == current_node and not item.get("migration_pending"):
                item.update(owner=cur["owner"], owners=cur["owners"])
                break
    return cur, timeline


@router.get("/styles/{style_no}/timeline", response_model=ApiResponse[StyleTimelineData], summary="商品进度流程总览")
def get_style_timeline(style_no: str, db: Session = Depends(get_db)):
    style = _require_style(db, style_no)
    cur, timeline = _style_progress(db, style, include_images=False)
    return ApiResponse(data=StyleTimelineData(
        style=StyleItem(**(cur or {"style_no": style.style_no})), timeline=timeline,
    ))


@router.get("/styles/{style_no}", response_model=ApiResponse[StyleDetail], summary="款详情 + 时间线")
def get_style(style_no: str, db: Session = Depends(get_db)):
    from jinbankuai.sync_scheduler import get_style_source_checks

    style = _require_style(db, style_no)
    style_no = style.style_no
    node_states = meeting_workflow.states(db, style.id)
    workflow_snapshot = meeting_workflow.snapshot(db, style, node_states=node_states)
    cur, timeline = _style_progress(
        db, style, include_images=True, node_states=node_states, workflow_nodes=workflow_snapshot["nodes"],
    )
    backflows = repo.build_backflows(db, style_no)
    task_rows, _, _ = repo.list_tasks(db, style_no=style_no, page_size=200)

    missing = []
    if cur:
        if cur["cost"] is None:
            missing.append("成本")
        if not cur["inner_no"]:
            missing.append("内部货号")
        if not cur["factory"]:
            missing.append("工厂")
        if not cur["buyer"]:
            missing.append("买手")

    tasks = []
    for row in task_rows:
        task = row["task"]
        tasks.append(TaskItem(
            task_id=task.id, style_no=task.style_no, node=task.node, role=task.role, owner=row["owner"],
            owners=row["owners"], status=task.status, created_at_task=task.created_at_task,
            done_at=task.done_at, hours=task.hours, business_status=row["business_status"],
            is_actionable=row["is_actionable"], node_no=row["node_no"],
        ))

    detail = StyleDetail(
        workflow=workflow_snapshot,
        source_checks=get_style_source_checks(style_no, db=db),
        style=StyleItem(**(cur or {"style_no": style_no})),
        timeline=timeline,
        backflows=backflows,
        tasks=tasks,
        missing=missing,
        selection=repo.get_selection_by_style_no(db, style_no),
        basic_info=repo.get_basic_info(db, style_no),
    )
    return ApiResponse(data=detail)


@router.get(
    "/tasks/link-candidates",
    response_model=ApiResponse[dict],
    summary="还需要人工关联小步骤的历史任务",
)
def list_link_candidates(
    request: Request,
    node: str | None = Query(None, description="只看某个环节"),
    scope: TaskScope = Query("mine"),
    assignee_open_id: str | None = Query(None, min_length=1, max_length=64, pattern=r"^[^\s\x00]+$"),
    limit: int = Query(200, ge=1, le=1000),
    db: Session = Depends(get_db),
):
    """用户 2026-11-16：历史任务没有真实步骤关联时，给人工核对的入口。

    只列多步骤节点、且任务自己没挂步骤的那些；单/零步骤节点不需要关联。
    """
    assignee = _task_view_assignee(request, scope, assignee_open_id)
    rows = repo.list_step_link_candidates(db, node=node, assignee_open_id=assignee, limit=limit)
    return ApiResponse(data={"items": rows, "total": len(rows)})


@router.post(
    "/tasks/{task_id}/step",
    response_model=ApiResponse[dict],
    summary="人工把历史任务关联到真实小步骤",
)
def link_task_step(
    task_id: int,
    body: TaskLinkStepRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """只能补空着的关联，不能改已有真实关联（用户 2026-11-16）。

    不按负责人或名字猜，不复制任务，不覆盖历史，也不推进流程。
    """
    _require_login(request)
    _require_write()
    data = repo.link_task_step(
        db,
        task_id=task_id,
        step_code=body.step_code,
        operator=_operator(request),
        reason=body.reason,
    )
    if data.get("reason") == "task_not_found":
        raise HTTPException(status_code=404, detail=f"没有这个任务 {task_id}")
    if data.get("reason") == "unknown_step":
        raise HTTPException(status_code=404, detail=f"没有这个小步骤 {body.step_code}")
    if data.get("reason") == "already_linked":
        raise HTTPException(
            status_code=409,
            detail=f"这个任务已经关联到「{data.get('current_step')}」，不能覆盖已有真实关联",
        )
    if data.get("reason") == "step_node_mismatch":
        raise HTTPException(
            status_code=400,
            detail=f"这个步骤属于「{data.get('step_node')}」，任务在「{data.get('task_node')}」，不能跨环节关联",
        )
    return ApiResponse(data=data)


@router.get("/tasks/assignees", response_model=ApiResponse[list[TaskAssigneeOption]], summary="可查看待办的人员")
def list_task_assignees(request: Request, db: Session = Depends(get_db)):
    _require_task_supervisor(_require_login(request))
    return ApiResponse(data=[TaskAssigneeOption(**row) for row in repo.list_task_assignees(db)])


@router.get(
    "/tasks/by-step",
    response_model=ApiResponse[TaskStepPage],
    summary="待办逐行（按真实小步骤）",
)
def list_tasks_by_step(
    request: Request,
    response: Response,
    view: Literal["active", "overdue", "review"] | None = Query(
        None,
        description="active=进行中（含超期）；overdue=超期；review=只读历史待核对。不传是全部状态",
    ),
    owner: str | None = Query(None, description="按负责人名过滤"),
    scope: TaskScope = Query("mine", description="mine=本人，all=全员，person=指定人员"),
    assignee_open_id: str | None = Query(None, min_length=1, max_length=64, pattern=r"^[^\s\x00]+$",
                                         description="指定人员视角的飞书 open_id"),
    style_no: str | None = Query(None, description="精确款号或永久身份号"),
    node_no: str | None = Query(None, max_length=8, description="筛选一个现行环节"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    db: Session = Depends(get_db),
):
    """一个真实任务一行，按当前登录账号或授权的人员范围过滤。"""
    response.headers["Cache-Control"] = "private, no-store"
    assignee = _task_view_assignee(request, scope, assignee_open_id)
    valid_nodes = {repo.LEGACY_TASK_GROUP, *(node.no for node in repo.task_summary_nodes())}
    if node_no is not None and node_no not in valid_nodes:
        raise HTTPException(status_code=422, detail="该环节不在当前待办范围内")
    rows, total, node_counts = repo.list_task_rows(
        db, view=view, owner=owner, assignee_open_id=assignee, style_no=style_no,
        node_no=node_no, page=page, page_size=page_size, include_private_entries=True,
    )
    return ApiResponse(
        data=TaskStepPage(
            items=[TaskStepRow(**r) for r in rows],
            total=total,
            page=page,
            page_size=page_size,
            view=view,
            scope=scope,
            assignee_open_id=assignee,
            node_no=node_no,
            node_counts=node_counts,
            base_from_node_no=repo.TASK_BASE_FROM_NODE_NO,
        )
    )


@router.get("/tasks", response_model=ApiResponse[PageData[TaskItem]], summary="我的待办")
def list_tasks(
    request: Request,
    response: Response,
    owner: str | None = Query(None),
    scope: TaskScope = Query("mine", description="mine=本人，all=全员，person=指定人员"),
    assignee_open_id: str | None = Query(None, min_length=1, max_length=64, pattern=r"^[^\s\x00]+$",
                                         description="指定人员视角的飞书 open_id"),
    status: str | None = Query(None, description="原始状态等值查询；传了 view 时不要传，会 400"),
    style_no: str | None = Query(None),
    view: Literal["active", "overdue"] | None = Query(
        None,
        description="active=进行中（含超期）；overdue=只看超期。不传就是旧的原始状态查询",
    ),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    db: Session = Depends(get_db),
):
    if view is not None and status is not None:
        raise HTTPException(
            status_code=400,
            detail="view 和 status 不能同时传：view 按业务状态筛，status 按原始状态筛，混用会让人搞不清看到的是什么",
        )
    response.headers["Cache-Control"] = "private, no-store"
    assignee = _task_view_assignee(request, scope, assignee_open_id)
    rows, total, applied = repo.list_tasks(
        db, owner=owner, assignee_open_id=assignee, status=status, style_no=style_no, view=view,
        page=page, page_size=page_size, include_private_entries=True,
    )
    perm = repo.permanent_map(db, [r["task"].style_no for r in rows])
    items = []
    for r in rows:
        t = r["task"]
        items.append(
            TaskItem(
                task_id=t.id, style_no=t.style_no, node=t.node, role=t.role, owner=r["owner"],
                owners=r["owners"], status=t.status, created_at_task=t.created_at_task,
                done_at=t.done_at, hours=t.hours,
                permanent_style_id=r["permanent_style_id"] or perm.get(t.style_no),
                business=TaskBusiness(**r["business"]),
                business_status=r["business_status"],
                is_actionable=r["is_actionable"],
                is_overdue=r["is_overdue"],
                standard_hours=r["standard_hours"],
                stay_hours=r["stay_hours"],
                overdue_hours=r["overdue_hours"],
                enter_at=r["enter_at"],
                node_no=r["node_no"],
            )
        )
    data = _page(items, total, page, page_size)
    data.data.view = applied
    return data


@router.post("/tasks/{task_id}/complete", response_model=ApiResponse[TaskItem], summary="完成任务")
def complete_task(
    task_id: int, body: TaskCompleteRequest, request: Request, db: Session = Depends(get_db)
):
    actor = _require_login(request)
    _require_write()
    require_task_actor(db, task_id, actor)
    try:
        task = repo.complete_task(db, task_id, body.result, body.remark, operator=_operator(request) or "")
    except repo.TaskCompletionConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if task is None:
        raise HTTPException(status_code=404, detail=f"任务 {task_id} 不存在")
    return ApiResponse(data=TaskItem(
        task_id=task.id, style_no=task.style_no, node=task.node, role=task.role,
        owner=task.owner, owners=task.owners or [], status=task.status,
        created_at_task=task.created_at_task, done_at=task.done_at, hours=task.hours,
    ))


@router.post("/styles/batch/node", response_model=ApiResponse[dict], summary="批量推进或打回")
def batch_move_node(body: BatchNodeRequest, request: Request, db: Session = Depends(get_db)):
    _require_login(request)
    _require_write()
    node = normalize_node(body.node)
    if node not in NODE_BY_NAME:
        raise HTTPException(status_code=400, detail=f"未知节点 {body.node}")
    if body.action == "rollback" and not body.remark.strip():
        raise HTTPException(status_code=400, detail="打回必须填写原因")

    now = datetime.now(timezone.utc)
    updated = 0
    failed: list[dict] = []
    for no in body.style_nos:
        style = repo.get_style(db, no)
        if style is None:
            failed.append({"style_no": no, "reason": "款不存在"})
            continue
        conflict = task_open.node_move_error(db, style, node)
        if conflict:
            failed.append({"style_no": no, "reason": conflict})
            continue
        db.add(
            JbkNodeLog(
                style_no=style.style_no,
                from_node=style.current_node,
                to_node=node,
                change_time=now,
                source="manual",
                operator=_operator(request),
                remark=body.remark or ("推进" if body.action == "advance" else "打回"),
            )
        )
        style.current_node = node
        style.node_enter_time = now
        style.local_updated_at = now
        updated += 1
    db.commit()
    return ApiResponse(data={"updated": updated, "failed": failed})


@router.post("/styles/batch/step", response_model=ApiResponse[dict], summary="批量确认动作")
def batch_update_step(body: BatchStepRequest, request: Request, db: Session = Depends(get_db)):
    user = _require_login(request)
    _require_write()
    node = normalize_node(body.node)
    if node not in NODE_BY_NAME:
        raise HTTPException(status_code=400, detail=f"未知节点 {body.node}")
    if body.step not in {s.name for s in steps_of(node)}:
        raise HTTPException(status_code=400, detail=f"「{node}」没有动作 {body.step}")

    updated = 0
    failed: list[dict] = []
    for no in body.style_nos:
        style = repo.get_style(db, no)
        if style is None:
            failed.append({"style_no": no, "reason": "款不存在"})
            continue
        try:
            repo.upsert_step(
                db, style_no=style.style_no, node=node, step=body.step, status=body.status,
                operator=_operator(request), remark=body.remark or None,
            )
        except repo.TaskCompletionConflict as exc:
            failed.append({"style_no": no, "reason": str(exc)})
            continue
        record_applied_item(db, actor=user, style=style, node=node, step=body.step, status=body.status,
                            action="step.applied", path=request.url.path)
        updated += 1
    db.commit()
    return ApiResponse(data={"updated": updated, "failed": failed})


@router.post("/styles/{style_no}/node", response_model=ApiResponse[dict], summary="推进或打回节点")
def move_node(
    style_no: str, body: NodeMoveRequest, request: Request, db: Session = Depends(get_db)
):
    _require_login(request)
    _require_write()
    style = repo.get_style(db, style_no)
    if style is None:
        raise HTTPException(status_code=404, detail=f"没有找到款号 {style_no}")
    if body.action == "rollback" and not body.remark.strip():
        raise HTTPException(status_code=400, detail="打回必须填写原因")

    node = normalize_node(body.node)
    if node not in NODE_BY_NAME:
        raise HTTPException(status_code=400, detail=f"未知节点 {body.node}")
    audit_context(request, style_id=style.id, node=node)
    conflict = task_open.node_move_error(db, style, node)
    if conflict:
        raise HTTPException(status_code=409, detail=conflict)
    old = style.current_node
    now = datetime.now(timezone.utc)
    style.current_node = node
    style.node_enter_time = now
    style.local_updated_at = now
    # 到达上架节点不代表已有实物可售证据，不能直接完成整款。
    style.flow_status = "进行中"
    db.add(
        JbkNodeLog(
            style_no=style.style_no,
            from_node=old,
            to_node=node,
            change_time=now,
            source="manual",
            operator=_operator(request),
            remark=body.remark or ("推进" if body.action == "advance" else "打回"),
        )
    )
    db.commit()
    return ApiResponse(
        data={"style_no": style_no, "current_node": node, "flow_status": style.flow_status}
    )


@router.post("/styles/{style_no}/step", response_model=ApiResponse[dict], summary="更新节点内动作")
def update_step(
    style_no: str, body: StepUpdateRequest, request: Request, db: Session = Depends(get_db)
):
    _require_login(request)
    _require_write()
    style = repo.get_style(db, style_no)
    if style is None:
        raise HTTPException(status_code=404, detail=f"没有找到款号 {style_no}")
    # 兼容旧提交：动作挪了节点（三方审版独立）或改了名，都落回定义里的位置
    step_def = find_step(body.node, body.step)
    if step_def is None:
        node = normalize_node(body.node)
        if node not in NODE_BY_NAME:
            raise HTTPException(status_code=400, detail=f"未知节点 {body.node}")
        raise HTTPException(status_code=400, detail=f"「{node}」没有动作 {body.step}")
    node, step_name_value = step_def.node, step_def.name
    audit_context(request, style_id=style.id, node=node, step=step_name_value, status=body.status)
    try:
        row = repo.upsert_step(
            db, style_no=style.style_no, node=node, step=step_name_value, status=body.status,
            operator=_operator(request), remark=body.remark or None,
        )
    except repo.TaskCompletionConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    db.commit()
    return ApiResponse(
        data={
            "style_no": style_no,
            "node": node,
            "step": step_name_value,
            "status": row.status,
            "done_at": row.done_at,
        }
    )


@router.post(
    "/styles/{style_no}/document", response_model=ApiResponse[dict], summary="登记单据"
)
def upsert_document(
    style_no: str, body: DocumentUpsertRequest, request: Request, db: Session = Depends(get_db)
):
    _require_login(request)
    _require_write()
    style = repo.get_style(db, style_no)
    if style is None:
        raise HTTPException(status_code=404, detail=f"没有找到款号 {style_no}")

    node = next((d.node for d in DOCUMENTS if d.code == body.doc_type), None)
    audit_context(request, style_id=style.id, node=node)
    row = repo.upsert_document(
        db,
        style_no=style.style_no,
        doc_type=body.doc_type,
        doc_no=body.doc_no,
        data=body.data,
        operator=_operator(request),
    )
    db.commit()
    return ApiResponse(
        data={"style_no": style_no, "doc_type": row.doc_type, "doc_no": row.doc_no}
    )


def _read_csv_rows(file: UploadFile) -> list[dict]:
    """CSV 导入统一入口：UTF-8（兼容 Excel 的 BOM）。"""
    raw = file.file.read()
    text = raw.decode("utf-8-sig")
    return [
        {(k or "").strip(): (v or "").strip() for k, v in row.items()}
        for row in csv.DictReader(io.StringIO(text))
    ]


@router.post("/import/steps", response_model=ApiResponse[dict], summary="CSV 批量导入动作状态")
def import_steps(
    request: Request, file: UploadFile = File(...), db: Session = Depends(get_db)
):
    user = _require_login(request)
    _require_write()
    rows = _read_csv_rows(file)
    updated = 0
    failed: list[dict] = []
    for idx, row in enumerate(rows, start=2):
        style_no = row.get("style_no", "")
        node = normalize_node(row.get("node"))
        step = row.get("step", "")
        status = row.get("status") or "已完成"
        if not style_no or node not in NODE_BY_NAME:
            failed.append({"row": idx, "style_no": style_no, "reason": "款号或节点不合法"})
            continue
        if step not in {s.name for s in steps_of(node)}:
            failed.append({"row": idx, "style_no": style_no, "reason": f"节点 {node} 没有动作 {step}"})
            continue
        if status not in ("待处理", "已完成", "跳过"):
            failed.append({"row": idx, "style_no": style_no, "reason": f"状态 {status} 不合法"})
            continue
        style = repo.get_style(db, style_no)
        if style is None:
            failed.append({"row": idx, "style_no": style_no, "reason": "款不存在"})
            continue
        try:
            applied = repo.upsert_step(
                db, style_no=style.style_no, node=node, step=step, status=status,
                operator=_operator(request), remark=row.get("remark") or None,
            )
        except repo.TaskCompletionConflict as exc:
            failed.append({"row": idx, "style_no": style_no, "reason": str(exc)})
            continue
        record_applied_item(db, actor=user, style=style, node=applied.node, step=applied.step, status=applied.status,
                            action="step.applied", path=request.url.path)
        updated += 1
    db.commit()
    return ApiResponse(data={"updated": updated, "failed": failed})


@router.post("/import/documents", response_model=ApiResponse[dict], summary="CSV 批量导入单据")
def import_documents(
    request: Request, file: UploadFile = File(...), db: Session = Depends(get_db)
):
    user = _require_login(request)
    _require_write()
    rows = _read_csv_rows(file)
    document_nodes = {d.code: d.node for d in DOCUMENTS}
    updated = 0
    failed: list[dict] = []
    for idx, row in enumerate(rows, start=2):
        style_no = row.get("style_no", "")
        doc_type = row.get("doc_type", "").upper()
        if not style_no or doc_type not in document_nodes:
            failed.append({"row": idx, "style_no": style_no, "reason": "款号或单据类型不合法"})
            continue
        style = repo.get_style(db, style_no)
        if style is None:
            failed.append({"row": idx, "style_no": style_no, "reason": "款不存在"})
            continue
        data = None
        if row.get("data_json"):
            try:
                data = json.loads(row["data_json"])
            except json.JSONDecodeError:
                failed.append({"row": idx, "style_no": style_no, "reason": "data_json 不是合法 JSON"})
                continue
        repo.upsert_document(
            db,
            style_no=style.style_no,
            doc_type=doc_type,
            doc_no=row.get("doc_no") or None,
            data=data,
            operator=_operator(request),
        )
        record_applied_item(db, actor=user, style=style, node=document_nodes[doc_type],
                            action="document.applied", path=request.url.path)
        updated += 1
    db.commit()
    return ApiResponse(data={"updated": updated, "failed": failed})


@router.post("/import/styles", response_model=ApiResponse[dict], summary="CSV 批量改节点/负责人")
def import_styles(
    request: Request, file: UploadFile = File(...), db: Session = Depends(get_db)
):
    user = _require_login(request)
    _require_write()
    rows = _read_csv_rows(file)
    updated = 0
    failed: list[dict] = []
    for idx, row in enumerate(rows, start=2):
        style_no = row.get("style_no", "")
        style = repo.get_style(db, style_no) if style_no else None
        if style is None:
            failed.append({"row": idx, "style_no": style_no, "reason": "款不存在"})
            continue

        entered_at = None
        if row.get("node_enter_time"):
            try:
                entered_at = datetime.fromisoformat(row["node_enter_time"])
            except ValueError:
                failed.append({"row": idx, "style_no": style_no, "reason": "node_enter_time 格式不对"})
                continue

        node_raw = row.get("current_node")
        if node_raw:
            node = normalize_node(node_raw)
            if node not in NODE_BY_NAME:
                failed.append({"row": idx, "style_no": style_no, "reason": f"未知节点 {node_raw}"})
                continue
            if node != style.current_node:
                conflict = task_open.node_move_error(db, style, node)
                if conflict:
                    failed.append({"row": idx, "style_no": style_no, "reason": conflict})
                    continue
                now = datetime.now(timezone.utc)
                db.add(
                    JbkNodeLog(
                        style_no=style.style_no,
                        from_node=style.current_node,
                        to_node=node,
                        change_time=now,
                        source="import",
                        operator=_operator(request),
                        remark=row.get("remark") or "CSV 导入",
                    )
                )
                style.current_node = node
                style.node_enter_time = now
                style.local_updated_at = now

        if row.get("owner"):
            style.owner = row["owner"]
        if entered_at is not None:
            style.node_enter_time = entered_at
        if row.get("owner") or entered_at is not None:
            record_applied_item(db, actor=user, style=style, node=style.current_node,
                                action="style.applied", path=request.url.path)
        updated += 1
    db.commit()
    return ApiResponse(data={"updated": updated, "failed": failed})


@router.get(
    "/styles/{style_no}/logs",
    response_model=ApiResponse[list[NodeLogItem]],
    summary="节点变更审计",
)
def style_logs(
    style_no: str, limit: int = Query(50, ge=1, le=200), db: Session = Depends(get_db)
):
    return ApiResponse(data=[NodeLogItem(**i) for i in repo.list_node_logs(db, style_no, limit)])


@router.get("/missing", response_model=ApiResponse[PageData[MissingItem]], summary="缺项清单")
def list_missing(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    db: Session = Depends(get_db),
):
    items, total = repo.list_missing(db, page=page, page_size=page_size)
    return _page([MissingItem(**i) for i in items], total, page, page_size)


@router.get("/missing/summary", response_model=ApiResponse[MissingSummary], summary="缺项分组统计")
def missing_summary(db: Session = Depends(get_db)):
    return ApiResponse(data=repo.missing_summary(db))


@router.get("/purchase-orders", response_model=ApiResponse[PageData[PurchaseOrderItem]], summary="采购单列表")
def list_po(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    brand: str | None = Query(None, description="品牌：千百度女鞋 / 伊伴 / 笑脸 / 烟斗"),
    style_no: str | None = Query(
        None, description="当前正式款号，精确匹配；传了就返回该款全部采购单（含补单）"
    ),
    db: Session = Depends(get_db),
):
    """款详情查这个款的采购单：首单、补单、同款多颜色都给，商品已完成也不截断。

    不传 style_no 就是原来的全库列表，行为和以前一样。
    显式传空串直接 400，免得误退成全库查询。
    """
    if style_no is not None and not style_no.strip():
        raise HTTPException(status_code=400, detail="style_no 不能为空，要查全库就别传这个参数")
    items, total = repo.list_purchase_orders(
        db,
        page=page,
        page_size=page_size,
        brand=brand,
        style_no=style_no.strip() if style_no else None,
    )
    return _page([PurchaseOrderItem(**i) for i in items], total, page, page_size)


@router.get("/purchase-orders/{po_no}/diff", response_model=ApiResponse[list[ArrivalDiffItem]], summary="到货差异")
def po_diff(po_no: str, db: Session = Depends(get_db)):
    rows = repo.list_arrival_diffs(db, po_no)
    return ApiResponse(data=[ArrivalDiffItem(
        po_no=r.po_no, style_no=r.style_no, po_qty=r.po_qty,
        arrived_qty=r.arrived_qty, diff_qty=r.diff_qty, diff_type=r.diff_type,
    ) for r in rows])


@router.get("/stats/nodes", response_model=ApiResponse[list[NodeStatItem]], summary="节点耗时统计")
def stats_nodes(db: Session = Depends(get_db)):
    return ApiResponse(data=[NodeStatItem(**i) for i in repo.node_stats(db)])


@router.get("/stats/buyer", response_model=ApiResponse[list[BuyerStatItem]], summary="买手转化")
def stats_buyer(db: Session = Depends(get_db)):
    return ApiResponse(data=[BuyerStatItem(**i) for i in repo.buyer_stats(db)])


@router.get(
    "/stats/buyer-selection",
    response_model=ApiResponse[list[BuyerSelectionStatItem]],
    summary="买手战绩（选款表）",
)
def stats_buyer_selection(db: Session = Depends(get_db)):
    return ApiResponse(data=[BuyerSelectionStatItem(**i) for i in repo.buyer_selection_stats(db)])


@router.get(
    "/departments", response_model=ApiResponse[list[DepartmentItem]], summary="飞书部门"
)
def list_departments(db: Session = Depends(get_db)):
    return ApiResponse(data=[DepartmentItem(**d) for d in repo.list_departments(db)])


@router.get(
    "/selections",
    response_model=ApiResponse[PageData[SelectionItem]],
    summary="买手选款（01–07 前置）",
)
def list_selections(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    q: str | None = Query(None, description="工厂货号/买手/款号"),
    approval: str | None = Query(None, description="一级审批：通过 / 不通过 / 暂定"),
    data_status: str | None = Query(None, description="资料状态：备选款 / 资料完整 / 待核对"),
    db: Session = Depends(get_db),
):
    items, total = repo.list_selections(
        db, page=page, page_size=page_size, q=q, approval=approval, data_status=data_status
    )
    return _page([SelectionItem(**i) for i in items], total, page, page_size)


@router.get(
    "/selections/{permanent_style_id}",
    response_model=ApiResponse[SelectionItem],
    summary="按永久身份号查选款资料",
)
def get_selection(permanent_style_id: str, db: Session = Depends(get_db)):
    item = repo.get_selection(db, permanent_style_id)
    if item is None:
        raise HTTPException(status_code=404, detail="该身份号没有选款资料")
    return ApiResponse(data=SelectionItem(**item))


@router.get("/persons", response_model=ApiResponse[list[PersonItem]], summary="飞书人员")
def list_persons(
    q: str | None = Query(None, pattern=r"^[^\x00]*$", description="按姓名、拼音及首字母、职务或部门搜索"),
    department_id: str | None = Query(None, description="按主部门筛选"),
    open_id: str | None = Query(None, min_length=1, max_length=64, description="按人员 open_id 精确查找"),
    job_title: str | None = Query(None, min_length=1, max_length=256, description="按飞书职务精确筛选"),
    db: Session = Depends(get_db),
):
    return ApiResponse(
        data=[PersonItem(**p) for p in repo.list_persons(
            db, q=q, department_id=department_id, open_id=open_id, job_title=job_title,
        )],
    )


# ---------- 买手资料包 ----------


@router.get("/buyer-sources", response_model=ApiResponse[PageData[BuyerSourceItem]], summary="买手待选列表")
def list_buyer_sources(
    request: Request,
    status: str | None = Query(None, description="table_source_review / missing_image_review / source_excluded"),
    active: bool | None = Query(None, description="只看有效来源"),
    selection_status: Literal["all", "selected", "pending"] = Query(
        "all",
        description="选款分类：all 全部 / selected 已有同意记录 / pending 还没有；"
        "判定依据是持久化的 decision=accept，不看永久身份号或建档状态",
    ),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    db: Session = Depends(get_db),
):
    """待选款列表，可按选款结论分类。

    分类在数据库里 count/offset/limit 之前执行，total 是筛选后的来源条数。
    无效的 selection_status 由 Literal 校验直接 422，不会被当成全部。
    """
    user = _require_login(request)
    items, total = repo.list_buyer_sources(
        db,
        include_operations=picking_role(user) is not None,
        status=status,
        active=active,
        selection_status=selection_status,
        page=page,
        page_size=page_size,
    )
    data = _page([BuyerSourceItem(**i) for i in items], total, page, page_size)
    data.data.selection_status = selection_status
    return data


@router.get(
    "/product-archive/{style_no}",
    response_model=ApiResponse[ProductArchiveInfo],
    summary="按款号从商品档案取资料（建档带出用）",
)
def get_product_archive(style_no: str, db: Session = Depends(get_db)):
    """建档表单的「从商品档案拿数据」按钮。

    能带出工厂货号、材质、工厂、品牌、品名；成本商品档案里没有，取不到就空着。
    """
    data = product_archive.lookup(style_no, db=db)
    return ApiResponse(data=ProductArchiveInfo(**data))


@router.get(
    "/archive-candidates/{source_key}/prefill",
    response_model=ApiResponse[dict],
    summary="从候选一键建档的预填数据",
)
def archive_prefill(source_key: str, db: Session = Depends(get_db)):
    """把建档要填的东西一次给全：身份号、版本、图片、商品档案资料。

    保存时把 `submit` 那几项原样回传给 `POST /styles/{style_no}/archive`。
    """
    data = repo.build_archive_prefill(db, source_key=source_key)
    if data is None:
        raise HTTPException(status_code=404, detail="没有这个候选来源")
    return ApiResponse(data=data)


def _archive_draft(style_no, request, db):
    from jinbankuai.storage.feishu_materials import get_draft
    _require_login(request)
    data = get_draft(db, style_no)
    if data is None:
        raise HTTPException(404, "未找到这个货号的建档预填")
    if data.get("factory_conflict"):
        raise HTTPException(409, "原建档表与资料收集的当前工厂不一致，请核对新工厂后重新准备建档资料。")
    return data


@router.get("/archive-drafts/{style_no}", response_model=ApiResponse[dict], summary="按货号读建档预填")
def archive_draft(style_no: str, request: Request, response: Response, db: Session = Depends(get_db)):
    data = _archive_draft(style_no, request, db)
    response.headers["Cache-Control"] = "no-store"
    return ApiResponse(data={key: data[key] for key in (
        "style_no", "permanent_style_id", "status", "rows", "missing_columns", "template", "generator_mode",
    )})


@router.get("/archive-drafts/{style_no}/workbook", summary="下载本款生成的建档导入表")
def archive_draft_workbook(style_no: str, request: Request, db: Session = Depends(get_db)):
    from urllib.parse import quote
    from jinbankuai.storage.feishu_materials import read_workbook
    data = _archive_draft(style_no, request, db)
    try:
        content = read_workbook(data)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "本款建档表暂不可下载，请联系后端核对缓存") from exc
    return Response(content=content, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(f'建档预填-{style_no}.xlsx', safe='')}",
                             "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


@router.get("/archive-drafts/{style_no}/view", summary="查看本款建档预填", response_class=HTMLResponse)
def archive_draft_view(style_no: str, request: Request, db: Session = Depends(get_db)):
    from html import escape
    from urllib.parse import quote
    data = _archive_draft(style_no, request, db)
    number = escape(data["style_no"])
    workbook_url = f"{get_settings().api_prefix}/archive-drafts/{quote(data['style_no'], safe='')}/workbook"
    columns = list(dict.fromkeys(key for row in data["rows"] for key in row))
    headings = "".join(f"<th scope='col'>{escape(column)}</th>" for column in columns)
    cells = "".join("<tr>" + "".join(f"<td>{escape(str(row.get(column, '')))}</td>" for column in columns) + "</tr>"
                    for row in data["rows"])
    missing = escape("、".join(data["missing_columns"]) or "暂无")
    status = ("建档已完成" if data["status"] == "completed"
              else "这份预填暂存在进板块。请下载后用于商品中台办理，核对缺项并正式保存")
    return HTMLResponse(f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>{number} · 建档预填</title>
<style>body{{font:16px system-ui,sans-serif;margin:2rem}}.grid{{overflow:auto}}
table{{border-collapse:collapse}}th,td{{text-align:left;padding:.5rem;border:1px solid #8885;min-width:7rem}}</style>
</head><body><main><h1>{number} · 建档预填</h1><p>{status}。</p><p>预填缺项 {missing}</p>
<p><a href="{escape(workbook_url, quote=True)}">下载本款预填 Excel</a></p>
<div class="grid"><table><thead><tr>{headings}</tr></thead><tbody>{cells}</tbody></table></div></main></body></html>""",
                        headers={"Cache-Control": "no-store", "Content-Security-Policy":
                                 "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"})


@router.get(
    "/archive-candidates",
    response_model=ApiResponse[PageData[ArchiveCandidateItem]],
    summary="已同意选款、可建档的来源",
)
def list_archive_candidates(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    db: Session = Depends(get_db),
):
    """建档入口用。只出 active 且已同意选款的来源，一条来源一行。

    「绑了款号」和「建档办完了」分开给，不互相推定。
    """
    items, total = repo.list_archive_candidates(db, page=page, page_size=page_size)
    return _page([ArchiveCandidateItem(**i) for i in items], total, page, page_size)


@router.get(
    "/buyer-sources/{source_record_uuid}",
    response_model=ApiResponse[BuyerSourceDetail],
    summary="买手来源详情（含图片）",
)
def get_buyer_source(source_record_uuid: str, request: Request, db: Session = Depends(get_db)):
    user = _require_login(request)
    role = picking_role(user)
    data = repo.get_buyer_source(
        db, source_record_uuid, include_operations=role is not None,
        actor_open_id=user["open_id"] if role == "operations" else None,
    )
    if data is None:
        raise HTTPException(status_code=404, detail=f"没有找到来源 {source_record_uuid}")
    return ApiResponse(data=BuyerSourceDetail(**data))


def _change_picking_operations_mark(
    source_record_uuid: str, body: PickingOperationsRequest | PickingOperationsCancelRequest,
    request: Request, db: Session,
):
    user = _require_login(request)
    if picking_role(user) != "operations":
        raise HTTPException(status_code=403, detail="当前账号没有运营标记权限")
    _require_write()
    data = repo.save_picking_operations_mark(
        db, source_record_uuid, **body.model_dump(), actor_open_id=user["open_id"], actor_name=user["name"],
        cancel=isinstance(body, PickingOperationsCancelRequest),
    )
    reason = data.get("reason")
    if reason == "not_found":
        raise HTTPException(status_code=404, detail="找不到这条买手来源")
    if reason == "invalid_status":
        raise HTTPException(status_code=400, detail="当前来源不能修改运营标记")
    conflicts = {
        "revision_mismatch": "来源版本已变化，请刷新后重新核对",
        "actor_changed": "登录账号已变化，请刷新后重新核对",
        "platform_changed": "运营平台与当前可选范围不一致，请刷新后核对",
        "mark_changed": "你的运营标记已有更新，请刷新后重新核对",
        "already_decided": "本版本已同意选款，运营标记已锁定",
    }
    if reason in conflicts:
        raise HTTPException(status_code=409, detail=conflicts[reason])
    return data


@router.put(
    "/buyer-sources/{source_record_uuid}/operations-mark",
    response_model=ApiResponse[PickingOperationsMark],
    summary="运营确认需求或专供",
)
def set_picking_operations_mark(
    source_record_uuid: str, body: PickingOperationsRequest, request: Request, db: Session = Depends(get_db),
):
    data = _change_picking_operations_mark(source_record_uuid, body, request, db)
    return ApiResponse(data=PickingOperationsMark(**data["mark"]))


@router.post(
    "/buyer-sources/{source_record_uuid}/operations-mark/cancel",
    response_model=ApiResponse[PickingOperationsCancelled],
    summary="运营取消本人对当前版本的需求或专供",
)
def cancel_picking_operations_mark(
    source_record_uuid: str, body: PickingOperationsCancelRequest, request: Request, db: Session = Depends(get_db),
):
    data = _change_picking_operations_mark(source_record_uuid, body, request, db)
    return ApiResponse(data=PickingOperationsCancelled(**data))


@router.post(
    "/buyer-sources/{source_record_uuid}/confirm",
    response_model=ApiResponse[BuyerConfirmResult],
    summary="确认鞋款，分配或关联永久 UUID",
)
def confirm_buyer_source(
    source_record_uuid: str,
    body: BuyerConfirmRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    _require_login(request)
    _require_write()
    data = repo.confirm_buyer_source(
        db,
        source_record_uuid,
        style_no=body.style_no,
        permanent_style_id=body.permanent_style_id,
        expected_revision=body.expected_revision,
    )
    reason = data.get("reason")
    if reason == "not_found":
        raise HTTPException(status_code=404, detail=f"没有找到来源 {source_record_uuid}")
    if reason == "revision_mismatch":
        raise HTTPException(status_code=409, detail="来源版本已变化，请重新读取后再确认")
    if reason == "invalid_status":
        raise HTTPException(status_code=400, detail="来源已失效或不在待核实状态，不能确认")
    if reason == "bad_uuid":
        raise HTTPException(status_code=400, detail="permanent_style_id 不是合法 UUID")
    return ApiResponse(data=BuyerConfirmResult(**data))


@router.post(
    "/buyer-sources/{source_record_uuid}/decide",
    response_model=ApiResponse[PickingDecisionResult],
    summary="待选款同意：商品组选款通过",
)
def decide_picking(
    source_record_uuid: str,
    body: PickingDecisionRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """同一个事务里记结论、更新选款动作、必要时推进节点。

    操作人来自当前会话；保留早期匿名结论，不再接收匿名提交。
    """
    user = _require_login(request)
    if picking_role(user) != "product_group":
        raise HTTPException(status_code=403, detail="仅已授权的商品组账号可以同意选款")
    _require_write()
    if body.expected_revision is None or not body.expected_permanent_style_id:
        raise HTTPException(status_code=422, detail="请提交核对时的来源版本和永久身份号")

    data = repo.decide_picking(
        db,
        source_record_uuid,
        decision=body.decision,
        expected_revision=body.expected_revision,
        expected_permanent_style_id=body.expected_permanent_style_id,
        request_id=body.request_id,
        remark=body.remark,
        actor_type="feishu",
        actor_open_id=user["open_id"],
        actor_name=user["name"][:64],
    )
    reason = data.get("reason")
    if reason == "not_found":
        raise HTTPException(status_code=404, detail=f"没有找到来源 {source_record_uuid}")
    if reason == "invalid_status":
        raise HTTPException(status_code=400, detail="来源已失效或不在待核实状态，不能同意")
    if reason == "no_current_media":
        raise HTTPException(status_code=400, detail="来源没有当前图片，不能同意")
    if reason == "no_identity":
        raise HTTPException(status_code=400, detail="来源还没有永久身份号，请先确认身份再同意")
    if reason == "revision_mismatch":
        raise HTTPException(status_code=409, detail="来源版本已变化，请刷新后重新核对")
    if reason == "identity_mismatch":
        raise HTTPException(status_code=409, detail="身份号与核对时不一致，请刷新后重新核对")
    if reason == "request_conflict":
        raise HTTPException(status_code=409, detail="请求编号与来源、版本或已保存结论不一致，请核对原请求")
    return ApiResponse(
        data=PickingDecisionResult(
            source_key=data["source_key"],
            created=data.get("created", False),
            decision=PickingDecisionItem(**data["decision"]),
            node_result=PickingNodeResult(**data["node_result"]),
        )
    )


@router.post(
    "/buyer-style-links/{permanent_style_id}/bind-style",
    response_model=ApiResponse[BindStyleResult],
    summary="永久身份号绑定正式款号",
)
def bind_style(
    permanent_style_id: str,
    body: BindStyleRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """同一条 UUID 的所有来源一起绑，已有选款结论在同一事务里挂到款号。"""
    _require_login(request)
    _require_write()
    data = repo.bind_style(
        db,
        permanent_style_id,
        style_no=body.style_no,
        expected_source_revision=body.expected_source_revision,
        operator=_operator(request),
    )
    reason = data.get("reason")
    if reason == "not_found":
        raise HTTPException(status_code=404, detail=f"没有找到身份号 {permanent_style_id} 的来源")
    if reason == "style_not_found":
        raise HTTPException(status_code=404, detail=f"没有找到款号 {body.style_no}")
    if reason == "revision_mismatch":
        raise HTTPException(status_code=409, detail="来源版本已变化，请刷新后重新核对")
    if reason == "style_conflict":
        raise HTTPException(
            status_code=409,
            detail=f"这个身份号已经绑在别的款号上（来源 {len(data.get('conflicts') or [])} 条），不能改绑",
        )
    if reason == "style_taken":
        raise HTTPException(
            status_code=409,
            detail=f"款号 {body.style_no} 已经属于另一个身份号，不能重复绑定",
        )
    if reason == "conflict_retry":
        raise HTTPException(status_code=409, detail="并发绑定冲突，请重新读取后再试")
    return ApiResponse(data=BindStyleResult(**data))


@router.post(
    "/identity/{permanent_style_id}/release",
    response_model=ApiResponse[ClaimResult],
    summary="撤回认领：把身份号从款上解下来",
)
def release_claim(
    permanent_style_id: str,
    body: ReleaseClaimRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """认领错了可以撤回，不限时间。

    只解绑，不动款资料、动作记录和节点。
    """
    _require_login(request)
    _require_write()
    data = archive.release_claim(
        db,
        permanent_style_id=permanent_style_id,
        reason=body.reason,
        operator=_operator(request),
    )
    if data.get("reason") == "identity_not_found":
        raise HTTPException(status_code=404, detail=f"没有找到身份号 {permanent_style_id}")
    if data.get("reason") == "not_claimed":
        raise HTTPException(status_code=400, detail="这个身份号现在没有认领任何款")
    return ApiResponse(data=ClaimResult(**data))


@router.get(
    "/identity/{permanent_style_id}/claims",
    response_model=ApiResponse[list[ClaimLogItem]],
    summary="身份号的认领与撤回记录",
)
def list_claims(permanent_style_id: str, db: Session = Depends(get_db)):
    rows = archive.claim_history(db, permanent_style_id)
    return ApiResponse(data=[ClaimLogItem(**r) for r in rows])


@router.get(
    "/flow/definition",
    response_model=ApiResponse[FlowDefinition],
    summary="完整流程定义（独立节点、小环节和默认负责人）",
)
def flow_definition(db: Session = Depends(get_db)):
    """含没有任务记录的节点；没有小环节的节点返回空数组。"""
    data = repo.flow_definition(db)
    return ApiResponse(
        data=FlowDefinition(
            nodes=[FlowNodeDef(**n) for n in data["nodes"]],
            step_count=data["step_count"],
        )
    )


def _require_flow_owner_login(request: Request) -> None:
    user = _require_login(request)
    if user.get("is_test") or (user.get("open_id") or "").startswith(TEST_PREFIX):
        settings = get_settings()
        if not settings.dev_test_login_enabled or settings.jinbankuai_schema != "jinbankuai_test":
            raise HTTPException(
                status_code=403,
                detail="测试账号仅可在测试环境使用，请使用飞书登录",
            )


def _raise_owner_contact_error(data: dict) -> None:
    if data.get("reason") == "unknown_person":
        raise HTTPException(
            status_code=400,
            detail=f"以下人员不在通讯录：{', '.join(data.get('missing') or [])}",
        )
    if data.get("reason") == "person_not_active":
        raise HTTPException(
            status_code=400,
            detail="新增人员不在职或状态未确认，请重新查询飞书通讯录",
        )


@router.get(
    "/flow/owner-persons",
    response_model=ApiResponse[FlowOwnerContactPage],
    summary="查询可设为负责人的在职飞书联系人",
)
def list_flow_owner_persons(
    request: Request,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    q: str | None = Query(None, max_length=64, pattern=r"^[^\x00]*$", description="按姓名、拼音及首字母、职务或部门搜索"),
    department_id: str | None = Query(None, max_length=64, description="按主部门筛选"),
    db: Session = Depends(get_db),
):
    _require_flow_owner_login(request)
    people, total = repo.list_flow_owner_persons(
        db,
        page=page,
        page_size=page_size,
        q=q,
        department_id=department_id.strip() if department_id else None,
    )
    return ApiResponse(data=FlowOwnerContactPage(
        items=[PersonItem(**person) for person in people],
        total=total,
        page=page,
        page_size=page_size,
        source="test_directory" if get_settings().jinbankuai_schema == "jinbankuai_test" else "feishu_directory",
    ))


@router.post(
    "/flow/nodes/{node_no}/owners",
    response_model=ApiResponse[dict],
    summary="设置节点级负责人",
)
def set_node_owners(
    node_no: str,
    body: StepOwnersRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """设置节点级状态抄送联系人，步骤执行人保持独立。"""
    _require_flow_owner_login(request)
    _require_write()
    # 允许传 node_no（04）也允许传节点名（建档）
    name = NODE_BY_NO[node_no].name if node_no in NODE_BY_NO else node_no
    if name in NODE_BY_NAME:
        audit_context(request, node=name)
    data = repo.save_node_owners(
        db,
        node=name,
        open_ids=body.open_ids,
        operator=_operator(request),
    )
    if data.get("reason") == "unknown_node":
        raise HTTPException(status_code=404, detail=f"没有这个环节 {node_no}")
    if data.get("reason") == "owner_from_qc":
        raise HTTPException(status_code=400, detail="质检负责人由登记 QC 按款指定")
    _raise_owner_contact_error(data)
    return ApiResponse(data=data)


@router.post(
    "/flow/steps/{step_code}/owners",
    response_model=ApiResponse[StepOwnersResult],
    summary="设置小环节默认负责人",
)
def set_default_step_owners(
    step_code: str,
    body: StepOwnersRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    _require_flow_owner_login(request)
    _require_write()
    data = repo.save_step_owners(
        db,
        scope="default",
        step_code=step_code,
        open_ids=body.open_ids,
        operator=_operator(request),
    )
    if data.get("reason") == "unknown_step":
        raise HTTPException(status_code=404, detail=f"没有这个小环节 {step_code}")
    if data.get("reason") == "owner_not_configurable":
        raise HTTPException(
            status_code=400,
            detail="这个动作按实际完成账号留痕，不配置负责人",
        )
    _raise_owner_contact_error(data)
    return ApiResponse(data=StepOwnersResult(**data))


@router.post(
    "/styles/{style_no}/steps/{step_code}/owners",
    response_model=ApiResponse[StepOwnersResult],
    summary="设置单款的小环节负责人（覆盖默认）",
)
def set_style_step_owners(
    style_no: str,
    step_code: str,
    body: StepOwnersRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """传空数组表示恢复默认：删掉这一款的覆盖，不影响默认配置。"""
    _require_flow_owner_login(request)
    _require_write()
    style = repo.get_style(db, style_no)
    step_def = STEP_BY_CODE.get(step_code)
    if style is not None:
        audit_context(request, style_id=style.id, node=step_def.node if step_def else None,
                      step=step_def.name if step_def else None)
    data = repo.save_step_owners(
        db,
        scope="style",
        step_code=step_code,
        style_no=style.style_no if style else style_no,
        open_ids=body.open_ids,
        operator=_operator(request),
    )
    reason = data.get("reason")
    if reason == "unknown_step":
        raise HTTPException(status_code=404, detail=f"没有这个小环节 {step_code}")
    if reason == "owner_not_configurable":
        raise HTTPException(
            status_code=400,
            detail="这个动作按实际完成账号留痕，不配置负责人",
        )
    if reason == "style_not_found":
        raise HTTPException(status_code=404, detail=f"没有找到款号 {style_no}")
    _raise_owner_contact_error(data)
    return ApiResponse(data=StepOwnersResult(**data))


@router.get(
    "/picking-requests/{request_id}",
    response_model=ApiResponse[PickingRequestResult],
    summary="按 request_id 回读一次同意提交的结果",
)
def get_picking_request(request_id: str, db: Session = Depends(get_db)):
    """回读已提交记录；404 不能排除原提交仍未完成，unknown 也不代表未受理。"""
    data = repo.get_picking_request(db, request_id)
    if data is None:
        raise HTTPException(
            status_code=404,
            detail="当前未查到已提交的请求记录，原提交仍可能尚未完成；请保留原 request_id 稍后回读核对，不要自动重发",
        )
    return ApiResponse(data=PickingRequestResult(**data))


@router.get(
    "/buyer-style-links/{permanent_style_id}",
    response_model=ApiResponse[list[BuyerLinkItem]],
    summary="按永久 UUID 回读来源映射",
)
def buyer_style_links(permanent_style_id: str, db: Session = Depends(get_db)):
    return ApiResponse(
        data=[BuyerLinkItem(**i) for i in repo.list_buyer_links(db, permanent_style_id)]
    )


@router.post(
    "/styles/{style_no}/archive",
    response_model=ApiResponse[ArchiveSaveResult],
    summary="建档保存（填完即完成建档环节）",
)
def save_archive(
    style_no: str,
    body: ArchiveSaveRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """一次提交做完建档：存资料 + 绑身份号 + 完成两个动作 + 推进到下单确认。

    建档页填完就算这个环节做完，不走待办手工勾选。
    """
    _require_login(request)
    _require_write()
    data = archive.save_archive(
        db,
        style_no=style_no,
        factory_no=body.factory_no,
        material=body.material,
        cost=body.cost,
        factory=body.factory,
        permanent_style_id=body.permanent_style_id,
        source_record_uuid=body.source_record_uuid,
        expected_revision=body.expected_revision,
        request_id=body.request_id,
        operator=_operator(request),
        actor=_workflow_actor(current_user(request) or {}),
    )
    reason = data.get("reason")
    if reason:
        # 校验全在动数据之前，这里库里没有脏写入
        db.rollback()
        if reason == "materials_factory_conflict":
            raise HTTPException(status_code=409, detail="工厂已在资料收集变更，请刷新后按当前工厂建档。再次换厂请到资料收集办理。")
        if reason == "materials_approval_required":
            raise HTTPException(status_code=409, detail="请先在资料收集绑定正式货号，并完成本版资料的下单审批")
        if reason == "review_rejected":
            raise HTTPException(status_code=409, detail="审版已明确未通过，暂停新的建档放行；未出结论不拦建档")
        if reason == "identity_bound_to_other_style":
            raise HTTPException(
                status_code=409,
                detail=f"这个永久身份号已经被款 {data.get('bound_to')} 认领了",
            )
        if reason == "revision_conflict":
            raise HTTPException(
                status_code=409,
                detail=f"来源已变动（现在 {data.get('current')}），请刷新后重试",
            )
        if reason == "decision_outdated":
            raise HTTPException(
                status_code=409,
                detail="选款结论是旧版本同意的，请重新核对来源后再建档",
            )
        if reason == "style_taken_by_other_identity":
            raise HTTPException(
                status_code=409,
                detail=f"款 {style_no} 已经挂着别的身份号了，不能换号认领",
            )
        if reason == "request_id_reused":
            raise HTTPException(
                status_code=409,
                detail="这个 request_id 已经用在另一笔建档上了，请换一个新的",
            )
        if reason == "identity_not_linked":
            raise HTTPException(
                status_code=409,
                detail="这个身份号跟当前来源没关联，可能已被撤回，请刷新后重新核对",
            )
        if reason == "identity_mismatch":
            raise HTTPException(
                status_code=409,
                detail="提交的身份号和选款同意时的不是同一个",
            )
        if reason == "not_accepted":
            raise HTTPException(status_code=400, detail="这条来源还没同意选款，不能建档")
        if reason == "source_not_found":
            raise HTTPException(status_code=404, detail="来源不存在或已失效")
        raise HTTPException(status_code=400, detail=f"不能建档：{reason}")
    db.commit()
    return ApiResponse(data=ArchiveSaveResult(**{
        "style_no": data["style_no"],
        "permanent_style_id": data["permanent_style_id"],
        "created": data["created"],
        "node": data["node"],
        "node_moved": data["node_moved"],
        "steps_done": data["steps_done"],
        "settled_tasks": data.get("settled_tasks") or [],
        "replayed": data.get("replayed", False),
        "request_id": data.get("request_id", body.request_id),
    }))


@router.get(
    "/operation-logs",
    response_model=ApiResponse[list[dict]],
    summary="操作日志：谁在系统里干了什么",
)
def list_operation_logs(
    operator: str | None = None,
    action: str | None = None,
    target: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
):
    """所有人的写操作记录，按时间倒序。operator 传姓名或 open_id 都行。"""
    return ApiResponse(
        data=repo.list_operation_logs(
            db,
            operator=operator,
            action=action,
            target=target,
            page=page,
            page_size=page_size,
        )
    )


@router.get("/activity-logs", response_model=ApiResponse[ActivityLogPage], summary="系统活动或业务操作历史")
def list_activity_logs(
    request: Request,
    category: Literal["business", "system"] = "business",
    module: ActivityModule | None = None,
    execution_type: ActivityExecution | None = None,
    style_reference: str | None = Query(None, min_length=1, max_length=64, pattern=r"^[^\x00]+$"),
    q: str | None = Query(None, max_length=100, pattern=r"^[^\x00]*$"),
    page: int = Query(1, ge=1, le=2147483647),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
):
    actor = _require_login(request)
    if category == "system" and (module or style_reference):
        raise HTTPException(422, "系统活动不按款或业务环节筛选")
    return ApiResponse(data=ActivityLogPage(**list_activity(
        db, category=category, module=module, style_reference=style_reference, execution_type=execution_type,
        q=q, page=page, page_size=page_size,
        operator_open_id=actor["open_id"] if actor["restrict_activity_actor"] else None,
    )))


@router.get(
    "/archive-requests/{request_id}",
    response_model=ApiResponse[ArchiveSaveResult],
    summary="按 request_id 回读一次建档提交的结果",
)
def get_archive_request(request_id: str, db: Session = Depends(get_db)):
    """前端没收到响应时用它回读，别盲重发。"""
    data = archive.replay_archive(db, request_id)
    if data is None:
        raise HTTPException(status_code=404, detail=f"没有找到提交 {request_id}")
    return ApiResponse(data=ArchiveSaveResult(**data))



# ---------------------------------------------------------------- 买手提报


async def _buyer_storage(request: Request):
    try:
        yield getattr(request.app.state, "us3_image_storage", None)
    except US3ImageStorageError:
        raise HTTPException(status_code=502, detail="UCloud 图片存储访问失败，请稍后重试") from None


BuyerStorage = Annotated[UCloudUS3ImageStorage | None, Depends(_buyer_storage)]


@router.post(
    "/buyer-submissions/media",
    response_model=ApiResponse[dict],
    summary="上传买手提报图片",
)
async def upload_buyer_media(
    request: Request,
    storage: BuyerStorage,
    file: UploadFile = File(...),
):
    """上传至当前环境的 US3 目录；客户端只接收鉴权后的站内地址。"""
    _require_login(request)
    _require_write()
    if storage is None:
        raise HTTPException(status_code=503, detail="UCloud 图片存储未配置或初始化失败，请联系管理员")

    mime = (file.content_type or "").lower()
    if mime not in buyer_submission.ALLOWED_MIME:
        raise HTTPException(
            status_code=415,
            detail=f"只接收 JPEG/PNG/WebP，收到的是 {mime or '未知类型'}",
        )
    data = await file.read(buyer_submission.MAX_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="文件是空的")
    if len(data) > buyer_submission.MAX_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"单张不能超过 {buyer_submission.MAX_BYTES // (1024 * 1024)} MB",
        )

    try:
        sha = await run_in_threadpool(buyer_submission.stage_asset, storage, data, mime)
    except ValueError:
        raise HTTPException(status_code=415, detail="图片损坏或实际格式与上传类型不符") from None

    return ApiResponse(
        data={
            "sha256": sha,
            "url": f"/api/jinbankuai/buyer-assets/{sha}",
            "mime_type": mime,
            "byte_size": len(data),
            "filename": file.filename,
        }
    )


@router.get(
    "/suppliers",
    response_model=ApiResponse[PageData[SupplierOption]],
    summary="查询供应商管理中的千百度女鞋工厂",
)
def list_supplier_options(
    request: Request,
    response: Response,
    q: str | None = Query(None, max_length=100),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=50),
    db: Session = Depends(get_db),
):
    _require_login(request)
    response.headers["Cache-Control"] = "private, no-store"
    items, total = suppliers.search(db, q=q, page=page, page_size=page_size)
    return _page([SupplierOption(**item) for item in items], total, page, page_size)


def _check_buyer_submission_result(data: dict):
    if data.get("reason") == "unknown_supplier":
        raise HTTPException(status_code=422, detail="中台已找不到选中的千百度女鞋供应商，请重新选择工厂")
    if data.get("reason") == "media_missing":
        sha = str(data.get("sha256") or "")[:12]
        raise HTTPException(status_code=400, detail=f"图片 {sha} 在当前环境找不到，请重新上传")


@router.post(
    "/buyer-submissions",
    response_model=ApiResponse[dict],
    summary="保存提报草稿",
)
def create_buyer_submission(
    body: BuyerSubmissionSaveRequest,
    request: Request,
    storage: BuyerStorage,
    db: Session = Depends(get_db),
):
    """买手从登录 session 取，不接受前端传名字或 ID。"""
    user = _require_login(request)
    _require_write()
    data = buyer_submission.create_draft(
        db,
        storage=storage,
        title=body.title,
        text=body.text,
        media_sha256=body.media_sha256,
        supplier_id=body.supplier_id,
        open_id=user.get("open_id") or "",
        name=user.get("name"),
        avatar=user.get("avatar_url"),
    )
    _check_buyer_submission_result(data)
    if data.get("reason") == "empty_draft":
        raise HTTPException(status_code=400, detail="标题、说明、工厂、图片至少要有一项")
    audit_context(request, target=data["draft"]["draft_uuid"])
    return ApiResponse(data=data["draft"])


@router.patch(
    "/buyer-submissions/{draft_uuid}",
    response_model=ApiResponse[dict],
    summary="编辑提报草稿",
)
def update_buyer_submission(
    draft_uuid: str,
    body: BuyerSubmissionUpdateRequest,
    request: Request,
    storage: BuyerStorage,
    db: Session = Depends(get_db),
):
    user = _require_login(request)
    _require_write()
    data = buyer_submission.update_draft(
        db,
        storage=storage,
        draft_uuid=draft_uuid,
        expected_revision=body.expected_revision,
        title=body.title,
        text=body.text,
        media_sha256=body.media_sha256,
        supplier_id=body.supplier_id,
        change_supplier="supplier_id" in body.model_fields_set,
        open_id=user.get("open_id") or "",
        name=user.get("name"),
    )
    _check_buyer_submission_result(data)
    if data.get("reason") == "draft_not_found":
        raise HTTPException(status_code=404, detail="没有这个草稿")
    if data.get("reason") == "not_editable":
        raise HTTPException(
            status_code=409, detail=f"草稿当前是 {data.get('state')}，不能再改"
        )
    if data.get("reason") == "revision_conflict":
        raise HTTPException(
            status_code=409,
            detail=f"草稿已被改成第 {data.get('current')} 版，请重新读取再改",
        )
    return ApiResponse(data=data["draft"])


@router.get(
    "/buyer-submissions",
    response_model=ApiResponse[dict],
    summary="我的提报草稿",
)
def list_buyer_submissions(
    request: Request,
    state: str | None = Query(None, description="draft / submitted"),
    mine_only: bool = Query(False, description="只看自己建的；默认全看"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
):
    user = _require_login(request)
    items, total = buyer_submission.list_drafts(
        db,
        open_id=user.get("open_id") or "",
        state=state,
        mine_only=mine_only,
        page=page,
        page_size=page_size,
    )
    return ApiResponse(
        data={"items": items, "total": total, "page": page, "page_size": page_size}
    )


@router.get(
    "/buyer-submissions/requests/{request_id}",
    response_model=ApiResponse[dict],
    summary="按 request_id 回读提交结果",
)
def get_buyer_submission_result(
    request_id: str,
    request: Request,
    db: Session = Depends(get_db),
):
    """断网或 5xx 之后拿这个确认到底提交成功没有，别直接再发一次。"""
    _require_login(request)
    data = buyer_submission.get_submit_result(db, request_id=request_id)
    if data is None:
        raise HTTPException(status_code=404, detail="没有这个提交请求")
    return ApiResponse(data=data)


@router.get(
    "/buyer-submissions/{draft_uuid}",
    response_model=ApiResponse[dict],
    summary="提报草稿详情",
)
def get_buyer_submission(
    draft_uuid: str,
    request: Request,
    db: Session = Depends(get_db),
):
    _require_login(request)
    data = buyer_submission.get_draft(db, draft_uuid)
    if data is None:
        raise HTTPException(status_code=404, detail="没有这个草稿")
    return ApiResponse(data=data)


@router.delete(
    "/buyer-submissions/{draft_uuid}",
    response_model=ApiResponse[dict],
    summary="删除提报草稿",
)
def delete_buyer_submission(
    draft_uuid: str,
    request: Request,
    expected_revision: int = Query(..., description="客户端读到的版本号"),
    db: Session = Depends(get_db),
):
    user = _require_login(request)
    _require_write()
    data = buyer_submission.delete_draft(
        db,
        draft_uuid=draft_uuid,
        expected_revision=expected_revision,
        open_id=user.get("open_id") or "",
    )
    if data.get("reason") == "draft_not_found":
        raise HTTPException(status_code=404, detail="没有这个草稿")
    if data.get("reason") == "already_submitted":
        raise HTTPException(status_code=409, detail="已提交的提报不能删，结果要可追溯")
    if data.get("reason") == "revision_conflict":
        raise HTTPException(
            status_code=409, detail=f"草稿已是第 {data.get('current')} 版，请重新读取再删"
        )
    return ApiResponse(data={"draft_uuid": draft_uuid, "deleted": True})


@router.post(
    "/buyer-submissions/{draft_uuid}/copy",
    response_model=ApiResponse[dict],
    summary="复制成新草稿",
)
def copy_buyer_submission(
    draft_uuid: str,
    request: Request,
    storage: BuyerStorage,
    db: Session = Depends(get_db),
):
    """原稿和它的来源关系都不动，新稿归属当前账号。"""
    user = _require_login(request)
    _require_write()
    data = buyer_submission.copy_draft(
        db,
        storage=storage,
        draft_uuid=draft_uuid,
        open_id=user.get("open_id") or "",
        name=user.get("name"),
        avatar=user.get("avatar_url"),
    )
    _check_buyer_submission_result(data)
    if data.get("reason") == "draft_not_found":
        raise HTTPException(status_code=404, detail="没有这个草稿")
    audit_context(request, target=data["draft"]["draft_uuid"])
    return ApiResponse(data=data["draft"])


@router.patch(
    "/buyer-submissions/{draft_uuid}/revise",
    response_model=ApiResponse[dict],
    summary="修改已提交的提报",
)
def revise_buyer_submission(
    draft_uuid: str,
    body: BuyerSubmissionUpdateRequest,
    request: Request,
    storage: BuyerStorage,
    db: Session = Depends(get_db),
):
    """改完来源版本加一、标成要重新核对；已有的同意记录保留不动。"""
    user = _require_login(request)
    _require_write()
    data = buyer_submission.revise_submitted(
        db,
        storage=storage,
        draft_uuid=draft_uuid,
        expected_revision=body.expected_revision,
        title=body.title,
        text=body.text,
        media_sha256=body.media_sha256,
        supplier_id=body.supplier_id,
        change_supplier="supplier_id" in body.model_fields_set,
        open_id=user.get("open_id") or "",
        name=user.get("name"),
    )
    _check_buyer_submission_result(data)
    if data.get("reason") == "draft_not_found":
        raise HTTPException(status_code=404, detail="没有这个草稿")
    if data.get("reason") == "not_submitted":
        raise HTTPException(status_code=409, detail="这个草稿还没提交，用普通编辑就行")
    if data.get("reason") == "revision_conflict":
        raise HTTPException(
            status_code=409, detail=f"草稿已是第 {data.get('current')} 版，请重新读取再改"
        )
    return ApiResponse(data=data["draft"])


@router.post(
    "/buyer-submissions/{draft_uuid}/submit",
    response_model=ApiResponse[dict],
    summary="提交草稿进待选款",
)
def submit_buyer_submission(
    draft_uuid: str,
    body: BuyerSubmissionSubmitRequest,
    request: Request,
    storage: BuyerStorage,
    db: Session = Depends(get_db),
):
    """提交成功才生成来源；同一 request_id 重复提交只产出一条。"""
    user = _require_login(request)
    _require_write()
    data = buyer_submission.submit_draft(
        db,
        storage=storage,
        draft_uuid=draft_uuid,
        expected_revision=body.expected_revision,
        request_id=body.request_id,
        open_id=user.get("open_id") or "",
        name=user.get("name"),
    )
    _check_buyer_submission_result(data)
    if data.get("reason") == "draft_not_found":
        raise HTTPException(status_code=404, detail="没有这个草稿")
    if data.get("reason") == "no_media":
        raise HTTPException(status_code=400, detail="提交至少要有一张鞋款照片")
    if data.get("reason") == "request_conflict":
        other = str(data.get("draft_uuid") or "")[:8]
        raise HTTPException(
            status_code=409,
            detail=f"这个 request_id 已经被另一份草稿（{other}）用过了，请换一个",
        )
    if data.get("reason") == "already_submitted":
        raise HTTPException(status_code=409, detail="这个草稿已经提交过了")
    if data.get("reason") == "revision_conflict":
        raise HTTPException(
            status_code=409, detail=f"草稿已是第 {data.get('current')} 版，请重新读取再提交"
        )
    if data.get("reason") == "empty_draft":
        raise HTTPException(status_code=400, detail="空草稿不能提交")
    payload = dict(data["draft"])
    # 重复提交时告诉前端这是回读，不是又建了一条
    if data.get("idempotent"):
        payload["idempotent"] = True
    return ApiResponse(data=payload)


def _shoe_image_response(path: Path | None, *, thumbnail: bool, missing: str) -> Response:
    if path is None:
        raise HTTPException(status_code=404, detail=missing)
    try:
        metadata = path.stat()
    except OSError:
        raise HTTPException(status_code=404, detail=missing) from None
    if not stat.S_ISREG(metadata.st_mode):
        raise HTTPException(status_code=404, detail=missing)
    headers = {"X-Content-Type-Options": "nosniff"}
    if thumbnail:
        data = style_images.thumbnail(path, metadata)
        if data is not None:
            return Response(data, media_type="image/webp", headers=headers)
    return FileResponse(path, headers=headers, stat_result=metadata)


@router.get("/buyer-assets/{sha256}", summary="买手图片")
def buyer_asset(sha256: str, storage: BuyerStorage, db: Session = Depends(get_db), thumbnail: bool = False):
    if not buyer_submission.valid_asset_hash(sha256):
        raise HTTPException(status_code=400, detail="图片标识不合法")
    asset = buyer_submission.get_asset(db, sha256, storage, download=True)
    if asset is None:
        raise HTTPException(status_code=404, detail="图片不存在")
    if asset.data is None:
        response = _shoe_image_response(asset.path, thumbnail=thumbnail, missing="图片不存在")
    else:
        preview = style_images.thumbnail_bytes(asset.data) if thumbnail else None
        response = Response(
            preview or asset.data, media_type="image/webp" if preview else asset.mime,
            headers={"X-Content-Type-Options": "nosniff"},
        )
    response.headers["Cache-Control"] = "private, max-age=300"
    response.headers["Vary"] = "Cookie, Authorization"
    return response


def _product_image_response(
    storage: UCloudUS3ImageStorage | None, key: str | None, *, thumbnail: bool,
) -> Response:
    """只代理在同步清单里匹配到的商品图，签名和对象路径留在后端。"""
    if not storage or not key:
        raise HTTPException(404, "未找到该货号的图片")
    try:
        data = storage.download_bytes(key, max_bytes=style_images.MAX_PRODUCT_IMAGE_BYTES, timeout_seconds=5)
    except US3ImageStorageError:
        raise HTTPException(502, "商品主图暂时不可用") from None
    if data is None:
        raise HTTPException(404, "未找到该货号的图片")
    mime = style_images.image_mime(data)
    if not mime:
        raise HTTPException(502, "商品主图格式无效")
    preview = style_images.thumbnail_bytes(data) if thumbnail else None
    return Response(
        preview or data, media_type="image/webp" if preview else mime,
        headers={
            "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300",
            "Vary": "Cookie, Authorization",
        },
    )


GoodsImageNo = Annotated[str, Query(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9]+$")]


@router.get("/stocking-requests/goods-image", summary="备货申请按完整颜色货号取主图")
def stocking_goods_image(request: Request, goods_no: GoodsImageNo, thumbnail: bool = False):
    # 备货申请也可能使用商品进度清单以外的在售货品。
    storage = getattr(request.app.state, "us3_image_storage", None)
    key = style_images.key_for_goods_no(storage, goods_no)
    return _product_image_response(storage, key, thumbnail=thumbnail)


@router.get("/stocking-requests/goods-image-fallback", summary="备货申请按完整颜色货号取聚水潭备用图")
def stocking_goods_image_fallback(goods_no: GoodsImageNo, db: Session = Depends(get_db)):
    return ApiResponse(data={"url": repo.stock_goods_image(db, goods_no.upper())})


@router.get("/styles/{style_no}/image", summary="款鞋图")
def style_image(
    style_no: str,
    color: str | None = Query(None, description="颜色码，不传取第一张"),
    exact_style: bool = Query(True, description="兼容旧链接；始终精确核对款号及颜色"),
    db: Session = Depends(get_db),
    thumbnail: bool = False,
):
    """核对当前环境、款号和颜色后，从 US3 读取已同步的商品主图。"""
    cover = repo.us3_style_covers(db, [style_no], color=color).get(style_no)
    if cover is None:
        raise HTTPException(404, "当前环境没有该款鞋图")
    storage = db.info["us3_image_storage"]
    db.close()  # 等待云端下载时释放数据库连接
    return _product_image_response(storage, cover[1], thumbnail=thumbnail)


# 专项会议真实业务接口；前端通过待办进入，不能用通用完成替代。

def _workflow_actor(user: dict) -> dict:
    return {
        "id": user.get("open_id"), "id_type": "hede_user" if user.get("identity_provider") == "account" else "open_id",
        "name": user.get("name"), "avatar_url": user.get("avatar_url"),
    }


@router.get("/styles/{style_no}/workflow", response_model=ApiResponse[dict], summary="会议流程独立事实与待核验项")
def workflow_state(style_no: str, request: Request, db: Session = Depends(get_db)):
    from jinbankuai.storage import meeting_workflow as workflow
    style = repo.get_style(db, style_no)
    if style is None:
        raise HTTPException(404, "款不存在")
    data = workflow.snapshot(db, style)
    # 原始记录原样留存，不能把历史父节点推成新结论。
    from sqlalchemy import select
    from jinbankuai.storage.models import JbkStyleStep, JbkWorkflowEvent
    data["legacy_steps"] = [{"node": r.node, "step": r.step, "status": r.status, "done_at": r.done_at,
                              "operator": r.operator, "remark": r.remark}
                             for r in db.scalars(select(JbkStyleStep).where(JbkStyleStep.style_no == style.style_no))
                             if r.node in ("审版", "三方审版", "试穿确认", "视觉制作", "质检") or
                             (r.node == "采购" and r.step in ("数量配码", "下单", "登记对应 QC"))]
    events = list(db.scalars(select(JbkWorkflowEvent).where(JbkWorkflowEvent.style_id == style.id)
                             .order_by(JbkWorkflowEvent.id)))
    data["events"] = [{"request_id": e.request_id, "node": e.node, "event_type": e.event_type,
                       "revision": e.revision, "occurred_at": e.occurred_at, "recorded_at": e.recorded_at,
                       "actor": e.actor, "payload": workflow.public_data(e.payload)}
                      for e in events]
    if current_user(request):
        data["pricing_corrections"] = [
            {"request_id": e.request_id, "occurred_at": e.occurred_at, "actor": e.actor,
             "reason": e.payload["correction"]["reason"], "before": e.payload["correction"]["before"].get("price"),
             "after": e.result.get("price")}
            for e in reversed(events) if e.event_type == "price_confirmed" and e.payload.get("correction")
        ]
    return ApiResponse(data=data)


@router.post("/styles/{style_no}/workflow/adopt", response_model=ApiResponse[dict], summary="人工核对历史款接入新流程")
def adopt_workflow(style_no: str, body: WorkflowAdoptRequest, request: Request, db: Session = Depends(get_db)):
    from jinbankuai.storage import meeting_workflow as workflow
    user = _require_login(request)
    _require_write()
    try:
        data = workflow.adopt(db, style_no=style_no, permanent_style_id=body.permanent_style_id,
                              evidence=body.evidence, actor=_workflow_actor(user))
        db.commit()
    except workflow.WorkflowConflict as exc:
        db.rollback()
        raise HTTPException(409, str(exc)) from exc
    return ApiResponse(data=data)


@router.post("/styles/{style_no}/workflow/events", response_model=ApiResponse[dict], summary="正式业务事实、下单审批与回读幂等")
def submit_workflow_event(style_no: str, body: WorkflowEventRequest, request: Request, db: Session = Depends(get_db)):
    from jinbankuai.storage import meeting_workflow as workflow
    user = _require_login(request)
    _require_write()
    require_workflow_event(user, body.event_type)
    try:
        data = workflow.apply_event(db, style_no=style_no, actor=_workflow_actor(user), **body.model_dump())
        db.commit()
    except workflow.WorkflowConflict as exc:
        db.rollback()
        raise HTTPException(409, str(exc)) from exc
    return ApiResponse(data=data)


@router.get("/workflow-requests/{request_id}", response_model=ApiResponse[dict], summary="按原请求ID核对已提交业务")
def workflow_request(request_id: str, request: Request, db: Session = Depends(get_db)):
    from sqlalchemy import select
    from jinbankuai.storage.models import JbkWorkflowEvent
    _require_login(request)
    e = db.scalar(select(JbkWorkflowEvent).where(JbkWorkflowEvent.request_id == request_id))
    if e is None:
        raise HTTPException(404, "暂未查到已提交记录，不能排除原提交仍在处理；保留原请求ID继续回读，不自动重发")
    from jinbankuai.storage.models import JbkStyle
    style = db.get(JbkStyle, e.style_id)
    return ApiResponse(data={**e.result, "style_no": style.style_no if style else e.result.get("style_no"), "replayed": True})


@router.post("/styles/{style_no}/materials/import", deprecated=True, summary="旧资料导入入口已迁移")
def import_materials(style_no: str, request: Request):
    _require_login(request)
    raise HTTPException(410, "请从资料收集工作区按永久 UUID 导入 Excel 或手工填写，并校验材质后提交")


# 独立页面契约与现有待办共用一个API前缀。
from jinbankuai.api.routes.review_conclusions import router as review_router
router.include_router(review_router)
from jinbankuai.api.routes.qc_registration import router as qc_router
router.include_router(qc_router)
from jinbankuai.api.routes.materials_collection import router as materials_router
router.include_router(materials_router)
from jinbankuai.api.routes.stocking_requests import router as stocking_router
router.include_router(stocking_router)
