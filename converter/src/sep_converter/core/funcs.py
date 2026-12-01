"""Validation helpers shared by the dialect lowerings and generators.

Functions that exist in every dialect (string replace, substring, regex
extraction, JSON extraction, CIDR tests) are converted only when their
arguments are in a form whose meaning is identical everywhere; these helpers
decide that and raise ``unsupported.*`` otherwise.
"""

from __future__ import annotations

import ipaddress
import re

from sep_converter.core import ir
from sep_converter.core.diagnostics import Span, unsupported

_JSON_KEY = re.compile(r"^[A-Za-z_@$][A-Za-z0-9_\-@$]{0,127}$")


def literal_text(v: ir.Value) -> str | None:
    if isinstance(v, ir.Literal) and v.type is ir.LitType.STRING and isinstance(v.value, str):
        return v.value
    return None


def literal_int(v: ir.Value) -> int | None:
    if (
        isinstance(v, ir.Literal)
        and v.type is ir.LitType.NUMBER
        and isinstance(v.value, int | float)
        and float(v.value).is_integer()
    ):
        return int(v.value)
    return None


def cidrs(text: str, span: Span | None, *, many: bool) -> tuple[str, ...]:
    """Validates IPv4 CIDR ranges (``"10.0.0.0/8"`` or, if ``many``, ``"a, b"``)."""
    parts = [p.strip() for p in text.split(",")] if many else [text.strip()]
    out: list[str] = []
    for part in parts:
        try:
            net = ipaddress.ip_network(part, strict=False)
        except ValueError:
            raise unsupported("ip.cidr", f"'{part}' is not a valid CIDR range", span) from None
        if net.version != 4:
            raise unsupported("ip.cidr_v6", "Only IPv4 CIDR ranges are converted", span)
        out.append(str(net) if "/" in part else f"{part}/32")
    if not out:
        raise unsupported("ip.cidr", "Empty CIDR list", span)
    return tuple(out)


def is_cidr_literal(text: str) -> bool:
    """SPL search ``field=10.0.0.0/8`` matches by CIDR (only for a.b.c.d/n values)."""
    if not re.fullmatch(r"\d{1,3}(?:\.\d{1,3}){3}/\d{1,2}", text):
        return False
    try:
        ipaddress.ip_network(text, strict=False)
    except ValueError:
        return False
    return True


def capture_groups(pattern: str) -> int:
    """Number of capturing groups in a regex (named and numbered)."""
    count = 0
    i = 0
    in_class = False
    while i < len(pattern):
        ch = pattern[i]
        if ch == "\\":
            i += 2
            continue
        if in_class:
            if ch == "]":
                in_class = False
        elif ch == "[":
            in_class = True
        elif ch == "(":
            nxt = pattern[i + 1 : i + 3]
            if not nxt.startswith("?") or (
                nxt in ("?<", "?P") and pattern[i + 3 : i + 4] not in ("=", "!")
            ):
                count += 1
        i += 1
    return count


def named_to_plain_group(pattern: str) -> str:
    """``(?<name>x)`` / ``(?P<name>x)`` -> ``(x)`` (RE2 targets that number groups)."""
    return re.sub(r"\(\?P?<([A-Za-z_][A-Za-z0-9_]*)>", "(", pattern)


def check_single_group(pattern: str, span: Span | None) -> str:
    if capture_groups(pattern) != 1:
        raise unsupported(
            "regex.capture_groups",
            "Regex extraction is converted when the pattern has exactly one capture group",
            span,
        )
    return pattern


def json_path(text: str, span: Span | None) -> str:
    """``$.a.b`` / ``a.b`` / ``$['a']`` -> ``a.b`` (simple object keys only)."""
    path = text.strip()
    path = re.sub(r"\[\s*['\"]([^'\"]+)['\"]\s*\]", r".\1", path)
    if path.startswith("$"):
        path = path[1:]
    path = path.lstrip(".")
    keys = path.split(".") if path else []
    if not keys or not all(_JSON_KEY.match(k) for k in keys):
        raise unsupported(
            "json.path",
            "Only JSON paths of object keys ($.a.b) are converted; array indexes are not",
            span,
        )
    return ".".join(keys)


def regex_escape(text: str) -> str:
    """Escapes a literal for use inside a regex (PCRE and RE2)."""
    return re.sub(r"([\\.^$|?*+()\[\]{}/])", r"\\\1", text)


def replacement_escape(text: str) -> str:
    """Literal replacement text for regex-replace functions (\\1 style back-references)."""
    return text.replace("\\", "\\\\")
