"""运营备货申请清单、整次明细、提交与原请求回读。"""

from datetime import date, timezone
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, UUID4, field_serializer, field_validator
from sqlalchemy import func, literal, select, text, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from jinbankuai.api.oplog import audit_context
from jinbankuai.api.routes.auth import can_view_stocking_history, require_business_session
from jinbankuai.api.schemas import ApiResponse, PageData
from jinbankuai.config import get_settings
from jinbankuai.storage.db import get_db
from jinbankuai.storage.models import JbkStockingRequest
from jinbankuai.storage.stocking_metrics import read_goods_metrics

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
    goods_no: str
    line_count: int
    total_quantity: int
    first_arrival_date: date
    last_arrival_date: date


class StockingListQuery(BaseModel):
    page: int = Field(1, ge=1)
    page_size: int = Field(20, ge=1, le=100)
    goods_no: Annotated[str, StringConstraints(strip_whitespace=True, max_length=64)] = ""
    channel: Annotated[str, StringConstraints(strip_whitespace=True)] = ""
    category: Annotated[str, StringConstraints(strip_whitespace=True)] = ""
    applicant_name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=128)] = ""


class StockingPage(PageData[StockingSummary]):
    applied_filters: dict[str, str]


class StockingDetailLine(BaseModel):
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
def list_stocking_requests(query: Annotated[StockingListQuery, Query()], request: Request,
                           db: Session = Depends(get_db)):
    actor = require_business_session(request)
    table = JbkStockingRequest.__table__
    conditions = [table.c.line_no == literal(1, literal_execute=True)]
    if not can_view_stocking_history(actor):
        conditions.append(table.c.applicant_open_id == actor["open_id"])
    if query.goods_no:
        line = table.alias("matching_line")
        conditions.append(select(1).where(
            line.c.applicant_open_id == table.c.applicant_open_id,
            line.c.submitted_at == table.c.submitted_at,
            line.c.goods_no.icontains(query.goods_no, autoescape=True),
        ).exists())
    if query.channel:
        conditions.append(table.c.channel == query.channel)
    if query.category:
        conditions.append(table.c.category == query.category)
    if query.applicant_name:
        conditions.append(table.c.applicant_name.contains(query.applicant_name, autoescape=True))

    heads = (select(table.c.applicant_open_id, table.c.applicant_name, table.c.submitted_at, table.c.channel,
                    table.c.category, table.c.goods_no)
             .where(*conditions)
             .order_by(table.c.submitted_at.desc(), table.c.applicant_open_id.desc())
             .offset((query.page - 1) * query.page_size).limit(query.page_size).subquery())
    summary = (select(func.count().label("line_count"), func.sum(table.c.quantity).label("total_quantity"),
                      func.min(table.c.expected_arrival_date).label("first_arrival_date"),
                      func.max(table.c.expected_arrival_date).label("last_arrival_date"))
               .where(table.c.applicant_open_id == heads.c.applicant_open_id,
                      table.c.submitted_at == heads.c.submitted_at).lateral())
    rows = db.execute(select(heads, summary).join(summary, true())
                      .order_by(heads.c.submitted_at.desc(), heads.c.applicant_open_id.desc())).mappings()
    items = [StockingSummary.model_validate(row) for row in rows]
    total = db.scalar(select(func.count()).select_from(table).where(*conditions))
    applied_filters = {key: value for key, value in query.model_dump(exclude={"page", "page_size"}).items() if value}
    return ApiResponse(data=StockingPage(items=items, total=total, page=query.page, page_size=query.page_size,
                                         applied_filters=applied_filters))


@router.get("/detail", response_model=ApiResponse[StockingDetail], summary="按申请人和完整提交时间读取所有备货明细")
def get_stocking_detail(request: Request, submitted_at: AwareDatetime,
                        applicant_open_id: Annotated[str, Query(min_length=1, max_length=64)],
                        db: Session = Depends(get_db)):
    actor = require_business_session(request)
    if applicant_open_id != actor["open_id"] and not can_view_stocking_history(actor, allow_purchase_review=True):
        raise HTTPException(403, "当前账号无权查看该备货申请")
    lines = list(db.scalars(
        select(JbkStockingRequest)
        .where(JbkStockingRequest.applicant_open_id == applicant_open_id, JbkStockingRequest.submitted_at == submitted_at)
        .order_by(JbkStockingRequest.line_no)
    ))
    if not lines:
        raise HTTPException(404, NOT_FOUND)
    first = lines[0]
    metrics = read_goods_metrics(db, (row.goods_no for row in lines))
    return ApiResponse(data=StockingDetail(
        **StockingSubmission.model_validate(first).model_dump(),
        description=first.description,
        lines=[StockingDetailLine(
            line_no=row.line_no, goods_no=row.goods_no, quantity=row.quantity,
            expected_arrival_date=row.expected_arrival_date, **metrics[row.goods_no],
        ) for row in lines],
    ))


@router.post("", response_model=ApiResponse[StockingReceipt], summary="提交运营备货申请")
def submit_stocking_request(body: StockingRequest, request: Request, db: Session = Depends(get_db)):
    user = require_business_session(request)
    if not get_settings().jinbankuai_write_enabled:
        raise HTTPException(403, "写入功能未启用")
    if user["open_id"] != body.expected_applicant_open_id:
        raise HTTPException(409, "登录账号已变化，请回到原账号核对申请")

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
