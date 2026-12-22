"""Offline checks for independent factory changes. All sessions and directory reads are doubles."""
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.dialects import postgresql

from jinbankuai.api.routes import materials_collection as api
from jinbankuai.storage import materials_collection as materials

IDENTITY = "00000000-0000-4000-8000-000000000021"
ACTOR = {"id": "ou_a", "name": "经办人"}
OLD = {"id": "1", "name": "原工厂", "factory_code": "AA"}
NEW = {"id": "2", "name": "新工厂", "factory_code": "BB"}
INPUT = dict(request_id="factory-test", expected_actor_open_id="ou_a", expected_revision=3,
             expected_factory=OLD["name"], expected_supplier_id=OLD["id"], supplier_id=NEW["id"],
             supplier_name=NEW["name"], factory_code=NEW["factory_code"], reason="  产能调整  ")


@pytest.fixture
def context(monkeypatch):
    db = MagicMock()
    db.scalar.return_value = None
    style = SimpleNamespace(id=12, permanent_style_id=IDENTITY, style_no="ST205", factory=OLD["name"],
                            factory_no="1234", buyer="买手", current_node="下单审批", flow_status="进行中")
    node = SimpleNamespace(status="passed", revision=3, entered_at="then", completed_at="later", actor={"id": "other"},
                           data={"factory_supplier": OLD, "materials_collection": {
                               "source": "workbook", "sha256": "0" * 64, "remark": "原资料",
                               "variants": [{"row_number": 1, "factory": OLD["name"]}]},
                               "manual_upload": {"filename": "原表.xlsx", "sha256": "0" * 64}})
    lock = MagicMock(return_value=(style, node, []))
    monkeypatch.setattr(materials, "_lock_submission", lock)
    monkeypatch.setattr(materials, "_load", lambda *_: (style, node))
    monkeypatch.setattr(materials, "_can_edit_style_no", lambda *_: False)
    monkeypatch.setattr(materials.repo, "style_image_choices", lambda *_: {})
    monkeypatch.setattr(materials.suppliers, "get", lambda _, key: NEW if key == NEW["id"] else None)
    settings = SimpleNamespace(jinbankuai_write_enabled=True, brand_code="test", brand_name="测试", api_prefix="/test")
    monkeypatch.setattr(materials, "get_settings", lambda: settings)
    return SimpleNamespace(db=db, style=style, node=node, lock=lock, settings=settings)


def change(c, **overrides):
    return materials.change_factory(c.db, IDENTITY, actor=ACTOR, **{**INPUT, **overrides})


@pytest.mark.parametrize("status", ["active", "passed"])
def test_only_factory_and_revision_change(context, status):
    c = context
    c.node.status = status
    if status == "active":
        c.node.data = {"factory_supplier": OLD}
        c.node.completed_at = c.node.actor = None
    before = deepcopy(vars(c.node))
    assert materials.detail(c.db, IDENTITY, include_upload=True)["can_edit_factory"]
    result = change(c)
    api.FactoryChangeResult.model_validate(result)
    assert result["supplier"] == NEW and not result["replayed"]
    assert result["status"] == status and result["revision"] == 4
    c.lock.assert_called_once_with(c.db, IDENTITY, None)
    assert c.style.factory == NEW["name"] and c.style.factory_no == "1234" and c.style.current_node == "下单审批"
    assert vars(c.node) == {**before, "revision": 4, "data": {**before["data"], "factory_supplier": NEW}}
    assert c.db.add.call_count == 1
    event = c.db.add.call_args.args[0]
    assert event.actor == ACTOR and event.event_type == materials.FACTORY_CHANGED
    assert event.payload["correction"]["before"]["fields"] == {"factory": OLD["name"], "supplier_id": "1", "factory_code": "AA"}
    assert event.payload["correction"]["after"]["fields"] == {"factory": NEW["name"], "supplier_id": "2", "factory_code": "BB"}
    assert materials.workflow.public_data(event.payload) == {}
    c.db.scalars.return_value = [event]
    history = materials.corrections(c.db, IDENTITY, page=1, page_size=5)["items"][0]
    assert api.MaterialsCorrection.model_validate(history).reason == "产能调整"
    assert materials.detail(c.db, IDENTITY, include_upload=True)["factory_supplier"] == NEW
    anonymous = materials.detail(c.db, IDENTITY)
    assert not anonymous["can_edit_factory"] and anonymous["factory_supplier"] is None
    c.settings.jinbankuai_write_enabled = False
    assert not materials.detail(c.db, IDENTITY, include_upload=True)["can_edit_factory"]
    with pytest.raises(materials.workflow.WorkflowConflict):
        change(c)


def test_original_submission_resolved_by_identity_number_and_name(context):
    c = context
    del c.node.data["factory_supplier"]
    source = SimpleNamespace(supplier_id=OLD["id"], name=OLD["name"], factory_code=OLD["factory_code"])
    c.db.execute.return_value = [(IDENTITY, "other", source), (IDENTITY, "ST205", source)]
    assert materials.detail(c.db, IDENTITY, include_upload=True)["factory_supplier"] == OLD
    change(c)
    assert source.name == OLD["name"] and source.supplier_id == OLD["id"]
    assert materials.detail(c.db, IDENTITY, include_upload=True)["factory_supplier"] == NEW


def test_no_original_factory(context):
    c = context
    del c.node.data["factory_supplier"]
    c.style.factory = None
    assert change(c, expected_factory=None, expected_supplier_id=None)["previous_factory"] is None


@pytest.mark.parametrize("overrides", [
    {"expected_revision": 2}, {"expected_factory": "旧数据"}, {"expected_supplier_id": "9"},
    {"expected_actor_open_id": "ou_b"}, {"supplier_id": "9"}, {"supplier_name": "伪造名称"},
    {"factory_code": "过期代码"}, {"reason": "  "}, {"reason": "invalid\x00"},
])
def test_reject_stale_or_invalid_input(context, overrides):
    with pytest.raises(materials.workflow.WorkflowConflict):
        change(context, **overrides)
    assert context.style.factory == OLD["name"] and context.node.revision == 3
    context.db.add.assert_not_called()


def test_directory_error_does_not_change_style(context, monkeypatch):
    monkeypatch.setattr(materials.suppliers, "get", MagicMock(side_effect=materials.DBAPIError(None, None, Exception())))
    with pytest.raises(materials.workflow.WorkflowConflict, match="未更换工厂"):
        change(context)
    assert context.style.factory == OLD["name"] and context.node.revision == 3
    context.db.add.assert_not_called()


def test_original_supplier_ambiguous_never_guesses_an_id(context):
    c = context
    del c.node.data["factory_supplier"]
    c.db.execute.return_value = [
        (IDENTITY, "ST205", SimpleNamespace(supplier_id=key, name=OLD["name"], factory_code=code))
        for key, code in (("1", "AA"), ("2", "BB"))
    ]
    assert materials.detail(c.db, IDENTITY, include_upload=True)["factory_supplier"] is None
    with pytest.raises(materials.workflow.WorkflowConflict, match="工厂已变化"):
        change(c)


def test_noop_rejected_and_same_name_different_codes_supported(context, monkeypatch):
    monkeypatch.setattr(materials.suppliers, "get", lambda *_: OLD)
    with pytest.raises(materials.workflow.WorkflowConflict):
        change(context, supplier_id=OLD["id"], supplier_name=OLD["name"], factory_code=OLD["factory_code"])
    monkeypatch.setattr(materials.suppliers, "get", lambda *_: {**NEW, "name": OLD["name"]})
    assert change(context, supplier_name=OLD["name"])["supplier"]["id"] == "2"


def test_replay_and_account_scoped_receipt(context):
    c = context
    first = change(c)
    c.db.scalar.return_value = c.db.add.call_args.args[0]
    assert change(c) == {**first, "replayed": True}
    assert c.node.revision == 4 and c.db.add.call_count == 1
    assert materials.request_result(c.db, INPUT["request_id"], actor_id="ou_b")["state"] == "unknown"
    assert materials.request_result(c.db, INPUT["request_id"], actor_id="ou_a")["result"] == {**first, "replayed": True}
    with pytest.raises(materials.workflow.WorkflowConflict):
        change(c, reason="changed")
    with pytest.raises(materials.workflow.WorkflowConflict):
        materials.change_factory(c.db, IDENTITY, actor={"id": "ou_b"}, **{**INPUT, "expected_actor_open_id": "ou_b"})


def test_correcting_later_preserves_supplier_snapshot(context, monkeypatch):
    c = context
    change(c)
    event = MagicMock(return_value={})
    monkeypatch.setattr(materials.workflow, "apply_event", event)
    submitted = {**c.node.data[materials.COLLECTION], "style_no": "ST205", "remark": "修订"}
    materials._record(c.db, c.style, c.node, [], "later", ACTOR, "资料修订", submitted,
                      upload=c.node.data[materials.UPLOAD], reason="补充")
    payload = event.call_args.kwargs["payload"]
    assert payload[materials.FACTORY_SUPPLIER] == NEW
    assert payload["fields"]["factory"] == NEW["name"]
    assert payload[materials.COLLECTION]["variants"][0]["factory"] == OLD["name"]


def test_filter_code_uses_current_supplier_before_original(context):
    materials.list_items(context.db, status="all", page=1, page_size=20, factory="B%_")
    stmt = context.db.execute.call_args.args[0]
    sql = str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    assert "'factory_supplier'" in sql and "'factory_code'" in sql and "'id') IS NULL AND (EXISTS" in sql
    assert "ESCAPE '/'" in sql and "jbk_style.factory_no ILIKE" in sql and "jbk_style.factory ILIKE" in sql


@pytest.mark.parametrize("bad", [{"expected_revision": True}, {"supplier_id": "001"}, {"factory_no": "changed"}])
def test_request_rejects_illegal_types_and_extra_fields(bad):
    with pytest.raises(ValidationError):
        api.FactoryChangeInput.model_validate({**INPUT, **bad})


def test_authenticated_write_route_and_rollback(context, monkeypatch):
    from jinbankuai.api.routes import jinbankuai
    c = context
    model = api.FactoryChangeInput.model_validate(INPUT)
    signed_in = MagicMock(side_effect=HTTPException(401))
    writable = MagicMock(side_effect=HTTPException(403))
    monkeypatch.setattr(jinbankuai, "_require_login", signed_in)
    monkeypatch.setattr(jinbankuai, "_require_write", writable)
    with pytest.raises(HTTPException) as exc:
        api.change_factory(IDENTITY, model, None, api.Response(), c.db)
    assert exc.value.status_code == 401
    signed_in.side_effect = None
    signed_in.return_value = {"open_id": "ou_a"}
    with pytest.raises(HTTPException) as exc:
        api.change_factory(IDENTITY, model, None, api.Response(), c.db)
    assert exc.value.status_code == 403
    c.db.commit.assert_not_called()
    writable.side_effect = None
    with pytest.raises(HTTPException) as exc:
        api.change_factory(IDENTITY, model.model_copy(update={"expected_revision": 0}), None, api.Response(), c.db)
    assert exc.value.status_code == 409
    c.db.rollback.assert_called_once()
    response = api.Response()
    assert api.change_factory(IDENTITY, model, None, response, c.db).data["supplier"] == NEW
    assert response.headers["Cache-Control"] == api.NO_STORE
    c.db.commit.assert_called_once()


def test_scheduled_refresh_preserves_reassigned_factory(context):
    from jinbankuai.scripts.sync_from_feishu import sync_style_parties
    c = context
    change(c)
    unchanged = SimpleNamespace(id=13, style_no="ST207", factory="旧工厂", buyer="买手乙")
    locked = MagicMock()
    locked.all.return_value = [c.style, unchanged]
    c.db.scalars.side_effect = [locked, [], [c.style.id]]
    sync_style_parties(c.db, {
        c.style.id: (c.style.style_no, "原买手", OLD["name"]),
        unchanged.id: (unchanged.style_no, "新买手", "其他工厂"),
    })
    assert c.style.factory == NEW["name"] and unchanged.factory == "其他工厂"
    queries = [str(call.args[0].compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
               for call in c.db.scalars.call_args_list]
    assert "FOR UPDATE" in queries[0] and "'factory_supplier'" in queries[-1]


@pytest.mark.parametrize("status", ["active", "passed", "rejected"])
def test_factory_change_only_invalidates_pending_approval(context, monkeypatch, status):
    approval = SimpleNamespace(status=status, revision=3, actor={"id": "reviewer"})
    monkeypatch.setattr(materials.workflow, "node", lambda *_: approval)
    result = change(context)
    assert result["occurred_at"].endswith("Z")
    assert approval.revision == (4 if status == "active" else 3)
    assert approval.actor == {"id": "reviewer"} and approval.status == status
    assert "factory_supplier" not in materials.workflow.public_data(context.node.data)


def test_old_catalog_workbook_requires_supplier_match_after_reassignment():
    from jinbankuai.storage.feishu_materials import _factory_conflict
    current = {"供应商名": NEW["name"]}
    assert not _factory_conflict(None, {"rows": [{}]})
    assert not _factory_conflict(NEW, {"rows": [current, current]})
    assert _factory_conflict(NEW, {"rows": [current, {"供应商名": OLD["name"]}]})
    assert _factory_conflict(NEW, {"rows": [{}]})
