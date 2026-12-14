"""字段中文名与分组。

《项目开发规则与UI规范》3.2：字段标签和分组优先维护在已有定义文件。
前端 `frontend/lib/fields.ts` 的内容从这里生成，两边不要各写一份。
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Field:
    key: str
    label: str
    group: str
    # text / number / money / date / datetime / enum / bool
    kind: str = "text"
    unit: str = ""
    note: str = ""


STYLE_FIELDS: list[Field] = [
    Field("style_no", "统一款号", "商品", "text", "", "一个款一条，唯一"),
    Field("inner_no", "内部货号", "商品", "text", "", "可能多值，逗号或顿号分隔"),
    Field("brand_name", "品牌", "商品", "text"),
    Field("buyer", "买手", "商品", "text"),
    Field("factory", "工厂", "商品", "text"),
    Field("cost", "成本", "商品", "money", "元", "取 preset_price"),
    Field("channel", "渠道", "商品", "enum"),
    Field("current_node", "当前节点", "进度", "enum"),
    Field("node_enter_time", "进入节点时间", "进度", "datetime"),
    Field("stay_days", "停留天数", "进度", "number", "天", "已停留，不是超期"),
    Field("standard_days", "标准天数", "进度", "number", "天"),
    Field("overdue_days", "超期天数", "进度", "number", "天", "停留 − 标准"),
    Field("is_stuck", "是否卡住", "进度", "bool", "", "后面有节点在等才算卡住"),
    Field("owner", "当前负责人", "进度", "text"),
    Field("flow_status", "流程状态", "进度", "enum"),
]

TASK_FIELDS: list[Field] = [
    Field("style_no", "统一款号", "任务", "text"),
    Field("node", "任务环节", "任务", "enum"),
    Field("role", "岗位角色", "任务", "enum"),
    Field("owner", "负责人", "任务", "text"),
    Field("status", "任务状态", "任务", "enum"),
    Field("created_at_task", "任务创建时间", "任务", "datetime"),
    Field("done_at", "完成时间", "任务", "datetime"),
    Field("hours", "耗时", "任务", "number", "小时"),
]

PO_FIELDS: list[Field] = [
    Field("po_no", "采购单号", "采购", "text"),
    Field("style_no", "统一款号", "采购", "text"),
    Field("supplier", "供应商", "采购", "text"),
    Field("order_date", "下单日期", "采购", "date"),
    Field("delivery_date", "交货日期", "采购", "date"),
    Field("remain_days", "剩余天数", "采购", "number", "天", "负数表示已超期"),
    Field("qty", "采购数量", "采购", "number", "双"),
    Field("status", "状态", "采购", "enum"),
]

DIFF_FIELDS: list[Field] = [
    Field("po_no", "采购单号", "差异", "text"),
    Field("style_no", "统一款号", "差异", "text"),
    Field("po_qty", "采购数量", "差异", "number", "双"),
    Field("arrived_qty", "实际入库", "差异", "number", "双"),
    Field("diff_qty", "差异数量", "差异", "number", "双"),
    Field("diff_type", "差异类型", "差异", "enum", "", "少货/多货/条码不符"),
]

# 枚举值集中维护，前端下拉直接用
ENUMS: dict[str, list[str]] = {
    "flow_status": ["待启动", "进行中", "阻塞", "已完成", "已取消"],
    "task_status": ["待接收", "处理中", "已完成", "已取消"],
    "channel": ["天猫", "京东", "唯品会", "拼多多", "得物", "抖音", "大盘"],
    "role": ["商品部", "跟单", "运营", "设计", "流程管理员"],
    "diff_type": ["少货", "多货", "条码不符"],
    "node_mode": ["auto", "confirm", "manual", "skip"],
}

ALL_FIELDS: list[Field] = STYLE_FIELDS + TASK_FIELDS + PO_FIELDS + DIFF_FIELDS
