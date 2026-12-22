"""从飞书「商品任务协同」多维表同步到进板块库。

幂等设计：
- 款按 style_no upsert
- 任务按 source_task_id upsert
- 重复执行不会产生重复数据

用法：
    cd backend
    .venv/Scripts/python.exe scripts/sync_from_feishu.py           # 全量同步
    .venv/Scripts/python.exe scripts/sync_from_feishu.py --dry     # 只看，不写库
    .venv/Scripts/python.exe scripts/sync_from_feishu.py --task-owners-only  # 仅回填任务人员 ID
"""

import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone


import httpx  # noqa: E402
from sqlalchemy import select  # noqa: E402
from uuid import uuid4  # noqa: E402

from jinbankuai.config import get_settings  # noqa: E402
from jinbankuai.domain.flow import (  # noqa: E402
    FEISHU_NODE_MAP,
    FEISHU_TASK_MAP,
    normalize_node,
)
from jinbankuai.scripts.sync_contacts import token as contacts_token  # noqa: E402
from jinbankuai.storage.available_stock import legacy_stock_completed_styles, lock_legacy_stock_sync  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.legacy_photography import preserve_on_feishu_sync, states_from_directory  # noqa: E402
from jinbankuai.storage.models import (  # noqa: E402
    JbkBuyerStyleLink, JbkBuyerSubmission, JbkPerson, JbkStyle, JbkTask, JbkWorkflowNode,
)

FEISHU = "https://open.feishu.cn/open-apis"

# 飞书环节名 → 系统主节点名
NODE_MAP = FEISHU_NODE_MAP

# 飞书「流程任务·任务环节」-> 主节点
TASK_NODE_MAP = FEISHU_TASK_MAP

# 各环节对应的、飞书表里能拿到的完成时间字段
NODE_TIME_FIELD = {
    "试穿确认": "试穿样完成时间",
    "拍摄": "拍摄完成时间",
    "入库上架": "上架完成时间",
}
FLOW_FIELDS = {"current_node", "node_enter_time", "flow_status"}


def token() -> str:
    s = get_settings()
    r = httpx.post(
        f"{FEISHU}/auth/v3/tenant_access_token/internal",
        json={"app_id": s.feishu_app_id, "app_secret": s.feishu_app_secret},
        timeout=30,
    )
    r.raise_for_status()
    return r.json()["tenant_access_token"]


def fetch_all(tk: str, app_token: str, table_id: str) -> list[dict]:
    items: list[dict] = []
    page = ""
    with httpx.Client(timeout=60) as client:
        while True:
            params = {"page_size": 500, "user_id_type": "open_id"}
            if page:
                params["page_token"] = page
            r = client.get(
                f"{FEISHU}/bitable/v1/apps/{app_token}/tables/{table_id}/records",
                headers={"Authorization": f"Bearer {tk}"},
                params=params,
            )
            r.raise_for_status()
            data = r.json()["data"]
            items.extend(data.get("items", []))
            page = data.get("page_token", "")
            if not data.get("has_more"):
                return items


def as_text(v) -> str:
    if v is None:
        return ""
    if isinstance(v, list):
        parts = []
        for x in v:
            if isinstance(x, dict):
                parts.append(x.get("text") or x.get("name") or "")
            else:
                parts.append(str(x))
        return "".join(parts)
    return str(v)


def as_ms(v) -> datetime | None:
    """飞书日期是毫秒时间戳。"""
    if not v:
        return None
    try:
        return datetime.fromtimestamp(int(v) / 1000, tz=timezone.utc)
    except (ValueError, TypeError, OSError):
        return None


def as_person(v) -> str:
    if isinstance(v, list) and v:
        names = [x.get("name", "") for x in v if isinstance(x, dict)]
        return "、".join(n for n in names if n)
    return as_text(v)


def as_people(v) -> list[dict]:
    """飞书人员字段原始结构，保留稳定 ID 和头像。"""
    if not isinstance(v, list):
        return []
    people = []
    for x in v:
        if not isinstance(x, dict):
            continue
        person_id = x.get("id")
        if not person_id and not x.get("name"):
            continue
        people.append(
            {
                "id": person_id,
                "id_type": "open_id" if str(person_id or "").startswith("ou_") else None,
                "name": x.get("name") or x.get("en_name") or "",
                "avatar_url": x.get("avatar_url"),
            }
        )
    return people


def node_enter_time(fields: dict, node: str) -> datetime | None:
    """当前节点的进入时间：先看该环节的专用字段，再退到最后更新时间。

    取不到就返回 None，**不写 now()**（用户 2026-11-13）。
    以前这里兜底成 now()，结果每次同步都把停留时间刷成 0：
    飞书没给时间的款永远显示「刚进入」，超期永远算不出来。
    宁可没有值显示 —，也不要假 0。
    """
    f = NODE_TIME_FIELD.get(node)
    if f:
        t = as_ms(fields.get(f))
        if t:
            return t
    return as_ms(fields.get("最后更新时间"))


def task_people(fields: dict) -> list[dict]:
    return as_people(fields.get("任务负责人")) or as_people(fields.get("分配责任人"))


def current_task_assignment(fields: dict, active_ids: set[str], active_names: set[str]) -> tuple[str | None, list[dict]]:
    people = task_people(fields)
    if people:
        current = [person for person in people if person["id"] in active_ids or
                   (not person["id"] and person["name"] in active_names)]
        return "、".join(person["name"] for person in current if person["name"]) or None, current

    label = as_person(fields.get("任务负责人")) or as_person(fields.get("分配责任人"))
    names = (name.strip() for name in label.split("、"))
    return "、".join(name for name in names if name in active_names) or None, []


def contact_user(client: httpx.Client, tk: str, user_id: str, id_type: str) -> dict:
    response = client.get(
        f"{FEISHU}/contact/v3/users/{user_id}",
        headers={"Authorization": f"Bearer {tk}"},
        params={"user_id_type": id_type},
    )
    response.raise_for_status()
    payload = response.json()
    if payload.get("code") != 0:
        raise RuntimeError(f"飞书通讯录查询失败，错误码 {payload.get('code')}")
    return payload["data"]["user"]


def sync_style_parties(db, proposed, *, dry=False):
    """同步有变化的买手和工厂。先按款加锁再读改派/换厂记录，防止并发写回旧值。"""
    if not proposed:
        return
    style_ids = list(proposed)
    stmt = select(JbkStyle).where(JbkStyle.id.in_(style_ids)).order_by(JbkStyle.id)
    if not dry:
        stmt = stmt.with_for_update()
    rows = db.scalars(stmt.execution_options(populate_existing=True)).all()
    # 手工提报的负责人属于提报本身，确认选款时已写到款上。自动来源继续按原规则同步。
    manual_ids = set(db.scalars(
        select(JbkStyle.id).join(JbkBuyerStyleLink, JbkBuyerStyleLink.permanent_style_id == JbkStyle.permanent_style_id)
        .join(JbkBuyerSubmission, JbkBuyerSubmission.source_key == JbkBuyerStyleLink.source_key)
        .where(JbkStyle.id.in_(style_ids), JbkBuyerSubmission.state == "submitted",
               JbkBuyerSubmission.source_key == "manual:" + JbkBuyerSubmission.draft_uuid,
               JbkBuyerSubmission.permanent_style_id == JbkStyle.permanent_style_id)
    ))
    changed_ids = set(db.scalars(select(JbkWorkflowNode.style_id).where(
        JbkWorkflowNode.style_id.in_(style_ids), JbkWorkflowNode.node == "资料收集",
        JbkWorkflowNode.data["factory_supplier"]["id"].astext.is_not(None),
    )))
    for row in rows:
        number, buyer, factory = proposed[row.id]
        if row.style_no != number:
            continue
        if row.id not in manual_ids:
            row.buyer = buyer
        if row.id not in changed_ids:
            row.factory = factory


def main() -> int:
    dry = "--dry" in sys.argv
    owners_only = "--task-owners-only" in sys.argv
    s = get_settings()
    if owners_only and s.jinbankuai_schema != "jinbankuai":
        raise ValueError("飞书真实任务负责人只同步到正式库")
    # 任务使用和登录、通讯录相同的飞书应用，人员 ID 才能直接对应。
    task_token = contacts_token()
    tk = token()
    if owners_only:
        return refresh_task_owner_ids(old_token=tk, task_token=task_token, dry=dry)

    styles = fetch_all(tk, s.feishu_base_app_token, s.feishu_table_style)
    tasks = fetch_all(task_token, s.feishu_base_app_token, s.feishu_table_task)
    print(f"飞书拉取：商品主档 {len(styles)} 条，流程任务 {len(tasks)} 条")

    Session = get_session_factory()
    db = Session()
    try:
        if not dry:
            lock_legacy_stock_sync(db)
        stock_completed = legacy_stock_completed_styles(db)
        photo_states = states_from_directory(db)
        exist_styles = {x.style_no: x for x in db.execute(select(JbkStyle)).scalars().all()}
        party_updates = {}
        created_s = updated_s = skipped_s = preserved_stock = preserved_photo = 0

        for rec in styles:
            f = rec["fields"]
            style_no = as_text(f.get("统一款号")).strip()
            if not style_no:
                skipped_s += 1
                continue

            node_raw = as_text(f.get("当前环节")).strip()
            node = normalize_node(NODE_MAP.get(node_raw, node_raw or None))
            status = as_text(f.get("流程状态")).strip() or "待启动"
            cost_raw = as_text(f.get("成本")).strip()
            try:
                cost = float(cost_raw) if cost_raw and cost_raw != "/" else None
            except ValueError:
                cost = None

            # 飞书没有进入时间依据时给 None：更新已有款时不要拿 None 把原值冲掉，
            # 那个原值可能是系统自己流转写进去的真实时间
            enter_t = node_enter_time(f, node) if node else None
            payload = {
                "inner_no": as_text(f.get("内部货号")).strip() or None,
                "brand_code": s.brand_code,
                "buyer": as_text(f.get("买手")).strip() or None,
                "factory": as_text(f.get("工厂")).strip() or None,
                "material": as_text(f.get("材质")).strip() or None,
                "cost": cost,
                "channel": as_text(f.get("渠道")).strip() or None,
                "current_node": node,
                "node_enter_time": enter_t,
                "owner": None,  # 飞书主档没有负责人字段，从流程任务里取
                "owners": [],  # 主档没有人员字段
                # 来源状态原样同步；进入上架不能冒充实物可售已经完成。
                "flow_status": status,
                "source_record_id": rec.get("record_id"),
            }

            if style_no in exist_styles:
                obj = exist_styles[style_no]
                # 用户 2026-11-10 口径：款在两边都有时，飞书状态覆盖全流程。
                # 已核验的入库结论优先于旧主档未更新的进度，明确取消仍生效。
                preserve_stock = style_no in stock_completed and status in ("进行中", "待启动", "已完成")
                preserved_stock += preserve_stock
                protected = not s.jinbankuai_feishu_wins and obj.local_updated_at is not None
                preserve_photo = (not protected and not preserve_stock and obj.id in photo_states and
                                  preserve_on_feishu_sync(obj, photo_states[obj.id], node=node, status=status, entered_at=enter_t))
                preserved_photo += preserve_photo
                if style_no in stock_completed and not preserve_stock and not protected:
                    # 撤销当前本地结论，保留原库存核验日志作历史依据。
                    obj.local_updated_at = None
                    stock_completed.discard(style_no)
                buyer, factory = payload.pop("buyer"), payload.pop("factory")
                if (obj.buyer, obj.factory) != (buyer, factory):
                    party_updates[obj.id] = (style_no, buyer, factory)
                else:
                    party_updates.pop(obj.id, None)
                for k, v in payload.items():
                    if k in FLOW_FIELDS and (obj.workflow_version == 2 or protected or preserve_stock or preserve_photo):
                        continue
                    # 飞书没给进入时间就保留库里已有的，别用 None 把它冲掉
                    if k == "node_enter_time" and v is None:
                        continue
                    setattr(obj, k, v)
                # 款进系统就该有永久身份号，老款补上
                if not obj.permanent_style_id:
                    obj.permanent_style_id = str(uuid4())
                updated_s += 1
            else:
                db.add(JbkStyle(style_no=style_no, permanent_style_id=str(uuid4()), workflow_version=1, **payload))
                created_s += 1

        sync_style_parties(db, party_updates, dry=dry)
        if not dry:
            db.flush()

        # 任务
        directory = db.execute(select(JbkPerson.open_id, JbkPerson.name).where(JbkPerson.status == 1)).all()
        active_ids = {open_id for open_id, _ in directory}
        active_names = {name for _, name in directory if name}
        exist_tasks = {x.source_task_id: x for x in db.execute(select(JbkTask)).scalars().all()}
        created_t = updated_t = skipped_t = 0
        for rec in tasks:
            f = rec["fields"]
            rid = rec.get("record_id")
            style_no = as_text(f.get("商品款号")).strip()
            node = as_text(f.get("任务环节")).strip()
            if not style_no or not node:
                skipped_t += 1
                continue

            owner, owners = current_task_assignment(f, active_ids, active_names)
            payload = {
                "style_no": style_no,
                "node": normalize_node(TASK_NODE_MAP.get(node, node)),
                "role": as_text(f.get("岗位角色")).strip() or None,
                "owner": owner,
                "owners": owners,
                "status": as_text(f.get("任务状态")).strip() or None,
                "created_at_task": as_ms(f.get("任务创建时间")),
                "done_at": as_ms(f.get("实际完成日")) or as_ms(f.get("状态完成时间")),
                "hours": float(f["任务耗时（小时）"]) if isinstance(f.get("任务耗时（小时）"), (int, float)) else None,
            }
            if rid in exist_tasks:
                obj = exist_tasks[rid]
                for k, v in payload.items():
                    setattr(obj, k, v)
                updated_t += 1
            else:
                db.add(JbkTask(source_task_id=rid, **payload))
                created_t += 1

        if dry:
            db.rollback()
        else:
            # 主档没有负责人字段，用当前环节最近一条任务的负责人回填，列表页要用
            db.flush()
            refreshed = 0
            feishu_wins = get_settings().jinbankuai_feishu_wins
            for style in db.execute(select(JbkStyle)).scalars().all():
                # 系统内流转过的款，负责人由系统操作决定，不用飞书任务覆盖。
                # 但飞书永远赢期间照旧回填，否则负责人和节点会对不上。
                if not feishu_wins and style.local_updated_at is not None:
                    continue
                t = db.execute(
                    select(JbkTask)
                    .where(JbkTask.style_no == style.style_no, JbkTask.node == style.current_node)
                    .order_by(JbkTask.created_at_task.desc().nullslast())
                    .limit(1)
                ).scalar_one_or_none()
                if t and (style.owner != t.owner or style.owners != t.owners):
                    style.owner = t.owner
                    style.owners = t.owners or []
                    refreshed += 1
            db.commit()
            print(f"负责人回填：{refreshed} 款")

        print(f"款：新建 {created_s}、更新 {updated_s}、跳过 {skipped_s}")
        if preserved_stock:
            print(f"保留库存核验结论：{preserved_stock} 款")
        if preserved_photo:
            print(f"保留摄影目录核验进度：{preserved_photo} 款")
        print(f"任务：新建 {created_t}、更新 {updated_t}、跳过 {skipped_t}")
        print("（--dry 模式未写库）" if dry else "已提交")
    finally:
        db.close()
    return 0


def refresh_task_owner_ids(*, old_token: str, task_token: str, dry: bool) -> int:
    """通过企业 user_id 转换已导入的人员 ID，保留原负责人和任务状态。"""
    source_tasks = select(JbkTask).where(JbkTask.source_task_id.startswith("rec"))
    session = get_session_factory()
    with session() as db:
        old_ids = {
            person["id"]
            for task in db.scalars(source_tasks)
            for person in task.owners or []
            if person.get("id_type") == "open_id" and str(person.get("id") or "").startswith("ou_")
        }

    replacement_ids = {}
    unresolved = 0
    with httpx.Client(timeout=12) as client, ThreadPoolExecutor(max_workers=5) as pool:
        def resolve(old_id: str) -> tuple[str, str]:
            try:
                # 重跑时，历史任务可能已经使用登录应用的 ID。
                current = contact_user(client, task_token, old_id, "open_id")
                if current.get("open_id") == old_id:
                    return old_id, old_id
            except (httpx.HTTPStatusError, RuntimeError):
                pass
            old_user = contact_user(client, old_token, old_id, "open_id")
            enterprise_id = old_user.get("user_id")
            if not enterprise_id:
                raise ValueError("飞书未返回企业用户 ID")
            current = contact_user(client, task_token, enterprise_id, "user_id")
            current_id = current.get("open_id") or ""
            if current.get("user_id") != enterprise_id or not current_id.startswith("ou_"):
                raise ValueError("飞书未确认两端账号属于同一企业用户")
            return old_id, current_id

        for check in [pool.submit(resolve, old_id) for old_id in old_ids]:
            try:
                old_id, current_id = check.result()
            except (httpx.HTTPError, RuntimeError, KeyError, ValueError):
                unresolved += 1
            else:
                replacement_ids[old_id] = current_id

    if unresolved:
        raise RuntimeError(f"有 {unresolved} 个历史账号无法确认，未执行负责人 ID 回填")
    changes = {old_id: current_id for old_id, current_id in replacement_ids.items() if old_id != current_id}

    with session() as db:
        if not dry:
            lock_legacy_stock_sync(db)
        updated = 0
        for task in db.scalars(source_tasks):
            people = [
                {**person, "id": changes[person["id"]]}
                if person.get("id_type") == "open_id" and person.get("id") in changes else person
                for person in task.owners or []
            ]
            if people == (task.owners or []):
                continue
            if not dry:
                task.owners = people
            updated += 1
        if not dry:
            db.commit()
    print(f"飞书账号核对：{len(old_ids)} 个；{'可更新' if dry else '已更新'}负责人 ID：{updated} 条任务")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
