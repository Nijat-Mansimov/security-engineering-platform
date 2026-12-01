"""Expression AST shared by the dialect parsers.

Operators keep the dialect's spelling (normalised to lower case); their
meaning is decided by the dialect's lowering step, not here.
"""

from __future__ import annotations

from dataclasses import dataclass

from sep_converter.core.diagnostics import Span


@dataclass(frozen=True, slots=True)
class Name:
    value: str
    span: Span


@dataclass(frozen=True, slots=True)
class Str:
    value: str
    span: Span
    #: ``False`` for SPL bare words (``field=value``).
    quoted: bool = True
    #: XQL/SPL: ``*`` inside the literal is a wildcard (set by the parser).
    wildcard: bool = False


@dataclass(frozen=True, slots=True)
class Num:
    value: int | float
    raw: str
    span: Span


@dataclass(frozen=True, slots=True)
class Bool:
    value: bool
    span: Span


@dataclass(frozen=True, slots=True)
class Null:
    span: Span


@dataclass(frozen=True, slots=True)
class Duration:
    seconds: int
    raw: str
    span: Span


@dataclass(frozen=True, slots=True)
class Unary:
    op: str
    operand: Expr
    span: Span


@dataclass(frozen=True, slots=True)
class Binary:
    op: str
    left: Expr
    right: Expr
    span: Span


@dataclass(frozen=True, slots=True)
class InList:
    op: str  # dialect spelling: "in", "!in", "in~", "!in~", "not in"
    operand: Expr
    values: tuple[Expr, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class Call:
    name: str  # lower-cased function name
    args: tuple[Expr, ...]
    span: Span


Expr = Name | Str | Num | Bool | Null | Duration | Unary | Binary | InList | Call


def span_of(expr: Expr) -> Span:
    return expr.span


def join(a: Span, b: Span) -> Span:
    return Span(min(a.start, b.start), max(a.end, b.end))


DURATION_UNITS = {"s": 1, "m": 60, "h": 3600, "d": 86_400, "w": 604_800}
