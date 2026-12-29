/**
 * 进板块数据类型。与后端 api/schemas.py 一一对应。
 *
 * 改这个文件前先改后端，两边字段名保持一致（snake_case）。
 */

export type FlowStatus = "待启动" | "进行中" | "阻塞" | "已完成" | "已取消"
export type TaskStatus =
  "待接收" | "处理中" | "待处理" | "待启动" | "已完成" | "已取消"
export type TaskView = "active" | "overdue"
export type TaskStepView = TaskView | "review"
export type TaskScope = "mine" | "all" | "person"
export interface TaskAssigneeOption {
  open_id: string
  name: string
  department_name: string | null
}
export type NodeStatus = "done" | "current" | "pending" | "skipped" | "failed"
export type NodePhase = "front" | "back" | "backflow"

export interface StepItem {
  name: string
  kind: string
  status: string
  done_at: string | null
  /** 后端 40f4efe：操作人与负责人独立，不互相代填。 */
  operator?: string | null
  code?: string | null
  owners?: FeishuOwner[]
  owner_source?: StepOwnerSource
}

export type StepOwnerSource = "default" | "override" | "none"

export interface FlowStepDefinition {
  code: string
  name: string
  kind: string
  node: string
  owners: FeishuOwner[]
  has_default_owners: boolean
  /** false 为实际账号完成留痕；未配置 owners 不代表账号模式。 */
  owner_configurable?: boolean
}

export interface FlowNodeDefinition {
  display_name?: string | null
  workflow_version?: number
  completion_mode?: string | null
  timer_basis?: string | null
  warning_hours?: number | null
  node_no: string
  node_name: string
  stage: string | null
  stage_name: string | null
  lane: string
  branch_from?: string | null
  start_requirements?: string[]
  join_to?: string | null
  /** 标准小时读取待后端补齐；未返回不等于未配置，不用 days 补算。 */
  standard_hours?: number | null
  kind: string | null
  /** 非空时按款从指定节点取得负责人。 */
  owner_from_node_no?: string | null
  node_owners?: FeishuOwner[]
  has_node_owners?: boolean
  merged_single_step?: boolean
  steps: FlowStepDefinition[]
}

export interface FlowDefinition {
  nodes: FlowNodeDefinition[]
  step_count: number
}

export interface NotificationWatch {
  style_id: number
  node_nos: string[]
}

export interface NotificationPreferences {
  enabled: boolean
  daily_time: string | null
  new_tasks: boolean
  due_before_hours: number | null
  watches: NotificationWatch[]
}

export interface NotificationStyle {
  style_id: number
  style_no: string
  permanent_style_id: string | null
  is_archived: boolean
}

export interface NotificationSettings {
  revision: number
  preferences: NotificationPreferences
  preset: NotificationPreferences
  watched_styles: NotificationStyle[]
  delivery_mode: "live" | "paused" | "test"
}

export interface StepOwnersResult {
  scope: "default" | "style"
  step_code: string
  style_no: string | null
  owners: FeishuOwner[]
  source: StepOwnerSource
}

export interface PersonItem {
  open_id: string
  name: string | null
  avatar_url: string | null
  job_title?: string | null
  department_ids: string[]
  department_names?: string[]
  primary_department_id: string | null
  primary_department_name: string | null
  status: number | null
}

export interface FlowOwnerContactPage extends PageData<PersonItem> {
  source: "feishu_directory" | "test_directory" | "current_directory"
}

export interface DocumentItem {
  code: string
  name: string
  exists: boolean
  doc_no: string | null
  data: Record<string, unknown> | null
  created_at: string | null
}

/** 库存节点的当前快照；数量直接展示后端聚合结果。 */
export interface StockSnapshot {
  actual: number
  available: number
  occupied: number
  in_transit: number
  sales_7d: number
  sync_date: string
}

export type StepStatus = "待处理" | "已完成" | "跳过"
/** 当前可登记单据，已停用 R1；历史读取的 DocumentItem.code 仍保留原值。 */
export type DocumentCode = "Q1" | "H1" | "P1" | "K1" | "K2"
export interface NodeMoveRequest {
  node: string
  action: "advance" | "rollback"
  remark?: string
}
export interface StepUpdateRequest {
  node: string
  step: string
  status: StepStatus
  remark?: string
}
export interface DocumentUpsertRequest {
  doc_type: DocumentCode
  doc_no?: string | null
  data?: Record<string, unknown> | null
}
export interface BatchNodeRequest extends NodeMoveRequest {
  style_nos: string[]
}
export interface BatchStepRequest extends StepUpdateRequest {
  style_nos: string[]
}
export interface BatchWriteResult {
  updated: number
  failed: { style_no: string; reason: string }[]
}

/** 与后端 OwnerItem 一致；缺 ID 时只展示，不按姓名推测身份。 */
export interface FeishuOwner {
  id: string | null
  id_type: string | null
  name: string
  avatar_url: string | null
}

export interface CurrentUser {
  can_create_stocking_request?: boolean
  /** 未提供采购权限的服务仍使用原有只读待审列表。 */
  purchase_access?: {
    can_create: boolean
    can_filter: boolean
    can_read_reviews: boolean
    can_read_confirmations?: boolean
    can_read_orders: boolean
  }
  open_id: string
  name: string
  avatar_url: string | null
  session_expires_in_ms?: number
  allowed_actions?: string[]
  can_approve_tasks?: boolean
  can_view_all_tasks?: boolean
  picking_role?: "operations" | "product_group" | null
}

/** 款进度鞋图提议契约，具体图片由后端选择；旧接口可不返回。 */
export interface StyleImage {
  url: string
  thumbnail_url?: string | null
  /** 当前图源加载失败时，按后端提供的顺序尝试同款原图。 */
  fallback_urls?: string[]
}

export type StyleWorkflowVersion = 1 | 2

export interface StyleItem {
  workflow_version: StyleWorkflowVersion
  style_no: string
  is_archived?: boolean
  image?: StyleImage | null
  /** 后端 ce18c90 起提供，老款无关联时为 null。 */
  permanent_style_id?: string | null
  inner_no: string | null
  brand_name: string | null
  buyer: string | null
  factory: string | null
  /** 后端返回字符串形式的 Decimal，展示时直接用 */
  cost: string | null
  channel: string | null
  current_node: string | null
  /** 独立环节结论；即使当前支线完成，整体仍可在进行中。 */
  current_node_status?: string | null
  node_enter_time: string | null
  /** 已停留天数；已完成/已取消的款为 null */
  stay_days: number | null
  /** 小时制权威值；已完成、已取消为 null，不用旧天数补算。 */
  stay_hours: number | null
  standard_days: string | null
  standard_hours: number | null
  /** 超期天数；标准天数没录时为 null */
  overdue_days: number | null
  /** 正数为超期、负数为剩余；采购始终 null。 */
  overdue_hours: number | null
  is_stuck: boolean
  owner: string | null
  /** 后端分阶段上线；未提供或空数组时兼容 owner。 */
  owners?: FeishuOwner[] | null
  flow_status: FlowStatus | null
}

export interface TimelineItem {
  workflow_version?: number
  workflow_revision?: number | null
  clock_started_at?: string | null
  actor?: { id?: string | null; name?: string | null } | null
  is_warning?: boolean
  expedite?: boolean
  node_no: string
  node_name: string
  phase: NodePhase
  stage: string | null
  stage_name: string | null
  lane: string
  branch_from?: string | null
  start_requirements?: string[]
  join_to?: string | null
  done_source?: string | null
  kind: string
  status: NodeStatus
  enter_time: string | null
  leave_time: string | null
  completion_time_precision?: "date" | "datetime" | null
  days: number | null
  hours?: number | null
  standard_hours?: number | null
  overdue_hours?: number | null
  is_stuck?: boolean
  owner: string | null
  owners?: FeishuOwner[] | null
  steps: StepItem[]
  documents: DocumentItem[]
  stock?: StockSnapshot | null
  /** 后端 625a84f：选款实际账号及时间；null/缺字段不从历史动作推断。 */
  picking_decision?: PickingCompletion | null
  buyer_submission?: { source_key: string; submitted_at: string | null; actor: { id: string | null; name: string | null; avatar_url: string | null } } | null
  buyer_submission_conflict?: boolean
  source: string | null
  is_backflow: boolean
}

export interface BackflowItem {
  from_node: string
  to_node: string
  reason: string
  time: string | null
}

export interface TaskBusiness {
  type: string
  node_code: string | null
  step_code: string | null
  entry: string | null
  capability: string
  remaining_actions?: string[] | null
  waiting_reason?: string | null
}

export interface TaskItem {
  workflow_version?: number | null
  workflow_revision?: number | null
  workflow_status?: string | null
  task_id: number | null
  style_no: string
  permanent_style_id?: string | null
  node: string
  role: string | null
  owner: string | null
  owners?: FeishuOwner[] | null
  status: TaskStatus | null
  created_at_task: string | null
  done_at: string | null
  hours: string | null
  /** 已有业务入口契约；只有明确 step_code 才关联具体小步骤。 */
  business?: TaskBusiness | null
  /** 9f35c98：任务自己的业务状态与小时值，不取款主节点代填。 */
  business_status?: "进行中" | "超期" | "待核对" | null
  is_actionable?: boolean
  is_overdue?: boolean
  standard_hours?: number | null
  stay_hours?: number | null
  overdue_hours?: number | null
  enter_at?: string | null
  node_no?: string | null
}

/** 待办逐行接口的原始记录。 */
export interface TaskStepRow {
  workflow_version?: number | null
  workflow_revision?: number | null
  workflow_status?: string | null
  business?: TaskBusiness | null
  task_id: number
  source_task_id: string | null
  style_no: string
  permanent_style_id?: string | null
  is_archived?: boolean
  image?: StyleImage | null
  node_no: string | null
  node_name: string
  step_code: string | null
  step_name: string | null
  link_status: "linked" | "unlinked" | "node_level"
  task_status: TaskStatus | null
  step_status: string | null
  business_status: "进行中" | "超期" | "待核对" | null
  is_actionable: boolean
  is_overdue: boolean
  owner: string | null
  owners: FeishuOwner[]
  created_at_task: string | null
  done_at: string | null
  enter_at: string | null
  enter_source?: "log" | "node_current" | "branch_started" | null
  standard_hours: number | null
  stay_hours: number | null
  overdue_hours: number | null
}
export interface TaskStepItem extends TaskItem, Pick<TaskStepRow, "is_archived" | "image"> {
  enter_source?: "log" | "node_current" | "branch_started" | null
  source_task_id: string | null
  step_code: string | null
  step_name: string | null
  step_status: string | null
  link_status: TaskStepRow["link_status"]
}
export interface TaskNodeCount {
  node_no: string
  node_name: string
  count: number
}
export interface TaskStepPage extends PageData<TaskStepItem> {
  view: TaskStepView | null
  scope: TaskScope
  assignee_open_id: string | null
  base_from_node_no: string
  node_no?: string | null
  node_counts?: TaskNodeCount[]
}

export interface TaskPage extends PageData<TaskItem> {
  view: TaskView | null
}

export interface StyleTimelineData {
  style: StyleItem
  timeline: TimelineItem[]
}

export interface StyleDetail extends StyleTimelineData {
  backflows: BackflowItem[]
  tasks: TaskItem[]
  missing: string[]
  workflow?: {
    workflow_version?: number
    nodes?: { node: string; status: string }[]
    transition_pending?: Record<string, string[]>
    forward_blockers?: string[]
    unavailable_sources?: string[]
  }
  source_checks?: Record<string, StyleSourceCheck>
}

export interface StyleSourceCheck {
  status: "ok" | "failed"
  last_attempt_at: string | null
  result: "no_match" | "missing_date" | "needs_review" | null
}

export interface PendingPurchaseRequest {
  request_id: string
  line_no: number
  goods_no: string
  quantity: number
  expected_arrival_date: string
  source: "stocking_request" | "manual"
  status: "pending"
  revision?: number
  can_review?: boolean
  channel?: string
  category?: string
  description?: string
  inventory_quantity?: number | null
  sales_7d?: number | null
  sales_30d?: number | null
  applicant_open_id: string
  applicant_name: string
  applicant_avatar_url?: string | null
  submitted_at: string
}

export interface PurchaseOrderItem {
  /** 中台商品身份，由后端返回，不能替代待确认的鞋款永久 UUID */
  product_identity_id?: number | null
  brand?: string | null
  po_no: string | null
  style_no: string | null
  /** 具体颜色 SKU，与统一款号分开。 */
  sku?: string | null
  permanent_style_id?: string | null
  /** 商品身份汇总状态，不能作为本张采购单的到货状态。 */
  identity_status?: string | null
  supplier: string | null
  order_date: string | null
  delivery_date: string | null
  /** 剩余天数，负数为已超期 */
  remain_days: number | null
  qty: string | null
  status: string | null
}

/** 操作日志按页返回数组，当前接口不提供 total。 */
export interface OperationLogItem {
  id: number
  operator_open_id: string | null
  operator_name: string | null
  method: string
  path: string
  action: string | null
  target: string | null
  status_code: number | null
  detail: unknown
  client_ip: string | null
  created_at: string | null
}

export interface OperationLogQuery {
  operator?: string
  action?: string
  target?: string
  page?: number
  page_size?: number
}

export type ActivityCategory = "business" | "system"
export type ActivityExecutionType = "manual" | "automatic" | "history" | "unknown"
export type ActivityModule = "materials" | "review" | "qc" | "pricing" | "picking" | "buyer" | "tasks" | "archive" | "workflow" | "settings"

export interface ActivityLogItem {
  id: string
  execution_type: ActivityExecutionType
  trigger_name: string | null
  execution_basis: string | null
  created_at: string
  label: string
  module: ActivityModule | null
  operator_open_id: string | null
  operator_name: string | null
  style_no: string | null
  permanent_style_id: string | null
  reference: string | null
  node: string | null
  step: string | null
  from_node: string | null
  to_node: string | null
  outcome: string | null
  source: string
}

export interface ActivityLogPage {
  items: ActivityLogItem[]
  has_more: boolean
}

export interface ActivityLogQuery {
  category?: ActivityCategory
  execution_type?: ActivityExecutionType
  module?: ActivityModule
  style_reference?: string
  q?: string
  page?: number
  page_size?: number
}

export interface NodeStatItem {
  node_no: string
  node_name: string
  count: number
  /** 后端 40f4efe：count 为去重款数，task_rows 为任务行数。 */
  task_rows?: number
  avg_days: string | null
  max_days: number | null
  overdue_count: number
}

export interface BuyerStatItem {
  buyer: string
  pushed: number
  ordered: number
  conversion: string | null
}

export interface BuyerSelectionStatItem {
  buyer: string
  submitted: number
  passed_1: number
  passed_2: number
  rejected_1: number
  ordered: number
  qty: number | null
  pass_rate_1: number | null
  pass_rate_2: number | null
  order_rate: number | null
}

export interface PageData<T> {
  items: T[]
  total: number
  page: number
  page_size: number
}

export interface BuyerMediaItem {
  sha256: string
  image_key: string | null
  mime_type: string | null
  byte_size: number | null
  url: string
  is_current: boolean
}

export interface BuyerSourceItem {
  operations_marks?: PickingOperationsSummary[] | null
  source_key: string
  source_record_uuid: string
  source_revision: number
  status: string | null
  active: boolean
  requires_review: boolean
  buyer_label: string | null
  supplier?: import("./suppliers").SupplierOption | null
  remark: string | null
  /** 买手资料的业务时间，Unix 毫秒。旧接口可能不返回。 */
  business_time_ms?: number | null
  media_count: number
  permanent_style_id: string | null
  /** 旧部署可能尚不返回；undefined 与服务端明确 null 分开处理。 */
  decision?: PickingDecision | null
  /** 后端现有列表封面，不从 UUID/hash 自拼图片地址。 */
  cover_media?: {
    sha256: string
    url: string
    current_media_count: number
  } | null
}

export interface PickingActor {
  type: string
  open_id: string | null
  name: string | null
}

export interface PickingCompletion {
  decision: string
  actor: {
    id: string | null
    id_type: string
    name: string | null
    avatar_url: string | null
  }
  decided_at: string | null
  permanent_style_id: string | null
  source_revision: number | null
  source_key: string | null
  source_record_uuid: string | null
}

export interface PickingDecision {
  decision: string
  source_revision: number
  permanent_style_id: string
  style_no: string | null
  decided_at: string | null
  actor: PickingActor
  remark?: string | null
}

export interface PickingNodeResult {
  node: string
  status: "done" | "current" | "pending" | "recorded"
  step: string
}

export interface PickingDecisionRequest {
  decision: "accept"
  expected_revision: number
  expected_permanent_style_id: string
  request_id: string
  remark?: string | null
}

export interface PickingDecisionResult {
  source_key: string
  created: boolean
  decision: PickingDecision
  node_result: PickingNodeResult
}

export interface PickingRequestResult {
  request_id: string
  source_key: string
  status: "done" | "unknown"
  decision: PickingDecision | null
}

export type PickingOperationsKind = "demand" | "exclusive"

export interface PickingOperationsSummary {
  kind: PickingOperationsKind
  platform?: string | null
  actor_name: string | null
}

export interface PickingOperationsMark extends PickingOperationsSummary {
  remark: string | null
  actor_open_id: string
  confirmed_at: string | null
}

export interface PickingOperationsCancelRequest {
  expected_revision: number
  expected_confirmed_at: string
  expected_actor_open_id: string
}

export interface PickingOperationsCancelled {
  cancelled: true
  source_record_uuid: string
  source_revision: number
  cancelled_at: string
}

export interface PickingOperationsRequest {
  expected_revision: number
  expected_confirmed_at: string | null
  expected_cancelled_at?: string | null
  expected_actor_open_id?: string
  platform?: string | null
  kind: PickingOperationsKind
  remark: string | null
}

export interface BuyerSourceDetail extends BuyerSourceItem {
  buyer_text: string | null
  media: BuyerMediaItem[]
  operations_marks?: PickingOperationsMark[] | null
  own_mark_cancelled_at?: string | null
  own_platform?: string | null
  platform_options?: string[] | null
}

export interface BuyerSourceQuery {
  status?: string
  active?: boolean
  /** 待后端接入：按持久化同意记录筛选，不是当前勾选状态。 */
  selection_status?: BuyerSourceSelection
  page?: number
  page_size?: number
}

export type BuyerSourceSelection = "all" | "selected" | "pending"

export interface BuyerSourcePage extends PageData<BuyerSourceItem> {
  /** 服务端实际应用的分类；旧部署不返回时仅允许展示全部。 */
  selection_status?: BuyerSourceSelection
}

export interface BuyerConfirmRequest {
  style_no?: string | null
  permanent_style_id?: string | null
  /** 当前界面已经核对的来源版本；确认页面始终发送 */
  expected_revision?: number | null
}

export interface BuyerConfirmResult {
  source_key: string
  permanent_style_id: string
  style_no: string | null
  created: boolean
}

export interface BuyerLinkItem {
  source_key: string
  permanent_style_id: string
  style_no: string | null
  confirmed_by: string | null
}

export interface ApiResponse<T> {
  data: T
  message: string
}

export interface StyleListQuery {
  workflow_version?: StyleWorkflowVersion
  node?: string
  status?: FlowStatus
  owner?: string
  style_no?: string
  exclude_picking?: boolean
  overdue?: boolean
  page?: number
  page_size?: number
}

export interface TaskListQuery {
  owner?: string
  status?: TaskStatus
  view?: TaskView
  style_no?: string
  page?: number
  page_size?: number
}
