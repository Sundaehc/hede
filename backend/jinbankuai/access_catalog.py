"""进板块页面与可由赫德管理员授权的动作。"""

PREFIX = "/jinbankuai"
VIEW = "jinbankuai.view"
MANAGE = "jinbankuai.manage"

PAGE_LABELS = {
    f"{PREFIX}/styles": "商品进度",
    f"{PREFIX}/tasks": "我的待办",
    f"{PREFIX}/buyer-submissions": "买手提报",
    f"{PREFIX}/picking": "待选款",
    f"{PREFIX}/materials": "资料收集",
    f"{PREFIX}/review-conclusions": "下单审批",
    f"{PREFIX}/pricing": "定价",
    f"{PREFIX}/qc-registration": "登记QC",
    f"{PREFIX}/stocking-requests": "运营备货申请",
    f"{PREFIX}/purchase-requests": "采购需求",
    f"{PREFIX}/overdue": "超期清单",
    f"{PREFIX}/stats": "进板块统计",
    f"{PREFIX}/flow-settings": "流程设置",
    f"{PREFIX}/notification-settings": "飞书通知",
    f"{PREFIX}/operation-logs": "进板块操作日志",
}

PAGE_FEATURES = {
    f"{PREFIX}/styles": {"edit": "推进、打回、维护单据与导入"},
    f"{PREFIX}/tasks": {"complete": "办理本人待办", "view_all": "查看他人待办", "assign": "代办或调整待办"},
    f"{PREFIX}/buyer-submissions": {"edit": "上传图片、维护和提交提报、删除草稿"},
    f"{PREFIX}/picking": {"approve": "同意选款", "mark": "运营标记", "bind": "确认和绑定款号"},
    f"{PREFIX}/materials": {"edit": "提交与维护资料"},
    f"{PREFIX}/review-conclusions": {"approve": "审版与下单审批"},
    f"{PREFIX}/pricing": {"edit": "提交定价"},
    f"{PREFIX}/qc-registration": {"assign": "分配 QC"},
    f"{PREFIX}/stocking-requests": {"submit": "提交备货申请", "view_all": "查看他人备货申请"},
    f"{PREFIX}/purchase-requests": {"create": "Excel 新增采购需求", "review": "整单初审采购需求", "confirm": "逐行采购确认"},
    f"{PREFIX}/flow-settings": {"edit": "维护流程负责人"},
    f"{PREFIX}/notification-settings": {"edit": "维护个人飞书通知"},
}
