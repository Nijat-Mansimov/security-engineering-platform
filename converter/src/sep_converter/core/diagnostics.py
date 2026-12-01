"""Diagnostics shared by parsers, translators and generators.

Messages never contain query text: callers get a stable ``code`` and a
character ``span`` into the query they submitted.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum


class Severity(StrEnum):
    ERROR = "error"
    WARNING = "warning"
    INFO = "info"


@dataclass(frozen=True, slots=True)
class Span:
    start: int
    end: int

    def to_dict(self) -> dict[str, int]:
        return {"start": self.start, "end": self.end}


@dataclass(frozen=True, slots=True)
class Diagnostic:
    code: str
    severity: Severity
    message: str
    span: Span | None = None

    def to_dict(self) -> dict[str, object]:
        out: dict[str, object] = {
            "code": self.code,
            "severity": self.severity.value,
            "message": self.message,
        }
        if self.span is not None:
            out["span"] = self.span.to_dict()
        return out


class QueryError(Exception):
    """A query cannot be processed. ``diagnostic.code`` says why."""

    def __init__(self, diagnostic: Diagnostic) -> None:
        super().__init__(diagnostic.message)
        self.diagnostic = diagnostic

    @property
    def code(self) -> str:
        return self.diagnostic.code


def syntax_error(message: str, span: Span | None, code: str = "syntax.invalid") -> QueryError:
    return QueryError(Diagnostic(code, Severity.ERROR, message, span))


def unsupported(code: str, message: str, span: Span | None = None) -> QueryError:
    """A valid construct outside the supported subset (never silently dropped)."""
    if not code.startswith("unsupported."):
        code = f"unsupported.{code}"
    return QueryError(Diagnostic(code, Severity.ERROR, message, span))


@dataclass(slots=True)
class DiagnosticBag:
    items: list[Diagnostic] = field(default_factory=list)

    def add(self, code: str, severity: Severity, message: str, span: Span | None = None) -> None:
        if not any(d.code == code and d.span == span and d.message == message for d in self.items):
            self.items.append(Diagnostic(code, severity, message, span))

    def info(self, code: str, message: str, span: Span | None = None) -> None:
        self.add(code, Severity.INFO, message, span)

    def warning(self, code: str, message: str, span: Span | None = None) -> None:
        self.add(code, Severity.WARNING, message, span)

    def error(self, code: str, message: str, span: Span | None = None) -> None:
        self.add(code, Severity.ERROR, message, span)

    @property
    def has_errors(self) -> bool:
        return any(d.severity is Severity.ERROR for d in self.items)
