from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook
from sqlalchemy import Integer, MetaData, create_engine, event
from sqlalchemy.pool import StaticPool

from api.routes import import_export, products
from domain.product_defaults import BARCODE_COLOR_SIZE_RULE, BARCODE_SIZE_RULE
from domain.schema import PRODUCT_ARCHIVE_TABLES, build_product_archive_table
from domain.size_group_schema import SIZE_GROUP_ITEMS_TABLE, SIZE_GROUPS_TABLE
from domain.stock_alerts import ArchiveMatcher
from storage.product_repository import ProductRepository


@pytest.fixture
def client(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    event.listen(engine, "connect", lambda db, _: db.create_function("date_trunc", 2, lambda _, value: value))
    table = build_product_archive_table(PRODUCT_ARCHIVE_TABLES["eblan"].name, metadata=MetaData())
    table.c.id.type = Integer()
    table.create(engine)
    SIZE_GROUPS_TABLE.create(engine)
    SIZE_GROUP_ITEMS_TABLE.create(engine)
    with engine.begin() as conn:
        conn.execute(SIZE_GROUPS_TABLE.insert().values(id=1, name="女鞋尺码组220-250"))
        conn.execute(SIZE_GROUP_ITEMS_TABLE.insert().values(size_group_id=1, size_name="36", barcode="230"))

    repository = object.__new__(ProductRepository)
    repository.engine = engine
    monkeypatch.setattr(repository, "product_identity_id", lambda *args, **kwargs: None)
    monkeypatch.setattr(import_export, "get_image_matcher", lambda *_: None)
    for module in (products, import_export):
        monkeypatch.setattr(module, "write_operation_log", Mock())
    app = FastAPI()
    app.state.settings = SimpleNamespace(image_roots={})
    app.state.repository = repository
    app.state.inventory_repository = Mock()
    app.include_router(products.router)
    app.include_router(import_export.router)
    try:
        with TestClient(app) as client:
            yield client
    finally:
        engine.dispose()


def import_rule(client, header, code, rule):
    workbook = Workbook()
    workbook.active.append([header, "颜色", "颜色代码", "条码构成逻辑"])
    workbook.active.append([code, "白色", "24", rule])
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()
    response = client.post("/import", params={"brand": "eblan"}, files={"file": ("商品.xlsx", buffer.getvalue())})
    assert response.status_code == 200, response.text
    return response.json()


def test_page_rule_survives_reload_and_barcode_queries_until_excel_reimport(client):
    sku = "ZT-E1410124-H07"
    payload = {"sku": sku, "original_sku": "ZT-E1410124", "color": "白色", "color_code": "24",
               "size_range": "女鞋尺码组220-250"}
    created = client.post("/products", json={"brand": "eblan", "payload": payload})
    assert created.status_code == 200, created.text
    item = created.json()["item"]
    assert item["barcode_build_rule"] == BARCODE_COLOR_SIZE_RULE
    url = f"/products/eblan/{item['id']}"

    def barcode():
        response = client.get("/products/barcodes", params={"brand": "eblan", "query": sku})
        assert response.status_code == 200, response.text
        return response.json()["items"][0]["barcode"]

    assert barcode() == sku + "24230"
    for changes in ({"barcode_build_rule": BARCODE_SIZE_RULE}, {"remark": "只改备注"}):
        saved = client.put(url, json={"brand": "eblan", "payload": {**payload, **changes}})
        assert saved.status_code == 200, saved.text
        assert saved.json()["item"]["barcode_build_rule"] == BARCODE_SIZE_RULE
    reopened = client.get(url).json()
    assert reopened["barcode_build_rule"] == BARCODE_SIZE_RULE
    assert barcode() == sku + "230"
    matcher = ArchiveMatcher([reopened], {payload["size_range"]: {"230"}})
    assert matcher.resolve(sku + "230") == ("eblan", item["id"])
    assert matcher.resolve(sku + "24230") is None

    assert import_rule(client, "货号", sku, BARCODE_SIZE_RULE)["updated"] == 1
    assert client.get(url).json()["barcode_build_rule"] == BARCODE_COLOR_SIZE_RULE
    assert barcode() == sku + "24230"


def test_excel_applies_kt_rule_to_the_actual_sku_when_matching_original_sku(client):
    payload = {"sku": "KT-1", "original_sku": "STYLE-1", "color_code": "24", "barcode_build_rule": BARCODE_COLOR_SIZE_RULE}
    created = client.post("/products", json={"brand": "eblan", "payload": payload})
    assert created.status_code == 200, created.text
    item = created.json()["item"]
    assert item["barcode_build_rule"] == BARCODE_COLOR_SIZE_RULE
    assert import_rule(client, "原始货号", "STYLE-1", BARCODE_COLOR_SIZE_RULE)["updated"] == 1
    assert client.get(f"/products/eblan/{item['id']}").json()["barcode_build_rule"] == BARCODE_SIZE_RULE


@pytest.mark.parametrize("excel_rule", [BARCODE_SIZE_RULE, None])
def test_excel_overrides_rule_for_new_products_too(client, excel_rule):
    assert import_rule(client, "货号", "EB-1", excel_rule)["created"] == 1
    saved = client.app.state.repository.find_by_sku("eblan", "EB-1")
    assert saved["barcode_build_rule"] == BARCODE_COLOR_SIZE_RULE
