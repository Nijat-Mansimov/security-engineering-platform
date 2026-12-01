"""Wildcard, LIKE and regex helpers used by lowering, generators and normalisation."""

from __future__ import annotations

import re

#: Constructs that PCRE supports but RE2 (KQL, XQL) does not.
_RE2_INCOMPATIBLE = re.compile(r"\(\?(?:=|!|<=|<!|>)|\\[1-9]|\\k<|\(\?P=|[*+?}]\+|\(\?R\)|\(\?\d")


def re2_incompatible(pattern: str) -> bool:
    return bool(_RE2_INCOMPATIBLE.search(pattern))


def strip_case_flag(pattern: str) -> tuple[str, bool]:
    """``(?i)abc`` -> (``abc``, True)."""
    if pattern.startswith("(?i)"):
        return pattern[4:], True
    return pattern, False


def regex_escape(text: str) -> str:
    """Escape for RE2/PCRE. Unlike ``re.escape`` it leaves letters, digits, '_' and ' ' alone."""
    return "".join("\\" + ch if ch in r".^$*+?()[]{}|\/-" else ch for ch in text)


def wildcard_to_regex(pattern: str) -> str:
    """Anchored regex for a '*' wildcard pattern."""
    return "^" + ".*".join(regex_escape(part) for part in pattern.split("*")) + "$"


def classify_wildcard(pattern: str) -> tuple[str, str]:
    """Simplest equivalent form of a wildcard pattern.

    Returns ``(kind, literal)`` where kind is ``exists`` (only stars), ``eq``
    (no star), ``contains``, ``startswith``, ``endswith`` or ``wildcard``.
    """
    if pattern and set(pattern) == {"*"}:
        return "exists", ""
    if "*" not in pattern:
        return "eq", pattern
    inner = pattern.strip("*")
    if "*" not in inner:
        lead = pattern.startswith("*")
        trail = pattern.endswith("*")
        if lead and trail:
            return "contains", inner
        if trail:
            return "startswith", inner
        if lead:
            return "endswith", inner
    return "wildcard", pattern


_SIMPLE_REGEX_LITERAL = re.compile(r"^(?:[^\\.^$*+?()\[\]{}|]|\\[\\.^$*+?()\[\]{}|/-])*$")


def regex_literal(pattern: str) -> str | None:
    """If ``pattern`` matches only a fixed string (after unescaping), return it."""
    if not _SIMPLE_REGEX_LITERAL.fullmatch(pattern):
        return None
    out: list[str] = []
    escaped = False
    for ch in pattern:
        if escaped:
            out.append(ch)
            escaped = False
        elif ch == "\\":
            escaped = True
        else:
            out.append(ch)
    return "".join(out)


def anchored_regex_to_wildcard(pattern: str) -> str | None:
    """``^abc.*def$`` -> ``abc*def`` when the regex is exactly a wildcard pattern."""
    if not (pattern.startswith("^") and pattern.endswith("$")) or pattern.endswith("\\$"):
        return None
    body = pattern[1:-1]
    parts = body.split(".*")
    literals = [regex_literal(part) for part in parts]
    if any(lit is None or "*" in lit for lit in literals):
        return None
    return "*".join(lit for lit in literals if lit is not None)
