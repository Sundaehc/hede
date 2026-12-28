from dataclasses import replace
from datetime import date, datetime
from decimal import Decimal
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from fastapi import HTTPException
from openpyxl import Workbook
from sqlalchemy import Integer, MetaData, create_engine, event, select
from sqlalchemy.pool import StaticPool
from sqlalchemy.schema import CreateTable

from api.routes import inventory as routes
from domain.color_barcode_schema import COLOR_BARCODE_TABLE
from domain.gj_schema import GJ_MERGED_PRODUCT_INFO_TABLE
from domain.inventory_schema import INVENTORY_DETAIL_TABLE, INVENTORY_TABLE
from domain.inventory_template_import import TEMPLATE_HEADERS, read_template_documents
from domain.product_archive_identity_schema import PRODUCT_ARCHIVE_IDENTITY_TABLE
from domain.schema import PRODUCT_ARCHIVE_TABLES
from domain.size_group_schema import SIZE_GROUP_ITEMS_TABLE, SIZE_GROUPS_TABLE
from domain.smiley_schema import SMILEY_FINE_TABLE
from domain.sources import CBANNER_HEJIN_BRAND
from domain.vip_schema import JST_PRICE_TABLE
from storage.inventory_repository import InventoryRepository


SKU = "NI24Q1A020201"


def workbook(headers, rows):
    book = Workbook()
    sheet = book.active
    sheet.append(headers)
    for row in rows:
        sheet.append(row)
    buffer = BytesIO()
    book.save(buffer)
    book.close()
    return buffer.getvalue()


def template(kind="purchase", codes=(SKU,)):
    document_type = {
        "purchase": "进货单", "purchase_return": "进货退货单",
        "sale": "批发销售单", "sale_return": "批发销售退货单",
        "stock_loss": "报损单", "stock_gain": "报溢单", "transfer": "同价调拨单",
    }[kind]
    values = {
        "日期": "2026-10-29", "单据类型": document_type,
        "单位全名": "单位A", "仓库全名": "NI仓库", "出货仓库": "NI仓库",
        "入货仓库": "NI入货仓库", "经手人": "测试", "摘要": "测试导入",
        "数量": 1, "单价": 10,
    }
    return workbook(TEMPLATE_HEADERS[kind], [
        [code if header == "商品编码" else values[header] for header in TEMPLATE_HEADERS[kind]]
        for code in codes
    ])


@pytest.fixture
def context(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    event.listen(engine, "connect", lambda connection, _record: connection.create_function(
        "date_trunc", 2, lambda _unit, value: value,
    ))
    for table in (
        PRODUCT_ARCHIVE_TABLES["ni"], PRODUCT_ARCHIVE_TABLES["yandou"],
        PRODUCT_ARCHIVE_IDENTITY_TABLE, GJ_MERGED_PRODUCT_INFO_TABLE, JST_PRICE_TABLE,
        COLOR_BARCODE_TABLE, SIZE_GROUPS_TABLE, SIZE_GROUP_ITEMS_TABLE,
    ):
        with engine.begin() as connection:
            connection.execute(CreateTable(table))
    with engine.begin() as connection:
        for brand, product_id, code, deleted_at in (
            ("ni", 1, SKU, None), ("ni", 2, "DELETED", datetime(2026, 10, 28)),
            ("yandou", 3, "OTHERBRAND", None),
        ):
            connection.execute(PRODUCT_ARCHIVE_TABLES[brand].insert().values(
                id=product_id, sku=code, original_sku=code,
                source_workbook="test.xlsx", source_sheet="商品", source_row_number="2", raw_payload={},
                color="黑色", color_code="01", barcode_build_rule="货号+尺码",
                size_range="测试尺码", deleted_at=deleted_at,
            ))
            connection.execute(PRODUCT_ARCHIVE_IDENTITY_TABLE.insert().values(
                id=product_id, brand=brand, source_table=PRODUCT_ARCHIVE_TABLES[brand].name,
                source_product_id=product_id, sku=code, original_sku=code,
                is_active=deleted_at is None,
                created_at=datetime(2026, 10, 29), updated_at=datetime(2026, 10, 29),
            ))
        connection.execute(SIZE_GROUPS_TABLE.insert().values(id=1, name="测试尺码"))
        connection.execute(SIZE_GROUP_ITEMS_TABLE.insert(), [
            {"id": index, "size_group_id": 1, "size_name": size, "barcode": size}
            for index, size in enumerate(("35-36", "39", "45-46"), 1)
        ])
        connection.execute(GJ_MERGED_PRODUCT_INFO_TABLE.insert().values(
            id=1, source_date="2026-10-29", goods_code="ERPONLY", product_name="只有ERP资料",
        ))
        connection.execute(JST_PRICE_TABLE.insert().values(
            id=1, goods_code="PRICEONLY", goods_full_name="只有物价资料", preset_price="10",
        ))
    repository = Mock(spec=InventoryRepository)
    repository.engine = engine
    repository.get_supplier_by_name.return_value = {"name": "单位A", "brand": "ni"}
    repository.get_warehouse_by_name.return_value = {"name": "NI仓库", "brand": "ni"}
    repository.list_suppliers.return_value = [{"name": "单位A"}]
    repository.list_warehouses.return_value = [{"name": "NI仓库"}, {"name": "NI入货仓库"}]
    repository.list_general_customer_shops.return_value = [{"shop_name": "单位A"}]
    repository.list_general_customer_units.return_value = []
    repository.list_account_subjects.return_value = [{"name": "包装费"}]
    repository.preview_template_documents.return_value = {"total": 1, "conflicts": []}
    repository.get_record_for_append.return_value = None
    repository.create_record.side_effect = lambda payload: {"id": 1, **payload}
    repository.merge_imported_details.return_value = {"added": 2, "updated": 0}
    repository.latest_document_costs.return_value = {}
    repository.latest_wholesale_sales_prices.return_value = {}
    repository.get_record.return_value = {
        "id": 1, "document_type": "进货单", "supplier": "单位A", "warehouse": "NI仓库",
        "date": "2026-10-29", "raw_payload": {"brand": "ni"},
    }
    repository.list_details.return_value = []
    repository.import_template_documents.return_value = {"created": 1, "replaced": 0, "skipped": 0, "details": 1}
    monkeypatch.setattr(routes, "_product_archive_brand_codes", lambda _connection: ["ni", "yandou"])
    monkeypatch.setattr(routes, "write_operation_log", Mock())
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(inventory_repository=repository)),
                              state=SimpleNamespace(current_user={"permissions": ["inventory.manage"]}))
    try:
        yield repository, request
    finally:
        engine.dispose()


def assert_no_writes(repository):
    for method in (
        "import_template_documents", "create_record", "create_details", "merge_imported_details",
        "overwrite_imported_document", "create_supplier", "update_record",
    ):
        getattr(repository, method).assert_not_called()


@pytest.mark.parametrize("code", ["UNKNOWN", "ERPONLY", "PRICEONLY", "DELETED", "OTHERBRAND", SKU + "99", SKU + "JUNK"])
def test_unmatched_product_blocks_entire_import(context, code):
    repository, request = context
    content = template(codes=(SKU, code))
    for submit in (
        lambda: routes._preview_inventory_template(request, content),
        lambda: routes._import_inventory_template(request, "导入.xlsx", {}, content),
    ):
        with pytest.raises(HTTPException) as exc:
            submit()
        assert exc.value.status_code == 400
        assert exc.value.detail["code"] == "product_validation"
        assert "商品部" in exc.value.detail["message"]
        [error] = exc.value.detail["errors"]
        assert (error["row_number"], error["product_code"], error["brand"], error["summary"]) == (
            3, code, "ni", "测试导入",
        )
    assert_no_writes(repository)


@pytest.mark.parametrize("kind", ["purchase", "purchase_return", "sale", "sale_return", "stock_loss", "stock_gain", "transfer"])
def test_all_goods_templates_validate_products_on_preview_and_submit(context, kind):
    repository, request = context
    content = template(kind, codes=("UNKNOWN", "", "  "))
    with pytest.raises(HTTPException) as preview:
        routes._preview_inventory_template(request, content)
    with pytest.raises(HTTPException) as submit:
        routes._import_inventory_template(request, "导入.xlsx", {}, content)
    for exc in (preview, submit):
        assert exc.value.status_code == 400
        assert exc.value.detail["code"] == "product_validation"
        errors = exc.value.detail["errors"]
        assert [row["row_number"] for row in errors] == [2, 3, 4]
        assert "未匹配" in errors[0]["reason"]
        assert all(row["reason"] == "商品编码不能为空" for row in errors[1:])
    assert_no_writes(repository)


@pytest.mark.parametrize(("doc_type", "supplier", "warehouse", "source"), [
    ("进货单", "靓典（千百度赫锦）", "普通仓库", "往来单位名称"),
    ("进货单", "工厂（千百度）", "千百度赫锦仙岩仓库", "仓库名称"),
    ("同价调拨单", "千百度赫锦仙岩仓库", "临时仓", "仓库名称"),
    ("报溢单", "", "千百度赫锦电商公司仓库", "仓库名称"),
])
def test_hejin_import_name_fallback_without_archives(context, doc_type, supplier, warehouse, source):
    repository, _ = context
    repository.get_supplier_by_name.return_value = None
    repository.get_warehouse_by_name.return_value = None
    assert routes._infer_inventory_template_brand(repository, supplier, warehouse, doc_type) == (
        CBANNER_HEJIN_BRAND, source,
    )


def test_transfer_resolves_configured_warehouse_brand_before_supplier_or_saved_brand(context):
    repository, _ = context
    outbound, inbound = "千百度赫锦仙岩仓库", "千百度赫锦电商公司仓库"
    repository.get_supplier_by_name.return_value = {"name": outbound, "brand": "cbanner_mens"}
    repository.list_supplier_brands.return_value = [{"code": "hejin", "name": "千百度赫锦"}]
    repository.get_warehouse_by_name.side_effect = {
        inbound: {"brand": "千百度赫锦仓库"}, outbound: {"brand": "ni"},
    }.get
    assert routes._purchase_import_brand_for_supplier(
        repository, outbound, "同价调拨单", "cbanner_mens", inbound,
    ) == "hejin"
    repository.get_supplier_by_name.assert_not_called()
    repository.get_warehouse_by_name.assert_called_once_with(inbound)


def test_transfer_uses_outbound_archive_before_inbound_name_in_template(context):
    repository, request = context
    repository.get_warehouse_by_name.side_effect = {
        "NI入货仓库": {"brand": ""}, "NI仓库": {"brand": "yandou"},
    }.get
    content = template("transfer", codes=("OTHERBRAND",))
    preview = routes._preview_inventory_template(request, content)
    assert list(preview["brand_by_key"].values()) == ["yandou"]
    assert list(preview["brand_sources"].values()) == ["仓库档案"]
    routes._import_inventory_template(request, "调拨.xlsx", {"brand": "cbanner_mens"}, content)
    [plan] = repository.import_template_documents.call_args.args[0]
    assert (plan["supplier"], plan["warehouse"], plan["brand"]) == ("NI仓库", "NI入货仓库", "yandou")
    assert plan["details"][0]["product_identity_id"] == 3
    repository.get_supplier_by_name.assert_not_called()


def test_transfer_detail_import_and_reimport_ignore_stale_brand(context):
    repository, request = context
    repository.get_supplier_by_name.return_value = None
    form = {
        "document_type": "同价调拨单", "supplier": "千百度中转仓", "warehouse": "NI仓库",
        "handler": "测试", "summary": "调拨", "date": "2026-10-29",
    }
    content = workbook(["商品编码", "数量"], [[SKU + "39", 1]])
    preview = routes._import_purchase_inventory(request, "明细.xlsx", {**form, "preview": "true"}, content)
    assert preview == {"total": 1, "conflicts": []}
    assert_no_writes(repository)
    routes._import_purchase_inventory(request, "明细.xlsx", {**form, "brand": "cbanner_mens"}, content)
    record = repository.create_record.call_args.args[0]
    assert record["raw_payload"]["brand"] == "ni"
    assert repository.create_details.call_args.args[0][0]["product_identity_id"] == 1

    repository.get_record.return_value = {
        **form, "id": 1, "raw_payload": {"brand": "cbanner_mens", "import_type": "purchase_detail"},
    }
    routes._reimport_inventory_details_from_excel(request, 1, "明细.xlsx", {}, content)
    assert repository.merge_imported_details.call_args.args[1][0]["product_identity_id"] == 1
    assert repository.update_record.call_args.args[1]["raw_payload"] == {"brand": "ni", "import_type": "purchase_detail"}
    repository.get_supplier_by_name.assert_not_called()


def test_transfer_without_identifiable_warehouse_brand_does_not_default_to_mens(context):
    repository, request = context
    repository.get_warehouse_by_name.return_value = None
    form = {
        "document_type": "同价调拨单", "supplier": "千百度中转仓", "warehouse": "临时仓",
        "handler": "测试", "summary": "调拨",
    }
    content = workbook(["商品编码", "数量"], [[SKU, 1]])
    with pytest.raises(HTTPException, match="仓库管理") as exc:
        routes._import_purchase_inventory(request, "明细.xlsx", form, content)
    assert exc.value.status_code == 400
    assert_no_writes(repository)


def test_transfer_rejects_mismatched_barcodes_in_background_import(context):
    repository, request = context
    repository.get_warehouse_by_name.return_value = {"brand": "yandou"}
    sku = "JLC-1888824"
    with repository.engine.begin() as conn:
        conn.execute(PRODUCT_ARCHIVE_TABLES["yandou"].update().values(
            sku=sku, original_sku="JL-1888824", color_code="24", barcode_build_rule="货号+尺码",
        ))
    codes = [sku + "24" + size for size in ("245", "250", "260")]
    content = template("transfer", codes=(*codes, codes[0]))
    with pytest.raises(HTTPException) as exc:
        routes._import_inventory_template(request, "导入.xlsx", {}, content, task_id="test")
    errors = exc.value.detail["errors"]
    assert [row["product_code"] for row in errors] == [*codes, codes[0]]
    assert all("条码构成" in row["reason"] for row in errors)
    assert_no_writes(repository)


def test_ambiguous_alias_blocks_preview_and_submit(context):
    repository, request = context
    with repository.engine.begin() as conn:
        conn.execute(PRODUCT_ARCHIVE_TABLES["ni"].update().values(original_sku="ALIAS", deleted_at=None))
    content = template(codes=("ALIAS39",))
    with pytest.raises(HTTPException, match="多个商品档案"):
        routes._preview_inventory_template(request, content)
    with pytest.raises(HTTPException, match="多个商品档案"):
        routes._import_inventory_template(request, "导入.xlsx", {}, content)
    assert_no_writes(repository)


@pytest.mark.parametrize("code", [SKU, SKU + "39", SKU + "35-36", SKU + "45-46", SKU.lower() + "39"])
def test_archive_sku_and_valid_size_codes_import_with_product_link(context, code):
    repository, request = context
    content = template(codes=(code,))
    assert routes._preview_inventory_template(request, content)["total"] == 1
    assert routes._import_inventory_template(request, "导入.xlsx", {}, content)["created"] == 1
    detail = repository.import_template_documents.call_args.args[0][0]["details"][0]
    assert detail["product_identity_id"] == 1
    assert detail["product_code"] == SKU
    if code == SKU.lower() + "39":
        assert Decimal(detail["size_quantities"]["39"]) == 1


def test_template_keeps_verified_codes_by_size_without_recording_a_bare_sku(context):
    repository, request = context
    content = template(codes=(SKU + "39", SKU + "35-36", SKU + "39", SKU))
    routes._import_inventory_template(request, "导入.xlsx", {}, content)
    details = repository.import_template_documents.call_args.args[0][0]["details"]
    assert len(details) == 1
    fields = details[0]["extra_fields"]
    assert fields["size_code_sku"] == SKU
    assert {k: v for k, v in fields.items() if k.startswith("size_code:")} == {
        "size_code:39": SKU + "39", "size_code:35-36": SKU + "35-36",
    }


def test_unmatched_product_rejected_when_fallback_brand_is_submitted(context):
    repository, request = context
    repository.get_supplier_by_name.return_value = None
    repository.get_warehouse_by_name.return_value = None
    content = template(codes=("UNKNOWN",))
    # Use a warehouse name that does not imply any brand.
    document = read_template_documents(content)[2][0]
    document.warehouse = "普通仓库"
    repository.list_warehouses.return_value = [{"name": "普通仓库"}]
    with patch.object(routes, "read_template_documents", return_value=("purchase", "data", [document])):
        assert routes._preview_inventory_template(request, content)["unresolved_brand_keys"]
        with pytest.raises(HTTPException, match="请选择备用品牌"):
            routes._import_inventory_template(request, "导入.xlsx", {}, content)
        assert_no_writes(repository)
        with pytest.raises(HTTPException) as exc:
            routes._import_inventory_template(request, "导入.xlsx", {"brand": "ni"}, content)
    [error] = exc.value.detail["errors"]
    assert (error["product_code"], error["brand"]) == ("UNKNOWN", "ni")
    assert_no_writes(repository)
    document.rows[0]["product_code"] = " "
    with patch.object(routes, "read_template_documents", return_value=("purchase", "data", [document])):
        with pytest.raises(HTTPException, match="商品编码不能为空") as empty:
            routes._preview_inventory_template(request, content)
        assert "请补填" in empty.value.detail["message"]
        assert_no_writes(repository)


@pytest.mark.parametrize("code", ["UNKNOWN", ""])
def test_cancelled_goods_document_does_not_block_valid_document(context, code):
    repository, request = context
    content = template(codes=(code, SKU))
    documents = read_template_documents(content)[2]
    # An invalid code in a cancelled document must not block the rest.
    documents = [
        replace(documents[0], key="cancel", rows=[documents[0].rows[0]]),
        replace(documents[0], key="keep", rows=[documents[0].rows[1]], summary="保留"),
    ]
    repository.preview_template_documents.return_value = {"conflicts": [{"key": "cancel"}]}
    with patch.object(routes, "read_template_documents", return_value=("purchase", "data", documents)):
        routes._import_inventory_template(request, "导入.xlsx", {"decisions": '{"cancel":{"action":"skip"}}'}, content)
    plans = repository.import_template_documents.call_args.args[0]
    assert plans[0] == {"decision": "skip"}
    assert plans[1]["details"][0]["product_identity_id"] == 1


def test_accounting_template_uses_subjects_without_product_validation(context):
    repository, request = context
    content = workbook(TEMPLATE_HEADERS["accounting"], [
        ["2026-10-29", "应付款增加", "测试", "单位A", "费用", "包装费", 10],
    ])
    assert routes._preview_inventory_template(request, content)["kind"] == "accounting"
    assert routes._import_inventory_template(request, "费用.xlsx", {}, content)["created"] == 1


@pytest.mark.parametrize("entry", ["existing", "existing-preview", "reimport", "generic"])
@pytest.mark.parametrize("code", ["UNKNOWN", "  "])
def test_other_inventory_import_entries_reject_unmatched_products(context, entry, code):
    repository, request = context
    content = workbook(["商品编码", "数量"], [[SKU + "39", 1], [code, 1]])
    form = {
        "document_type": "进货单", "supplier": "单位A", "warehouse": "NI仓库",
        "handler": "测试", "summary": "测试", "brand": "ni", "date": "2026-10-29",
    }

    def run():
        if entry.startswith("existing"):
            if entry == "existing-preview":
                form["preview"] = "true"
            return routes._import_purchase_inventory(request, "导入.xlsx", form, content)
        if entry == "reimport":
            return routes._reimport_inventory_details_from_excel(request, 1, "导入.xlsx", {}, content)
        generic = workbook(
            ["date", "document_type", "supplier", "warehouse", "summary", "product_code", "quantity"],
            [["2026-10-29", "进货单", "单位A", "NI仓库", "测试", SKU, 1],
             ["2026-10-29", "进货单", "单位A", "NI仓库", "测试", code, 1]],
        )
        return routes._import_inventory(request, "导入.xlsx", generic)

    with pytest.raises(HTTPException) as exc:
        run()
    assert exc.value.status_code == 400
    assert exc.value.detail["code"] == "product_validation"
    [error] = exc.value.detail["errors"]
    assert error["row_number"] == 3
    assert error["product_code"] == code.strip()
    assert ("未匹配" if code.strip() else "商品编码不能为空") in error["reason"]
    assert_no_writes(repository)


def test_purchase_order_keeps_existing_archive_code_validation(context):
    repository, _request = context
    with pytest.raises(HTTPException, match="未匹配到当前品牌的商品信息档案"):
        routes._build_purchase_details_from_rows(
            repository, [{"product_code": "UNKNOWN", "quantity": "1"}],
            brand="ni", fallback_unit_price=Decimal("0"), require_archive_product_code=True,
        )
    assert_no_writes(repository)


@pytest.mark.parametrize("code", ["UNKNOWN", SKU + "99", SKU])
def test_purchase_order_preview_and_submit_still_require_valid_archive_barcodes(context, code):
    repository, request = context
    request.state.current_user["permissions"] = ["*"]
    repository.list_suppliers_by_exact_name.return_value = [{"name": "单位A", "brand": "ni"}]
    content = workbook(
        ["供应商", "商品编码", "数量", "采购单备注", "采购日期", "协议到货日期", "收货仓库", "经办人"],
        [["单位A", code, 2, "测试", "2026-10-29", "2026-11-01", "NI仓库", "测试"]],
    )
    for preview in ("true", "false"):
        with pytest.raises(HTTPException) as exc:
            routes._import_purchase_inventory(request, "采购.xlsx", {"document_type": "进货订单", "preview": preview}, content)
        assert exc.value.detail["code"] == "product_validation"
        assert exc.value.detail["errors"][0]["product_code"] == code
    assert_no_writes(repository)


def test_large_product_lookup_bounds_expanded_query_parameters(context):
    repository, _request = context
    product_codes = {f"BULK{index:05d}END39" for index in range(12500)} | {SKU + "39"}
    expanded_codes = {
        candidate
        for code in product_codes
        for candidate in routes._purchase_product_lookup_candidates(code, "ni")
    }
    # The previous two-column IN query exceeded PostgreSQL's parameter limit.
    assert len(expanded_codes) * 2 > 65535
    queries = []

    def capture_query(_connection, _cursor, statement, parameters, _context, _executemany):
        queries.append((statement, len(parameters)))

    with repository.engine.connect() as connection:
        event.listen(connection, "before_cursor_execute", capture_query)
        lookup = routes._load_purchase_product_lookup(connection, "ni", product_codes)
    assert set(lookup) == expanded_codes
    assert lookup[SKU]["_archive_identity_id"] == 1
    assert max(count for _statement, count in queries) <= 2 * routes.PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE
    batch_size = routes.PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE
    expected_batches = (len(expanded_codes) + batch_size - 1) // batch_size
    assert sum(
        f"FROM {JST_PRICE_TABLE.name} " in statement
        for statement, _count in queries
    ) == expected_batches
    for table in (PRODUCT_ARCHIVE_TABLES["ni"],):
        assert sum(f"FROM {table.name} " in statement for statement, _count in queries) == expected_batches
    assert sum(
        f"FROM {PRODUCT_ARCHIVE_IDENTITY_TABLE.name} " in statement
        for statement, _count in queries
    ) == 1
    assert not any(f"FROM {GJ_MERGED_PRODUCT_INFO_TABLE.name} " in statement for statement, _count in queries)
    assert not lookup["BULK00000END39"].get("_archive_matched")
    assert_no_writes(repository)


@pytest.mark.parametrize("brand", ["ni", "smiley"])
def test_product_lookup_batches_preserve_alias_order_prices_and_identity(context, monkeypatch, brand):
    repository, _request = context
    table = PRODUCT_ARCHIVE_TABLES[brand]
    today = datetime(2026, 10, 29)
    with repository.engine.begin() as connection:
        if brand == "smiley":
            connection.execute(CreateTable(table))
            connection.execute(CreateTable(SMILEY_FINE_TABLE))
        for product_id, sku, original_sku in (
            (10, "AA-STYLE", "ZZ-ALIAS"), (11, "MM-SECOND", "MM-SECOND"),
        ):
            connection.execute(table.insert().values(
                id=product_id, sku=sku, original_sku=original_sku,
                source_workbook="test.xlsx", source_sheet="商品", source_row_number=str(product_id), raw_payload={},
                product_name=f"档案-{sku}",
                color="黑色", color_code="01", barcode_build_rule="货号+尺码",
                lining_material="档案内里", size_range="测试尺码", updated_at=today,
            ))
            connection.execute(PRODUCT_ARCHIVE_IDENTITY_TABLE.insert().values(
                id=1000 + product_id, brand=brand, source_table=table.name,
                source_product_id=product_id, sku=sku, original_sku=original_sku,
                created_at=today, updated_at=today,
            ))
        for row_id, day, sku, original_sku, name in (
            (10, 27, "ZZ-ALIAS", "AA-STYLE", "旧资料"),
            (11, 28, "AA-STYLE", "ZZ-ALIAS", "货号最新资料"),
            (12, 29, "QQ-ERP-ONLY", "ZZ-ALIAS", "别名最新资料"),
        ):
            connection.execute(GJ_MERGED_PRODUCT_INFO_TABLE.insert().values(
                id=row_id, source_date=f"2026-10-{day}", source_date_value=date(2026, 10, day),
                goods_code=sku, original_goods_code=original_sku, product_name=name,
                updated_at=today,
            ))
        for row_id, sku, day, price in (
            (10, "AA-STYLE", 28, "10"), (11, "AA-STYLE", 29, "20"),
            (12, "ZZ-ALIAS", 28, "11"), (13, "ZZ-ALIAS", 29, "21"),
        ):
            connection.execute(JST_PRICE_TABLE.insert().values(
                id=row_id, source_date=f"2026-10-{day}", source_date_value=date(2026, 10, day),
                goods_code=sku, preset_price=price, updated_at=today,
            ))
        if brand == "smiley":
            for row_id, day, sku, original_sku, material in (
                (10, 27, "ZZ-ALIAS", "AA-STYLE", "旧鞋垫"),
                (11, 28, "AA-STYLE", "ZZ-ALIAS", "货号最新鞋垫"),
                (12, 29, "QQ-FINE-ONLY", "ZZ-ALIAS", "别名最新鞋垫"),
                (13, 29, "MM-SECOND", "MM-SECOND", "第二商品鞋垫"),
            ):
                connection.execute(SMILEY_FINE_TABLE.insert().values(
                    id=row_id, snapshot_date=date(2026, 10, day),
                    source_workbook="test.xlsx", source_sheet="商品", source_row_number=row_id,
                    sku=sku, original_sku=original_sku, insole_material=material, cost=Decimal("33.50"),
                    shop_sales={}, size_stock={}, return_rates={}, raw_payload={}, updated_at=today,
                ))

    product_codes = {"AA-STYLE", "ZZ-ALIAS", "MM-SECOND"}
    with repository.engine.connect() as connection:
        baseline = routes._load_purchase_product_lookup(connection, brand, product_codes)
        monkeypatch.setattr(routes, "PURCHASE_PRODUCT_LOOKUP_BATCH_SIZE", 2)
        queries = []

        def capture_query(_connection, _cursor, statement, parameters, _context, _executemany):
            queries.append((statement, len(parameters)))

        event.listen(connection, "before_cursor_execute", capture_query)
        lookup = routes._load_purchase_product_lookup(connection, brand, product_codes)
    assert lookup == baseline
    assert max(count for _statement, count in queries) <= 4
    assert lookup["AA-STYLE"]["product_name"] == "档案-AA-STYLE"
    assert lookup["ZZ-ALIAS"]["product_name"] == "档案-AA-STYLE"
    assert lookup["AA-STYLE"]["unit_price"] == Decimal("20")
    assert lookup["ZZ-ALIAS"]["unit_price"] == Decimal("21")
    for code, identity_id in (("AA-STYLE", 1010), ("ZZ-ALIAS", 1010), ("MM-SECOND", 1011)):
        assert lookup[code]["_archive_identity_id"] == identity_id
        assert lookup[code]["lining_material"] == "档案内里"
    if brand == "smiley":
        assert lookup["AA-STYLE"]["insole_material"] == "货号最新鞋垫"
        assert lookup["ZZ-ALIAS"]["insole_material"] == "别名最新鞋垫"
        assert lookup["MM-SECOND"]["unit_price"] == Decimal("33.50")


def test_purchase_order_uses_archive_material_even_with_legacy_and_import_values(context):
    repository, _request = context
    archive = PRODUCT_ARCHIVE_TABLES["ni"]
    with repository.engine.begin() as connection:
        connection.execute(archive.update().where(archive.c.id == 1).values(
            product_name="档案品名", insole_material="猪皮", cost=Decimal("94"),
        ))
        connection.execute(GJ_MERGED_PRODUCT_INFO_TABLE.insert().values(
            id=2, source_date="2026-10-29", goods_code=SKU, insole_material="猪皮（石墨烯振涛）",
        ))

    rows = [{"product_code": f"{SKU}39", "quantity": "2", "extra_fields": {
        "insole_material": "Excel 内的旧材质", "inner_color_code": "09",
    }}]
    context = routes._prepare_purchase_order_archive_context(repository, [(rows, "采购测试")])
    details = routes._build_purchase_details_from_rows(
        repository, rows, brand="", fallback_unit_price=Decimal("0"), document_type="进货订单",
        require_archive_product_code=True, archive_context=context,
    )
    assert details[0]["product_identity_id"] == 1
    assert details[0]["product_name"] == "档案品名"
    assert details[0]["extra_fields"]["insole_material"] == "猪皮"
    assert details[0]["extra_fields"]["inner_color_code"] == "09"
    assert details[0]["unit_price"] == "94"


@pytest.mark.parametrize("entry", ["purchase", "background", "reimport", "generic"])
@pytest.mark.parametrize("archive_price", [Decimal("102"), None, Decimal("0")])
def test_purchase_import_uses_only_archive_factory_price(context, entry, archive_price):
    repository, request = context
    request.state = SimpleNamespace(current_user={"permissions": ["*"]})
    archive = PRODUCT_ARCHIVE_TABLES["ni"]
    with repository.engine.begin() as connection:
        connection.execute(archive.update().where(archive.c.id == 1).values(cost=archive_price))
    repository.latest_document_costs.return_value = {SKU: Decimal("100")}
    repository.list_suppliers_by_exact_name.return_value = [{"name": "单位A", "brand": "ni"}]
    repository.get_record.return_value["document_type"] = "进货订单"

    if entry in {"purchase", "background"}:
        content = workbook(
            ["供应商", "商品编码", "数量", "单价", "采购单备注", "采购日期", "协议到货日期", "收货仓库", "经办人"],
            [["单位A", SKU + "39", 2, 88, "测试", "2026-10-29", "2026-11-01", "NI仓库", "测试"]],
        )
        form = {"document_type": "进货订单", "unit_price": "66"}
        preview = routes._import_purchase_inventory(request, "导入.xlsx", {**form, "preview": "true"}, content)
        assert preview == {"total": 1, "conflicts": []}
        assert_no_writes(repository)
        if entry == "background":
            repository.purchase_import_targets.return_value = {"1": None}
            repository.import_purchase_documents.return_value = {
                "created": 1, "replaced": 0, "skipped": 0, "details": 1, "records": [],
            }
            routes._import_purchase_inventory(request, "导入.xlsx", form, content, task_id="test")
            details = repository.import_purchase_documents.call_args.args[0][0]["details"]
        else:
            routes._import_purchase_inventory(request, "导入.xlsx", form, content)
            details = repository.create_details.call_args.args[0]
    elif entry == "reimport":
        content = workbook(["商品编码", "数量", "单价"], [[SKU + "39", 2, 88]])
        routes._reimport_inventory_details_from_excel(request, 1, "导入.xlsx", {"unit_price": "66"}, content)
        details = repository.merge_imported_details.call_args.args[1]
    else:
        content = workbook(
            ["date", "document_type", "supplier", "warehouse", "summary", "product_code", "quantity", "unit_price"],
            [["2026-10-29", "进货订单", "单位A", "NI仓库", "测试", SKU + "39", 2, 88]],
        )
        routes._import_inventory(request, "导入.xlsx", content)
        details = repository.create_details.call_args.args[0]

    repository.latest_document_costs.assert_not_called()
    assert len(details) == 1
    assert details[0]["product_identity_id"] == 1
    assert details[0]["unit_price"] == ("102" if archive_price else None)
    assert details[0]["amount"] == ("204" if archive_price else None)


def test_purchase_reimport_merges_ni_size_bands_without_losing_quantities(context):
    repository_mock, _ = context
    repository = object.__new__(InventoryRepository)
    repository.engine = repository_mock.engine
    metadata = MetaData()
    PRODUCT_ARCHIVE_IDENTITY_TABLE.to_metadata(metadata)
    for source in (INVENTORY_TABLE, INVENTORY_DETAIL_TABLE):
        table = source.to_metadata(metadata)
        table.c.id.type = Integer()
        table.create(repository.engine)
    with repository.engine.begin() as connection:
        connection.execute(INVENTORY_TABLE.insert().values(id=1, document_type="进货订单"))
        connection.execute(INVENTORY_DETAIL_TABLE.insert().values(
            id=1, document_id=1, product_identity_id=1, product_code=SKU, color_barcode="01",
            quantity=5, unit_price=100, amount=500, size_quantities={"39": "2", "45-46": "3"},
        ))
    content = workbook(["商品编码", "数量", "单价"], [[SKU + "39", 2, 88], [SKU + "45-46", 3, 88]])
    repository.list_suppliers_by_exact_name = repository_mock.list_suppliers_by_exact_name
    repository_mock.list_suppliers_by_exact_name.return_value = [{"name": "单位A", "brand": "ni"}]

    for prices, expected_merge, total in [
        ({"女": "102", "男": "120"}, {"added": 1, "updated": 1, "total": 2}, 564),
        ({"女": "125", "男": "125"}, {"added": 0, "updated": 2, "total": 2}, 625),
    ]:
        archive = PRODUCT_ARCHIVE_TABLES["ni"]
        with repository.engine.begin() as connection:
            connection.execute(archive.update().where(archive.c.id == 1).values(extra_fields={"gender_costs": prices}))
        details, _ = routes._build_purchase_details_from_excel(
            repository, content, brand="ni", fallback_unit_price=Decimal("66"), document_type="进货订单",
            purchase_order_supplier="单位A",
        )
        assert repository.merge_imported_details(1, details) == expected_merge
        with repository.engine.connect() as connection:
            rows = connection.execute(select(
                INVENTORY_DETAIL_TABLE.c.unit_price, INVENTORY_DETAIL_TABLE.c.size_quantities,
            )).all()
            assert {next(iter(sizes)): price for price, sizes in rows} == {
                "39": Decimal(prices["女"]), "45-46": Decimal(prices["男"]),
            }
            assert connection.execute(select(INVENTORY_TABLE.c.total_count, INVENTORY_TABLE.c.amount)).one() == (5, total)
