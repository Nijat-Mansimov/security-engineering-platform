"""Field scope tracking used while lowering a pipeline into IR.

Tracks which names are derived (aliases, computed columns) and, after
projections or aggregations, which fields are still available — referencing
a field that an earlier ``stats``/``summarize``/``comp`` removed is a common
detection bug and is reported as ``semantic.field_not_available``.
"""

from __future__ import annotations

from sep_converter.core.diagnostics import Span, syntax_error
from sep_converter.core.ir import Field, FieldKind


class Scope:
    def __init__(self) -> None:
        self.derived: set[str] = set()
        #: ``None`` = all source fields available (no projection/aggregation yet).
        self.available: set[str] | None = None
        #: Fields explicitly removed while ``available`` is unknown.
        self.removed: set[str] = set()
        #: Result order differs from the default event order (sort/aggregation happened).
        self.reordered = False
        #: "asc"/"desc" when the only reordering so far is a sort by _time.
        self.time_order: str | None = None

    def ref(self, name: str, span: Span | None) -> Field:
        if (self.available is not None and name not in self.available) or name in self.removed:
            raise syntax_error(
                (
                    "This field is not available here (removed by an earlier "
                    "projection or aggregation)"
                ),
                span,
                code="semantic.field_not_available",
            )
        kind = FieldKind.DERIVED if name in self.derived else FieldKind.NATIVE
        return Field(name, kind, span)

    def define(self, name: str) -> None:
        self.derived.add(name)
        self.removed.discard(name)
        if self.available is not None:
            self.available.add(name)

    def project(self, names: list[str]) -> None:
        self.available = set(names)
        self.removed = set()

    def drop(self, names: list[str]) -> None:
        if self.available is not None:
            self.available -= set(names)
        else:
            self.removed |= set(names)

    def rename(self, old: str, new: str) -> None:
        if self.available is not None:
            self.available.discard(old)
            self.available.add(new)
        else:
            self.removed.add(old)
        self.removed.discard(new)
        self.derived.add(new)

    def aggregate(self, by: list[str], aliases: list[str]) -> None:
        self.available = set(by) | set(aliases)
        self.removed = set()
        self.derived |= set(aliases)
        self.reordered = True
        self.time_order = None
