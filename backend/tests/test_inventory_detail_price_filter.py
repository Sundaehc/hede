from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.pool import StaticPool

from api.auth_middleware import auth_middleware
from api.routes.inventory import list_inventory_detail_unit_price_options, list_inventory_details, router
from domain.inventory_schema import INVENTORY_DETAIL_TABLE, INVENTORY_TABLE
from storage.inventory_repository import InventoryRepository


class _Repository:
    def __init__(self) -> None:
        self.received: dict[str, object] = {}

    def get_record(self, record_id: int):
        return {"id": record_id, "document_type": "进货单"}

    def list_details_page(self, document_id: int, **kwargs):
        self.received = {"document_id": document_id, **kwargs}
        return {"items": [], "total": 0, "page": kwargs["page"], "page_size": kwargs["page_size"]}

    def list_detail_unit_price_options(self, document_id: int, **kwargs):
        self.received = {"document_id": document_id, **kwargs}
        return {
            "items": [
                {"value": "156.5", "count": 34},
                {"value": None, "count": 2},
            ],
            "total": 2,
            "truncated": False,
        }


def _request(repository: _Repository):
    return SimpleNamespace(state=SimpleNamespace(), app=SimpleNamespace(state=SimpleNamespace(inventory_repository=repository)))


def test_inventory_detail_price_filter_is_applied_to_paged_query() -> None:
    repository = _Repository()

    result = list_inventory_details(
        _request(repository),
        42,
        page=2,
        page_size=100,
        unit_price_values="99.50,199.90",
    )

    assert result["total"] == 0
    assert repository.received == {
        "document_id": 42,
        "page": 2,
        "page_size": 100,
        "unit_price_values": [Decimal("99.50"), Decimal("199.90")],
        "product_code": None,
        "product_code_values": None,
    }


def test_detail_code_search_is_literal_and_scoped_before_pagination(monkeypatch: pytest.MonkeyPatch) -> None:
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    event.listen(engine, "connect", lambda db, _: db.create_function("date_trunc", 2, lambda unit, value: value))
    repository = object.__new__(InventoryRepository)
    repository.engine = engine
    try:
        INVENTORY_TABLE.create(engine)
        INVENTORY_DETAIL_TABLE.create(engine)
        with engine.begin() as connection:
            connection.execute(INVENTORY_TABLE.insert(), [
                {"id": 42, "document_type": "进货单"},
                {"id": 43, "document_type": "进货订单"},
            ])
            connection.execute(INVENTORY_DETAIL_TABLE.insert().values(
                extra_fields={"size_range": "35-36", "size_labels": "35|36"},
            ), [
                {"id": 1, "document_id": 42, "product_code": "UNRELATED", "unit_price": 99},
                {"id": 2, "document_id": 42, "product_code": "SH-QG653-A", "unit_price": 99},
                {"id": 3, "document_id": 42, "product_code": "SH-qg653-B", "unit_price": 120},
                {"id": 4, "document_id": 43, "product_code": "SH-QG653-C", "unit_price": 99},
                {"id": 5, "document_id": 42, "product_code": "SH-_%", "unit_price": 120},
                {"id": 6, "document_id": 42, "product_code": None, "unit_price": 99},
                {"id": 7, "document_id": 42, "product_code": "", "unit_price": 120},
                {"id": 8, "document_id": 42, "product_code": "SH-QG653-A-EXTRA", "unit_price": 99},
            ])
        app = FastAPI()
        app.middleware("http")(auth_middleware)
        app.state.auth_repository = object()
        app.state.inventory_repository = repository
        app.include_router(router)
        monkeypatch.setattr("api.auth_middleware.get_current_user_from_request", lambda request: {
            "role_code": "employee", "permissions": ["inventory.history_readonly"],
            "page_access": {"/inventory": "allow", "/purchase-orders": "deny"},
            "page_levels": {"/inventory": "ro"},
        })
        with TestClient(app) as client:
            response = client.get("/inventory/42/details", params={"product_code": " qg65 ", "page": 2, "page_size": 1})
            assert response.status_code == 200
            page = response.json()
            literal = client.get("/inventory/42/details", params={"product_code": "_%"}).json()
            unfiltered = client.get("/inventory/42/details", params={"product_code": " ", "page_size": 1}).json()
            options_response = client.get("/inventory/42/details/product-code-options")
            assert options_response.status_code == 200
            checked_response = client.post("/inventory/42/details/query", json={
                "page": 2, "page_size": 1,
                "product_code_values": ["SH-QG653-A", "SH-_%", None], "unit_price_values": "99",
            })
            assert checked_response.status_code == 200
            assert client.get("/inventory/43/details/product-code-options").status_code == 403
            assert client.post("/inventory/43/details/query", json={"product_code_values": ["SH-QG653-C"]}).status_code == 403
        assert unfiltered["total"] == 7
        assert [row["id"] for row in literal["items"]] == [5]
        assert page["total"] == 3
        assert [row["id"] for row in page["items"]] == [3]
        assert {item["value"]: item["count"] for item in options_response.json()["items"]} == {
            None: 2, "SH-_%": 1, "SH-QG653-A": 1, "SH-QG653-A-EXTRA": 1, "SH-qg653-B": 1, "UNRELATED": 1,
        }
        assert checked_response.json()["total"] == 2
        assert [row["id"] for row in checked_response.json()["items"]] == [6]
        priced = repository.list_details_page(
            42, product_code="QG65", unit_price_values=[Decimal("99")], page=1, page_size=100,
        )
        assert priced["total"] == 2
        assert [row["id"] for row in priced["items"]] == [2, 8]
    finally:
        engine.dispose()


def test_inventory_detail_price_filter_parses_selected_values_and_blank() -> None:
    repository = _Repository()

    list_inventory_details(
        _request(repository),
        42,
        page=1,
        page_size=100,
        unit_price_values="156.50,190,__blank__,156.50",
    )

    assert repository.received["unit_price_values"] == [
        Decimal("156.50"),
        Decimal("190"),
        None,
    ]


def test_inventory_detail_price_filter_rejects_empty_selected_values() -> None:
    repository = _Repository()

    with pytest.raises(HTTPException) as exc_info:
        list_inventory_details(
            _request(repository),
            42,
            page=1,
            page_size=100,
            unit_price_values=",",
        )

    assert exc_info.value.status_code == 400
    assert exc_info.value.detail == "请至少选择一个单价"


def test_inventory_detail_price_options_cover_the_whole_document() -> None:
    repository = _Repository()

    result = list_inventory_detail_unit_price_options(
        _request(repository),
        42,
        search="15",
        limit=300,
    )

    assert result["items"][0] == {"value": "156.5", "count": 34}
    assert repository.received == {
        "document_id": 42,
        "search": "15",
        "limit": 300,
    }


def test_inventory_detail_price_options_and_values_query_database(
    test_database_url: str,
    recreate_tables,
) -> None:
    repository = InventoryRepository(test_database_url)
    record = repository.create_record({
        "date": "2026-09-16",
        "supplier": "单价筛选测试供应商",
        "warehouse": "单价筛选测试仓库",
        "document_type": "进货单",
        "summary": "单价筛选仓储测试",
    })
    document_id = int(record["id"])
    for index, price in enumerate(("156.50", "156.50", "190", None), start=1):
        repository.create_detail({
            "document_id": document_id,
            "product_code": f"PRICE-FILTER-{index}",
            "quantity": "1",
            "unit_price": price,
            "amount": price,
        })

    options = repository.list_detail_unit_price_options(document_id)
    page = repository.list_details_page(
        document_id,
        page=1,
        page_size=100,
        unit_price_values=[Decimal("156.5"), None],
    )

    assert options == {
        "items": [
            {"value": None, "count": 1},
            {"value": "190", "count": 1},
            {"value": "156.5", "count": 2},
        ],
        "total": 3,
        "truncated": False,
    }
    assert page["total"] == 3
    assert {item["product_code"] for item in page["items"]} == {
        "PRICE-FILTER-1",
        "PRICE-FILTER-2",
        "PRICE-FILTER-4",
    }
