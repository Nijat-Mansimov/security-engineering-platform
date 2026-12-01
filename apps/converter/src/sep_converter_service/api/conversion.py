"""Conversion, validation and dialect endpoints (internal; HMAC-signed requests only)."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from sep_converter.core.diagnostics import QueryError
from sep_converter.core.ir import LitType, NativePredicate
from sep_converter.engine import ConversionEngine, ConversionRequest, Mode
from sep_converter.mappings import (
    FieldOverride,
    MappingOverrides,
    SourceOverride,
    available_profiles,
    load_profile,
)
from sep_converter.registry import ParseOptions
from sep_converter_service.auth import require_service_signature

router = APIRouter(tags=["conversion"], dependencies=[Depends(require_service_signature)])

DialectStr = Annotated[str, Field(min_length=3, max_length=200)]
QueryStr = Annotated[str, Field(min_length=1, max_length=65_536)]
NameStr = Annotated[
    str, Field(min_length=1, max_length=128, pattern=r"^[A-Za-z_][A-Za-z0-9_.:\-]*$")
]
SourceId = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_.]*$")]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Options(_Strict):
    xqlCaseSensitive: bool | None = None


class FieldMappingIn(_Strict):
    dialect: DialectStr
    source: SourceId
    canonical: Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[a-z][a-z0-9_.]*$")]
    native: NameStr


class PredicateIn(_Strict):
    field: NameStr
    value: Annotated[str, Field(min_length=1, max_length=256)]
    kind: Literal["string", "enum", "number"] = "string"


class ContainerIn(_Strict):
    kind: Literal["dataset", "preset", "table"] | None = None
    name: NameStr | None = None


class SourceOverrideIn(_Strict):
    dialect: DialectStr
    source: SourceId
    container: ContainerIn = ContainerIn()
    predicates: Annotated[list[PredicateIn], Field(max_length=10)] = []


class ConvertIn(_Strict):
    source: DialectStr
    target: DialectStr
    query: QueryStr
    mode: Literal["strict", "assisted", "best_effort"] = "strict"
    options: Options = Options()
    profile: Annotated[str, Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")] = "default"
    fieldMappings: Annotated[list[FieldMappingIn], Field(max_length=500)] = []
    sourceOverrides: Annotated[list[SourceOverrideIn], Field(max_length=50)] = []


class ValidateIn(_Strict):
    dialect: DialectStr
    query: QueryStr
    options: Options = Options()


class BatchItem(ValidateIn):
    id: Annotated[str, Field(min_length=1, max_length=128)]


class ValidateBatchIn(_Strict):
    items: Annotated[list[BatchItem], Field(min_length=1, max_length=500)]


class IdentifyIn(_Strict):
    query: QueryStr


def _engine(request: Request) -> ConversionEngine:
    engine: ConversionEngine = request.app.state.engine
    return engine


def _overrides(body: ConvertIn) -> MappingOverrides:
    return MappingOverrides(
        fields=tuple(
            FieldOverride(f.dialect, f.source, f.canonical, f.native) for f in body.fieldMappings
        ),
        sources=tuple(
            SourceOverride(
                o.dialect,
                o.source,
                o.container.kind,
                o.container.name,
                tuple(NativePredicate(p.field, p.value, LitType(p.kind)) for p in o.predicates),
            )
            for o in body.sourceOverrides
        ),
    )


@router.get("/dialects")
def dialects(request: Request) -> dict[str, object]:
    entries = _engine(request).registry.entries()
    return {
        "dialects": [
            {
                "id": e.key,
                "name": e.name,
                "language": e.dialect.language,
                "aliases": list(e.aliases),
                "source": True,
                "target": True,
            }
            for e in entries
        ],
        "modes": [m.value for m in Mode],
    }


@router.get("/mapping-profiles")
def mapping_profiles() -> dict[str, object]:
    out = []
    for name in available_profiles():
        p = load_profile(name)
        out.append(
            {
                "name": p.name,
                "version": p.version,
                "fields": {
                    k: {"type": v.type, "description": v.description} for k, v in p.fields.items()
                },
                "sources": {
                    sid: {
                        "description": p.descriptions.get(sid, ""),
                        "dialects": {
                            d: {
                                "container": {"kind": m.container_kind, "name": m.container},
                                "predicates": [
                                    {"field": x.field, "value": x.value, "kind": x.kind.value}
                                    for x in m.predicates
                                ],
                                "fields": {c: nf.name for c, nf in m.fields.items()},
                            }
                            for d, m in dialects.items()
                        },
                    }
                    for sid, dialects in p.sources.items()
                },
            }
        )
    return {"profiles": out}


@router.post("/convert")
def convert(body: ConvertIn, request: Request) -> dict[str, object]:
    result = _engine(request).convert(
        ConversionRequest(
            source=body.source,
            target=body.target,
            query=body.query,
            mode=Mode(body.mode),
            options=ParseOptions(xql_case_sensitive=body.options.xqlCaseSensitive),
            profile=body.profile,
            overrides=_overrides(body),
        )
    )
    return result.to_dict()


@router.post("/validate")
def validate(body: ValidateIn, request: Request) -> dict[str, object]:
    outcome = _engine(request).validate(
        body.dialect, body.query, ParseOptions(xql_case_sensitive=body.options.xqlCaseSensitive)
    )
    return outcome.to_dict()


@router.post("/validate/batch")
def validate_batch(body: ValidateBatchIn, request: Request) -> dict[str, object]:
    engine = _engine(request)
    results = []
    for item in body.items:
        options = ParseOptions(xql_case_sensitive=item.options.xqlCaseSensitive)
        try:
            outcome = engine.validate(item.dialect, item.query, options).to_dict()
        except QueryError as exc:  # unknown/unsupported dialect, reported per item
            outcome = {
                "dialect": item.dialect,
                "valid": False,
                "diagnostics": [exc.diagnostic.to_dict()],
            }
        results.append({"id": item.id, **outcome})
    return {"results": results}


@router.post("/identify")
def identify(body: IdentifyIn, request: Request) -> dict[str, object]:
    return {"dialects": _engine(request).identify(body.query)}
