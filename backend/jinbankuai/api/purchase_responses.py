"""JSON response shapes for the purchase UI. Absent forwarding fields distinguish old decisions."""
from datetime import date
from typing import Literal, NotRequired, TypedDict
from pydantic import AwareDatetime, UUID4


class FieldValue(TypedDict):
    label: str
    value: str | int | None


class Workbook(TypedDict):
    name: str
    size: int


class Attachment(Workbook):
    id: UUID4
    upload_id: UUID4


class SizeRow(TypedDict):
    size: str
    quantity: int
    ratio: int


class LineDetail(TypedDict):
    line_no: int
    goods_no: str
    quantity: int
    style_no: str | None
    size_breakdown: list[SizeRow]


class ReviewTarget(TypedDict):
    line_no: int
    expected_revision: int


class ReviewPanel(TypedDict):
    request_id: UUID4
    scope: NotRequired[Literal["request"]]
    targets: NotRequired[list[ReviewTarget]]
    line_no: NotRequired[int]
    revision: int
    fields: list[FieldValue]
    attachments: list[Attachment]
    can_submit: bool
    can_upload: bool
    temporary: bool
    max_upload_bytes: int
    size_breakdown_required: NotRequired[bool]


class Created(TypedDict):
    kind: Literal["create"]
    request_id: UUID4
    submitted_at: AwareDatetime
    line_count: int
    status: Literal["uploaded", "created"]
    next_stage: NotRequired[Literal["confirming"]]
    line_details: NotRequired[list[LineDetail]]
    file: Workbook
    fields: list[FieldValue]


class LineBase(TypedDict):
    line_no: int
    goods_no: str
    quantity: int
    expected_arrival_date: date


class PendingTarget(LineBase):
    revision: int


class SourceHeader(TypedDict):
    request_id: UUID4
    applicant_name: str
    applicant_open_id: str
    submitted_at: AwareDatetime
    source: Literal["stocking_request", "manual"]
    channel: NotRequired[str]
    category: NotRequired[str]
    description: NotRequired[str]


class PendingRequest(SourceHeader):
    scope: Literal["request"]
    status: Literal["pending"]
    lines: list[PendingTarget]
    line_count: int
    revision: int
    can_review: bool
    review_locked: bool
    can_read_review_panel: bool


class DemandLine(SourceHeader, LineBase):
    status: Literal["pending", "confirming", "approved", "rejected"]
    revision: NotRequired[int]
    can_review: NotRequired[bool]
    can_confirm: NotRequired[bool]
    legacy_decision: NotRequired[bool]
    forwarded_at: NotRequired[AwareDatetime]
    forwarded_by: NotRequired[str]
    forward_note: NotRequired[str | None]
    direct_to_confirmation: NotRequired[Literal[True]]
    confirmation_action: NotRequired[Literal["submit", "reject"] | None]
    confirmation_note: NotRequired[str | None]
    reviewer_name: NotRequired[str | None]
    reviewed_at: NotRequired[AwareDatetime | None]
    review_note: NotRequired[str | None]
    approved_quantity: NotRequired[int | None]
    approved_arrival_date: NotRequired[date | None]
    demand_no: NotRequired[str | None]


class ManualDetail(DemandLine):
    style_no: str | None
    size_breakdown: list[SizeRow] | None
    estimated_cost: str | None
    inventory_quantity: int | None
    warehouse_inventory_quantity: int | None
    in_transit_inventory_quantity: int | None
    sales_3d: int | None
    sales_7d: int | None
    sales_15d: int | None
    sales_30d: int | None


class DemandPage(TypedDict):
    page: int
    page_size: int
    total: int
    scope: NotRequired[Literal["request"]]
    items: list[PendingRequest | DemandLine]


class SubmissionReceipt(TypedDict):
    kind: Literal["submission"]
    request_id: UUID4
    action: Literal["submit", "reject"]
    scope: NotRequired[Literal["request"]]
    item: NotRequired[DemandLine]
    items: NotRequired[list[DemandLine]]
    line_details: NotRequired[list[LineDetail]]


class ConfirmationReceipt(TypedDict):
    kind: Literal["confirmation"]
    request_id: UUID4
    action: Literal["submit", "reject"]
    item: DemandLine


class ProgressEvent(TypedDict):
    stage: Literal["submission", "confirmation", "review"]
    result: Literal["approved", "rejected"]
    action: str
    occurred_at: AwareDatetime
    actor_name: str
    actor_avatar_url: str | None
    scope: NotRequired[Literal["request"]]
    line_nos: NotRequired[list[int]]
    line_no: NotRequired[int]
    goods_no: NotRequired[str]


class StockingProgress(TypedDict):
    request_id: UUID4
    applicant_open_id: str
    submitted_at: AwareDatetime
    status: Literal["pending", "confirming", "partial", "approved", "rejected"]
    reviewer_name: str | None
    events: list[ProgressEvent]
