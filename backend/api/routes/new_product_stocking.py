from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from openpyxl import Workbook

from api.excel_export import append_export_sheets
from api.page_access import feature_access
from api.routes.auth import user_has_permission
from api.routes.inventory import _stream_excel_workbook
from api.stock_product_images import add_stock_product_images
from domain.new_product_stocking import (BRAND, DECLINE_PERCENT, GROWTH_PERCENT, GROUP_LABELS,
                                         HOT_SELLING_DAYS, HOT_WEEKLY_SALES, NEW_PRODUCT_DAYS, NEXT_DAY_RATIO,
                                         RECENT_POSITIVE_DAYS, SEASON_CONTROL_DAYS, SPIKE_EXTRA_PAIRS, SPIKE_MULTIPLE, STOCKING_LOTS,
                                         THREE_DAY_MINIMUM, WEEKLY_MINIMUM)
from storage.new_product_stocking import load_new_product_stocking

router = APIRouter(prefix="/stock-alerts/new-product-stocking", tags=["存"])


@router.get("")
def get_new_product_stocking(request: Request, refresh: bool = False):
    report = load_new_product_stocking(request.app.state.repository, refresh=refresh)
    items = [dict(item) for item in report["items"]]
    add_stock_product_images(request, items, brand=BRAND)
    rules = {"new_product_days": NEW_PRODUCT_DAYS, "weekly_minimum": WEEKLY_MINIMUM,
             "three_day_minimum": THREE_DAY_MINIMUM, "stocking_lots": STOCKING_LOTS, "next_day_ratio": NEXT_DAY_RATIO,
             "recent_positive_days": RECENT_POSITIVE_DAYS, "spike_multiple": SPIKE_MULTIPLE, "spike_extra_pairs": SPIKE_EXTRA_PAIRS,
             "growth_percent": GROWTH_PERCENT, "decline_percent": DECLINE_PERCENT, "hot_weekly_sales": HOT_WEEKLY_SALES,
             "hot_selling_days": HOT_SELLING_DAYS, "season_control_days": SEASON_CONTROL_DAYS}
    return JSONResponse({**report, "items": items, "rules": rules}, headers={"Cache-Control": "no-store"})


@router.get("/export")
def export_new_product_stocking(request: Request):
    user = getattr(request.state, "current_user", None)
    if not user_has_permission(user, "product.export") and feature_access(user, "/stock-alerts/new-product-stocking", "export") != "allow":
        raise HTTPException(403, "没有商品导出权限")
    report = load_new_product_stocking(request.app.state.repository)
    if not report["ready"]:
        raise HTTPException(409, "备货数据尚未就绪，请先查看页面上的数据提示")
    workbook = Workbook(write_only=True)
    for group, label in GROUP_LABELS.items():
        items = [item for item in report["items"] if item["group"] == group]
        sizes = sorted({size["name"] for item in items for size in item["sizes"]},
                       key=lambda size: (int(size) if size.isascii() and size.isdecimal() else float("inf"), size))
        headers = ["完整色号", "原始货号", "颜色", "商品等级", "补单类型", "年份", "季节", "主款式", "上市日期",
                   "渠道 / 店铺", "销售生命周期", "近7天净销量", "近3天净销量", "最新日净销量", "可售库存", "采购在途",
                   "备货需求", "库存覆盖", "需求缺口", *sizes,
                   "建议备货数量", "判断依据", "日销截止", "库存日期"]
        rows = ([item["sku"], item["original_sku"], item["color"], item["level"], label, item["year"], item["season"],
                 item["main_style"], item["launch_date"], "、".join(item["shops"]), item["lifecycle"], item["sales_7"], item["sales_3"],
                 item["sales_1"], item["available"], item["in_transit"], item["demand"], item["coverage"], item["shortage"],
                 *(item["suggested_by_size"].get(size) for size in sizes), item["suggested_quantity"], item["reason"],
                 report["sales_end"], report["stock_date"]] for item in items)
        append_export_sheets(workbook, label, headers, rows)
    return _stream_excel_workbook(workbook, f"伊伴新品提前备货_{report['sales_end']}.xlsx")
