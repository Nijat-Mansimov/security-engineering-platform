"""Data-source resolution and field mapping (native -> canonical -> native)."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from sep_converter.core import ir
from sep_converter.core.diagnostics import Diagnostic, QueryError, Severity
from sep_converter.mappings import Profile, ReadForm, SourceMapping

_NUMERIC = re.compile(r"^-?\d+(?:\.\d+)?$")


@dataclass(frozen=True, slots=True)
class FieldMappingEntry:
    source_field: str | None
    canonical: str | None
    target_field: str | None
    status: str  # mapped | lossy | passthrough | unmapped

    def to_dict(self) -> dict[str, object]:
        return {
            "sourceField": self.source_field,
            "canonicalField": self.canonical,
            "targetField": self.target_field,
            "status": self.status,
        }


@dataclass(frozen=True, slots=True)
class SemanticDifference:
    code: str
    severity: str  # info | lossy
    message: str

    def to_dict(self) -> dict[str, str]:
        return {"code": self.code, "severity": self.severity, "message": self.message}


@dataclass(slots=True)
class MappingState:
    logical_source: str | None = None
    #: canonical -> source native name (for reports and passthrough)
    source_names: dict[str, str] = field(default_factory=dict)
    unmapped_source: list[str] = field(default_factory=list)
    unmapped_target: list[str] = field(default_factory=list)
    entries: dict[tuple[str | None, str | None], FieldMappingEntry] = field(default_factory=dict)
    differences: list[SemanticDifference] = field(default_factory=list)
    warnings: list[Diagnostic] = field(default_factory=list)

    def difference(self, code: str, severity: str, message: str) -> None:
        if not any(d.code == code and d.message == message for d in self.differences):
            self.differences.append(SemanticDifference(code, severity, message))


def _error(code: str, message: str) -> QueryError:
    return QueryError(Diagnostic(code, Severity.ERROR, message))


# ---------------------------------------------------------------- source resolution


def _conjuncts(p: ir.Pred) -> list[ir.Pred]:
    return list(p.items) if isinstance(p, ir.And) else [p]


def _literal_text(value: ir.Value) -> str | None:
    if isinstance(value, ir.Literal) and value.type in (
        ir.LitType.STRING,
        ir.LitType.ENUM,
        ir.LitType.NUMBER,
    ):
        return str(value.value)
    return None


def _matches_predicate(c: ir.Pred, pred: ir.NativePredicate) -> bool:
    return (
        isinstance(c, ir.Compare)
        and c.op is ir.CmpOp.EQ
        and isinstance(c.left, ir.Field)
        and c.left.kind is ir.FieldKind.NATIVE
        and c.left.name == pred.field
        and _literal_text(c.right) == pred.value
    )


def _match_selectors(
    selector: tuple[ir.NativePredicate, ...],
    native: ir.NativeSource,
    conjuncts: list[ir.Pred],
    mapping: SourceMapping,
) -> list[int] | None:
    """Indexes of first-filter conjuncts consumed by the selector, or None if it does not match."""
    have = [(p.field.lower(), p.value.lower()) for p in native.predicates]
    used: list[int] = []
    for p in selector:
        # SPL selectors (index, sourcetype, tag, ...) live in the native source;
        # everything else must be a top-level equality of the first filter.
        if native.container_kind is None and (p.field.lower(), p.value.lower()) in have:
            continue
        idx = next(
            (i for i, c in enumerate(conjuncts) if i not in used and _matches_predicate(c, p)),
            None,
        )
        if idx is None and native.container_kind is None:
            idx = next(
                (
                    i
                    for i, c in enumerate(conjuncts)
                    if i not in used and _selector_list(c, p, mapping)
                ),
                None,
            )
        if idx is None:
            return None
        used.append(idx)
    return used


def _selector_list(c: ir.Pred, p: ir.NativePredicate, mapping: SourceMapping) -> bool:
    """SPL ``sourcetype IN (a, b)`` where every value selects this same source."""
    if not (
        isinstance(c, ir.InSet)
        and isinstance(c.target, ir.Field)
        and c.target.kind is ir.FieldKind.NATIVE
        and c.target.name.lower() == p.field.lower()
    ):
        return False
    allowed = {
        sel[0].value.lower()
        for sel in mapping.selector_sets()
        if len(sel) == 1 and sel[0].field.lower() == p.field.lower()
    }
    values = [_literal_text(v) for v in c.values]
    return p.value.lower() in {(v or "").lower() for v in values} and all(
        v is not None and v.lower() in allowed for v in values
    )


#: Logical source id used when the query's source has no mapping and the mode
#: allows passing it through (assisted / best effort).
PASSTHROUGH_SOURCE = "passthrough"


def source_label(native: ir.NativeSource) -> str:
    """Human-readable name of a native source (dataset, table or SPL selector)."""
    if native.container:
        return native.container
    for key in ("sourcetype", "source", "index"):
        for p in native.predicates:
            if p.field.lower() == key and p.value != "*":
                return p.value
    return "main"


def _form_matches(
    form: ReadForm,
    native: ir.NativeSource,
    conjuncts: list[ir.Pred],
    mapping: SourceMapping,
) -> list[int] | None:
    if form.container_kind != native.container_kind:
        return None
    if (form.container or "").lower() != (native.container or "").lower():
        return None
    return _match_selectors(form.predicates, native, conjuncts, mapping)


def resolve_source(
    q: ir.Query,
    profile: Profile,
    dialect: str,
    state: MappingState,
    *,
    passthrough: bool = False,
) -> ir.Query:
    native = q.source.native
    candidates: list[tuple[str, SourceMapping, ReadForm, list[int]]] = []
    first_filter = q.stages[0] if q.stages and isinstance(q.stages[0], ir.Filter) else None
    conjuncts = _conjuncts(first_filter.predicate) if first_filter else []
    for sid, dialects in profile.sources.items():
        m = dialects.get(dialect)
        if m is None:
            continue
        # The most specific form of each source wins (most selector predicates).
        best: tuple[ReadForm, list[int]] | None = None
        for form in m.read_forms():
            used = _form_matches(form, native, conjuncts, m)
            if used is not None and (
                best is None or len(form.predicates) > len(best[0].predicates)
            ):
                best = (form, used)
        if best is not None:
            candidates.append((sid, m, best[0], best[1]))
    if not candidates:
        if passthrough:
            state.logical_source = PASSTHROUGH_SOURCE
            state.difference(
                "mapping.source_passthrough",
                "lossy",
                (
                    f"The data source '{source_label(native)}' has no entry in the mapping "
                    "profile; the generated query keeps its name and field names — replace "
                    "them with the target environment's table/index and fields"
                ),
            )
            return ir.Query(ir.Source(native, PASSTHROUGH_SOURCE), q.stages, q.time_window)
        raise _error(
            "mapping.source_unmapped",
            (
                f"The data source '{source_label(native)}' does not match any source in the "
                "mapping profile. Supported sources: "
                + ", ".join(sorted(profile.sources))
                + ". Use a supported dataset/table/selector, add a field mapping set for "
                "your environment, or use assisted mode to keep the source name"
            ),
        )
    best_count = max(len(c[2].predicates) for c in candidates)
    top = [c for c in candidates if len(c[2].predicates) == best_count]
    if len(top) > 1:
        raise _error(
            "mapping.source_ambiguous",
            (
                "The query matches more than one data source in the mapping profile ("
                + ", ".join(c[0] for c in top)
                + "); add a selecting condition such as event_type or EventCode"
            ),
        )
    sid, _mapping, form, used = top[0]
    state.logical_source = sid
    if form.note:
        state.difference("mapping.source_form", form.severity or "info", form.note)
    stages = list(q.stages)
    if used and first_filter is not None:
        rest = [c for i, c in enumerate(conjuncts) if i not in used]
        if rest:
            stages[0] = ir.Filter(rest[0] if len(rest) == 1 else ir.And(tuple(rest)))
        else:
            stages.pop(0)
    if native.container_kind is None:
        wanted = {(p.field.lower(), p.value.lower()) for p in form.predicates}
        extra = [p for p in native.predicates if (p.field.lower(), p.value.lower()) not in wanted]
        if extra:
            state.warnings.append(
                Diagnostic(
                    "mapping.selector_dropped",
                    Severity.WARNING,
                    (
                        "Source selector(s) "
                        + ", ".join(f"{p.field}={p.value}" for p in extra)
                        + " have no equivalent in the target and were not converted"
                    ),
                )
            )
    return ir.Query(ir.Source(native, sid), tuple(stages), q.time_window)


# ---------------------------------------------------------------- rewriting helpers


class _Rewriter:
    def field(self, f: ir.Field) -> ir.Field:  # pragma: no cover - overridden
        return f

    def literal_for(self, target: ir.Value, lit: ir.Literal) -> ir.Literal:
        return lit

    def value(self, v: ir.Value) -> ir.Value:
        if isinstance(v, ir.Field):
            return self.field(v)
        if isinstance(v, ir.Func):
            return ir.Func(v.name, tuple(self.value(a) for a in v.args), v.span)
        if isinstance(v, ir.Arith):
            return ir.Arith(v.op, self.value(v.left), self.value(v.right), v.span)
        if isinstance(v, ir.Cond):
            return ir.Cond(
                tuple((self.pred(c), self.value(r)) for c, r in v.branches),
                self.value(v.default),
                v.span,
            )
        return v

    def pred(self, p: ir.Pred) -> ir.Pred:
        if isinstance(p, ir.And):
            return ir.And(tuple(self.pred(i) for i in p.items))
        if isinstance(p, ir.Or):
            return ir.Or(tuple(self.pred(i) for i in p.items))
        if isinstance(p, ir.Not):
            return ir.Not(self.pred(p.item))
        if isinstance(p, ir.Compare):
            left, right = p.left, p.right
            if isinstance(right, ir.Literal):
                right = self.literal_for(left, right)
            elif isinstance(left, ir.Literal):
                left = self.literal_for(right, left)
            return ir.Compare(self.value(left), p.op, self.value(right), p.case_insensitive, p.span)
        if isinstance(p, ir.Match):
            return ir.Match(self.value(p.target), p.kind, p.pattern, p.case_insensitive, p.span)
        if isinstance(p, ir.InSet):
            values = tuple(self.literal_for(p.target, v) for v in p.values)
            return ir.InSet(self.value(p.target), values, p.case_insensitive, p.span)
        if isinstance(p, ir.CidrMatch):
            return ir.CidrMatch(self.value(p.target), p.cidrs, p.span)
        return ir.Exists(self.value(p.target), p.span)

    def stage(self, s: ir.Stage) -> ir.Stage:
        if isinstance(s, ir.Filter):
            return ir.Filter(self.pred(s.predicate))
        if isinstance(s, ir.Project):
            return ir.Project(tuple(self.field(f) for f in s.fields))
        if isinstance(s, ir.ProjectAway):
            return ir.ProjectAway(tuple(self.field(f) for f in s.fields))
        if isinstance(s, ir.Rename):
            return ir.Rename(tuple((self.field(f), self.derived_name(n)) for f, n in s.pairs))
        if isinstance(s, ir.Assign):
            return ir.Assign(tuple((self.derived_name(n), self.value(v)) for n, v in s.items))
        if isinstance(s, ir.Aggregate):
            aggs = tuple(
                ir.Agg(
                    a.func,
                    self.field(a.field) if a.field else None,
                    self.derived_name(a.alias),
                    self.pred(a.where) if a.where is not None else None,
                )
                for a in s.aggs
            )
            return ir.Aggregate(aggs, tuple(self.field(f) for f in s.by))
        if isinstance(s, ir.Sort):
            return ir.Sort(tuple(ir.SortKey(self.field(k.field), k.descending) for k in s.keys))
        if isinstance(s, ir.Dedup):
            return ir.Dedup(tuple(self.field(f) for f in s.fields), s.keep)
        if isinstance(s, ir.Bin):
            return ir.Bin(self.field(s.field), s.seconds)
        return s

    def derived_name(self, name: str) -> str:
        return name


class _ToCanonical(_Rewriter):
    def __init__(self, mapping: SourceMapping, state: MappingState) -> None:
        self.mapping = mapping
        self.reverse = mapping.native_to_canonical()
        self.state = state

    def field(self, f: ir.Field) -> ir.Field:
        if f.kind is not ir.FieldKind.NATIVE:
            return f
        canonical = self.reverse.get(f.name)
        if canonical is None:
            if f.name not in self.state.unmapped_source:
                self.state.unmapped_source.append(f.name)
            return f
        self.state.source_names.setdefault(canonical, f.name)
        lossy = self.mapping.read_lossy(f.name)
        if lossy:
            self.state.difference("mapping.lossy_field", "lossy", lossy)
        return ir.Field(canonical, ir.FieldKind.CANONICAL, f.span)

    def literal_for(self, target: ir.Value, lit: ir.Literal) -> ir.Literal:
        if not (isinstance(target, ir.Field) and target.kind is ir.FieldKind.NATIVE):
            return lit
        canonical = self.reverse.get(target.name)
        if canonical is None:
            return lit
        vmap = self.mapping.values.get(canonical)
        if lit.type is ir.LitType.ENUM:
            lit = ir.Literal(lit.value, ir.LitType.STRING, span=lit.span)
        if vmap and isinstance(lit.value, str):
            reverse = {v: k for k, v in vmap.items()}
            if lit.value in reverse:
                return ir.Literal(reverse[lit.value], ir.LitType.STRING, span=lit.span)
            self.state.difference(
                "mapping.value_unmapped",
                "lossy",
                "A compared value has no entry in the field's value map and was kept as written",
            )
        return lit


def to_canonical(
    q: ir.Query,
    profile: Profile,
    dialect: str,
    state: MappingState,
    *,
    passthrough: bool = False,
) -> ir.Query:
    q = resolve_source(q, profile, dialect, state, passthrough=passthrough)
    assert state.logical_source is not None
    if state.logical_source == PASSTHROUGH_SOURCE:
        # No mapping: every field keeps its native name (reported as passthrough).
        for f in {f.name for s in q.stages for f in _stage_fields(s)}:
            if f not in state.unmapped_source:
                state.unmapped_source.append(f)
        return q
    mapping = profile.mapping(state.logical_source, dialect)
    assert mapping is not None
    rw = _ToCanonical(mapping, state)
    return ir.Query(q.source, tuple(rw.stage(s) for s in q.stages), q.time_window)


class _ToTarget(_Rewriter):
    def __init__(
        self,
        profile: Profile,
        mapping: SourceMapping,
        state: MappingState,
        ident: re.Pattern[str],
        passthrough: bool,
    ) -> None:
        self.profile = profile
        self.mapping = mapping
        self.state = state
        self.ident = ident
        self.passthrough = passthrough
        self.renamed: dict[str, str] = {}

    def field(self, f: ir.Field) -> ir.Field:
        if f.kind is ir.FieldKind.DERIVED:
            return ir.Field(self.derived_name(f.name), ir.FieldKind.DERIVED, f.span)
        if f.kind is ir.FieldKind.CANONICAL:
            nf = self.mapping.fields.get(f.name)
            source_name = self.state.source_names.get(f.name)
            if nf is not None:
                if nf.lossy:
                    self.state.difference("mapping.lossy_field", "lossy", nf.lossy)
                status = "lossy" if nf.lossy else "mapped"
                self.state.entries[(source_name, f.name)] = FieldMappingEntry(
                    source_name, f.name, nf.name, status
                )
                return ir.Field(nf.name, ir.FieldKind.NATIVE, f.span)
            if f.name not in self.state.unmapped_target:
                self.state.unmapped_target.append(f.name)
            name = source_name or f.name
            self.state.entries[(source_name, f.name)] = FieldMappingEntry(
                source_name,
                f.name,
                name if self.passthrough else None,
                "passthrough" if self.passthrough else "unmapped",
            )
            return ir.Field(name, ir.FieldKind.NATIVE, f.span)
        # native field that had no mapping in the source dialect
        self.state.entries[(f.name, None)] = FieldMappingEntry(
            f.name,
            None,
            f.name if self.passthrough else None,
            "passthrough" if self.passthrough else "unmapped",
        )
        return f

    def value(self, v: ir.Value) -> ir.Value:
        # mvindex/arrayindex(f, 0 | -1) on a mapped field: every profile field is
        # single-valued in the target, where the element is the value itself.
        if (
            isinstance(v, ir.Func)
            and v.name is ir.FuncName.ARRAY_INDEX
            and isinstance(v.args[0], ir.Field)
            and v.args[0].kind is ir.FieldKind.CANONICAL
            and v.args[0].name in self.mapping.fields
            and isinstance(v.args[1], ir.Literal)
            and v.args[1].value in (0, -1)
        ):
            self.state.difference(
                "mapping.single_value",
                "info",
                "mvindex/arrayindex on a field that is single-valued in "
                "the target was replaced by the field",
            )
            return self.field(v.args[0])
        return super().value(v)

    def derived_name(self, name: str) -> str:
        if self.ident.fullmatch(name):
            return name
        if name in self.renamed:
            return self.renamed[name]
        base = re.sub(r"[^A-Za-z0-9_]+", "_", name).strip("_") or "value"
        if not re.match(r"[A-Za-z_]", base):
            base = f"f_{base}"
        candidate = base
        i = 2
        while candidate in self.renamed.values():
            candidate = f"{base}_{i}"
            i += 1
        self.renamed[name] = candidate
        return candidate

    def literal_for(self, target: ir.Value, lit: ir.Literal) -> ir.Literal:
        if not (isinstance(target, ir.Field) and target.kind is ir.FieldKind.CANONICAL):
            return lit
        ftype = self.profile.field_type(target.name)
        vmap = self.mapping.values.get(target.name)
        value = lit.value
        if vmap and isinstance(value, str):
            if value in vmap:
                value = vmap[value]
            else:
                self.state.difference(
                    "mapping.value_unmapped",
                    "lossy",
                    "A compared value has no entry in the target value map and was kept as written",
                )
        if target.name in self.mapping.enums and isinstance(value, str):
            return ir.Literal(value, ir.LitType.ENUM, span=lit.span)
        if ftype == "number" and isinstance(value, str) and _NUMERIC.match(value):
            num: int | float = float(value) if "." in value else int(value)
            return ir.Literal(num, ir.LitType.NUMBER, span=lit.span)
        if ftype == "string" and isinstance(value, int | float) and not isinstance(value, bool):
            return ir.Literal(str(value), ir.LitType.STRING, span=lit.span)
        if lit.type is ir.LitType.ENUM:
            return ir.Literal(value, ir.LitType.STRING, span=lit.span)
        return ir.Literal(value, lit.type, span=lit.span) if value != lit.value else lit


def to_target(
    q: ir.Query,
    profile: Profile,
    dialect: str,
    state: MappingState,
    *,
    ident: re.Pattern[str],
    passthrough: bool,
) -> tuple[ir.Query, SourceMapping]:
    assert q.source.logical is not None
    if q.source.logical == PASSTHROUGH_SOURCE:
        return _passthrough_target(q, dialect, state, passthrough)
    mapping = profile.mapping(q.source.logical, dialect)
    if mapping is None:
        raise _error(
            "mapping.target_source_unmapped",
            "The mapping profile has no target-dialect entry for this data source",
        )
    rw = _ToTarget(profile, mapping, state, ident, passthrough)
    stages = tuple(rw.stage(s) for s in q.stages)
    for name in state.unmapped_source:
        state.entries.setdefault(
            (name, None),
            FieldMappingEntry(
                name,
                None,
                name if passthrough else None,
                "passthrough" if passthrough else "unmapped",
            ),
        )
    for old, new in rw.renamed.items():
        state.warnings.append(
            Diagnostic(
                "field.alias_renamed",
                Severity.WARNING,
                f"Output column renamed to '{new}' (not a valid name in the target)",
            )
        )
        del old
    native = ir.NativeSource(mapping.container_kind, mapping.container, mapping.predicates)
    return ir.Query(ir.Source(native, q.source.logical), stages, q.time_window), mapping


def _stage_fields(s: ir.Stage) -> list[ir.Field]:
    """Native fields read by a stage (for passthrough reporting)."""
    out: list[ir.Field] = []
    if isinstance(s, ir.Filter):
        out = ir.fields_in_pred(s.predicate)
    elif isinstance(s, ir.Project | ir.ProjectAway):
        out = list(s.fields)
    elif isinstance(s, ir.Rename):
        out = [f for f, _ in s.pairs]
    elif isinstance(s, ir.Assign):
        out = [f for _, v in s.items for f in ir.fields_in_value(v)]
    elif isinstance(s, ir.Aggregate):
        out = [a.field for a in s.aggs if a.field] + list(s.by)
    elif isinstance(s, ir.Sort):
        out = [k.field for k in s.keys]
    elif isinstance(s, ir.Dedup):
        out = list(s.fields)
    elif isinstance(s, ir.Bin):
        out = [s.field]
    return [f for f in out if f.kind is ir.FieldKind.NATIVE]


#: How each dialect names a passed-through source.
_PASSTHROUGH_CONTAINER = {
    "cortex-xsiam:xql": "dataset",
    "microsoft-sentinel:kql": "table",
}


def passthrough_native(dialect: str, label: str) -> ir.NativeSource:
    name = re.sub(r"[^A-Za-z0-9_]+", "_", label).strip("_") or "source"
    kind = _PASSTHROUGH_CONTAINER.get(dialect)
    if kind is None:  # SPL: select by sourcetype
        return ir.NativeSource(None, None, (ir.NativePredicate("sourcetype", label),))
    return ir.NativeSource(kind, name)


def _passthrough_target(
    q: ir.Query, dialect: str, state: MappingState, passthrough: bool
) -> tuple[ir.Query, SourceMapping]:
    for name in state.unmapped_source:
        state.entries.setdefault(
            (name, None),
            FieldMappingEntry(
                name,
                None,
                name if passthrough else None,
                "passthrough" if passthrough else "unmapped",
            ),
        )
    native = passthrough_native(dialect, source_label(q.source.native))
    mapping = SourceMapping(dialect, native.container_kind, native.container, native.predicates, {})
    return ir.Query(ir.Source(native, PASSTHROUGH_SOURCE), q.stages, q.time_window), mapping
