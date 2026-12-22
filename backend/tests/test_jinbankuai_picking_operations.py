"""选款接口离线回归。只用内存中的模拟会话、合成账号，不接业务库。"""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.dialects import postgresql

from jinbankuai.api.routes import jinbankuai as routes
from jinbankuai.api.schemas import PickingOperationsCancelRequest, PickingOperationsRequest
from jinbankuai.domain.picking_platform import picking_platform, platform_options
from jinbankuai.storage import jinbankuai_repository as repo


@pytest.fixture
def session():
    db = MagicMock()
    db.source = SimpleNamespace(source_key="key", source_record_uuid="record", source_revision=3,
                                active=True, status="manual_pending")
    db.decision = None
    db.marks = {}
    db.states = {}
    db.logs = []

    def scalar(stmt):
        entity = stmt.column_descriptions[0]["entity"]
        if entity is repo.JbkBuyerSource:
            assert "FOR UPDATE" in str(stmt.compile(dialect=postgresql.dialect()))
            return db.source
        if entity is repo.JbkPickingDecision:
            return db.decision
        assert entity is repo.JbkBuyerStyleLink
        return None

    def add(row):
        if isinstance(row, repo.JbkOperationLog):
            db.logs.append(row)
        elif isinstance(row, repo.JbkPickingMarkState):
            db.states[row.source_key, row.source_revision, row.actor_open_id] = row
        else:
            assert isinstance(row, repo.JbkPickingOperationsMark)
            db.marks[row.source_key, row.source_revision, row.actor_open_id] = row

    db.scalar.side_effect = scalar
    db.execute.return_value = [("ou_a", "dept_a", "唯品组"), ("ou_b", "dept_b", "京东组")]
    db.add.side_effect = add
    db.get.side_effect = lambda cls, key: (db.states if cls is repo.JbkPickingMarkState else db.marks).get(key)
    with patch.object(repo, "get_settings", return_value=SimpleNamespace(jinbankuai_picking_platform_departments={})):
        yield db


def change(db, *, actor="ou_a", **values):
    args = dict(expected_revision=3, actor_open_id=actor, actor_name="甲" if actor == "ou_a" else "乙",
                expected_confirmed_at=None, expected_actor_open_id=actor)
    return repo.save_picking_operations_mark(db, "record", **{**args, **values})


@pytest.mark.parametrize("kind", ["demand", "exclusive"])
def test_cancel_is_owned_repeatable_and_blocks_delayed_requests(session, kind):
    first = change(session, kind=kind, remark="  私有备注  ")["mark"]
    assert first["platform"] == "唯品" and first["remark"] == "私有备注"
    assert change(session, kind=kind, remark="私有备注")["mark"] == first
    cancel = dict(cancel=True, expected_confirmed_at=first["confirmed_at"])
    assert change(session, actor="ou_b", expected_actor_open_id="ou_a", **cancel)["reason"] == "actor_changed"
    assert change(session, actor="ou_b", **cancel)["reason"] == "mark_changed"
    other = change(session, actor="ou_b", kind="exclusive")["mark"]
    assert other["platform"] == "京东"
    assert change(session, **{**cancel, "expected_confirmed_at": first["confirmed_at"] + timedelta(seconds=1)}) == {
        "reason": "mark_changed",
    }
    receipt = change(session, **cancel)
    assert receipt["cancelled"] and receipt["cancelled_at"] > first["confirmed_at"]
    assert change(session, **cancel) == receipt
    assert change(session, kind=kind, remark="私有备注")["reason"] == "mark_changed"
    assert change(session, kind=kind, expected_confirmed_at=first["confirmed_at"])["reason"] == "mark_changed"
    assert session.commit.call_count == len(session.logs) == 3
    assert session.logs[-1].action == "picking.operations_cancelled"
    assert "私有备注" not in str(session.logs[-1].detail)
    assert not session.delete.called
    assert session.states["key", 3, "ou_b"].cancelled_at is None
    again = change(session, kind=kind, expected_cancelled_at=receipt["cancelled_at"])["mark"]
    assert again["confirmed_at"] > receipt["cancelled_at"]
    assert change(session, **cancel)["reason"] == "mark_changed"
    assert not session.states["key", 3, "ou_a"].cancelled_at


def test_invalid_source_stale_version_and_decision_lock(session):
    first = change(session, kind="demand")["mark"]
    cancel = dict(cancel=True, expected_confirmed_at=first["confirmed_at"])
    assert change(session, expected_revision=2, **cancel)["reason"] == "revision_mismatch"
    session.source.active = False
    assert change(session, **cancel)["reason"] == "invalid_status"
    session.source.active = True
    second = change(session, kind="exclusive", expected_confirmed_at=first["confirmed_at"])["mark"]
    assert change(session, **cancel)["reason"] == "mark_changed"
    session.decision = object()
    assert change(session, cancel=True, expected_confirmed_at=second["confirmed_at"])["reason"] == "already_decided"
    assert change(session, kind="demand", expected_confirmed_at=second["confirmed_at"])["reason"] == "already_decided"
    assert session.commit.call_count == 2


def test_detail_and_summary_filter_and_minimize(session):
    first = change(session, kind="demand")["mark"]
    change(session, actor="ou_b", kind="exclusive", remark="权限内可看")
    active = session.marks["key", 3, "ou_b"]
    receipt = change(session, cancel=True, expected_confirmed_at=first["confirmed_at"])
    directory = session.execute.return_value
    detail_rows = [(session.marks["key", 3, "ou_a"], "唯品", receipt["cancelled_at"]), (active, None, None)]
    session.execute.side_effect = [SimpleNamespace(all=lambda: detail_rows), directory] * 2
    detail, token, platform = repo._operations_marks(session, session.source, "ou_a")
    assert token == receipt["cancelled_at"] and len(detail) == 1 and platform == "唯品"
    assert detail[0]["platform"] == "京东" and detail[0]["remark"] == "权限内可看"
    assert repo._operations_marks(session, session.source, "ou_b")[1] is None
    row = SimpleNamespace(source_key="key", source_revision=3, actor_open_id="ou_b", actor_name="乙",
                          platform=None, kind="exclusive")
    session.execute.side_effect = [SimpleNamespace(all=lambda: [row]), directory]
    assert repo._operations_summary_map(session, [session.source]) == {
        ("key", 3): [{"actor_name": "乙", "platform": "京东", "kind": "exclusive"}],
    }
    sql = str(session.execute.call_args_list[-2].args[0].compile(dialect=postgresql.dialect()))
    assert "cancelled_at IS NULL" in sql and "source_revision) IN" in sql
    assert "remark" not in sql
    assert "LEFT OUTER JOIN" in sql and "confirmed_at =" in sql


@pytest.mark.parametrize("role, visible", [(None, False), ("product_group", True), ("operations", True)])
def test_marks_require_picking_role(role, visible):
    with patch.object(routes, "_require_login", return_value={"open_id": "ou_a", "name": "甲"}), \
            patch.object(routes, "picking_role", return_value=role), \
            patch.object(repo, "list_buyer_sources", return_value=([], 0)) as read:
        routes.list_buyer_sources(None, None, None, "all", 1, 20, MagicMock())
        assert read.call_args.kwargs["include_operations"] is visible
        if role != "operations":
            with pytest.raises(HTTPException) as exc:
                routes.cancel_picking_operations_mark("record", None, None, MagicMock())
            assert exc.value.status_code == 403


def test_write_and_cancel_routes_use_current_account(session):
    with patch.object(routes, "_require_login", return_value={"open_id": "ou_a", "name": "甲"}), \
            patch.object(routes, "picking_role", return_value="operations"), patch.object(routes, "_require_write") as gate:
        saved = routes.set_picking_operations_mark("record", PickingOperationsRequest(expected_revision=3, kind="demand"),
                                                  None, session).data
        request = PickingOperationsCancelRequest(expected_actor_open_id="ou_a", expected_revision=3,
                                                 expected_confirmed_at=saved.confirmed_at)
        receipt = routes.cancel_picking_operations_mark("record", request, None, session).data
        assert gate.call_count == 2 and receipt.cancelled and receipt.source_revision == 3
        assert receipt.source_record_uuid == "record"
        request.expected_actor_open_id = "ou_b"
        with pytest.raises(HTTPException) as exc:
            routes.cancel_picking_operations_mark("record", request, None, session)
        assert exc.value.status_code == 409


@pytest.mark.parametrize("invalid", [dict(expected_confirmed_at=None), dict(expected_confirmed_at="2026-01-01T01:00:00"),
                                     dict(expected_revision=True), dict(actor_open_id="ou_b"), dict(expected_actor_open_id="")])
def test_cancel_payload_is_restricted(invalid):
    values = dict(expected_confirmed_at=datetime.now(timezone.utc), expected_revision=3, expected_actor_open_id="ou_a")
    with pytest.raises(ValidationError):
        PickingOperationsCancelRequest.model_validate({**values, **invalid})


def test_platform_requires_exact_group_or_configured_department():
    assert picking_platform("唯品组", "oa", {}) == "唯品"
    assert picking_platform("抖音组", "ob", {}) == "抖音"
    assert picking_platform("抖音与天猫", "oc", {}) is None
    assert picking_platform("运营组", "od", {"od": "京东"}) == "京东"
    assert picking_platform(None, None, {}) is None
    assert platform_options({"oa": "渠道甲", "ob": "天猫"}).count("天猫") == 1
    assert "渠道甲" in platform_options({"oa": "渠道甲"})


def test_platform_cannot_override_directory_or_inject_unknown_labels(session):
    assert change(session, kind="demand", platform="得物")["reason"] == "platform_changed"
    assert change(session, actor="ou_c", kind="demand")["reason"] == "platform_changed"
    assert change(session, actor="ou_c", kind="demand", platform="随意平台")["reason"] == "platform_changed"
    assert not session.commit.called
    manual = change(session, actor="ou_c", kind="exclusive", platform="得物")["mark"]
    assert manual["platform"] == "得物"
    assert change(session, actor="ou_c", kind="exclusive", platform="得物")["mark"] == manual
    assert session.commit.call_count == 1


def test_legacy_or_obsolete_state_does_not_hide_or_lock_new_mark(session):
    first = change(session, kind="demand")["mark"]
    session.states.clear()
    cancelled = change(session, cancel=True, expected_confirmed_at=first["confirmed_at"])
    assert cancelled["cancelled"]
    legacy_write = cancelled["cancelled_at"] + timedelta(seconds=1)
    session.marks["key", 3, "ou_a"].confirmed_at = legacy_write
    assert change(session, cancel=True, expected_confirmed_at=first["confirmed_at"])["reason"] == "mark_changed"
    edited = change(session, kind="exclusive", expected_confirmed_at=legacy_write)["mark"]
    assert edited["kind"] == "exclusive" and edited["confirmed_at"] > legacy_write
