from pathlib import Path
from unittest.mock import patch

from fileio.image_matcher import ImageMatcher



def test_image_matcher_matches_by_exact_stem(tmp_path: Path):
    image_dir = tmp_path / "images"
    image_dir.mkdir()
    image_path = image_dir / "ABC123.jpg"
    image_path.write_text("x", encoding="utf-8")

    matcher = ImageMatcher(image_dir)

    assert matcher.find("ABC123") == str(image_path)
    assert matcher.find("ABC") is None


def test_index_uses_directory_metadata_and_preserves_nested_matches(tmp_path):
    nested = tmp_path / "subdir"
    nested.mkdir()
    (nested / "A.jpg").touch()
    (nested / "B.01.JPEG").touch()
    (nested / "C.txt").touch()
    (tmp_path / "A.webp").touch()
    (tmp_path / "directory.png").mkdir()

    with patch.object(Path, "stat", side_effect=AssertionError("per-file stat")):
        matcher = ImageMatcher(tmp_path)
    assert matcher.index == {"A": str(tmp_path / "A.webp"), "B.01": str(nested / "B.01.JPEG")}


def test_missing_share_can_be_refreshed(tmp_path):
    share = tmp_path / "share"
    matcher = ImageMatcher(share)
    assert matcher.find("ABC") is None
    share.mkdir()
    (share / "ABC.png").touch()
    assert matcher.find_with_refresh("ABC") == str(share / "ABC.png")
