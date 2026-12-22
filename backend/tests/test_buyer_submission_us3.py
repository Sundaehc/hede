import hashlib
from io import BytesIO
from types import SimpleNamespace
from urllib.error import HTTPError

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import Integer, JSON, MetaData, create_engine, event, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from jinbankuai.api import oplog
from jinbankuai.api.routes import auth, jinbankuai as routes
from jinbankuai.integration import install
from jinbankuai.storage import buyer_submission as buyer, jinbankuai_repository as repository
from jinbankuai.storage.db import get_db
from jinbankuai.storage.models import (
    JbkBuyerMedia, JbkBuyerSource, JbkBuyerStyleLink, JbkBuyerSubmission,
    JbkBuyerSubmissionOwner, JbkBuyerSubmissionSupplier, SCHEMA,
)
from storage.us3_image_storage import UCloudUS3ImageStorage

SUBMISSIONS = "/jinbankuai/buyer-submissions"
ASSETS = "/jinbankuai/buyer-assets"


def _image(fmt="PNG", color="red"):
    output = BytesIO()
    Image.new("RGB", (900, 600), color).save(output, fmt)
    return output.getvalue()


class MemoryUS3:
    """Replace SDK and HTTP transport. Exercise the actual US3 adapter without credentials."""

    def __init__(self):
        self.objects = {}
        self.writes = 0
        self.reads = 0
        self.status = 200

    def head_file(self, bucket, key):
        if self.status != 200 or key not in self.objects:
            return None, SimpleNamespace(status_code=self.status if self.status != 200 else 404)
        mime, data = self.objects[key]
        return None, SimpleNamespace(status_code=200, content_type=mime, content_length=str(len(data)))

    def putstream(self, bucket, key, stream, mime_type):
        self.writes += 1
        self.objects[key] = (mime_type, stream.read())
        return None, SimpleNamespace(status_code=200)

    def private_download_url(self, bucket, key, *, expires, internal):
        assert internal and expires <= 60
        return f"https://example.invalid/{key}?Signature=private"

    def open(self, url, *, timeout):
        assert timeout == 5
        self.reads += 1
        key = url.removeprefix("https://example.invalid/").partition("?")[0]
        if self.status != 200 or key not in self.objects:
            raise HTTPError(url, self.status if self.status != 200 else 404, url, {}, None)
        response = BytesIO(self.objects[key][1])
        response.status = 200
        return response


@pytest.fixture
def api(monkeypatch, tmp_path):
    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False},
        execution_options={"schema_translate_map": {SCHEMA: None}},
    )
    @event.listens_for(engine, "connect")
    def register_btrim(connection, _):
        connection.create_function("btrim", 1, str.strip)

    # Only adapt DDL for in-memory SQLite. Keep production mappings unchanged.
    metadata = MetaData()
    for model in (JbkBuyerSubmission, JbkBuyerSubmissionOwner, JbkBuyerSubmissionSupplier, JbkBuyerSource, JbkBuyerStyleLink, JbkBuyerMedia):
        table = model.__table__.to_metadata(metadata)
        if "id" in table.c:
            table.c.id.type = Integer()
        if model is JbkBuyerSubmission:
            table.c.media_sha256.type = JSON()
    metadata.create_all(engine)

    def session():
        with Session(engine, expire_on_commit=False) as db:
            yield db

    us3 = MemoryUS3()
    storage = UCloudUS3ImageStorage.__new__(UCloudUS3ImageStorage)
    storage.bucket, storage.image_prefix = "images", "prefix"
    storage.timeout_seconds, storage.signed_url_expires = 5, 600
    storage._manager = storage._opener = us3
    app = FastAPI()
    install(app)
    app.state.us3_image_storage = storage
    app.state.user = {"id": 1, "username": "buyer", "permissions": ["jinbankuai.view"]}
    app.dependency_overrides[get_db] = session
    monkeypatch.setattr(buyer, "_ASSETS", tmp_path / "assets")
    monkeypatch.setattr(oplog, "_save", lambda *_: None)
    monkeypatch.setattr(auth, "_main_user", lambda request: request.app.state.user)
    monkeypatch.setattr(auth, "_identity", lambda *_: auth.IdentityMatch("ou_buyer", "hede"))
    monkeypatch.setattr(routes, "get_settings", lambda: SimpleNamespace(jinbankuai_write_enabled=True))
    with TestClient(app) as client:
        yield client, us3, engine
    engine.dispose()


def _upload(client, data, mime="image/png"):
    return client.post(f"{SUBMISSIONS}/media", files={"file": ("sample", data, mime)})


@pytest.mark.parametrize("fmt,mime", [("JPEG", "image/jpeg"), ("PNG", "image/png"), ("WEBP", "image/webp")])
def test_upload_deduplicates_and_reads_from_private_storage(api, fmt, mime):
    client, us3, _ = api
    data = _image(fmt)
    sha = hashlib.sha256(data).hexdigest()
    result = _upload(client, data, mime).json()["data"]
    assert result["sha256"] == sha and result["url"] == f"/api{ASSETS}/{sha}"
    assert _upload(client, data, mime).json()["data"] == result
    assert us3.writes == 1
    assert us3.objects == {f"prefix/jinbankuai/buyer_assets/by-schema/{SCHEMA}/{sha}": (mime, data)}
    original = client.get(f"{ASSETS}/{sha}")
    assert original.content == data and original.headers["content-type"] == mime
    assert original.headers["x-content-type-options"] == "nosniff"
    assert "private" in original.headers["cache-control"]
    preview = client.get(f"{ASSETS}/{sha}?thumbnail=true")
    assert preview.headers["content-type"] == "image/webp"
    assert Image.open(BytesIO(preview.content)).width == 256
    assert us3.reads == 2 and not buyer._ASSETS.exists()


def test_draft_copy_submit_retry_and_replace_picture(api):
    client, us3, engine = api
    first = _upload(client, _image()).json()["data"]
    second = _upload(client, _image("JPEG", "blue"), "image/jpeg").json()["data"]
    draft = client.post(SUBMISSIONS, json={"media_sha256": [first["sha256"]]}).json()["data"]
    url = f"{SUBMISSIONS}/{draft['draft_uuid']}"
    assert client.post(f"{url}/copy").json()["data"]["media"] == draft["media"]
    updated = client.patch(url, json={
        "expected_revision": 1, "media_sha256": [first["sha256"], second["sha256"]],
    }).json()["data"]
    payload = {"expected_revision": updated["revision"], "request_id": "test-submission"}
    submitted = client.post(f"{url}/submit", json=payload).json()["data"]
    assert submitted["state"] == "submitted"
    assert client.post(f"{url}/submit", json=payload).json()["data"]["idempotent"]
    third = _upload(client, _image("PNG", "green")).json()["data"]
    revised = client.patch(f"{url}/revise", json={
        "expected_revision": submitted["revision"], "media_sha256": [third["sha256"]],
    }).json()["data"]
    assert revised["media"][0]["url"] == third["url"]
    with Session(engine) as db:
        rows = db.scalars(select(JbkBuyerMedia).order_by(JbkBuyerMedia.id)).all()
        assert [row.is_current for row in rows] == [False, False, True]
        assert rows[1].mime_type == "image/jpeg" and rows[1].byte_size == second["byte_size"]
        assert rows[2].relative_path == f"jinbankuai/buyer_assets/by-schema/{SCHEMA}/{third['sha256']}"
        key = submitted["source_key"]
        assert repository._cover_map(db, [key])[key]["url"] == third["url"]
    assert us3.reads == 0 and not buyer._ASSETS.exists()


def test_isolated_objects_and_missing_photo_block_submission(api, monkeypatch):
    client, us3, engine = api
    sha = _upload(client, _image()).json()["data"]["sha256"]
    body = {"media_sha256": [sha]}
    draft = client.post(SUBMISSIONS, json=body).json()["data"]
    other_schema = "jinbankuai_test" if SCHEMA == "jinbankuai" else "jinbankuai"
    with monkeypatch.context() as patch:
        patch.setattr(buyer, "_media_schema", lambda: other_schema)
        assert client.get(f"{ASSETS}/{sha}").status_code == 404
        assert client.post(SUBMISSIONS, json=body).status_code == 400
    us3.objects.clear()
    result = client.post(f"{SUBMISSIONS}/{draft['draft_uuid']}/submit", json={
        "expected_revision": 1, "request_id": "missing-media",
    })
    assert result.status_code == 400
    with Session(engine) as db:
        assert db.scalar(select(JbkBuyerSource)) is None
        assert db.scalar(select(JbkBuyerSubmission)).state == "draft"


def test_failures_do_not_leak_or_write_local_files(api, monkeypatch):
    client, us3, _ = api
    data = _image()
    assert _upload(client, b"").status_code == 400
    assert _upload(client, b"bad").status_code == 415
    assert _upload(client, data, "image/jpeg").status_code == 415
    assert _upload(client, data, "image/gif").status_code == 415
    assert client.get(f"{ASSETS}/invalid").status_code == 400
    with monkeypatch.context() as patch:
        patch.setattr(buyer, "MAX_BYTES", 20)
        assert _upload(client, data).status_code == 413
    sha = hashlib.sha256(data).hexdigest()
    us3.status = 403
    assert _upload(client, data).status_code == 502
    result = client.get(f"{ASSETS}/{sha}")
    assert result.status_code == 502 and "Signature" not in result.text
    assert us3.writes == 0
    us3.status = 200
    monkeypatch.setattr(us3, "putstream", lambda *args, **kwargs: (None, SimpleNamespace(status_code=503)))
    assert _upload(client, data).status_code == 502
    client.app.state.us3_image_storage = None
    assert _upload(client, data).status_code == 503
    assert not buyer._ASSETS.exists()


def test_download_rejects_wrong_content_and_oversize(api, monkeypatch):
    client, us3, _ = api
    sha = _upload(client, _image()).json()["data"]["sha256"]
    key = next(iter(us3.objects))
    with monkeypatch.context() as patch:
        patch.setattr(buyer, "MAX_BYTES", 20)
        assert client.get(f"{ASSETS}/{sha}").status_code == 502
    us3.objects[key] = ("image/png", _image(color="blue"))
    assert client.get(f"{ASSETS}/{sha}").status_code == 502


def test_local_history_uses_existing_schema_and_access_checks(api, monkeypatch):
    client, us3, _ = api
    data = _image()
    sha = hashlib.sha256(data).hexdigest()
    buyer._ASSETS.mkdir()
    (buyer._ASSETS / f"{sha}.png").write_bytes(data)
    monkeypatch.setattr(buyer, "_referenced_media", lambda *_: False)
    assert client.get(f"{ASSETS}/{sha}").status_code == 404
    monkeypatch.setattr(buyer, "_referenced_media", lambda *_: True)
    assert client.get(f"{ASSETS}/{sha}").content == data
    us3.status = 503
    assert client.get(f"{ASSETS}/{sha}").content == data
    client.app.state.us3_image_storage = None
    assert client.get(f"{ASSETS}/{sha}?thumbnail=true").headers["content-type"] == "image/webp"
    assert us3.writes == 0


def test_scoped_history_still_submits_and_cloud_has_priority(api):
    client, us3, engine = api
    data = _image()
    sha = hashlib.sha256(data).hexdigest()
    local = buyer._ASSETS / "by-schema" / SCHEMA / f"{sha}.png"
    local.parent.mkdir(parents=True)
    local.write_bytes(data)
    draft = client.post(SUBMISSIONS, json={"media_sha256": [sha]}).json()["data"]
    submitted = client.post(f"{SUBMISSIONS}/{draft['draft_uuid']}/submit", json={
        "expected_revision": 1, "request_id": "local-history",
    })
    assert submitted.status_code == 200 and us3.writes == 0
    with Session(engine) as db:
        assert db.scalar(select(JbkBuyerMedia)).relative_path == f"assets/{sha}.png"
    assert _upload(client, data).status_code == 200
    local.write_bytes(b"old local copy")
    assert client.get(f"{ASSETS}/{sha}").content == data


def test_storage_outage_during_submission_can_be_retried(api):
    client, us3, engine = api
    sha = _upload(client, _image()).json()["data"]["sha256"]
    draft = client.post(SUBMISSIONS, json={"media_sha256": [sha]}).json()["data"]
    url = f"{SUBMISSIONS}/{draft['draft_uuid']}/submit"
    payload = {"expected_revision": 1, "request_id": "retry-submission"}
    us3.status = 503
    assert client.post(url, json=payload).status_code == 502
    with Session(engine) as db:
        assert db.scalar(select(JbkBuyerSource)) is None
        assert db.scalar(select(JbkBuyerSubmission)).state == "draft"
    us3.status = 200
    assert client.post(url, json=payload).json()["data"]["state"] == "submitted"
    assert us3.writes == 1


def test_authorization_and_read_only_switch_precede_us3(api, monkeypatch):
    client, us3, _ = api
    data = _image()
    url = f"{ASSETS}/{'a' * 64}"
    monkeypatch.setattr(routes, "get_settings", lambda: SimpleNamespace(jinbankuai_write_enabled=False))
    assert _upload(client, data).status_code == 403
    client.app.state.user["permissions"] = []
    monkeypatch.setattr(routes, "get_settings", lambda: SimpleNamespace(jinbankuai_write_enabled=True))
    assert _upload(client, data).status_code == 403
    client.app.state.user["page_access"] = {
        f"/jinbankuai/{page}": "deny" for page in ("buyer-submissions", "picking", "materials")
    }
    assert client.get(url).status_code == 403
    client.app.state.user = None
    assert client.get(url).status_code == 401
    assert _upload(client, data).status_code == 401
    assert us3.reads == us3.writes == 0
