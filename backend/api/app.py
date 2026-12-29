from __future__ import annotations

from contextlib import asynccontextmanager
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
import logging
from threading import BoundedSemaphore, Thread
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.openapi.docs import get_redoc_html, get_swagger_ui_html
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

from api.access_audit import AccessAuditMiddleware
from api.auth_middleware import auth_middleware
from api.feishu_offboarding_check import FeishuOffboardingCheck
from api.inventory_import_tasks import configure_inventory_import_tasks
from api.inventory_export_jobs import InventoryExportJobs
from api.request_rate_limit import RequestRateLimitMiddleware
from api.routes.auth import router as auth_router
from api.routes.auth_feishu import admin_router as feishu_admin_router, feishu_config, router as feishu_auth_router
from api.routes.feishu_offboarding import router as feishu_offboarding_router
from api.supplier_review_notifications import SupplierReviewNotifier
from api.routes.mcp_tokens import router as mcp_tokens_router
from api.routes.images import router as images_router
from api.routes.fine_table import router as fine_table_router
from api.routes.import_export import router as import_export_router
from api.routes.inventory import router as inventory_router
from api.routes.purchase_order_details import router as purchase_order_details_router
from api.routes.inventory_sales_details import router as inventory_sales_details_router
from api.routes.operation_logs import router as operation_logs_router
from api.routes.products import router as products_router
from api.routes.stock_alerts import router as stock_alerts_router
from storage.stock_alert_rules import StockAlertRuleRepository
from api.routes.stock_alert_tasks import router as stock_alert_tasks_router
from api.routes.stock_overview import router as stock_overview_router
from api.routes.stock_phase_two import router as stock_phase_two_router
from storage.stock_alert_tasks import StockAlertTaskRepository
from storage.stock_quality_reports import StockQualityReports
from storage.stock_operating_rules import StockOperatingRepository
from api.routes.stock_replenishment import router as stock_replenishment_router
from api.routes.new_product_stocking import router as new_product_stocking_router
from storage.stock_brand_rules import StockBrandRuleRepository
from storage.stock_replenishment_rules import StockReplenishmentRuleRepository
from api.routes.product_copywriting import router as product_copywriting_router
from api.routes.product_goods import (
    list_product_goods,
    router as product_goods_router,
)
from api.routes.suppliers import router as suppliers_router
from api.routes.warehouses import router as warehouses_router
from api.routes.size_groups import router as size_groups_router
from api.routes.color_barcodes import router as color_barcodes_router
from api.routes.product_auxiliary_attributes import router as product_auxiliary_attributes_router
from api.routes.product_tags import router as product_tags_router
from api.routes.scheduled_tasks import router as scheduled_tasks_router
from storage.auth_repository import AuthRepository
from storage.inventory_repository import InventoryRepository
from storage.operation_log_repository import OperationLogRepository
from storage.product_repository import ProductRepository
from storage.product_copywriting_repository import ProductCopywritingRepository
from storage.supplier_review_notices import SupplierReviewNotices
from storage.task_status_repository import ScheduledTaskStatusRepository
from storage.us3_image_storage import UCloudUS3ImageStorage


PUBLIC_DOC_METHODS = {"get", "head"}
PUBLIC_DOC_EXCLUDED_PREFIXES = (
    "/jinbankuai",
    "/product-copywriting",
    "/auth",
    "/stock-alerts/tasks",
    "/operation-logs",
    "/public",
    "/docs",
    "/redoc",
    "/openapi.json",
)
PUBLIC_DOC_EXCLUDED_KEYWORDS = (
    "admin",
    "import",
    "export",
    "recycle-bin",
    "refresh-product-images",
)
logger = logging.getLogger(__name__)


def _warm_default_product_goods_page(app: FastAPI) -> None:
    """Populate the default goods-detail page cache without delaying startup."""
    try:
        list_product_goods(
            SimpleNamespace(app=app),
            brand="cbanner_mens",
            view="goods",
            page=1,
            page_size=50,
        )
    except Exception:
        logger.exception("Failed to warm the default product-goods page cache")


@asynccontextmanager
async def _app_lifespan(app: FastAPI):
    app.state.inventory_export_jobs = InventoryExportJobs()
    inventory_monitor = getattr(app.state, "inventory_import_monitor", None)
    supplier_review_notifier = getattr(app.state, "supplier_review_notifier", None)
    feishu_offboarding_check = getattr(app.state, "feishu_offboarding_check", None)
    if inventory_monitor is not None:
        inventory_monitor.start()
    if supplier_review_notifier is not None:
        supplier_review_notifier.start()
    if feishu_offboarding_check is not None:
        feishu_offboarding_check.start()
    Thread(
        target=_warm_default_product_goods_page,
        args=(app,),
        name="product-goods-cache-warmup",
        daemon=True,
    ).start()
    try:
        yield
    finally:
        await run_in_threadpool(app.state.inventory_export_jobs.close)
        if supplier_review_notifier is not None:
            supplier_review_notifier.stop()
        if feishu_offboarding_check is not None:
            await run_in_threadpool(feishu_offboarding_check.stop)
        executor = getattr(app.state, "product_copywriting_executor", None)
        if executor is not None:
            executor.shutdown(wait=False, cancel_futures=True)
        inventory_executor = getattr(app.state, "inventory_import_executor", None)
        if inventory_executor is not None:
            inventory_executor.shutdown(wait=False, cancel_futures=True)
        if inventory_monitor is not None:
            inventory_monitor.stop()


def _is_public_read_path(path: str) -> bool:
    if any(path == prefix or path.startswith(prefix + "/") for prefix in PUBLIC_DOC_EXCLUDED_PREFIXES):
        return False
    return not any(keyword in path for keyword in PUBLIC_DOC_EXCLUDED_KEYWORDS)


def _public_read_openapi_schema(app: FastAPI) -> dict[str, object]:
    schema = deepcopy(app.openapi())
    paths = schema.get("paths")
    if not isinstance(paths, dict):
        return schema

    filtered_paths: dict[str, object] = {}
    for path, path_item in paths.items():
        if not isinstance(path, str) or not isinstance(path_item, dict):
            continue
        if not _is_public_read_path(path):
            continue

        filtered_item = {
            method: operation
            for method, operation in path_item.items()
            if method.lower() in PUBLIC_DOC_METHODS
        }
        if filtered_item:
            filtered_paths[path] = filtered_item

    schema["paths"] = filtered_paths
    schema["info"] = {
        **(schema.get("info") if isinstance(schema.get("info"), dict) else {}),
        "title": "Hede Product Admin API - Public Read Only",
        "description": "只读接口文档，仅包含 GET/HEAD 查询类接口；完整接口请登录后查看 /docs。",
    }
    return schema


def _add_public_docs_routes(app: FastAPI) -> None:
    @app.get("/public/openapi.json", include_in_schema=False)
    def public_openapi():
        return JSONResponse(_public_read_openapi_schema(app))

    @app.get("/public/docs", include_in_schema=False)
    def public_docs():
        return get_swagger_ui_html(
            openapi_url="/public/openapi.json",
            title="Hede Product Admin API - Public Read Only",
        )

    @app.get("/public/redoc", include_in_schema=False)
    def public_redoc():
        return get_redoc_html(
            openapi_url="/public/openapi.json",
            title="Hede Product Admin API - Public Read Only",
        )


def create_app(*, settings, repository=None, image_matchers=None, inventory_repository=None, auth_repository=None, operation_log_repository=None) -> FastAPI:
    from jinbankuai.integration import install as install_jinbankuai

    if settings.database_url is None and (repository is None or inventory_repository is None):
        raise ValueError("database_url is required when repository is not provided")

    resolved_repository = repository or ProductRepository(settings.database_url)
    resolved_inventory_repository = inventory_repository or InventoryRepository(settings.database_url)
    resolved_auth_repository = auth_repository or AuthRepository(settings.database_url)
    resolved_operation_log_repository = operation_log_repository or OperationLogRepository(settings.database_url)
    resolved_matchers = image_matchers if image_matchers is not None else {}

    app = FastAPI(title="Hede Product Admin API", lifespan=_app_lifespan)
    app.middleware("http")(auth_middleware)
    app.add_middleware(
        RequestRateLimitMiddleware,
        enabled=getattr(settings, "request_rate_limit_enabled", True),
        requests=getattr(settings, "request_rate_limit_requests", 120),
        window_seconds=getattr(settings, "request_rate_limit_window_seconds", 60),
        burst=getattr(settings, "request_rate_limit_burst", 20),
        trusted_proxy_ips=getattr(
            settings,
            "request_rate_limit_trusted_proxy_ips",
            ("127.0.0.1", "::1"),
        ),
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(
            getattr(settings, "frontend_origins", (settings.frontend_origin,))
        ),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.state.settings = settings
    app.state.stock_quality_reports = StockQualityReports(settings.stock_quality_report_root)
    if hasattr(resolved_inventory_repository, "create_tables"):
        resolved_inventory_repository.create_tables()
    if hasattr(resolved_repository, "create_tables"):
        resolved_repository.create_tables()
    app.state.repository = resolved_repository
    product_engine = getattr(resolved_repository, "engine", None)
    app.state.stock_alert_rules = StockAlertRuleRepository(product_engine) if product_engine is not None else None
    if app.state.stock_alert_rules is not None:
        app.state.stock_alert_rules.create_tables()
    app.state.stock_alert_tasks = StockAlertTaskRepository(product_engine) if product_engine is not None else None
    if app.state.stock_alert_tasks is not None:
        app.state.stock_alert_tasks.create_tables()
    app.state.stock_operating = StockOperatingRepository(product_engine) if product_engine is not None else None
    app.state.stock_replenishment_rules = StockReplenishmentRuleRepository(product_engine) if product_engine is not None else None
    if app.state.stock_replenishment_rules is not None:
        app.state.stock_replenishment_rules.create_tables()
    app.state.stock_brand_rules = StockBrandRuleRepository(product_engine) if product_engine is not None else None
    if app.state.stock_brand_rules is not None:
        app.state.stock_brand_rules.create_tables()
    app.state.product_copywriting_repository = ProductCopywritingRepository(product_engine) if product_engine is not None else None
    if app.state.product_copywriting_repository is not None:
        app.state.product_copywriting_repository.create_tables()
    app.state.product_copywriting_executor = ThreadPoolExecutor(
        max_workers=2,
        thread_name_prefix="product-copywriting",
    )
    app.state.product_copywriting_slots = BoundedSemaphore(2)
    app.state.inventory_repository = resolved_inventory_repository
    inventory_engine = getattr(resolved_inventory_repository, "engine", None)
    if inventory_engine is not None:
        configure_inventory_import_tasks(
            app, inventory_engine, max_workers=getattr(settings, "inventory_import_max_workers", 2),
        )
    app.state.auth_repository = resolved_auth_repository
    review_recipient_user_id = getattr(settings, "feishu_supplier_review_recipient_user_id", 0)
    if review_recipient_user_id:
        config = feishu_config(settings)
        if config is not None and config.secure and inventory_engine is not None:
            app.state.supplier_review_notifier = SupplierReviewNotifier(
                config, resolved_auth_repository, SupplierReviewNotices(inventory_engine), review_recipient_user_id,
            )
        else:
            logger.warning("供应商变更飞书通知未启动：请检查飞书应用及 HTTPS 回调配置")
    app.state.operation_log_repository = resolved_operation_log_repository
    resolved_auth_repository.create_tables()
    resolved_operation_log_repository.create_tables()
    if getattr(settings, "feishu_offboarding_enabled", False):
        config = feishu_config(settings)
        auth_engine = getattr(resolved_auth_repository, "engine", None)
        if (config is not None and config.secure and auth_engine is not None
                and auth_engine.dialect.name == "postgresql"
                and getattr(settings, "feishu_event_verification_token", "")
                and getattr(settings, "feishu_event_encrypt_key", "")):
            app.state.feishu_offboarding_check = FeishuOffboardingCheck(
                config, auth_engine, ScheduledTaskStatusRepository(settings.database_url),
            )
        else:
            logger.warning("飞书离职核对未启动：请检查 HTTPS、事件密钥及数据库配置")
    app.state.image_matchers = resolved_matchers
    try:
        app.state.us3_image_storage = UCloudUS3ImageStorage.from_settings(settings)
    except Exception:
        logger.exception("Failed to initialize UCloud US3 image storage; using local image fallback")
        app.state.us3_image_storage = None

    app.include_router(auth_router)
    app.include_router(feishu_auth_router)
    app.include_router(feishu_offboarding_router)
    app.include_router(feishu_admin_router)
    app.include_router(mcp_tokens_router)
    app.include_router(products_router)
    app.include_router(stock_alerts_router)
    app.include_router(stock_overview_router)
    app.include_router(stock_phase_two_router)
    app.include_router(stock_alert_tasks_router)
    app.include_router(stock_replenishment_router)
    app.include_router(new_product_stocking_router)
    app.include_router(product_copywriting_router)
    app.include_router(product_goods_router)
    app.include_router(fine_table_router)
    app.include_router(images_router)
    app.include_router(import_export_router)
    app.include_router(inventory_router)
    app.include_router(purchase_order_details_router)
    app.include_router(inventory_sales_details_router)
    app.include_router(operation_logs_router)
    app.include_router(suppliers_router)
    app.include_router(warehouses_router)
    app.include_router(size_groups_router)
    app.include_router(color_barcodes_router)
    app.include_router(product_auxiliary_attributes_router)
    app.include_router(product_tags_router)
    app.include_router(scheduled_tasks_router)
    install_jinbankuai(app)
    app.add_middleware(AccessAuditMiddleware)
    _add_public_docs_routes(app)
    return app
