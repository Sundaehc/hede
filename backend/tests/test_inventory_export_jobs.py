from io import BytesIO
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from api import auth_middleware
from api import inventory_export_jobs as export_jobs
from api.routes import inventory


def test_job_download_permissions_and_queue(monkeypatch):
    entered = Event()
    release = Event()
    records = [
        {"id": 1, "document_type": "进货单", "document_number": "R-001"},
        {"id": 2, "document_type": "进货单", "document_number": "R-002"},
    ]

    def list_records(*, record_ids, **filters):
        entered.set()
        assert release.wait(10)
        if filters.get("summary") == "over-limit":
            return {"total": 100_001, "items": []}
        items = [record for record in records if record_ids is None or record["id"] in record_ids]
        return {"total": len(items), "items": items}

    def details(ids):
        for doc in ids:
            yield {"document_id": doc, "product_code": "SKU-01", "quantity": 3, "unit_price": 10, "amount": 30}

    app = FastAPI()
    app.state.inventory_repository = SimpleNamespace(list_records=list_records, iter_ledger_export_details=details)
    app.state.inventory_export_jobs = export_jobs.InventoryExportJobs()
    app.state.auth_repository = object()
    app.middleware("http")(auth_middleware.auth_middleware)
    app.include_router(inventory.router)

    def user_for_request(request):
        return {"id": int(request.headers.get("x-test-user", "1")), "permissions": request.headers.get(
            "x-test-permissions", "inventory.view,inventory.export,inventory.history_readonly"
        ).split(",")}

    monkeypatch.setattr(auth_middleware, "get_current_user_from_request", user_for_request)

    def wait_for_status(client, path, status, **kwargs):
        limit = monotonic() + 5
        while monotonic() < limit:
            response = client.get(path, **kwargs)
            assert response.status_code == 200
            result = response.json()
            if result["status"] == status:
                return result
            sleep(0.01)
        raise AssertionError(f"Expected {status}, received {result}")

    try:
        with TestClient(app) as client:
            permissions = {"x-test-permissions": "inventory.view"}
            assert client.post("/inventory/export/jobs", json={}, headers=permissions).status_code == 403
            assert client.post("/inventory/export/jobs", json={"ids": []}).status_code == 422
            reply = client.post("/inventory/export/jobs", json={"ids": [2], "completion_status": "completed"})
            assert reply.status_code == 202
            assert entered.wait(1)
            path = f"/inventory/export/jobs/{reply.json()['id']}"
            assert client.get(path).json()["status"] == "running"
            assert client.post("/inventory/export/jobs", json={}).status_code == 409
            assert client.get(f"{path}/download").status_code == 409
            assert client.get(path, headers={"x-test-user": "2"}).status_code == 404
            assert client.get(f"{path}/download", headers=permissions).status_code == 403
            second = client.post("/inventory/export/jobs", json={"summary": "over-limit"}, headers={"x-test-user": "2"})
            assert second.status_code == 202 and second.json()["status"] == "queued"
            release.set()
            wait_for_status(client, path, "ready")
            failed = wait_for_status(client, f"/inventory/export/jobs/{second.json()['id']}", "failed", headers={"x-test-user": "2"})
            assert "100,000" in failed["error"]
            download = client.get(f"{path}/download")
            assert download.status_code == 200
            assert download.headers["cache-control"] == "no-store"
            assert client.get(f"{path}/download", headers={"x-test-user": "2"}).status_code == 404
            partial = client.get(f"{path}/download", headers={"range": "bytes=0-63"})
            assert partial.status_code == 206 and partial.content == download.content[:64]
            with BytesIO(download.content) as content:
                workbook = load_workbook(content)
                try:
                    assert [row[0] for row in workbook["经营历程"].values][1:] == ["R-002"]
                    assert [row[0] for row in workbook["单据明细"].values][1:] == ["R-002"]
                finally:
                    workbook.close()
            real_monotonic = export_jobs.monotonic
            monkeypatch.setattr(export_jobs, "monotonic", lambda: real_monotonic() + export_jobs.EXPORT_TTL + 1)
            assert client.get(path).status_code == 404
            assert not list(Path(app.state.inventory_export_jobs.directory.name).glob("*.xlsx"))
    finally:
        release.set()
        app.state.inventory_export_jobs.close()
