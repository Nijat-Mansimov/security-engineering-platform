"""Parser registry: DialectId -> parser, lowering and generator."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass

from sep_converter.core import ir
from sep_converter.core.diagnostics import Diagnostic, DiagnosticBag, QueryError, Severity
from sep_converter.core.dialect import DialectId
from sep_converter.core.limits import DEFAULT_LIMITS, Limits
from sep_converter.generators import kql as kql_gen
from sep_converter.generators import spl as spl_gen
from sep_converter.generators import xql as xql_gen
from sep_converter.generators.base import GenContext
from sep_converter.parsers import kql, spl, xql
from sep_converter.translators import lower_kql, lower_spl, lower_xql


@dataclass(frozen=True, slots=True)
class ParseOptions:
    #: XQL only: the tenant's case-sensitivity setting when the query has no config.
    xql_case_sensitive: bool | None = None
    limits: Limits = DEFAULT_LIMITS


@dataclass(frozen=True, slots=True)
class DialectEntry:
    dialect: DialectId
    name: str
    #: Text -> IR (parse + lower). Raises QueryError.
    to_ir: Callable[[str, DiagnosticBag, ParseOptions], ir.Query]
    #: IR (target-native names) -> text.
    generate: Callable[[ir.Query, GenContext], str]
    #: Valid derived column names in this dialect.
    identifier: re.Pattern[str]
    aliases: tuple[str, ...] = ()

    @property
    def key(self) -> str:
        return self.dialect.key


def _spl(text: str, bag: DiagnosticBag, opts: ParseOptions) -> ir.Query:
    return lower_spl.lower(spl.parse(text, opts.limits), bag)


def _kql(text: str, bag: DiagnosticBag, opts: ParseOptions) -> ir.Query:
    return lower_kql.lower(kql.parse(text, opts.limits), bag)


def _xql(text: str, bag: DiagnosticBag, opts: ParseOptions) -> ir.Query:
    return lower_xql.lower(
        xql.parse(text, opts.limits), bag, case_sensitive=opts.xql_case_sensitive
    )


class ParserRegistry:
    def __init__(self, entries: list[DialectEntry]) -> None:
        self._entries: dict[str, DialectEntry] = {}
        for entry in entries:
            for key in (entry.key, *entry.aliases):
                if key in self._entries:
                    raise ValueError(f"duplicate dialect {key}")
                self._entries[key] = entry

    def entries(self) -> list[DialectEntry]:
        seen: dict[str, DialectEntry] = {}
        for entry in self._entries.values():
            seen.setdefault(entry.key, entry)
        return list(seen.values())

    def resolve(self, dialect: str | DialectId) -> DialectEntry:
        try:
            did = dialect if isinstance(dialect, DialectId) else DialectId.parse(dialect)
        except ValueError as exc:
            raise QueryError(
                Diagnostic("dialect.invalid", Severity.ERROR, "Invalid dialect identifier")
            ) from exc
        base = f"{did.platform}:{did.language}"
        entry = self._entries.get(did.key) or self._entries.get(base)
        if entry is None:
            raise QueryError(
                Diagnostic(
                    "dialect.unsupported",
                    Severity.ERROR,
                    "This dialect is not supported by the converter",
                )
            )
        return entry

    def resolve_language(self, language: str) -> DialectEntry | None:
        for entry in self.entries():
            if entry.dialect.language == language:
                return entry
        return None


DEFAULT_REGISTRY = ParserRegistry(
    [
        DialectEntry(
            DialectId("cortex-xsiam", "xql"),
            "Cortex XSIAM XQL",
            _xql,
            xql_gen.generate,
            xql_gen.IDENTIFIER,
            ("cortex-xdr:xql",),
        ),
        DialectEntry(
            DialectId("splunk", "spl"), "Splunk SPL", _spl, spl_gen.generate, spl_gen.IDENTIFIER
        ),
        DialectEntry(
            DialectId("microsoft-sentinel", "kql"),
            "Microsoft Sentinel KQL",
            _kql,
            kql_gen.generate,
            kql_gen.IDENTIFIER,
        ),
    ]
)
