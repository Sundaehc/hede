from contextlib import nullcontext
from datetime import date
from types import SimpleNamespace

from storage import seasonal_item_review


def test_recent_channel_windows_include_cutoff_and_preserve_deduplication_and_coverage(monkeypatch):
    def day(number):
        return date(2026, 10, number)

    key = ("cbanner_mens", 1)
    matcher = SimpleNamespace(
        products={key: {"sku": "ITEM01"}},
        source_codes=lambda _: {"ITEM01"},
        resolve=lambda goods, style: key if goods == "ITEM01" else None,
    )
    inspector = SimpleNamespace(
        has_table=lambda _: False,
        get_columns=lambda _: [{"name": "return_quantity"}],
    )
    monkeypatch.setattr(
        seasonal_item_review,
        "_sales_dates",
        lambda connection, name, end, start: [
            day(n) for n in range(1, 21) if name == "jst_daily_sales" or n != 13
        ],
    )

    class SalesConnection:
        def execution_options(self, **options):
            return self

        def execute(self, statement, params):
            if "FROM vip_daily_sales" in statement.text:
                assert "OR coalesce(return_quantity,0) <> 0" in statement.text
                return nullcontext([
                    (day(16), "ITEM01", "", 2, 0, True),
                    (day(18), "ITEM01", "", 4, 1, False),
                    (day(19), "ITEM01", "", 0, 2, False),
                ])
            assert "FROM jst_daily_sales" in statement.text
            return nullcontext([
                (day(1), "ITEM01", "", "天猫", 4, 3),
                (day(13), "ITEM01", "", "天猫", 3, 3),
                (day(14), "ITEM01", "", "天猫", 0, -1),
                (day(16), "ITEM01", "", "天猫", 2, 0),
                (day(18), "ITEM01", "", "唯品", 50, 50),
                (day(19), "ITEM01", "", "唯品", 0, -2),
                (day(20), "ITEM01", "", "天猫", 5, 4),
                (day(20), "OTHER", "", "天猫", 99, 99),
            ])

    sales = seasonal_item_review._channel_sales(SalesConnection(), inspector, matcher, key, day(1), day(20))

    assert sales["first_sale_date"] == day(1)
    assert sales["missing_days"] == 1
    assert sales["vip_returns_incomplete"] is True
    assert [(row["days"], row["start"], row["elapsed_days"]) for row in sales["windows"]] == [
        (1, day(20), 1), (3, day(18), 3), (5, day(16), 5),
        (7, day(14), 7), (15, day(6), 15), (30, day(1), 20),
    ]
    assert all(row["end"] == day(20) for row in sales["windows"])
    windows = {row["days"]: row for row in sales["windows"]}
    assert windows[1]["channels"] == [{"channel": "天猫", "gross_sales": 5, "net_sales": 4}]
    assert windows[3]["channels"][1] == {"channel": "唯品", "gross_sales": 4, "net_sales": 1}
    assert windows[3]["vip_returns_incomplete"] is False
    assert windows[5]["vip_returns_incomplete"] is True
    assert windows[5]["channels"][0] == {"channel": "天猫", "gross_sales": 7, "net_sales": 4}
    assert windows[7]["channels"][0] == {"channel": "天猫", "gross_sales": 7, "net_sales": 3}
    for days in (15, 30):
        assert windows[days]["missing_days"] == 1
        assert windows[days]["channels"] == []
    assert [(row["date"], row["channel"], row["gross_sales"], row["net_sales"]) for row in sales["daily"]] == [
        (day(1), "天猫", 4, 3), (day(14), "天猫", 0, -1),
        (day(16), "唯品", 2, 2), (day(16), "天猫", 2, 0),
        (day(18), "唯品", 4, 3), (day(19), "唯品", 0, -2), (day(20), "天猫", 5, 4),
    ]
