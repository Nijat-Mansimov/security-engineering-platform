import time
from collections.abc import Callable

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import BaseModel

from sep_converter_service.auth import signature
from sep_converter_service.config import Settings
from sep_converter_service.main import create_app


class EchoBody(BaseModel):
    query: str


TEST_SECRET = "fake-" + "x" * 40  # obviously fake, fixed test value


def make_settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "environment": "test",
        "log_level": "WARNING",
        "max_request_bytes": 2048,
        "service_secret": TEST_SECRET,
    }
    values.update(overrides)
    return Settings(**values)  # type: ignore[arg-type]


def _app() -> FastAPI:
    app = create_app(make_settings())

    # Test-only routes exercising validation, body limits and error handling.
    @app.post("/_test/echo")
    async def echo(body: EchoBody) -> dict[str, int]:
        return {"length": len(body.query)}

    @app.get("/_test/boom")
    async def boom(_: Request) -> None:
        raise RuntimeError("secret internal detail")

    return app


@pytest.fixture
def client() -> TestClient:
    return TestClient(_app(), raise_server_exceptions=False)


Signer = Callable[..., dict[str, str]]


def signed_headers(
    method: str, path: str, body: bytes, *, secret: str = TEST_SECRET, ts: int | None = None
) -> dict[str, str]:
    stamp = str(int(time.time()) if ts is None else ts)
    return {
        "x-sep-timestamp": stamp,
        "x-sep-signature": signature(secret.encode(), stamp, method, path, body),
        "content-type": "application/json",
    }


@pytest.fixture
def sign() -> Signer:
    return signed_headers
