from datetime import date, timedelta
from io import BytesIO
import os
from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook
import pytest
from sqlalchemy import create_engine, text

from api.routes.new_product_stocking import router
from domain.new_product_stocking import stocking_decision
from domain.schema import PRODUCT_ARCHIVE_TABLES
from domain.size_group_schema import SIZE_GROUP_ITEMS_TABLE, SIZE_GROUPS_TABLE
from domain.vip_schema import VIP_DAILY_TABLE
from storage import new_product_stocking


def test_observation_confirms_at_eighty_percent_and_gaps_allocate_the_full_lot():
    end = date(2026, 11, 30)
    values = dict(launch=end - timedelta(days=8), cutoff=end, sizes=["230", "235"],
                  size_sales={"230": 9, "235": 9}, available={"230": 2, "235": -1},
                  in_transit={"230": 0, "235": 4}, stock_seen=True, unmatched_sizes=False)
    nonbroken = {**values, "available": {"230": 2, "235": 1}}
    first = stocking_decision(**nonbroken, days={end: 24})
    assert first["group"] == "watch" and first["suggested_quantity"] is None
    days = {end - timedelta(days=1): 20, end: 16}
    confirmed = stocking_decision(**nonbroken, days=days)
    assert confirmed["group"] == "stocking" and confirmed["suggested_quantity"] == 40
    assert "80%" in confirmed["reason"]
    under_ratio = stocking_decision(**nonbroken, days={**days, end: 15})
    assert under_ratio["group"] == "watch" and under_ratio["suggested_quantity"] is None
    assert stocking_decision(**nonbroken, days={end - timedelta(days=1): 5, end: 4})["suggested_quantity"] is None
    risk = stocking_decision(**values, days=days)
    assert risk["group"] == "size_risk" and risk["broken_sizes"] == ["235"]
    assert risk["suggested_by_size"] == {"230": 21, "235": 19}
    pending = stocking_decision(**{**values, "unmatched_sizes": True}, days=days)
    assert pending["suggested_quantity"] is None and "无法匹配" in pending["reason"]


@pytest.mark.parametrize("daily,expected", [(10, 40), (15, 60), (20, 80), (25, 100), (35, 200), (60, 200)])
def test_purchase_tiers_follow_the_net_gap_and_stock_coverage(daily, expected):
    cutoff = date(2026, 12, 3)
    days = {cutoff - timedelta(days=offset): daily for offset in range(4)}
    data = dict(launch=cutoff - timedelta(days=15), cutoff=cutoff, days=days, sizes=["235"],
                size_sales={"235": daily * 4}, available={"235": 1}, in_transit={"235": 0},
                stock_seen=True, unmatched_sizes=False)
    result = stocking_decision(**data)
    assert result["suggested_by_size"] == {"235": expected}
    assert result["shortage"] == daily * 4 - 1
    assert stocking_decision(**{**data, "in_transit": {"235": daily * 4}}) is None
    broken = stocking_decision(**{**data, "available": {"235": 0}, "in_transit": {"235": daily * 4}})
    assert broken["group"] == "size_risk" and broken["suggested_quantity"] is None


def test_stocking_season_end_and_falling_sales_reduce_demand():
    end = date(2026, 11, 28)
    days = {end - timedelta(days=offset): (12 if offset >= 7 else 10 if 3 <= offset < 6 else 5) for offset in range(14)}
    data = dict(launch=end - timedelta(days=18), cutoff=end, days=days, sizes=["235"],
                size_sales={"235": 50}, available={"235": 0}, in_transit={}, stock_seen=True, unmatched_sizes=False)
    declining = stocking_decision(**data)
    assert (declining["lifecycle"], declining["demand"]) == ("衰退期", 25)
    controlled = stocking_decision(**data, year="2026", season="秋季")
    assert (controlled["lifecycle"], controlled["demand"]) == ("控量期", 25)
    ended = stocking_decision(**data, year="2026", season="秋季", business_day=date(2026, 12, 1))
    assert (ended["lifecycle"], ended["demand"], ended["suggested_quantity"]) == ("结束期", 0, None)


def test_eblan_stocking_routes_use_net_sales_stock_and_real_excel(monkeypatch):
    url = os.getenv("TEST_STOCK_OVERVIEW_DATABASE_URL")
    if not url:
        pytest.skip("requires isolated PostgreSQL")
    schema = f"new_product_stocking_{uuid4().hex}"
    admin = create_engine(url)
    with admin.begin() as conn:
        conn.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
    engine = create_engine(url, connect_args={"options": f"-c search_path={schema}"})
    today, cutoff = date(2026, 12, 3), date(2026, 11, 30)
    monkeypatch.setattr(new_product_stocking, "business_today", lambda: today)
    monkeypatch.setattr(new_product_stocking, "_cached", None)
    eblan = PRODUCT_ARCHIVE_TABLES["eblan"]
    other = PRODUCT_ARCHIVE_TABLES["yandou"]

    try:
        for table in (eblan, other, SIZE_GROUPS_TABLE, SIZE_GROUP_ITEMS_TABLE):
            table.create(engine)
        with engine.begin() as conn:
            keys = {"source_workbook": "test", "source_sheet": "test", "source_row_number": "1", "raw_payload": {},
                    "launch_date": "2026-11-25", "size_range": "test", "product_level": "B"}
            conn.execute(eblan.insert(), [
                {**keys, "id": 1, "sku": "EBLAN-A", "original_sku": "EBLAN"},
                {**keys, "id": 2, "sku": "EBLAN-B", "original_sku": "EBLAN", "product_level": None},
            ])
            conn.execute(other.insert(), {**keys, "id": 1, "sku": "OTHER"})
            conn.execute(SIZE_GROUPS_TABLE.insert(), {"id": 1, "name": "test"})
            conn.execute(SIZE_GROUP_ITEMS_TABLE.insert(), {"size_group_id": 1, "size_name": "235", "barcode": "235"})
            for sql in (
                "CREATE TABLE jst_full_stock (sync_date date, product_code text, style_code text, size text, available_qty int, purchase_in_transit_qty int)",
                "CREATE TABLE jst_daily_sales (sales_date date, product_code text, style_code text, color_spec text, barcode text, channel text, sales_quantity int, return_quantity int, net_sales_quantity int)",
                "CREATE TABLE vip_daily_sales (sales_date date, goods_code text, style_code text, size_name text, barcode text, sales_quantity int, return_quantity int)",
            ):
                conn.exec_driver_sql(sql)
            conn.exec_driver_sql(f"CREATE TABLE {VIP_DAILY_TABLE.name} (id int, goods_code text, period text, main_style text, report_type text, report_end_date date, updated_at timestamp)")
            conn.execute(text(f"""INSERT INTO {VIP_DAILY_TABLE.name} VALUES
                (1, 'EBLAN-A', '1d', :old_style, :report, :earlier, :earlier),
                (2, 'EBLAN-A', '1d', '', :report, :day, :day),
                (3, 'EBLAN-A', '3d', :style, :report, :earlier, :earlier),
                (4, 'EBLAN-A', '7d', :old_style, :report, :day, :day),
                (5, 'EBLAN-B', '1d', :old_style, :comparison, :day, :day),
                (6, 'EBLAN', '1d', :old_style, :report, :day, :day)"""),
                         {"style": "雪地靴", "old_style": "马丁靴", "report": "罗盘", "comparison": "环比",
                          "day": cutoff, "earlier": cutoff - timedelta(days=1)})
            for source in ("jst_daily_sales", "vip_daily_sales"):
                conn.execute(text(f"INSERT INTO {source}(sales_date) SELECT CAST(d AS date) FROM generate_series(CAST(:start AS date), CAST(:end AS date), interval '1 day') d"),
                             {"start": cutoff - timedelta(days=7), "end": cutoff})
            conn.execute(text("INSERT INTO jst_daily_sales(sales_date) VALUES (:day)"), {"day": cutoff + timedelta(days=1)})
            conn.execute(text("""INSERT INTO jst_daily_sales VALUES
                (:day, 'EBLAN-A', '', '黑;235', '', :tmall, 12, 2, 10),
                (:previous, 'EBLAN-A', '', '黑;235', '', :tmall, 20, 0, 20),
                (:day, 'EBLAN-A', '', '黑;235', '', :vip, 30, 0, 30),
                (:day, 'EBLAN-B', '', '黑;235', '', :tmall, 7, 0, 7),
                (:day, 'OTHER', '', '235', '', :tmall, 70, 0, 70)"""),
                         {"day": cutoff, "previous": cutoff - timedelta(days=1), "tmall": "伊伴-天猫旗舰店", "vip": "伊伴-唯品会"})
            conn.execute(text("INSERT INTO vip_daily_sales VALUES (:day, 'EBLAN-A', '', '235', '', 20, 10)"), {"day": cutoff})
            conn.execute(text("""INSERT INTO jst_full_stock VALUES
                (:day, 'EBLAN-A', '', '235', -1, 5), (:day, 'EBLAN-B', '', '235', 22, 0),
                (:day, 'OTHER', '', '235', 0, 0)"""), {"day": today})

        repo = SimpleNamespace(engine=engine, product_archive_brands=lambda: ("eblan", "yandou"),
                               _table_for_brand=PRODUCT_ARCHIVE_TABLES.__getitem__)
        app = FastAPI()
        app.state.repository = repo
        app.include_router(router)

        @app.middleware("http")
        async def permissions(request, call_next):
            request.state.current_user = {"permissions": request.headers.get("permissions", "product.view").split(",")}
            return await call_next(request)

        with TestClient(app) as client:
            url = "/stock-alerts/new-product-stocking"
            response = client.get(url)
            assert response.status_code == 200
            data = response.json()
            assert data["brand"] == "eblan" and data["sales_end"] == cutoff.isoformat()
            assert data["counts"] == {"stocking": 0, "size_risk": 1, "watch": 1}
            assert [item["sku"] for item in data["items"]] == ["EBLAN-A", "EBLAN-B"]
            risk = data["items"][0]
            assert (risk["sales_7"], risk["available"], risk["in_transit"]) == (40, -1, 5)
            assert (risk["lifecycle"], risk["coverage"], risk["shortage"]) == ("启动期", 4, 36)
            assert risk["main_style"] == "雪地靴" and risk["level"] == "B"
            assert data["items"][1]["main_style"] is None and data["items"][1]["level"] is None
            assert risk["suggested_by_size"] == {"235": 40}
            assert client.get(url + "/export").status_code == 403
            export = client.get(url + "/export", headers={"permissions": "product.view,product.export"})
            assert export.status_code == 200
            workbook = load_workbook(BytesIO(export.content), read_only=True)
            try:
                header, row = list(workbook["断码预警"].values)
                assert row[header.index("235")] == 40
                assert row[header.index("近7天净销量")] == 40
                assert row[header.index("库存覆盖")] == 4
                assert row[header.index("需求缺口")] == 36
                assert row[header.index("商品等级")] == "B"
                assert row[header.index("主款式")] == "雪地靴"
                assert list(workbook["重点观察次日销售"].values)[1][0] == "EBLAN-B"
            finally:
                workbook.close()
    finally:
        engine.dispose()
        with admin.begin() as conn:
            conn.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
        admin.dispose()
