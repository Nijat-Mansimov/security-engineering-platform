"""Shared generator context: unsupported constructs, lossy approximations, semantic notes."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from sep_converter.core import ir
from sep_converter.core.diagnostics import unsupported
from sep_converter.translators.mapping import MappingState


@dataclass(slots=True)
class GenContext:
    state: MappingState
    #: Best-effort mode: documented approximations are allowed (and reported as lossy).
    allow_lossy: bool
    #: Target-native name of the event time field (from the mapping profile).
    time_field: str | None
    reordered: bool = False
    notes: list[str] = field(default_factory=list)

    def lossy(self, code: str, message: str) -> None:
        """An approximation: allowed only in best-effort mode."""
        if not self.allow_lossy:
            raise unsupported(code, message + " (allowed only in best-effort mode)")
        self.state.difference(code, "lossy", message)

    def info(self, code: str, message: str) -> None:
        self.state.difference(code, "info", message)

    def require_time_field(self) -> str:
        if not self.time_field:
            raise unsupported("mapping.time_field", "The target mapping has no event time field")
        return self.time_field


def contains_null_sensitive(p: ir.Pred) -> bool:
    if isinstance(p, ir.And | ir.Or):
        return any(contains_null_sensitive(i) for i in p.items)
    if isinstance(p, ir.Not):
        return True
    return isinstance(p, ir.Compare) and p.op is ir.CmpOp.NE


def string_literal(lit: ir.Value) -> str | None:
    if isinstance(lit, ir.Literal) and lit.type is ir.LitType.STRING and isinstance(lit.value, str):
        return lit.value
    return None


def format_number(value: int | float) -> str:
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return repr(value) if isinstance(value, float) else str(value)


def duration_text(seconds: int, units: tuple[tuple[str, int], ...]) -> str:
    for unit, size in units:
        if seconds % size == 0:
            return f"{seconds // size}{unit}"
    return f"{seconds}s"  # pragma: no cover - seconds always divides


IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def expand_conditional_aggs(stages: tuple[ir.Stage, ...] | list[ir.Stage]) -> list[ir.Stage]:
    """For dialects without conditional aggregates: ``f(v) where c`` ->
    ``d = if(c, v, null)`` followed by ``f(d)`` (``count() where c`` -> ``count(if(c, 1, null))``).
    Normalisation folds the expanded form back, so round trips compare equal."""
    out: list[ir.Stage] = []
    used: set[str] = set()
    for s in stages:
        for f in _stage_names(s):
            used.add(f)
    for stage in stages:
        if isinstance(stage, ir.Aggregate) and any(a.where is not None for a in stage.aggs):
            assigns: list[tuple[str, ir.Value]] = []
            aggs: list[ir.Agg] = []
            for a in stage.aggs:
                if a.where is None:
                    aggs.append(a)
                    continue
                base = re.sub(r"[^A-Za-z0-9_]", "_", a.alias) or "value"
                name = f"{base}_value"
                n = 2
                while name in used:
                    name = f"{base}_value{n}"
                    n += 1
                used.add(name)
                if a.func is ir.AggFunc.COUNT:
                    result: ir.Value = ir.Literal(1, ir.LitType.NUMBER)
                    func = ir.AggFunc.COUNT_NONNULL
                else:
                    assert a.field is not None
                    result, func = a.field, a.func
                assigns.append(
                    (name, ir.Cond(((a.where, result),), ir.Literal(None, ir.LitType.NULL)))
                )
                aggs.append(ir.Agg(func, ir.Field(name, ir.FieldKind.DERIVED), a.alias))
            out.append(ir.Assign(tuple(assigns)))
            out.append(ir.Aggregate(tuple(aggs), stage.by))
        else:
            out.append(stage)
    return out


def _stage_names(stage: ir.Stage) -> list[str]:
    if isinstance(stage, ir.Assign):
        return [n for n, _ in stage.items]
    if isinstance(stage, ir.Aggregate):
        return [a.alias for a in stage.aggs] + [f.name for f in stage.by]
    if isinstance(stage, ir.Rename):
        return [n for _, n in stage.pairs]
    return []
