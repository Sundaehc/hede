/**
 * 字段中文名与枚举。
 * 与后端 backend/domain/fields.py 一致，两边不要各写一份。
 */

export interface FieldDef {
  key: string;
  label: string;
  kind: "text" | "number" | "money" | "date" | "datetime" | "enum" | "bool";
  unit?: string;
  note?: string;
}

export const STYLE_FIELDS: FieldDef[] = [
  { key: "style_no", label: "统一款号", kind: "text", note: "一个款一条" },
  { key: "inner_no", label: "内部货号", kind: "text", note: "可能多值" },
  { key: "brand_name", label: "品牌", kind: "text" },
  { key: "buyer", label: "买手", kind: "text" },
  { key: "factory", label: "工厂", kind: "text" },
  { key: "cost", label: "成本", kind: "money", unit: "元" },
  { key: "channel", label: "渠道", kind: "enum" },
  { key: "current_node", label: "当前节点", kind: "enum" },
  { key: "node_enter_time", label: "进入节点时间", kind: "datetime" },
  { key: "stay_hours", label: "停留时长", kind: "number", unit: "小时" },
  { key: "standard_hours", label: "标准时长", kind: "number", unit: "小时" },
  { key: "overdue_hours", label: "超期时长", kind: "number", unit: "小时" },
  { key: "owner", label: "当前负责人", kind: "text" },
  { key: "flow_status", label: "流程状态", kind: "enum" },
];

export const FLOW_STATUS = [
  "待启动",
  "进行中",
  "阻塞",
  "已完成",
  "已取消",
] as const;
export const TASK_STATUS = ["待接收", "处理中", "已完成", "已取消"] as const;
export const CHANNEL = [
  "天猫",
  "京东",
  "唯品会",
  "拼多多",
  "得物",
  "抖音",
  "大盘",
] as const;
export const ROLE = ["商品部", "跟单", "运营", "设计", "流程管理员"] as const;
export const DIFF_TYPE = ["少货", "多货", "条码不符"] as const;
export const NODE_STATUS = ["done", "current", "pending", "skipped"] as const;

/** 对齐 backend/domain/flow.py；用于筛选与加载骨架，状态以接口返回为准。 */
export const STAGES = [
  { no: "S1", name: "选款" },
  { no: "S2", name: "审版建档" },
  { no: "S3", name: "生产" },
  { no: "S5", name: "视觉" },
  { no: "S4", name: "入库" },
];

export const NODES: {
  no: string;
  name: string;
  stage: string;
  lane?: string;
  branch_from?: string;
  join_to?: string;
}[] = [
  { no: "01", name: "买手收板", stage: "S1" },
  { no: "02", name: "判断要不要", stage: "S1" },
  { no: "03", name: "资料收集", stage: "S2" },
  {
    no: "03A",
    name: "三方审版",
    stage: "S2",
    lane: "independent",
    branch_from: "02",
  },
  { no: "03B", name: "下单审批", stage: "S2" },
  { no: "04", name: "建档", stage: "S2" },
  { no: "05", name: "采购", stage: "S3" },
  { no: "07", name: "登记QC", stage: "S3" },
  { no: "07A", name: "试穿/签署确认样", stage: "S3", lane: "parallel", branch_from: "07" },
  { no: "08A", name: "拍照样", stage: "S3", lane: "parallel", branch_from: "07A" },
  { no: "08B", name: "条码预打", stage: "S3", lane: "parallel", branch_from: "07A" },
  { no: "09", name: "拍摄", stage: "S5", lane: "parallel", branch_from: "08A" },
  { no: "09A", name: "视觉制作", stage: "S5", lane: "parallel", branch_from: "09" },
  { no: "10", name: "定价", stage: "S3", lane: "parallel", branch_from: "04" },
  { no: "11", name: "出货/质检", stage: "S4" },
  { no: "13", name: "入库上架", stage: "S4" },
];

/** 进板块流程在入库上架后结束；保留旧枚举供历史数据识别。 */
export function isActiveFlowNode(name: string): boolean {
  return !["销售", "库存", "售后工单", "到货"].includes(name);
}

/** R1 审版取消单已停用，历史 API 记录保留但不进入当前流程。 */
export function isActiveFlowDocument(code: string): boolean {
  return code !== "R1";
}

export const ACTIVE_FLOW_NODES = NODES.filter((node) =>
  isActiveFlowNode(node.name),
);

/** 后端78cf2ec起采购已正式更名，筛选/目标不再提交旧名。 */
export const NODE_FILTER_OPTIONS = ACTIVE_FLOW_NODES.map((node) => ({
  value: node.name,
  label: showNodeName(node.name),
}));

export const STYLE_PROGRESS_NODE_OPTIONS = NODE_FILTER_OPTIONS.filter(
  ({ value }) => value !== "买手收板" && value !== "判断要不要",
);

/** 支线通过自己的待办办理，不切换主流程节点。 */
export const NODE_MOVE_OPTIONS = ACTIVE_FLOW_NODES.filter(
  (node) => node.lane !== "independent" && node.lane !== "parallel",
);

/** 仅替换网页名称；筛选、动作与推进/打回仍使用接口原值。 */
export function showNodeName(name: string | null | undefined): string {
  if (name === "买手收板") return "买手选款";
  if (name === "判断要不要") return "商品组选款";
  if (name === "审版") return "初次审核";
  if (name === "审版结论") return "下单审批";
  if (name === "出货/质检") return "质检";
  if (isArchiveNode(name)) return "建档";
  if (name === "采购单入系统" || name === "下单确认") return "采购";
  return show(name);
}

/** 建档更名过渡期兼容新旧接口值，不改变接口原始节点名。 */
export function isArchiveNode(name: string | null | undefined): boolean {
  return name === "正式建档" || name === "建档";
}

/** 小步骤仅改显示名称，步骤 code 与接口原始 name 保持不变。 */
export function showStepName(name: string): string {
  return name === "拍摄期间定价" ? "商品定价" : name;
}

/** 仅用于恢复旧查询条件；节点状态及时间不在前端做合并。 */
export function normalizeNodeName(name: string): string {
  const legacy: Record<string, string> = {
    买手选款: "买手收板",
    正式建档: "建档",
    审版结论: "下单审批",
    试穿: "试穿/签署确认样",
    签署确认样: "试穿/签署确认样",
    出货: "出货/质检",
    质检: "出货/质检",
    配码: "采购",
    数量配码: "采购",
    下单: "采购",
    下单确认: "采购",
    采购单: "采购",
    采购单入系统: "采购",
    确认样: "试穿/签署确认样",
    试穿样: "试穿/签署确认样",
    试穿确认: "试穿/签署确认样",
    拍摄排期: "拍摄",
    拍摄出图: "拍摄",
    渠道上架: "入库上架",
    渠道预计上架: "入库上架",
    渠道实际上架: "入库上架",
    销售: "入库上架",
    库存: "入库上架",
    售后工单: "入库上架",
    完成: "入库上架",
    到货: "入库上架",
  };
  const normalized = legacy[name] ?? name;
  // 已退役节点不恢复为隐藏的筛选条件，返回全部节点。
  return isActiveFlowNode(normalized) ? normalized : "";
}

/**
 * 空值展示。规范 4.1：null 显示「—」，0 显示「0」。
 * 不要写 value || "—"，那会把合法的 0 变成横杠。
 */
export function show(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  return String(v);
}

/** 天数展示，超期加正负号便于识别 */
export function showDays(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return v > 0 ? `+${v}` : String(v);
}
