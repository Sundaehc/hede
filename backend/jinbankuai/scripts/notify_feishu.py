"""给项目里的人发飞书私聊。

用法：
    python scripts/notify_feishu.py 胡峻杰            # 用内置消息
    python scripts/notify_feishu.py 胡峻杰 --text-file msg.txt

人从 jbk_person 里按姓名查 open_id。
"""

import json
import sys
from pathlib import Path


import httpx  # noqa: E402
from sqlalchemy import select  # noqa: E402

from jinbankuai.config import get_settings  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkPerson  # noqa: E402

BASE = "https://open.feishu.cn/open-apis"


def token() -> str:
    s = get_settings()
    r = httpx.post(
        f"{BASE}/auth/v3/tenant_access_token/internal",
        json={"app_id": s.jbk_feishu_app_id, "app_secret": s.jbk_feishu_app_secret},
        timeout=20,
    )
    d = r.json()
    if d.get("code") != 0:
        raise SystemExit(f"取 token 失败：{d}")
    return d["tenant_access_token"]


def find_person(name: str) -> str | None:
    db = get_session_factory()()
    try:
        return db.execute(
            select(JbkPerson.open_id).where(JbkPerson.name == name)
        ).scalar_one_or_none()
    finally:
        db.close()


def send(open_id: str, text: str) -> dict:
    r = httpx.post(
        f"{BASE}/im/v1/messages?receive_id_type=open_id",
        headers={"Authorization": f"Bearer {token()}"},
        json={
            "receive_id": open_id,
            "msg_type": "text",
            "content": json.dumps({"text": text}, ensure_ascii=False),
        },
        timeout=20,
    )
    return r.json()


MESSAGES = {
    "胡峻杰": """峻杰，后端这边推了几个提交（最新 399f52b），有两件事要你接，另外流程结构有变动：

【要前端接的两个接口】

1. 操作日志 —— 用户要「所有人的操作日志，谁在系统里干了什么」
   后端已就绪，所有写请求都记下来了
   GET /api/jinbankuai/operation-logs?operator=&action=&target=&page=1&page_size=50
   字段：谁（姓名+open_id）、什么时候、对什么、干了什么（archive.save / node.move 这类）、结果、IP、请求摘要
   差一个页面

2. 商品档案取数 —— 胡峻杰你 11:xx 说的「建档表再加一个拿数据的位置，走商品档案」
   后端已就绪
   GET /api/jinbankuai/product-archive/{style_no}
   能带出：工厂货号、材质（鞋面/内里/大底/鞋垫拼一句）、工厂（主供应商）、品牌、品名
   带不出：成本，商品档案里没这个字段
   差一个「从商品档案带出」按钮

【流程结构变了，影响页面渲染】

- 节点从 16 个减到 12 个：销售（14）/库存（15）/售后工单（16）已删掉，终点是「入库上架」
- 05 下单确认 和 07 采购单入系统 二合一，判定依据是「系统里有采购单」
  原来 07-01 传达订单、07-02 登记对应 QC 挂到 05 下，code 没变
- 阶段从 6 个减到 4 个：S1 选款 / S2 审版建档 / S3 生产 / S4 入库
- flow_status：推进到入库上架时后端自动写「已完成」，前端不用自己判终点

旧名字后端会统一映射：销售/库存/售后工单/完成 → 入库上架；采购单入系统/采购单 → 下单确认

【自动推进，前端不用管但要知道】

款有采购单、且当前节点在下单确认之前，后端会自动推到「试穿确认」。
采购单取消是中台直接删记录，删了不回退。
所以同一款的 current_node 可能在两次刷新之间自己变了，不是 bug。

详细接口契约写在仓库：
frontend/docs/后端接口更新-操作日志与商品档案-2026-11-11.md

有问题直接回我。""",
}


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    name = sys.argv[1]
    if "--text-file" in sys.argv:
        text = Path(sys.argv[sys.argv.index("--text-file") + 1]).read_text(encoding="utf-8")
    else:
        text = MESSAGES.get(name)
    if not text:
        print(f"没有给 {name} 准备的消息，用 --text-file 指定")
        return 1
    open_id = find_person(name)
    if not open_id:
        print(f"人员表里找不到 {name}")
        return 1
    print(send(open_id, text))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
