"""Integrated demand workflow with in-memory SQL and Hede actors, no external database."""
from datetime import date, datetime, timezone
from io import BytesIO
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
import sqlalchemy as sa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.sqlite import DATETIME
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from jinbankuai.api import oplog
from jinbankuai.api.routes import auth
from jinbankuai.config import Settings
from jinbankuai.integration import install
from jinbankuai.storage import purchase_actions, purchase_demands as demands, purchase_details
from jinbankuai.storage.db import get_db
from jinbankuai.storage.models import SCHEMA

BASE = "/jinbankuai/purchase-requests"
STOCK = "/jinbankuai/stocking-requests"
WHEN = datetime(2026, 12, 12, 9, 10, 11, 123456, tzinfo=timezone.utc)


class UTCDateTime(DATETIME):
    def result_processor(self, dialect, coltype):
        parse = super().result_processor(dialect, coltype)
        return lambda raw: parse(raw).replace(tzinfo=timezone.utc) if raw is not None else None


class MemorySession(Session):
    def scalar(self, statement, *args, **kwargs):
        if getattr(statement.selected_columns[0], "name", "") == "clock_timestamp":
            return datetime.now(timezone.utc)
        return super().scalar(statement, *args, **kwargs)


@pytest.fixture
def workflow(monkeypatch):
    engine = sa.create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False},
                              execution_options={"schema_translate_map": {SCHEMA: None}})
    engine.dialect.colspecs = {**engine.dialect.colspecs, sa.DateTime: UTCDateTime}
    @sa.event.listens_for(engine, "connect")
    def register_octet_length(connection, _):
        connection.create_function("octet_length", 1, len)

    metadata = sa.MetaData()
    for model in (demands.STOCK, demands.LEGACY, demands.ACTION, demands.MANUAL, demands.STEP, demands.FILE):
        table = model.to_metadata(metadata)
        for column in table.c:
            if isinstance(column.type, JSONB):
                column.type = sa.JSON()
    metadata.create_all(engine)
    source = uuid4()
    with engine.begin() as conn:
        conn.execute(demands.STOCK.insert(), [
            dict(request_id=source, line_no=n, applicant_open_id="ou_sales", applicant_name="运营",
                 submitted_at=WHEN, channel="京东", category="活动", description="同一货号分两批到货",
                 goods_no="A10001", quantity=n * 3, expected_arrival_date=date(2027, 1, n))
            for n in (1, 2)
        ])

    def session():
        with MemorySession(engine) as db:
            yield db

    app = FastAPI()
    install(app)
    app.dependency_overrides[get_db] = session
    actor = SimpleNamespace(role="review")
    monkeypatch.setattr(auth, "_main_user", lambda request: {
        "id": 8, "username": actor.role, "role_code": "operation_user", "permissions": [],
        "page_access": {BASE: "allow", BASE + ":" + actor.role: "allow"},
    })
    monkeypatch.setattr(auth, "_identity", lambda *args: auth.IdentityMatch("ou_" + actor.role, "hede"))
    monkeypatch.setattr(auth, "get_settings", lambda: Settings(jinbankuai_write_enabled=True))
    monkeypatch.setattr(oplog, "_save", lambda *_: None)
    monkeypatch.setattr(purchase_actions, "get_settings", lambda: Settings(jinbankuai_purchase_create_on_upload=True))
    monkeypatch.setattr(purchase_actions, "lock_ids", lambda *_: None)
    monkeypatch.setattr(purchase_details, "archive_styles", lambda db, codes: {k: "A100" for k in codes})
    with TestClient(app) as client:
        yield client, actor, str(source), engine
    engine.dispose()


def test_whole_request_to_line_confirmation_and_replay(workflow):
    client, actor, source, _ = workflow
    params = {"applicant_open_id": "ou_sales", "submitted_at": WHEN.isoformat()}
    pending = client.get(BASE + "/pending?scope=request").json()["data"]
    assert pending["total"] == 1 and pending["items"][0]["can_review"]
    assert [r["quantity"] for r in pending["items"][0]["lines"]] == [3, 6]
    actor.role = "other"
    assert client.get(BASE + "/pending?scope=request").json()["data"]["total"] == 0
    assert client.get(STOCK).json()["data"]["total"] == 0
    actor.role = "review"
    targets = [dict(line_no=n, expected_revision=1, size_breakdown=[{"size": "36", "quantity": n * 3}])
               for n in (1, 2)]
    body = dict(request_id=str(uuid4()), source_request_id=source, action="submit", expected_revision=1,
                scope="request", expected_reviewer_open_id="ou_review", review_note="核对配码", targets=targets)
    submit = BASE + "/submissions"
    assert client.post(submit, json={**body, "targets": targets[:1]}).status_code == 409
    targets[1]["size_breakdown"][0]["quantity"] = 5
    assert client.post(submit, json=body).status_code == 422
    targets[1]["size_breakdown"][0]["quantity"] = 6
    first = client.post(submit, json=body)
    assert first.status_code == 200, first.text
    result = first.json()["data"]
    assert [item["status"] for item in result["items"]] == ["confirming", "confirming"]
    assert result["line_details"][1]["size_breakdown"] == [{"size": "36", "quantity": 6, "ratio": 1}]
    assert client.get(BASE + "/pending?scope=request").json()["data"]["total"] == 0
    actor.role = "confirm"
    assert client.get(BASE + "/confirmations").json()["data"]["total"] == 2
    assert client.get(BASE + "/requests/" + body["request_id"]).status_code == 403
    decision = dict(request_id=str(uuid4()), source_request_id=source, action="submit", line_no=2,
                    expected_revision=2, expected_reviewer_open_id="ou_confirm", review_note="",
                    approved_quantity=5, approved_arrival_date="2027-01-03")
    endpoint = BASE + "/confirmations"
    assert client.post(endpoint, json={**decision, "approved_quantity": 7}).status_code == 422
    response = client.post(endpoint, json=decision)
    assert response.status_code == 200, response.text
    assert client.post(endpoint, json=decision).json() == response.json()
    orders = client.get(BASE + "/orders").json()["data"]
    assert orders["total"] == 1 and orders["items"][0]["line_no"] == 2
    assert orders["items"][0]["approved_quantity"] == 5 and orders["items"][0]["quantity"] == 6
    assert orders["items"][0]["demand_no"].startswith("XQ-")
    actor.role = "review"
    assert client.post(submit, json=body).json() == first.json()
    actor.role = "sales"
    progress = client.get(STOCK + "/progress", params=params).json()["data"]
    assert progress["status"] == "partial"
    assert [e["stage"] for e in progress["events"]] == ["submission", "confirmation"]
    assert progress["events"][0]["line_nos"] == [1, 2]


def test_legacy_partial_decision_is_read_only_and_never_issues_a_demand(workflow):
    client, _, source, engine = workflow
    with engine.begin() as conn:
        conn.execute(demands.LEGACY.insert().values(
            request_id=UUID(source), line_no=1, decision="approved", reviewed_by=5, reviewer_name="原审核人",
            remark="历史记录", reviewed_at=WHEN,
        ))
    pending = client.get(BASE + "/pending?scope=request").json()["data"]["items"][0]
    assert pending["review_locked"] and not pending["can_review"]
    assert client.get(BASE + "/orders").json()["data"]["total"] == 0
    reviewed = client.get(BASE + "/reviews").json()["data"]["items"][0]
    assert reviewed["legacy_decision"] and reviewed["reviewer_name"] == "原审核人"
    assert client.post(BASE + f"/{source}/2/decision", json={"decision": "approved"}).status_code == 410


def test_excel_direct_confirmation_and_original_workbook_are_idempotent(workflow):
    client, actor, _, engine = workflow
    actor.role = "create"
    template = client.get(BASE + "/template")
    book = load_workbook(BytesIO(template.content))
    book.active.append(["A10001", 6, "2027-01-08", "天猫", "活动", "分码", 0, 4, 2])
    buffer = BytesIO()
    book.save(buffer)
    book.close()
    files = {"files": ("demand.xlsx", buffer.getvalue())}
    fields = {"request_id": str(uuid4()), "expected_applicant_open_id": "ou_create"}
    response = client.post(BASE, files=files, data=fields)
    assert response.status_code == 200, response.text
    result = response.json()["data"]
    assert result["next_stage"] == "confirming" and result["line_count"] == 1
    assert [s["ratio"] for s in result["line_details"][0]["size_breakdown"]] == [0, 2, 1]
    assert client.post(BASE, files=files, data=fields).json() == response.json()
    with engine.connect() as conn:
        assert conn.execute(sa.select(demands.FILE.c.content)).scalar_one() == buffer.getvalue()
    actor.role = "confirm"
    row = client.get(BASE + "/confirmations").json()["data"]["items"][0]
    assert row["direct_to_confirmation"] and row["can_confirm"]
    assert row["request_id"] == fields["request_id"]


def test_materials_request_lookup_keeps_hede_actor(workflow, monkeypatch):
    from jinbankuai.storage import materials_collection

    client, actor, _, _ = workflow
    seen = []

    def result(db, key, *, actor_id):
        seen.append(actor_id)
        return dict(request_id=key, state="unknown", result=None, message="测试")

    monkeypatch.setattr(materials_collection, "request_result", result)
    response = client.get("/jinbankuai/materials-collection/requests/" + str(uuid4()))
    assert response.status_code == 200, response.text
    assert seen == ["ou_" + actor.role]


def test_only_positive_inventory_counts_as_listing_evidence():
    from jinbankuai.storage.available_stock import _is_positive_available_qty

    assert _is_positive_available_qty(1)
    assert not any(_is_positive_available_qty(value) for value in (None, 0, -1))
