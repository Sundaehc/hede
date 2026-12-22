"""进板块流程定义（2026-11-19 专项会议）：阶段 → 主节点 → 真实业务动作。

依据：
- 商品部《商品全流程图》定义业务全貌（阶段、判断、并行、回流、单据）；
- 项目负责人《进板块业务全景》定义系统范围（哪些做、哪些不做）。

设计原则：
- 节点按实际业务定义，不再固定为13节点/25步骤；
- 业务全貌里的判断、资料审核、验货、拍照检查等动作挂到主节点下，不占主时间线；
- 单据（Q1/H1/P1/K1/K2）单独建模，进销存将来直接对接；R1 已取消；
- 旧节点名保留映射，迁移和同步脚本都能用。
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Stage:
    no: str
    name: str


@dataclass(frozen=True)
class MainNode:
    no: str
    name: str
    stage: str
    # auto=系统自动抓 / confirm=人批量确认 / manual=人填
    kind: str
    # main=主时间线 / parallel=并行工作 / independent=单独办理的审版；放行条件由业务服务核验
    lane: str = "main"
    source: str = ""
    # 支线来源节点的 no；定价在来源建档完成后启动
    branch_from: str = ""
    # 支线位置不代表完成条件；会议未定最终汇合时不填写
    join_to: str = ""


@dataclass(frozen=True)
class Step:
    """主节点下的动作或检查点，不占主时间线。"""

    node: str
    name: str
    # action=动作 / judge=判断 / check=检查
    kind: str = "action"
    # 判断类步骤才有：通过与否对应的下一步
    on_pass: str | None = None
    on_fail: str | None = None
    # 稳定标识，配置负责人和历史引用都用它，中文名可以改
    code: str = ""
    # 这个动作能不能配负责人。按完成账号留痕的动作（如商品组选款）不配
    owner_configurable: bool = True
    # 阶段号：同一阶段内的步骤并行，做完了才轮到下一个阶段（用户 2026-11-17）
    # 默认 1，等于所有步骤并行；要串行就显式给更大的号
    stage: int = 1


@dataclass(frozen=True)
class Document:
    code: str
    name: str
    node: str
    desc: str = ""


ORDER_APPROVAL = "下单审批"
QC_REGISTRATION = "登记QC"
FITTING_SAMPLE = "试穿/签署确认样"
LEGACY_FITTING_LABELS = ("试穿确认", "确认样", "试穿样", "试穿", "签署确认样")
SHIPMENT_QUALITY = "出货/质检"
SHIPMENT_QUALITY_LABEL = "质检"
PHOTO_SAMPLE = "拍照样"
PHOTO_SAMPLE_SOURCE = "photo_sample_workbook"
BARCODE_PRINT = "条码预打"
PHOTO_SAMPLE_PENDING = "等待样品表登记拍照样到样日期"
TIMER_BASES = {"拍摄": "摄影机构实际签收", "视觉制作": "视觉实际收图"}

STAGES: list[Stage] = [
    Stage("S1", "选款"),
    Stage("S2", "审版建档"),
    Stage("S3", "生产"),
    Stage("S5", "视觉"),
    Stage("S4", "入库"),
]

# 2026-11-19 专项会议：新节点使用独立身份；旧审版步骤仅作历史。
MAIN_NODES: list[MainNode] = [
    MainNode("01", "买手收板", "S1", "auto", source="买手提报"),
    MainNode("02", "判断要不要", "S1", "confirm", source="业务决定"),
    MainNode("03", "资料收集", "S2", "manual", source="资料收集页手工填写或导入 Excel，核对资料后绑定本款永久身份"),
    MainNode("03A", "三方审版", "S2", "confirm", lane="independent", branch_from="02", source="人工审版结论"),
    MainNode("03B", ORDER_APPROVAL, "S2", "confirm", source="内部下单审核"),
    MainNode("04", "建档", "S2", "auto", source="正式商品档案存在本款或正式建档保存"),
    MainNode("05", "采购", "S3", "auto", source="有效采购单"),
    MainNode("07", QC_REGISTRATION, "S3", "confirm", source="有效采购单及真实QC分配"),
    MainNode("07A", FITTING_SAMPLE, "S3", "confirm", lane="parallel", branch_from="07", source="核验飞书确认样群记录或人工通过"),
    MainNode("08A", PHOTO_SAMPLE, "S3", "auto", lane="parallel", branch_from="07A", source="样品表「拍照样是否已到」"),
    MainNode("08B", BARCODE_PRINT, "S3", "auto", lane="parallel", branch_from="07A", source="采购首单的摘要修改记录新增已打标记"),
    MainNode("09", "拍摄", "S5", "auto", lane="parallel", branch_from="08A", source="摄影共享目录存在本款照片或摄影签收及返图"),
    MainNode("09A", "视觉制作", "S5", "auto", lane="parallel", branch_from="09", source="任一视觉完成目录存在本货号目录"),
    MainNode("10", "定价", "S3", "confirm", lane="parallel", branch_from="04", source="真实定价结果"),
    MainNode("11", SHIPMENT_QUALITY, "S4", "confirm", source="核对已出货且质检通过"),
    MainNode("13", "入库上架", "S4", "auto", source="匹配货号的正可用库存；飞书历史款也可用有效采购入库记录"),
]

STEPS: list[Step] = [
    Step("判断要不要", "选中", "judge", on_pass="资料收集", code="02-01", owner_configurable=False),
    Step("定价", "拍摄期间定价", code="10-01"),
    Step("入库上架", "上架", code="13-03"),
]

DOCUMENTS: list[Document] = [
    # R1「审版取消单」2026-11-10 业务取消，不再作为当前流程单据；
    # 表里已有的历史 R1 记录保留，只做追溯，不参与任何判断。
    Document("Q1", "对应 QC 单", "登记QC", "QC 组长分配的对应质检人员"),
    Document("H1", "货期跟进单", "采购", "预计交货时间、催货记录"),
    Document("P1", "定价结果", "定价", "商品负责人定价结论"),
    Document("K1", "入库条件", SHIPMENT_QUALITY, "入库条件是否满足"),
]

# 回流：不是正向节点，用于标注超时原因
BACKFLOWS: list[dict] = [
    {"from": FITTING_SAMPLE, "to": "采购", "reason": "试穿不合格，返工/换厂/重下单"},
    {"from": SHIPMENT_QUALITY, "to": "采购", "reason": "质检不合格，退回工厂重做"},
]

# 旧 18 节点名 -> 新主节点名，迁移与同步脚本用
LEGACY_MAP: dict[str, str] = {
    "审版结论": ORDER_APPROVAL,
    "试穿": FITTING_SAMPLE,
    "签署确认样": FITTING_SAMPLE,
    "出货": SHIPMENT_QUALITY,
    "质检": SHIPMENT_QUALITY,
    "买手选款": "买手收板",
    "判断要不要": "判断要不要",
    "审版": "审版",
    "正式建档": "建档",
    "配码": "采购",
    "数量配码": "采购",
    "下单": "采购",
    "采购单": "采购",
    "采购单入系统": "采购",
    "下单确认": "采购",
    "到货": "入库上架",
    "确认样": "试穿确认",
    "试穿样": "试穿确认",
    "拍照样": "拍照样",
    "拍摄排期": "拍摄",
    "拍摄出图": "拍摄",
    "定价": "定价",
    "渠道上架": "入库上架",
    "渠道预计上架": "入库上架",
    # 进板块终点是入库上架（2026-11-11）：飞书那边的"完成"和"实际上架"
    # 都收到终点，销售/库存/售后不再是必经节点
    "渠道实际上架": "入库上架",
    "完成": "入库上架",
    "销售": "入库上架",
    "库存": "入库上架",
    "售后工单": "入库上架",
}

# 飞书表「当前环节」-> 主节点
FEISHU_NODE_MAP: dict[str, str] = {
    "确认样": "试穿确认",
    "试穿样": "试穿确认",
    "拍照样": "拍照样",
    "定价": "定价",
    "拍摄排期": "拍摄",
    "拍摄出图": "拍摄",
    "渠道上架": "入库上架",
    "渠道预计上架": "入库上架",
    "渠道实际上架": "入库上架",
    "完成": "入库上架",
    "配码": "采购",
    "数量配码": "采购",
    "下单": "采购",
    "采购单入系统": "采购",
    "下单确认": "采购",
}

# 飞书「流程任务·任务环节」-> 主节点
FEISHU_TASK_MAP: dict[str, str] = {
    "确认样": "试穿确认",
    "试穿样": "试穿确认",
    "拍照样": "拍摄",
    "视觉出图": "拍摄",
    "拍摄执行": "拍摄",
    "出图确认": "拍摄",
    "定价": "定价",
    "渠道上架": "入库上架",
    "渠道预计上架": "入库上架",
    "渠道实际上架": "入库上架",
    "异常处理": "采购",
    "配码": "采购",
    "数量配码": "采购",
    "下单": "采购",
}

# 合并前的小环节名 -> 合并后的标准名。
# 旧前端或历史任务可能还在用旧名提交，落到同一个小环节上。
STEP_ALIAS: dict[str, str] = {
    "配码确认": "数量配码",
    "上传下单数量": "下单",
    # 原「传达订单」并入「下单」，旧记录和旧请求仍能落到新动作上
    "传达订单": "下单",
}

# 旧动作 code -> 现役 code。合并动作后，历史记录按这个表读，不删原行。
LEGACY_STEP_CODE: dict[str, str] = {
    "07-01": "06-01",  # 传达订单 -> 下单
    "05-01": "05-01",
    "06-01": "06-01",
    "07-02": "07-02",
}


def step_name(node: str, name: str) -> str:
    """把旧动作名规整成当前定义的名字。"""
    return STEP_ALIAS.get(name, name)


def find_step(node: str | None, name: str | None) -> Step | None:
    """按节点+动作名找小环节，兼容旧名。

    动作被挪到别的节点时（三方审版从「审版」独立成支线），
    按动作名兜底，旧写请求仍能落到新节点上。
    """
    if not node or not name:
        return None
    want = normalize_node(node)
    target = step_name(node, name)
    for s in STEPS:
        if s.node == want and s.name == target:
            return s
    for s in STEPS:
        if s.name == target:
            return s
    return None

NODE_BY_NAME: dict[str, MainNode] = {n.name: n for n in MAIN_NODES}
NODE_BY_NO: dict[str, MainNode] = {n.no: n for n in MAIN_NODES}
STAGE_BY_NO: dict[str, Stage] = {s.no: s for s in STAGES}

NODE_MODE_LABEL = {
    "auto": "自动抓（0 次点击）",
    "confirm": "批量确认（1-3 次点击）",
    "manual": "人填",
}

# 待办该去哪办理。有业务子页的环节返回入口，没有的让前端照旧手工处理。
# 只描述"入口在哪"，不代表办理能完成——完成条件见各自的业务接口。
TASK_BUSINESS: dict[str, dict] = {
    **{name: {"type": "business_event", "step_code": None, "entry": None, "capability": "record_evidence"}
       for name in ("拍摄", "定价")},
    **{name: {"type": "manual_approval", "step_code": None, "entry": "/jinbankuai/tasks", "capability": "task_approval"}
       for name in (FITTING_SAMPLE, SHIPMENT_QUALITY)},
    PHOTO_SAMPLE: {"type": PHOTO_SAMPLE_SOURCE, "step_code": None, "entry": None, "capability": PHOTO_SAMPLE_SOURCE},
    BARCODE_PRINT: {"type": "purchase_edit_log", "step_code": None, "entry": None, "capability": "observe_purchase_edit_log"},
    "视觉制作": {"type": "completion_directory", "step_code": None, "entry": None, "capability": "observe_completed_directory"},
    "入库上架": {"type": "inventory_available", "step_code": None, "entry": None, "capability": "observe_available_stock"},
    "资料收集": {"type": "materials_import", "step_code": None, "entry": "/jinbankuai/materials", "capability": "import_materials"},
    ORDER_APPROVAL: {"type": "internal_review", "step_code": None, "entry": "/jinbankuai/review-conclusions", "capability": "review_decision"},
    "三方审版": {"type": "third_party_review", "step_code": None, "entry": "/jinbankuai/tasks", "capability": "task_approval"},
    "采购": {"type": "purchase_order", "step_code": None, "entry": "/jinbankuai/purchase-orders", "capability": "observe_purchase_order"},
    "登记QC": {"type": "qc_assignment", "step_code": None, "entry": "/jinbankuai/qc-registration", "capability": "assign_qc"},

    "判断要不要": {
        "type": "picking",
        # 用户 2026-11-16：单小环节合并成大环节，待办不再挂小环节 code
        "step_code": None,
        "entry": "/jinbankuai/picking",
        "capability": "decide",
    },
    "建档": {
        "type": "archive",
        "step_code": None,
        "entry": "/jinbankuai/archive",
        "capability": "save",
    },
    "下单确认": {
        "type": "order_confirm",
        # 05-01 配码 和 06-01 下单 两个动作，任务本身不区分，先不下结论
        "step_code": None,
        "entry": "/jinbankuai/sizing",
        "capability": "sizing",
    },
}


def task_business(node: str | None) -> dict:
    """待办对应的业务入口。没有子页的环节返回 manual。"""
    name = normalize_node(node) or ""
    known = NODE_BY_NAME.get(name)
    spec = TASK_BUSINESS.get(name)
    if spec is None:
        return {
            "type": "manual",
            "node_code": known.no if known else None,
            "step_code": None,
            "entry": None,
            "capability": "manual",
        }
    return {
        "type": spec["type"],
        "node_code": known.no if known else None,
        "step_code": spec["step_code"],
        "entry": spec["entry"],
        "capability": spec["capability"],
    }


def normalize_node(name: str | None) -> str | None:
    """旧名转新名；认不出的原样返回。"""
    if not name:
        return None
    if name in NODE_BY_NAME:
        return name
    return LEGACY_MAP.get(name, name)


def node_filter_values(name: str) -> tuple[str, ...]:
    """筛选同时匹配新旧试穿标签，不参与流程推进和任务结算。"""
    if name == FITTING_SAMPLE or name in LEGACY_FITTING_LABELS:
        return (FITTING_SAMPLE, *LEGACY_FITTING_LABELS)
    return (normalize_node(name) or name,)


def node_order(name: str | None) -> float:
    """节点排序；独立支线排在父节点之后（03A 介于 03 和 04 之间），未知排最后。"""
    n = NODE_BY_NAME.get(normalize_node(name) or "")
    if not n:
        return 999.0
    digits = "".join(ch for ch in n.no if ch.isdigit())
    suffix = "".join(ch for ch in n.no if not ch.isdigit())
    base = float(digits) if digits else 999.0
    # A=0.1、B=0.2……让支线紧跟在父节点后面
    extra = (ord(suffix[0].upper()) - ord("A") + 1) / 10 if suffix else 0.0
    return base + extra


def steps_of(node: str) -> list[Step]:
    return [s for s in STEPS if s.node == node]


STEP_BY_CODE: dict[str, Step] = {s.code: s for s in STEPS}


def step_of_code(code: str) -> Step | None:
    """按稳定标识取小环节，认不出返回 None。"""
    return STEP_BY_CODE.get(code)


def node_of_step(code: str) -> str | None:
    step = STEP_BY_CODE.get(code)
    return step.node if step else None


def documents_of(node: str) -> list[Document]:
    return [d for d in DOCUMENTS if d.node == node]


def next_node_name(name: str | None) -> str | None:
    """只取主线相邻节点；并行工作不能据此推动主线。"""
    if not name:
        return None
    normalized = LEGACY_MAP.get(name, name)
    spec = NODE_BY_NAME.get(normalized)
    if spec and spec.lane != "main":
        return None
    names = [n.name for n in MAIN_NODES if n.lane == "main"]
    if normalized not in names:
        return None
    idx = names.index(normalized)
    if idx + 1 >= len(names):
        return None
    return names[idx + 1]
