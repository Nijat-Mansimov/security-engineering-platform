from fastapi import APIRouter, Depends
from pydantic import BaseModel

import sep_converter
from sep_converter_service import __version__
from sep_converter_service.auth import require_service_signature

router = APIRouter(tags=["service"], dependencies=[Depends(require_service_signature)])


class ServiceInfo(BaseModel):
    service: str
    version: str
    engine_version: str


@router.get("/info", response_model=ServiceInfo)
async def info() -> ServiceInfo:
    """Service/engine versions. Internal service: signed requests only."""
    return ServiceInfo(
        service="sep-converter",
        version=__version__,
        engine_version=sep_converter.__version__,
    )
