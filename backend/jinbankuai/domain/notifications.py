"""Personal notification settings and the per-recipient delivery schedule."""

from datetime import datetime, time, timedelta, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from jinbankuai.config import Settings
from jinbankuai.domain.flow import NODE_BY_NO

CHINA_TIME = timezone(timedelta(hours=8), "Asia/Shanghai")
DIGEST_WINDOW = timedelta(minutes=30)
MAX_WATCHES = 100
DeliveryMode = Literal["live", "paused", "test"]
DigestTime = Annotated[str, Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")]
LeadHours = Annotated[int, Field(strict=True, ge=1, le=720)]


class NodeWatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    style_id: Annotated[int, Field(strict=True, gt=0, le=2**63 - 1)]
    node_nos: Annotated[list[str], Field(min_length=1, max_length=len(NODE_BY_NO))]

    @model_validator(mode="after")
    def validate_nodes(self):
        if any(no not in NODE_BY_NO for no in self.node_nos) or len(set(self.node_nos)) != len(self.node_nos):
            raise ValueError("请选择不同的有效流程节点")
        return self


class NotificationPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    daily_time: DigestTime | None = None
    new_tasks: bool = False
    due_before_hours: LeadHours | None = None
    watches: Annotated[list[NodeWatch], Field(max_length=MAX_WATCHES)] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_rules(self):
        if len({watch.style_id for watch in self.watches}) != len(self.watches):
            raise ValueError("同一个款只能添加一次，可以为它选择多个节点")
        if self.enabled and not (self.daily_time or self.new_tasks or self.due_before_hours or self.watches):
            raise ValueError("开启通知时请至少选择一项订阅")
        return self


RECOMMENDED = NotificationPreferences(enabled=True, daily_time="09:00", new_tasks=True, due_before_hours=24)


def delivery_mode(settings: Settings, *, hede: bool = False) -> DeliveryMode:
    if settings.jinbankuai_schema != "jinbankuai":
        return "test"
    if not (settings.jinbankuai_personal_notifications_enabled
            and (hede or settings.jbk_feishu_app_id.strip() and settings.jbk_feishu_app_secret.strip())):
        return "paused"
    return "live"


def hede_recipient_id(key: str) -> int | None:
    if key.startswith("hede-user:") and (value := key.removeprefix("hede-user:")).isascii() and value.isdecimal():
        return int(value)
    return None


def notification_recipient(actor: dict) -> str:
    if actor["identity_provider"] == "hede":
        return f"hede-user:{actor['main_user']['id']}"
    return actor["open_id"]


def digest_slot(day_time: str, now: datetime) -> datetime:
    return datetime.combine(now.astimezone(CHINA_TIME).date(), time.fromisoformat(day_time), CHINA_TIME)


def next_digest(day_time: str, now: datetime) -> datetime:
    slot = digest_slot(day_time, now)
    if slot <= now:
        slot += timedelta(days=1)
    return slot.astimezone(timezone.utc)
