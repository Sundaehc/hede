from fastapi import Depends, FastAPI, Request
from sqlalchemy import text

from api.feishu_config import feishu_config
from jinbankuai.access_catalog import PREFIX
from jinbankuai.api.oplog import OperationLogMiddleware
from jinbankuai.api.routes import buyer_owners, jinbankuai, notification_settings, purchase_requests
from jinbankuai.api.routes.auth import require_business_session, session_access
from jinbankuai.api.schemas import ApiResponse
from jinbankuai.config import get_settings
from jinbankuai.domain.notifications import delivery_mode
from jinbankuai.storage.db import get_engine
from jinbankuai.storage.models import SCHEMA


def install(app: FastAPI) -> None:
    dependencies = [Depends(require_business_session)]
    app.include_router(jinbankuai.router, prefix=PREFIX, tags=["进板块"], dependencies=dependencies)
    app.include_router(notification_settings.router, prefix=PREFIX, tags=["进板块"], dependencies=dependencies)
    app.include_router(buyer_owners.router, prefix=PREFIX, tags=["进板块"], dependencies=dependencies)
    app.include_router(purchase_requests.router, prefix=PREFIX, tags=["进板块"], dependencies=dependencies)
    app.add_middleware(OperationLogMiddleware)
    app.get(f"{PREFIX}/session", tags=["进板块"])(_session)
    app.get(f"{PREFIX}/status", tags=["进板块"], dependencies=dependencies)(_status)


def _session(actor: dict = Depends(require_business_session)):
    return ApiResponse(data={
        "open_id": actor["open_id"] or "",
        "name": actor["name"],
        "avatar_url": actor["avatar_url"],
        **session_access(actor),
    })


def _status(request: Request):
    from jinbankuai.sync_scheduler import get_sync_health, restore_sync_health

    settings = get_settings()
    with get_engine().connect() as connection:
        revision = connection.scalar(text(f'SELECT version_num FROM "{SCHEMA}".alembic_version'))
    restore_sync_health()
    return ApiResponse(data={
        "status": "ok" if revision == "20261218_0041" else "degraded",
        "migration": revision,
        "write_enabled": settings.jinbankuai_write_enabled,
        "sync_enabled": settings.jinbankuai_sync_enabled,
        "sync_health": get_sync_health(),
        "notification_delivery": delivery_mode(settings, hede=feishu_config(request.app.state.settings) is not None),
    })
