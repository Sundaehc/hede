from __future__ import annotations

import logging
import mimetypes
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse
from sqlalchemy.exc import SQLAlchemyError

from api.brand_access import require_brand
from api.fine_table_cache import clear_fine_table_cache
from api.product_goods_cache import clear_product_goods_cache
from api.operation_log_utils import actor_from_request
from api.schemas import ImageLookupRequest, MatchSkuRequest, ProductArchiveBrandKey
from domain.sources import CBANNER_HEJIN_BRAND, IMAGE_BRAND_KEYS, LEE_COOPER_BRAND, TABLE_NAMES
from fileio.image_matcher import ImageMatcher
from fileio.image_paths import normalized_relative_image_path, relative_image_path
from storage.product_image_refresh import get_image_refresh_status, run_product_image_refresh
from storage.us3_image_storage import CBANNER_HEJIN_US3_DIRECTORY, synced_us3_object_key


router = APIRouter()
logger = logging.getLogger(__name__)
_MATCHER_LOCKS = {brand: Lock() for brand in IMAGE_BRAND_KEYS}

IMAGE_URL_BRANDS = {
    CBANNER_HEJIN_BRAND: CBANNER_HEJIN_US3_DIRECTORY,
    LEE_COOPER_BRAND: IMAGE_BRAND_KEYS[LEE_COOPER_BRAND],
}
ARCHIVE_BRANDS_BY_IMAGE_URL = {alias: brand for brand, alias in IMAGE_URL_BRANDS.items()}

MIME_MAP = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
}


def image_url_for(brand: str, image_path: str | None, settings) -> str | None:
    if not image_path:
        return None

    brand_key = IMAGE_BRAND_KEYS.get(brand, brand)
    root = settings.image_roots.get(brand_key)
    if not root:
        return None
    relative_path = relative_image_path(image_path, root)
    url_brand = IMAGE_URL_BRANDS.get(brand, brand)
    return f"/images/serve/{url_brand}/{relative_path.as_posix()}" if relative_path else None


def image_storage_path_for(brand: str, image_path: str | None, settings, us3_storage) -> str | None:
    if not image_path or us3_storage is None:
        return None

    brand_key = IMAGE_BRAND_KEYS.get(brand, brand)
    root = settings.image_roots.get(brand_key)
    if not root:
        return None
    relative_path = relative_image_path(image_path, root)
    if relative_path is None:
        return None
    try:
        candidate_key = us3_storage.object_key(brand, relative_path)
        object_key = synced_us3_object_key(us3_storage, brand, candidate_key)
        if object_key is None:
            return None
    except Exception:
        logger.exception("Failed to resolve US3 storage path for %s", image_path)
        return None
    return f"us3://{us3_storage.bucket}/{object_key}"


def get_image_matcher(request: Request, brand: str) -> ImageMatcher | None:
    if brand not in IMAGE_BRAND_KEYS:
        return None
    matchers = request.app.state.image_matchers
    matcher = matchers.get(brand)
    if matcher is not None:
        return matcher

    settings = request.app.state.settings
    image_brand = IMAGE_BRAND_KEYS.get(brand)
    if image_brand is None:
        return None
    root = settings.image_roots.get(image_brand)
    if root is None:
        return None
    # Concurrent imports and lookups should only scan a cold brand once.
    with _MATCHER_LOCKS[brand]:
        matcher = matchers.get(brand)
        if matcher is None:
            try:
                matcher = ImageMatcher(root)
            except Exception:
                logger.exception("Failed to build image matcher for brand %s", brand)
                return None
            matchers[brand] = matcher
        return matcher


def find_image_safely(matcher: ImageMatcher, sku: object, *, refresh_on_missing: bool = False) -> str | None:
    try:
        if refresh_on_missing:
            return matcher.find_with_refresh(sku)
        return matcher.find(sku)
    except Exception:
        logger.exception("Failed to lookup product image for %s", sku)
        return None


@router.get("/images/serve/{brand}/{image_path:path}")
def serve_image(brand: str, image_path: str, request: Request):
    settings = request.app.state.settings

    brand = ARCHIVE_BRANDS_BY_IMAGE_URL.get(brand, brand)
    brand_key = brand
    if brand_key not in settings.image_roots:
        brand_key = IMAGE_BRAND_KEYS.get(brand_key, brand_key)

    root = settings.image_roots.get(brand_key)
    if root is None:
        raise HTTPException(status_code=404, detail="Unknown brand")

    service_sku = getattr(request.state, "product_image_service_sku", None)
    if service_sku is not None:
        try:
            product_image = request.app.state.repository.find_product_image_path(brand, service_sku)
        except SQLAlchemyError:
            raise HTTPException(status_code=503, detail="Product image lookup unavailable") from None
        relative_path = relative_image_path(product_image, Path(root)) if product_image else None
        if relative_path is None or relative_path.suffix.lower() not in MIME_MAP:
            raise HTTPException(status_code=404, detail="Product image not found")
        image_path = relative_path.as_posix()

    try:
        normalized_image_path = normalized_relative_image_path(image_path)
    except ValueError:
        raise HTTPException(status_code=403, detail="Path traversal denied")

    us3_storage = getattr(request.app.state, "us3_image_storage", None)
    if us3_storage is not None:
        try:
            candidate_key = us3_storage.object_key(brand, normalized_image_path)
            object_key = synced_us3_object_key(us3_storage, brand, candidate_key)
            if object_key is not None:
                if service_sku is not None:
                    url = us3_storage.private_download_url(object_key, expires=60)
                    destination = urlsplit(url)
                    if destination.scheme == "https" and destination.hostname:
                        return RedirectResponse(url, status_code=307)
                else:
                    return RedirectResponse(
                        us3_storage.private_download_url(object_key),
                        status_code=307,
                        headers={"Cache-Control": "private, max-age=300"},
                    )
        except Exception:
            if service_sku is not None:
                logger.warning("Failed to prepare object storage image; using local fallback")
            else:
                logger.exception("Failed to build US3 image URL for %s/%s", brand, image_path)

    full_path = (Path(root) / normalized_image_path).resolve()
    try:
        full_path.relative_to(Path(root).resolve())
    except ValueError:
        raise HTTPException(status_code=403, detail="Path traversal denied")

    if not full_path.exists() or not full_path.is_file():
        raise HTTPException(status_code=404, detail="Image not found")

    suffix = full_path.suffix.lower()
    media_type = MIME_MAP.get(suffix) or mimetypes.guess_type(str(full_path))[0] or "application/octet-stream"
    return FileResponse(str(full_path), media_type=media_type)


@router.post("/images/lookup")
def lookup_image(request: Request, body: ImageLookupRequest):
    matcher = get_image_matcher(request, body.brand)
    if matcher is None:
        raise HTTPException(status_code=400, detail=f"Unknown image brand: {body.brand}")

    if body.original_sku:
        image_path = find_image_safely(matcher, body.original_sku, refresh_on_missing=True)
        if image_path:
            return {
                "found": True,
                "image_path": image_path,
                "matched_by": "original_sku",
                "message": "Image found",
            }

    if body.sku:
        image_path = find_image_safely(matcher, body.sku, refresh_on_missing=True)
        if image_path:
            return {
                "found": True,
                "image_path": image_path,
                "matched_by": "sku",
                "message": "Image found",
            }

    return {
        "found": False,
        "image_path": None,
        "matched_by": "none",
        "message": "Image not found",
    }


@router.post("/images/match-sku")
def match_sku_image(request: Request, body: MatchSkuRequest):
    settings = request.app.state.settings
    sku = body.sku.strip()
    if not sku:
        return {"found": False, "image_url": None, "brand": None}

    for brand in TABLE_NAMES:
        matcher = get_image_matcher(request, brand)
        if matcher is None:
            continue
        image_path = find_image_safely(matcher, sku)
        if image_path:
            url = image_url_for(brand, image_path, settings)
            return {"found": True, "image_url": url, "brand": brand}

    return {"found": False, "image_url": None, "brand": None}


@router.post("/images/refresh-product-images")
def refresh_product_images(
    request: Request,
    background_tasks: BackgroundTasks,
    brand: ProductArchiveBrandKey | None = None,
    overwrite: bool = False,
):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    settings = request.app.state.settings
    actor = actor_from_request(request)
    operation_log_repository = getattr(request.app.state, "operation_log_repository", None)
    status = get_image_refresh_status()
    if status.get("in_progress"):
        return {
            "accepted": False,
            "in_progress": True,
            "message": "已有图片刷新任务正在运行，请稍后查看状态",
            "status": status,
        }

    def run_and_log_refresh() -> None:
        result = run_product_image_refresh(
            settings=settings,
            repository=repository,
            brand=brand,
            overwrite=overwrite,
        )
        if operation_log_repository is not None:
            operation_log_repository.create_log(
                module="product",
                action="refresh_images",
                entity_type="product_image",
                entity_label=brand or "全部品牌",
                summary=result.get("message") or "刷新商品图片",
                after_data=result,
                user=actor,
            )

    background_tasks.add_task(run_and_log_refresh)
    clear_fine_table_cache()
    clear_product_goods_cache()
    return {
        "accepted": True,
        "in_progress": True,
        "message": "图片刷新任务已提交，后台会自动扫描图片目录并回写缺失图片",
        "status": status,
    }


@router.get("/images/refresh-product-images/status")
def get_refresh_product_images_status():
    return get_image_refresh_status()
