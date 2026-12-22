"""进板块数据模型。

命名、空值、精度按《项目开发规则与UI规范》：
- 数据库字段 snake_case
- 金额/数量用 Numeric，不用 float
- 原始货号按文本，保留前导零
"""

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from jinbankuai.storage.db import Base
from jinbankuai.config import get_settings

# 进板块独立 schema，不建在 public，避免与中台表混用
# schema 由环境决定：正式 jinbankuai，测试 jinbankuai_test。
# 用户 2026-11-17 要求测试数据必须真隔离，不能只在业务库里打标记。
SCHEMA = get_settings().jinbankuai_schema


class JbkStockingRequest(Base):
    """一次申请由申请人和完整提交时间标识，各明细按序号存一行。"""

    __tablename__ = "jbk_stocking_request"
    __table_args__ = (
        CheckConstraint("line_no > 0", name="ck_jbk_stocking_request_line_no"),
        CheckConstraint("quantity > 0", name="ck_jbk_stocking_request_quantity"),
        UniqueConstraint("request_id", "line_no", name="uq_jbk_stocking_request_retry"),
        Index("ix_jbk_stocking_request_submissions", "submitted_at", "applicant_open_id", postgresql_where=text("line_no = 1")),
        {"schema": SCHEMA},
    )

    applicant_open_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), primary_key=True, server_default=func.now())
    line_no: Mapped[int] = mapped_column(Integer, primary_key=True)
    request_id: Mapped[UUID] = mapped_column(Uuid)
    channel: Mapped[str] = mapped_column(String(16))
    category: Mapped[str] = mapped_column(String(16))
    description: Mapped[str] = mapped_column(Text)
    goods_no: Mapped[str] = mapped_column(String(64))
    quantity: Mapped[int] = mapped_column(Integer)
    expected_arrival_date: Mapped[date] = mapped_column(Date)
    applicant_name: Mapped[str] = mapped_column(Text)


class JbkPurchaseDemandDecision(Base):
    """Audit the review of one submitted stocking line."""

    __tablename__ = "jbk_purchase_demand_decision"
    __table_args__ = (
        ForeignKeyConstraint(
            ("request_id", "line_no"), (f"{SCHEMA}.jbk_stocking_request.request_id", f"{SCHEMA}.jbk_stocking_request.line_no"),
            name="fk_jbk_purchase_demand_stocking_line",
        ),
        CheckConstraint("decision in ('approved', 'rejected')", name="ck_jbk_purchase_demand_decision"),
        {"schema": SCHEMA},
    )

    request_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    line_no: Mapped[int] = mapped_column(Integer, primary_key=True)
    decision: Mapped[str] = mapped_column(String(8))
    reviewed_by: Mapped[int] = mapped_column(BigInteger)
    reviewer_name: Mapped[str] = mapped_column(Text)
    remark: Mapped[str] = mapped_column(Text)
    reviewed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class JbkStyle(Base):
    """款主表：一个款一条。"""

    __tablename__ = "jbk_style"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    # 统一款号，飞书里的「统一款号」，商品库 SKU 的前缀
    style_no: Mapped[str] = mapped_column(String(32), nullable=False)
    workflow_version: Mapped[int] = mapped_column(Integer, nullable=False, default=2, server_default="1")
    inner_no: Mapped[str | None] = mapped_column(String(256))
    # 工厂货号：工厂那边的编号，跟内部货号不是一回事
    factory_no: Mapped[str | None] = mapped_column(String(256))
    # 材质：飞书主档给的是多行描述（鞋面/内里/大底/鞋垫），所以给到 256
    material: Mapped[str | None] = mapped_column(String(256))
    # 永久身份号：一个款一个，跟颜色无关，进系统就分配，永不改
    permanent_style_id: Mapped[str | None] = mapped_column(String(64))
    brand_code: Mapped[str] = mapped_column(String(32), nullable=False)
    buyer: Mapped[str | None] = mapped_column(String(64))
    factory: Mapped[str | None] = mapped_column(String(128))
    cost: Mapped[float | None] = mapped_column(Numeric(18, 2))
    channel: Mapped[str | None] = mapped_column(String(32))
    current_node: Mapped[str | None] = mapped_column(String(32))
    node_enter_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    owner: Mapped[str | None] = mapped_column(String(64))
    flow_status: Mapped[str | None] = mapped_column(String(16))
    # 飞书 record_id，迁移与回写用；迁完之后可以不要
    source_record_id: Mapped[str | None] = mapped_column(String(64))
    # 飞书人员字段原始结构：[{id, id_type, name, avatar_url}]
    owners: Mapped[list | None] = mapped_column(JSON)
    # 系统内改过节点的款：非空表示节点已在系统里流转，飞书同步不覆盖节点字段
    local_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        UniqueConstraint("style_no", name="uq_jbk_style_no"),
        Index("ix_jbk_style_node_status", "current_node", "flow_status"),
        Index("ix_jbk_style_owner_status", "owner", "flow_status"),
        {"schema": SCHEMA},
    )


class JbkNodeLog(Base):
    """节点变更日志：出了问题能追到人和时间。"""

    __tablename__ = "jbk_node_log"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    style_no: Mapped[str] = mapped_column(String(32), nullable=False)
    from_node: Mapped[str | None] = mapped_column(String(32))
    to_node: Mapped[str | None] = mapped_column(String(32))
    change_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # feishu / product_db / purchase_order / jst / manual / inventory_observation 等
    source: Mapped[str | None] = mapped_column(String(32))
    operator: Mapped[str | None] = mapped_column(String(64))
    remark: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (Index("ix_jbk_node_log_style_time", "style_no", "change_time"), {"schema": SCHEMA})


class JbkTask(Base):
    """任务：从飞书「流程任务」迁过来，对应一个款的一个环节。"""

    __tablename__ = "jbk_task"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    source_task_id: Mapped[str | None] = mapped_column(String(64))
    style_no: Mapped[str] = mapped_column(String(32), nullable=False)
    node: Mapped[str] = mapped_column(String(32), nullable=False)
    # 节点下的小步骤名；空 = 整个节点一条待办（单步骤节点和无步骤节点）
    step: Mapped[str | None] = mapped_column(String(32))
    role: Mapped[str | None] = mapped_column(String(32))
    owner: Mapped[str | None] = mapped_column(String(64))
    status: Mapped[str | None] = mapped_column(String(16))
    created_at_task: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    hours: Mapped[float | None] = mapped_column(Numeric(10, 2))
    # 飞书人员字段原始结构：[{id, id_type, name, avatar_url}]
    owners: Mapped[list | None] = mapped_column(JSON)

    __table_args__ = (
        UniqueConstraint("source_task_id", name="uq_jbk_task_source_id"),
        Index("ix_jbk_task_owner_status", "owner", "status"),
        Index("ix_jbk_task_style", "style_no"),
        {"schema": SCHEMA},
    )


class JbkStyleStep(Base):
    """款在主节点下的动作/检查点状态。

    主节点只占时间线一格；节点内的判断、资料审核、验货、拍照检查
    等动作记在这里，不污染主时间线和统计。
    """

    __tablename__ = "jbk_style_step"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    style_no: Mapped[str] = mapped_column(String(32), nullable=False)
    node: Mapped[str] = mapped_column(String(32), nullable=False)
    step: Mapped[str] = mapped_column(String(64), nullable=False)
    # 待处理 / 已完成 / 跳过
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="待处理")
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    operator: Mapped[str | None] = mapped_column(String(64))
    remark: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        UniqueConstraint("style_no", "node", "step", name="uq_jbk_style_step"),
        Index("ix_jbk_style_step_node", "node", "status"),
        {"schema": SCHEMA},
    )


class JbkDocument(Base):
    """单据：R1 取消、Q1 QC、H1 货期、P1 定价、K1 入库、K2 发货。

    进销存将来直接对接这些单据，不再从节点推断。
    """

    __tablename__ = "jbk_document"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    style_no: Mapped[str] = mapped_column(String(32), nullable=False)
    doc_type: Mapped[str] = mapped_column(String(16), nullable=False)
    doc_no: Mapped[str | None] = mapped_column(String(64))
    data: Mapped[dict | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    operator: Mapped[str | None] = mapped_column(String(64))

    __table_args__ = (
        UniqueConstraint("style_no", "doc_type", name="uq_jbk_document"),
        Index("ix_jbk_document_type", "doc_type"),
        {"schema": SCHEMA},
    )


class JbkNodeDays(Base):
    """节点标准天数：业务确认后填，超期判断的基准。"""

    __tablename__ = "jbk_node_days"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    node_no: Mapped[str] = mapped_column(String(8), nullable=False)
    node_name: Mapped[str] = mapped_column(String(64), nullable=False)
    days: Mapped[float | None] = mapped_column(Numeric(6, 1))
    # 小时是超期判定的权威口径（用户 2026-11-13：按小时制，不按自然日）
    hours: Mapped[float | None] = mapped_column(Numeric(10, 2))
    is_critical: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    remark: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (UniqueConstraint("node_no", name="uq_jbk_node_days_no"), {"schema": SCHEMA})


class JbkPurchaseOrder(Base):
    """采购单：从 inventory_records 的进货订单读出来。"""

    __tablename__ = "jbk_purchase_order"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    po_no: Mapped[str | None] = mapped_column(String(64))
    style_no: Mapped[str | None] = mapped_column(String(32))
    supplier: Mapped[str | None] = mapped_column(String(128))
    order_date: Mapped[date | None] = mapped_column(Date)
    delivery_date: Mapped[date | None] = mapped_column(Date)
    qty: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))
    status: Mapped[str | None] = mapped_column(String(16))
    brand: Mapped[str | None] = mapped_column(String(32))
    source_id: Mapped[str | None] = mapped_column(Text)
    source_record_id: Mapped[int | None] = mapped_column(BigInteger)
    source_detail_ids: Mapped[list[int] | None] = mapped_column(JSONB)
    # 中台商品身份，到货差异按它关联比 SKU 字符串稳
    product_identity_id: Mapped[int | None] = mapped_column(BigInteger)

    __table_args__ = (
        UniqueConstraint("source_id", name="uq_jbk_po_source_id"),
        Index("ix_jbk_po_style", "style_no"),
        Index("ix_jbk_po_delivery", "delivery_date"),
        {"schema": SCHEMA},
    )


class JbkArrivalDiff(Base):
    """到货差异：采购单数量 vs 实际入库数量。"""

    __tablename__ = "jbk_arrival_diff"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    po_no: Mapped[str | None] = mapped_column(String(64))
    style_no: Mapped[str | None] = mapped_column(String(32))
    po_qty: Mapped[float | None] = mapped_column(Numeric(18, 2))
    arrived_qty: Mapped[float | None] = mapped_column(Numeric(18, 2))
    diff_qty: Mapped[float | None] = mapped_column(Numeric(18, 2))
    # 少货 / 多货 / 条码不符
    diff_type: Mapped[str | None] = mapped_column(String(16))

    __table_args__ = (Index("ix_jbk_arrival_diff_style", "style_no"), {"schema": SCHEMA})


class JbkBuyerSource(Base):
    """买手资料包来源：一行对应一个飞书多维表记录的最新版本。"""

    __tablename__ = "jbk_buyer_source"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    # feishu_bitable:{app_id}:{app_token}:{table_id}:{record_id}
    source_key: Mapped[str] = mapped_column(String(256), nullable=False)
    # 采集端稳定来源 UUID，不是鞋的永久身份
    source_record_uuid: Mapped[str] = mapped_column(String(64), nullable=False)
    source_revision: Mapped[int] = mapped_column(BigInteger, nullable=False, default=1)
    # 同事件重导保持不变，用于重复投递去重
    event_id: Mapped[str] = mapped_column(String(64), nullable=False)
    content_hash: Mapped[str | None] = mapped_column(String(64))
    # table_source_review / missing_image_review / source_excluded
    status: Mapped[str | None] = mapped_column(String(32))
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    requires_review: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    buyer_label: Mapped[str | None] = mapped_column(String(128))
    buyer_text: Mapped[str | None] = mapped_column(Text)
    remark: Mapped[str | None] = mapped_column(Text)
    business_time_ms: Mapped[int | None] = mapped_column(BigInteger)
    record_created_at_ms: Mapped[int | None] = mapped_column(BigInteger)
    record_updated_at_ms: Mapped[int | None] = mapped_column(BigInteger)
    media_count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    imported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("source_key", name="uq_jbk_buyer_source_key"),
        UniqueConstraint("event_id", name="uq_jbk_buyer_event_id"),
        Index("ix_jbk_buyer_source_status", "status", "active"),
        {"schema": SCHEMA},
    )


class JbkBuyerSubmission(Base):
    """买手手动提报的图文草稿（用户 2026-11-13：先存草稿，提交后进待选款）。

    和自动采集的 jbk_buyer_source 完全分开：草稿只落这张表，
    提交成功才生成一条 jbk_buyer_source 走原有的核对/同意/建档链路。

    买手身份只认服务端 session，不接收前端传的名字或 ID。
    草稿归属记 created_open_id，之后换账号查看不会把原买手改掉。
    """

    __tablename__ = "jbk_buyer_submission"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    # 对外用的草稿标识，不用自增 id 暴露规模
    draft_uuid: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str | None] = mapped_column(String(200))
    text: Mapped[str | None] = mapped_column(Text)
    supplier: Mapped["JbkBuyerSubmissionSupplier | None"] = relationship(
        lazy="selectin", cascade="all, delete-orphan", single_parent=True, passive_deletes=True,
    )
    # 有序图片标识（json 数组，存 sha256），顺序就是封面和展示顺序
    media_sha256: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    # 乐观锁：改一次加一，前端带 expected_revision 来改
    revision: Mapped[int] = mapped_column(BigInteger, nullable=False, default=1)
    # draft=草稿 / submitted=已提交 / void=作废
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="draft")
    created_open_id: Mapped[str] = mapped_column(String(64), nullable=False)
    created_name: Mapped[str | None] = mapped_column(String(128))
    created_avatar: Mapped[str | None] = mapped_column(String(512))
    updated_open_id: Mapped[str | None] = mapped_column(String(64))
    updated_name: Mapped[str | None] = mapped_column(String(128))
    submitted_open_id: Mapped[str | None] = mapped_column(String(64))
    submitted_name: Mapped[str | None] = mapped_column(String(128))
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # 提交时带的幂等键；同一 request_id 重复提交读这一条
    request_id: Mapped[str | None] = mapped_column(String(64))
    # 提交成功后生成的来源，回读用
    source_key: Mapped[str | None] = mapped_column(String(256))
    source_record_uuid: Mapped[str | None] = mapped_column(String(64))
    # 提交时分配的永久身份号；手动提报没有款号，先分号、建档时再绑款号
    permanent_style_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        UniqueConstraint("draft_uuid", name="uq_jbk_buyer_submission_uuid"),
        UniqueConstraint("request_id", name="uq_jbk_buyer_submission_request"),
        Index("ix_jbk_buyer_submission_owner", "created_open_id", "state"),
        {"schema": SCHEMA},
    )


class JbkBuyerSubmissionOwner(Base):
    """单独维护业务负责人和改派版本，缺行时沿用上传人、版本 0。"""

    __tablename__ = "jbk_buyer_submission_owner"
    draft_uuid: Mapped[str] = mapped_column(
        String(64), ForeignKey(f"{SCHEMA}.jbk_buyer_submission.draft_uuid"), primary_key=True,
    )
    owner_open_id: Mapped[str] = mapped_column(String(64), nullable=False)
    owner_name: Mapped[str] = mapped_column(String(128), nullable=False)
    owner_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    __table_args__ = (
        CheckConstraint("owner_revision > 0 AND btrim(owner_open_id) <> '' AND btrim(owner_name) <> ''",
                        name="ck_jbk_buyer_submission_owner"),
        {"schema": SCHEMA},
    )


class JbkBuyerSubmissionSupplier(Base):
    """提报时选中的中台供应商；名称和代码保留当时值。"""

    __tablename__ = "jbk_buyer_submission_supplier"
    __table_args__ = {"schema": SCHEMA}

    draft_uuid: Mapped[str] = mapped_column(
        String(64), ForeignKey(f"{SCHEMA}.jbk_buyer_submission.draft_uuid", ondelete="CASCADE"), primary_key=True,
    )
    supplier_id: Mapped[str] = mapped_column(String(19), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    factory_code: Mapped[str | None] = mapped_column(Text)


class JbkBuyerMedia(Base):
    """买手资料包图片：按 source_key + sha256 去重。

    is_current 标记当前版本引用的图片；来源升级后旧图置 false，
    删除或换掉的图保留为历史，恢复引用的旧图重新置 true。
    """

    __tablename__ = "jbk_buyer_media"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    source_key: Mapped[str] = mapped_column(String(256), nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    image_key: Mapped[str | None] = mapped_column(String(128))
    mime_type: Mapped[str | None] = mapped_column(String(64))
    byte_size: Mapped[int | None] = mapped_column(BigInteger)
    relative_path: Mapped[str | None] = mapped_column(String(256))
    is_current: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    __table_args__ = (
        UniqueConstraint("source_key", "sha256", name="uq_jbk_buyer_media_key"),
        Index("ix_jbk_buyer_media_source", "source_key"),
        Index("ix_jbk_buyer_media_current", "source_key", "is_current"),
        {"schema": SCHEMA},
    )


class JbkBuyerStyleLink(Base):
    """确认后的来源 -> 永久鞋身份映射。

    首版一条来源对应一个永久 UUID；一条来源拆多双鞋时再扩成
    (source_key, media_sha256) 维度，不在这里提前做。

    assignment_mode 记录身份来源：automatic_import（导入自动分号）、
    automatic_backfill（存量过渡回填）、manual（人工确认）。
    """

    __tablename__ = "jbk_buyer_style_link"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    source_key: Mapped[str] = mapped_column(String(256), nullable=False)
    permanent_style_id: Mapped[str] = mapped_column(String(64), nullable=False)
    style_no: Mapped[str | None] = mapped_column(String(32))
    confirmed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    confirmed_by: Mapped[str | None] = mapped_column(String(64))
    assignment_mode: Mapped[str] = mapped_column(String(32), nullable=False, default="manual")
    human_review_performed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    __table_args__ = (
        UniqueConstraint("source_key", name="uq_jbk_buyer_link_source"),
        Index("ix_jbk_buyer_link_uuid", "permanent_style_id"),
        {"schema": SCHEMA},
    )


class JbkDepartment(Base):
    """飞书部门：权限分级的组织底表。"""

    __tablename__ = "jbk_department"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    open_department_id: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str | None] = mapped_column(String(128))
    parent_open_department_id: Mapped[str | None] = mapped_column(String(64))
    member_count: Mapped[int | None] = mapped_column(Integer)
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("open_department_id", name="uq_jbk_department_open_id"),
        {"schema": SCHEMA},
    )


class JbkPerson(Base):
    """飞书人员：登录身份、部门归属、通知收件人。"""

    __tablename__ = "jbk_person"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    open_id: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str | None] = mapped_column(String(64))
    avatar_url: Mapped[str | None] = mapped_column(String(512))
    department_ids: Mapped[list | None] = mapped_column(JSON)
    primary_department_id: Mapped[str | None] = mapped_column(String(64))
    # 飞书员工状态：1 在职 2 离职 3 待入职 4 待离职
    status: Mapped[int | None] = mapped_column(Integer)
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("open_id", name="uq_jbk_person_open_id"),
        Index("ix_jbk_person_primary_dept", "primary_department_id"),
        {"schema": SCHEMA},
    )


class JbkPersonJobTitle(Base):
    """Last observed Feishu job title for a contact in this environment."""

    __tablename__ = "jbk_person_job_title"

    open_id: Mapped[str] = mapped_column(
        String(64), ForeignKey(f"{SCHEMA}.jbk_person.open_id", ondelete="CASCADE"), primary_key=True,
    )
    job_title: Mapped[str | None] = mapped_column(Text)
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = {"schema": SCHEMA}


class JbkNotificationPreference(Base):
    """本人设置和已观察到的业务状态由同一行锁保护。"""

    __tablename__ = "jbk_notification_preference"
    __table_args__ = {"schema": SCHEMA}

    open_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    preferences: Mapped[dict] = mapped_column(JSONB, nullable=False)
    observed_state: Mapped[dict] = mapped_column(JSONB, nullable=False)


class JbkNotificationDelivery(Base):
    """先提交待投递事件，再以同一个 ID 调用飞书，重启可接着处理。"""

    __tablename__ = "jbk_notification_delivery"
    __table_args__ = (
        Index("ix_jbk_notification_ready", "next_attempt_at", postgresql_where=text("next_attempt_at IS NOT NULL")),
        Index("ix_jbk_notification_recipient", "open_id", "next_attempt_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    open_id: Mapped[str] = mapped_column(
        ForeignKey(f"{SCHEMA}.jbk_notification_preference.open_id", ondelete="CASCADE"), nullable=False,
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    outcome: Mapped[str | None] = mapped_column(String(16))
    error_code: Mapped[str | None] = mapped_column(String(32))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    message_id: Mapped[str | None] = mapped_column(String(128))


class JbkPickingDecision(Base):
    """每个来源版本的同意结论，保留实际操作者及永久身份。"""

    __tablename__ = "jbk_picking_decision"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    source_key: Mapped[str] = mapped_column(String(256), nullable=False)
    source_record_uuid: Mapped[str] = mapped_column(String(64), nullable=False)
    permanent_style_id: Mapped[str] = mapped_column(String(64), nullable=False)
    style_no: Mapped[str | None] = mapped_column(String(32))
    decision: Mapped[str] = mapped_column(String(16), nullable=False, default="accept")
    source_revision: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # 幂等键：同一个 request_id 重复提交返回原结果
    request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    actor_type: Mapped[str] = mapped_column(String(16), nullable=False)
    actor_open_id: Mapped[str | None] = mapped_column(String(64))
    actor_name: Mapped[str | None] = mapped_column(String(64))
    decided_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    remark: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        UniqueConstraint("source_key", "source_revision", name="uq_jbk_picking_decision_source_revision"),
        UniqueConstraint("request_id", name="uq_jbk_picking_decision_request"),
        Index("ix_jbk_picking_decision_uuid", "permanent_style_id"),
        {"schema": SCHEMA},
    )


class JbkPickingRequest(Base):
    """每个 request_id 指向当时来源版本的结论。"""

    __tablename__ = "jbk_picking_request"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    source_key: Mapped[str] = mapped_column(String(256), nullable=False)
    decision_id: Mapped[int | None] = mapped_column(BigInteger)
    reused: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("request_id", name="uq_jbk_picking_request_id"),
        Index("ix_jbk_picking_request_source", "source_key"),
        {"schema": SCHEMA},
    )


class JbkPickingOperationsMark(Base):
    __tablename__ = "jbk_picking_operations_mark"

    source_key: Mapped[str] = mapped_column(String(256), primary_key=True)
    source_revision: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    actor_open_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    actor_name: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    remark: Mapped[str | None] = mapped_column(Text)
    confirmed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    __table_args__ = (
        CheckConstraint("kind IN ('demand', 'exclusive')", name="ck_jbk_picking_operations_kind"),
        {"schema": SCHEMA},
    )


class JbkPickingMarkState(Base):
    """同一来源版本、同一人最近一次标记的补充状态。历史标记无行时仍然有效。"""

    __tablename__ = "jbk_picking_mark_state"
    source_key: Mapped[str] = mapped_column(String(256), primary_key=True)
    source_revision: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    actor_open_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    platform: Mapped[str | None] = mapped_column(String(32))
    confirmed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    __table_args__ = (
        ForeignKeyConstraint(
            ["source_key", "source_revision", "actor_open_id"],
            [f"{SCHEMA}.jbk_picking_operations_mark.{col}" for col in ("source_key", "source_revision", "actor_open_id")],
            deferrable=True, initially="DEFERRED", name="fk_jbk_picking_mark_state",
        ),
        CheckConstraint("platform IS NULL OR btrim(platform) <> ''", name="ck_jbk_picking_mark_platform"),
        {"schema": SCHEMA},
    )


class JbkIdentityClaim(Base):
    """认领记录：谁在什么时候把哪个身份号认领到哪个款，或者撤回。"""

    __tablename__ = "jbk_identity_claim"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    permanent_style_id: Mapped[str] = mapped_column(String(64), nullable=False)
    style_no: Mapped[str | None] = mapped_column(String(32))
    # claim = 认领，release = 撤回
    action: Mapped[str] = mapped_column(String(16), nullable=False)
    previous_style_no: Mapped[str | None] = mapped_column(String(32))
    operator: Mapped[str | None] = mapped_column(String(64))
    reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        Index("ix_jbk_identity_claim_pid", "permanent_style_id"),
        {"schema": SCHEMA},
    )


class JbkArchiveRequest(Base):
    """建档提交幂等：一个 request_id 一条，重复提交读这条。"""

    __tablename__ = "jbk_archive_request"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    source_key: Mapped[str] = mapped_column(String(256), nullable=False)
    source_record_uuid: Mapped[str] = mapped_column(String(64), nullable=False)
    source_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    permanent_style_id: Mapped[str | None] = mapped_column(String(64))
    style_no: Mapped[str] = mapped_column(String(32), nullable=False)
    node: Mapped[str | None] = mapped_column(String(32))
    node_moved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    steps_done: Mapped[list | None] = mapped_column(JSON)
    operator: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("request_id", name="uq_jbk_archive_request_id"),
        Index("ix_jbk_archive_request_source", "source_key"),
        {"schema": SCHEMA},
    )


class JbkStepOwner(Base):
    """小环节负责人：默认配置 + 单款覆盖。

    scope=default 时 style_no 为空，表示这个环节的默认负责人；
    scope=style 时 style_no 有值，表示这一款单独指定的负责人，优先于默认。

    step_code 为空表示节点级负责人（用户 2026-11-16）：
    所有节点级配置仅用于抄送；非空 step_code 才是执行人配置。
    """

    __tablename__ = "jbk_step_owner"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    scope: Mapped[str] = mapped_column(String(16), nullable=False, default="default")
    style_no: Mapped[str | None] = mapped_column(String(32))
    # 空值 = 节点级负责人，只用于飞书抄送；非空才是小步骤执行人。
    step_code: Mapped[str | None] = mapped_column(String(16))
    node: Mapped[str] = mapped_column(String(32), nullable=False)
    open_id: Mapped[str] = mapped_column(String(64), nullable=False)
    person_name: Mapped[str | None] = mapped_column(String(64))
    updated_by: Mapped[str | None] = mapped_column(String(64))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("scope", "style_no", "node", "step_code", "open_id", name="uq_jbk_step_owner", postgresql_nulls_not_distinct=True),
        Index("ix_jbk_step_owner_code", "step_code"),
        Index("ix_jbk_step_owner_style", "scope", "style_no"),
        {"schema": SCHEMA},
    )


class JbkStyleBinding(Base):
    """永久身份号 -> 正式款号的绑定历史。

    改号、合并都往这里追加，旧记录不删，历史引用不断。
    """

    __tablename__ = "jbk_style_binding"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    permanent_style_id: Mapped[str] = mapped_column(String(64), nullable=False)
    style_no: Mapped[str] = mapped_column(String(32), nullable=False)
    action: Mapped[str] = mapped_column(String(16), nullable=False, default="bind")
    operator: Mapped[str | None] = mapped_column(String(64))
    remark: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("permanent_style_id", "style_no", "action", name="uq_jbk_style_binding"),
        Index("ix_jbk_style_binding_uuid", "permanent_style_id"),
        Index("ix_jbk_style_binding_style", "style_no"),
        {"schema": SCHEMA},
    )


class JbkSelection(Base):
    """「商品下单及选款」飞书表：买手选款/审批阶段的基础资料。

    对应 01–07 节点（收板、判断要不要、审版、下单）的前置数据。
    每条记录按 source_key 分配 permanent_style_id，与已建档款共用同一身份号。
    """

    __tablename__ = "jbk_selection"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    source_key: Mapped[str] = mapped_column(String(256), nullable=False)
    permanent_style_id: Mapped[str | None] = mapped_column(String(64))
    factory_no: Mapped[str | None] = mapped_column(String(64))
    style_no: Mapped[str | None] = mapped_column(String(32))
    buyer: Mapped[str | None] = mapped_column(String(64))
    category: Mapped[str | None] = mapped_column(String(64))
    channel: Mapped[str | None] = mapped_column(String(64))
    material: Mapped[str | None] = mapped_column(Text)
    colors: Mapped[str | None] = mapped_column(String(128))
    cost: Mapped[float | None] = mapped_column(Numeric(18, 2))
    cost_by_color: Mapped[str | None] = mapped_column(Text)
    approval_1: Mapped[str | None] = mapped_column(String(32))
    approval_2: Mapped[str | None] = mapped_column(String(32))
    audit_status: Mapped[str | None] = mapped_column(String(32))
    approval_remark: Mapped[str | None] = mapped_column(Text)
    price_confirm: Mapped[str | None] = mapped_column(String(32))
    price_remark: Mapped[str | None] = mapped_column(Text)
    order_confirm: Mapped[str | None] = mapped_column(String(32))
    final_order: Mapped[str | None] = mapped_column(String(32))
    demand_qty: Mapped[str | None] = mapped_column(Text)
    total_qty: Mapped[float | None] = mapped_column(Numeric(18, 2))
    ops_selection: Mapped[str | None] = mapped_column(String(64))
    order_advice: Mapped[str | None] = mapped_column(Text)
    mold_invest: Mapped[str | None] = mapped_column(String(128))
    lead_time: Mapped[str | None] = mapped_column(String(128))
    data_status: Mapped[str | None] = mapped_column(String(32))
    buyer_text: Mapped[str | None] = mapped_column(Text)
    remark: Mapped[str | None] = mapped_column(Text)
    source_record_id: Mapped[str | None] = mapped_column(String(64))
    record_created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("source_key", name="uq_jbk_selection_source_key"),
        Index("ix_jbk_selection_factory_no", "factory_no"),
        Index("ix_jbk_selection_uuid", "permanent_style_id"),
        {"schema": SCHEMA},
    )


class JbkOperationLog(Base):
    """操作日志：谁在系统里干了什么。

    用户 2026-11-11：想要一个所有人的操作日志。
    记所有写请求，不只看节点变更，业务保存、认领、撤回、推进都在里面。
    """

    __tablename__ = "jbk_operation_log"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    operator_open_id: Mapped[str | None] = mapped_column(String(64))
    operator_name: Mapped[str | None] = mapped_column(String(64))
    method: Mapped[str] = mapped_column(String(8), nullable=False)
    path: Mapped[str] = mapped_column(String(255), nullable=False)
    # 动作语义，如 archive.save / picking.decide / node.move
    action: Mapped[str | None] = mapped_column(String(64))
    # 操作对象，如款号、来源 uuid
    target: Mapped[str | None] = mapped_column(String(64))
    status_code: Mapped[int | None] = mapped_column(Integer)
    # 请求摘要（截断），失败时存错误信息
    detail: Mapped[dict | None] = mapped_column(JSONB)
    client_ip: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        Index("ix_jbk_oplog_operator", "operator_open_id", "created_at"),
        Index("ix_jbk_oplog_created", "created_at"),
        {"schema": SCHEMA},
    )




class JbkWorkflowNode(Base):
    """独立的节点事实：历史节点位置不产生新流程的通过结论。"""
    __tablename__ = "jbk_workflow_node"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    style_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    node: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    entered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    clock_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    actor: Mapped[dict | None] = mapped_column(JSONB)
    data: Mapped[dict | None] = mapped_column(JSONB)
    __table_args__ = (UniqueConstraint("style_id", "node", name="uq_jbk_workflow_node"), {"schema": SCHEMA})


class JbkWorkflowEvent(Base):
    """只追加的幂等业务事件，按不变 style_id 挂接，建档改号不丢记录。"""
    __tablename__ = "jbk_workflow_event"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    style_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    request_id: Mapped[str] = mapped_column(String(64), nullable=False)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    node: Mapped[str] = mapped_column(String(32), nullable=False)
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    actor: Mapped[dict] = mapped_column(JSONB, nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False)
    result: Mapped[dict] = mapped_column(JSONB, nullable=False)
    __table_args__ = (UniqueConstraint("request_id", name="uq_jbk_workflow_request"), Index("ix_jbk_workflow_events_style", "style_id", "id"), {"schema": SCHEMA})
