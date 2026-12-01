import re
from collections.abc import Iterator

from conftest import Signer, make_settings
from fastapi.testclient import TestClient

from sep_converter_service.main import create_app

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def test_liveness(client: TestClient) -> None:
    res = client.get("/api/v1/health/live")
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}
    assert UUID_RE.match(res.headers["x-request-id"])


def test_readiness(client: TestClient) -> None:
    res = client.get("/api/v1/health/ready")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "checks": {"engine": {"status": "ok"}}}


def test_info_requires_signature(client: TestClient, sign: Signer) -> None:
    assert client.get("/api/v1/info").status_code == 401
    res = client.get("/api/v1/info", headers=sign("GET", "/api/v1/info", b""))
    assert res.status_code == 200
    assert res.json() == {
        "service": "sep-converter",
        "version": "0.2.0",
        "engine_version": "0.2.0",
    }


def test_request_id_is_echoed_when_valid(client: TestClient) -> None:
    res = client.get("/api/v1/health/live", headers={"x-request-id": "corr-123"})
    assert res.headers["x-request-id"] == "corr-123"


def test_request_id_is_replaced_when_invalid(client: TestClient) -> None:
    res = client.get("/api/v1/health/live", headers={"x-request-id": "bad id" * 40})
    assert UUID_RE.match(res.headers["x-request-id"])


def test_not_found_uses_standard_envelope(client: TestClient) -> None:
    res = client.get("/api/v1/nope", headers={"x-request-id": "r-404"})
    assert res.status_code == 404
    assert res.json() == {
        "error": {"code": "NOT_FOUND", "message": "Not Found", "requestId": "r-404"}
    }


def test_validation_errors_do_not_echo_input(client: TestClient) -> None:
    res = client.post("/_test/echo", json={"query": 123, "extra": "<script>"})
    assert res.status_code == 400
    body = res.json()
    assert body["error"]["code"] == "VALIDATION_FAILED"
    assert body["error"]["details"][0]["field"] == "body.query"
    assert "<script>" not in res.text
    assert "123" not in res.text


def test_unhandled_errors_are_generic(client: TestClient) -> None:
    res = client.get("/_test/boom")
    assert res.status_code == 500
    assert res.json()["error"]["code"] == "INTERNAL_ERROR"
    assert "secret internal detail" not in res.text


def test_declared_oversized_body_is_rejected(client: TestClient) -> None:
    res = client.post("/_test/echo", json={"query": "x" * 5000})
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_streamed_oversized_body_is_rejected(client: TestClient) -> None:
    def chunks() -> Iterator[bytes]:
        for _ in range(10):
            yield b"x" * 1024

    res = client.post("/_test/echo", content=chunks(), headers={"content-type": "application/json"})
    assert res.status_code == 413


def test_docs_disabled_by_default() -> None:
    app = create_app(make_settings())
    client = TestClient(app)
    assert client.get("/api/docs").status_code == 404
    assert client.get("/api/openapi.json").status_code == 404


def test_docs_can_be_enabled() -> None:
    app = create_app(make_settings(docs_enabled=True))
    client = TestClient(app)
    spec = client.get("/api/openapi.json").json()
    assert "/api/v1/health/live" in spec["paths"]
