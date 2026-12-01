"""ASGI application factory.

Run with: ``uvicorn --factory sep_converter_service.main:create_app``
"""

from fastapi import FastAPI

from sep_converter.engine import ConversionEngine
from sep_converter_service import __version__
from sep_converter_service.ai_provider import build_ai_provider
from sep_converter_service.api import conversion, health, info
from sep_converter_service.body_limit import BodySizeLimitMiddleware
from sep_converter_service.config import Settings, get_settings
from sep_converter_service.errors import register_exception_handlers
from sep_converter_service.logging_config import configure_logging
from sep_converter_service.observability import setup_observability
from sep_converter_service.request_context import RequestIdMiddleware

API_PREFIX = "/api/v1"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)

    app = FastAPI(
        title="SEP Query Converter",
        version=__version__,
        docs_url="/api/docs" if settings.docs_enabled else None,
        redoc_url=None,
        openapi_url="/api/openapi.json" if settings.docs_enabled else None,
    )
    app.state.settings = settings
    app.state.engine = ConversionEngine(ai=build_ai_provider(settings))

    # Order: the last added middleware is the outermost.
    app.add_middleware(BodySizeLimitMiddleware, max_bytes=settings.max_request_bytes)
    app.add_middleware(RequestIdMiddleware)

    setup_observability(app, settings)
    register_exception_handlers(app)
    app.include_router(health.router, prefix=API_PREFIX)
    app.include_router(info.router, prefix=API_PREFIX)
    app.include_router(conversion.router, prefix=API_PREFIX)
    return app
