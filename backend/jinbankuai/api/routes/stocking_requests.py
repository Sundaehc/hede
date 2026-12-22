"""运营备货申请清单、整次明细、提交与原请求回读。"""

from datetime import date, timezone
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, UUID4, field_serializer, field_validator
from sqlalchemy import func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from jinbankuai.api.oplog import audit_context
from jinbankuai.api.routes.auth import can_view_stocking_history, require_business_session
from jinbankuai.api.schemas import ApiResponse, PageData
from jinbankuai.api.purchase_responses import SizeRow, StockingProgress
from jinbankuai.domain.purchase_access import purchase_access
from jinbankuai.storage.db import get_db
from jinbankuai.storage.models import JbkStockingRequest
from jinbankuai.storage.purchase_details import read_line_details
from jinbankuai.storage.stocking_metrics import read_goods_metrics
from jinbankuai.storage import purchase_demands as demands

router = APIRouter(prefix="/stocking-requests")
NOT_FOUND = "未找到该备货申请"


class StockingLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    goods_no: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=64,
                                               pattern=r"^[A-Za-z0-9]+$")]
    quantity: Annotated[int, Field(strict=True, gt=0, le=2_147_483_647)]
    expected_arrival_date: date

    @field_validator("expected_arrival_date", mode="before")
    @classmethod
    def validate_arrival_date(cls, value):
        if isinstance(value, str):
            try:
                parsed = date.fromisoformat(value)
                if parsed.isoformat() == value:
                    return parsed
            except ValueError:
                pass
        raise ValueError("期望到货日期必须是有效的 YYYY-MM-DD 日期")


class StockingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: UUID4
    expected_applicant_open_id: Annotated[str, Field(min_length=1, max_length=64)]
    channel: Literal["全平台", "天猫", "唯品", "得物", "抖音", "京东", "拼多多"]
    category: Literal["老款", "新品", "活动", "季节", "其它"]
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    lines: Annotated[list[StockingLine], Field(min_length=1, max_length=200)]


class StockingReceipt(BaseModel):
    request_id: UUID4
    submitted_at: AwareDatetime
    line_count: int


class StockingSubmission(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    applicant_open_id: str
    applicant_name: str
    submitted_at: AwareDatetime
    channel: str
    category: str

    @field_validator("submitted_at")
    @classmethod
    def as_utc(cls, value):
        return value.astimezone(timezone.utc)


class StockingSummary(StockingSubmission):
    request_id: UUID4
    status: str
    reviewer_name: str | None
    goods_no: str
    line_count: int
    total_quantity: int
    first_arrival_date: date
    last_arrival_date: date


class StockingListQuery(BaseModel):
    page: int = Field(1, ge=1, le=2_147_483_647)
    page_size: int = Field(20, ge=1, le=100)
    goods_no: Annotated[str, StringConstraints(strip_whitespace=True, max_length=64)] = ""
    channel: Annotated[str, StringConstraints(strip_whitespace=True)] = ""
    category: Annotated[str, StringConstraints(strip_whitespace=True)] = ""
    applicant_name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=128)] = ""


class StockingPage(PageData[StockingSummary]):
    applied_filters: dict[str, str]


class StockingDetailLine(BaseModel):
    style_no: str | None
    size_breakdown: list[SizeRow] | None
    status: str
    forwarded_at: AwareDatetime | None
    forwarded_by: str | None
    forward_note: str | None
    confirmation_action: str | None
    confirmation_note: str | None
    reviewer_name: str | None
    reviewed_at: AwareDatetime | None
    review_note: str | None
    demand_no: str | None
    approved_quantity: int | None
    approved_arrival_date: date | None
    line_no: int
    goods_no: str
    quantity: int
    expected_arrival_date: date
    estimated_cost: Decimal | None
    inventory_quantity: int | None
    warehouse_inventory_quantity: int | None
    in_transit_inventory_quantity: int | None
    sales_3d: int | None
    sales_7d: int | None
    sales_15d: int | None
    sales_30d: int | None

    @field_serializer("estimated_cost", when_used="json")
    def serialize_estimated_cost(self, value: Decimal | None) -> str | None:
        if value is None:
            return None
        return "0" if value == 0 else format(value, "f")


class StockingDetail(StockingSubmission):
    request_id: UUID4
    status: str
    reviewer_name: str | None
    description: str
    lines: list[StockingDetailLine]


def _read_retry(db: Session, request_id: UUID, open_id: str) -> list[JbkStockingRequest]:
    return list(db.scalars(
        select(JbkStockingRequest)
        .where(JbkStockingRequest.request_id == request_id, JbkStockingRequest.applicant_open_id == open_id)
        .order_by(JbkStockingRequest.line_no)
    ))


def _receipt(lines: list[JbkStockingRequest]) -> StockingReceipt:
    return StockingReceipt(request_id=lines[0].request_id,
                           submitted_at=lines[0].submitted_at.astimezone(timezone.utc), line_count=len(lines))


@router.get("", response_model=ApiResponse[StockingPage], summary="筛选并按提交批次列出运营备货申请")
def list_stocking_requests(query: Annotated[StockingListQuery, Query()], request: Request, db: Session = Depends(get_db)):
    actor = require_business_session(request)
    own_id = None if can_view_stocking_history(actor) else actor["open_id"]
    total, items = demands.stocking_page(db, query, applicant_open_id=own_id)
    applied_filters = {key: value for key, value in query.model_dump(exclude={"page", "page_size"}).items() if value}
    return ApiResponse(data=StockingPage(items=items, total=total, page=query.page, page_size=query.page_size,
                                         applied_filters=applied_filters))


@router.get("/detail", response_model=ApiResponse[StockingDetail], summary="按申请人和完整提交时间读取所有备货明细")
def get_stocking_detail(request: Request, submitted_at: AwareDatetime, applicant_open_id: Annotated[str, Query(min_length=1, max_length=64)],
                        db: Session = Depends(get_db)):
    actor = require_business_session(request)
    if applicant_open_id != actor["open_id"] and not can_view_stocking_history(actor, allow_purchase_review=True):
        raise HTTPException(403, "当前账号无权查看该备货申请")
    rows = demands.by_applicant(db, applicant_open_id, submitted_at)
    metrics = read_goods_metrics(db, (row["goods_no"] for row in rows))
    return ApiResponse(data=StockingDetail(
        **demands.fields(rows[0], (*demands.IDENTITY, "channel", "category", "description")),
        status=demands.batch_status(rows), reviewer_name=demands.batch_reviewer(rows),
        lines=[StockingDetailLine(**demands.detail_line(row), **metrics[row["goods_no"]], **extra)
               for row, extra in zip(rows, read_line_details(db, rows), strict=True)],
    ))


@router.get("/progress", response_model=ApiResponse[StockingProgress], summary="按运营申请追溯初审与采购确认的飞书身份和时间")
def progress(request: Request, submitted_at: AwareDatetime, applicant_open_id: Annotated[str, Query(min_length=1, max_length=64)],
             db: Session = Depends(get_db)):
    actor = require_business_session(request)
    if applicant_open_id != actor["open_id"] and not can_view_stocking_history(actor, allow_purchase_review=True):
        raise HTTPException(403, "当前账号无权查看该备货申请")
    rows = demands.by_applicant(db, applicant_open_id, submitted_at)
    return ApiResponse(data=dict(**demands.fields(rows[0], ("request_id", "applicant_open_id", "submitted_at")),
                                 status=demands.batch_status(rows), reviewer_name=demands.batch_reviewer(rows),
                                 events=demands.timeline(rows)))


@router.post("", response_model=ApiResponse[StockingReceipt], summary="提交运营备货申请")
def submit_stocking_request(body: StockingRequest, request: Request, db: Session = Depends(get_db)):
    user = require_business_session(request)
    if not purchase_access(user).can_stock:
        raise HTTPException(403, "仅获授权的运营人员可新增备货申请，且须启用业务写入")
    if user["open_id"] != body.expected_applicant_open_id:
        raise HTTPException(409, "登录账号已变化，请回到原账号核对申请")

    demands.lock_ids(db, body.request_id)
    if db.scalar(select(demands.ACTION.c.request_id).where(demands.ACTION.c.request_id == body.request_id)):
        raise HTTPException(409, "该编号已用于采购操作，请核对原申请")
    open_id = user["open_id"]
    table = JbkStockingRequest.__table__
    # 同账号的提交串行取时。数据库时钟同一微秒或短暂回拨时仍生成不同的申请键。
    lock_key = f"{table.schema}:stocking:{open_id}"
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(lock_key, 0))))
    previous_time = select(func.max(table.c.submitted_at)).where(table.c.applicant_open_id == open_id).scalar_subquery()
    submitted_at = db.scalar(select(func.greatest(func.clock_timestamp(), previous_time + text("interval '1 microsecond'"))))
    header = dict(request_id=body.request_id, channel=body.channel, category=body.category,
                  description=body.description, submitted_at=submitted_at,
                  applicant_open_id=open_id, applicant_name=user["name"])
    values = [dict(header, line_no=index, goods_no=line.goods_no.upper(), quantity=line.quantity,
                   expected_arrival_date=line.expected_arrival_date) for index, line in enumerate(body.lines, 1)]
    # 只用首行竞争申请编号，避免重试增加明细或留下半份申请。
    first = insert(table).values(values[0]).on_conflict_do_nothing(constraint="uq_jbk_stocking_request_retry")
    created = db.scalar(first.returning(table.c.request_id))
    if created is not None and len(values) > 1:
        db.execute(insert(table), values[1:])

    lines = _read_retry(db, body.request_id, open_id)
    fields = ("line_no", "channel", "category", "description", "goods_no", "quantity", "expected_arrival_date")
    if len(lines) != len(values) or any(
        getattr(row, field) != expected[field] for row, expected in zip(lines, values) for field in fields
    ):
        raise HTTPException(409, "该申请编号已被使用，请核对原申请")

    receipt = _receipt(lines)
    db.commit()
    audit_context(request, target=str(body.request_id), status="submitted")
    return ApiResponse(data=receipt)


@router.get("/requests/{request_id}", response_model=ApiResponse[StockingReceipt], summary="核对本人原备货申请")
def get_stocking_request(request_id: UUID4, request: Request, db: Session = Depends(get_db)):
    user = require_business_session(request)
    lines = _read_retry(db, request_id, user["open_id"])
    if not lines:
        raise HTTPException(404, NOT_FOUND)
    return ApiResponse(data=_receipt(lines))
