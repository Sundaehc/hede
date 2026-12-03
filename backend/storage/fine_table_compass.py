"""Shared 罗盘 metric lookup for the fine table and stock reports."""
from sqlalchemy import func, select

from domain.vip_schema import VIP_DAILY_TABLE

COMPASS_REPORT_TYPE = "罗盘"
COMPASS_PERIODS = ("1d", "3d", "7d", "30d")


def daily_report_recency():
    daily = VIP_DAILY_TABLE.c
    return daily.report_end_date.desc(), daily.updated_at.desc(), daily.id.desc()


def compass_metric_column(sku_column, field: str):
    daily = VIP_DAILY_TABLE.c
    values = []
    for period in COMPASS_PERIODS:
        latest = (select(daily[field])
                  .where(daily.goods_code == sku_column, daily.report_type == COMPASS_REPORT_TYPE, daily.period == period)
                  .order_by(*daily_report_recency()).limit(1)
                  .correlate_except(VIP_DAILY_TABLE).scalar_subquery())
        # Choose the latest row first, then move to the next period if it is blank.
        values.append(func.nullif(latest, ""))
    return func.coalesce(*values)
