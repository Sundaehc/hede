"""下单审批页面契约：回读资料收集证据，单独记录审批结果。"""
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from jinbankuai.api.schemas import BuyerSubmissionRecord, StyleImage


class ApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(min_length=1, max_length=64)
    permanent_style_id: str = Field(min_length=1, max_length=64)
    expected_revision: int = Field(ge=0)
    remark: str = Field(default="", max_length=2000)

    @field_validator("request_id", "permanent_style_id", "remark")
    @classmethod
    def valid_text(cls, value, info):
        if (info.field_name != "remark" and not value.strip()) or "\x00" in value:
            raise ValueError("不接受无效控制字符")
        return value


class ReviewDecisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(min_length=1, max_length=64)
    expected_revision: int = Field(ge=0)
    decision: Literal["pass", "reject"]
    evidence: str = Field(min_length=1, max_length=2000)
    correction_reason: str | None = Field(default=None, min_length=1, max_length=2000)

    @field_validator("request_id", "evidence", "correction_reason")
    @classmethod
    def valid_text(cls, value):
        if value is not None and (not value.strip() or "\x00" in value):
            raise ValueError("请求ID和结论说明须为有效非空文本")
        return value


class ReviewState(BaseModel):
    status: Literal["pending", "passed", "rejected"]
    revision: int | None
    decision: Literal["pass", "reject"] | None = None
    entered_at: datetime | None = None
    decided_at: datetime | None = None
    actor: dict | None = None
    node_owners: list[dict] = Field(default_factory=list)
    node_owner_role: Literal["cc"] = "cc"
    evidence: str | None = None


class MaterialsState(BaseModel):
    status: Literal["passed"] = "passed"
    revision: int
    passed_at: datetime | None
    actor: dict | None = None
    node_owners: list[dict] = Field(default_factory=list)
    node_owner_role: Literal["cc"] = "cc"
    completion_method: Literal["file_import", "manual_entry", "feishu_group_file", "unknown"]
    imported_fields: dict | None = None
    data_entry_status: Literal["awaiting_frontend_spec", "group_file_received", "manual_file_bound", "manual_entry"] = "awaiting_frontend_spec"
    workbook: dict | None = None
    remark: str | None = None
    variants: list[dict] = Field(default_factory=list)


class ReviewSource(BaseModel):
    source_key: str
    source_record_uuid: str
    source_revision: int
    active: bool
    buyer_label: str | None = None
    remark: str | None = None
    submission: BuyerSubmissionRecord | None = None
    submission_conflict: bool = False


class ReviewConclusionItem(BaseModel):
    permanent_style_id: str | None
    style_no: str | None
    is_pending_style: bool
    flow_status: str | None
    buyer_label: str | None = None
    image: StyleImage | None = None
    sources: list[ReviewSource] = Field(default_factory=list)
    source_conflict: bool = False
    materials: MaterialsState
    conclusion: ReviewState
    can_submit: bool
    can_correct: bool = False
    unavailable_reason: str | None = None


class ReviewConclusionPage(BaseModel):
    items: list[ReviewConclusionItem]
    total: int
    page: int
    page_size: int
    sort: Literal["materials_passed_at_desc", "materials_passed_at_asc"]
    review_status: Literal["pending", "passed", "rejected"] | None = None


class ReviewProductData(BaseModel):
    factory_no: str | None = None
    material: str | None = None
    cost: Decimal | None = None
    factory: str | None = None
    source: Literal["current_style_record"] = "current_style_record"


class ReviewConclusionDetail(ReviewConclusionItem):
    product_data: ReviewProductData
    buyer_sources: list[dict] = Field(default_factory=list)
    history: list[dict] = Field(default_factory=list)


class ReviewRequestResult(BaseModel):
    request_id: str
    state: Literal["recorded", "unknown"]
    result: dict | None
    retry_allowed: Literal[False] = False
    message: str
