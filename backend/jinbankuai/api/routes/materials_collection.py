"""Authenticated materials entry, preview and submission for one permanent UUID."""

from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Path, Query, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field as ModelField, TypeAdapter, ValidationError, create_model
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from jinbankuai.api.routes.auth import _secret, current_user
from jinbankuai.api.schemas import ApiResponse, PageData, StyleImage, SupplierOption
from jinbankuai.storage import materials_collection as collection
from jinbankuai.storage import materials_fields as fields
from jinbankuai.storage.db import get_db
from jinbankuai.storage.materials_import import MAX_BYTES
from jinbankuai.storage.materials_workbook import MAX_ROWS, MAX_VARIANTS
from jinbankuai.storage.meeting_workflow import WorkflowConflict

router = APIRouter()
UUID_PATTERN = r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"
IdentityPath = Annotated[str, Path(pattern=UUID_PATTERN)]
REQUEST_ID_PATTERN = r"^[A-Za-z0-9_.:-]{1,64}$"
SHA256_PATTERN = r"^[0-9a-f]{64}$"
NO_STORE = "private, no-store"


class UploadDetails(BaseModel):
    filename: str
    sha256: str
    sheet_name: str | None = None
    style_code: str | None = None
    factory_no: str | None = None
    variant_count: int | None = None
    stated_uuid: str | None = None
    download_url: str | None = None


VariantEdits = create_model(
    "VariantEdits", __config__=ConfigDict(extra="forbid"),
    row_number=(int, ModelField(strict=True, ge=1, le=MAX_ROWS)),
    **{field: (str | None, None) for field in fields.EDITABLE_FIELDS},
)
_row_edits = TypeAdapter(Annotated[list[VariantEdits], ModelField(max_length=MAX_VARIANTS)])


class Variant(VariantEdits):
    sku: str | None = None
    factory_no: str | None = None
    material: str | None = None
    factory: str | None = None


class MaterialIssue(BaseModel):
    row_number: int
    field: str
    value: str | None
    code: str
    message: str


class MaterialsSubmission(BaseModel):
    source: Literal["manual", "workbook"]
    sha256: str
    remark: str | None = None
    variants: list[Variant]


class MaterialsVersion(BaseModel):
    style_no: str | None
    collection: MaterialsSubmission | None = None
    upload: UploadDetails | None = None
    fields: dict | None = None


class MaterialsCorrection(BaseModel):
    event_type: Literal["materials_corrected", "materials_factory_changed"] = "materials_corrected"
    request_id: str
    occurred_at: datetime
    actor: dict
    reason: str
    before: MaterialsVersion
    after: MaterialsVersion


class MaterialsItem(BaseModel):
    permanent_style_id: str
    style_no: str | None
    image: StyleImage | None = None
    buyer_label: str | None = None
    brand_name: str
    factory: str | None = None
    factory_no: str | None = None
    current_node: str | None = None
    status: Literal["pending", "completed"]
    revision: int
    can_submit: bool
    can_correct: bool | None = None
    can_edit_factory: bool = False
    factory_supplier: SupplierOption | None = None
    can_edit_style_no: bool | None = None
    unavailable_reason: str | None = None
    entered_at: datetime
    completed_at: datetime | None = None
    upload: UploadDetails | None = None
    collection: MaterialsSubmission | None = None


class FactoryChangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    request_id: str = ModelField(pattern=REQUEST_ID_PATTERN)
    expected_actor_open_id: str = ModelField(min_length=1, max_length=128)
    expected_revision: int = ModelField(ge=0)
    expected_factory: str | None = ModelField(max_length=128)
    expected_supplier_id: str | None = ModelField(max_length=19)
    supplier_id: str = ModelField(pattern=r"^[1-9][0-9]{0,18}$")
    supplier_name: str = ModelField(min_length=1, max_length=128)
    factory_code: str | None = ModelField(max_length=fields.MAX_FIELD_TEXT)
    reason: str = ModelField(min_length=1, max_length=fields.MAX_REMARK)


class FactoryChangeResult(BaseModel):
    request_id: str
    permanent_style_id: str
    node: Literal["资料收集"]
    event_type: Literal["materials_factory_changed"]
    status: Literal["active", "passed"]
    revision: int
    previous_factory: str | None
    supplier: SupplierOption
    occurred_at: datetime
    replayed: bool


class MaterialsPreview(UploadDetails):
    permanent_style_id: str
    revision: int
    matched_factory_no: str | None = None
    variants: list[Variant]
    warnings: list[str]
    preview_token: str
    issues: list[MaterialIssue]
    dictionary_available: bool


class AttributeOption(BaseModel):
    id: int
    value: str


class AttributeType(BaseModel):
    label: str
    options: list[AttributeOption]


class MaterialsAttributes(BaseModel):
    brand_scope: str
    fields: dict[str, AttributeType]


class ValidationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = ModelField(ge=0)
    style_no: str = ModelField(min_length=1, max_length=32)
    correction_reason: str | None = ModelField(default=None, max_length=fields.MAX_REMARK)
    variants: list[VariantEdits] = ModelField(min_length=1, max_length=MAX_VARIANTS)
    remark: str | None = ModelField(default=None, max_length=fields.MAX_REMARK)
    source: Literal["manual", "workbook"] = "manual"
    factory_no: str | None = ModelField(default=None, max_length=fields.MAX_FIELD_TEXT)


class ManualSubmitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = ModelField(ge=0)
    style_no: str = ModelField(min_length=1, max_length=32)
    correction_reason: str | None = ModelField(default=None, max_length=fields.MAX_REMARK)
    variants: list[VariantEdits] = ModelField(min_length=1, max_length=MAX_VARIANTS)
    remark: str | None = ModelField(default=None, max_length=fields.MAX_REMARK)
    request_id: str = ModelField(pattern=REQUEST_ID_PATTERN)
    sha256: str = ModelField(pattern=SHA256_PATTERN)


class ValidationResult(BaseModel):
    issues: list[MaterialIssue]
    dictionary_available: bool
    can_submit: bool
    sha256: str | None
    style_no: str
    collection_source: Literal["manual", "workbook"]


class MaterialsRequestResult(BaseModel):
    request_id: str
    state: Literal["recorded", "unknown"]
    result: dict | None
    retry_allowed: Literal[False] = False
    message: str


@router.get("/materials-collection", response_model=ApiResponse[PageData[MaterialsItem]], summary="资料收集工作区：按永久 UUID 查询")
def list_items(
    request: Request, response: Response,
    status: Literal["pending", "completed", "all"] = "pending",
    style_no: str | None = Query(None, min_length=1, max_length=32, pattern=r"^[^\x00]+$"),
    permanent_style_id: str | None = Query(None, pattern=UUID_PATTERN),
    factory: str | None = Query(None, min_length=1, max_length=256, pattern=r"^[^\x00]+$"),
    page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100), db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = NO_STORE
    return ApiResponse(data=collection.list_items(
        db, status=status, page=page, page_size=page_size, style_no=style_no,
        permanent_style_id=permanent_style_id, factory=factory, include_upload=current_user(request) is not None))


@router.get("/materials-collection/attributes", response_model=ApiResponse[MaterialsAttributes],
            summary="读取商品中台千百度女鞋辅助材质选项")
def attributes(request: Request, response: Response, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login
    _require_login(request)
    response.headers["Cache-Control"] = NO_STORE
    try:
        return ApiResponse(data=fields.attributes(db))
    except fields.DictionaryUnavailable as exc:
        raise HTTPException(503, {"code": "dictionary_unavailable", "message": str(exc)}) from exc


@router.get("/materials-collection/requests/{request_id}", response_model=ApiResponse[MaterialsRequestResult],
            summary="提交结果不明时，按原请求 ID 回读资料收集")
def request_result(request_id: Annotated[str, Path(pattern=REQUEST_ID_PATTERN)], request: Request,
                   response: Response, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login
    user = _require_login(request)
    response.headers["Cache-Control"] = NO_STORE
    try:
        return ApiResponse(data=collection.request_result(db, request_id, actor_id=user["open_id"]))
    except WorkflowConflict as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/materials-collection/{permanent_style_id}", response_model=ApiResponse[MaterialsItem], summary="读取本款资料收集与收件绑定记录")
def detail(permanent_style_id: IdentityPath, request: Request, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = NO_STORE
    row = collection.detail(db, permanent_style_id, include_upload=current_user(request) is not None)
    if row is None:
        raise HTTPException(404, "未找到该永久 UUID 的资料收集记录")
    return ApiResponse(data=row)


@router.get("/materials-collection/{permanent_style_id}/corrections",
            response_model=ApiResponse[PageData[MaterialsCorrection]], summary="查看本款资料更正前后的记录")
def correction_history(permanent_style_id: IdentityPath, request: Request, response: Response,
                       page: int = Query(1, ge=1, le=2147483647),
                       page_size: int = Query(5, ge=1, le=20), db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login
    _require_login(request)
    response.headers["Cache-Control"] = NO_STORE
    data = collection.corrections(db, permanent_style_id, page=page, page_size=page_size)
    if data is None:
        raise HTTPException(404, "未找到该永久 UUID 的资料收集记录")
    return ApiResponse(data=data)


def _read(file):
    raw = file.file.read(MAX_BYTES + 1)
    if not raw:
        raise HTTPException(400, "资料表为空，请选择有效的 Excel 文件")
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "资料表不能超过 5 MB")
    return raw


def _edit_rows(variants):
    return [row.model_dump(exclude_unset=True) for row in variants]


def _commit_submission(db, submitter):
    try:
        result = submitter()
        db.commit()
        return result
    except fields.MaterialIssue as exc:
        db.rollback()
        raise HTTPException(409, {"message": str(exc), "issues": exc.issues}) from exc
    except WorkflowConflict as exc:
        db.rollback()
        raise HTTPException(409, str(exc)) from exc
    except IntegrityError as exc:
        db.rollback()
        if getattr(exc.orig, "sqlstate", None) == "23505":
            raise HTTPException(409, "货号或资料记录已被其他提交更新，请刷新后核对") from exc
        raise
    except fields.DictionaryUnavailable as exc:
        db.rollback()
        raise HTTPException(503, {"code": "dictionary_unavailable", "message": str(exc)}) from exc
    except OSError as exc:
        db.rollback()
        raise HTTPException(503, "原资料暂不能保存，请稍后核对提交结果") from exc


@router.post("/materials-collection/{permanent_style_id}/factory", response_model=ApiResponse[FactoryChangeResult],
             summary="单独更换本款工厂，保留原资料、工厂货号和审批状态")
def change_factory(permanent_style_id: IdentityPath, body: FactoryChangeInput, request: Request,
                   response: Response, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login, _require_write, _workflow_actor
    user = _require_login(request)
    _require_write()
    response.headers["Cache-Control"] = NO_STORE
    return ApiResponse(data=_commit_submission(db, lambda: collection.change_factory(
        db, permanent_style_id, actor=_workflow_actor(user), **body.model_dump())))


@router.post("/materials-collection/{permanent_style_id}/validate", response_model=ApiResponse[ValidationResult],
             summary="校验待提交资料中的材质和字段（不写入、不推进）")
def validate(permanent_style_id: IdentityPath, body: ValidationRequest, request: Request,
             response: Response, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login
    _require_login(request)
    response.headers["Cache-Control"] = NO_STORE
    try:
        return ApiResponse(data=collection.validate(db, permanent_style_id, body.expected_revision,
                                                   _edit_rows(body.variants), body.remark,
                                                   source=body.source, factory_no=body.factory_no, style_no=body.style_no,
                                                   correction_reason=body.correction_reason))
    except WorkflowConflict as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/materials-collection/{permanent_style_id}/preview", response_model=ApiResponse[MaterialsPreview],
             summary="预览 Excel 本款资料（不写入、不推进）")
def preview(permanent_style_id: IdentityPath, request: Request, response: Response, file: UploadFile = File(...),
            expected_revision: int = Form(..., ge=0), db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login, _require_write
    user = _require_login(request)
    _require_write()
    try:
        data = collection.preview(db, permanent_style_id, expected_revision, _read(file), file.filename,
                                  actor_id=user["open_id"], secret=_secret())
    except WorkflowConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    response.headers["Cache-Control"] = NO_STORE
    return ApiResponse(data=data)


@router.post("/materials-collection/{permanent_style_id}/submit", response_model=ApiResponse[dict],
             summary="将预览的 Excel 绑定本款 UUID 并完成资料收集")
def submit(permanent_style_id: IdentityPath, request: Request, response: Response, file: UploadFile = File(...),
           expected_revision: int = Form(..., ge=0), request_id: str = Form(..., pattern=REQUEST_ID_PATTERN),
           style_no: str = Form(..., min_length=1, max_length=32),
           correction_reason: str | None = Form(None, max_length=fields.MAX_REMARK),
           sha256: str = Form(..., pattern=SHA256_PATTERN),
           preview_token: str = Form(..., pattern=r"^[0-9]{1,12}\.[0-9a-f]{64}$"),
           edits: str | None = Form(None, max_length=1_000_000),
           factory_no: str | None = Form(None, max_length=fields.MAX_FIELD_TEXT),
           remark: str | None = Form(None, max_length=fields.MAX_REMARK), db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login, _require_write, _workflow_actor
    user = _require_login(request)
    _require_write()
    try:
        edited = _edit_rows(_row_edits.validate_json(edits)) if edits is not None else []
    except ValidationError as exc:
        raise HTTPException(422, "Excel 修订须按原行号提交可编辑字段，不可更改原货号；工厂货号请在网页统一核对") from exc
    raw = _read(file)
    data = _commit_submission(db, lambda: collection.submit(
        db, permanent_style_id, expected_revision, request_id, sha256, preview_token, raw, file.filename,
        actor=_workflow_actor(user), secret=_secret(), edits=edited, remark=remark, factory_no=factory_no,
        style_no=style_no, correction_reason=correction_reason))
    response.headers["Cache-Control"] = NO_STORE
    return ApiResponse(data=data)


@router.post("/materials-collection/{permanent_style_id}/submit-manual", response_model=ApiResponse[dict],
             summary="绑定并提交手工填写的资料")
def submit_manual(permanent_style_id: IdentityPath, body: ManualSubmitRequest, request: Request,
                  response: Response, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login, _require_write, _workflow_actor
    user = _require_login(request)
    _require_write()
    data = _commit_submission(db, lambda: collection.submit_manual(
        db, permanent_style_id, body.expected_revision, body.request_id, body.sha256,
        _edit_rows(body.variants), body.remark, actor=_workflow_actor(user), style_no=body.style_no,
        correction_reason=body.correction_reason))
    response.headers["Cache-Control"] = NO_STORE
    return ApiResponse(data=data)


@router.get("/materials-collection/{permanent_style_id}/workbook", summary="下载本次绑定的原始资料表")
def workbook(permanent_style_id: IdentityPath, request: Request, db: Session = Depends(get_db)):
    from jinbankuai.api.routes.jinbankuai import _require_login
    _require_login(request)
    result = collection.workbook(db, permanent_style_id)
    if result is None:
        raise HTTPException(404, "该款没有可下载的原始资料表")
    raw, filename = result
    return Response(content=raw, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
                             "Cache-Control": NO_STORE, "X-Content-Type-Options": "nosniff"})
