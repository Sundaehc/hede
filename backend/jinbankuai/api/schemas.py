"""请求 / 响应模型。

字段名与数据库、前端类型保持一致（snake_case），前端不改造对外字段名。
"""

from datetime import date, datetime
from decimal import Decimal
from typing import Generic, Literal, TypeVar

from pydantic import AwareDatetime, BaseModel, Field

T = TypeVar("T")


class ApiResponse(BaseModel, Generic[T]):
    data: T
    message: str = "ok"


ActivityExecution = Literal["manual", "automatic", "history", "unknown"]
ActivityModule = Literal["materials", "review", "qc", "pricing", "picking", "buyer", "tasks",
                         "archive", "workflow", "settings"]


class ActivityLogItem(BaseModel):
    id: str
    created_at: datetime
    label: str
    module: ActivityModule | None
    operator_open_id: str | None
    operator_name: str | None
    style_no: str | None
    permanent_style_id: str | None
    reference: str | None
    node: str | None
    step: str | None
    from_node: str | None
    to_node: str | None
    outcome: str | None
    source: str
    execution_type: ActivityExecution
    trigger_name: str | None
    execution_basis: str | None


class ActivityLogPage(BaseModel):
    items: list[ActivityLogItem]
    has_more: bool


class PageData(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int
    selection_status: str | None = Field(
        None, description="回显实际执行的选款分类：all / selected / pending"
    )
    view: str | None = Field(
        None, description="回显实际执行的任务视图：active / overdue；没传就是 null"
    )


class StyleImage(BaseModel):
    """款图：url 原图，thumbnail_url 缩略图。"""

    url: str
    thumbnail_url: str | None = None
    fallback_urls: list[str] = Field(default_factory=list, description="当前图源加载失败时尝试的同款图片")


class OwnerItem(BaseModel):
    """飞书人员：稳定 ID + 姓名 + 头像。"""

    id: str | None = None
    id_type: str | None = Field(None, description="open_id / user_id / union_id")
    name: str
    avatar_url: str | None = None


class PricingProductActor(BaseModel):
    """Actual pricing actor saved with the pricing fact."""

    id: str | None = None
    id_type: str | None = None
    name: str | None = None
    avatar_url: str | None = None


class PricingProductItem(BaseModel):
    permanent_style_id: str
    style_no: str
    image: StyleImage | None
    brand_name: str | None
    factory: str | None
    cost: Decimal | None
    archive_completed_at: datetime | None
    pricing_status: Literal["unpriced", "priced"]
    price: str | None
    priced_at: datetime | None
    priced_by: PricingProductActor | None


class StyleItem(BaseModel):
    workflow_version: int = 1
    migration_required: bool = True
    style_no: str
    inner_no: str | None = None
    brand_name: str | None = None
    buyer: str | None = None
    factory: str | None = None
    cost: Decimal | None = None
    channel: str | None = None
    current_node: str | None = None
    current_node_status: str | None = Field(None, description="当前展示环节已有的独立结果，不等同于全流程状态")
    node_enter_time: datetime | None = None
    stay_days: int | None = Field(None, description="已停留天数，向下取整，兼容旧前端")
    stay_hours: int | None = Field(None, description="已停留小时数，按小时制的权威值")
    standard_days: Decimal | None = Field(None, description="节点标准天数")
    standard_hours: int | None = Field(None, description="节点标准小时数，超期判定用这个")
    overdue_days: int | None = Field(None, description="超期天数，正数为超期")
    overdue_hours: int | None = Field(None, description="超期小时数，正数为超期")
    is_stuck: bool = Field(False, description="后面有节点在等才算卡住")
    owner: str | None = None
    owners: list[OwnerItem] = []
    flow_status: str | None = None
    local_updated_at: datetime | None = Field(
        None,
        description="非空表示该款节点已在系统内流转，飞书同步不再覆盖节点字段",
    )
    permanent_style_id: str | None = Field(
        None, description="永久身份号；老款没有关联时为 null"
    )
    is_archived: bool = Field(
        True,
        description="是否已建档。false 表示还没有正式款号，style_no 是 PENDING- 占位号",
    )
    image: StyleImage | None = Field(
        None, description="未建档取买手提报图，正式货号依次取 US3 商品主图、聚水潭商品图、买手提报图"
    )


class StepItem(BaseModel):
    """主节点下的动作/检查点。"""

    name: str
    kind: str = Field("action", description="action / judge / check")
    status: str = Field(
        "待处理", description="待处理 / 已完成 / 跳过 / 待启动 / 处理中 / 通过 / 未通过"
    )
    done_at: datetime | None = None
    operator: str | None = Field(None, description="谁填的")
    code: str | None = Field(None, description="稳定标识，配置负责人用")
    owners: list[OwnerItem] = Field([], description="该小环节的有效负责人")
    owner_source: str = Field(
        "none", description="override=单款覆盖 / default=默认配置 / none=没配"
    )


class DocumentItem(BaseModel):
    """单据：Q1/H1/P1/K1/K2。"""

    code: str
    name: str
    exists: bool = False
    doc_no: str | None = None
    data: dict | None = None
    created_at: datetime | None = None


class DepartmentItem(BaseModel):
    open_department_id: str
    name: str | None = None
    parent_open_department_id: str | None = None
    member_count: int | None = None


class PersonItem(BaseModel):
    """飞书人员：登录身份、部门归属、职务和通知收件人。"""

    open_id: str
    name: str | None = None
    avatar_url: str | None = None
    job_title: str | None = None
    department_ids: list[str] = []
    department_names: list[str] = Field(default_factory=list)
    primary_department_id: str | None = None
    primary_department_name: str | None = None
    status: int | None = None


class FlowOwnerContactPage(PageData[PersonItem]):
    source: Literal["feishu_directory", "test_directory"]


class SelectionItem(BaseModel):
    """买手选款：工厂货号、买手、审批、下单数量。对应 01–07 节点前置数据。"""

    source_key: str
    permanent_style_id: str | None = Field(None, description="永久身份号，与已建档款共用")
    factory_no: str | None = None
    style_no: str | None = None
    buyer: str | None = None
    category: str | None = None
    channel: str | None = None
    material: str | None = None
    colors: str | None = None
    cost: float | None = None
    cost_by_color: str | None = None
    approval_1: str | None = Field(None, description="一级审批：申泰龙/胡杨楠")
    approval_2: str | None = Field(None, description="二级审批：卢嘉诚")
    audit_status: str | None = None
    approval_remark: str | None = None
    price_confirm: str | None = None
    price_remark: str | None = None
    order_confirm: str | None = None
    final_order: str | None = None
    demand_qty: str | None = None
    total_qty: float | None = None
    ops_selection: str | None = None
    order_advice: str | None = None
    mold_invest: str | None = None
    lead_time: str | None = None
    data_status: str | None = None
    buyer_text: str | None = None
    remark: str | None = None
    record_created_at: datetime | None = None


class BuyerSubmissionActor(BaseModel):
    id: str | None = Field(None, description="提交账号的 open_id；测试账号使用测试环境标识")
    name: str | None = Field(None, description="提交时由服务端登录会话记录的姓名")
    avatar_url: str | None = Field(None, description="通讯录头像；同账号时可回退草稿创建时的头像")


class BuyerSubmissionRecord(BaseModel):
    source_key: str
    submitted_at: datetime | None = None
    actor: BuyerSubmissionActor


class TimelineItem(BaseModel):
    workflow_version: int = 1
    workflow_revision: int | None = None
    clock_started_at: datetime | None = None
    actor: dict | None = None
    is_warning: bool = False
    expedite: bool = False
    node_no: str
    node_name: str
    stage: str | None = None
    stage_name: str | None = None
    phase: str = Field(description="front / back / backflow")
    lane: str = Field("main", description="main / parallel / independent")
    branch_from: str | None = Field(None, description="支线从哪个 node_no 分出；定价在建档完成后启动")
    start_requirements: list[str] = Field(default_factory=list, description="全部通过才启动的前置节点编号")
    join_to: str | None = Field(None, description="已明确的支线汇合节点；未定时为空，出货在条码预打完成后启动")
    kind: str = Field("auto", description="auto / confirm / manual")
    status: Literal["done", "current", "pending", "skipped", "failed"] = "pending"
    done_source: str | None = Field(
        None,
        description=(
            "节点依据。product_archive=已匹配中台正式商品档案，purchase_order=已匹配有效采购单。"
            "progress、log、data、terminal 表示历史流程位置、节点日志、到货或入库数据、旧主档结论，需核对独立完成记录。"
        ),
    )
    enter_time: datetime | None = None
    leave_time: datetime | None = None
    completion_time_precision: Literal["date", "datetime"] | None = None
    days: int | None = Field(None, description="停留天数，向下取整，兼容旧前端")
    hours: int | None = Field(
        None, description="停留小时数，权威值；已完成节点用真实离开时间结算，不再累加"
    )
    standard_hours: int | None = Field(
        None, description="该节点自己的标准小时；采购为 null，表示不设标准时长"
    )
    overdue_hours: int | None = Field(None, description="该节点自己的超期小时数，正数为超期")
    is_stuck: bool = Field(False, description="该节点是否超期；并行支线各算各的")
    operator: str | None = Field(
        None, description="只有一个动作的环节，实际完成这个动作的账号"
    )
    migration_pending: bool = Field(
        False, description="这一步是否还在等后端迁移成按大环节流转；false 表示前端可以合并显示"
    )
    owner: str | None = None
    owners: list[OwnerItem] = []
    steps: list[StepItem] = []
    documents: list[DocumentItem] = []
    stock: dict | None = Field(None, description="库存节点的当前库存快照")
    source: str | None = Field(None, description="数据来源")
    picking_decision: "PickingCompletion | None" = Field(
        None, description="选款结论的结构化完成记录，只在「判断要不要」节点返回"
    )
    buyer_submission: BuyerSubmissionRecord | None = Field(None, description="该款唯一关联的真实提报记录，仅买手收板节点")
    buyer_submission_conflict: bool = Field(False, description="关联不唯一或款号/永久身份不一致，须核实，不展示或推测提报人")
    is_backflow: bool = False


class PickingCompletionActor(BaseModel):
    """选款完成人：飞书账号或匿名。"""

    id: str | None = Field(None, description="飞书 open_id；匿名时为 null")
    id_type: str = Field("feishu", description="feishu / anonymous")
    name: str | None = None
    avatar_url: str | None = None


class PickingCompletion(BaseModel):
    """选款结论：谁在什么时候同意了这个款。

    跟「选中」动作的 operator/done_at 同源，但这里带稳定账号 ID，
    能和历史动作记录区分开。
    """

    decision: str = Field(description="accept")
    actor: PickingCompletionActor
    decided_at: datetime | None = None
    permanent_style_id: str | None = None
    source_revision: int | None = None
    source_key: str | None = None
    source_record_uuid: str | None = None


class BackflowItem(BaseModel):
    from_node: str
    to_node: str
    reason: str
    time: datetime | None = None


class BasicInfoFillStep(BaseModel):
    name: str
    status: str = "待处理"
    done_at: datetime | None = None
    operator: str | None = None


class BasicInfoItem(BaseModel):
    """流程图上的「基础资料」环节（不是 16 主节点之一）。"""

    has_record: bool = Field(False, description="有没有资料记录")
    status: Literal["done", "current", "pending"] = "pending"
    enter_time: datetime | None = Field(None, description="选款记录进入时间")
    leave_time: datetime | None = Field(None, description="资料填写完成的时间")
    days: int | None = Field(None, description="停留天数，口径与主节点一致")
    owner: str | None = Field(None, description="谁填的（最后一次操作人）")
    approval_1: str | None = None
    approval_1_by: str | None = "申泰龙/胡杨楠"
    approval_2: str | None = None
    approval_2_by: str | None = "卢嘉诚"
    data_status: str | None = None
    fill_steps: list[BasicInfoFillStep] = Field(
        [], description="资料收集 / 材质确认，用 step 接口写入"
    )


class StyleTimelineData(BaseModel):
    style: StyleItem
    timeline: list[TimelineItem]


class StyleSourceCheck(BaseModel):
    status: Literal["ok", "failed"]
    last_attempt_at: datetime | None = None
    result: Literal["no_match", "missing_date", "needs_review"] | None = None


class StyleDetail(StyleTimelineData):
    workflow: dict = Field(default_factory=dict)
    source_checks: dict[str, StyleSourceCheck] = Field(default_factory=dict)
    backflows: list[BackflowItem] = []
    tasks: list["TaskItem"] = []
    missing: list[str] = Field([], description="缺项字段中文名")
    selection: "SelectionItem | None" = Field(
        None, description="买手选款资料（按款号匹配到选款表时返回）"
    )
    basic_info: BasicInfoItem = Field(
        default_factory=BasicInfoItem, description="流程图「基础资料」环节的状态"
    )


class TaskBusiness(BaseModel):
    """这条待办该去哪办理。

    只说明入口和能力，不代表办完就能结算待办——完成条件由业务接口判定。
    """

    type: str = Field(description="picking / archive / order_confirm / manual")
    node_code: str | None = Field(None, description="节点号，如 02")
    step_code: str | None = Field(None, description="能唯一定位到动作时才给，如 02-01")
    entry: str | None = Field(None, description="业务子页路径，没有子页为 null")
    capability: str = Field("manual", description="decide / save / sizing / manual")
    remaining_actions: list[str] | None = Field(None, description="合并节点当前尚需确认的动作")
    waiting_reason: str | None = Field(None, description="自动核验环节的等待说明")


class SupplierOption(BaseModel):
    id: str
    name: str
    factory_code: str | None = None


class BuyerSubmissionSaveRequest(BaseModel):
    """存草稿：标题、说明、有序图片，三样至少一项。

    买手身份由服务端从登录 session 取，这里没有 buyer 字段。
    """

    title: str | None = Field(None, description="草稿名，可空")
    text: str | None = Field(None, description="说明原文")
    supplier_id: str | None = Field(None, max_length=19, description="在中台供应商管理中选择的工厂 ID")
    media_sha256: list[str] | None = Field(
        None, description="有序图片 sha256，顺序即封面和展示顺序"
    )


class BuyerSubmissionUpdateRequest(BaseModel):
    """改草稿：必须带读到的版本号，版本不符返回 409。"""

    expected_revision: int = Field(..., description="客户端读到的 revision")
    title: str | None = None
    text: str | None = None
    supplier_id: str | None = Field(None, max_length=19, description="省略保留工厂，null 清除")
    media_sha256: list[str] | None = None


class BuyerSubmissionSubmitRequest(BaseModel):
    """提交草稿：版本号 + 幂等键。"""

    expected_revision: int = Field(..., description="客户端读到的 revision")
    request_id: str = Field(
        ...,
        min_length=8,
        max_length=64,
        description="幂等键，重复提交只产出一条来源；8-64 字符，建议 UUID 或随机串",
    )


class TaskLinkStepRequest(BaseModel):
    """人工关联历史任务到小步骤。"""

    step_code: str = Field(..., description="小步骤稳定 code，必须属于该任务所在环节")
    reason: str | None = Field(None, description="为什么这么关联，会写进操作日志")


class TaskStepRow(BaseModel):
    workflow_status: str | None = None
    workflow_version: int | None = None
    workflow_revision: int | None = None
    business: TaskBusiness | None = None
    """待办的一行：一个真实任务 + 它关联的小步骤（用户 2026-11-16）。"""

    task_id: int = Field(..., description="真实任务 ID；前端展示可以点，但别拿它当步骤 ID 用")
    source_task_id: str | None = Field(None, description="飞书任务 ID 或 sys: 系统生成 ID")
    style_no: str
    permanent_style_id: str | None = Field(
        None, description="款的永久 UUID；款还没分配到身份号时为 null"
    )
    is_archived: bool = Field(
        True,
        description="是否已建档。false 表示还没有正式款号，style_no 是 PENDING- 占位号，前端别显示它",
    )
    image: StyleImage | None = Field(None, description="未建档取买手提报图，正式货号依次取 US3 商品主图、聚水潭商品图、买手提报图")
    node_no: str | None = Field(None, description="所属大环节编号")
    node_name: str = Field(..., description="所属大环节名称")
    step_code: str | None = Field(None, description="小步骤稳定 code；没关联上就是 null")
    step_name: str | None = Field(None, description="小步骤名称；没关联上就是 null")
    link_status: Literal["linked", "unlinked", "node_level"] = Field(
        ...,
        description="linked=任务真挂在这个步骤上；unlinked=历史任务没步骤关联，不猜；node_level=这个节点本身没步骤可拆",
    )
    task_status: str | None = Field(None, description="任务真实原始状态，不改写")
    step_status: str | None = Field(None, description="小步骤真实状态；没记录就是 null")
    business_status: str | None = Field(None, description="进行中 / 超期 / 待核对；其他状态为 null")
    is_actionable: bool = False
    is_overdue: bool = False
    owner: str | None = None
    owners: list[OwnerItem] = []
    created_at_task: datetime | None = None
    done_at: datetime | None = None
    enter_at: datetime | None = Field(None, description="这一环节的起算事件；取不到就是 null")
    enter_source: Literal["log", "node_current", "branch_started"] | None = Field(
        None,
        description="enter_at 来源：log=节点日志；node_current=本任务当前节点时间；branch_started=并行支线自己的建档完成/启动事件；null=没有可信来源",
    )
    standard_hours: int | None = None
    stay_hours: int | None = None
    overdue_hours: int | None = None


class TaskNodeCount(BaseModel):
    node_no: str
    node_name: str
    count: int


TaskScope = Literal["mine", "all", "person"]


class TaskAssigneeOption(BaseModel):
    open_id: str
    name: str
    department_name: str | None = None


class TaskStepPage(BaseModel):
    items: list[TaskStepRow] = []
    total: int = 0
    page: int = 1
    page_size: int = 20
    view: str | None = Field(None, description="回显生效的视图")
    scope: TaskScope = Field(..., description="生效的人员范围")
    assignee_open_id: str | None = Field(None, description="个人视角的飞书 open_id，全员视角为空")
    node_no: str | None = Field(None, description="当前表格选中的节点；不改变节点总览")
    node_counts: list[TaskNodeCount] = Field(default_factory=list)
    base_from_node_no: str = Field(
        "03", description="基础数据从哪个环节编号开始（含），前面的是选款阶段"
    )


class TaskItem(BaseModel):
    task_id: int | None = None
    style_no: str
    node: str
    role: str | None = None
    owner: str | None = None
    owners: list[OwnerItem] = []
    status: str | None = None
    created_at_task: datetime | None = None
    done_at: datetime | None = None
    hours: Decimal | None = None
    permanent_style_id: str | None = Field(
        None, description="永久身份号；款还没关联来源时为 null"
    )
    business: TaskBusiness | None = Field(None, description="该去哪个业务子页办理")
    # 以下按用户 2026-11-13 口径，供「我的待办」只显示进行中与超期
    business_status: str | None = Field(
        None, description="进行中 / 超期 / 待核对；其他状态为 null。与原始 status 分开"
    )
    is_actionable: bool = Field(
        False, description="是否已到处理阶段且未结束；已完成、已取消、尚未轮到为 false"
    )
    is_overdue: bool = Field(False, description="该任务自己是否超期，只看 overdue_hours > 0")
    standard_hours: int | None = Field(None, description="该任务节点的标准小时；采购为 null")
    stay_hours: int | None = Field(None, description="该任务已停留小时，从款进入该节点算起")
    overdue_hours: int | None = Field(None, description="该任务超期小时，正数为超期")
    enter_at: datetime | None = Field(None, description="起算事件时间：款进入该节点的时间")
    node_no: str | None = Field(None, description="任务节点编号，用于排序和判断轮到没轮到")


class TaskCompleteRequest(BaseModel):
    result: Literal["pass", "reject"] = "pass"
    remark: str = ""


class NodeMoveRequest(BaseModel):
    node: str
    action: Literal["advance", "rollback"] = "advance"
    remark: str = ""


class StepUpdateRequest(BaseModel):
    """节点内动作/判断的状态更新。

    独立支线（三方审版）用 待启动/处理中/通过/未通过/跳过，
    主线动作沿用 待处理/已完成/跳过。
    """

    node: str
    step: str
    status: Literal[
        "待处理", "已完成", "跳过", "待启动", "处理中", "通过", "未通过"
    ] = "已完成"
    remark: str = ""


class DocumentUpsertRequest(BaseModel):
    """单据登记：Q1/H1/P1/K1/K2。R1 已取消，不接受新增。"""

    doc_type: Literal["Q1", "H1", "P1", "K1", "K2"]
    doc_no: str | None = None
    data: dict | None = None


class BatchNodeRequest(BaseModel):
    """批量推进/打回。"""

    style_nos: list[str] = Field(min_length=1, max_length=200)
    node: str
    action: Literal["advance", "rollback"] = "advance"
    remark: str = ""


class BatchStepRequest(BaseModel):
    """批量确认同一动作，例如一批款试穿全过。"""

    style_nos: list[str] = Field(min_length=1, max_length=200)
    node: str
    step: str
    status: Literal["待处理", "已完成", "跳过"] = "已完成"
    remark: str = ""


class MissingItem(BaseModel):
    permanent_style_id: str | None = None
    is_archived: bool = True
    image: StyleImage | None = None
    style_no: str
    brand_name: str | None = None
    missing_fields: list[str]
    owner: str | None = None


class MissingSummary(BaseModel):
    total: int
    missing_count: int
    by_field: dict[str, int]


class PurchaseOrderItem(BaseModel):
    po_no: str | None = None
    source_record_id: int | None = None
    source_detail_ids: list[int] | None = None
    style_no: str | None = Field(None, description="统一款号，不是 SKU")
    sku: str | None = Field(None, description="具体颜色 SKU；同款多颜色靠它区分")
    supplier: str | None = None
    order_date: date | None = None
    delivery_date: date | None = None
    remain_days: int | None = None
    qty: Decimal | None = None
    status: str | None = Field(
        None, description="本单到货状态；按款号查时为 null（入库明细没有采购单号，分摊不到单）"
    )
    identity_status: str | None = Field(
        None, description="按中台商品身份汇总的到货状态，不代表本单"
    )
    brand: str | None = None
    product_identity_id: int | None = Field(
        None, description="中台商品身份，不是买手永久身份号"
    )
    permanent_style_id: str | None = Field(None, description="买手永久身份号")
    is_first_order: bool | None = Field(None, description="这个款的首单（下单日期最早）")
    inbound_date: date | None = Field(
        None, description="实际入库日期；只有首单给，补单为空"
    )
    inbound_qty: Decimal | None = Field(None, description="同一窗口内的入库合计数量")
    inbound_source: str | None = Field(
        None,
        description="sku_exact=窗口内只有一次入库；sku_window=有多次，可能含相邻单的货；null=没查到入库",
    )


class ArrivalDiffItem(BaseModel):
    po_no: str | None = None
    style_no: str | None = None
    po_qty: Decimal | None = None
    arrived_qty: Decimal | None = None
    diff_qty: Decimal | None = None
    diff_type: str | None = None


class NodeStatItem(BaseModel):
    node_no: str
    node_name: str
    count: int = Field(..., description="去重后的款数；一个款回流到同一节点只算一次")
    task_rows: int = Field(0, description="任务行数，回流会产生多行，所以可能大于 count")
    avg_days: Decimal | None = None
    max_days: int | None = None
    overdue_count: int = Field(0, description="节点标准天数还没配，暂时恒为 0")


class BuyerStatItem(BaseModel):
    buyer: str
    pushed: int
    ordered: int
    conversion: Decimal | None = None


class NodeLogItem(BaseModel):
    """节点变更审计。"""

    style_no: str
    from_node: str | None = None
    to_node: str | None = None
    change_time: datetime
    source: str | None = None
    operator: str | None = None
    remark: str | None = None


class BuyerSelectionStatItem(BaseModel):
    """买手战绩：以身份号为单位，统计提交、审批、下单。"""

    buyer: str
    submitted: int
    passed_1: int
    passed_2: int
    rejected_1: int
    ordered: int
    qty: float | None = None
    pass_rate_1: float | None = Field(None, description="一级审批通过率")
    pass_rate_2: float | None = Field(None, description="二级审批通过率")
    order_rate: float | None = Field(None, description="下单确认率")


class BuyerMediaItem(BaseModel):
    sha256: str
    image_key: str | None = None
    mime_type: str | None = None
    byte_size: int | None = None
    url: str
    is_current: bool = True


class PickingActor(BaseModel):
    type: str = Field(..., description="feishu / anonymous")
    open_id: str | None = None
    name: str | None = None


class PickingDecisionItem(BaseModel):
    """待选款同意结论。"""

    decision: str = Field("accept")
    source_revision: int
    permanent_style_id: str
    style_no: str | None = None
    decided_at: datetime | None = None
    actor: PickingActor
    remark: str | None = None


class PickingNodeResult(BaseModel):
    node: str = "判断要不要"
    status: str = Field("pending", description="done / current / pending / recorded")
    step: str = "选中"


class BuyerCoverItem(BaseModel):
    """列表封面图：当前版本第一张，多图给数量。"""

    sha256: str
    url: str
    current_media_count: int


PickingOperationsKind = Literal["demand", "exclusive"]


class PickingOperationsSummary(BaseModel):
    kind: PickingOperationsKind
    actor_name: str
    platform: str | None = None


class BuyerSourceItem(BaseModel):
    operations_marks: list[PickingOperationsSummary] | None = None
    source_key: str
    source_record_uuid: str
    source_revision: int
    status: str | None = None
    active: bool
    requires_review: bool
    buyer_label: str | None = None
    supplier: SupplierOption | None = None
    remark: str | None = None
    business_time_ms: int | None = Field(None, description="来源业务时间（Unix 毫秒）")
    media_count: int
    permanent_style_id: str | None = None
    decision: PickingDecisionItem | None = Field(
        None, description="商品组选款同意结论；null 表示还没同意"
    )
    cover_media: BuyerCoverItem | None = Field(
        None, description="当前版本第一张图；没有当前图时为 null"
    )


class PickingOperationsMark(PickingOperationsSummary):
    remark: str | None = None
    actor_open_id: str
    confirmed_at: datetime


class PickingOperationsRequest(BaseModel, extra="forbid"):
    expected_revision: int = Field(ge=0, strict=True)
    expected_confirmed_at: AwareDatetime | None = None
    expected_cancelled_at: AwareDatetime | None = None
    expected_actor_open_id: str | None = Field(default=None, min_length=1, max_length=64)
    platform: str | None = Field(default=None, min_length=1, max_length=32)
    kind: PickingOperationsKind
    remark: str | None = Field(default=None, max_length=2000, pattern=r"^[^\x00]*$")


class PickingOperationsCancelRequest(BaseModel, extra="forbid"):
    expected_revision: int = Field(ge=0, strict=True)
    expected_confirmed_at: AwareDatetime
    expected_actor_open_id: str = Field(min_length=1, max_length=64)


class PickingOperationsCancelled(BaseModel):
    cancelled: Literal[True]
    source_record_uuid: str
    source_revision: int
    cancelled_at: AwareDatetime


class BuyerSourceDetail(BuyerSourceItem):
    buyer_text: str | None = None
    media: list[BuyerMediaItem] = []
    operations_marks: list[PickingOperationsMark] | None = None
    own_mark_cancelled_at: AwareDatetime | None = None
    own_platform: str | None = None
    platform_options: list[str] | None = None


class ArchiveCandidateItem(BuyerSourceItem):
    """已同意选款、可以建档的一条来源。"""

    style_no: str | None = Field(None, description="这条来源绑的款号")
    has_style_record: bool = Field(
        False, description="款表里已经有这个款号（不代表建档办完）"
    )
    archive_done: bool = Field(
        False, description="建档资料确实填过（有材质），跟「绑了款号」不是一回事"
    )
    needs_recheck: bool = Field(
        False, description="同意时的版本或身份跟现在对不上，要重新核对"
    )


class BuyerConfirmRequest(BaseModel):
    style_no: str | None = None
    permanent_style_id: str | None = None
    expected_revision: int | None = None


class BuyerConfirmResult(BaseModel):
    source_key: str
    permanent_style_id: str
    style_no: str | None = None
    created: bool


class PickingDecisionRequest(BaseModel):
    """同意待选款。操作人不从前端传，后端从会话取。"""

    decision: Literal["accept"] = "accept"
    expected_revision: int | None = Field(None, description="核对时看到的来源版本，必填建议")
    expected_permanent_style_id: str | None = Field(None, description="核对时看到的永久 UUID")
    request_id: str = Field(..., min_length=8, max_length=64, description="幂等键")
    remark: str | None = Field(default=None, max_length=2000, pattern=r"^[^\x00]*$")


class PickingDecisionResult(BaseModel):
    source_key: str
    created: bool = Field(False, description="本次是否新建结论；重复提交为 false")
    decision: PickingDecisionItem
    node_result: PickingNodeResult


class ArchiveGapItem(BaseModel):
    style_no: str
    node: str | None = None
    missing: list[str] = Field([], description="cost / material / factory_no / image")
    missing_label: str = Field("", description="中文缺项，如「成本、工厂货号」")


class ArchiveGapResult(BaseModel):
    total_styles: int
    complete: int = Field(0, description="四项齐全的款数")
    with_gap: int = Field(0, description="有缺项的款数")
    by_field: dict[str, int] = Field({}, description="每项各缺多少款")
    items: list[ArchiveGapItem] = []


class ProductArchiveInfo(BaseModel):
    """商品档案里这个款能带出的资料。"""

    style_no: str
    source: str | None = Field(None, description="正式商品档案优先；旧gj资料快照命中不等于建档完成")
    found: bool = Field(False, description="商品档案里有没有这个款")
    matched_count: int = Field(0, description="匹配到几个货号（一个颜色一个）")
    factory_no: str | None = Field(None, description="工厂货号，多个用「、」连")
    material: str | None = Field(None, description="材质，鞋面/内里/大底/鞋垫拼成一句")
    factory: str | None = Field(None, description="工厂，取主供应商")
    brand: str | None = None
    product_name: str | None = None
    goods_codes: list[str] = Field([], description="匹配到的货号，最多 20 个")
    note: str | None = None


class ArchiveSaveRequest(BaseModel):
    """建档保存：填完这些就算建档环节做完。

    款号由商品组自己新建，传进来的 permanent_style_id 相当于「认领」这个款。
    """

    factory_no: str = Field(..., min_length=1, max_length=64, description="工厂货号，必填")
    material: str = Field(..., min_length=1, max_length=255, description="材质，必填")
    cost: Decimal = Field(..., ge=0, description="成本，必填")
    factory: str | None = Field(None, max_length=128, description="工厂，选填")
    permanent_style_id: str | None = Field(
        None, description="要认领的永久身份号；传了就绑定这个款"
    )
    source_record_uuid: str = Field(
        ..., min_length=1, description="来源 UUID，用来核对来源还在、版本没变"
    )
    expected_revision: int = Field(
        ..., ge=0, description="前端看到的来源版本；跟库里不一致返回 409"
    )
    request_id: str = Field(
        ..., min_length=8, max_length=64, description="一次提交一个，重复提交按它回放"
    )


class ArchiveSaveResult(BaseModel):
    style_no: str
    permanent_style_id: str | None = None
    created: bool = Field(False, description="这次是不是新建了款")
    node: str | None = Field(None, description="建档完成后的当前节点")
    node_moved: bool = Field(False, description="这次提交是否推进了主流程")
    steps_done: list[str] = Field([], description="这次被置为已完成的小环节 code")
    settled_tasks: list[int] = Field([], description="这次被自动结算的待办任务 id")
    replayed: bool = Field(False, description="true 表示同一个 request_id 重复提交，返回上次结果")
    request_id: str | None = Field(None, description="回读用")


class ReleaseClaimRequest(BaseModel):
    reason: str | None = Field(None, max_length=255, description="为什么撤回，选填")


class ClaimResult(BaseModel):
    permanent_style_id: str
    released_from: str | None = Field(None, description="从哪个款上解下来的")
    reason: str | None = None


class ClaimLogItem(BaseModel):
    action: str = Field(description="claim 认领 / release 撤回")
    style_no: str | None = None
    previous_style_no: str | None = None
    operator: str | None = None
    reason: str | None = None
    created_at: datetime | None = None


class BindStyleRequest(BaseModel):
    """永久身份号绑定正式款号。"""

    style_no: str = Field(..., min_length=1, max_length=32)
    expected_source_revision: int | None = Field(
        None, description="核对时看到的来源版本，不一致返回 409"
    )


class BindStyleResult(BaseModel):
    permanent_style_id: str
    style_no: str
    already_bound: bool = Field(False, description="原本就绑在这个款号上")
    source_count: int = Field(0, description="这个身份号下的来源条数")
    node_result: PickingNodeResult
    decision: PickingDecisionItem | None = None


class PickingRequestResult(BaseModel):
    """按 request_id 回读已提交的请求登记与关联结论，不提供确定未受理状态。"""

    request_id: str
    source_key: str
    reused: bool = Field(False, description="是否为同版本复用的已有结论")
    accepted_at: datetime | None = None
    status: Literal["done", "unknown"] = Field(
        "done",
        description="done=已登记且关联结论存在；unknown=已登记但关联结论缺失，须核实，不能自动重发",
    )
    decision: PickingDecisionItem | None = None


class FlowStepDef(BaseModel):
    code: str = Field(..., description="稳定标识，中文名可改、这个不改")
    stage: int = Field(
        1, description="阶段号：同一阶段内的步骤并行，做完才轮到下一个阶段"
    )
    name: str
    kind: str = Field("action", description="action / judge / check")
    node: str
    owners: list[OwnerItem] = Field([], description="默认负责人，没配就是空")
    has_default_owners: bool = False
    owner_configurable: bool = Field(
        True, description="false 表示这个动作按完成账号留痕，不配负责人"
    )


class FlowNodeDef(BaseModel):
    workflow_version: int = 1
    completion_mode: str | None = None
    timer_basis: str | None = None
    warning_hours: int | None = None
    node_no: str
    node_name: str
    display_name: str | None = None
    stage: str | None = None
    stage_name: str | None = None
    lane: str = Field("main", description="main / parallel / independent")
    branch_from: str | None = Field(None, description="支线从哪个 node_no 分出；定价在建档完成后启动")
    start_requirements: list[str] = Field(default_factory=list, description="全部通过才启动的前置节点编号；不由画图位置推算")
    join_to: str | None = Field(None, description="已明确的支线汇合节点；未定时为空，出货在条码预打完成后启动")
    kind: str | None = None
    standard_hours: int | None = Field(
        None, description="全局标准小时；null 表示这个节点不设标准时长（如采购），不是缺数据"
    )
    owner_from_node_no: str | None = Field(None, description="按款从指定节点取得负责人；此时不配置默认负责人")
    has_node_owners: bool = Field(False, description="配置了节点级负责人没有")
    node_owners: list[OwnerItem] = Field(
        default_factory=list,
        description="节点级负责人，只用于飞书状态抄送；执行人取步骤级配置",
    )
    merged_single_step: bool = Field(
        False, description="这个节点下面最多只有一步，前端可以把它当一个大环节显示"
    )
    steps: list[FlowStepDef] = []


class FlowDefinition(BaseModel):
    nodes: list[FlowNodeDef]
    step_count: int = Field(0, description="小环节总数")


class StepOwnersRequest(BaseModel):
    open_ids: list[str] = Field(
        [], description="飞书 open_id 列表；传空数组表示清空，单款清空后回到默认"
    )


class StepOwnersResult(BaseModel):
    scope: str
    step_code: str
    style_no: str | None = None
    owners: list[OwnerItem] = []
    source: str = "none"


class BuyerLinkItem(BaseModel):
    source_key: str
    permanent_style_id: str
    style_no: str | None = None
    confirmed_by: str | None = None


class WorkflowEventRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=64)
    expected_revision: int = Field(ge=0)
    event_type: Literal["internal_review", "third_party_review", "fitting_result", "sample_confirmed",
                        "photo_sample_ready", "barcode_printed", "agency_received", "images_returned",
                        "visual_received", "visual_design_completed", "visual_assets_completed",
                        "price_confirmed", "goods_arrived", "qc_assigned", "shipment_confirmed", "quality_confirmed"]
    occurred_at: datetime | None = None
    payload: dict = Field(default_factory=dict)


class WorkflowAdoptRequest(BaseModel):
    permanent_style_id: str = Field(min_length=1, max_length=64)
    evidence: str = Field(min_length=1, max_length=2000)
