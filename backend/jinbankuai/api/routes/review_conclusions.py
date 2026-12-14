"""下单审批页面及待办人工通过契约；保留既有 API 路径。"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from sqlalchemy.orm import Session

from jinbankuai.api.schemas import ApiResponse
from jinbankuai.api.review_schemas import (
    ApprovalRequest, ReviewConclusionDetail, ReviewConclusionPage, ReviewDecisionRequest, ReviewRequestResult,
)
from jinbankuai.api.routes.auth import current_user, require_task_actor
from jinbankuai.storage import meeting_workflow, review_conclusions
from jinbankuai.storage.db import get_db

router = APIRouter()
IdentityPath = Annotated[str, Path(min_length=1, max_length=64, pattern=r"^[^\x00]+$")]


def _write(db, fn, **kwargs):
    try:
        result = fn(db, **kwargs)
        db.commit()
        return result
    except meeting_workflow.WorkflowConflict as exc:
        db.rollback()
        raise HTTPException(409, str(exc)) from exc
    except Exception:
        db.rollback()
        raise


@router.get("/review-conclusions", response_model=ApiResponse[ReviewConclusionPage],
            summary="资料收集已真实通过的款式：下单审批列表")
def review_list(
    request: Request, response: Response,
    style_no: str | None = Query(None, min_length=1, max_length=32, pattern=r"^[^\x00]+$", description="款号精确筛选"),
    permanent_style_id: str | None = Query(None, min_length=1, max_length=64, pattern=r"^[^\x00]+$"),
    review_status: Literal["pending", "passed", "rejected"] | None = Query(None),
    sort: Literal["materials_passed_at_desc", "materials_passed_at_asc"] = Query("materials_passed_at_desc"),
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=200), db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "private, no-store"
    return ApiResponse(data=ReviewConclusionPage(**review_conclusions.list_items(
        db, style_no=style_no, permanent_style_id=permanent_style_id, review_status=review_status,
        sort=sort, page=page, page_size=page_size, include_manual_materials=current_user(request) is not None)))


@router.get("/review-conclusions/requests/{request_id}", response_model=ApiResponse[ReviewRequestResult],
            summary="按原请求核对下单审批；unknown不代表原请求未受理")
def review_result(request_id: IdentityPath, request: Request, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login
    _require_login(request)
    try:
        data = review_conclusions.request_result(db, request_id)
    except meeting_workflow.WorkflowConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    return ApiResponse(data=ReviewRequestResult(**data))


@router.get("/review-conclusions/{permanent_style_id}", response_model=ApiResponse[ReviewConclusionDetail],
            summary="按永久身份回读产品资料与独立下单审批记录")
def review_detail(permanent_style_id: IdentityPath, request: Request, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "private, no-store"
    data = review_conclusions.detail(db, permanent_style_id, include_manual_materials=current_user(request) is not None)
    if data is None:
        raise HTTPException(404, "未找到该永久身份的资料收集通过记录；不从旧节点推断")
    return ApiResponse(data=ReviewConclusionDetail(**data))


@router.post("/review-conclusions/{permanent_style_id}/decision", response_model=ApiResponse[dict],
             summary="提交下单审批；保留原结论和实际账号时间")
def decide(permanent_style_id: IdentityPath, body: ReviewDecisionRequest, request: Request, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login, _require_write, _workflow_actor
    user = _require_login(request)
    _require_write()
    data = _write(db, review_conclusions.submit_decision, permanent_style_id=permanent_style_id,
                  actor=_workflow_actor(user), **body.model_dump())
    return ApiResponse(data=data)


@router.post("/tasks/{task_id}/approve", response_model=ApiResponse[dict],
             summary="三方审版、试穿/签署确认样、质检的独立待办确认")
def approve(task_id: int, body: ApprovalRequest, request: Request, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login, _require_write, _workflow_actor
    user = _require_login(request)
    _require_write()
    require_task_actor(db, task_id, user, approval=True)
    data = _write(db, review_conclusions.approve_task, task_id=task_id, actor=_workflow_actor(user), **body.model_dump())
    return ApiResponse(data=data)
