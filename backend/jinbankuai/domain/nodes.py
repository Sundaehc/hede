"""兼容层：节点定义已迁到 domain/flow.py。

旧脚本仍按 ALL_NODES / node_order 引用，这里保留导出，不再维护第二套定义。
"""

from jinbankuai.domain.flow import (  # noqa: F401
    BACKFLOWS,
    LEGACY_MAP,
    MAIN_NODES,
    NODE_BY_NAME,
    NODE_BY_NO,
    STAGE_BY_NO,
    STAGES,
    MainNode,
    Step,
    normalize_node,
    node_order,
)

ALL_NODES = MAIN_NODES
