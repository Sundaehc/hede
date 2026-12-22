from pathlib import Path
from types import SimpleNamespace

from api.routes.images import image_storage_path_for, image_url_for
from config import DEFAULT_NI_IMAGE_ROOT


def test_image_url_accepts_a_historical_unc_alias_for_the_same_root_folder():
    settings = SimpleNamespace(
        image_roots={
            "smiley": Path(r"\\192.168.10.229\图片\产品45主图随时更新\45主图\笑脸45度图"),
        }
    )

    image_url = image_url_for(
        "smiley",
        r"\\Hede\图片\产品45主图随时更新\45主图\笑脸45度图\S100.jpg",
        settings,
    )

    assert image_url == "/images/serve/smiley/S100.jpg"


def test_image_url_for_ni_uses_the_ni_image_root():
    settings = SimpleNamespace(
        image_roots={
            "ni": Path(r"\\192.168.10.229\图片\产品45主图随时更新\45主图\NI图片"),
        }
    )

    image_url = image_url_for(
        "ni",
        r"\\192.168.10.229\图片\产品45主图随时更新\45主图\NI图片\NI22Q3A010101.jpg",
        settings,
    )

    assert image_url == "/images/serve/ni/NI22Q3A010101.jpg"


def test_ni_directory_rename_preserves_historical_image_urls():
    root = DEFAULT_NI_IMAGE_ROOT
    assert root.name == "NI45度图"
    settings = SimpleNamespace(image_roots={"ni": root})
    filename = "NI22Q3A010101.jpg"
    expected = f"/images/serve/ni/{filename}"
    assert image_url_for("ni", str(root / filename), settings) == expected
    old_root = root.with_name("NI图片")
    assert image_url_for("ni", str(old_root / filename), settings) == expected
    assert image_url_for("ni", str(old_root / ".." / filename), settings) is None
    assert image_url_for("ni", str(root.parent / "备份" / "NI图片" / filename), settings) is None


def test_image_storage_path_uses_synced_us3_object_key(tmp_path):
    class StorageStub:
        bucket = "hede-img"

        def object_key(self, brand, relative_path):
            return f"{brand}/{relative_path.as_posix()}"

        def has_synced_object(self, object_key):
            return object_key == "cbanner_mens/C1942103S01.jpg"

    settings = SimpleNamespace(image_roots={"cbanner": tmp_path})

    storage_path = image_storage_path_for(
        "cbanner_mens",
        str(tmp_path / "C1942103S01.jpg"),
        settings,
        StorageStub(),
    )

    assert storage_path == "us3://hede-img/cbanner_mens/C1942103S01.jpg"
