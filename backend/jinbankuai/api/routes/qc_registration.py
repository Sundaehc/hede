"""QC工作页完整清单、人员范围、原子分配。"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from sqlalchemy.orm import Session

from jinbankuai.api.qc_schemas import QcAssignRequest, QcPersonPage, QcRegistrationDetail, QcRegistrationPage
from jinbankuai.api.schemas import ApiResponse
from jinbankuai.storage import qc_registration
from jinbankuai.storage.meeting_workflow import WorkflowConflict
from jinbankuai.storage.db import get_db

router = APIRouter()
IdentityPath = Annotated[str, Path(min_length=1, max_length=64, pattern=r"^[^\x00]+$")]


@router.get("/qc-registrations", response_model=ApiResponse[QcRegistrationPage], summary="采购已通过且登记QC尚未通过的产品级清单")
def list_registrations(
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=200),
    style_no: str | None = Query(None, min_length=1, max_length=32, pattern=r"^[^\x00]+$"),
    permanent_style_id: str | None = Query(None, min_length=1, max_length=64, pattern=r"^[^\x00]+$"),
    sort: Literal["procurement_completed_at_asc", "procurement_completed_at_desc"] = Query("procurement_completed_at_asc"),
    registration_status: Literal["pending", "assigned"] = Query("pending"),
    db: Session = Depends(get_db),
):
    return ApiResponse(data=QcRegistrationPage(**qc_registration.list_items(
        db, page=page, page_size=page_size, style_no=style_no, permanent_style_id=permanent_style_id,
        sort=sort, registration_status=registration_status)))


@router.get("/qc-registrations/persons", response_model=ApiResponse[QcPersonPage], summary="仅当前QC范围内的在职人员；不返回普通全员")
def persons(page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=200),
            q: str | None = Query(None, min_length=1, max_length=64, pattern=r"^[^\x00]+$",
                                  description="在可分配的 QC 中按姓名、拼音及首字母、职务或部门搜索"),
            db: Session = Depends(get_db)):
    return ApiResponse(data=QcPersonPage(**qc_registration.list_persons(db, page=page, page_size=page_size, q=q)))


@router.get("/qc-registrations/{permanent_style_id}", response_model=ApiResponse[QcRegistrationDetail], summary="按永久身份核对采购上下文与已有QC分配")
def detail(permanent_style_id: IdentityPath, db: Session = Depends(get_db)):
    try:
        data = qc_registration.detail(db, permanent_style_id)
    except WorkflowConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    if data is None:
        raise HTTPException(404, "当前品牌没有该永久身份；不以其他款或工厂代替")
    return ApiResponse(data=QcRegistrationDetail(**data))


@router.post("/qc-registrations/{permanent_style_id}/assign", response_model=ApiResponse[dict], summary="核对采购及工厂后分配一位QC，同事务完成登记并开启试穿/签署确认样")
def assign(permanent_style_id: IdentityPath, body: QcAssignRequest, request: Request, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login, _require_write, _workflow_actor
    from jinbankuai.api.routes.review_conclusions import _write
    user = _require_login(request)
    _require_write()
    return ApiResponse(data=_write(db, qc_registration.assign, permanent_style_id=permanent_style_id,
                                  actor=_workflow_actor(user), **body.model_dump()))
