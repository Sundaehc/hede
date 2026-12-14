"""登记QC工作页：产品级候选、在职QC人员和真实分配契约。"""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from jinbankuai.api.schemas import StyleImage


class QcAssignRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(min_length=1, max_length=64)
    expected_revision: int = Field(ge=0)
    expected_purchase_token: str = Field(pattern=r"^[a-f0-9]{64}$")
    qc_open_id: str = Field(min_length=1, max_length=64)
    evidence: str = Field(min_length=1, max_length=2000)
    correction_reason: str | None = Field(default=None, min_length=1, max_length=2000)

    @field_validator("request_id", "qc_open_id", "evidence", "correction_reason")
    @classmethod
    def valid_text(cls, value):
        if value is not None and (not value.strip() or "\x00" in value):
            raise ValueError("请填写有效账号、请求ID和分配依据")
        return value


class QcDepartment(BaseModel):
    id: str
    name: str | None


class QcPerson(BaseModel):
    id: str
    id_type: Literal["open_id"] = "open_id"
    name: str | None = None
    avatar_url: str | None = None
    job_title: str | None = None
    status: int | None = None
    primary_department_id: str | None = None
    departments: list[QcDepartment] = Field(default_factory=list)
    contact_synced_at: datetime | None = None


class QcPersonnelScope(BaseModel):
    status: Literal["available", "unavailable", "ambiguous", "invalid_configuration"]
    source: Literal["configured_departments", "unique_qc_department"]
    departments: list[QcDepartment]
    employment_status: Literal[1] = 1
    include_descendants: Literal[False] = False
    assignee_count: Literal[1] = 1
    factory_default: None = None
    eligible_person_count: int


class QcPersonPage(BaseModel):
    items: list[QcPerson]
    total: int
    page: int
    page_size: int
    scope: QcPersonnelScope


class QcNodeState(BaseModel):
    status: str
    revision: int | None
    entered_at: datetime | None = None
    completed_at: datetime | None = None
    actor: dict | None = None


class QcRegistrationItem(BaseModel):
    image: StyleImage | None = None
    permanent_style_id: str | None
    style_no: str
    brand_code: str
    factory: str | None = None
    factory_no: str | None = None
    current_node: str | None = None
    flow_status: str | None = None
    workflow_version: int
    migration_required: bool
    procurement: QcNodeState
    registration: QcNodeState
    assignment_scope: Literal["style"] = "style"
    valid_purchase_detail_count: int
    is_candidate: bool
    can_assign: bool
    unavailable_reasons: list[str]
    assigned_person: QcPerson | None = None


class QcRegistrationPage(BaseModel):
    items: list[QcRegistrationItem]
    total: int
    page: int
    page_size: int
    sort: Literal["procurement_completed_at_asc", "procurement_completed_at_desc"]
    history_policy: Literal["independent_v2_facts_only"]


class QcPurchaseContext(BaseModel):
    token: str
    detail_count: int
    valid_detail_count: int
    order_count: int
    valid_order_count: int
    suppliers: list[str]
    assignment_scope: Literal["style"] = "style"


class QcRegistrationDetail(QcRegistrationItem):
    can_correct: bool = False
    purchase_context: QcPurchaseContext
    personnel_scope: QcPersonnelScope
    history: list[dict]
