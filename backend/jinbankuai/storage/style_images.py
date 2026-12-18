"""款鞋图：按原始货号从 \\Hede 45 度主图目录取。

目录名「产品45主图随时更新」说明会随时变，所以按需扫描并缓存。
Web 请求使用启动时预热的索引；共享盘慢时先用旧索引或其它图源。

文件名格式：{原始货号}{颜色码}.jpg
    例：R6163175D01.jpg、RH864159M45.jpg
    一个款几个颜色就有几张。
"""

from bisect import bisect_left
from functools import lru_cache
from io import BytesIO
import os
from pathlib import Path
import threading
import time

from PIL import Image, ImageOps

IMAGE_DIR = r"\\Hede\图片\产品45主图随时更新\45主图\千百度45度图男女鞋"
EXTS = {".jpg", ".jpeg", ".png", ".webp"}
TTL_SECONDS = 600
EMPTY_TTL_SECONDS = 30
THUMBNAIL_EDGE = 256
THUMBNAIL_SOURCE_PIXELS = 24_000_000

_lock = threading.Lock()
_refresh_done = threading.Event()
_background_refresh = False
_refreshing = False
_cache: dict = {"refresh_after": 0.0, "files": ()}


def _scan() -> dict[str, str] | None:
    """扫描目录，返回 {文件名主干大写: 完整路径}。目录不可达时返回 None。"""
    files: dict[str, str] = {}
    try:
        with os.scandir(IMAGE_DIR) as it:
            for entry in it:
                try:
                    if not entry.is_file():
                        continue
                except OSError:
                    continue
                stem, ext = os.path.splitext(entry.name)
                if ext.lower() not in EXTS:
                    continue
                files[stem.upper()] = entry.path
    except OSError:
        return None
    return files


def _refresh() -> tuple[tuple[str, str], ...]:
    global _refreshing
    files = None
    try:
        # 网络 I/O 在锁外。正在扫描时，其他请求仍能读上一次完整的索引。
        scanned = _scan()
        if scanned is not None:
            files = tuple(sorted(scanned.items()))
    finally:
        with _lock:
            if files is not None:
                _cache["files"] = files
            _cache["refresh_after"] = time.monotonic() + (TTL_SECONDS if files else EMPTY_TTL_SECONDS)
            _refreshing = False
            _refresh_done.set()
    return _cache["files"]


def _files() -> tuple[tuple[str, str], ...]:
    global _refreshing
    with _lock:
        if time.monotonic() < _cache["refresh_after"]:
            return _cache["files"]
        if _refreshing:
            if _background_refresh:
                return _cache["files"]
            wait_for_refresh = True
        else:
            _refreshing = True
            _refresh_done.clear()
            if _background_refresh:
                try:
                    threading.Thread(target=_refresh, name="style-images-refresh", daemon=True).start()
                except RuntimeError:
                    _refreshing = False
                    _refresh_done.set()
                    _cache["refresh_after"] = time.monotonic() + EMPTY_TTL_SECONDS
                return _cache["files"]
            wait_for_refresh = False

    if wait_for_refresh:
        _refresh_done.wait()
        with _lock:
            return _cache["files"]
    return _refresh()


def warm_up() -> None:
    """让 Web 服务后台刷新；单独运行的脚本仍可同步获取索引。"""
    global _background_refresh
    with _lock:
        _background_refresh = True
    _files()


def images_for(
    style_nos: list[str], *, exact_style: bool = False,
    extra_colors: dict[str, set[str]] | None = None,
) -> dict[str, list[str]]:
    """款号 -> 图片路径列表（按文件名排序，颜色码小的在前）。"""
    files = _files()
    if not files:
        return {}
    out: dict[str, list[str]] = {}
    for no in style_nos:
        prefix = no.upper()
        known_colors = extra_colors.get(no, ()) if extra_colors else ()
        matched = []
        for index in range(bisect_left(files, (prefix, "")), len(files)):
            stem, path = files[index]
            if not stem.startswith(prefix):
                break
            if exact_style and stem != prefix:
                color = stem[len(prefix):]
                standard = len(color) == 2 and color.isascii() and color.isalnum()
                if not standard and color not in known_colors:
                    continue
            matched.append(path)
        if matched:
            out[no] = sorted(matched)
    return out


def cover_for(style_no: str) -> str | None:
    """取该款第一张图，没有返回 None。"""
    got = images_for([style_no]).get(style_no) or []
    return got[0] if got else None


def path_for_goods_no(goods_no: str) -> str | None:
    """按完整颜色货号精确查找文件，不用相近货号或其它颜色补图。"""
    stem = goods_no.upper()
    files = _files()
    index = bisect_left(files, (stem, ""))
    if index < len(files) and files[index][0] == stem:
        return files[index][1]
    return None


def path_of(style_no: str, color: str | None = None, *, exact_style: bool = False) -> str | None:
    """取指定颜色码的图；不给 color 就取第一张。"""
    got = images_for([style_no], exact_style=exact_style).get(style_no) or []
    if not got:
        return None
    if color:
        want = f"{style_no}{color}".upper()
        for path in got:
            if os.path.splitext(os.path.basename(path))[0].upper() == want:
                return path
        return None
    return got[0]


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
