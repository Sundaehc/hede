from __future__ import annotations

import json
import logging
import threading
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.error import HTTPError
from urllib.parse import quote, urlparse
from urllib.request import HTTPRedirectHandler, build_opener

from config import BACKEND_ROOT
from domain.sources import CBANNER_HEJIN_BRAND
from fileio.image_paths import normalized_relative_image_path

if TYPE_CHECKING:
    from config import Settings


DEFAULT_MANIFEST_PATH = BACKEND_ROOT / ".us3_image_sync_manifest.json"
SUCCESS_STATUS_CODES = {200, 204, 206}
CBANNER_HEJIN_US3_DIRECTORY = "cbanner_hejin"
MANUAL_BRAND_PREFIX = "supplier_brand_"


class US3ImageStorageError(RuntimeError):
    pass


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


@dataclass(frozen=True)
class US3Endpoint:
    suffix: str
    use_https: bool


def parse_us3_endpoint(endpoint: str, bucket: str) -> US3Endpoint:
    raw = endpoint.strip().rstrip("/")
    if not raw:
        raise ValueError("UCLOUD_US3_ENDPOINT is empty")

    parsed = urlparse(raw if "://" in raw else f"https://{raw.lstrip('.')}")
    host = (parsed.hostname or "").strip().lower()
    normalized_bucket = bucket.strip().lower()
    if not host or not normalized_bucket:
        raise ValueError("Invalid US3 endpoint or bucket")

    bucket_prefix = f"{normalized_bucket}."
    if host.startswith(bucket_prefix):
        suffix = f".{host[len(bucket_prefix):]}"
    elif host.endswith(".ufileos.com") and host.count(".") == 2:
        suffix = f".{host}"
    else:
        raise ValueError(
            "UCLOUD_US3_ENDPOINT must be the bucket domain, for example "
            f"https://{normalized_bucket}.cn-sh2.ufileos.com"
        )

    return US3Endpoint(suffix=suffix, use_https=parsed.scheme.lower() != "http")


def us3_brand_directory(brand_name: str) -> str:
    directory = brand_name.strip().lower().translate(str.maketrans("/\\?#%", "／＼？＃％"))
    if (
        directory in {"", ".", ".."}
        or directory.startswith(MANUAL_BRAND_PREFIX)
        or not directory.isprintable()
    ):
        raise ValueError("Invalid US3 brand directory name")
    return directory


def _brand_prefix(brand: str, prefix: str, directory: str | None) -> str:
    normalized_brand = brand.strip().strip("/")
    allowed_brand_characters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
    if not normalized_brand or any(char not in allowed_brand_characters for char in normalized_brand):
        raise ValueError("Invalid image brand")

    if directory is None:
        directory = CBANNER_HEJIN_US3_DIRECTORY if normalized_brand == CBANNER_HEJIN_BRAND else normalized_brand
    elif directory != us3_brand_directory(directory):
        raise ValueError("Invalid US3 brand directory name")
    return "/".join(part for part in (prefix.strip().strip("/"), directory) if part) + "/"


def us3_object_key(
    *, brand: str, relative_path: str | Path, prefix: str = "", directory: str | None = None,
) -> str:
    return _brand_prefix(brand, prefix, directory) + normalized_relative_image_path(relative_path)


def synced_us3_object_key(storage: UCloudUS3ImageStorage, brand: str, object_key: str) -> str | None:
    if storage.has_synced_object(object_key):
        return object_key
    if brand.startswith(MANUAL_BRAND_PREFIX):
        prefix = f"{storage.image_prefix}/" if storage.image_prefix else ""
        directory, separator, relative_path = object_key.removeprefix(prefix).partition("/")
        if separator and directory != brand:
            legacy_key = f"{prefix}{brand}/{relative_path}"
            if storage.has_synced_object(legacy_key):
                return legacy_key
    return None


class UCloudUS3ImageStorage:
    def __init__(
        self,
        *,
        public_key: str,
        private_key: str,
        bucket: str,
        endpoint: str,
        image_prefix: str = "",
        signed_url_expires: int = 3600,
        timeout_seconds: int = 60,
        manifest_path: Path = DEFAULT_MANIFEST_PATH,
    ) -> None:
        from ufile import config as ufile_config
        from ufile import filemanager
        from ufile import logger as ufile_logger

        endpoint_config = parse_us3_endpoint(endpoint, bucket)
        # The upstream SDK logs the Authorization header at INFO level.
        ufile_logger.logger.setLevel(logging.WARNING)
        ufile_config.set_default(
            connection_timeout=timeout_seconds,
            expires=signed_url_expires,
            md5=True,
            open_ssl=endpoint_config.use_https,
        )
        self.bucket = bucket.strip()
        self.image_prefix = image_prefix.strip().strip("/")
        self.signed_url_expires = signed_url_expires
        self.timeout_seconds = timeout_seconds
        self._opener = build_opener(_NoRedirect())
        self.manifest_path = manifest_path
        self._manager = filemanager.FileManager(
            public_key.strip(),
            private_key.strip(),
            upload_suffix=endpoint_config.suffix,
            download_suffix=endpoint_config.suffix,
        )
        self._manifest_lock = threading.Lock()
        self._manifest_mtime_ns: int | None = None
        self._synced_keys: set[str] = set()
        self._brand_directories: dict[str, str] = {}
        self._image_indexes: dict[str, tuple[tuple[str, str], ...]] = {}

    @classmethod
    def from_settings(
        cls,
        settings: Settings,
        *,
        manifest_path: Path = DEFAULT_MANIFEST_PATH,
    ) -> UCloudUS3ImageStorage | None:
        if not settings.ucloud_us3_configured:
            return None
        assert settings.ucloud_us3_public_key is not None
        assert settings.ucloud_us3_private_key is not None
        assert settings.ucloud_us3_bucket is not None
        assert settings.ucloud_us3_endpoint is not None
        return cls(
            public_key=settings.ucloud_us3_public_key,
            private_key=settings.ucloud_us3_private_key,
            bucket=settings.ucloud_us3_bucket,
            endpoint=settings.ucloud_us3_endpoint,
            image_prefix=settings.ucloud_us3_image_prefix,
            signed_url_expires=settings.ucloud_us3_signed_url_expires,
            timeout_seconds=settings.ucloud_us3_timeout_seconds,
            manifest_path=manifest_path,
        )

    def object_key(self, brand: str, relative_path: str | Path) -> str:
        self._reload_manifest_if_changed()
        return us3_object_key(
            brand=brand,
            relative_path=relative_path,
            prefix=self.image_prefix,
            directory=self._brand_directories.get(brand),
        )

    def private_download_url(self, object_key: str, *, expires: int | None = None) -> str:
        url = self._manager.private_download_url(
            self.bucket,
            object_key,
            expires=self.signed_url_expires if expires is None else min(expires, self.signed_url_expires),
            internal=True,
        )
        address, separator, query = url.rpartition("?")
        return f"{address.removesuffix(object_key)}{quote(object_key, safe='/')}{separator}{query}"

    def upload_file(self, source_path: Path, object_key: str) -> None:
        result, response = self._manager.putfile(self.bucket, object_key, str(source_path))
        status_code = int(getattr(response, "status_code", 0) or 0)
        if status_code not in SUCCESS_STATUS_CODES:
            detail = result if result else getattr(response, "error", None)
            raise US3ImageStorageError(
                f"US3 upload failed for {object_key}: HTTP {status_code}; {detail or 'unknown error'}"
            )

    def upload_bytes(self, object_key: str, data: bytes, mime_type: str) -> None:
        try:
            _, response = self._manager.putstream(
                self.bucket, object_key, BytesIO(data), mime_type=mime_type,
            )
        except Exception:
            raise US3ImageStorageError("US3 upload failed") from None
        if response.status_code not in SUCCESS_STATUS_CODES:
            raise US3ImageStorageError(f"US3 upload failed: HTTP {response.status_code}")

    def head_object(self, object_key: str) -> tuple[str, int] | None:
        """Return content type and size. Only a confirmed 404 means missing."""
        try:
            _, response = self._manager.head_file(self.bucket, object_key)
            if response.status_code == 404:
                return None
            if response.status_code == 200:
                return response.content_type.partition(";")[0].strip().lower(), int(response.content_length)
        except Exception:
            raise US3ImageStorageError("US3 metadata request failed") from None
        raise US3ImageStorageError(f"US3 metadata request failed: HTTP {response.status_code}")

    def download_bytes(
        self, object_key: str, *, max_bytes: int, timeout_seconds: int | None = None,
    ) -> bytes | None:
        # Never pass the signed URL to the browser or include it in exceptions.
        try:
            url = self.private_download_url(object_key, expires=60)
            timeout = min(self.timeout_seconds, timeout_seconds) if timeout_seconds else self.timeout_seconds
            with self._opener.open(url, timeout=timeout) as response:
                if response.status != 200:
                    raise US3ImageStorageError("Unexpected US3 download status")
                data = response.read(max_bytes + 1)
        except HTTPError as exc:
            exc.close()
            if exc.code == 404:
                return None
            raise US3ImageStorageError(f"US3 download failed: HTTP {exc.code}") from None
        except Exception:
            raise US3ImageStorageError("US3 download failed") from None
        if not data or len(data) > max_bytes:
            raise US3ImageStorageError("Invalid US3 image size")
        return data

    def has_synced_object(self, object_key: str) -> bool:
        self._reload_manifest_if_changed()
        return object_key in self._synced_keys

    def synced_image_index(self, brand: str) -> tuple[tuple[str, str], ...]:
        """按文件名主干排序的已同步图片，每个品牌在清单变更后只建一次索引。"""
        self._reload_manifest_if_changed()
        with self._manifest_lock:
            if brand in self._image_indexes:
                return self._image_indexes[brand]
            directory = self._brand_directories.get(brand)
            if directory is not None and not isinstance(directory, str):
                return ()
            try:
                prefix = _brand_prefix(brand, self.image_prefix, directory)
            except ValueError:
                return ()
            images = []
            for key in self._synced_keys:
                if not key.startswith(prefix):
                    continue
                relative = key[len(prefix):]
                if (not relative.isprintable() or "\\" in relative
                        or any(part in {"", ".", ".."} for part in relative.split("/"))):
                    continue
                stem, _, ext = relative.rsplit("/", 1)[-1].rpartition(".")
                if stem and ext.lower() in {"jpg", "jpeg", "png", "webp"}:
                    images.append((stem.upper(), key))
            index = tuple(sorted(images))
            self._image_indexes[brand] = index
            return index

    def _reload_manifest_if_changed(self) -> None:
        try:
            mtime_ns = self.manifest_path.stat().st_mtime_ns
        except OSError:
            mtime_ns = None
        if mtime_ns == self._manifest_mtime_ns:
            return

        with self._manifest_lock:
            if mtime_ns == self._manifest_mtime_ns:
                return
            try:
                payload: Any = json.loads(self.manifest_path.read_text(encoding="utf-8"))
                objects = payload.get("objects", {}) if isinstance(payload, dict) else {}
                directories = payload.get("brand_directories", {}) if isinstance(payload, dict) else {}
                self._synced_keys = set(objects) if isinstance(objects, dict) else set()
                self._brand_directories = directories if isinstance(directories, dict) else {}
            except (OSError, UnicodeDecodeError, json.JSONDecodeError):
                self._synced_keys = set()
                self._brand_directories = {}
            self._image_indexes = {}
            self._manifest_mtime_ns = mtime_ns
