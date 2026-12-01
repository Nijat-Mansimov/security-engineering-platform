"""Time-format and LIKE-pattern helpers shared by dialects.

IR time formats use strftime tokens (SPL ``strftime``, XQL
``format_timestamp``); KQL ``format_datetime`` uses .NET-style tokens. Only
tokens with an exact equivalent in both are accepted, so a conversion never
changes the rendered text.
"""

from __future__ import annotations

import re

from sep_converter.core.diagnostics import unsupported
from sep_converter.core.patterns import regex_escape

_STRFTIME_TO_KQL = {
    "%Y": "yyyy",
    "%y": "yy",
    "%m": "MM",
    "%d": "dd",
    "%H": "HH",
    "%M": "mm",
    "%S": "ss",
}
_KQL_TO_STRFTIME = {v: k for k, v in _STRFTIME_TO_KQL.items()}
#: Literal characters allowed between tokens (no letters: they are tokens in .NET formats).
_SEPARATORS = set(" -:/._T,")
_STRFTIME_TOKEN = re.compile(r"%.")
#: Runs of one repeated letter (".NET": dd = day, dddd = weekday name).
_KQL_TOKEN = re.compile(r"([A-Za-z])\1*")


def check_strftime(fmt: str) -> str:
    """Validates an IR (strftime) format; raises unsupported for non-portable tokens."""
    rest = _STRFTIME_TOKEN.sub("", fmt)
    tokens = _STRFTIME_TOKEN.findall(fmt)
    if any(t not in _STRFTIME_TO_KQL for t in tokens) or any(c not in _SEPARATORS for c in rest):
        raise unsupported(
            "function.time_format",
            "Only the time-format tokens %Y %y %m %d %H %M %S with separators are portable",
        )
    return fmt


def strftime_to_kql(fmt: str) -> str:
    check_strftime(fmt)
    return _STRFTIME_TOKEN.sub(lambda m: _STRFTIME_TO_KQL[m.group(0)], fmt)


def kql_to_strftime(fmt: str) -> str:
    out: list[str] = []
    pos = 0
    for m in _KQL_TOKEN.finditer(fmt):
        literal = fmt[pos : m.start()]
        if any(c not in _SEPARATORS for c in literal):
            break
        token = _KQL_TO_STRFTIME.get(m.group(0))
        if token is None:
            break
        out.append(literal + token)
        pos = m.end()
    else:
        tail = fmt[pos:]
        if all(c in _SEPARATORS for c in tail):
            return "".join(out) + tail
    raise unsupported(
        "function.time_format",
        "Only the format tokens yyyy yy MM dd HH mm ss with separators are portable",
    )


def like_to_regex(pattern: str) -> str:
    """SQL LIKE (``%`` any sequence, ``_`` one character) -> anchored RE2 regex."""
    parts: list[str] = []
    for ch in pattern:
        if ch == "%":
            parts.append(".*")
        elif ch == "_":
            parts.append(".")
        else:
            parts.append(regex_escape(ch))
    return "^" + "".join(parts) + "$"
