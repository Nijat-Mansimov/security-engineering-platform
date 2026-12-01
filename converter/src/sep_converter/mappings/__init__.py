"""Field and data-source mapping profiles.

A profile defines logical data sources (``edr.process``), canonical fields
(``process.name``) and, per dialect, how the source is selected (container +
selector predicates), how canonical fields are named, and value maps.
Built-in profiles are JSON files in ``mappings/data``; tenants override
selected entries per conversion (:class:`MappingOverrides`).
"""

from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, field
from functools import lru_cache
from importlib import resources

from sep_converter.core.ir import LitType, NativePredicate

_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_.:\-]{0,127}$")
_CANONICAL = re.compile(r"^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){0,4}$")
_SOURCE_ID = re.compile(r"^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){0,3}$")
FIELD_TYPES = ("string", "number", "time", "bool")


class MappingError(ValueError):
    """Invalid profile or override."""


@dataclass(frozen=True, slots=True)
class FieldDef:
    name: str
    type: str
    description: str = ""


@dataclass(frozen=True, slots=True)
class NativeAlias:
    """Another native name accepted when READING a query (never generated)."""

    name: str
    lossy: str | None = None


@dataclass(frozen=True, slots=True)
class NativeField:
    name: str
    #: Set when the mapping is only approximately equivalent (reported as lossy).
    lossy: str | None = None
    #: Read-only alternative names (classic vs XML Windows event fields, KQL
    #: Timestamp vs TimeGenerated, ...).
    aliases: tuple[NativeAlias, ...] = ()


@dataclass(frozen=True, slots=True)
class ReadForm:
    """One way a query selects a source: container + selector predicates.

    The first form of a mapping is the one generators write; the others are
    accepted when reading (``preset = xdr_process``, ``sourcetype=XmlWinEventLog``).
    ``note``/``severity`` describe how the form differs from the written one.
    """

    container_kind: str | None
    container: str | None
    predicates: tuple[NativePredicate, ...]
    note: str | None = None
    severity: str | None = None  # info | lossy


@dataclass(slots=True)
class SourceMapping:
    dialect: str
    container_kind: str | None
    container: str | None
    predicates: tuple[NativePredicate, ...]
    fields: dict[str, NativeField]
    values: dict[str, dict[str, str]] = field(default_factory=dict)
    enums: frozenset[str] = frozenset()
    #: Other ways of selecting the same source when reading a query (other
    #: container, other selector predicates). Generators always write the
    #: primary container + ``predicates``.
    alternatives: tuple[ReadForm, ...] = ()

    def read_forms(self) -> tuple[ReadForm, ...]:
        primary = ReadForm(self.container_kind, self.container, self.predicates)
        return (primary, *self.alternatives)

    def selector_sets(self) -> tuple[tuple[NativePredicate, ...], ...]:
        """Predicate sets of the forms that use the primary container."""
        return tuple(
            f.predicates
            for f in self.read_forms()
            if f.container_kind == self.container_kind
            and (f.container or "").lower() == (self.container or "").lower()
        )

    def native_to_canonical(self) -> dict[str, str]:
        out: dict[str, str] = {}
        for canonical, nf in self.fields.items():
            for alias in nf.aliases:
                out.setdefault(alias.name, canonical)
        for canonical, nf in self.fields.items():
            out[nf.name] = canonical
        return out

    def read_lossy(self, native: str) -> str | None:
        """Lossy note for reading ``native`` (primary name or alias)."""
        for nf in self.fields.values():
            if nf.name == native:
                return nf.lossy
        for nf in self.fields.values():
            for alias in nf.aliases:
                if alias.name == native:
                    return alias.lossy
        return None


@dataclass(slots=True)
class Profile:
    name: str
    version: str
    fields: dict[str, FieldDef]
    #: logical source id -> dialect key -> mapping
    sources: dict[str, dict[str, SourceMapping]]
    descriptions: dict[str, str] = field(default_factory=dict)

    def field_type(self, canonical: str) -> str | None:
        fd = self.fields.get(canonical)
        return fd.type if fd else None

    def mapping(self, source: str, dialect: str) -> SourceMapping | None:
        return self.sources.get(source, {}).get(dialect)


@dataclass(frozen=True, slots=True)
class FieldOverride:
    dialect: str
    source: str
    canonical: str
    native: str


@dataclass(frozen=True, slots=True)
class SourceOverride:
    dialect: str
    source: str
    container_kind: str | None
    container: str | None
    predicates: tuple[NativePredicate, ...]


@dataclass(frozen=True, slots=True)
class MappingOverrides:
    fields: tuple[FieldOverride, ...] = ()
    sources: tuple[SourceOverride, ...] = ()


def _predicate(raw: dict[str, object]) -> NativePredicate:
    fname = raw.get("field")
    value = raw.get("value")
    kind = raw.get("kind", "string")
    if not isinstance(fname, str) or not _NAME.match(fname):
        raise MappingError("invalid predicate field")
    if not isinstance(value, str | int) or len(str(value)) > 256:
        raise MappingError("invalid predicate value")
    if kind not in ("string", "enum", "number"):
        raise MappingError("invalid predicate kind")
    return NativePredicate(fname, str(value), LitType(kind))


def _alias(raw: object) -> NativeAlias:
    if isinstance(raw, str):
        name, lossy = raw, None
    elif isinstance(raw, dict) and isinstance(raw.get("name"), str):
        name = raw["name"]
        lossy = raw.get("lossy") if isinstance(raw.get("lossy"), str) else None
    else:
        raise MappingError("invalid field alias")
    if not _NAME.match(name):
        raise MappingError("invalid field alias name")
    return NativeAlias(name, lossy)


def _native(raw: object) -> NativeField:
    aliases: tuple[NativeAlias, ...] = ()
    if isinstance(raw, str):
        name, lossy = raw, None
    elif isinstance(raw, dict) and isinstance(raw.get("name"), str):
        name = raw["name"]
        lossy = raw.get("lossy") if isinstance(raw.get("lossy"), str) else None
        aliases = tuple(_alias(a) for a in raw.get("aliases") or [])
    else:
        raise MappingError("invalid native field")
    if not _NAME.match(name):
        raise MappingError("invalid native field name")
    return NativeField(name, lossy, aliases)


def _read_form(raw: object, container: dict[str, object]) -> ReadForm:
    """Legacy list of predicates (same container) or an object with its own container."""
    if isinstance(raw, list):
        ckind, cname = container.get("kind"), container.get("name")
        return ReadForm(
            ckind if isinstance(ckind, str) else None,
            cname if isinstance(cname, str) else None,
            tuple(_predicate(p) for p in raw),
        )
    if not isinstance(raw, dict):
        raise MappingError("invalid alternative")
    own = raw.get("container", container)
    if not isinstance(own, dict):
        raise MappingError("invalid alternative container")
    severity = raw.get("severity")
    if severity not in (None, "info", "lossy"):
        raise MappingError("invalid alternative severity")
    note = raw.get("note")
    kind, name = own.get("kind"), own.get("name")
    if not (kind is None or isinstance(kind, str)) or not (name is None or isinstance(name, str)):
        raise MappingError("invalid alternative container")
    return ReadForm(
        kind,
        name,
        tuple(_predicate(p) for p in raw.get("predicates") or []),
        note if isinstance(note, str) else None,
        severity if note else None,
    )


def parse_profile(data: dict[str, object]) -> Profile:
    fields_raw = data.get("fields")
    sources_raw = data.get("sources")
    if not isinstance(fields_raw, dict) or not isinstance(sources_raw, dict):
        raise MappingError("profile needs 'fields' and 'sources'")
    fields: dict[str, FieldDef] = {}
    for name, spec in fields_raw.items():
        if not _CANONICAL.match(name) and name != "time":
            raise MappingError("invalid canonical field name")
        ftype = spec.get("type") if isinstance(spec, dict) else None
        if ftype not in FIELD_TYPES:
            raise MappingError("invalid field type")
        fields[name] = FieldDef(name, ftype, str(spec.get("description", "")))
    sources: dict[str, dict[str, SourceMapping]] = {}
    descriptions: dict[str, str] = {}
    for sid, sdef in sources_raw.items():
        if not _SOURCE_ID.match(sid) or not isinstance(sdef, dict):
            raise MappingError("invalid source id")
        descriptions[sid] = str(sdef.get("description", ""))
        dialects = sdef.get("dialects")
        if not isinstance(dialects, dict):
            raise MappingError("source needs 'dialects'")
        sources[sid] = {}
        for dkey, m in dialects.items():
            container = m.get("container") or {}
            fmap = {}
            for canonical, native in (m.get("fields") or {}).items():
                if canonical not in fields:
                    raise MappingError("mapping refers to an unknown canonical field")
                fmap[canonical] = _native(native)
            values = {
                c: {str(k): str(v) for k, v in vm.items()}
                for c, vm in (m.get("values") or {}).items()
            }
            sources[sid][dkey] = SourceMapping(
                dialect=dkey,
                container_kind=container.get("kind"),
                container=container.get("name"),
                predicates=tuple(_predicate(p) for p in m.get("predicates") or []),
                fields=fmap,
                values=values,
                enums=frozenset(m.get("enums") or []),
                alternatives=tuple(
                    _read_form(alt, container) for alt in m.get("alternatives") or []
                ),
            )
    return Profile(
        str(data.get("profile", "custom")),
        str(data.get("version", "")),
        fields,
        sources,
        descriptions,
    )


@lru_cache(maxsize=8)
def _load_builtin(name: str) -> Profile:
    if not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", name):
        raise MappingError("invalid profile name")
    try:
        text = (
            resources.files("sep_converter.mappings")
            .joinpath("data", f"{name}.json")
            .read_text("utf-8")
        )
    except FileNotFoundError as exc:
        raise MappingError("unknown profile") from exc
    return parse_profile(json.loads(text))


def load_profile(name: str = "default", overrides: MappingOverrides | None = None) -> Profile:
    base = _load_builtin(name)
    if not overrides or (not overrides.fields and not overrides.sources):
        return base
    profile = copy.deepcopy(base)
    for so in overrides.sources:
        if so.source not in profile.sources:
            raise MappingError("override refers to an unknown source")
        existing = profile.sources[so.source].get(so.dialect)
        profile.sources[so.source][so.dialect] = SourceMapping(
            dialect=so.dialect,
            container_kind=so.container_kind,
            container=so.container,
            predicates=so.predicates,
            fields=dict(existing.fields) if existing else {},
            values=dict(existing.values) if existing else {},
            enums=existing.enums if existing else frozenset(),
        )
    for fo in overrides.fields:
        if fo.canonical not in profile.fields:
            raise MappingError("override refers to an unknown canonical field")
        mapping = profile.mapping(fo.source, fo.dialect)
        if mapping is None:
            raise MappingError("override refers to a source without a mapping for this dialect")
        if not _NAME.match(fo.native):
            raise MappingError("invalid native field name")
        mapping.fields[fo.canonical] = NativeField(fo.native)
    return profile


def available_profiles() -> list[str]:
    return sorted(
        p.name.removesuffix(".json")
        for p in resources.files("sep_converter.mappings").joinpath("data").iterdir()
        if p.name.endswith(".json")
    )
