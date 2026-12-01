"""Tracing, metrics and error reporting for the converter (ADR-0020).

All three are optional: tracing needs ``CONVERTER_OTLP_ENDPOINT``, metrics a
non-zero ``CONVERTER_METRICS_PORT`` (internal listener), Sentry a DSN. Labels
and events never contain queries or request bodies.
"""

from __future__ import annotations

import time
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import FastAPI, Request, Response
from prometheus_client import CollectorRegistry, Counter, Histogram, start_http_server
from starlette.middleware.base import BaseHTTPMiddleware

from sep_converter_service import __version__
from sep_converter_service.config import Settings

REGISTRY = CollectorRegistry()
REQUEST_DURATION = Histogram(
    "sep_http_request_duration_seconds",
    "HTTP request duration by route template",
    ["method", "route", "status_class"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30),
    registry=REGISTRY,
)
CONVERSIONS = Counter(
    "sep_conversions_total",
    "Conversions by method and status",
    ["method", "status"],
    registry=REGISTRY,
)


def route_template(request: Request) -> str:
    route = request.scope.get("route")
    path = getattr(route, "path", None)
    return path if isinstance(path, str) else "unmatched"


class MetricsMiddleware(BaseHTTPMiddleware):
    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        started = time.perf_counter()
        response = await call_next(request)
        route = route_template(request)
        if "/health/" not in route:
            REQUEST_DURATION.labels(
                request.method, route, f"{response.status_code // 100}xx"
            ).observe(time.perf_counter() - started)
        return response


def scrub_event(event: dict[str, Any], _hint: dict[str, Any]) -> dict[str, Any] | None:
    request = event.get("request")
    if isinstance(request, dict):
        url = request.get("url")
        event["request"] = {
            "method": request.get("method"),
            "url": url.split("?")[0] if isinstance(url, str) else None,
        }
    for key in ("user", "extra", "breadcrumbs"):
        event.pop(key, None)
    return event


def setup_observability(app: FastAPI, settings: Settings) -> None:
    app.add_middleware(MetricsMiddleware)
    if settings.metrics_port:
        start_http_server(settings.metrics_port, registry=REGISTRY)
    if settings.otlp_endpoint:
        from opentelemetry import trace
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
        from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor

        provider = TracerProvider(
            resource=Resource.create(
                {
                    "service.name": "sep-converter",
                    "service.version": __version__,
                    "deployment.environment.name": settings.environment,
                }
            )
        )
        provider.add_span_processor(
            BatchSpanProcessor(
                OTLPSpanExporter(endpoint=f"{settings.otlp_endpoint.rstrip('/')}/v1/traces")
            )
        )
        trace.set_tracer_provider(provider)
        FastAPIInstrumentor.instrument_app(
            app, tracer_provider=provider, excluded_urls="health,metrics"
        )
    if settings.sentry_dsn is not None and settings.sentry_dsn.get_secret_value():
        import sentry_sdk

        sentry_sdk.init(
            dsn=settings.sentry_dsn.get_secret_value(),
            environment=settings.environment,
            release=f"sep-converter@{__version__}",
            send_default_pii=False,
            traces_sample_rate=0,
            before_send=scrub_event,  # type: ignore[arg-type]
        )
