from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routes.images import get_image_matcher, image_url_for, router as images_router
from domain.sources import CBANNER_HEJIN_BRAND, LEE_COOPER_BRAND
from storage.us3_image_storage import us3_object_key


def test_concurrent_imports_share_one_brand_scan(monkeypatch, tmp_path):
    started, release = Event(), Event()
    app = FastAPI()
    app.state.settings = SimpleNamespace(image_roots={"cbanner": tmp_path})
    app.state.image_matchers = {}
    request = SimpleNamespace(app=app)

    def scan(_root):
        started.set()
        assert release.wait(3)
        return object()

    constructor = Mock(side_effect=scan)
    monkeypatch.setattr("api.routes.images.ImageMatcher", constructor)
    with ThreadPoolExecutor(max_workers=2) as workers:
        first = workers.submit(get_image_matcher, request, "cbanner_mens")
        try:
            assert started.wait(2)
            second = workers.submit(get_image_matcher, request, "cbanner_mens")
        finally:
            release.set()
        assert first.result() is second.result() is app.state.image_matchers["cbanner_mens"]
    constructor.assert_called_once_with(tmp_path)


def test_serve_image_resolves_product_archive_brand(tmp_path):
    image_path = tmp_path / "C5562217D80.jpg"
    image_path.write_bytes(b"test-image")

    app = FastAPI()
    app.state.settings = SimpleNamespace(image_roots={"cbanner": tmp_path})
    app.include_router(images_router)
    client = TestClient(app)

    response = client.get("/images/serve/cbanner_mens/C5562217D80.jpg")

    assert response.status_code == 200
    assert response.content == b"test-image"


def test_hejin_product_image_lookup_and_serving_use_cbanner_root(tmp_path):
    images = tmp_path / "hejin"
    images.mkdir()
    image_path = images / "QJ-A171109D09.jpg"
    image_path.write_bytes(b"hejin-image")

    app = FastAPI()
    app.state.settings = SimpleNamespace(image_roots={"cbanner": tmp_path})
    app.state.image_matchers = {}
    app.include_router(images_router)
    client = TestClient(app)

    lookup = client.post(
        "/images/lookup",
        json={"brand": CBANNER_HEJIN_BRAND, "original_sku": image_path.stem},
    )
    assert lookup.status_code == 200
    assert lookup.json()["image_path"] == str(image_path)
    assert lookup.json()["matched_by"] == "original_sku"

    url = image_url_for(CBANNER_HEJIN_BRAND, lookup.json()["image_path"], app.state.settings)
    assert url == f"/images/serve/cbanner_hejin/hejin/{image_path.name}"
    for path in (url, f"/images/serve/{CBANNER_HEJIN_BRAND}/hejin/{image_path.name}"):
        served = client.get(path)
        assert served.status_code == 200
        assert served.content == b"hejin-image"


def test_hejin_image_urls_use_the_same_us3_key(tmp_path):
    filename = "QJ-A171118D09.jpg"

    class FakeUS3Storage:
        def object_key(self, brand, relative_path):
            return us3_object_key(brand=brand, relative_path=relative_path)

        def has_synced_object(self, object_key):
            return object_key == f"cbanner_hejin/{filename}"

        def private_download_url(self, object_key):
            return f"https://private.example/{object_key}"

    app = FastAPI()
    app.state.settings = SimpleNamespace(image_roots={"cbanner": tmp_path})
    app.state.us3_image_storage = FakeUS3Storage()
    app.include_router(images_router)
    client = TestClient(app)

    for brand in ("cbanner_hejin", CBANNER_HEJIN_BRAND):
        response = client.get(f"/images/serve/{brand}/{filename}", follow_redirects=False)
        assert response.status_code == 307
        assert response.headers["location"] == f"https://private.example/cbanner_hejin/{filename}"


def test_lee_cooper_image_urls_use_the_same_us3_key_and_local_fallback(tmp_path):
    filename = "LCQBCA7271002K02Z.jpg"
    image_path = tmp_path / filename
    image_path.write_bytes(b"lee-cooper-image")

    class FakeUS3Storage:
        def object_key(self, brand, relative_path):
            assert brand == LEE_COOPER_BRAND
            return us3_object_key(brand=brand, directory="lee cooper", relative_path=relative_path)

        def has_synced_object(self, object_key):
            return object_key == f"lee cooper/{filename}"

        def private_download_url(self, object_key):
            return f"https://private.example/{object_key}"

    app = FastAPI()
    app.state.settings = SimpleNamespace(image_roots={"lee_cooper": tmp_path})
    app.include_router(images_router)
    url = image_url_for(LEE_COOPER_BRAND, str(image_path), app.state.settings)
    assert url == f"/images/serve/lee_cooper/{filename}"

    with TestClient(app, follow_redirects=False) as client:
        paths = (url, f"/images/serve/{LEE_COOPER_BRAND}/{filename}")
        for path in paths:
            response = client.get(path)
            assert response.status_code == 200
            assert response.content == b"lee-cooper-image"

        app.state.us3_image_storage = FakeUS3Storage()
        for path in paths:
            response = client.get(path)
            assert response.status_code == 307
            assert response.headers["location"] == f"https://private.example/lee%20cooper/{filename}"


def test_serve_image_redirects_to_private_us3_url_when_synced(tmp_path):
    image_path = tmp_path / "C5562217D80.jpg"
    image_path.write_bytes(b"test-image")

    class FakeUS3Storage:
        def object_key(self, brand, relative_path):
            return f"{brand}/{relative_path}"

        def has_synced_object(self, object_key):
            return object_key == "cbanner_mens/C5562217D80.jpg"

        def private_download_url(self, object_key):
            return f"https://private.example/{object_key}?signature=test"

    app = FastAPI()
    app.state.settings = SimpleNamespace(image_roots={"cbanner": tmp_path})
    app.state.us3_image_storage = FakeUS3Storage()
    app.include_router(images_router)
    client = TestClient(app)

    response = client.get(
        "/images/serve/cbanner_mens/C5562217D80.jpg",
        follow_redirects=False,
    )

    assert response.status_code == 307
    assert response.headers["location"] == (
        "https://private.example/cbanner_mens/C5562217D80.jpg?signature=test"
    )


def test_image_lookup_prefers_original_sku(test_app_client: TestClient):
    response = test_app_client.post(
        "/images/lookup",
        json={"brand": "cbanner_mens", "original_sku": "ABC123", "sku": "FALLBACK123"},
    )

    assert response.status_code == 200
    assert response.json()["found"] is True
    assert response.json()["matched_by"] == "original_sku"
    assert response.json()["image_path"].endswith("ABC123.jpg")


def test_image_lookup_falls_back_to_sku(test_app_client: TestClient):
    response = test_app_client.post(
        "/images/lookup",
        json={"brand": "cbanner_mens", "original_sku": "MISSING", "sku": "FALLBACK123"},
    )

    assert response.status_code == 200
    assert response.json()["found"] is True
    assert response.json()["matched_by"] == "sku"
    assert response.json()["image_path"].endswith("FALLBACK123.jpg")


def test_image_lookup_returns_none_when_no_match(test_app_client: TestClient):
    response = test_app_client.post(
        "/images/lookup",
        json={"brand": "cbanner_mens", "original_sku": "MISSING", "sku": "ALSO_MISSING"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "found": False,
        "image_path": None,
        "matched_by": "none",
        "message": "Image not found",
    }


def test_image_lookup_returns_none_when_matcher_raises(tmp_path):
    class BrokenMatcher:
        def find_with_refresh(self, sku):
            raise OSError("network share unavailable")

    app = FastAPI()
    app.state.settings = SimpleNamespace(image_roots={"cbanner": tmp_path})
    app.state.image_matchers = {"cbanner_mens": BrokenMatcher()}
    app.include_router(images_router)
    client = TestClient(app)

    response = client.post(
        "/images/lookup",
        json={"brand": "cbanner_mens", "original_sku": "MISSING", "sku": "ALSO_MISSING"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "found": False,
        "image_path": None,
        "matched_by": "none",
        "message": "Image not found",
    }


def test_image_lookup_rejects_missing_lookup_values(test_app_client: TestClient):
    response = test_app_client.post(
        "/images/lookup",
        json={"brand": "cbanner_mens", "original_sku": "   ", "sku": None},
    )

    assert response.status_code == 422



def test_image_lookup_request_forbids_extra_top_level_fields(test_app_client: TestClient):
    response = test_app_client.post(
        "/images/lookup",
        json={
            "brand": "cbanner_mens",
            "original_sku": "ABC123",
            "unexpected": "nope",
        },
    )

    assert response.status_code == 422



def test_create_app_is_import_safe_without_database_url():
    from api.app import create_app
    from config import Settings

    class RepositoryStub:
        def create_tables(self):
            pass

    settings = Settings(
        database_url=None,
        frontend_origin="http://localhost:3001",
        excel_root="unused",
        cbanner_image_root="unused",
        yandou_image_root="unused",
        eblan_image_root="unused",
    )

    app = create_app(
        settings=settings,
        repository=object(),
        inventory_repository=object(),
        auth_repository=RepositoryStub(),
        operation_log_repository=RepositoryStub(),
        image_matchers={
            "cbanner_mens": object(),
            "cbanner_womens": object(),
            "yandou": object(),
            "eblan": object(),
        },
    )

    assert app.state.settings is settings
    assert app.state.repository is not None
    assert app.state.inventory_repository is not None
    assert app.state.image_matchers["cbanner_mens"] is not None
