"""Standard error envelope, identical in shape to the Core API (docs/api/README.md)."""

import logging
from http import HTTPStatus
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from sep_converter.core.diagnostics import QueryError
from sep_converter_service.request_context import request_id_var

logger = logging.getLogger("sep_converter_service.errors")

_STATUS_TO_CODE = {
    400: "BAD_REQUEST",
    401: "UNAUTHENTICATED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    409: "CONFLICT",
    413: "PAYLOAD_TOO_LARGE",
    429: "RATE_LIMITED",
    503: "SERVICE_UNAVAILABLE",
}


def error_body(
    code: str, message: str, details: list[dict[str, str]] | None = None
) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message, "requestId": request_id_var.get()}
    if details:
        error["details"] = details
    return {"error": error}


async def _http_exception_handler(_: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, StarletteHTTPException):  # pragma: no cover - registration guarantees
        raise TypeError(type(exc).__name__)
    status = exc.status_code
    code = _STATUS_TO_CODE.get(status, "INTERNAL_ERROR" if status >= 500 else "BAD_REQUEST")
    message = HTTPStatus(status).phrase if status >= 500 else str(exc.detail)
    return JSONResponse(error_body(code, message), status_code=status, headers=exc.headers)


async def _validation_exception_handler(_: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, RequestValidationError):  # pragma: no cover - registration guarantees
        raise TypeError(type(exc).__name__)
    # Never echo the offending input back (it is untrusted query content).
    details = [
        {
            "field": ".".join(str(part) for part in err.get("loc", ())),
            "message": str(err.get("msg", "invalid")),
        }
        for err in exc.errors()
    ]
    return JSONResponse(
        error_body("VALIDATION_FAILED", "Request validation failed", details), status_code=400
    )


async def _query_error_handler(_: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, QueryError):  # pragma: no cover - registration guarantees
        raise TypeError(type(exc).__name__)
    code = "UNSUPPORTED_DIALECT" if exc.code.startswith("dialect.") else "BAD_REQUEST"
    return JSONResponse(error_body(code, exc.diagnostic.message), status_code=400)


async def _unhandled_exception_handler(_: Request, exc: Exception) -> JSONResponse:
    logger.error("unhandled exception", exc_info=exc)
    return JSONResponse(error_body("INTERNAL_ERROR", "Internal server error"), status_code=500)


def register_exception_handlers(app: FastAPI) -> None:
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)
    app.add_exception_handler(RequestValidationError, _validation_exception_handler)
    app.add_exception_handler(QueryError, _query_error_handler)
    app.add_exception_handler(Exception, _unhandled_exception_handler)
