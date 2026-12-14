"""从飞书通讯录同步部门与人员。

用途：登录身份、部门归属、飞书职务和通知收件人。真实通讯录仅写正式库。

用法：
    cd backend
    .venv/Scripts/python.exe scripts/sync_contacts.py           # 全量同步
    .venv/Scripts/python.exe scripts/sync_contacts.py --dry     # 只看，不写库
    .venv/Scripts/python.exe scripts/sync_contacts.py --job-titles-only  # 回填已入库联系人的职务
    .venv/Scripts/python.exe scripts/sync_contacts.py --departures-only  # 仅清理飞书确认离职的账号
"""

import argparse
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path


import httpx  # noqa: E402
from sqlalchemy import DateTime, String, Text, column, inspect, select, table, text  # noqa: E402
from sqlalchemy.dialects.postgresql import insert  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from jinbankuai.config import get_settings  # noqa: E402
from jinbankuai.storage.available_stock import lock_legacy_stock_sync  # noqa: E402
from jinbankuai.storage.contact_directory import known_accounts, remove_departed_contacts  # noqa: E402
from jinbankuai.storage.db import get_session_factory  # noqa: E402
from jinbankuai.storage.models import SCHEMA, JbkDepartment, JbkPerson  # noqa: E402

FEISHU = "https://open.feishu.cn/open-apis"
# The scheduler can load this script between releases while its ORM models are still old.
JOB_TITLES = table(
    "jbk_person_job_title", column("open_id", String(64)), column("job_title", Text()),
    column("synced_at", DateTime(timezone=True)), schema=SCHEMA,
)


def token() -> str:
    s = get_settings()
    r = httpx.post(
        f"{FEISHU}/auth/v3/tenant_access_token/internal",
        json={"app_id": s.jbk_feishu_app_id, "app_secret": s.jbk_feishu_app_secret},
        timeout=30,
    )
    r.raise_for_status()
    return r.json()["tenant_access_token"]


def list_departments(client: httpx.Client, tk: str, parent: str) -> list[dict]:
    out: list[dict] = []
    page = ""
    while True:
        params = {
            "page_size": 50,
            "parent_department_id": parent,
            "department_id_type": "open_department_id",
        }
        if page:
            params["page_token"] = page
        r = client.get(
            f"{FEISHU}/contact/v3/departments",
            headers={"Authorization": f"Bearer {tk}"},
            params=params,
        )
        r.raise_for_status()
        data = r.json()["data"]
        out.extend(data.get("items", []))
        page = data.get("page_token", "")
        if not data.get("has_more"):
            return out


def list_users(client: httpx.Client, tk: str, dep: str) -> list[dict]:
    out: list[dict] = []
    page = ""
    while True:
        params = {
            "page_size": 50,
            "department_id": dep,
            "department_id_type": "open_department_id",
            "user_id_type": "open_id",
        }
        if page:
            params["page_token"] = page
        r = client.get(
            f"{FEISHU}/contact/v3/users",
            headers={"Authorization": f"Bearer {tk}"},
            params=params,
        )
        r.raise_for_status()
        data = r.json()["data"]
        out.extend(data.get("items", []))
        page = data.get("page_token", "")
        if not data.get("has_more"):
            return out


def collect_job_title(titles: dict[str, str | None], conflicts: set[str], user: dict) -> None:
    open_id = user["open_id"]
    if "job_title" not in user or open_id in conflicts:
        return
    raw = user["job_title"]
    if raw is not None and not isinstance(raw, str):
        raise RuntimeError("飞书职务字段格式异常，未保存本次同步")
    title = (raw.strip() or None) if raw is not None else None
    prior = titles.get(open_id)
    if prior and title and prior != title:
        # A concurrent change can make two department pages disagree. Keep the last confirmed value.
        conflicts.add(open_id)
        titles.pop(open_id)
    elif prior is None:
        titles[open_id] = title


def store_job_titles(db: Session, titles: dict[str, str | None], observed_at: datetime) -> None:
    if not titles:
        return
    values = [{"open_id": open_id, "job_title": title, "synced_at": observed_at}
              for open_id, title in titles.items()]
    stmt = insert(JOB_TITLES).values(values)
    db.execute(stmt.on_conflict_do_update(
        index_elements=[JOB_TITLES.c.open_id],
        set_={"job_title": stmt.excluded.job_title, "synced_at": stmt.excluded.synced_at},
        where=JOB_TITLES.c.synced_at <= stmt.excluded.synced_at,
    ))


def has_departed(status) -> bool:
    return isinstance(status, dict) and (status.get("is_resigned") is True or status.get("is_exited") is True)


def confirmed_departures(db: Session, tk: str, users: dict[str, dict]) -> tuple[dict[str, str | None], int]:
    candidates = {open_id: name for open_id, name in known_accounts(db).items() if open_id not in users}
    candidates.update((open_id, user.get("name")) for open_id, user in users.items()
                      if has_departed(user.get("status")))
    if not candidates:
        return {}, 0

    with httpx.Client(timeout=12) as client, ThreadPoolExecutor(max_workers=5) as pool:
        def verify(open_id: str) -> bool | None:
            try:
                response = client.get(
                    f"{FEISHU}/contact/v3/users/{open_id}",
                    headers={"Authorization": f"Bearer {tk}"},
                    params={"user_id_type": "open_id"},
                )
                response.raise_for_status()
                payload = response.json()
                user = (payload.get("data") or {}).get("user") or {}
                if payload.get("code") == 0 and user.get("open_id") == open_id:
                    return has_departed(user.get("status"))
            except (httpx.HTTPError, ValueError):
                pass
            # A missing department result or contact scope error gives no employment status.
            return None

        checks = dict(zip(candidates, pool.map(verify, candidates)))
    return {oid: name for oid, name in candidates.items() if checks[oid] is True}, sum(
        result is None for result in checks.values()
    )


def _sync(db: Session, args: argparse.Namespace) -> int:
    observed_at = datetime.now(timezone.utc)
    tk = token()
    depts: list[dict] = []
    users: dict[str, dict] = {}
    titles: dict[str, str | None] = {}
    conflicts: set[str] = set()

    with httpx.Client(timeout=60) as client:
        queue = list_departments(client, tk, "0")
        while queue:
            dep = queue.pop()
            depts.append(dep)
            dep_id = dep["open_department_id"]
            for u in list_users(client, tk, dep_id):
                collect_job_title(titles, conflicts, u)
                # 同一个人可能在多个部门，遍历时累积
                prev = users.get(u["open_id"])
                if prev is None:
                    u["_dept_ids"] = [dep_id]
                    users[u["open_id"]] = u
                elif dep_id not in prev["_dept_ids"]:
                    prev["_dept_ids"].append(dep_id)
            queue.extend(list_departments(client, tk, dep_id))

    print(f"飞书拉取：部门 {len(depts)}，人员 {len(users)}")
    print(f"飞书职务：有值 {sum(title is not None for title in titles.values())}，"
          f"明确为空 {sum(title is None for title in titles.values())}，"
          f"未返回 {len(users) - len(titles) - len(conflicts)}，冲突 {len(conflicts)}")
    if args.job_titles_only:
        existing = set(db.scalars(select(JbkPerson.open_id)))
        matched = {open_id: title for open_id, title in titles.items() if open_id in existing}
        print(f"已入库联系人匹配 {len(users.keys() & existing)}/{len(users)}；"
              f"其中有职务 {sum(title is not None for title in matched.values())}")
        if args.dry:
            return 0
        if not inspect(db.connection()).has_table(JOB_TITLES.name, schema=SCHEMA):
            raise RuntimeError("职务表未迁移，未保存任何职务")
        store_job_titles(db, matched, observed_at)
        db.commit()
        print(f"职务同步完成：匹配到明确职务字段的联系人 {len(matched)} 人")
        return 0

    departed, unverified = confirmed_departures(db, tk, users)
    print(f"飞书确认离职：{len(departed)} 人，单人查询未核实：{unverified} 人", flush=True)
    if args.dry:
        return 0
    if departed:
        lock_legacy_stock_sync(db)
    removed = remove_departed_contacts(db, departed)
    if not args.departures_only:
        _store_directory(db, depts, users, titles, observed_at, departed)
    db.commit()
    print(f"已清理离职人员：通讯录 {removed['people']} 人，负责人设置 {removed['owner_settings']} 条，"
          f"任务负责人 {removed['tasks']} 条，款负责人 {removed['styles']} 条")
    return 0


def _store_directory(db, depts, users, titles, observed_at, departed) -> None:
    exist_d = {d.open_department_id: d for d in db.scalars(select(JbkDepartment))}
    created_d = updated_d = 0
    for item in depts:
        oid = item["open_department_id"]
        obj = exist_d.get(oid)
        if obj is None:
            obj = JbkDepartment(open_department_id=oid)
            db.add(obj)
            created_d += 1
        else:
            updated_d += 1
        obj.name = item.get("name") or ("根部门" if oid == "0" else None)
        obj.parent_open_department_id = item.get("parent_department_id")
        obj.member_count = item.get("member_count")
        obj.synced_at = observed_at

    exist_p = {p.open_id: p for p in db.scalars(select(JbkPerson))}
    created_p = updated_p = 0
    stored = set()
    for oid, u in users.items():
        status = u.get("status")
        if oid in departed or has_departed(status):
            continue
        obj = exist_p.get(oid)
        if obj is None:
            obj = JbkPerson(open_id=oid)
            db.add(obj)
            created_p += 1
        else:
            updated_p += 1
        obj.name = u.get("name")
        obj.avatar_url = (u.get("avatar") or {}).get("avatar_240")
        dept_ids = u.get("_dept_ids") or []
        obj.department_ids = dept_ids
        obj.primary_department_id = dept_ids[0] if dept_ids else None
        if isinstance(status, dict) and isinstance(status.get("is_activated"), bool):
            obj.status = 1 if status["is_activated"] and not status.get("is_frozen") and not status.get("is_unjoin") else 2
        elif type(status) is int:
            obj.status = status
        obj.synced_at = observed_at
        stored.add(oid)

    if inspect(db.connection()).has_table(JOB_TITLES.name, schema=SCHEMA):
        db.flush()
        store_job_titles(db, {oid: title for oid, title in titles.items() if oid in stored}, observed_at)
    else:
        print("职务表尚未迁移，本次只同步原通讯录字段")
    print(f"部门：新建 {created_d} 更新 {updated_d}")
    print(f"人员：新建 {created_p} 更新 {updated_p}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry", action="store_true", help="只看汇总，不写库")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--job-titles-only", action="store_true", help="只回填已有联系人的职务")
    mode.add_argument("--departures-only", action="store_true", help="只清理飞书确认离职的账号和负责人")
    args = parser.parse_args(argv)
    if not args.dry and (SCHEMA != "jinbankuai" or get_settings().jinbankuai_schema != SCHEMA):
        parser.error("真实飞书通讯录仅写入正式 jinbankuai；测试通讯录继续使用模拟联系人")

    with get_session_factory()() as db:
        if not args.dry:
            # Serialize concurrent directory syncs across both the Feishu read and the commit.
            db.execute(text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                       {"key": f"{SCHEMA}:contacts_sync"})
        return _sync(db, args)


if __name__ == "__main__":
    raise SystemExit(main())
