import json
import os
from io import BytesIO
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from jinbankuai.api import oplog
from jinbankuai.api.routes import auth
from jinbankuai.config import get_settings
from jinbankuai.integration import install
from jinbankuai.storage import archive, db, jinbankuai_repository as repo, style_images
from jinbankuai.storage.models import JbkStyle, SCHEMA
from storage.us3_image_storage import UCloudUS3ImageStorage, US3ImageStorageError

ROOT = "catalog/cbanner_womens/"
IMAGE = "/jinbankuai/styles/R100/image"
GOODS = "/jinbankuai/stocking-requests/goods-image"


def write_manifest(path, keys, directory=None):
    payload = {"objects": {key: {} for key in keys}}
    if directory is not None:
        payload["brand_directories"] = {"cbanner_womens": directory}
    path.write_text(json.dumps(payload), encoding="utf-8")


@pytest.fixture
def storage(tmp_path):
    path = tmp_path / "manifest.json"
    write_manifest(path, [
        ROOT + "old/r10001.JPG", ROOT + "R10002.jpg", ROOT + "R100999.png",
        ROOT + "R100RED.webp", ROOT + "R200.jpg", ROOT + "R300.jpg", ROOT + "PENDING-01.jpg",
        ROOT + "R40001.jpg", ROOT + "R40002.jpg", ROOT + "R500.jpg", ROOT + "R60001.jpg",
        ROOT + "../R700.jpg", ROOT + "R800.svg", "catalog/cbanner_mens/R900.jpg",
        "cbanner_womens/R901.jpg", "catalog/cbanner_womens_alt/R902.jpg",
    ])
    client = UCloudUS3ImageStorage(
        public_key="test", private_key="test", bucket="images", endpoint="images.cn-sh2.ufileos.com",
        image_prefix="/catalog/", manifest_path=path,
    )
    data = BytesIO()
    Image.new("RGB", (900, 600), "navy").save(data, "JPEG")
    client.download_bytes = Mock(return_value=data.getvalue())
    return client


def test_manifest_scope_cache_and_reload(storage):
    index = storage.synced_image_index("cbanner_womens")
    assert storage.synced_image_index("cbanner_womens") is index
    assert not style_images.images_for(storage, ["R700", "R800", "R900", "R901", "R902"], {})
    assert style_images.key_for_goods_no(storage, "R10001") == ROOT + "old/r10001.JPG"
    assert style_images.key_for_goods_no(storage, "R100") is None
    path = storage.manifest_path
    mtime = path.stat().st_mtime_ns
    key = "catalog/new brand/R10003.png"
    write_manifest(path, [key], "new brand")
    os.utime(path, ns=(mtime, mtime + 2_000_000_000))
    assert storage.synced_image_index("cbanner_womens") == (("R10003", key),)
    path.write_bytes(b"\xff")
    assert storage.synced_image_index("cbanner_womens") == ()
    path.unlink()
    assert storage.synced_image_index("cbanner_womens") == ()
    storage.download_bytes.assert_not_called()


@pytest.fixture
def sessions(monkeypatch, storage):
    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False},
        execution_options={"schema_translate_map": {SCHEMA: None}},
    )
    JbkStyle.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    brand = get_settings().brand_code
    with factory.begin() as session:
        for i, no in enumerate(["R100", "R200", "R300", "R400", "R40001", "PENDING-01", "R600"], start=1):
            session.add(JbkStyle(id=i, style_no=no, brand_code="other" if no == "R300" else brand))
    monkeypatch.setattr(db, "get_session_factory", lambda: factory)
    monkeypatch.setattr(repo, "_catalog_extra_colors", lambda *_: {"R100": {"red"}})
    yield factory
    engine.dispose()


def test_order_pending_missing_and_ambiguous_style(sessions, storage, monkeypatch):
    stock = Mock(return_value={"R100": "https://example.invalid/a.jpg", "R900": "https://example.invalid/b.jpg"})
    buyer = Mock(return_value={"R100": "/buyer/a", "PENDING-01": "/buyer/pending", "R901": "/buyer/only"})
    monkeypatch.setattr(repo, "_stock_style_images", stock)
    monkeypatch.setattr(repo, "_buyer_style_images", buyer)
    with sessions(info={"us3_image_storage": storage}) as session:
        choices = repo.style_image_choices(session, ["R100", "R100", "R200", "R400", "PENDING-01", "R900", "R901"])
        url = "/api" + IMAGE + "?color=01"
        assert choices["R100"] == {
            "url": url, "thumbnail_url": url + "&thumbnail=true",
            "fallback_urls": ["https://example.invalid/a.jpg", "/buyer/a"],
        }
        assert choices["R200"]["url"].endswith("/R200/image?exact_style=true")
        assert choices["R400"]["url"].endswith("?color=02")
        assert choices["PENDING-01"]["url"] == "/buyer/pending"
        assert choices["R900"]["url"] == "https://example.invalid/b.jpg"
        assert choices["R901"]["thumbnail_url"] == "/buyer/only?thumbnail=true"
        assert stock.call_args.args[1] == ["R100", "R200", "R400", "R900", "R901"]
        session.info["us3_image_storage"] = None
        assert repo.style_image_choices(session, ["R100"])["R100"]["url"] == "https://example.invalid/a.jpg"
    storage.download_bytes.assert_not_called()


def test_archive_requires_synced_style_not_unrelated_or_pending(sessions, storage):
    with sessions(info={"us3_image_storage": storage}) as session:
        result = archive.scan_gaps(session)
        assert {item["style_no"] for item in result["items"] if "image" in item["missing"]} == {"R300", "PENDING-01"}
    storage.download_bytes.assert_not_called()


@pytest.fixture
def api(sessions, storage, monkeypatch):
    app = FastAPI()
    install(app)
    app.state.us3_image_storage = storage
    app.state.user = {"id": 1, "username": "test", "permissions": ["jinbankuai.view"]}
    monkeypatch.setattr(auth, "_main_user", lambda request: request.app.state.user)
    monkeypatch.setattr(auth, "_identity", lambda *_: auth.IdentityMatch("test", "hede"))
    monkeypatch.setattr(oplog, "_save", lambda *_: None)
    with TestClient(app) as client:
        yield client


def test_cloud_route_exact_color_private_and_thumbnail(api, storage):
    original = api.get(IMAGE, params={"color": "01"})
    assert original.content == storage.download_bytes.return_value
    assert original.headers["content-type"] == "image/jpeg"
    assert original.headers["x-content-type-options"] == "nosniff"
    assert "private" in original.headers["cache-control"]
    storage.download_bytes.assert_called_once_with(
        ROOT + "old/r10001.JPG", max_bytes=style_images.MAX_PRODUCT_IMAGE_BYTES, timeout_seconds=5,
    )
    preview = api.get(IMAGE + "?thumbnail=true&color=red")
    assert storage.download_bytes.call_args.args == (ROOT + "R100RED.webp",)
    assert preview.headers["content-type"] == "image/webp"
    assert Image.open(BytesIO(preview.content)).width == 256
    assert api.get(IMAGE + "?color=999").status_code == 404
    assert api.get(IMAGE + "?color=03&exact_style=false").status_code == 404
    for no in ["R300", "R500", "PENDING-01"]:
        assert api.get(IMAGE.replace("R100", no)).status_code == 404
    assert api.get(IMAGE.replace("R100", "R400") + "?color=01").status_code == 404
    assert storage.download_bytes.call_count == 2


def test_unavailable_cloud_never_exposes_signature(api, storage):
    storage.download_bytes.return_value = None
    assert api.get(IMAGE).status_code == 404
    storage.download_bytes.return_value = b"invalid"
    assert api.get(IMAGE).status_code == 502
    storage.download_bytes.side_effect = US3ImageStorageError("Signature=private")
    result = api.get(IMAGE)
    assert result.status_code == 502 and "Signature" not in result.text
    api.app.state.us3_image_storage = None
    assert api.get(IMAGE).status_code == 404


def test_permissions_apply_to_image_only(api, storage, monkeypatch):
    monkeypatch.setattr(auth, "_viewer", lambda _, page: page == "pricing")
    assert api.get(IMAGE).status_code == 200
    assert api.get("/jinbankuai/styles/R100").status_code == 403
    assert api.get("/jinbankuai/buyer-assets/" + "a" * 64).status_code == 403
    assert api.get(GOODS + "?goods_no=R10001").status_code == 403
    api.app.state.user = None
    assert api.get(IMAGE).status_code == 401
    assert storage.download_bytes.call_count == 1


def test_goods_color_never_uses_another_size_or_style(api, storage, monkeypatch):
    assert api.get(GOODS + "?goods_no=R100").status_code == 404
    assert api.get(GOODS + "?goods_no=R10004").status_code == 404
    assert api.get(GOODS + "?goods_no=R10001").status_code == 200
    assert storage.download_bytes.call_args.args == (ROOT + "old/r10001.JPG",)
    fallback = Mock(return_value="https://example.invalid/04.jpg")
    monkeypatch.setattr(repo, "stock_goods_image", fallback)
    response = api.get(GOODS + "-fallback?goods_no=r10004")
    assert response.json()["data"]["url"] == fallback.return_value
    assert fallback.call_args.args[1] == "R10004"
    assert api.get(GOODS + "-fallback?goods_no=../R100").status_code == 422
