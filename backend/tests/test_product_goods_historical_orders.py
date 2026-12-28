from datetime import date
from pathlib import PureWindowsPath

from config import DEFAULT_EBLAN_PRODUCT_GOODS_ORDER_SOURCE
from scripts.import_product_goods_historical_orders import _order_date
from scripts.import_product_goods_historical_orders_daily import BrandSource, _date_hint, latest_workbook


def test_order_date_prefers_the_explicit_date_column():
    assert _order_date(
        (date(2024, 6, 5), "SKU", 3, "唯品", 2024, 6),
        {"date": 0, "year": 4, "month": 5},
    ) == date(2024, 6, 5)


def test_order_date_falls_back_to_year_and_month():
    assert _order_date(
        (None, "SKU", 3, "唯品", 2024, 6),
        {"date": 0, "year": 4, "month": 5},
    ) == date(2024, 6, 1)


def test_order_date_uses_year_and_month_when_the_recorded_date_is_inconsistent():
    assert _order_date(
        (date(2021, 1, 1), "SKU", 3, "唯品", 2024, 6),
        {"date": 0, "year": 4, "month": 5},
    ) == date(2024, 6, 1)


def test_workbook_date_hint_uses_the_filename_and_parent_year(tmp_path):
    workbook = tmp_path / "2026年" / "7月份" / "赫德货品表（千百度男鞋）7.22.xlsx"
    workbook.parent.mkdir(parents=True)
    workbook.touch()

    assert _date_hint(workbook) == date(2026, 7, 22)


def test_eblan_order_source_defaults_to_brand_root():
    root = PureWindowsPath(DEFAULT_EBLAN_PRODUCT_GOODS_ORDER_SOURCE)
    assert root.parts[-2:] == ("商品运营货品表", "伊伴")


def test_eblan_latest_workbook_follows_month_and_year_rollover(tmp_path):
    root = tmp_path / "伊伴"
    source = BrandSource("eblan", root, ("伊伴货品表",))

    def workbook(month, name):
        path = root / month[:4] / month / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
        return path

    december = workbook("2026-12", "伊伴货品表（12.28）.xlsm")
    workbook("2026-07", "伊伴货品表（07.31）.xlsm")
    workbook("2026-12", "~$伊伴货品表（12.29）.xlsm")
    workbook("2026-12", "其他货品表（12.30）.xlsx")
    assert latest_workbook(source) == december

    january = workbook("2027-01", "伊伴货品表（01.02）.xlsx")
    december.touch()
    assert latest_workbook(source) == january
