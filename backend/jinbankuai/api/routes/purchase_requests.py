"""Review purchase demand lines submitted by operations."""

from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from pydantic import AwareDatetime, BaseModel, ConfigDict, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from jinbankuai.api.routes.auth import require_business_session
from jinbankuai.api.schemas import ApiResponse, PageData
from jinbankuai.config import get_settings
from jinbankuai.storage.db import get_db
from jinbankuai.storage.models import JbkPurchaseDemandDecision as Decision, JbkStockingRequest as Stocking

router = APIRouter(prefix="/purchase-requests")


class DemandLine(BaseModel):
    request_id: UUID
    line_no: int
    goods_no: str
    quantity: int
    expected_arrival_date: date
    applicant_name: str
    applicant_open_id: str
    submitted_at: AwareDatetime
    source: Literal["stocking_request"] = "stocking_request"
    status: Literal["pending", "approved", "rejected"]
    reviewer_name: str | None = None
    reviewed_at: AwareDatetime | None = None
    remark: str | None = None


class ReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Literal["approved", "rejected"]
    remark: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""


def _row(line: Stocking, decision: Decision | None) -> DemandLine:
    return DemandLine(
        request_id=line.request_id, line_no=line.line_no, goods_no=line.goods_no, quantity=line.quantity,
        expected_arrival_date=line.expected_arrival_date, applicant_name=line.applicant_name,
        applicant_open_id=line.applicant_open_id, submitted_at=line.submitted_at,
        status=decision.decision if decision else "pending",
        reviewer_name=decision.reviewer_name if decision else None, reviewed_at=decision.reviewed_at if decision else None,
        remark=decision.remark if decision else None,
    )


def _page(db: Session, status: str, page: int, page_size: int) -> ApiResponse[PageData[DemandLine]]:
    statement = select(Stocking, Decision).outerjoin(
        Decision, (Decision.request_id == Stocking.request_id) & (Decision.line_no == Stocking.line_no),
    )
    if status == "pending":
        statement = statement.where(Decision.decision.is_(None))
    elif status == "reviewed":
        statement = statement.where(Decision.decision.is_not(None))
    else:
        statement = statement.where(Decision.decision == status)
    total = db.scalar(select(func.count()).select_from(statement.subquery())) or 0
    rows = db.execute(statement.order_by(Stocking.submitted_at.desc(), Stocking.request_id, Stocking.line_no)
                      .offset((page - 1) * page_size).limit(page_size))
    return ApiResponse(data=PageData(items=[_row(line, decision) for line, decision in rows],
                                     total=total, page=page, page_size=page_size))


@router.get("/pending", response_model=ApiResponse[PageData[DemandLine]])
def pending(db: Session = Depends(get_db), page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100)):
    return _page(db, "pending", page, page_size)


@router.get("/reviewed", response_model=ApiResponse[PageData[DemandLine]])
def reviewed(db: Session = Depends(get_db), page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100)):
    return _page(db, "reviewed", page, page_size)


@router.get("/approved", response_model=ApiResponse[PageData[DemandLine]])
def approved(db: Session = Depends(get_db), page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100)):
    return _page(db, "approved", page, page_size)


@router.post("/{request_id}/{line_no}/decision", response_model=ApiResponse[DemandLine])
def review(request_id: UUID, line_no: Annotated[int, Path(ge=1)], body: ReviewRequest,
           request: Request, db: Session = Depends(get_db)):
    actor = require_business_session(request)
    if not get_settings().jinbankuai_write_enabled:
        raise HTTPException(403, "写入功能未启用")
    if body.decision == "rejected" and not body.remark:
        raise HTTPException(422, "拒绝采购需求时请填写原因")
    line = db.scalar(select(Stocking).where(Stocking.request_id == request_id, Stocking.line_no == line_no)
                     .with_for_update())
    if line is None:
        raise HTTPException(404, "未找到采购需求明细")
    previous = db.get(Decision, (request_id, line_no))
    user_id = actor["main_user"]["id"]
    if previous:
        if (previous.decision, previous.remark, previous.reviewed_by) == (body.decision, body.remark, user_id):
            return ApiResponse(data=_row(line, previous))
        raise HTTPException(409, "该明细已有审核结果，请刷新清单")
    decision = Decision(request_id=request_id, line_no=line_no, decision=body.decision,
                        reviewed_by=user_id, reviewer_name=actor["name"], remark=body.remark)
    db.add(decision)
    db.flush()
    result = _row(line, decision)
    db.commit()
    return ApiResponse(data=result)
