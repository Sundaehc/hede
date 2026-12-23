from __future__ import annotations

import io
from contextlib import nullcontext
from datetime import date, datetime, time
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook

from api.routes import import_export
from api.routes.import_export import _build_product_import_template
from api.routes.products import list_products
from domain.inventory_schema import SUPPLIER_TABLE
from transform.rows import build_admin_record


def test_product_import_template_workbook_contains_headers_and_guidance():
    buffer = _build_product_import_template()
    workbook = load_workbook(buffer)
    worksheet = workbook["商品导入模板"]
    headers = [cell.value for cell in worksheet[1]]

    assert headers[:4] == ["货号", "原始货号", "品名", "组别"]
    assert "供应商名" in headers
    assert "条码构成逻辑" in headers
    assert "跟高" in headers
    assert "后跟高" in headers
    assert headers.index("后跟高") == headers.index("跟高") + 1
    assert "跟底款式" in headers
    assert "流行元素" in headers
    assert "开口深度" in headers
    assert "靴筒" in headers
    assert "鞋网面类型" in headers
    assert "图片" not in headers
    assert "实际导入品牌由页面当前选中的Tab决定" in workbook["填写说明"]["C2"].value
    assert workbook["填写说明"]["C3"].value.startswith("黄色表头")
    instructions = {row[0]: row[2] for row in workbook["填写说明"].values}
    assert "2026年12月21日" in instructions["首单时间 / 上市时间"]
    assert "完整名称" in instructions["供应商名"]
    assert "覆盖原供应商" in instructions["供应商名"]
    assert "留空保留原值" in instructions["供应商名"]
    assert len(worksheet.data_validations.dataValidation) == 1


def test_list_products_works_without_us3_storage_on_app_state():
    class _Repository:
        def is_product_archive_brand(self, brand):
            return brand == "cbanner_mens"

        def list_products(self, brand, **kwargs):
            return {
                "items": [{"id": 1, "sku": "A1001", "image_path": None}],
                "total": 1,
            }

    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                settings=SimpleNamespace(image_roots={}),
                repository=_Repository(),
            )
        )
    )

    response = list_products(request, brand="cbanner_mens")

    assert response["total"] == 1
    assert response["items"][0]["brand"] == "cbanner_mens"
    assert response["items"][0]["image_storage_path"] is None


def test_list_products_includes_quality_status_for_users_with_report_access():
    class _Repository:
        def is_product_archive_brand(self, brand):
            return brand == "cbanner_mens"

        def list_products(self, brand, **kwargs):
            return {
                "items": [{"id": 1, "sku": "A1001", "original_sku": "ORIGINAL-A", "image_path": None}],
                "total": 1,
            }

    quality_reports = Mock()
    quality_reports.statuses_for_products.return_value = ["available"]
    request = SimpleNamespace(
        state=SimpleNamespace(current_user={"id": 1, "permissions": ["product.view"]}),
        app=SimpleNamespace(
            state=SimpleNamespace(
                settings=SimpleNamespace(image_roots={}),
                repository=_Repository(),
                stock_quality_reports=quality_reports,
            )
        ),
    )

    response = list_products(request, brand="cbanner_mens")

    assert response["items"][0]["quality_report_status"] == "available"
    quality_reports.statuses_for_products.assert_called_once_with([("ORIGINAL-A", "cbanner_mens")])


@pytest.mark.parametrize(
    ("brand", "color", "include_color_code", "error_reason"),
    [
        ("ns", "黑色", True, None),
        ("ns", "黑色", False, None),
        ("ns", None, True, "颜色不能为空"),
        ("cbanner_mens", "黑色", True, "颜色代码不能为空"),
    ],
)
def test_product_import_allows_missing_color_code_only_for_ns(
    monkeypatch, brand, color, include_color_code, error_reason,
):
    repository = Mock()
    repository.engine.begin.return_value = nullcontext()
    repository.find_by_sku.return_value = None
    repository.create_product.return_value = {"id": 1}
    monkeypatch.setattr(import_export, "get_image_matcher", lambda request, brand: None)
    monkeypatch.setattr(import_export, "write_operation_log", Mock())
    app = FastAPI()
    app.state.repository = repository
    app.include_router(import_export.router)

    workbook = Workbook()
    worksheet = workbook.active
    headers = ["货号", "颜色", "条码构成逻辑"]
    values = ["NAQ2715025A03", color, "货号+尺码"]
    if include_color_code:
        headers.append("颜色代码")
        values.append(None)
    worksheet.append(headers)
    worksheet.append(values)
    buffer = io.BytesIO()
    workbook.save(buffer)

    response = TestClient(app).post(
        "/import", params={"brand": brand}, files={"file": ("products.xlsx", buffer.getvalue())},
    )

    if error_reason:
        assert response.status_code == 400, response.text
        assert response.json()["detail"]["errors"][0]["reason"] == error_reason
        repository.engine.begin.assert_not_called()
    else:
        assert response.status_code == 200, response.text
        assert response.json()["created"] == 1
        assert repository.create_product.call_args.args[1]["color_code"] is None


@pytest.fixture
def date_import(monkeypatch):
    repository = Mock()
    repository.engine.begin.return_value = nullcontext()
    repository.find_by_sku.return_value = None
    repository.create_product.return_value = {"id": 1}
    repository.update_product.return_value = {"id": 1}
    repository.product_identity_id.return_value = None
    monkeypatch.setattr(import_export, "get_image_matcher", lambda *_: None)
    monkeypatch.setattr(import_export, "_finish_product_import", Mock())
    app = FastAPI()
    app.state.repository = repository
    app.include_router(import_export.router)

    def upload(rows, date_headers=("首单时间", "上市时间")):
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.title = "商品资料"
        worksheet.append(["货号", "颜色", "颜色代码", *date_headers])
        for row in rows:
            worksheet.append(row)
        buffer = io.BytesIO()
        workbook.save(buffer)
        workbook.close()
        return TestClient(app).post(
            "/import?brand=cbanner_mens", files={"file": ("dates.xlsx", buffer.getvalue())},
        )

    return repository, upload


def test_product_import_reports_every_invalid_date_before_writing(date_import):
    repository, upload = date_import
    response = upload([
        ["OK-1", "黑色", "01", "2026-12-21", None],
        ["BAD-1", "黑色", "01", "2026-02-29", "2026 年 12 月 21 日"],
        ["BAD-2", "黑色", None, "预计2026-12-21", "2026-12-21abc"],
        ["BAD-3", "黑色", "01", "2026/13/01", "2026年4月31日"],
    ])
    assert response.status_code == 400
    detail = response.json()["detail"]
    assert detail["code"] == "product_validation"
    assert detail["total"] == 3
    assert "本次未导入任何数据" in detail["message"]
    assert "2026-12-21、2026/12/21 或 2026年12月21日" in detail["message"]
    errors = detail["errors"]
    assert [(row["row_number"], row["product_code"]) for row in errors] == [(3, "BAD-1"), (4, "BAD-2"), (5, "BAD-3")]
    assert errors[0]["summary"] == "商品资料"
    assert "首单时间“2026-02-29”不是有效日期" in errors[0]["reason"]
    assert "上市时间“2026 年 12 月 21 日”日期格式不正确" in errors[0]["reason"]
    assert "颜色代码不能为空" in errors[1]["reason"]
    assert "预计2026-12-21" in errors[1]["reason"]
    assert "2026-12-21abc" in errors[1]["reason"]
    assert errors[2]["reason"].count("不是有效日期") == 2
    repository.engine.begin.assert_not_called()
    repository.create_product.assert_not_called()
    repository.update_product.assert_not_called()
    repository.mark_products_imported.assert_not_called()


@pytest.mark.parametrize("invalid", [
    "2026.12.21", "2026/12-21", "2026-12-211", "2026-12-21 25:00", time(12, 30), 20261221,
])
def test_product_import_rejects_malformed_dates_under_field_names(date_import, invalid):
    repository, upload = date_import
    response = upload([["BAD", "黑色", "01", None, invalid]], date_headers=("first_order_time", "launch_date"))
    assert response.status_code == 400
    reason = response.json()["detail"]["errors"][0]["reason"]
    assert "上市时间" in reason and "日期格式不正确" in reason
    repository.engine.begin.assert_not_called()


def test_product_import_accepts_excel_dates_chinese_dates_and_valid_timestamps(date_import):
    repository, upload = date_import
    response = upload([
        ["A", "黑色", "01", "2026-12-21", "2026年12月21日"],
        ["B", "黑色", "01", "2024年2月29日", "2026/5/1 12:00:00"],
        ["C", "黑色", "01", date(2026, 3, 5), datetime(2026, 4, 6, 9, 30)],
        ["D", "黑色", "01", "2026-1-2T10:00:00", "2026/7/9"],
        ["E", "黑色", "01", None, "  "],
    ])
    assert response.status_code == 200, response.text
    records = [call.args[1] for call in repository.create_product.call_args_list]
    assert [(record["first_order_time"], record["launch_date"]) for record in records] == [
        ("2026-12-21", "2026-12-21"), ("2024-02-29", "2026-05-01"), ("2026-03-05", "2026-04-06"),
        ("2026-01-02", "2026-07-09"), (None, None),
    ]


def test_product_import_keeps_blank_dates_on_update_and_accepts_corrected_file(date_import):
    repository, upload = date_import
    repository.find_by_sku.return_value = {
        "id": 1, "sku": "A", "source_workbook": "test", "source_sheet": "商品资料", "source_row_number": "2",
        "first_order_time": "2025-01-01", "launch_date": "2025-02-01",
    }
    assert upload([["A", "黑色", "01", "2026年2月30日", None]]).status_code == 400
    repository.update_product.assert_not_called()
    response = upload([["A", "黑色", "01", "2026年2月28日", None]])
    assert response.status_code == 200, response.text
    repository.update_product.assert_called_once()
    record = repository.update_product.call_args.args[2]
    assert record["first_order_time"] == "2026-02-28"
    assert record["launch_date"] == "2025-02-01"


def test_import_products_keeps_heel_height_fields_separate(
    test_app_client: TestClient,
    repository,
):
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["货号", "跟高", "后跟高"])
    worksheet.append(["HEEL-WOMENS-001", "4cm", "6cm"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    womens_response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_womens"},
        files={
            "file": (
                "womens-heel-height.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert womens_response.status_code == 200
    womens_product = repository.find_by_sku("cbanner_womens", "HEEL-WOMENS-001")
    assert womens_product is not None
    assert womens_product["heel_height"] == "4cm"
    assert womens_product["rear_heel_height"] == "6cm"

    mens_workbook = Workbook()
    mens_worksheet = mens_workbook.active
    mens_worksheet.append(["货号", "跟高", "后跟高"])
    mens_worksheet.append(["HEEL-MENS-001", "4cm", "6cm"])
    mens_buffer = io.BytesIO()
    mens_workbook.save(mens_buffer)
    mens_buffer.seek(0)

    mens_response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_mens"},
        files={
            "file": (
                "mens-heel-height.xlsx",
                mens_buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert mens_response.status_code == 200
    mens_product = repository.find_by_sku("cbanner_mens", "HEEL-MENS-001")
    assert mens_product is not None
    assert mens_product["heel_height"] == "4cm"


def test_import_cbanner_womens_preserves_style_detail_fields(
    test_app_client: TestClient,
    repository,
):
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append([
        "货号",
        "跟底款式",
        "流行元素",
        "鞋帮高度",
        "开口深度",
        "靴筒",
        "闭合方式",
        "鞋网面类型",
    ])
    worksheet.append([
        "WOMENS-STYLE-DETAIL-001",
        "平底",
        "钉珠",
        "低帮",
        "深口",
        "短筒",
        "系带",
        "网面",
    ])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_womens"},
        files={
            "file": (
                "womens-style-detail.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert response.status_code == 200
    product = repository.find_by_sku("cbanner_womens", "WOMENS-STYLE-DETAIL-001")
    assert product is not None
    assert product["sole_style"] == "平底"
    assert product["fashion_elements"] == "钉珠"
    assert product["upper_height"] == "低帮"
    assert product["opening_depth"] == "深口"
    assert product["boot_shaft"] == "短筒"
    assert product["closure_type"] == "系带"
    assert product["mesh_upper_type"] == "网面"


def test_get_products_returns_paginated_rows(test_app_client: TestClient, repository):
    repository.create_product(
        "cbanner_mens",
        build_admin_record(
            "cbanner_mens",
            {
                "sku": "A1001",
                "original_sku": "OA1001",
            },
        ),
    )

    response = test_app_client.get(
        "/products",
        params={"brand": "cbanner_mens", "page": 1, "page_size": 20},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 1
    assert body["items"][0]["brand"] == "cbanner_mens"
    assert body["items"][0]["original_sku"] == "OA1001"


def test_product_auxiliary_options_use_womens_and_other_brand_scopes(test_app_client: TestClient):
    from sqlalchemy import delete, insert

    from domain.product_auxiliary_attribute_schema import PRODUCT_AUXILIARY_ATTRIBUTE_TABLE

    repository = test_app_client.app.state.repository
    with repository.engine.begin() as connection:
        connection.execute(delete(PRODUCT_AUXILIARY_ATTRIBUTE_TABLE))
        connection.execute(insert(PRODUCT_AUXILIARY_ATTRIBUTE_TABLE), [
            {
                "brand_scope": "cbanner_womens",
                "attribute_type": "鞋面材质",
                "attribute_name": "女鞋专属材质",
                "source_workbook": "womens.xls",
                "source_sheet": "千百度女鞋",
                "source_row_number": "5",
            },
            {
                "brand_scope": "other",
                "attribute_type": "品名",
                "attribute_name": "其他品牌品名",
                "source_workbook": "other.xls",
                "source_sheet": "导出数据",
                "source_row_number": "5",
            },
            {
                "brand_scope": "other",
                "attribute_type": "品牌",
                "attribute_name": "不支持的类型",
                "source_workbook": "other.xls",
                "source_sheet": "导出数据",
                "source_row_number": "6",
            },
        ])

    womens_response = test_app_client.get("/products/auxiliary-options", params={"brand": "cbanner_womens"})
    mens_response = test_app_client.get("/products/auxiliary-options", params={"brand": "cbanner_mens"})

    assert womens_response.status_code == 200
    assert womens_response.json()["brand_scope"] == "cbanner_womens"
    assert womens_response.json()["items"] == [
        {"field": "upper_material", "type_name": "鞋面材质", "options": ["女鞋专属材质"]}
    ]
    assert mens_response.status_code == 200
    assert mens_response.json()["brand_scope"] == "other"
    assert mens_response.json()["items"] == [
        {"field": "product_name", "type_name": "品名", "options": ["其他品牌品名"]}
    ]


def test_get_product_returns_404_when_missing(test_app_client: TestClient):
    response = test_app_client.get("/products/cbanner_mens/99999")

    assert response.status_code == 404
    assert response.json()["detail"] == "Product not found"


def test_post_products_creates_product_via_build_admin_record(test_app_client: TestClient):
    response = test_app_client.post(
        "/products",
        json={
            "brand": "cbanner_mens",
            "payload": {
                "sku": "A1001",
                "original_sku": "OA1001",
                "product_name": "女士皮鞋",
                "category": "女鞋",
                "color": "黑色",
                "barcode_build_rule": "货号+颜色代码+尺码",
            },
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["message"] == "Product created"
    assert body["item"]["brand"] == "cbanner_mens"
    assert body["item"]["source_workbook"] == "manual_admin"
    assert body["item"]["raw_payload"]["sku"] == "A1001"
    assert body["item"]["product_name"] == "女士皮鞋"
    assert body["item"]["category"] == "女鞋"
    assert body["item"]["barcode_build_rule"] == "货号+颜色代码+尺码"


def test_cbanner_womens_product_style_fields_can_be_created(test_app_client: TestClient):
    response = test_app_client.post(
        "/products",
        json={
            "brand": "cbanner_womens",
            "payload": {
                "sku": "WOMENS-STYLE-001",
                "original_sku": "WOMENS-STYLE-001",
                "sole_style": "粗跟",
                "fashion_elements": "金属装饰",
                "heel_height": "5cm",
                "upper_height": "低帮",
                "opening_depth": "浅口",
                "boot_shaft": "短筒",
                "closure_type": "套脚",
                "mesh_upper_type": "单网面",
                "barcode_build_rule": "货号+颜色代码+尺码",
            },
        },
    )

    assert response.status_code == 200
    item = response.json()["item"]
    assert item["sole_style"] == "粗跟"
    assert item["fashion_elements"] == "金属装饰"
    assert item["heel_height"] == "5cm"
    assert item["upper_height"] == "低帮"
    assert item["opening_depth"] == "浅口"
    assert item["boot_shaft"] == "短筒"
    assert item["closure_type"] == "套脚"
    assert item["mesh_upper_type"] == "单网面"


def test_put_products_preserves_existing_metadata(test_app_client: TestClient, repository):
    created = repository.create_product(
        "cbanner_mens",
        build_admin_record(
            "cbanner_mens",
            {
                "sku": "A1001",
                "original_sku": "OA1001",
                "color": "黑色",
                "extra_fields": {"数据源列": "原始值"},
            },
        ),
    )

    response = test_app_client.put(
        f"/products/cbanner_mens/{created['id']}",
        json={
            "brand": "cbanner_mens",
            "payload": {
                "sku": "A1001",
                "original_sku": "OA1001",
                "color": "白金",
            },
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["message"] == "Product updated"
    assert body["item"]["color"] == "白金"
    assert body["item"]["source_workbook"] == created["source_workbook"]
    assert body["item"]["source_sheet"] == created["source_sheet"]
    assert body["item"]["source_row_number"] == created["source_row_number"]
    assert body["item"]["extra_fields"] == {"数据源列": "原始值"}


def test_put_products_rejects_brand_mismatch(test_app_client: TestClient, repository):
    created = repository.create_product(
        "cbanner_mens",
        build_admin_record(
            "cbanner_mens",
            {
                "sku": "A1001",
                "original_sku": "OA1001",
            },
        ),
    )

    response = test_app_client.put(
        f"/products/cbanner_mens/{created['id']}",
        json={
            "brand": "yandou",
            "payload": {
                "sku": "A1001",
                "original_sku": "OA1001",
            },
        },
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Brand mismatch"



def test_put_products_returns_404_for_missing_row(test_app_client: TestClient):
    response = test_app_client.put(
        "/products/cbanner_mens/99999",
        json={
            "brand": "cbanner_mens",
            "payload": {
                "sku": "A1001",
                "original_sku": "OA1001",
            },
        },
    )

    assert response.status_code == 404
    assert response.json()["detail"] == "Product not found"



def test_delete_products_returns_message_and_removes_row(test_app_client: TestClient, repository):
    created = repository.create_product(
        "cbanner_mens",
        build_admin_record(
            "cbanner_mens",
            {
                "sku": "A1001",
                "original_sku": "OA1001",
            },
        ),
    )

    response = test_app_client.delete(f"/products/cbanner_mens/{created['id']}")

    assert response.status_code == 200
    assert response.json() == {"message": "Product deleted"}
    assert repository.get_product("cbanner_mens", created["id"]) is None


def test_delete_products_returns_404_when_missing(test_app_client: TestClient):
    response = test_app_client.delete("/products/cbanner_mens/99999")

    assert response.status_code == 404
    assert response.json()["detail"] == "Product not found"


def test_batch_delete_products_supports_same_id_in_different_brands(test_app_client: TestClient, repository):
    mens = repository.create_product(
        "cbanner_mens",
        build_admin_record("cbanner_mens", {"sku": "MENS-DELETE", "original_sku": "MENS-DELETE"}),
    )
    womens = repository.create_product(
        "cbanner_womens",
        build_admin_record("cbanner_womens", {"sku": "WOMENS-DELETE", "original_sku": "WOMENS-DELETE"}),
    )

    response = test_app_client.post(
        "/products/batch-delete",
        json={
            "items": [
                {"brand": "cbanner_mens", "id": mens["id"]},
                {"brand": "cbanner_womens", "id": womens["id"]},
            ],
        },
    )

    assert response.status_code == 200
    assert response.json()["deleted"] == 2
    assert repository.get_product("cbanner_mens", mens["id"]) is None
    assert repository.get_product("cbanner_womens", womens["id"]) is None


def test_post_products_rejects_empty_payload(test_app_client: TestClient):
    response = test_app_client.post(
        "/products",
        json={
            "brand": "cbanner_mens",
            "payload": {
                "sku": "   ",
                "original_sku": None,
                "color": "",
            },
        },
    )

    assert response.status_code == 422



def test_product_write_request_forbids_extra_top_level_fields(test_app_client: TestClient):
    response = test_app_client.post(
        "/products",
        json={
            "brand": "cbanner_mens",
            "payload": {
                "sku": "A1001",
                "original_sku": "OA1001",
            },
            "unexpected": "nope",
        },
    )

    assert response.status_code == 422



def test_product_payload_forbids_extra_fields(test_app_client: TestClient):
    response = test_app_client.post(
        "/products",
        json={
            "brand": "cbanner_mens",
            "payload": {
                "sku": "A1001",
                "original_sku": "OA1001",
                "unexpected": "nope",
            },
        },
    )

    assert response.status_code == 422


def test_import_products_updates_by_original_sku_without_clearing_blank_cells(
    test_app_client: TestClient,
    repository,
):
    existing = repository.create_product(
        "cbanner_mens",
        build_admin_record(
            "cbanner_mens",
            {
                "sku": "SKU-OLD",
                "original_sku": "ORIG-001",
                "color": "黑色",
                "upper_material": "牛皮",
                "execution_standard": "QB/T 1002",
                "season_category": "春秋",
            },
        ),
    )

    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["货号", "原始货号", "颜色", "鞋面材质", "执行标准", "季节分类", "条码构成逻辑"])
    worksheet.append(["", "ORIG-001", "白色", "", "", "", "货号+颜色代码+尺码"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_mens"},
        files={
            "file": (
                "partial-products.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["created"] == 0
    assert body["updated"] == 1

    updated = repository.get_product("cbanner_mens", existing["id"])
    assert updated is not None
    assert updated["color"] == "白色"
    assert updated["upper_material"] == "牛皮"
    assert updated["execution_standard"] == "QB/T 1002"
    assert updated["season_category"] == "春秋"

    listing = repository.list_products("cbanner_mens", query="ORIG-001", page=1, page_size=10)
    assert listing["total"] == 1


def test_smiley_import_preserves_saved_code_unless_explicitly_supplied(
    test_app_client: TestClient,
    repository,
):
    existing = repository.create_product(
        "smiley",
        build_admin_record("smiley", {
            "sku": "6362022365400", "original_sku": "6362022365400",
            "color_code": "0100", "color": "黑色（笑脸）",
        }),
    )

    def import_row(headers, values):
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.append(headers)
        worksheet.append(values)
        buffer = io.BytesIO()
        workbook.save(buffer)
        response = test_app_client.post(
            "/import",
            params={"brand": "smiley"},
            files={"file": (
                "smiley-products.xlsx", buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )},
        )
        assert response.status_code == 200, response.text
        assert response.json()["updated"] == 1
        return repository.get_product("smiley", existing["id"])

    saved = import_row(["货号", "品名"], ["6362022365400", "更新品名"])
    assert saved["color_code"] == "0100"
    assert saved["color"] == "黑色（笑脸）"

    saved = import_row(["货号", "颜色代码"], ["6362022365400", "0200"])
    assert saved["color_code"] == "0200"


def test_import_products_restores_recycled_product_with_the_same_sku(
    test_app_client: TestClient,
    repository,
):
    existing = repository.create_product(
        "cbanner_mens",
        build_admin_record(
            "cbanner_mens",
            {
                "sku": "RECYCLED-IMPORT-001",
                "original_sku": "RECYCLED-IMPORT-001",
                "color": "黑色",
            },
        ),
    )
    assert repository.delete_product("cbanner_mens", existing["id"]) is True

    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["货号", "原始货号", "颜色"])
    worksheet.append(["RECYCLED-IMPORT-001", "RECYCLED-IMPORT-001", "白色"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_mens"},
        files={
            "file": (
                "restore-recycled-product.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert response.status_code == 200
    assert response.json()["created"] == 0
    assert response.json()["updated"] == 1
    restored = repository.get_product("cbanner_mens", existing["id"])
    assert restored is not None
    assert restored["color"] == "白色"
    assert restored["deleted_at"] is None
    assert repository.list_recycled_products(brand="cbanner_mens", page=1, page_size=10)["total"] == 0


def test_import_products_keeps_distinct_skus_with_shared_original_sku(
    test_app_client: TestClient,
    repository,
):
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["货号", "原始货号", "颜色", "条码构成逻辑"])
    worksheet.append(["SHARED-ORIG-01", "ORIG-SHARED", "黑色", "货号+颜色代码+尺码"])
    worksheet.append(["SHARED-ORIG-02", "ORIG-SHARED", "白色", "货号+颜色代码+尺码"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_mens"},
        files={
            "file": (
                "shared-original-sku.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert response.status_code == 200
    assert response.json()["created"] == 2
    assert response.json()["updated"] == 0
    first = repository.find_by_sku("cbanner_mens", "SHARED-ORIG-01")
    second = repository.find_by_sku("cbanner_mens", "SHARED-ORIG-02")
    assert first is not None
    assert second is not None
    assert first["original_sku"] == second["original_sku"] == "ORIG-SHARED"
    assert first["color"] == "黑色"
    assert second["color"] == "白色"

    logs = test_app_client.app.state.operation_log_repository.list_logs(
        module="product",
        query="shared-original-sku.xlsx",
        page=1,
        page_size=10,
    )
    assert logs["total"] == 1
    after_data = logs["items"][0]["after_data"]
    assert after_data["created_item_count"] == 2
    assert after_data["updated_item_count"] == 0
    assert [item["sku"] for item in after_data["created_items"]] == [
        "SHARED-ORIG-01",
        "SHARED-ORIG-02",
    ]


def test_import_products_replaces_existing_supplier_with_another_valid_supplier(
    test_app_client: TestClient,
    repository,
):
    existing = repository.create_product(
        "cbanner_mens",
        build_admin_record(
            "cbanner_mens",
            {
                "sku": "SUPPLIER-CHANGE-001",
                "supplier_name": "原供应商",
                "barcode_build_rule": "货号+尺码",
            },
        ),
    )

    workbook = Workbook()
    worksheet = workbook.active
    with repository.engine.begin() as connection:
        connection.execute(SUPPLIER_TABLE.insert(), [
            {"brand": "cbanner_mens", "name": "原供应商"},
            {"brand": "cbanner_mens", "name": "导入供应商"},
        ])
    worksheet.append(["货号", "供应商名", "条码构成逻辑", "颜色", "颜色代码"])
    worksheet.append(["SUPPLIER-CHANGE-001", "导入供应商", "货号+尺码", "黑色", "01"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_mens"},
        files={
            "file": (
                "supplier-change.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["updated"] == 1
    assert response.json()["created"] == 0
    assert response.json()["supplier_corrections"] == 1

    updated = repository.get_product("cbanner_mens", existing["id"])
    assert updated is not None
    assert updated["supplier_name"] == "导入供应商"


def test_import_products_rolls_back_all_rows_when_a_row_is_invalid(
    test_app_client: TestClient,
    repository,
):
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["货号", "尺码段", "条码构成逻辑"])
    worksheet.append(["TXN-OK", "", "货号+颜色代码+尺码"])
    worksheet.append(["TXN-BAD", "不存在的尺码组", "货号+尺码"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_mens"},
        files={
            "file": (
                "invalid-size-group.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert response.status_code == 400
    assert "第 3 行导入失败" in response.json()["detail"]
    assert repository.find_by_sku("cbanner_mens", "TXN-OK") is None
    assert repository.find_by_sku("cbanner_mens", "TXN-BAD") is None


def test_import_products_uses_fixed_barcode_build_rule_when_omitted(
    test_app_client: TestClient,
    repository,
):
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["货号", "品名"])
    worksheet.append(["BARCODE-RULE-DEFAULT", "测试鞋"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    response = test_app_client.post(
        "/import",
        params={"brand": "cbanner_mens"},
        files={
            "file": (
                "default-barcode-rule.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert response.status_code == 200
    imported = repository.find_by_sku("cbanner_mens", "BARCODE-RULE-DEFAULT")
    assert imported is not None
    assert imported["barcode_build_rule"] == "货号+颜色代码+尺码"


def test_import_products_requires_barcode_build_rule_when_no_fixed_rule(
    test_app_client: TestClient,
    repository,
):
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.append(["货号", "品名"])
    worksheet.append(["BARCODE-RULE-REQUIRED", "测试鞋"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)

    response = test_app_client.post(
        "/import",
        params={"brand": "yandou"},
        files={
            "file": (
                "missing-barcode-rule.xlsx",
                buffer.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        },
    )

    assert response.status_code == 400
    assert "第 2 行导入失败" in response.json()["detail"]
    assert "BARCODE-RULE-REQUIRED" in response.json()["detail"]
    assert "未填写条码构成逻辑" in response.json()["detail"]
    assert repository.find_by_sku("yandou", "BARCODE-RULE-REQUIRED") is None


def test_download_product_import_template_matches_supported_import_fields(
    test_app_client: TestClient,
):
    response = test_app_client.get(
        "/import/template",
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert "filename*=UTF-8''" in response.headers["content-disposition"]

    workbook = load_workbook(io.BytesIO(response.content))
    worksheet = workbook["商品导入模板"]
    headers = [cell.value for cell in worksheet[1]]
    assert headers[:4] == ["货号", "原始货号", "品名", "组别"]
    assert "供应商名" in headers
    assert "条码构成逻辑" in headers
    assert "图片" not in headers
    assert workbook["填写说明"]["C3"].value.startswith("黄色表头")
    assert len(worksheet.data_validations.dataValidation) == 1
