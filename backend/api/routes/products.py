from __future__ import annotations

from contextlib import closing
from itertools import chain
import logging
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from starlette.background import BackgroundTask

from api.brand_access import can_view_brand, require_brand
from api.product_barcode_export import build_product_barcode_export
from api.routes.import_export import _product_export_brand_labels

from api.routes.auth import user_has_permission
from api.page_access import feature_access, page_access
from api.routes.images import image_storage_path_for, image_url_for
from api.operation_log_utils import (
    PRODUCT_FIELD_LABELS,
    build_changed_fields,
    product_entity_label,
    summarize_changes,
    write_operation_log,
)
from api.fine_table_cache import clear_fine_table_cache
from api.product_cost_access import redact_product_cost_item, request_can_view_product_cost
from api.product_goods_cache import clear_product_goods_cache
from api.schemas import BatchDeleteRequest, ProductArchiveBrandKey, ProductSelectionFilters, ProductWriteRequest

from sqlalchemy import distinct as sa_distinct, select as sa_select, union_all

from domain.color_barcode_schema import COLOR_BARCODE_TABLE
from domain.product_archive_identity_schema import (
    HISTORY_PRODUCT_SYNC_FIELDS,
    PURCHASE_PRODUCT_SYNC_FIELDS,
    product_sync_fields_changed,
)
from domain.ni_gendered_costs import (
    FEMALE_KEY,
    MALE_KEY,
    GENDER_COSTS_FIELD,
    NI_COST_FIELDS,
    ni_cost_values,
    normalize_gender_costs,
    store_ni_cost_values,
)
from domain.excluded_skus import is_excluded_sku
from domain.product_archive_features import has_womens_product_style_fields
from domain.posted_product_change import posted_product_changes, posted_product_change_warning
from domain.product_auxiliary_attribute_schema import (
    PRODUCT_AUXILIARY_ATTRIBUTE_FIELDS,
    PRODUCT_AUXILIARY_ATTRIBUTE_TABLE,
    product_auxiliary_attribute_scope,
)
from domain.schema import PRODUCT_ARCHIVE_TABLES
from domain.size_group_schema import SIZE_GROUPS_TABLE
from storage.product_repository import PRODUCT_COLOR_BARCODE_SOURCE_BRANDS, _product_list_conditions
from storage.stock_quality_reports import QualitySourceUnavailable
from transform.rows import build_admin_record, filter_extra_fields


router = APIRouter()


def _with_brand_and_image(
    item: dict,
    brand: str,
    settings,
    us3_storage=None,
    *,
    include_cost: bool = True,
) -> dict:
    costs = normalize_gender_costs((item.get("extra_fields") or {}).get(GENDER_COSTS_FIELD)) if include_cost else {}
    result = {
        **item,
        "brand": brand,
        "image_url": image_url_for(brand, item.get("image_path"), settings),
        "image_storage_path": image_storage_path_for(
            brand,
            item.get("image_path"),
            settings,
            us3_storage,
        ),
        "gender_costs": (
            {
                "female": str(costs[FEMALE_KEY]),
                "male": str(costs[MALE_KEY]),
            }
            if FEMALE_KEY in costs and MALE_KEY in costs
            else None
        ),
    }
    if brand == "ni" and include_cost:
        result.update(ni_cost_values(item))
    return result if include_cost else redact_product_cost_item(result)


def _attach_quality_report_statuses(request: Request, items: list[dict]) -> None:
    user = getattr(getattr(request, "state", None), "current_user", None)
    quality_access = feature_access(user, "/products", "quality")
    if not user or quality_access == "deny" or not (
        user_has_permission(user, "product.view")
        or page_access(user, "/products") == "allow"
        or quality_access == "allow"
    ):
        return
    service = getattr(request.app.state, "stock_quality_reports", None)
    if service is None:
        return
    products = [
        (str(item.get("original_sku") or ""), str(item.get("brand") or ""))
        for item in items
    ]
    try:
        statuses = service.statuses_for_products(products)
    except (QualitySourceUnavailable, OSError):
        statuses = ["unknown"] * len(items)
    for item, status in zip(items, statuses):
        item["quality_report_status"] = status


def _product_write_record(request: Request, body: ProductWriteRequest, existing: dict | None = None) -> dict:
    payload = body.payload
    submitted_prices = payload.model_fields_set & NI_COST_FIELDS.keys()
    include_cost = request_can_view_product_cost(request)
    if submitted_prices and not include_cost:
        raise HTTPException(status_code=403, detail="没有维护工厂出货价的权限")
    metadata = (
        {field: existing[field] for field in ("source_workbook", "source_sheet", "source_row_number")}
        if existing is not None else None
    )
    record = build_admin_record(body.brand, payload.model_dump(exclude=NI_COST_FIELDS.keys()), existing_metadata=metadata)
    if existing is not None:
        record["extra_fields"] = filter_extra_fields(existing.get("extra_fields"))
        if (
            body.brand == "ni" and include_cost and "cost" in payload.model_fields_set
            and GENDER_COSTS_FIELD in (record["extra_fields"] or {})
            and record["cost"] != existing.get("cost")
        ):
            raise HTTPException(status_code=400, detail="该 NI 商品已分价，请分别维护女码和男码出货价")
    if body.brand == "ni":
        if submitted_prices or "cost" not in payload.model_fields_set or not include_cost:
            # Keep the existing cost column out of the legacy price-sync trigger.
            record["cost"] = existing.get("cost") if existing is not None else None
        if not include_cost:
            record["cost_price"] = existing.get("cost_price") if existing is not None else None
        store_ni_cost_values(record, {field: getattr(payload, field) for field in submitted_prices}, existing=existing)
    return record


def _product_with_prices(item: dict, brand: str) -> dict:
    return {**item, "brand": brand, **(ni_cost_values(item) if brand == "ni" else {})}


def _validate_size_group(request: Request, size_range: object) -> None:
    normalized_size_group = str(size_range or "").strip()
    if not normalized_size_group:
        return
    repository = request.app.state.repository
    with repository.engine.connect() as connection:
        exists = connection.execute(
            sa_select(SIZE_GROUPS_TABLE.c.id)
            .where(SIZE_GROUPS_TABLE.c.name == normalized_size_group)
            .limit(1)
        ).scalar()
    if exists is None:
        raise HTTPException(status_code=400, detail=f"尺码组 {normalized_size_group} 不存在或已被删除")


@router.get("/products/brands")
def list_product_archive_brands(request: Request):
    brands = request.app.state.inventory_repository.list_product_archive_brands()
    return {"items": [item for item in brands if can_view_brand(request, "/products", item["code"])]}


@router.get("/products")
def list_products(
    request: Request,
    brand: str = Query(...),
    query: str | None = None,
    sku_prefix: str | None = None,
    year: str | None = None,
    season: str | None = None,
    product_name: str | None = None,
    supplier_name: str | None = None,
    page: int = 1,
    page_size: int = 20,
):
    require_brand(request, "/products", brand)
    settings = request.app.state.settings
    repository = request.app.state.repository
    us3_storage = getattr(request.app.state, "us3_image_storage", None)
    include_cost = request_can_view_product_cost(request)

    if brand == "all":
        payload = repository.list_all_products(query=query, sku_prefix=sku_prefix, year=year, season=season, product_name=product_name, supplier_name=supplier_name, page=page, page_size=page_size)
        for item in payload["items"]:
            item["brand"] = str(item.get("brand") or "")
        _attach_quality_report_statuses(request, payload["items"])
        return {
            **payload,
            "items": [
                _with_brand_and_image(item, item["brand"], settings, us3_storage, include_cost=include_cost)
                for item in payload["items"]
            ],
        }

    if not repository.is_product_archive_brand(brand):
        from fastapi import HTTPException
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")

    payload = repository.list_products(brand, query=query, sku_prefix=sku_prefix, year=year, season=season, product_name=product_name, supplier_name=supplier_name, page=page, page_size=page_size)
    for item in payload["items"]:
        item["brand"] = brand
    _attach_quality_report_statuses(request, payload["items"])
    return {
        **payload,
        "items": [
            _with_brand_and_image(item, brand, settings, us3_storage, include_cost=include_cost)
            for item in payload["items"]
        ],
    }


def _barcode_search_query(repository, brand: str, query: str) -> str:
    if brand != "all" and not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    query = query.strip().replace("，", ",")
    if not any(part.strip() for part in query.replace("\n", ",").split(",")):
        raise HTTPException(status_code=400, detail="请输入要查询条码的货号")
    return query


@router.get("/products/barcodes/export")
def export_product_barcodes(
    request: Request,
    brand: str = Query(...),
    query: str = Query(..., min_length=1, max_length=2000),
):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    query = _barcode_search_query(repository, brand, query)
    labels = _product_export_brand_labels(repository)
    with closing(repository.iter_product_barcodes(brand=brand, query=query)) as rows:
        first = next(rows, None)
        if first is None:
            raise HTTPException(status_code=400, detail="没有可导出的条码查询结果，请重新查询")
        buffer, count = build_product_barcode_export(chain((first,), rows), labels)
    try:
        write_operation_log(
            request, module="product", action="export", entity_type="product_barcode_export",
            entity_label="条码搜索", summary=f"导出条码搜索结果 {count} 条",
            after_data={"brand": brand, "query": query, "exported_rows": count},
        )
    except Exception:
        logging.getLogger(__name__).exception("Barcode export generated but operation log failed")

    def chunks():
        try:
            while chunk := buffer.read(64 * 1024):
                yield chunk
        finally:
            buffer.close()

    return StreamingResponse(
        chunks(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote('条码搜索.xlsx')}",
            "Cache-Control": "no-store",
        }, background=BackgroundTask(buffer.close),
    )


@router.get("/products/barcodes")
def list_product_barcodes(
    request: Request,
    brand: str = Query(...),
    query: str = Query(..., min_length=1, max_length=2000),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    query = _barcode_search_query(repository, brand, query)
    return JSONResponse(repository.list_product_barcodes(
        brand=brand, query=query, page=page, page_size=page_size,
    ), headers={"Cache-Control": "no-store"})


@router.post("/products/selection-ids")
def list_product_selection_ids(request: Request, body: ProductSelectionFilters):
    require_brand(request, "/products", body.brand)
    repository = request.app.state.repository
    if body.brand != "all" and not repository.is_product_archive_brand(body.brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {body.brand}")
    items = repository.list_product_targets(**body.model_dump())
    return JSONResponse({"items": items, "total": len(items)}, headers={"Cache-Control": "no-store"})


@router.get("/products/{brand}/search-options")
def get_product_search_options(request: Request, brand: str):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    if brand != "all" and not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    return JSONResponse(repository.list_product_search_options(brand), headers={"Cache-Control": "no-store"})


@router.get("/products/{brand}/years")
def get_product_years(request: Request, brand: str):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    if brand != "all" and not repository.is_product_archive_brand(brand):
        return {"years": []}
    brands = repository.product_archive_brands() if brand == "all" else [brand]
    statements = []
    for brand_key in brands:
        table = repository._table_for_brand(brand_key)
        statements.append(
            sa_select(sa_distinct(table.c.year))
            .where(*_product_list_conditions(table), table.c.year.is_not(None), table.c.year != "")
        )
    if not statements:
        return {"years": []}
    with repository.engine.connect() as connection:
        result = connection.execute(union_all(*statements) if len(statements) > 1 else statements[0])
        raw = [row[0] for row in result if row[0]]

    # Extract year number prefix: "21年春季款" -> "21", "2025" -> "2025"
    import re
    seen: set[str] = set()
    years: list[str] = []
    for val in raw:
        m = re.match(r"(\d+)", str(val).strip())
        if m:
            y = m.group(1)
            # Normalize 2-digit to 4-digit
            if len(y) == 2:
                y = "20" + y
            if y not in seen:
                seen.add(y)
                years.append(y)
    years.sort()
    return {"years": years}


@router.get("/products/color-barcodes")
def list_product_color_barcodes(request: Request, brand: ProductArchiveBrandKey):
    require_brand(request, "/products", brand)
    source_brand = PRODUCT_COLOR_BARCODE_SOURCE_BRANDS.get(brand)
    if source_brand is None:
        if not request.app.state.repository.is_product_archive_brand(brand):
            raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
        source_brand = brand

    repository = request.app.state.inventory_repository
    with repository.engine.connect() as connection:
        rows = connection.execute(
            sa_select(
                COLOR_BARCODE_TABLE.c.brand,
                COLOR_BARCODE_TABLE.c.color_barcode,
                COLOR_BARCODE_TABLE.c.color_name,
            )
            .where(COLOR_BARCODE_TABLE.c.brand == source_brand)
            .order_by(COLOR_BARCODE_TABLE.c.color_barcode, COLOR_BARCODE_TABLE.c.color_name)
        ).mappings()
        items = [
            {
                "brand": row["brand"],
                "color_code": row["color_barcode"],
                "color_name": row["color_name"],
            }
            for row in rows
        ]

    return {"items": items, "source_brand": source_brand}


@router.get("/products/auxiliary-options")
def list_product_auxiliary_options(request: Request, brand: ProductArchiveBrandKey):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    if not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    brand_scope = product_auxiliary_attribute_scope(brand)
    with repository.engine.connect() as connection:
        rows = connection.execute(
            sa_select(
                PRODUCT_AUXILIARY_ATTRIBUTE_TABLE.c.attribute_type,
                PRODUCT_AUXILIARY_ATTRIBUTE_TABLE.c.attribute_name,
            )
            .where(PRODUCT_AUXILIARY_ATTRIBUTE_TABLE.c.brand_scope == brand_scope)
            .order_by(
                PRODUCT_AUXILIARY_ATTRIBUTE_TABLE.c.attribute_type,
                PRODUCT_AUXILIARY_ATTRIBUTE_TABLE.c.attribute_name,
            )
        ).mappings()
    grouped: dict[str, dict[str, object]] = {}
    for row in rows:
        field = PRODUCT_AUXILIARY_ATTRIBUTE_FIELDS.get(str(row["attribute_type"]))
        if field is None:
            continue
        group = grouped.setdefault(
            field,
            {"field": field, "type_name": row["attribute_type"], "options": []},
        )
        group["options"].append(row["attribute_name"])
    return {"brand": brand, "brand_scope": brand_scope, "items": list(grouped.values())}


@router.get("/products/recycle-bin")
def list_product_recycle_bin(
    request: Request,
    brand: ProductArchiveBrandKey | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
):
    require_brand(request, "/products", brand)
    settings = request.app.state.settings
    repository = request.app.state.repository
    us3_storage = getattr(request.app.state, "us3_image_storage", None)
    include_cost = request_can_view_product_cost(request)
    if brand is not None and not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    payload = repository.list_recycled_products(
        brand=brand,
        page=page,
        page_size=page_size,
    )
    return {
        **payload,
        "items": [
            _with_brand_and_image(item, item["brand"], settings, us3_storage, include_cost=include_cost)
            for item in payload["items"]
        ],
    }


@router.post("/products/recycle-bin/{brand}/{product_id}/restore")
def restore_product_from_recycle_bin(request: Request, brand: ProductArchiveBrandKey, product_id: int):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    if not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    item = repository.restore_product(brand, product_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Product not found in recycle bin")
    clear_fine_table_cache()
    clear_product_goods_cache()
    label = product_entity_label(item)
    write_operation_log(
        request,
        module="product",
        action="restore",
        entity_type="product",
        entity_id=label,
        entity_label=label,
        summary=f"从回收站恢复商品 {label}",
        after_data={**item, "brand": brand},
    )
    return {"item": {**item, "brand": brand}, "message": "已恢复商品"}


@router.delete("/products/recycle-bin/{brand}/{product_id}")
def permanently_delete_product(request: Request, brand: ProductArchiveBrandKey, product_id: int):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    if not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    item = repository.permanently_delete_product(brand, product_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Product not found in recycle bin")
    clear_fine_table_cache()
    clear_product_goods_cache()
    label = product_entity_label(item)
    write_operation_log(
        request,
        module="product",
        action="permanent_delete",
        entity_type="product",
        entity_id=label,
        entity_label=label,
        summary=f"彻底删除商品 {label}",
        before_data={**item, "brand": brand},
    )
    return {"message": "已彻底删除商品"}


@router.get("/products/{brand}/{product_id}")
def get_product(request: Request, brand: ProductArchiveBrandKey, product_id: int):
    require_brand(request, "/products", brand)
    settings = request.app.state.settings
    repository = request.app.state.repository
    if not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    item = repository.get_product(brand, product_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Product not found")
    return _with_brand_and_image(
        item,
        brand,
        settings,
        getattr(request.app.state, "us3_image_storage", None),
        include_cost=request_can_view_product_cost(request),
    )


def _quality_reports(request: Request, brand: str, product_id: int):
    user = getattr(request.state, "current_user", None)
    if not user or not user.get("id"):
        raise HTTPException(401, "请先登录")
    if not user_has_permission(user, "product.view") and page_access(user, "/products") != "allow" and feature_access(user, "/products", "quality") != "allow":
        raise HTTPException(403, "权限不足")
    state = request.app.state
    if not state.repository.is_product_archive_brand(brand):
        raise HTTPException(400, "请选择有效的商品档案品牌")
    product = state.repository.get_product(brand, product_id)
    if product is None:
        raise HTTPException(404, "该商品不在当前品牌的有效档案中")
    original_sku = str(product.get("original_sku") or "").strip()
    try:
        reports = state.stock_quality_reports.for_product(original_sku, brand)
    except (QualitySourceUnavailable, OSError) as error:
        logging.getLogger(__name__).warning("Failed to read quality report share", exc_info=True)
        raise HTTPException(503, "质检报告共享目录暂时无法读取，请稍后重试") from error
    return original_sku, reports


@router.get("/products/{brand}/{product_id}/quality-reports")
def product_quality_reports(request: Request, brand: ProductArchiveBrandKey, product_id: int):
    require_brand(request, "/products", brand)
    original_sku, reports = _quality_reports(request, brand, product_id)
    return JSONResponse(
        {"original_sku": original_sku, "items": [report.public() for report in reports]},
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/products/{brand}/{product_id}/quality-reports/{report_id}")
def product_quality_report_file(
    request: Request, brand: ProductArchiveBrandKey, product_id: int, report_id: str, download: bool = False,
):
    require_brand(request, "/products", brand)
    _, reports = _quality_reports(request, brand, product_id)
    report = next((item for item in reports if item.id == report_id), None)
    if report is None or report.path is None:
        raise HTTPException(404, "该商品没有可打开的对应报告")
    preview_type = {
        ".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    }.get(report.path.suffix.lower())
    return FileResponse(
        report.path,
        filename=report.path.name,
        media_type=preview_type or "application/octet-stream",
        content_disposition_type="inline" if preview_type and not download else "attachment",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/products")
def create_product(request: Request, body: ProductWriteRequest):
    require_brand(request, "/products", body.brand)
    if not request.app.state.repository.is_product_archive_brand(body.brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {body.brand}")
    record = _product_write_record(request, body)
    _validate_size_group(request, record.get("size_range"))
    if is_excluded_sku(record.get("sku"), record.get("original_sku")):
        raise HTTPException(status_code=400, detail="该货号已在永久排除清单中")
    item = request.app.state.repository.create_product(
        body.brand,
        record,
        manual_cost_override=True,
    )
    clear_fine_table_cache()
    clear_product_goods_cache()
    label = product_entity_label(item)
    write_operation_log(
        request,
        module="product",
        action="create",
        entity_type="product",
        entity_id=label,
        entity_label=label,
        summary=f"新增商品 {label}",
        after_data=_product_with_prices(item, body.brand),
    )
    response_item = _product_with_prices(item, body.brand)
    if not request_can_view_product_cost(request):
        response_item = redact_product_cost_item(response_item)
    return {"item": response_item, "message": "Product created"}


@router.put("/products/{brand}/{product_id}")
def update_product(request: Request, brand: ProductArchiveBrandKey, product_id: int, body: ProductWriteRequest, posted_change_confirmation: str | None = Query(None, max_length=64)):
    require_brand(request, "/products", brand)
    if body.brand != brand:
        raise HTTPException(status_code=400, detail="Brand mismatch")

    repository = request.app.state.repository
    if not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    inventory_repository = request.app.state.inventory_repository
    with repository.engine.begin() as connection:
        existing = repository.get_product(brand, product_id, connection=connection, for_update=True)
        if existing is None:
            raise HTTPException(status_code=404, detail="Product not found")
        record = _product_write_record(request, body, existing)
        if "international_code" not in body.payload.model_fields_set:
            record["international_code"] = existing.get("international_code")
        if "barcode_build_rule" not in body.payload.model_fields_set:
            record["barcode_build_rule"] = existing.get("barcode_build_rule")
        if "remark" not in body.payload.model_fields_set:
            record["remark"] = existing.get("remark")
        if "market_price" in record and "market_price" not in body.payload.model_fields_set:
            record["market_price"] = existing.get("market_price")
        _validate_size_group(request, record.get("size_range"))
        if is_excluded_sku(record.get("sku"), record.get("original_sku")):
            raise HTTPException(status_code=400, detail="该货号已在永久排除清单中")
        guarded_changes = posted_product_changes(existing, record)
        if guarded_changes:
            identity_id = repository.product_identity_id(brand, product_id, connection=connection)
            posted_documents = inventory_repository.posted_product_documents(
                connection, identity_id, brand=brand, sku=existing.get("sku"),
            )
            if posted_documents:
                warning = posted_product_change_warning(brand, product_id, guarded_changes, posted_documents)
                if posted_change_confirmation != warning["confirmation_token"]:
                    raise HTTPException(status_code=409, detail=warning)
        item = repository.update_product(
            brand,
            product_id,
            record,
            connection=connection,
            manual_cost_override=True,
        )
        product_identity_id = (
            repository.product_identity_id(
                brand,
                product_id,
                connection=connection,
            )
            if item is not None
            else None
        )
        purchase_fields_changed = item is not None and product_sync_fields_changed(
            existing, item, PURCHASE_PRODUCT_SYNC_FIELDS,
        )
        history_fields_changed = item is not None and product_sync_fields_changed(
            existing, item, HISTORY_PRODUCT_SYNC_FIELDS,
        )
        purchase_order_sync = (
            inventory_repository.purchase_order_product_identity_scope(
                connection,
                product_identity_id,
            )
            if purchase_fields_changed
            else {"details": 0, "documents": 0, "document_ids": []}
        )
        document_product_sync = (
            inventory_repository.document_product_identity_scope(connection, product_identity_id)
            if history_fields_changed
            else dict(purchase_order_sync)
        )
    if item is None:
        # Re-check after the pre-read in case the row was deleted concurrently.
        raise HTTPException(status_code=404, detail="Product not found")
    clear_fine_table_cache()
    clear_product_goods_cache()
    label = product_entity_label(item)
    field_labels = PRODUCT_FIELD_LABELS
    if has_womens_product_style_fields(brand):
        field_labels = {
            **PRODUCT_FIELD_LABELS,
            "upper_height": "鞋帮高度",
        }
    before_data = _product_with_prices(existing, brand)
    after_data = _product_with_prices(item, brand)
    changes = build_changed_fields(before_data, after_data, field_labels)
    if brand == "ni":
        before_extra = dict(existing.get("extra_fields") or {})
        after_extra = dict(item.get("extra_fields") or {})
        before_extra.pop(GENDER_COSTS_FIELD, None)
        after_extra.pop(GENDER_COSTS_FIELD, None)
        if before_extra == after_extra:
            changes = [change for change in changes if change["field"] != "extra_fields"]
    sync_summary = ""
    if document_product_sync["details"]:
        sync_summary = (
            f"；同步更新 {document_product_sync['details']} 条关联单据明细"
            f"（{document_product_sync['documents']} 张单据）"
        )
    write_operation_log(
        request,
        module="product",
        action="update",
        entity_type="product",
        entity_id=label,
        entity_label=label,
        summary=f"{summarize_changes('编辑商品', label, changes)}{sync_summary}",
        changed_fields=changes,
        before_data=before_data,
        after_data=after_data,
    )
    if not request_can_view_product_cost(request):
        after_data = redact_product_cost_item(after_data)
    return {
        "item": after_data,
        "purchase_order_sync": purchase_order_sync,
        "document_product_sync": document_product_sync,
        "message": (
            f"商品已更新，并同步 {document_product_sync['details']} 条关联单据明细"
            if document_product_sync["details"]
            else "Product updated"
        ),
    }


@router.delete("/products/{brand}/{product_id}")
def delete_product(request: Request, brand: ProductArchiveBrandKey, product_id: int):
    require_brand(request, "/products", brand)
    repository = request.app.state.repository
    if not repository.is_product_archive_brand(brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
    existing = repository.get_product(brand, product_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Product not found")
    deleted = request.app.state.repository.delete_product(brand, product_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Product not found")
    clear_fine_table_cache()
    clear_product_goods_cache()
    label = product_entity_label(existing)
    write_operation_log(
        request,
        module="product",
        action="delete",
        entity_type="product",
        entity_id=label,
        entity_label=label,
        summary=f"移入回收站 商品 {label}",
        before_data={**existing, "brand": brand},
    )
    return {"message": "已移入回收站"}


@router.post("/products/batch-delete")
def batch_delete_products(request: Request, body: BatchDeleteRequest):
    repository = request.app.state.repository

    if body.items:
        grouped_ids: dict[str, set[int]] = {}
        for target in body.items:
            require_brand(request, "/products", target.brand)
            grouped_ids.setdefault(target.brand, set()).add(target.id)

        existing_items: list[dict[str, object]] = []
        labels: list[str] = []
        for brand, target_ids in grouped_ids.items():
            if not repository.is_product_archive_brand(brand):
                raise HTTPException(status_code=400, detail=f"Invalid brand: {brand}")
            brand_items = repository.get_products_by_ids(brand, sorted(target_ids))
            existing_items.extend({**item, "brand": brand} for item in brand_items)
            labels.extend(product_entity_label(item) for item in brand_items)

        deleted = 0
        with repository.engine.begin() as connection:
            for brand, target_ids in grouped_ids.items():
                deleted += repository.delete_products(
                    brand,
                    sorted(target_ids),
                    connection=connection,
                )

        clear_fine_table_cache()
        clear_product_goods_cache()
        write_operation_log(
            request,
            module="product",
            action="batch_delete",
            entity_type="product",
            entity_id=",".join(labels),
            entity_label=f"{deleted} 条商品",
            summary=f"批量移入回收站 商品 {deleted} 条",
            before_data={
                "brands": {brand: len(ids) for brand, ids in grouped_ids.items()},
                "item_count": deleted,
                "items": existing_items[:200],
                "labels": labels[:200],
            },
        )
        return {"deleted": deleted, "message": f"已移入回收站 {deleted} 条商品"}

    require_brand(request, "/products", body.brand)
    if not body.brand or not body.ids:
        raise HTTPException(status_code=400, detail="No ids provided")
    if not repository.is_product_archive_brand(body.brand):
        raise HTTPException(status_code=400, detail=f"Invalid brand: {body.brand}")
    existing_items = repository.get_products_by_ids(body.brand, body.ids)
    deleted = repository.delete_products(body.brand, body.ids)
    clear_fine_table_cache()
    clear_product_goods_cache()
    labels = [product_entity_label(item) for item in existing_items]
    write_operation_log(
        request,
        module="product",
        action="batch_delete",
        entity_type="product",
        entity_id=",".join(labels),
        entity_label=f"{deleted} 条商品",
        summary=f"批量移入回收站 商品 {deleted} 条",
        before_data={
            "brand": body.brand,
            "item_count": deleted,
            "items": existing_items[:200],
            "labels": labels[:200],
        },
    )
    return {"deleted": deleted, "message": f"已移入回收站 {deleted} 条商品"}
