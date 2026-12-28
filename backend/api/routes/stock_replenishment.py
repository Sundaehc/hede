"""Replenishment estimates and independently maintained brand and supplier rules."""
import logging
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from api.brand_access import require_brand
from api.operation_log_utils import write_operation_log
from api.page_access import feature_access, page_access
from api.routes.auth import user_has_permission
from api.routes.stock_alerts import _validate_brand
from api.stock_product_images import add_stock_product_images
from domain.brand_grading import GRADES
from domain.stock_brand_rules import BRANDS, GROUPS
from domain.stock_portfolio import replenishment_block
from domain.stock_replenishment import evaluate_replenishment, select_replenishment, valid_manual_allocation
from storage.stock_alert_rules import RuleConflict
from storage.stock_brand_rules import read_brand_rules
from storage.stock_replenishment_facts import load_replenishment_facts, supplier_catalog

router = APIRouter(prefix="/stock-alerts/replenishment", tags=["存"])
logger = logging.getLogger(__name__)
PAGE = "/stock-alerts/replenishment"


@router.get("")
def list_replenishment(request: Request, brand: str = Query(min_length=1, max_length=100),
    supplier: str = Query(default="", max_length=200), query: str = Query(default="", max_length=200),
    status: Literal["suggested", "pending", "all"] = "suggested", window_days: int = 30,
    grade: str = Query(default="", max_length=12),
    deduct_transit: bool = False, page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100), refresh: bool = False):
    require_brand(request, "/stock-alerts/replenishment", brand)
    _validate_brand(request, brand)
    grades = GRADES.get(brand, ("切货", "滞销", "动销", "爆款", "未分级", "待核对") if brand == "smiley" else ())
    if grade and grade not in grades:
        raise HTTPException(422, "请选择当前品牌的商品分级")
    if window_days not in {7, 15, 30}:
        raise HTTPException(status_code=400, detail="销量统计天数请选择 7、15 或 30 天")
    state = request.app.state
    brand_rules = read_brand_rules(getattr(state, "stock_brand_rules", None), brand)
    facts = load_replenishment_facts(state.repository, brand, window_days=window_days, refresh=refresh,
                                     allocation_rules=brand_rules if brand in GRADES else None)
    operating = getattr(state, "stock_operating", None)
    decisions = operating.decisions(brand) if operating else {}
    blocked = {item["id"]: reason for item in facts["items"]
               if (reason := replenishment_block(item["id"], decisions))}
    result = select_replenishment(facts, state.stock_replenishment_rules.list_rules(brand), blocked=blocked,
        supplier=supplier, query=query, grade=grade, status=status,
        page=page, page_size=page_size, deduct_transit=deduct_transit, brand_rules=brand_rules)
    result["brand_rules"] = brand_rules
    if operating and brand in BRANDS and result["items"]:
        saved = operating.replenishment_allocations(brand, [item["id"] for item in result["items"]])
        for item in result["items"]:
            record = saved.get(item["id"])
            if not record:
                continue
            item["allocation_version"] = record["version"]
            if (record["stock_date"] == facts["stock_date"] and record["sales_end"] == facts["sales_end"]
                    and valid_manual_allocation(item, record["sizes"])):
                item["manual_allocation"] = record["sizes"]
    add_stock_product_images(request, result["items"], brand=brand)
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


class AllocationWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    brand: str = Field(min_length=1, max_length=100)
    product_id: int = Field(strict=True, gt=0)
    stock_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    sales_end: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    window_days: Literal[7, 15, 30] = 30
    version: int = Field(strict=True, ge=0, le=2_147_483_646)
    sizes: Annotated[dict[Annotated[str, Field(min_length=1, max_length=80)],
                          Annotated[int, Field(strict=True, ge=0, le=1_000_000)]], Field(max_length=100)] | None
    verified: bool = False


@router.put("/allocation")
def save_allocation(request: Request, body: AllocationWrite):
    require_brand(request, PAGE, body.brand)
    user = getattr(request.state, "current_user", None) or {}
    view = page_access(user, PAGE)
    access = feature_access(user, PAGE, "allocation")
    if (view == "deny" or (view != "allow" and not user_has_permission(user, "product.view"))
            or access == "deny" or (access != "allow" and not user_has_permission(user, "product.manage"))):
        raise HTTPException(403, "没有手动修改补单配码权限")
    _validate_brand(request, body.brand)
    if body.brand not in BRANDS:
        raise HTTPException(422, "该品牌未启用品牌配码")
    state = request.app.state
    rules = read_brand_rules(getattr(state, "stock_brand_rules", None), body.brand)
    facts = load_replenishment_facts(state.repository, body.brand,
        window_days=body.window_days, allocation_rules=rules if body.brand in GRADES else None)
    item = next((row for row in facts["items"] if row["id"] == body.product_id), None)
    if (item is None or body.stock_date != facts["stock_date"] or body.sales_end != facts["sales_end"]
            or replenishment_block(body.product_id, state.stock_operating.decisions(body.brand))):
        raise HTTPException(409, "商品或补货快照已变化，请刷新后重试")
    if body.sizes is not None:
        plan = evaluate_replenishment(item, None, brand_rules=rules)
        if not valid_manual_allocation(plan, body.sizes):
            raise HTTPException(422, "请按当前尺码填写，补单合计不得超过整款试算量，且各码须覆盖订单欠货量")
        if plan.get("preview_allocation") and not body.verified:
            raise HTTPException(422, "请先核实正常齐码销售日")
    try:
        record = state.stock_operating.save_replenishment_allocation(
            body.brand, body.product_id, body.version, user["id"],
            stock_date=body.stock_date, sales_end=body.sales_end, sizes=body.sizes)
    except RuleConflict as error:
        raise HTTPException(409, str(error)) from error
    try:
        write_operation_log(request, module="inventory", action="stock_replenishment_allocation_update",
            entity_type="stock_planning", entity_label=f"{body.brand}/{item['sku']}",
            summary="恢复系统配码" if body.sizes is None else "手动修改补单配码",
            after_data={**body.model_dump(), "version": record["version"]})
    except Exception:
        logger.exception("Replenishment allocation saved, but operation log could not be written")
    return {"version": record["version"], "sizes": record["sizes"]}


class BrandRuleWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    brand: str = Field(min_length=1, max_length=100)
    version: int = Field(strict=True, ge=0, le=2_147_483_646)
    values: dict[str, object] = Field(max_length=100)


def _brand_access(request, brand):
    user = getattr(request.state, "current_user", None)
    page = "/stock-alerts/replenishment"
    view = page_access(user, page)
    if view == "deny" or (view != "allow" and not user_has_permission(user, "product.view")):
        raise HTTPException(403, "没有补货建议的访问权限")
    if brand not in BRANDS:
        raise HTTPException(422, "该品牌未启用品牌规则")
    _validate_brand(request, brand)
    access = feature_access(user, page, "rules")
    return access == "allow" or (access is None and user_has_permission(user, "product.manage"))


def _brand_response(record, can_edit):
    brand = record["brand"]
    return {**record, "label": BRANDS[brand], "groups": GROUPS[brand], "can_edit": can_edit}


@router.get("/brand-rules")
def get_brand_rules(request: Request, brand: str = Query(min_length=1, max_length=100)):
    require_brand(request, "/stock-alerts/replenishment", brand)
    can_edit = _brand_access(request, brand)
    record = request.app.state.stock_brand_rules.get(brand)
    return _brand_response(record, can_edit)


@router.put("/brand-rules")
def save_brand_rules(request: Request, body: BrandRuleWrite):
    require_brand(request, "/stock-alerts/replenishment", body.brand)
    if not _brand_access(request, body.brand):
        raise HTTPException(403, "没有维护补货规则权限")
    user = request.state.current_user
    try:
        record = request.app.state.stock_brand_rules.save(**body.model_dump(), user_id=user.get("id"))
    except RuleConflict as error:
        raise HTTPException(409, str(error)) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    try:
        write_operation_log(request, module="inventory", action="stock_brand_rule_update",
                            entity_type="stock_brand_rule", entity_label=BRANDS[body.brand],
                            summary=f"更新{BRANDS[body.brand]}分级、补货和配码规则（版本 {record['version']}）",
                            after_data={"brand": body.brand, "version": record["version"], "values": record["values"]})
    except Exception:
        logger.exception("Brand rules saved but operation log could not be written")
    return _brand_response(record, True)


@router.get("/rules")
def get_replenishment_rules(request: Request, brand: str = Query(min_length=1, max_length=100),
    supplier: str = Query(min_length=1, max_length=200)):
    require_brand(request, "/stock-alerts/replenishment", brand)
    _validate_brand(request, brand)
    catalog = supplier_catalog(request.app.state.repository, brand)
    if supplier not in catalog:
        raise HTTPException(status_code=400, detail="该供应商未关联当前品牌的有效商品")
    rule = request.app.state.stock_replenishment_rules.list_rules(brand).get(supplier)
    public = {key: rule[key] for key in ("lead_days", "min_order_qty", "cover_days", "size_ratios", "version")} if rule else None
    return JSONResponse({"rule": public, "groups": catalog[supplier]}, headers={"Cache-Control": "no-store"})


class ReplenishmentRuleWrite(BaseModel):
    brand: str = Field(min_length=1, max_length=100)
    supplier: str = Field(min_length=1, max_length=200)
    lead_days: int = Field(ge=0, le=365)
    min_order_qty: int = Field(ge=1, le=1000000)
    cover_days: int = Field(ge=1, le=365)
    size_ratios: dict[str, dict[str, Annotated[int, Field(strict=True, ge=0, le=10000)]]] = Field(max_length=100)
    version: int = Field(ge=0)


@router.put("/rules")
def save_replenishment_rules(request: Request, body: ReplenishmentRuleWrite):
    require_brand(request, "/stock-alerts/replenishment", body.brand)
    _validate_brand(request, body.brand)
    catalog = supplier_catalog(request.app.state.repository, body.brand)
    groups = catalog.get(body.supplier)
    if groups is None:
        raise HTTPException(status_code=400, detail="该供应商未关联当前品牌的有效商品")
    for group, ratios in body.size_ratios.items():
        sizes = groups.get(group)
        if not sizes or set(ratios) != {size["name"] for size in sizes}:
            raise HTTPException(status_code=400, detail=f"尺码组“{group}”已变动或配比不完整，请刷新后重新填写")
        if any(isinstance(value, bool) or not 0 <= value <= 10000 for value in ratios.values()) or not any(ratios.values()):
            raise HTTPException(status_code=400, detail=f"尺码组“{group}”配比须为 0–10000 的整数，至少一个尺码大于 0")
    user = getattr(request.state, "current_user", None) or {}
    try:
        request.app.state.stock_replenishment_rules.save(**body.model_dump(), user_id=user.get("id"))
    except RuleConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    try:
        write_operation_log(request, module="inventory", action="replenishment_rule_update", entity_type="replenishment_rule",
            entity_label=f"{body.brand}/{body.supplier}", summary="更新供应商补货规则（供应商合计起订量）",
            after_data={**body.model_dump(mode="json"), "version": body.version + 1})
    except Exception:
        logger.exception("Replenishment rule saved, but operation log could not be written")
    return {"message": "补货规则已保存"}
