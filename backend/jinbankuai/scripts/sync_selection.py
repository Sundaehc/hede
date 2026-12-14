"""同步飞书「商品下单及选款」表到 jbk_selection。

数据源：wiki 表 tblsO3RqY7njZvte（app MfpkblRXHadJ3SsHw6mcj6KynMg），393 条。
用旧应用「影刀连接飞书表格」读取（环境变量 FEISHU_APP_ID/SECRET）。

每条记录按 source_key 分配 permanent_style_id，与 jbk_buyer_style_link 共用身份号体系。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/sync_selection.py --dry
    .venv/Scripts/python.exe scripts/sync_selection.py
"""

import sys
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4


import httpx  # noqa: E402
from sqlalchemy import select  # noqa: E402

from jinbankuai.config import get_settings  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import JbkBuyerStyleLink, JbkSelection  # noqa: E402

FEISHU = "https://open.feishu.cn/open-apis"
APP_TOKEN = "MfpkblRXHadJ3SsHw6mcj6KynMg"
TABLE_ID = "tblsO3RqY7njZvte"


def token() -> str:
    s = get_settings()
    r = httpx.post(
        f"{FEISHU}/auth/v3/tenant_access_token/internal",
        json={"app_id": s.feishu_app_id, "app_secret": s.feishu_app_secret},
        timeout=30,
    )
    r.raise_for_status()
    return r.json()["tenant_access_token"]


def text_of(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, list):
        parts = []
        for x in v:
            if isinstance(x, dict):
                parts.append(x.get("text") or x.get("name") or "")
            else:
                parts.append(str(x))
        joined = "".join(parts).strip()
        return joined or None
    if isinstance(v, dict):
        return str(v.get("text") or v.get("name") or "") or None
    return str(v).strip() or None


def num_of(v) -> float | None:
    t = text_of(v)
    if not t:
        return None
    try:
        return float(t)
    except ValueError:
        return None


def fetch_records(tk: str) -> list[dict]:
    items: list[dict] = []
    page = ""
    with httpx.Client(timeout=60) as client:
        while True:
            params = {"page_size": 500}
            if page:
                params["page_token"] = page
            r = client.get(
                f"{FEISHU}/bitable/v1/apps/{APP_TOKEN}/tables/{TABLE_ID}/records",
                headers={"Authorization": f"Bearer {tk}"},
                params=params,
            )
            r.raise_for_status()
            data = r.json()["data"]
            items.extend(data.get("items", []))
            page = data.get("page_token", "")
            if not data.get("has_more"):
                return items


def main() -> int:
    dry = "--dry" in sys.argv
    records = fetch_records(token())
    print(f"飞书拉取：{len(records)} 条")
    if dry:
        return 0

    now = datetime.now(timezone.utc)
    Session = get_session_factory()
    db = Session()
    try:
        exist = {
            s.source_key: s for s in db.execute(select(JbkSelection)).scalars().all()
        }
        created = updated = 0
        for it in records:
            rec_id = it["record_id"]
            source_key = f"feishu_bitable:{APP_TOKEN}:{TABLE_ID}:{rec_id}"
            f = it.get("fields") or {}
            obj = exist.get(source_key)
            if obj is None:
                obj = JbkSelection(source_key=source_key, source_record_id=rec_id)
                db.add(obj)
                created += 1
            else:
                updated += 1

            obj.factory_no = text_of(f.get("工厂货号"))
            obj.style_no = text_of(f.get("款号"))
            obj.buyer = text_of(f.get("买手"))
            obj.category = text_of(f.get("分类"))
            obj.channel = text_of(f.get("渠道"))
            obj.material = text_of(f.get("材质"))
            obj.colors = text_of(f.get("颜色"))
            obj.cost = num_of(f.get("成本"))
            obj.cost_by_color = text_of(f.get("分色成本"))
            obj.approval_1 = text_of(f.get("一级审批（申泰龙/胡杨楠）"))
            obj.approval_2 = text_of(f.get("二级审批（卢嘉诚）"))
            obj.audit_status = text_of(f.get("审版情况"))
            obj.approval_remark = text_of(f.get("审批备注"))
            obj.price_confirm = text_of(f.get("核价确认"))
            obj.price_remark = text_of(f.get("核价备注"))
            obj.order_confirm = text_of(f.get("商品下单确认"))
            obj.final_order = text_of(f.get("商品最终下单情况"))
            obj.demand_qty = text_of(f.get("需求下单数量及颜色"))
            obj.total_qty = num_of(f.get("总数量"))
            obj.ops_selection = text_of(f.get("运营选版情况"))
            obj.order_advice = text_of(f.get("下单修改建议"))
            obj.mold_invest = text_of(f.get("套码模具和是否投产"))
            obj.lead_time = text_of(f.get("首单/ 补单货期"))
            obj.data_status = text_of(f.get("资料状态"))
            obj.buyer_text = text_of(f.get("买手文本"))
            obj.remark = text_of(f.get("备注"))
            ms = f.get("创建时间")
            if isinstance(ms, (int, float)):
                obj.record_created_at = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
            obj.synced_at = now

            # 身份号：和买手资料包共用 link 表，没有就分配
            link = db.execute(
                select(JbkBuyerStyleLink).where(JbkBuyerStyleLink.source_key == source_key)
            ).scalar_one_or_none()
            if link is None:
                link = JbkBuyerStyleLink(
                    source_key=source_key,
                    permanent_style_id=str(uuid4()),
                    assignment_mode="automatic_import",
                    human_review_performed=False,
                )
                db.add(link)
                db.flush()
            obj.permanent_style_id = link.permanent_style_id

        db.commit()
        print(f"选款：新建 {created} 更新 {updated}")
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
