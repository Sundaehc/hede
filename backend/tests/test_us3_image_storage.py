from __future__ import annotations

import json
from threading import Lock
from types import SimpleNamespace

import pytest

from domain.sources import CBANNER_HEJIN_BRAND, IMAGE_BRAND_KEYS, LEE_COOPER_BRAND
from storage.product_image_sync import run_product_image_us3_sync
from storage.us3_image_storage import (
    UCloudUS3ImageStorage, parse_us3_endpoint, synced_us3_object_key, us3_object_key,
)


def test_parse_us3_endpoint_extracts_bucket_host_suffix():
    endpoint = parse_us3_endpoint(
        "https://hede-img.cn-sh2.ufileos.com",
        "hede-img",
    )

    assert endpoint.suffix == ".cn-sh2.ufileos.com"
    assert endpoint.use_https is True


def test_us3_object_key_uses_brand_directory_and_rejects_traversal():
    assert us3_object_key(
        brand="cbanner_womens",
        relative_path="spring/QC153883D54.jpg",
    ) == "cbanner_womens/spring/QC153883D54.jpg"

    with pytest.raises(ValueError):
        us3_object_key(brand="cbanner_womens", relative_path="../secret.jpg")


@pytest.mark.parametrize("brand,directory,brand_name", [
    ("cbanner_womens", "cbanner_womens", None),
    (CBANNER_HEJIN_BRAND, "cbanner_hejin", None),
    (LEE_COOPER_BRAND, "lee cooper", "Lee Cooper"),
    ("supplier_brand_new", "新品牌 spring", "新品牌 Spring"),
])
def test_product_image_sync_uploads_only_new_or_changed_files(tmp_path, brand, directory, brand_name):
    image_root = tmp_path / "images"
    image_root.mkdir()
    source_path = image_root / "QC153883D54.jpg"
    source_path.write_bytes(b"first")
    manifest_path = tmp_path / "manifest.json"
    old_key = f"products/{brand}/{source_path.name}"
    new_key = f"products/{directory}/{source_path.name}"
    if old_key != new_key:
        stat = source_path.stat()
        manifest_path.write_text(json.dumps({"objects": {old_key: {
            "source_path": str(source_path), "size": stat.st_size, "mtime_ns": stat.st_mtime_ns,
        }}}), encoding="utf-8")

    class RepositoryStub:
        def product_archive_brands(self):
            return [brand]

        def list_product_image_sources(self, brands):
            assert brands == [brand]
            return [{"brand": brand, "image_path": str(source_path)}]

        def get_product_archive_brand_name(self, requested_brand):
            assert requested_brand == brand and brand_name is not None
            return brand_name

    class StorageStub:
        image_prefix = "products"

        def __init__(self):
            self.uploaded = []

        def object_key(self, brand, relative_path):
            return us3_object_key(brand=brand, relative_path=relative_path, prefix=self.image_prefix)

        def has_synced_object(self, object_key):
            if not manifest_path.exists():
                return False
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            return object_key in manifest["objects"]

        def upload_file(self, path, object_key):
            self.uploaded.append((path, object_key))

    settings = SimpleNamespace(
        image_roots={IMAGE_BRAND_KEYS.get(brand, brand): image_root},
        ucloud_us3_sync_workers=2,
    )
    repository = RepositoryStub()
    storage = StorageStub()

    assert synced_us3_object_key(storage, brand, new_key) == (old_key if old_key != new_key else None)
    first = run_product_image_us3_sync(
        settings=settings,
        repository=repository,
        manifest_path=manifest_path,
        storage=storage,
    )
    assert synced_us3_object_key(storage, brand, new_key) == new_key
    second = run_product_image_us3_sync(
        settings=settings,
        repository=repository,
        manifest_path=manifest_path,
        storage=storage,
    )
    source_path.write_bytes(b"changed-size")
    third = run_product_image_us3_sync(
        settings=settings,
        repository=repository,
        manifest_path=manifest_path,
        storage=storage,
    )

    assert first["uploaded"] == 1
    assert second["uploaded"] == 0
    assert second["skipped_unchanged"] == 1
    assert third["uploaded"] == 1
    assert [item[1] for item in storage.uploaded] == [new_key, new_key]
    if brand_name is not None:
        reader = UCloudUS3ImageStorage.__new__(UCloudUS3ImageStorage)
        reader.image_prefix = storage.image_prefix
        reader.manifest_path = manifest_path
        reader._manifest_lock = Lock()
        reader._manifest_mtime_ns = None
        assert reader.object_key(brand, source_path.name) == new_key
