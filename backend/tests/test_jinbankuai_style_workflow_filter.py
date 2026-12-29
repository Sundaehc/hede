"""商品进度和超期清单按流程版本隔离，历史单款仍可直接查询。"""
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.dialects import postgresql

from jinbankuai.api.routes import jinbankuai as routes
from jinbankuai.storage import jinbankuai_repository as repo


def test_style_list_defaults_to_current_and_accepts_only_known_versions(monkeypatch):
    api = FastAPI()
    api.include_router(routes.router)
    api.dependency_overrides[routes.get_db] = lambda: None
    listing = MagicMock(return_value=([], 0))
    monkeypatch.setattr(repo, "list_styles", listing)
    with TestClient(api) as client:
        for value in ("", "0", "3", "all", "1.5", "1,2"):
            assert client.get("/styles", params={"workflow_version": value}).status_code == 422
        listing.assert_not_called()
        for version in (None, 1, 2):
            query = {"overdue": True, "exclude_picking": True, "node": "正式建档", "page": 2, "page_size": 5}
            if version is not None:
                query["workflow_version"] = version
            response = client.get("/styles", params=query)
            assert response.status_code == 200 and response.json()["data"]["total"] == 0
            args = listing.call_args.kwargs
            assert args["workflow_version"] == (version or 2)
            assert args["overdue_only"] and args["exclude_picking"] and args["node"] == "建档"
            assert (args["page"], args["page_size"]) == (2, 5)


def _queries(db):
    return [str(call.args[0].compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
            for call in db.execute.call_args_list]


@pytest.mark.parametrize("version", [1, 2])
@pytest.mark.parametrize("overdue", [False, True])
def test_version_filters_count_and_page_before_pagination(monkeypatch, version, overdue):
    db = MagicMock()
    db.execute.return_value.scalar_one.return_value = 0
    db.execute.return_value.all.return_value = []
    monkeypatch.setattr(repo, "get_settings", lambda: SimpleNamespace(brand_name="示例"))
    assert repo.list_styles(db, workflow_version=version, exclude_picking=True, overdue_only=overdue,
                            status="进行中", style_no="ST", page=3, page_size=5, include_images=False) == ([], 0)
    count_sql, page_sql = _queries(db)
    for sql in (count_sql, page_sql):
        assert f"WHERE {repo.SCHEMA}.jbk_style.workflow_version = {version}" in sql
        assert "flow_status != '已取消'" in sql and "current_node NOT IN" in sql
        assert "flow_status = '进行中'" in sql and "style_no ILIKE" in sql
        assert ("standard_hours IS NOT NULL" in sql) is overdue
    assert "LIMIT" not in count_sql and "LIMIT 5 OFFSET 10" in page_sql
    assert "stay_hours DESC NULLS LAST, anon_1.id" in page_sql


def test_history_detail_does_not_inherit_public_list_default(monkeypatch):
    db = MagicMock()
    db.execute.return_value.all.return_value = []
    monkeypatch.setattr(repo, "get_settings", lambda: SimpleNamespace(brand_name="示例"))
    monkeypatch.setattr(repo, "build_timeline", lambda *args, **kwargs: [])
    style = SimpleNamespace(style_no="LEGACY-1", workflow_version=1)
    routes._style_progress(db, style, include_images=False)
    (sql,) = _queries(db)
    assert "WHERE " + repo.SCHEMA + ".jbk_style.style_no = 'LEGACY-1'" in sql
    assert "workflow_version =" not in sql.split("WHERE " + repo.SCHEMA + ".jbk_style.style_no")[-1]
