"""Metrics labels and Sentry scrubbing (ADR-0020)."""

from conftest import make_settings
from fastapi.testclient import TestClient

from sep_converter_service.main import create_app
from sep_converter_service.observability import REGISTRY, scrub_event


def test_request_metrics_use_route_templates() -> None:
    client = TestClient(create_app(make_settings()))
    client.get("/api/v1/health/live")
    client.get("/api/v1/dialects")  # 401 without signature, still metered
    text = "".join(
        f"{sample.name}{sample.labels}\n"
        for metric in REGISTRY.collect()
        for sample in metric.samples
    )
    assert "'route': '/dialects'" in text
    assert "health" not in text


def test_sentry_events_are_scrubbed() -> None:
    event = scrub_event(
        {
            "request": {
                "method": "POST",
                "url": "http://c/api/v1/convert?x=1",
                "data": "{'query': 'secret'}",
            },
            "user": {"id": 1},
            "extra": {"q": "x"},
        },
        {},
    )
    assert event == {"request": {"method": "POST", "url": "http://c/api/v1/convert"}}
