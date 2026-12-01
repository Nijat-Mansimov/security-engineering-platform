"""HMAC request signing between the Core API/worker and the converter (ADR-0014).

    X-SEP-Timestamp: <unix seconds>
    X-SEP-Signature: v1=<hex HMAC-SHA256(secret, "v1\\n{ts}\\n{METHOD}\\n{path}\\n{sha256(body)}")>

Requests outside the time window, with a bad signature or without headers get
401. Endpoints are pure functions of the request, so a replay inside the
window only repeats a computation; there is no state to change.
"""

from __future__ import annotations

import hashlib
import hmac
import time

from fastapi import HTTPException, Request

TIMESTAMP_HEADER = "x-sep-timestamp"
SIGNATURE_HEADER = "x-sep-signature"
VERSION = "v1"


def signature(secret: bytes, timestamp: str, method: str, path: str, body: bytes) -> str:
    payload = "\n".join(
        [VERSION, timestamp, method.upper(), path, hashlib.sha256(body).hexdigest()]
    ).encode()
    return f"{VERSION}=" + hmac.new(secret, payload, hashlib.sha256).hexdigest()


def _unauthorized() -> HTTPException:
    return HTTPException(status_code=401, detail="Missing or invalid service signature")


async def require_service_signature(request: Request) -> None:
    settings = request.app.state.settings
    ts = request.headers.get(TIMESTAMP_HEADER, "")
    sig = request.headers.get(SIGNATURE_HEADER, "")
    if not ts.isdigit() or len(ts) > 12 or not sig.startswith(f"{VERSION}=") or len(sig) > 80:
        raise _unauthorized()
    if abs(time.time() - int(ts)) > settings.signature_max_age_seconds:
        raise _unauthorized()
    body = await request.body()
    expected = signature(
        settings.service_secret.get_secret_value().encode(),
        ts,
        request.method,
        request.url.path,
        body,
    )
    if not hmac.compare_digest(expected, sig):
        raise _unauthorized()
