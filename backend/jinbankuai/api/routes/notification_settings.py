"""Read and update the signed-in user's own notification subscriptions."""

from datetime import datetime, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from api.feishu_config import feishu_config
from jinbankuai.api.routes.auth import require_business_session
from jinbankuai.api.schemas import ApiResponse
from jinbankuai.config import get_settings
from jinbankuai.domain.notifications import DeliveryMode, NotificationPreferences, RECOMMENDED, delivery_mode, notification_recipient
from jinbankuai.storage.db import get_db
from jinbankuai.storage.jinbankuai_repository import get_style, is_pending_style_no
from jinbankuai.storage.models import JbkNotificationPreference, JbkStyle
from jinbankuai.storage.notification_settings import SettingsConflict, UnknownWatchedStyle, save_preferences, style_rows

router = APIRouter(prefix="/notification-settings")


class NotificationSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: Annotated[int, Field(strict=True, ge=0)]
    expected_open_id: Annotated[str, Field(min_length=1, max_length=64)]
    preferences: NotificationPreferences


class NotificationStyle(BaseModel):
    style_id: int
    style_no: str
    permanent_style_id: str | None
    is_archived: bool


class NotificationSettingsView(BaseModel):
    revision: int
    preferences: NotificationPreferences
    preset: NotificationPreferences
    watched_styles: list[NotificationStyle]
    delivery_mode: DeliveryMode


def _style_option(style: JbkStyle) -> NotificationStyle:
    return NotificationStyle(style_id=style.id, style_no=style.style_no,
                             permanent_style_id=style.permanent_style_id,
                             is_archived=not is_pending_style_no(style.style_no))


def _view(db: Session, row: JbkNotificationPreference | None, request: Request,
          actor: dict) -> NotificationSettingsView:
    prefs = NotificationPreferences.model_validate(row.preferences) if row else NotificationPreferences()
    styles = style_rows(db, {watch.style_id for watch in prefs.watches})
    return NotificationSettingsView(
        revision=row.revision if row else 0,
        preferences=prefs,
        preset=RECOMMENDED,
        watched_styles=[_style_option(styles[watch.style_id]) for watch in prefs.watches if watch.style_id in styles],
        delivery_mode=_delivery_mode(request, actor),
    )


def _delivery_mode(request: Request, actor: dict) -> DeliveryMode:
    settings = get_settings()
    if settings.jinbankuai_schema != "jinbankuai":
        return "test"
    if actor["identity_provider"] == "legacy":
        return delivery_mode(settings)
    if actor["identity_provider"] == "hede" and feishu_config(request.app.state.settings):
        return delivery_mode(settings, hede=True)
    return "paused"


@router.get("", response_model=ApiResponse[NotificationSettingsView], summary="个人飞书通知设置")
def read_settings(request: Request, user: dict = Depends(require_business_session), db: Session = Depends(get_db)):
    return ApiResponse(data=_view(db, db.get(JbkNotificationPreference, notification_recipient(user)), request, user))


@router.put("", response_model=ApiResponse[NotificationSettingsView], summary="保存个人飞书通知设置")
def update_settings(body: NotificationSettingsUpdate, request: Request, user: dict = Depends(require_business_session),
                    db: Session = Depends(get_db)):
    if user["open_id"] != body.expected_open_id:
        raise HTTPException(409, "当前登录账号已切换，请重新打开通知设置")
    try:
        row = save_preferences(db, notification_recipient(user), body.revision, body.preferences,
                               datetime.now(timezone.utc), assignee_id=user["open_id"])
    except SettingsConflict:
        raise HTTPException(409, "通知设置已在其他窗口更新，请重新加载") from None
    except UnknownWatchedStyle:
        raise HTTPException(422, "有款已移除，请从订阅中移除后再保存") from None
    db.commit()
    return ApiResponse(data=_view(db, row, request, user))


@router.get("/style", response_model=ApiResponse[NotificationStyle], summary="按款号或永久身份号查找订阅款")
def find_watch_style(style_no: Annotated[str, Query(min_length=1, max_length=64)], db: Session = Depends(get_db)):
    reference = style_no.strip()
    try:
        reference = str(UUID(reference))
    except ValueError:
        pass
    style = get_style(db, reference)
    if style is None:
        style = db.scalar(select(JbkStyle).where(func.upper(JbkStyle.style_no) == reference.upper())
                          .order_by(JbkStyle.id).limit(1))
    if style is None:
        raise HTTPException(404, "未找到该款，请核对完整款号或永久身份号")
    return ApiResponse(data=_style_option(style))
