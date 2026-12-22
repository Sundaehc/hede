"""Exercise the log API contract and database-side filters without a running service."""
from datetime import datetime, timezone
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.dialects import postgresql

from jinbankuai.api.routes import jinbankuai as routes
from jinbankuai.storage import activity_log as logs


def test_execution_filter_and_response_use_same_enum(monkeypatch):
    api = FastAPI()
    api.include_router(routes.router)
    # No actual session, connection, payload or permanent IDs are used.
    api.dependency_overrides[routes.get_db] = lambda: None
    listing = MagicMock()
    monkeypatch.setattr(routes, "list_activity", listing)
    with TestClient(api) as client:
        path = "/activity-logs"
        assert client.get(path, params={"execution_type": "history"}).status_code == 401
        monkeypatch.setattr(routes, "_require_login", lambda request: {"open_id": "ou_example", "restrict_activity_actor": False})
        for query in ({"execution_type": ""}, {"execution_type": "system"},
                      {"category": "system", "module": "tasks", "execution_type": "manual"},
                      {"category": "system", "style_reference": "X", "execution_type": "automatic"}):
            assert client.get(path, params=query).status_code == 422
        listing.assert_not_called()
        for category in ("system", "business"):
            for mode in (None, "manual", "automatic", "history", "unknown"):
                query = {"category": category, "q": "核验", "page": 2, "page_size": 3}
                if mode:
                    query["execution_type"] = mode
                item = dict.fromkeys(("module", "operator_name", "operator_open_id", "style_no", "permanent_style_id",
                                      "reference", "node", "step", "from_node", "to_node", "outcome"))
                item.update(id="node:1", label="推进节点", created_at=datetime.now(timezone.utc), source="系统记录",
                            execution_type=mode or "unknown", trigger_name="操作甲" if mode == "automatic" else None,
                            execution_basis="达到条件" if mode == "automatic" else None, detail="不应返回", path="隐藏")
                listing.return_value = {"items": [item], "has_more": True}
                response = client.get(path, params=query)
                assert response.status_code == 200
                args = listing.call_args.kwargs
                assert args["category"] == category and args["execution_type"] == mode
                assert args["q"] == query["q"] and (args["page"], args["page_size"]) == (2, 3)
                result = response.json()["data"]
                row = result["items"][0]
                assert result["has_more"] and not {"detail", "path"}.intersection(row)
                assert all(row[field] == item[field] for field in ("execution_type", "trigger_name", "execution_basis"))


@pytest.mark.parametrize("category", ["business", "system"])
def test_filter_precedes_order_and_page_and_keeps_scope(category):
    db = MagicMock()
    db.execute.return_value.mappings.return_value.all.return_value = [1, 2, 3]
    scope = {"module": "tasks", "style_reference": "TEST-STYLE"} if category == "business" else {}
    result = logs.list_activity(db, category=category, execution_type="automatic", **scope, q="%_", page=3, page_size=2)
    assert result == {"items": [1, 2], "has_more": True}
    stmt = db.execute.call_args.args[0]
    sql = str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    where = sql[sql.rindex("WHERE anon_1.execution_type"):]
    assert where.index("execution_type = 'automatic'") < where.index("ORDER BY") < where.index("LIMIT 3 OFFSET 4")
    assert "trigger_name ILIKE" in where and "execution_basis ILIKE" in where and "ESCAPE" in where
    if scope:
        assert "anon_1.module = 'tasks'" in where and "'TEST-STYLE'" in where
    logs.list_activity(db, category=category)
    assert db.execute.call_args.args[0].whereclause is None


def test_automatic_and_timeline_sources_have_fixed_evidence_and_no_free_text():
    assert set(logs.NODE_BASIS) == set(logs.OBSERVED_NODES) | {"workflow_v2", "auto", "business"}
    assert set(logs.HISTORY_SOURCES) == {"feishu_task", "inventory", "jst", "purchase_order"}
    for stmt in (logs._workflow_entries(), logs._node_entries(), *logs._business_ledgers(),
                 logs._request_entries(system=True), logs._request_entries(system=False)):
        columns = stmt.selected_columns
        assert {"execution_type", "execution_basis", "trigger_name"}.issubset(columns.keys())
        assert not {"remark", "detail", "path", "client_ip", "payload"}.intersection(columns.keys())
