from typing import Literal

from fastapi import APIRouter, Response, status
from pydantic import BaseModel

import sep_converter

router = APIRouter(prefix="/health", tags=["health"])


class Liveness(BaseModel):
    status: Literal["ok"] = "ok"


class ComponentHealth(BaseModel):
    status: Literal["ok", "error"]


class Readiness(BaseModel):
    status: Literal["ok", "error"]
    checks: dict[str, ComponentHealth]


def _engine_ready() -> bool:
    # Phase 4: verify parser/generator registries loaded successfully.
    return bool(sep_converter.__version__)


@router.get("/live", response_model=Liveness)
async def live() -> Liveness:
    return Liveness()


@router.get(
    "/ready",
    response_model=Readiness,
    responses={status.HTTP_503_SERVICE_UNAVAILABLE: {"model": Readiness}},
)
async def ready(response: Response) -> Readiness:
    engine_ok = _engine_ready()
    report = Readiness(
        status="ok" if engine_ok else "error",
        checks={"engine": ComponentHealth(status="ok" if engine_ok else "error")},
    )
    if not engine_ok:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return report
