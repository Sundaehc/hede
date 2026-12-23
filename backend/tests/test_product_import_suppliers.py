import io
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook
from sqlalchemy import Integer, MetaData, create_engine, event, select
from sqlalchemy.pool import StaticPool

from api.routes import import_export
from domain.inventory_schema import SUPPLIER_TABLE
from domain.schema import PRODUCT_ARCHIVE_TABLES, build_product_archive_table
from domain.sources import LEE_COOPER_BRAND
from storage.product_repository import ProductRepository
from transform.rows import build_admin_record


SUPPLIER = "梵几（Lee Cooper）"
OTHER = "测试工厂（Lee Cooper）"
SKU = "LCQBCA7271005D01"


@pytest.fixture
def archive(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    event.listen(engine, "connect", lambda db, _: db.create_function("date_trunc", 2, lambda _, value: value))
    SUPPLIER_TABLE.create(engine)
    repository = object.__new__(ProductRepository)
    repository.engine = engine
    repository._manual_product_tables = {}
    monkeypatch.setattr(repository, "_manual_brand", lambda brand: (
        {"product_table_name": "lee_cooper_products"} if brand == LEE_COOPER_BRAND else None
    ))
    monkeypatch.setattr(repository, "product_identity_id", lambda *args, **kwargs: None)
    for name in ("lee_cooper_products", PRODUCT_ARCHIVE_TABLES["eblan"].name):
        table = build_product_archive_table(name, metadata=MetaData())
        table.c.id.type = Integer()
        table.create(engine)
    with engine.begin() as connection:
        connection.execute(SUPPLIER_TABLE.insert(), [
            {"id": 1, "brand": LEE_COOPER_BRAND, "name": SUPPLIER},
            {"id": 2, "brand": LEE_COOPER_BRAND, "name": OTHER},
            {"id": 3, "brand": "eblan_womens", "name": "梵几（伊伴女鞋）"},
            {"id": 4, "brand": "eblan", "name": "伊伴男鞋厂"},
        ])
    monkeypatch.setattr(import_export, "get_image_matcher", lambda *_: None)
    log = Mock()
    monkeypatch.setattr(import_export, "write_operation_log", log)
    app = FastAPI()
    app.state.repository = repository
    app.include_router(import_export.router)

    def upload(rows, *, brand=LEE_COOPER_BRAND, supplier_header="供应商名", sku_header="货号"):
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "商品资料"
        sheet.append([sku_header, "颜色", "颜色代码", "条码构成逻辑", supplier_header])
        for sku, supplier in rows:
            sheet.append([sku, "黑色", "B01", "货号+尺码", supplier])
        buffer = io.BytesIO()
        workbook.save(buffer)
        workbook.close()
        return client.post("/import", params={"brand": brand}, files={"file": ("商品.xlsx", buffer.getvalue())})

    def seed(name):
        return repository.create_product(LEE_COOPER_BRAND, build_admin_record(LEE_COOPER_BRAND, {
            "sku": SKU, "original_sku": "ORIG-01", "supplier_name": name, "remark": "保留备注",
        }))

    try:
        with TestClient(app) as client:
            yield SimpleNamespace(repository=repository, upload=upload, seed=seed, log=log)
    finally:
        engine.dispose()


@pytest.mark.parametrize("header", ["供应商名", "供应商", "supplier_name"])
def test_rejects_all_unknown_or_wrong_brand_suppliers_before_writing(archive, header):
    original = archive.seed("梵几")
    response = archive.upload([
        ("NEW", SUPPLIER), (SKU, "梵几"), ("WRONG", "梵几（伊伴女鞋）"), ("SHORT", "梵几(Lee Cooper)"),
    ], supplier_header=header)
    assert response.status_code == 400
    detail = response.json()["detail"]
    assert detail["code"] == "product_validation"
    assert detail["total"] == 3
    assert "本次未导入任何数据" in detail["message"]
    assert [(e["row_number"], e["product_code"]) for e in detail["errors"]] == [(3, SKU), (4, "WRONG"), (5, "SHORT")]
    assert "不存在“梵几”" in detail["errors"][0]["reason"]
    assert "梵几（伊伴女鞋）" in detail["errors"][1]["reason"]
    assert archive.repository.find_by_sku(LEE_COOPER_BRAND, "NEW") is None
    assert archive.repository.get_product(LEE_COOPER_BRAND, original["id"])["last_imported_at"] is None
    with archive.repository.engine.connect() as connection:
        assert set(connection.scalars(select(SUPPLIER_TABLE.c.name))) == {
            SUPPLIER, OTHER, "梵几（伊伴女鞋）", "伊伴男鞋厂",
        }


@pytest.mark.parametrize("old", ["梵几", "梵几（伊伴女鞋）", None, SUPPLIER])
def test_reimport_corrects_missing_or_invalid_supplier_on_same_product(archive, old):
    original = archive.seed(old)
    response = archive.upload([(SKU, f" {SUPPLIER} "), ("NEW", SUPPLIER)])
    assert response.status_code == 200, response.text
    assert response.json()["updated"] == response.json()["created"] == 1
    assert response.json()["supplier_corrections"] == int(old != SUPPLIER)
    logged = archive.log.call_args.kwargs["after_data"]["updated_items"][0]
    if old != SUPPLIER:
        assert logged["supplier_name"] == {"before": old, "after": SUPPLIER}
        assert "供应商变更 1 条" in response.json()["message"]
    else:
        assert "supplier_name" not in logged
        assert "供应商变更" not in response.json()["message"]
    saved = archive.repository.get_product(LEE_COOPER_BRAND, original["id"])
    assert saved["supplier_name"] == saved["raw_payload"]["supplier_name"] == SUPPLIER
    assert saved["remark"] == "保留备注"
    assert saved["last_imported_at"] is not None
    assert archive.repository.find_by_sku(LEE_COOPER_BRAND, "NEW")["supplier_name"] == SUPPLIER


def test_reimport_can_correct_by_original_sku_and_leave_supplier_blank(archive):
    original = archive.seed("梵几")
    response = archive.upload([("ORIG-01", SUPPLIER)], sku_header="原始货号")
    assert response.status_code == 200, response.text
    assert response.json()["updated"] == 1
    assert archive.upload([(SKU, "  ")]).status_code == 200
    saved = archive.repository.get_product(LEE_COOPER_BRAND, original["id"])
    assert saved["sku"] == SKU
    assert saved["supplier_name"] == SUPPLIER


@pytest.mark.parametrize(("header", "code"), [("货号", SKU), ("原始货号", "ORIG-01")])
def test_reimport_replaces_valid_supplier_and_logs_change_only_once(archive, header, code):
    original = archive.seed(SUPPLIER)
    response = archive.upload([(code, OTHER)], sku_header=header)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["created"] == 0
    assert result["updated"] == result["supplier_corrections"] == 1
    assert "供应商变更 1 条" in result["message"]
    saved = archive.repository.get_product(LEE_COOPER_BRAND, original["id"])
    assert saved["sku"] == SKU
    assert saved["supplier_name"] == saved["raw_payload"]["supplier_name"] == OTHER
    assert saved["remark"] == "保留备注"
    log = archive.log.call_args.kwargs
    assert "供应商变更 1 条" in log["summary"]
    assert log["after_data"]["updated_items"][0]["supplier_name"] == {"before": SUPPLIER, "after": OTHER}

    repeated = archive.upload([(code, OTHER)], sku_header=header)
    assert repeated.status_code == 200
    assert repeated.json()["supplier_corrections"] == 0
    assert "supplier_name" not in archive.log.call_args.kwargs["after_data"]["updated_items"][0]


def test_wrong_brand_supplier_prevents_valid_replacement_in_same_file(archive):
    original = archive.seed(SUPPLIER)
    response = archive.upload([(SKU, OTHER), ("NEW", "梵几（伊伴女鞋）")])
    assert response.status_code == 400
    errors = response.json()["detail"]["errors"]
    assert [(e["row_number"], e["product_code"]) for e in errors] == [(3, "NEW")]
    assert archive.repository.get_product(LEE_COOPER_BRAND, original["id"])["supplier_name"] == SUPPLIER
    assert archive.repository.find_by_sku(LEE_COOPER_BRAND, "NEW") is None
    archive.log.assert_not_called()


def test_invalid_new_supplier_blocks_the_entire_file_and_preserves_a_valid_archive(archive):
    original = archive.seed(SUPPLIER)
    response = archive.upload([("NEW", "未知工厂"), (SKU, "梵几")])
    assert response.status_code == 400
    errors = response.json()["detail"]["errors"]
    assert [row["product_code"] for row in errors] == ["NEW", SKU]
    assert archive.repository.find_by_sku(LEE_COOPER_BRAND, "NEW") is None
    assert archive.repository.get_product(LEE_COOPER_BRAND, original["id"])["supplier_name"] == SUPPLIER
    archive.log.assert_not_called()


def test_supplier_removed_after_precheck_aborts_before_writing(archive, monkeypatch):
    validate = import_export._validate_product_import_rows

    def validate_then_remove(*args, **kwargs):
        supplier_names = validate(*args, **kwargs)
        with archive.repository.engine.begin() as connection:
            connection.execute(SUPPLIER_TABLE.delete().where(SUPPLIER_TABLE.c.name == SUPPLIER))
        return supplier_names

    monkeypatch.setattr(import_export, "_validate_product_import_rows", validate_then_remove)
    response = archive.upload([(SKU, SUPPLIER)])
    assert response.status_code == 409
    assert "供应商已变更" in response.json()["detail"]
    assert archive.repository.find_by_sku(LEE_COOPER_BRAND, SKU) is None
    archive.log.assert_not_called()


def test_eblan_archive_accepts_both_supplier_groups(archive):
    response = archive.upload([("EB-1", "梵几（伊伴女鞋）"), ("EB-2", "伊伴男鞋厂")], brand="eblan")
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 2
