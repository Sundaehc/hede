from datetime import datetime
from io import BytesIO

import pytest
from openpyxl import load_workbook
from sqlalchemy import create_engine, event
from sqlalchemy.schema import CreateTable

from api.warehouse_inventory_export import build_ending_inventory_workbook
from domain.inventory_schema import (
    GENERAL_CUSTOMER_SHOP_TABLE, GENERAL_CUSTOMER_UNIT_TABLE, INVENTORY_DETAIL_TABLE,
    INVENTORY_TABLE, SUPPLIER_BRAND_TABLE,
)
from domain.product_archive_identity_schema import PRODUCT_ARCHIVE_IDENTITY_TABLE
from domain.schema import PRODUCT_ARCHIVE_TABLES
from domain.size_group_schema import SIZE_GROUP_ITEMS_TABLE, SIZE_GROUPS_TABLE
from storage.inventory_repository import InventoryRepository
from storage.warehouse_inventory_cache import WarehouseInventoryCache


@pytest.fixture
def repo():
    repository = InventoryRepository.__new__(InventoryRepository)
    engine = repository.engine = create_engine("sqlite://")
    event.listen(engine, "connect", lambda conn, _: conn.create_function("date_trunc", 2, lambda _, dt: dt))
    with engine.begin() as conn:
        for table in (INVENTORY_TABLE, INVENTORY_DETAIL_TABLE, GENERAL_CUSTOMER_SHOP_TABLE,
                      GENERAL_CUSTOMER_UNIT_TABLE, SUPPLIER_BRAND_TABLE, PRODUCT_ARCHIVE_IDENTITY_TABLE,
                      SIZE_GROUPS_TABLE, SIZE_GROUP_ITEMS_TABLE, *PRODUCT_ARCHIVE_TABLES.values()):
            conn.execute(CreateTable(table))
        conn.execute(SIZE_GROUPS_TABLE.insert().values(id=1, name="男鞋"))
        conn.execute(SIZE_GROUP_ITEMS_TABLE.insert(), [
            dict(id=1, size_group_id=1, size_name="240", barcode="240"),
            dict(id=2, size_group_id=1, size_name="41", barcode="255"),
        ])
        conn.execute(PRODUCT_ARCHIVE_TABLES["yandou"].insert().values(
            id=1, sku="0101120DA01", original_sku="OLD", size_range="男鞋", color_code="99",
            barcode_build_rule="货号+颜色代码+尺码", source_workbook="", source_sheet="",
            source_row_number="1", raw_payload={},
        ))
    yield repository
    engine.dispose()


def add(repo, i, sku="0101120DA01", *, color="01", sizes=None, quantity=None, extra=None,
        date="2026-12-01", warehouse="A", deleted=False, price=1, brand="yandou", kind="进货单"):
    if sizes is None:
        sizes = {"240": 1}
    with repo.engine.begin() as conn:
        conn.execute(INVENTORY_TABLE.insert().values(
            id=i, document_number=f"D{i}", date=date, document_type=kind, raw_payload={"brand": brand},
            warehouse=warehouse, deleted_at=datetime(2026, 12, 21) if deleted else None,
        ))
        conn.execute(INVENTORY_DETAIL_TABLE.insert().values(
            id=i, document_id=i, product_code=sku, color_name="黑色", color_barcode=color,
            quantity=sum(sizes.values()) if quantity is None else quantity,
            size_quantities=sizes, extra_fields=extra, unit_price=price,
        ))


def stock(repo, **kwargs):
    args = dict(warehouse_name="A", date_start="2026-12-01", date_end="2026-12-22",
                page=1, page_size=20, display_mode="barcode")
    return repo.get_warehouse_inventory(**{**args, **kwargs})


@pytest.mark.parametrize("cached", [False, True])
def test_document_code_and_color_win_per_size_and_export_without_changing_totals(repo, cached):
    add(repo, 1, sizes={"240": 1, "41": 4}, date="2026-11-02", color=None)
    add(repo, 2, sizes={"240": 3, "41": 2}, extra={
        "size_code_sku": "0101120DA01", "size_code:41": "001-ORIGINAL-255",
    }, kind="批发销售单")
    for i, overrides in enumerate((dict(deleted=True), dict(warehouse="B"), dict(date="2026-12-23"),
                                   dict(price=0), dict(kind="进货订单")), 3):
        add(repo, i, color="22", sizes={"41": 1}, extra={
            "size_code_sku": "0101120DA01", "size_code:41": "WRONG",
        }, **overrides)
    if cached:
        repo._warehouse_inventory_cache = WarehouseInventoryCache()
        repo._warehouse_inventory_version = lambda: "v1"
    result = stock(repo)
    rows = {r["size_name"]: r for r in result["items"]}
    assert result["total"] == 2
    assert rows["240"]["barcode"] == "0101120DA0101240"
    assert rows["240"]["color_barcode"] == "01"
    assert rows["41"]["barcode"] == "001-ORIGINAL-255"
    assert rows["41"]["size_barcode"] == "255"
    assert all(not r["barcode_issue"] for r in rows.values())
    assert result["totals"] == stock(repo, display_mode="goods")["totals"]
    assert stock(repo, page_size=1, page=2)["items"][0]["barcode"] == "001-ORIGINAL-255"
    buf = BytesIO()
    book = build_ending_inventory_workbook(stock(repo, ending_nonzero=True), display_mode="barcode")
    book.save(buf)
    book.close()
    book = load_workbook(buf, read_only=True)
    try:
        rows = list(book.active.values)
        assert [(r[3], r[11]) for r in rows[1:-1]] == [("0101120DA0101240", -2), ("001-ORIGINAL-255", 2)]
        assert rows[-1][-1] == 0
    finally:
        book.close()


def test_unlinked_documents_with_or_without_color_and_archive_fallback(repo):
    add(repo, 1, sku="0101120D01K0", color="1K", sizes={"250": 1})
    add(repo, 2, sku="NOARCHIVE", color="04", sizes={"41": 2}, extra={"size_range": "男鞋"})
    add(repo, 3, color=None)
    add(repo, 4, sku="NI-TEST", color="03", sizes={"39": 1}, brand="ni")
    add(repo, 5, sku="UNKNOWN", color=None)
    rows = {r["product_code"]: r for r in stock(repo)["items"]}
    assert rows["0101120D01K0"]["barcode"] == "0101120D01K01K250"
    assert rows["NOARCHIVE"]["barcode"] == "NOARCHIVE04255"
    assert rows["0101120DA01"]["barcode"] == "0101120DA0199240"
    assert rows["NI-TEST"]["barcode"] == "NI-TEST39"
    assert rows["UNKNOWN"]["barcode"] == ""
    assert "未匹配商品档案" in rows["UNKNOWN"]["barcode_issue"]


def test_conflicting_codes_and_inconsistent_size_totals_do_not_invent_codes(repo):
    for i, color in enumerate(("01", "02"), 1):
        add(repo, i, color=color, sizes={"41": 1, "240": 1}, quantity=3, extra={
            "size_code_sku": "0101120DA01", "size_code:41": f"CODE{i}",
        })
    rows = {r["size_name"]: r for r in stock(repo, product_code="0101120")["items"]}
    assert all(not r["barcode"] for r in rows.values())
    assert "多个单据商品编码" in rows["41"]["barcode_issue"]
    assert "多个单据颜色条码" in rows["240"]["barcode_issue"]
    assert "尺码数量缺失" in rows[""]["barcode_issue"]
    assert sum(int(r["ending_qty"]) for r in rows.values()) == 6


def test_legacy_full_code_is_not_appended_twice_and_size_groups_are_checked(repo):
    add(repo, 1, sku="STYLE010240", color="10", sizes={"240": 1})
    add(repo, 2, sku="STYLE02", color="01", sizes={"32": 1}, extra={"size_range": "男鞋"})
    add(repo, 3, sku="STYLE03", color="02", sizes={"42": 1}, extra={
        "size_code_sku": "OLD", "size_code:42": "STALE",
    })
    rows = {r["product_code"]: r for r in stock(repo)["items"]}
    assert rows["STYLE010240"]["barcode"] == "STYLE010240"
    assert not rows["STYLE02"]["barcode"]
    assert "尺码组" in rows["STYLE02"]["barcode_issue"]
    assert rows["STYLE03"]["barcode"] == "STYLE030242"


@pytest.mark.parametrize("cached", [False, True])
def test_historical_size_outside_range_requires_a_confirmed_unambiguous_barcode(repo, cached):
    with repo.engine.begin() as conn:
        conn.execute(SIZE_GROUPS_TABLE.insert().values(id=2, name="全尺码"))
        conn.execute(SIZE_GROUP_ITEMS_TABLE.insert(), [
            dict(id=3, size_group_id=2, size_name="225", barcode="225"),
            dict(id=4, size_group_id=2, size_name="41", barcode="41"),
            dict(id=5, size_group_id=2, size_name="255", barcode="255"),
            dict(id=6, size_group_id=2, size_name="42", barcode="260"),
        ])
    if cached:
        repo._warehouse_inventory_cache = WarehouseInventoryCache()
        repo._warehouse_inventory_version = lambda: "v1"
    add(repo, 1, sizes={"225": 1, "41": 2}, kind="批发销售单", date="2026-11-30")
    add(repo, 2, sku="LEGACY", sizes={"225": 1, "41": 1, "255": 1, "42": 1, "999": 1},
        extra={"size_range": "已停用"})
    result = stock(repo)
    rows = {(r["product_code"], r["inventory_size_key"]): r for r in result["items"]}
    assert rows["0101120DA01", "225"]["barcode"] == "0101120DA0101225"
    assert rows["0101120DA01", "225"]["ending_qty"] == "-1"
    assert rows["0101120DA01", "41"]["barcode"] == "0101120DA0101255"
    assert rows["LEGACY", "225"]["barcode"] == "LEGACY01225"
    assert rows["LEGACY", "225"]["size_barcode"] == "225"
    assert not rows["LEGACY", "225"]["barcode_issue"]
    for key in ("41", "255", "42", "999"):
        assert not rows["LEGACY", key]["barcode"]
        assert "尺码组" in rows["LEGACY", key]["barcode_issue"]
    assert stock(repo, page_size=1)["items"][0]["barcode"] == "0101120DA0101225"
    assert result["totals"] == stock(repo, display_mode="goods")["totals"]
    # A new conflicting mapping invalidates the fallback even on a cached page.
    with repo.engine.begin() as conn:
        conn.execute(SIZE_GROUPS_TABLE.insert().values(id=3, name="第三组"))
        conn.execute(SIZE_GROUP_ITEMS_TABLE.insert().values(id=7, size_group_id=3, size_name="225", barcode="A"))
    assert not stock(repo, page_size=1)["items"][0]["barcode"]


def test_unallocated_inventory_keeps_separate_balances_and_document_examples_in_export(repo):
    add(repo, 1, sku="YDYP", sizes={}, quantity=129, kind="批发销售单")
    add(repo, 2, sku="YDYP00111001", sizes={}, quantity=129, kind="报溢单")
    add(repo, 3, sku="YDYP", sizes={"240": 1}, quantity=1, extra={"size_code_sku": "YDYP", "size_code:240": "REAL"})
    result = stock(repo, ending_nonzero=True)
    buf = BytesIO()
    book = build_ending_inventory_workbook(result, display_mode="barcode")
    book.save(buf)
    book.close()
    exported = load_workbook(buf, read_only=True, data_only=True)
    try:
        rows = list(exported.active.values)
    finally:
        exported.close()
    assert rows[1][3] == "REAL"
    assert [(r[0], r[3], r[5], r[-1]) for r in rows[2:-1]] == [
        ("YDYP", None, None, -129), ("YDYP00111001", None, None, 129),
    ]
    assert "尺码数量缺失" in rows[2][7] and "D1" in rows[2][7]
    assert "尺码数量缺失" in rows[3][7] and "D2" in rows[3][7]
    assert rows[-1][-1] == 1


def test_changes_only_keep_imported_codes_for_unchanged_product_and_remaining_sizes():
    from api.routes.inventory import _retain_detail_size_codes

    original = dict(product_identity_id=1, product_code="A", color_barcode="01",
                    size_quantities={"35": 1, "36": 1}, extra_fields={
                        "size_code_sku": "A", "size_code:35": "A0135", "size_code:36": "A0136",
                    })
    updated = dict(extra_fields={"size_range": "女鞋"}, size_quantities={"35": 4}, remark="新备注")
    _retain_detail_size_codes(updated, original)
    assert updated["extra_fields"] == {"size_range": "女鞋", "size_code_sku": "A", "size_code:35": "A0135"}
    for change in (dict(product_code="B"), dict(color_barcode="02"), dict(product_identity_id=3)):
        _retain_detail_size_codes(change, original)
        assert change["extra_fields"] == {}
    supplied = {"extra_fields": dict(original["extra_fields"])}
    _retain_detail_size_codes(supplied)
    assert supplied["extra_fields"] == {}
