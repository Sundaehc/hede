"""Purchase demands stop at a confirmed demand number, with no writes to the purchasing system."""
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, UUID4, field_validator, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from jinbankuai.api.oplog import audit_context
from jinbankuai.api.routes.auth import require_business_session
from jinbankuai.api.schemas import ApiResponse
from jinbankuai.api.purchase_responses import (ConfirmationReceipt, Created, DemandPage, ManualDetail, ReviewPanel,
                                    SubmissionReceipt)
from jinbankuai.domain.purchase_access import purchase_access
from jinbankuai.domain.purchase_sizes import MAX_QUANTITY, MAX_SIZES
from jinbankuai.storage import purchase_actions as actions
from jinbankuai.storage.db import get_db
from jinbankuai.storage.purchase_demands import demand_page, public_line, source_rows
from jinbankuai.storage.purchase_details import read_line_details
from jinbankuai.storage.purchase_excel import MAX_FILE_BYTES, template_bytes
from jinbankuai.storage.stocking_metrics import read_goods_metrics


class PurchaseRoute(APIRoute):
    """Check Hede access and bound multipart traffic before FastAPI spools attachments."""

    def get_route_handler(self):
        handler = super().get_route_handler()
        if "POST" not in self.methods or not self.path.endswith(("/purchase-requests", "/attachments")):
            return handler
        limit = (21 if self.path.endswith("/attachments") else 11) * 1024 * 1024

        async def guarded(request: Request):
            await run_in_threadpool(require_business_session, request)
            length = request.headers.get("content-length", "0")
            if not length.isascii() or not length.isdigit() or len(length) > 15 or int(length) > limit:
                raise HTTPException(413, "采购上传文件过大")
            received = 0

            async def bounded_receive():
                nonlocal received
                message = await request.receive()
                received += len(message.get("body", b""))
                if received > limit:
                    raise HTTPException(413, "采购上传文件过大")
                return message

            return await handler(Request(request.scope, bounded_receive))

        return guarded


router = APIRouter(prefix="/purchase-requests", route_class=PurchaseRoute)
Db = Annotated[Session, Depends(get_db)]
User = Annotated[dict, Depends(require_business_session)]
LineNo = Annotated[int, Field(strict=True, ge=1, le=200)]
Version = Annotated[int, Field(strict=True, ge=1, le=2_147_483_647)]
Code = Annotated[str, StringConstraints(strip_whitespace=True, max_length=64)]
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Page(Strict):
    page: int = Field(1, ge=1, le=2_147_483_647)
    page_size: int = Field(20, ge=1, le=100)
    goods_no: Code = ""
    applicant_name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=128)] = ""
    source: Literal["manual", "stocking_request"] | None = None


class Pending(Page):
    scope: Literal["request"] | None = None


class Confirmations(Page):
    status: Literal["approved", "rejected", "confirming"] | None = None


class Reviews(Page):
    status: Literal["approved", "rejected"] | None = None


class Orders(Page):
    demand_no: Code = ""


class ReviewKey(Strict):
    request_id: UUID4
    scope: Literal["request"] | None = None
    line_no: int | None = Field(None, ge=1, le=200)

    @model_validator(mode="after")
    def exactly_one(self):
        if bool(self.scope) == bool(self.line_no):
            raise ValueError("请指定整份申请或单条人工明细")
        return self


class SizeInput(Strict):
    size: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=16)]
    quantity: Annotated[int, Field(strict=True, ge=0, le=MAX_QUANTITY)]


class Target(Strict):
    line_no: LineNo
    expected_revision: Version
    size_breakdown: list[SizeInput] | None = Field(None, min_length=1, max_length=MAX_SIZES,
                                                 description="初审送交时逐行必填，驳回时省略")


class Operation(Strict):
    request_id: UUID4
    expected_reviewer_open_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]
    source_request_id: UUID4
    expected_revision: Version
    action: Literal["submit", "reject"]
    review_note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]

    @model_validator(mode="after")
    def check_note(self):
        if self.action == "reject" and not self.review_note:
            raise ValueError("驳回须填写原因")
        if "\x00" in self.review_note:
            raise ValueError("意见含不可用字符")
        return self


class WholeSubmission(Operation):
    scope: Literal["request"]
    targets: list[Target] = Field(min_length=1, max_length=200)


class LineSubmission(Operation):
    line_no: LineNo


class Confirmation(LineSubmission):
    approved_quantity: Version
    approved_arrival_date: date

    @field_validator("approved_arrival_date", mode="before")
    @classmethod
    def date_only(cls, value):
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError("核准到货日期须为 YYYY-MM-DD")
        return value


@router.post("/{request_id}/{line_no}/decision", deprecated=True, summary="旧版逐行审核已迁移")
def retired_decision(request_id: UUID, line_no: int, user: User):
    # Old clients must not bypass whole-request review, size checks or final confirmation.
    raise HTTPException(410, "逐行审核已停用，请刷新采购需求页面后按整单初审、逐行确认办理")


def _save(request, db, user, method, key, *args):
    try:
        data = method(db, user, purchase_access(user), *args)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "原记录已变化，请查询本次请求结果") from exc
    audit_context(request, target=str(key), status=data.get("status") or data.get("action") or "uploaded")
    return ApiResponse(data=data)


async def _unique_fields(request: Request):
    form = await request.form()
    keys = ({"request_id", "expected_applicant_open_id"} if request.url.path.endswith("/purchase-requests")
            else {"upload_id", "expected_revision", "expected_reviewer_open_id"})
    if set(form) != {*keys, "files"} or any(len(form.getlist(k)) != 1 for k in keys):
        raise HTTPException(422, "请只提交约定的文件及唯一操作字段")


def _read_files(files):
    # Starlette's multipart parser has already spooled large parts. Never read unbounded data into memory.
    if len(files) > 10 or sum(f.size or 0 for f in files) > actions.MAX_BATCH:
        raise HTTPException(413, "每次最多 10 个附件，合计不超过 20 MiB")
    result = []
    for f in files:
        data = f.file.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise HTTPException(413, "单个文件不能超过 10 MiB")
        result.append((f.filename, data))
    return result


@router.get("/pending", response_model=ApiResponse[DemandPage], summary="运营按整份待审，无 scope 时兼容旧明细")
def pending(query: Annotated[Pending, Query()], db: Db, user: User):
    return ApiResponse(data=demand_page(db, purchase_access(user), query, "pending"))


@router.get("/reviews", response_model=ApiResponse[DemandPage], summary="已办审核记录，只读")
def reviews(query: Annotated[Reviews, Query()], db: Db, user: User):
    return ApiResponse(data=demand_page(db, purchase_access(user), query, "reviews"))


@router.get("/confirmations", response_model=ApiResponse[DemandPage], summary="运营初审送交及商品组直接新增的明细，包括终态")
def confirmations(query: Annotated[Confirmations, Query()], db: Db, user: User):
    return ApiResponse(data=demand_page(db, purchase_access(user), query, "confirmations"))


@router.get("/orders", response_model=ApiResponse[DemandPage], summary="采购确认通过后生成的需求单")
def orders(query: Annotated[Orders, Query()], db: Db, user: User):
    return ApiResponse(data=demand_page(db, purchase_access(user), query, "orders"))


@router.get("/detail", response_model=ApiResponse[ManualDetail], summary="人工采购明细与当前指标")
def detail(request_id: UUID4, line_no: Annotated[int, Query(ge=1, le=200)], db: Db, user: User):
    access = purchase_access(user)
    row = next((r for r in source_rows(db, request_id) if r["source"] == "manual" and r["line_no"] == line_no), None)
    if not row:
        raise HTTPException(404, "未找到人工采购明细")
    if not access.team and row["applicant_open_id"] != access.actor:
        raise HTTPException(403, "无权查看该人工明细")
    item = public_line(row, access)
    metrics = read_goods_metrics(db, [row["goods_no"]])[row["goods_no"]]
    cost = metrics["estimated_cost"]
    if cost is not None:
        metrics["estimated_cost"] = format(cost, "f") if cost else "0"
    return ApiResponse(data={**item, **metrics, **read_line_details(db, [row])[0]})


@router.get("/review-panel", response_model=ApiResponse[ReviewPanel], summary="读取待审目标、版本、附件及上传权限")
def panel(key: Annotated[ReviewKey, Query()], db: Db, user: User):
    return ApiResponse(data=actions.panel(db, purchase_access(user), key))


@router.get("/template", response_class=Response, responses={200: {"content": {XLSX: {}}}}, summary="采购需求共用模板")
def template(user: User):
    access = purchase_access(user)
    if not (access.create or access.review):
        raise HTTPException(403, "仅采购需求新增人和初审人可下载模板")
    return Response(content=template_bytes(), media_type=XLSX, headers={
        "Content-Disposition": 'attachment; filename="purchase-demand.xlsx"', "X-Content-Type-Options": "nosniff"})


@router.post("", response_model=ApiResponse[Created], dependencies=[Depends(_unique_fields)], summary="商品组上传 Excel，创建成功后逐行进入采购确认")
def upload(request: Request, db: Db, user: User, request_id: Annotated[UUID4, Form()],
           expected_applicant_open_id: Annotated[str, Form(min_length=1, max_length=64)],
           files: Annotated[list[UploadFile], File()]):
    purchase_access(user).check_write("create", expected_applicant_open_id)
    if len(files) != 1:
        raise HTTPException(422, "新增需求请上传一份采购需求模板")
    payload = _read_files(files)
    return _save(request, db, user, actions.create, request_id, request_id, expected_applicant_open_id, payload)


@router.post("/attachments", response_model=ApiResponse[ReviewPanel], dependencies=[Depends(_unique_fields)], summary="按运营申请保存审核附件，不推进审批")
def attachments(key: Annotated[ReviewKey, Query()], request: Request, db: Db, user: User,
                upload_id: Annotated[UUID4, Form()], expected_revision: Annotated[int, Form(ge=1)],
                expected_reviewer_open_id: Annotated[str, Form(min_length=1, max_length=64)],
                files: Annotated[list[UploadFile], File()]):
    purchase_access(user).check_write("review", expected_reviewer_open_id)
    payload = _read_files(files)
    return _save(request, db, user, actions.attach, key.request_id, key, upload_id,
                 expected_reviewer_open_id, expected_revision, payload)


@router.post("/submissions", response_model=ApiResponse[SubmissionReceipt], summary="商品组整单初审运营申请，一次提交或驳回全部目标行")
def submit(body: WholeSubmission | LineSubmission, request: Request, db: Db, user: User):
    return _save(request, db, user, actions.submit, body.source_request_id, body)


@router.post("/confirmations", response_model=ApiResponse[ConfirmationReceipt], summary="采购按行终审，同意才生成需求单")
def confirm(body: Confirmation, request: Request, db: Db, user: User):
    return _save(request, db, user, actions.confirm, body.source_request_id, body)


@router.get("/requests/{request_id}", response_model=ApiResponse[Created | SubmissionReceipt | ConfirmationReceipt], summary="按编号核对本人原采购回执")
def receipt(request_id: UUID4, db: Db, user: User):
    return ApiResponse(data=actions.read_receipt(db, user, request_id))
