"""已提报手工款的负责人清单、单款改派与本人回执。"""

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, UUID4
from sqlalchemy.orm import Session

from jinbankuai.api.oplog import audit_context
from jinbankuai.api.routes.auth import require_business_session
from jinbankuai.api.schemas import ApiResponse
from jinbankuai.storage import buyer_owners
from jinbankuai.storage.db import get_db

router = APIRouter(prefix="/buyer-owners")


class Assignment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: UUID4
    expected_actor_open_id: str = Field(min_length=1, max_length=64, pattern=r"^[^\x00]+$")
    expected_revision: int = Field(strict=True, ge=1)
    expected_owner_revision: int = Field(strict=True, ge=0)
    owner_open_id: str = Field(min_length=1, max_length=64, pattern=r"^[^\x00]+$")


@router.get("", response_model=ApiResponse[dict], summary="已提报款式及当前负责人")
def list_submitted(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=50),
    q: str = Query("", max_length=100, pattern=r"^[^\x00]*$"),
    user: dict = Depends(require_business_session),
    db: Session = Depends(get_db),
):
    return ApiResponse(data=buyer_owners.list_submitted(db, user=user, page=page, page_size=page_size, q=q))


@router.get("/requests/{request_id}", response_model=ApiResponse[dict], summary="回读本人负责人改派结果")
def read_receipt(request_id: UUID4, user: dict = Depends(require_business_session), db: Session = Depends(get_db)):
    try:
        return ApiResponse(data=buyer_owners.get_receipt(db, user=user, request_id=str(request_id)))
    except buyer_owners.AssignmentError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.put("/{draft_uuid}", response_model=ApiResponse[dict], summary="修改单款提报负责人")
def assign_owner(
    draft_uuid: UUID4, body: Assignment, request: Request,
    user: dict = Depends(require_business_session), db: Session = Depends(get_db),
):
    try:
        data = buyer_owners.assign(db, user=user, draft_uuid=str(draft_uuid), **body.model_dump(mode="json"))
    except buyer_owners.AssignmentError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    audit_context(request, target=str(draft_uuid))
    return ApiResponse(data=data)
