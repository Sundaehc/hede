"""从 US3 同步清单按货号查找进板块主图，并生成列表缩略图。"""

from bisect import bisect_left
from functools import lru_cache
from io import BytesIO
import os
from pathlib import Path

from PIL import Image, ImageOps

from jinbankuai.storage.materials_fields import BRAND_SCOPE
from storage.us3_image_storage import UCloudUS3ImageStorage

THUMBNAIL_EDGE = 256
THUMBNAIL_SOURCE_PIXELS = 24_000_000
MAX_PRODUCT_IMAGE_BYTES = 16 * 1024 * 1024


def images_for(
    storage: UCloudUS3ImageStorage | None, style_nos: list[str], extra_colors: dict[str, set[str]],
) -> dict[str, list[tuple[str, str]]]:
    """按款号、两位色码或档案确认的特殊色码查找，返回 (大写货号, 对象键)。"""
    if not storage or not style_nos:
        return {}
    files = storage.synced_image_index(BRAND_SCOPE)
    out: dict[str, list[tuple[str, str]]] = {}
    for no in style_nos:
        if not no:
            continue
        prefix = no.upper()
        known_colors = {color.upper() for color in extra_colors.get(no, ())}
        for index in range(bisect_left(files, (prefix, "")), len(files)):
            stem, key = files[index]
            if not stem.startswith(prefix):
                break
            color = stem[len(prefix):]
            standard = len(color) == 2 and color.isascii() and color.isalnum()
            if not color or standard or color in known_colors:
                out.setdefault(no, []).append((stem, key))
    return out


def key_for_goods_no(storage: UCloudUS3ImageStorage | None, goods_no: str) -> str | None:
    """备货申请使用完整颜色货号，不回退到同款其他颜色。"""
    if not storage:
        return None
    stem = goods_no.upper()
    files = storage.synced_image_index(BRAND_SCOPE)
    index = bisect_left(files, (stem, ""))
    if index < len(files) and files[index][0] == stem:
        return files[index][1]
    return None


def image_mime(data: bytes) -> str | None:
    try:
        with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
            mime = Image.MIME.get(image.format)
            image.verify()
            return mime
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        return None


def thumbnail(path: Path, metadata: os.stat_result) -> bytes | None:
    """生成列表小图。用原文件版本作缓存键，生成失败时交回原图。"""
    try:
        return _render_thumbnail(path, metadata.st_mtime_ns, metadata.st_size, metadata.st_ino)
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        return None


@lru_cache(maxsize=512)
def _render_thumbnail(path: Path, modified_ns: int, size: int, inode: int) -> bytes | None:
    return _encode_thumbnail(path, size)


def thumbnail_bytes(data: bytes) -> bytes | None:
    """对象存储的原图直接在内存处理，不将原图放进本地文件缓存。"""
    try:
        return _encode_thumbnail(BytesIO(data), len(data))
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        return None


def _encode_thumbnail(source_file: Path | BytesIO, size: int) -> bytes | None:
    with Image.open(source_file, formats=("JPEG", "PNG", "WEBP", "GIF")) as source:
        if (
            source.width * source.height > THUMBNAIL_SOURCE_PIXELS
            or source.mode not in ("RGB", "RGBA", "L", "LA", "P", "1")
            or getattr(source, "is_animated", False)
        ):
            return None
        image = source
        if source.mode not in ("RGB", "RGBA") or (source.mode == "RGB" and source.has_transparency_data):
            image = source.convert("RGBA" if source.has_transparency_data else "RGB")
        # 先按正方形边界缩放，JPEG 可在解码时降采样。之后再校正拍摄方向。
        image.thumbnail((THUMBNAIL_EDGE, THUMBNAIL_EDGE), Image.Resampling.LANCZOS)
        image = ImageOps.exif_transpose(image)
        profile = source.info.get("icc_profile") if source.mode in ("RGB", "RGBA", "P") else None
        output = BytesIO()
        image.save(output, "WEBP", quality=82, method=3, icc_profile=profile)
    return output.getvalue() if output.tell() < size else None
