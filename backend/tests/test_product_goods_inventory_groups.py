from datetime import date
import re
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, event

from api.routes import product_goods as goods
from domain.inventory_schema import SUPPLIER_TABLE
from domain.jst_full_stock_schema import JST_FULL_STOCK_TABLE
from domain.jst_stock_snapshot_schema import JST_SIZE_STOCK_SNAPSHOT_TABLE, JST_STOCK_SUMMARY_SNAPSHOT_TABLE
from domain.product_goods_schema import PRODUCT_GOODS_OVERRIDES_TABLE
from domain.schema import PRODUCT_TABLES
from domain.vip_schema import JST_SIZE_STOCK_TABLE, JST_STOCK_SUMMARY_TABLE


BRAND = "cbanner_womens"
PRIMARY = "QM734520M17"
ALIASES = ("QM534520M17", "QY734520M17")
DAY = date(2026, 12, 22)


@pytest.fixture
def inventory_request(monkeypatch):
    engine = create_engine("sqlite://")
    event.listen(engine, "connect", lambda db, _: db.create_function("date_trunc", 2, lambda unit, value: value))
    event.listen(engine, "connect", lambda db, _: db.create_function("regexp_replace", 3, lambda value, pattern, replacement: re.sub(pattern, replacement, value)))
    archive = PRODUCT_TABLES[BRAND]
    for table in (archive, PRODUCT_GOODS_OVERRIDES_TABLE, SUPPLIER_TABLE, JST_FULL_STOCK_TABLE,
                  JST_SIZE_STOCK_TABLE, JST_STOCK_SUMMARY_TABLE, JST_SIZE_STOCK_SNAPSHOT_TABLE,
                  JST_STOCK_SUMMARY_SNAPSHOT_TABLE):
        table.create(engine)
    codes = [
        (PRIMARY, PRIMARY), (ALIASES[0], PRIMARY), (ALIASES[1], PRIMARY),
        (PRIMARY + "X", PRIMARY + "X"), ("A99991", "240-270"), ("B99991", "240-270"),
        ("OLD-A123", "ROOT123"), ("OLD-B123", "ROOT123"),
    ]
    with engine.begin() as conn:
        conn.execute(archive.insert(), [
            {"id": index, "sku": sku, "original_sku": original, "year": "2026",
             "source_workbook": "test", "source_sheet": "test", "source_row_number": str(index),
             "raw_payload": {}}
            for index, (sku, original) in enumerate(codes, 1)
        ])
        records = []
        for sku, stock, purchase, transit, available in [
            (PRIMARY, 7, 6, 342, -27), (ALIASES[0], 72, 0, 9, 71),
            (ALIASES[1], 630, 2, 39, 539), (PRIMARY + "X", 999, 0, 0, -2),
            ("A99991", 12, 0, 0, 12), ("B99991", 5, 0, 0, 5),
            ("OLD-A123", 8, 0, 0, 8),
        ]:
            for offset, size in enumerate(range(225, 251, 5)):
                def portion(quantity):
                    return quantity // 6 + int(offset < quantity % 6)
                index = len(records) + 1
                records.append({
                    "id": index, "product_code": sku + "172" + str(size), "size": str(size),
                    "sync_date": DAY, "source_workbook": "test", "source_sheet": "test",
                    "source_row_number": str(index), "actual_stock_qty": portion(stock),
                    "purchase_warehouse_stock_qty": portion(purchase), "purchase_in_transit_qty": portion(transit),
                    "return_in_transit_qty": portion(210) if sku == ALIASES[1] else 0,
                    "available_qty": portion(available),
                })
        conn.execute(JST_FULL_STOCK_TABLE.insert(), records)
        conn.execute(JST_SIZE_STOCK_TABLE.insert(), [
            {"id": 1, "product_code": "OLD-B123", "stock_qty": 4, "size": "35"},
            {"id": 2, "product_code": "OLD-A123", "stock_qty": 88, "size": "35"},
        ])
        conn.execute(JST_STOCK_SUMMARY_TABLE.insert(), {
            "id": 1, "stock_date": DAY.isoformat(), "product_code": "OLD-B123", "purchase_in_transit_qty": 3,
        })
        for index, (sku, stock, transit) in enumerate([
            (PRIMARY, 17, 304), (ALIASES[0], 95, 10), (ALIASES[1], 692, 46),
        ], 1):
            common = {"id": index, "snapshot_date": DAY, "product_code": sku, "source_workbook": "test",
                      "source_sheet": "test", "source_row_number": str(index)}
            conn.execute(JST_SIZE_STOCK_SNAPSHOT_TABLE.insert(), {**common, "size": "35", "stock_qty": stock})
            conn.execute(JST_STOCK_SUMMARY_SNAPSHOT_TABLE.insert(), {**common, "purchase_in_transit_qty": transit})
    monkeypatch.setattr(goods, "require_brand", lambda *args: None)
    monkeypatch.setattr(goods, "_product_goods_snapshot_dates", lambda *args, **kwargs: [DAY])
    goods.clear_product_goods_cache()
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        repository=SimpleNamespace(engine=engine), settings=SimpleNamespace(image_roots={}),
    )))
    try:
        yield request
    finally:
        goods.clear_product_goods_cache()
        engine.dispose()


def list_goods(request, **kwargs):
    parameters = dict(brand=BRAND, view="goods", query=None, platform=None, year=None,
                      filters=None, snapshot_date=None, page=1, page_size=50)
    parameters.update(kwargs)
    return goods.list_product_goods(request, **parameters)


def test_original_goods_stock_is_counted_once_even_across_pages(inventory_request):
    result = list_goods(inventory_request, query=PRIMARY)
    items = {item["goods_code"]: item for item in result["items"]}
    main = items[PRIMARY]
    assert (main["stock_total"], main["in_transit_total"], main["inventory_total"]) == (717, 600, 1317)
    assert sum(main["stock_by_size"].values()) == 717
    assert len(main["stock_by_size"]) == 6
    assert main["shortage_by_size"] == {}
    for alias in ALIASES:
        assert items[alias]["stock_total"] == 0
        assert items[alias]["inventory_owner_goods_code"] == PRIMARY
    assert list_goods(inventory_request, query=PRIMARY, page_size=1, page=2)["items"][0]["stock_total"] == 717
    assert items[PRIMARY + "X"]["stock_total"] == 999
    summary = list_goods(inventory_request, query=ALIASES[0], view="style_summary")
    assert sum(item["stock_total"] for item in summary["items"]) == 717


def test_historical_fallback_groups_same_date_and_risk_uses_net_availability(inventory_request):
    result = list_goods(inventory_request, query=PRIMARY, snapshot_date=DAY)
    main = next(item for item in result["items"] if item["goods_code"] == PRIMARY)
    assert (main["stock_total"], main["in_transit_total"], main["inventory_total"]) == (804, 360, 1164)
    with inventory_request.app.state.repository.engine.connect() as conn:
        archive = PRODUCT_TABLES[BRAND]
        risk = goods._shortage_risk_product_codes(conn, archive, brand=BRAND)
        assert PRIMARY not in risk
        assert not risk.intersection(ALIASES)
        assert PRIMARY + "X" in risk
        owners = goods._inventory_code_owners(conn, archive)
        assert owners["A99991"] == "A99991"
        assert owners["B99991"] == "B99991"
        assert owners["OLD-B123"] == "OLD-A123"
        stock = goods._grouped_inventory_payload(conn, ["OLD-A123"], owners)["OLD-A123"]
        assert stock["stock_total"] == 12
        assert stock["in_transit_total"] == 3
