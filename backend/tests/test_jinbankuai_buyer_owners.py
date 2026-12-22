"""Owner reassignment does not depend on live contacts, a server, or a database."""

from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy.dialects import postgresql

from jinbankuai.api.routes.buyer_owners import Assignment
from jinbankuai.storage import buyer_owners as owners, buyer_submission
from jinbankuai.storage.models import JbkBuyerMedia, JbkBuyerSource, JbkBuyerStyleLink, JbkOperationLog


@pytest.fixture
def example(monkeypatch):
    cfg = SimpleNamespace(jinbankuai_schema="jinbankuai", jinbankuai_write_enabled=True,
                          jinbankuai_buyer_owner_editor_open_ids="ou_editor1, ou_editor2", api_prefix="/test",
                          brand_code="test-brand")
    monkeypatch.setattr(owners, "get_settings", lambda: cfg)
    draft_id, identity = str(uuid4()), str(uuid4())
    actor = {"open_id": "ou_editor1", "name": "主管"}
    target = SimpleNamespace(open_id="ou_target", name="目标人")
    row = SimpleNamespace(draft_uuid=draft_id, permanent_style_id=identity, state="submitted", revision=2,
                          source_key=f"manual:{draft_id}", source_record_uuid=draft_id, owner_revision=0,
                          owner_open_id=None, owner_name=None, created_name="上传人", created_open_id="ou_initial",
                          submitted_open_id="ou_submitter", submitted_name="提交人", submitted_at=None,
                          title="测试款", text="测试备注", supplier=None, media_sha256=[], created_avatar=None,
                          updated_open_id=None, created_at=None, updated_at=None, request_id=str(uuid4()))
    source = SimpleNamespace(source_key=row.source_key, source_record_uuid=draft_id, active=True,
                             buyer_label=row.created_name, source_revision=row.revision, requires_review=False)
    style = SimpleNamespace(buyer=row.created_name, brand_code=cfg.brand_code, style_no="TEST", owner="节点负责人")
    link = SimpleNamespace(source_key=row.source_key, permanent_style_id=identity, style_no=style.style_no)
    body = dict(draft_uuid=draft_id, user=actor, request_id=str(uuid4()), expected_revision=2,
                expected_owner_revision=0, expected_actor_open_id=actor["open_id"], owner_open_id=target.open_id)
    return SimpleNamespace(cfg=cfg, actor=actor, target=target, row=row, source=source, style=style, link=link, body=body, assignment=None)


def session(case, *, prior=None, styles=True, duplicate=False):
    db = MagicMock()
    db.get.return_value = case.assignment
    db.scalar.side_effect = [case.actor, prior, case.row, case.target, case.source]
    links = [case.link] * (2 if duplicate else 1)
    db.scalars.side_effect = [MagicMock(all=lambda: links), MagicMock(all=lambda: [case.style] if styles else [])]
    return db


def test_first_submission_uses_uploader_and_replay_preserves_owner(example, monkeypatch):
    row, db = example.row, MagicMock()
    db.get.return_value = None
    row.state = "draft"
    row.request_id = None
    row.media_sha256 = ["a" * 64]
    monkeypatch.setattr(buyer_submission, "get_asset", lambda *_: buyer_submission.BuyerAsset("image/png", 1, "test.png"))
    db.execute.return_value.scalar_one_or_none.side_effect = [row, None, None, row]
    body = dict(draft_uuid=row.draft_uuid, request_id="request", expected_revision=row.revision,
                open_id="ou_submitter", name="提交人")
    result = buyer_submission.submit_draft(db, **body)
    assert result["draft"]["owner"] == {"open_id": "ou_initial", "name": "上传人"}
    assert result["draft"]["submitted_by"] == {"open_id": "ou_submitter", "name": "提交人"}
    rows = [call.args[0] for call in db.add.call_args_list]
    assert [type(r) for r in rows] == [JbkBuyerSource, JbkBuyerMedia, JbkBuyerStyleLink]
    assert rows[0].buyer_label == "上传人"
    db.get.return_value = SimpleNamespace(owner_open_id="ou_target", owner_name="目标人", owner_revision=1)
    replay = buyer_submission.submit_draft(db, **body)
    assert replay["idempotent"] and replay["draft"]["owner"]["open_id"] == "ou_target"
    db.commit.assert_called_once()


def test_read_page_scopes_to_submitted_manual_sources_and_falls_back_to_uploader(example):
    db = MagicMock()
    db.scalar.side_effect = [1, example.actor]
    db.execute.return_value = [(example.row, None)]
    page = owners.list_submitted(db, user=example.actor, page=1, page_size=20, q="%_")
    assert page["can_assign"] and page["items"][0]["owner"]["open_id"] == "ou_initial"
    compiled = db.execute.call_args.args[0].compile(dialect=postgresql.dialect())
    assert "submitted" in compiled.params.values() and "manual:" in compiled.params.values()
    assert "ESCAPE" in str(compiled)


@pytest.mark.parametrize("actor,allowed", [("ou_editor1", True), ("ou_editor2", True), ("ou_other", False),
                                           ("dev_test:other", False)])
def test_only_two_verified_editors_may_act(example, actor, allowed):
    db = MagicMock()
    user = {"open_id": actor, "name": "主管", "is_admin": True}
    assert owners.can_assign(db, user) == allowed
    db.scalar.return_value = None
    assert not owners.can_assign(db, user)
    db.scalar.return_value = user
    example.cfg.jinbankuai_buyer_owner_editor_open_ids += ",ou_other"
    assert not owners.can_assign(db, user)
    example.cfg.jinbankuai_buyer_owner_editor_open_ids = actor
    example.cfg.jinbankuai_write_enabled = False
    assert not owners.can_assign(db, user)


@pytest.mark.parametrize("styles", [True, False])
def test_assignment_and_request_replay_keep_history(example, styles):
    if not styles:
        example.link.style_no = None
    db = session(example, styles=styles)
    result = owners.assign(db, **example.body)
    assert result["owner_revision"] == 1 and result["previous_owner"]["open_id"] == "ou_initial"
    assert result["owner"]["open_id"] == "ou_target"
    assert example.row.created_open_id == "ou_initial" and example.row.submitted_open_id == "ou_submitter"
    assert example.source.buyer_label == "目标人" and not example.source.requires_review
    assert example.style.buyer == ("目标人" if styles else "上传人") and example.style.owner == "节点负责人"
    assert example.row.revision == example.source.source_revision == 2
    db.commit.assert_called_once()
    log = db.add.call_args.args[0]
    assert isinstance(log, JbkOperationLog) and log.action == owners.ACTION and log.detail == result
    replay = session(example, prior=log)
    assert owners.assign(replay, **example.body) == result
    replay.commit.assert_not_called()
    body = {**example.body, "owner_open_id": "ou_different"}
    with pytest.raises(owners.AssignmentError, match="请求编号"):
        owners.assign(session(example, prior=log), **body)
    read = MagicMock()
    read.scalar.return_value = log
    assert owners.get_receipt(read, user=example.actor, request_id=result["request_id"]) == result
    with pytest.raises(owners.AssignmentError) as exc:
        owners.get_receipt(read, user={"open_id": "ou_editor2"}, request_id=result["request_id"])
    assert exc.value.status == 404


@pytest.mark.parametrize("failure", ["draft", "not_manual", "target", "actor", "same_owner", "revision",
                                     "owner_revision", "source", "duplicate", "conflict", "brand", "missing_style"])
def test_refuses_unsafe_reassignment(example, failure):
    if failure == "draft":
        example.row.state = "draft"
    elif failure == "not_manual":
        example.row.source_key = "automatic"
    elif failure == "target":
        example.target = None
    elif failure == "actor":
        example.body["expected_actor_open_id"] = "ou_editor2"
    elif failure == "same_owner":
        example.body["owner_open_id"] = "ou_initial"
    elif failure == "revision":
        example.row.revision += 1
    elif failure == "owner_revision":
        example.assignment = SimpleNamespace(owner_revision=1)
    elif failure == "source":
        example.source.active = False
    elif failure == "conflict":
        example.style.buyer = "其他买手"
    elif failure == "brand":
        example.style.brand_code = "different"
    db = session(example, styles=failure != "missing_style", duplicate=failure == "duplicate")
    with pytest.raises(owners.AssignmentError) as exc:
        owners.assign(db, **example.body)
    assert exc.value.status == {"actor": 403, "target": 422}.get(failure, 409)
    assert example.row.owner_open_id is None and example.source.buyer_label == "上传人"
    db.commit.assert_not_called()
    db.add.assert_not_called()


@pytest.mark.parametrize("invalid", [dict(owner_name="伪造"), dict(expected_owner_revision=False),
                                     dict(expected_revision=0), dict(owner_open_id=""), dict(request_id="bad")])
def test_strict_payload(example, invalid):
    payload = {key: value for key, value in example.body.items() if key not in {"draft_uuid", "user"}}
    assert Assignment.model_validate(payload).model_dump(mode="json") == payload
    with pytest.raises(ValidationError):
        Assignment.model_validate({**payload, **invalid})


def test_second_assignment_can_restore_uploader_without_changing_original_submission(example):
    first = session(example)
    owners.assign(first, **example.body)
    example.assignment = first.add.call_args_list[0].args[0]
    example.target = SimpleNamespace(open_id=example.row.created_open_id, name=example.row.created_name)
    second = session(example)
    result = owners.assign(second, **{**example.body, "request_id": str(uuid4()), "expected_owner_revision": 1,
                                    "owner_open_id": example.target.open_id})
    assert result["owner_revision"] == 2 and result["previous_owner"]["open_id"] == "ou_target"
    assert result["owner"]["open_id"] == example.row.created_open_id
    assert example.style.buyer == example.source.buyer_label == example.row.created_name
    assert example.row.submitted_open_id == "ou_submitter"
    second.add.assert_called_once()
    second.execute.return_value.scalar_one_or_none.return_value = example.row
    assert buyer_submission.get_submit_result(second, request_id=example.row.request_id)["owner_revision"] == 2


def test_existing_draft_page_exposes_separate_uploader_and_owner_and_keeps_supplier_join(example):
    db = MagicMock()
    changed = SimpleNamespace(owner_name="目标人", owner_open_id="ou_target", owner_revision=1)
    db.execute.return_value.scalar_one.return_value = 1
    db.execute.return_value.all.return_value = [(example.row, changed)]
    items, total = buyer_submission.list_drafts(db, open_id="ou_initial", mine_only=True, state="submitted")
    sql = str(db.execute.call_args.args[0].compile(dialect=postgresql.dialect()))
    assert "LEFT OUTER JOIN" in sql and "jbk_buyer_submission_owner" in sql
    assert total == 1 and items[0]["created_by"]["open_id"] == "ou_initial" and items[0]["owner"]["open_id"] == "ou_target"
    db.execute.return_value = [(example.row.source_key, SimpleNamespace(supplier_id="1", name="测试工厂", factory_code="A"))]
    assert buyer_submission.source_suppliers(db, [example.row.source_key])[example.row.source_key]["name"] == "测试工厂"
    assert "jbk_buyer_submission_owner" not in str(db.execute.call_args.args[0].compile(dialect=postgresql.dialect()))


def test_route_and_permissions_without_service_or_database(example):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from jinbankuai.api.routes import buyer_owners as routes

    app = FastAPI()
    app.include_router(routes.router, prefix="/test")
    db = session(example)
    app.dependency_overrides[routes.get_db] = lambda: db
    payload = {key: value for key, value in example.body.items() if key not in {"draft_uuid", "user"}}
    url = f"/test/buyer-owners/{example.row.draft_uuid}"
    with TestClient(app) as client:
        assert client.get("/test/buyer-owners").status_code == 401
        app.dependency_overrides[routes.require_business_session] = lambda: {"open_id": "ou_third", "name": "主管"}
        assert client.put(url, json=payload).status_code == 403
        db.rollback.assert_called_once()
        db.add.assert_not_called()
        app.dependency_overrides[routes.require_business_session] = lambda: example.actor
        assert client.put(url, json={**payload, "owner_name": "伪造"}).status_code == 422
        result = client.put(url, json=payload)
        assert result.status_code == 200 and result.json()["data"]["owner"]["open_id"] == "ou_target"
        db.scalar.side_effect = [db.add.call_args.args[0]]
        assert client.get(f"/test/buyer-owners/requests/{payload['request_id']}").json() == result.json()
