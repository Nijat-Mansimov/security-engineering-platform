"""Splunk SPL parser (detection subset).

Supported commands: implicit/explicit ``search``, ``where``, ``eval``,
``table``, ``fields``, ``rename``, ``stats``, ``sort``, ``head``, ``dedup``.
Anything else raises an ``unsupported.spl.*`` diagnostic with its position.

SPL quirks honoured here:
- search: Boolean precedence is NOT > OR > AND (AND may be implicit);
  ``AND``/``OR``/``NOT`` must be upper case; unquoted values are words that
  may contain ``*`` wildcards.
- where/eval: conventional expression grammar; ``'quoted'`` names are fields,
  ``"quoted"`` text is a string literal.
- Command and function names are case-insensitive.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from sep_converter.core.diagnostics import Span, syntax_error, unsupported
from sep_converter.core.limits import DEFAULT_LIMITS, Limits
from sep_converter.core.syntax import (
    DURATION_UNITS,
    Binary,
    Call,
    Expr,
    InList,
    Name,
    Num,
    Str,
    Unary,
    join,
)
from sep_converter.core.tokens import Kind, Token, TokenStream, check_query_size

# ------------------------------------------------------------------ AST


@dataclass(frozen=True, slots=True)
class SearchCmd:
    expr: Expr | None
    span: Span


@dataclass(frozen=True, slots=True)
class WhereCmd:
    expr: Expr
    span: Span


@dataclass(frozen=True, slots=True)
class EvalCmd:
    assignments: tuple[tuple[Name, Expr], ...]
    span: Span


@dataclass(frozen=True, slots=True)
class TableCmd:
    fields: tuple[Name, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class FieldsCmd:
    exclude: bool
    fields: tuple[Name, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class RenameCmd:
    pairs: tuple[tuple[Name, Name], ...]
    span: Span


@dataclass(frozen=True, slots=True)
class StatsAgg:
    func: str
    field: Name | None
    alias: Name | None
    span: Span


@dataclass(frozen=True, slots=True)
class StatsCmd:
    aggs: tuple[StatsAgg, ...]
    by: tuple[Name, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class SortCmd:
    limit: int | None
    keys: tuple[tuple[Name, bool], ...]  # (field, descending)
    span: Span


@dataclass(frozen=True, slots=True)
class HeadCmd:
    count: int
    span: Span


@dataclass(frozen=True, slots=True)
class DedupCmd:
    fields: tuple[Name, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class BinCmd:
    field: Name
    seconds: int
    span: Span


@dataclass(frozen=True, slots=True)
class RexCmd:
    """``rex [field=<f>] "<regex with named groups>"``."""

    field: Name | None
    pattern: str
    span: Span


@dataclass(frozen=True, slots=True)
class TopCmd:
    """``top [limit=N] f1 [f2 ...]``."""

    limit: int
    fields: tuple[Name, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class TimechartCmd:
    """``timechart span=<d> <aggs> [by <field>]``."""

    seconds: int
    stats: StatsCmd
    span: Span


Command = (
    BinCmd
    | RexCmd
    | TopCmd
    | TimechartCmd
    | SearchCmd
    | WhereCmd
    | EvalCmd
    | TableCmd
    | FieldsCmd
    | RenameCmd
    | StatsCmd
    | SortCmd
    | HeadCmd
    | DedupCmd
)


@dataclass(frozen=True, slots=True)
class SplQuery:
    commands: tuple[Command, ...]


# ------------------------------------------------------------------ lexer

_WS = " \t\r\n"
_SEARCH_STOP = set(_WS) | set('"()=<>,')
_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_NUMBER = re.compile(r"\d+(?:\.\d+)?")
_EXPR_OPS = ("==", "!=", "<=", ">=", "=", "<", ">", "+", "-", "*", "/", "%", ".")
_FIELD_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_.:\-]*")


def _read_string(text: str, start: int, quote: str, base: int) -> tuple[str, int]:
    """Read a quoted string starting at ``start`` (the opening quote)."""
    out: list[str] = []
    i = start + 1
    while i < len(text):
        ch = text[i]
        if ch == "\\" and i + 1 < len(text) and text[i + 1] in (quote, "\\"):
            out.append(text[i + 1])
            i += 2
            continue
        if ch == quote:
            return "".join(out), i + 1
        out.append(ch)
        i += 1
    raise syntax_error("Unterminated string literal", Span(base + start, base + len(text)))


def _lex(text: str, base: int, mode: str, limits: Limits) -> list[Token]:
    """Lex one command segment. ``mode`` is ``search`` or ``expr``."""
    tokens: list[Token] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        spaced = i == 0 or text[i - 1] in _WS
        if ch in _WS:
            i += 1
            continue
        start = i
        if ch == '"':
            value, i = _read_string(text, i, '"', base)
            if len(value) > limits.max_string_chars:
                raise syntax_error(
                    "String literal is too long",
                    Span(base + start, base + i),
                    "limits.string_too_long",
                )
            tokens.append(Token(Kind.STRING, value, Span(base + start, base + i), '"', spaced))
            continue
        if ch in "(),":
            kind = {"(": Kind.LPAREN, ")": Kind.RPAREN, ",": Kind.COMMA}[ch]
            tokens.append(Token(kind, ch, Span(base + i, base + i + 1), spaced=spaced))
            i += 1
            continue
        if mode == "search":
            if ch in "<>=" or (ch == "!" and text.startswith("!=", i)):
                op = next(
                    o for o in ("!=", "<=", ">=", "==", "<", ">", "=") if text.startswith(o, i)
                )
                tokens.append(Token(Kind.OP, op, Span(base + i, base + i + len(op)), spaced=spaced))
                i += len(op)
                continue
            while i < n and text[i] not in _SEARCH_STOP and not text.startswith("!=", i):
                i += 1
            if i == start:  # pragma: no cover - defensive
                raise syntax_error("Unexpected character", Span(base + i, base + i + 1))
            tokens.append(
                Token(Kind.WORD, text[start:i], Span(base + start, base + i), spaced=spaced)
            )
            continue
        # expression mode
        if ch == "'":
            value, i = _read_string(text, i, "'", base)
            tokens.append(Token(Kind.IDENT, value, Span(base + start, base + i), "'", spaced))
            continue
        if m := _NUMBER.match(text, i):
            i = m.end()
            tokens.append(
                Token(Kind.NUMBER, m.group(), Span(base + start, base + i), spaced=spaced)
            )
            continue
        if m := _IDENT.match(text, i):
            i = m.end()
            tokens.append(Token(Kind.IDENT, m.group(), Span(base + start, base + i), spaced=spaced))
            continue
        expr_op = next((o for o in _EXPR_OPS if text.startswith(o, i)), None)
        if expr_op is None:
            raise syntax_error("Unexpected character", Span(base + i, base + i + 1))
        op = expr_op
        tokens.append(Token(Kind.OP, op, Span(base + i, base + i + len(op)), spaced=spaced))
        i += len(op)
        if len(tokens) > limits.max_tokens:
            break
    tokens.append(Token(Kind.EOF, "", Span(base + n, base + n)))
    return tokens


def _split_pipeline(text: str) -> list[tuple[str, int]]:
    """Split on top-level pipes, respecting double-quoted strings."""
    segments: list[tuple[str, int]] = []
    start = 0
    i = 0
    in_quote = False
    while i < len(text):
        ch = text[i]
        if in_quote:
            if ch == "\\":
                i += 2
                continue
            if ch == '"':
                in_quote = False
        elif ch == '"':
            in_quote = True
        elif ch == "[":
            raise unsupported("spl.subsearch", "Subsearches are not supported", Span(i, i + 1))
        elif ch == "`":
            raise unsupported("spl.macro", "Search macros are not supported", Span(i, i + 1))
        elif ch == "|":
            segments.append((text[start:i], start))
            start = i + 1
        i += 1
    if in_quote:
        raise syntax_error("Unterminated string literal", Span(len(text) - 1, len(text)))
    segments.append((text[start:], start))
    return segments


# ------------------------------------------------------------------ parser

_COMMANDS = {
    "search",
    "where",
    "eval",
    "table",
    "fields",
    "rename",
    "stats",
    "sort",
    "head",
    "dedup",
    "bin",
    "bucket",
    "rex",
    "top",
    "timechart",
}
_BIN_SPAN = re.compile(r"^(\d+)(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days|w|week|weeks)$")
_BIN_UNIT = {
    "sec": "s",
    "secs": "s",
    "min": "m",
    "mins": "m",
    "hr": "h",
    "hrs": "h",
    "day": "d",
    "days": "d",
    "week": "w",
    "weeks": "w",
}
_STATS_FUNCS = {"count", "dc", "distinct_count", "sum", "avg", "mean", "min", "max", "values"}
_SAFE_NAME = re.compile(r"^[a-z][a-z0-9_]{0,31}$")


def parse(text: str, limits: Limits = DEFAULT_LIMITS) -> SplQuery:
    check_query_size(text, limits)
    segments = _split_pipeline(text)
    if len(segments) > limits.max_stages:
        raise syntax_error("Query has too many commands", None, "limits.too_many_stages")
    commands: list[Command] = []
    first_text, first_base = segments[0]
    if not first_text.strip():
        if len(segments) == 1:
            raise syntax_error("Query is empty", Span(0, 0), "syntax.empty")
        # Leading pipe: a generating command (tstats, inputlookup, ...) or '| search'.
        rest = segments[1:]
    else:
        rest = segments
        word = first_text.split(None, 1)[0].lower()
        if word != "search":
            commands.append(_parse_search(first_text, first_base, limits, implicit=True))
            rest = segments[1:]
    for seg_text, seg_base in rest:
        commands.append(_parse_command(seg_text, seg_base, limits))
    return SplQuery(tuple(commands))


def _segment_span(seg_text: str, base: int) -> Span:
    stripped_start = len(seg_text) - len(seg_text.lstrip())
    return Span(base + stripped_start, base + len(seg_text.rstrip()))


def _parse_command(seg_text: str, base: int, limits: Limits) -> Command:
    stripped = seg_text.lstrip()
    if not stripped:
        raise syntax_error(
            "Empty command", Span(base, base + len(seg_text)), "syntax.empty_command"
        )
    offset = len(seg_text) - len(stripped)
    word = stripped.split(None, 1)[0]
    name = word.lower()
    name_span = Span(base + offset, base + offset + len(word))
    if name not in _COMMANDS:
        label = name if _SAFE_NAME.match(name) else "this"
        raise unsupported("spl.command", f"The SPL '{label}' command is not supported", name_span)
    body_start = offset + len(word)
    body = seg_text[body_start:]
    body_base = base + body_start
    span = _segment_span(seg_text, base)
    if name == "search":
        return _parse_search(body, body_base, limits, implicit=False, span=span)
    if name == "where":
        stream = TokenStream(_lex(body, body_base, "expr", limits), limits)
        expr = _ExprParser(stream).parse_expr()
        _expect_end(stream)
        return WhereCmd(expr, span)
    if name == "eval":
        return _parse_eval(body, body_base, limits, span)
    stream = TokenStream(_lex(body, body_base, "search", limits), limits)
    if name == "table":
        fields = _field_list(stream, allow_empty=False)
        return TableCmd(tuple(fields), span)
    if name == "fields":
        exclude = False
        tok = stream.peek()
        if tok.is_(Kind.WORD, "-") or tok.is_(Kind.WORD, "+"):
            exclude = tok.value == "-"
            stream.next()
        elif tok.kind is Kind.WORD and tok.value[:1] in "+-" and len(tok.value) > 1:
            raise syntax_error("Use 'fields - name' with a space", tok.span)
        return FieldsCmd(exclude, tuple(_field_list(stream, allow_empty=False)), span)
    if name == "rename":
        return _parse_rename(stream, span)
    if name == "stats":
        return _parse_stats(stream, span)
    if name == "sort":
        return _parse_sort(stream, span)
    if name in ("bin", "bucket"):
        return _parse_bin(stream, span)
    if name == "rex":
        return _parse_rex(stream, span)
    if name == "top":
        return _parse_top(stream, span)
    if name == "timechart":
        return _parse_timechart(stream, span)
    if name == "head":
        count = 10
        tok = stream.peek()
        if tok.kind is Kind.WORD:
            if not tok.value.isdigit():
                raise unsupported("spl.head_option", "Only 'head <count>' is supported", tok.span)
            count = int(tok.value)
            stream.next()
        _expect_end(stream)
        return HeadCmd(count, span)
    # dedup
    for t in list(_lex(body, body_base, "search", limits)):
        if t.kind is Kind.WORD and t.value.lower() in (
            "sortby",
            "keepevents",
            "keepempty",
            "consecutive",
        ):
            raise unsupported("spl.dedup_option", "dedup options are not supported", t.span)
    tok = stream.peek()
    if tok.kind is Kind.WORD and tok.value.isdigit():
        raise unsupported("spl.dedup_count", "'dedup <count>' is not supported", tok.span)
    fields = _field_list(stream, allow_empty=False)
    for f in fields:
        if f.value.lower() in ("sortby", "keepevents", "keepempty", "consecutive"):
            raise unsupported("spl.dedup_option", "dedup options are not supported", f.span)
    return DedupCmd(tuple(fields), span)


def _expect_end(stream: TokenStream) -> None:
    tok = stream.peek()
    if tok.kind is not Kind.EOF:
        raise syntax_error(f"Unexpected {tok.describe()}", tok.span)


def _name_from(tok: Token) -> Name:
    if tok.kind is Kind.STRING:
        return Name(tok.value, tok.span)
    if tok.kind is Kind.WORD and _FIELD_NAME.fullmatch(tok.value):
        return Name(tok.value, tok.span)
    if tok.kind is Kind.WORD and "*" in tok.value:
        raise unsupported("spl.field_wildcard", "Wildcard field names are not supported", tok.span)
    raise syntax_error(f"Expected a field name, found {tok.describe()}", tok.span)


def _field_list(stream: TokenStream, *, allow_empty: bool) -> list[Name]:
    fields: list[Name] = []
    while not stream.at(Kind.EOF):
        tok = stream.next()
        if tok.kind is Kind.COMMA:
            continue
        if tok.kind is Kind.WORD and "=" in tok.value:  # pragma: no cover - lexer splits '='
            raise syntax_error("Unexpected option", tok.span)
        if stream.at(Kind.OP, "="):
            raise unsupported("spl.command_option", "Command options are not supported", tok.span)
        fields.append(_name_from(tok))
        if len(fields) > stream.limits.max_list_items:
            raise syntax_error("Too many fields", tok.span, "limits.too_many_items")
    if not fields and not allow_empty:
        raise syntax_error("Expected at least one field", stream.peek().span)
    return fields


def _parse_bin(stream: TokenStream, span: Span) -> BinCmd:
    """``bin <field> span=<n><unit>`` (no aligntime, bins, start/end, AS)."""
    field: Name | None = None
    seconds: int | None = None
    while not stream.at(Kind.EOF):
        tok = stream.next()
        if stream.at(Kind.OP, "="):
            stream.next()
            value = stream.next()
            if tok.value.lower() != "span":
                raise unsupported(
                    "spl.bin_option", "Only 'bin <field> span=<duration>' is supported", tok.span
                )
            m = _BIN_SPAN.match(value.value.lower()) if value.kind is Kind.WORD else None
            if not m:
                raise unsupported(
                    "spl.bin_span", "bin span must be a duration such as 10m, 1h or 1d", value.span
                )
            unit = _BIN_UNIT.get(m.group(2), m.group(2))
            seconds = int(m.group(1)) * DURATION_UNITS[unit]
            if seconds <= 0:
                raise syntax_error("bin span must be positive", value.span)
            continue
        if tok.is_(Kind.WORD, "as", ci=True):
            raise unsupported("spl.bin_alias", "'bin ... AS <name>' is not supported", tok.span)
        if field is not None:
            raise syntax_error(f"Unexpected {tok.describe()}", tok.span)
        field = _name_from(tok)
    if field is None:
        raise syntax_error("bin needs a field", span)
    if seconds is None:
        raise unsupported("spl.bin_span", "bin needs span=<duration>", span)
    return BinCmd(field, seconds, span)


def _parse_rename(stream: TokenStream, span: Span) -> RenameCmd:
    pairs: list[tuple[Name, Name]] = []
    while not stream.at(Kind.EOF):
        if stream.accept(Kind.COMMA):
            continue
        old = _name_from(stream.next())
        stream.expect(Kind.WORD, "as", ci=True, what="'AS'")
        new = _name_from(stream.next())
        pairs.append((old, new))
    if not pairs:
        raise syntax_error("Expected 'old AS new'", stream.peek().span)
    return RenameCmd(tuple(pairs), span)


def _parse_stats(stream: TokenStream, span: Span) -> StatsCmd:
    aggs: list[StatsAgg] = []
    by: list[Name] = []
    while not stream.at(Kind.EOF):
        if stream.accept(Kind.COMMA):
            continue
        tok = stream.next()
        if tok.is_(Kind.WORD, "by", ci=True):
            by = _field_list(stream, allow_empty=False)
            break
        if tok.kind is not Kind.WORD:
            raise syntax_error("Expected an aggregation function", tok.span)
        func = tok.value.lower()
        if stream.at(Kind.OP, "="):
            raise unsupported("spl.command_option", "stats options are not supported", tok.span)
        if func not in _STATS_FUNCS:
            label = func if _SAFE_NAME.match(func) else "this"
            raise unsupported(
                "spl.stats_function", f"stats function '{label}' is not supported", tok.span
            )
        field: Name | None = None
        end = tok.span
        if stream.accept(Kind.LPAREN):
            if not stream.at(Kind.RPAREN):
                arg = stream.next()
                if arg.kind is Kind.WORD and arg.value.lower().startswith("eval"):
                    raise unsupported(
                        "spl.stats_eval", "eval() inside stats is not supported", arg.span
                    )
                field = _name_from(arg)
            end = stream.expect(Kind.RPAREN).span
        if func != "count" and field is None:
            raise syntax_error(f"{func}() needs a field", tok.span)
        alias: Name | None = None
        if stream.at(Kind.WORD, "as", ci=True):
            stream.next()
            alias = _name_from(stream.next())
        aggs.append(StatsAgg(func, field, alias, join(tok.span, end)))
    if not aggs:
        raise syntax_error("stats needs at least one aggregation", span)
    return StatsCmd(tuple(aggs), tuple(by), span)


def _parse_sort(stream: TokenStream, span: Span) -> SortCmd:
    limit: int | None = None
    keys: list[tuple[Name, bool]] = []
    tok = stream.peek()
    if tok.kind is Kind.WORD and tok.value.isdigit():
        limit = int(tok.value)
        stream.next()
    pending_desc: bool | None = None
    while not stream.at(Kind.EOF):
        tok = stream.next()
        if tok.kind is Kind.COMMA:
            continue
        if tok.kind is not Kind.WORD and tok.kind is not Kind.STRING:
            raise syntax_error(f"Unexpected {tok.describe()}", tok.span)
        value = tok.value
        if tok.kind is Kind.WORD and value in ("-", "+"):
            pending_desc = value == "-"
            continue
        desc = bool(pending_desc)
        if tok.kind is Kind.WORD and value[:1] in "+-":
            desc = value[0] == "-"
            value = value[1:]
            tok = Token(Kind.WORD, value, Span(tok.span.start + 1, tok.span.end))
        if stream.at(Kind.LPAREN):
            raise unsupported(
                "spl.sort_function", "sort functions (num, str, ip) are not supported", tok.span
            )
        if tok.is_(Kind.WORD, "d", ci=True) or tok.is_(Kind.WORD, "desc", ci=True):
            raise unsupported(
                "spl.sort_option", "Trailing sort options are not supported", tok.span
            )
        keys.append((_name_from(tok), desc))
        pending_desc = None
    if not keys:
        raise syntax_error("sort needs at least one field", span)
    return SortCmd(limit, tuple(keys), span)


def _parse_eval(body: str, base: int, limits: Limits, span: Span) -> EvalCmd:
    stream = TokenStream(_lex(body, base, "expr", limits), limits)
    assignments: list[tuple[Name, Expr]] = []
    while True:
        target = stream.expect(Kind.IDENT, what="a field name")
        stream.expect(Kind.OP, "=", what="'='")
        expr = _ExprParser(stream).parse_expr()
        assignments.append((Name(target.value, target.span), expr))
        if not stream.accept(Kind.COMMA):
            break
    _expect_end(stream)
    return EvalCmd(tuple(assignments), span)


def _parse_search(
    body: str, base: int, limits: Limits, *, implicit: bool, span: Span | None = None
) -> SearchCmd:
    stream = TokenStream(_lex(body, base, "search", limits), limits)
    span = span or _segment_span(body, base)
    if stream.at(Kind.EOF):
        if implicit:
            raise syntax_error("Query is empty", span, "syntax.empty")
        return SearchCmd(None, span)
    expr = _SearchParser(stream).parse()
    _expect_end(stream)
    return SearchCmd(expr, span)


class _SearchParser:
    """search grammar: and := or ([AND] or)* ; or := not (OR not)* ; not := NOT not | primary."""

    def __init__(self, stream: TokenStream) -> None:
        self.s = stream

    def parse(self) -> Expr:
        return self._and()

    def _starts_term(self) -> bool:
        tok = self.s.peek()
        if tok.kind in (Kind.WORD, Kind.STRING):
            return not tok.is_(Kind.WORD, "OR")
        return tok.kind is Kind.LPAREN

    def _and(self) -> Expr:
        left = self._or()
        while True:
            if self.s.at(Kind.WORD, "AND"):
                self.s.next()
            elif not self._starts_term():
                return left
            right = self._or()
            left = Binary("and", left, right, join(left.span, right.span))

    def _or(self) -> Expr:
        left = self._not()
        while self.s.at(Kind.WORD, "OR"):
            self.s.next()
            right = self._not()
            left = Binary("or", left, right, join(left.span, right.span))
        return left

    def _not(self) -> Expr:
        tok = self.s.peek()
        if tok.is_(Kind.WORD, "NOT"):
            self.s.next()
            self.s.enter()
            operand = self._not()
            self.s.leave()
            return Unary("not", operand, join(tok.span, operand.span))
        return self._primary()

    def _primary(self) -> Expr:
        tok = self.s.peek()
        if tok.kind is Kind.LPAREN:
            self.s.next()
            self.s.enter()
            inner = self._and()
            self.s.leave()
            close = self.s.expect(Kind.RPAREN)
            return _with_span(inner, join(tok.span, close.span))
        if tok.kind not in (Kind.WORD, Kind.STRING):
            raise syntax_error(f"Unexpected {tok.describe()}", tok.span)
        self.s.next()
        op = self.s.peek()
        if op.kind is Kind.OP:
            if op.value == "==":
                raise syntax_error("Use '=' in search, '==' only in where/eval", op.span)
            self.s.next()
            value = self.s.next()
            if value.kind not in (Kind.WORD, Kind.STRING):
                raise syntax_error(f"Expected a value, found {value.describe()}", value.span)
            name = _name_from(tok)
            return Binary(op.value, name, _search_value(value), join(tok.span, value.span))
        if self.s.at(Kind.WORD, "IN") and self.s.peek(1).kind is Kind.LPAREN:
            self.s.next()
            self.s.next()
            values: list[Expr] = []
            while not self.s.at(Kind.RPAREN):
                if self.s.accept(Kind.COMMA):
                    continue
                v = self.s.next()
                if v.kind not in (Kind.WORD, Kind.STRING):
                    raise syntax_error(f"Expected a value, found {v.describe()}", v.span)
                values.append(_search_value(v))
                if len(values) > self.s.limits.max_list_items:
                    raise syntax_error("IN list is too long", v.span, "limits.too_many_items")
            close = self.s.expect(Kind.RPAREN)
            if not values:
                raise syntax_error("IN list is empty", close.span)
            return InList("in", _name_from(tok), tuple(values), join(tok.span, close.span))
        # bare term (free text)
        return _search_value(tok)


def _search_value(tok: Token) -> Str:
    quoted = tok.kind is Kind.STRING
    return Str(tok.value, tok.span, quoted=quoted, wildcard=True)


def _with_span(expr: Expr, span: Span) -> Expr:
    if isinstance(expr, Binary):
        return Binary(expr.op, expr.left, expr.right, span)
    if isinstance(expr, Unary):
        return Unary(expr.op, expr.operand, span)
    return expr


class _ExprParser:
    """where/eval grammar with conventional precedence."""

    def __init__(self, stream: TokenStream) -> None:
        self.s = stream

    def parse_expr(self) -> Expr:
        self.s.enter()
        try:
            return self._or()
        finally:
            self.s.leave()

    def _or(self) -> Expr:
        left = self._and()
        while self.s.at(Kind.IDENT, "OR"):
            self.s.next()
            right = self._and()
            left = Binary("or", left, right, join(left.span, right.span))
        if self.s.at(Kind.IDENT, "XOR"):
            raise unsupported("spl.xor", "XOR is not supported", self.s.peek().span)
        return left

    def _and(self) -> Expr:
        left = self._not()
        while self.s.at(Kind.IDENT, "AND"):
            self.s.next()
            right = self._not()
            left = Binary("and", left, right, join(left.span, right.span))
        return left

    def _not(self) -> Expr:
        tok = self.s.peek()
        if tok.is_(Kind.IDENT, "NOT"):
            self.s.next()
            self.s.enter()
            operand = self._not()
            self.s.leave()
            return Unary("not", operand, join(tok.span, operand.span))
        return self._cmp()

    def _cmp(self) -> Expr:
        left = self._add()
        tok = self.s.peek()
        if tok.kind is Kind.OP and tok.value in ("==", "=", "!=", "<", "<=", ">", ">="):
            self.s.next()
            right = self._add()
            op = "==" if tok.value == "=" else tok.value
            return Binary(op, left, right, join(left.span, right.span))
        if tok.is_(Kind.IDENT, "LIKE", ci=True):
            raise unsupported(
                "spl.like", "LIKE is not supported; use match() or a search", tok.span
            )
        if tok.is_(Kind.IDENT, "IN", ci=True) and self.s.peek(1).kind is Kind.LPAREN:
            self.s.next()
            self.s.next()
            values = self._args()
            close = self.s.expect(Kind.RPAREN)
            return InList("in", left, tuple(values), join(left.span, close.span))
        return left

    def _add(self) -> Expr:
        left = self._mul()
        while self.s.peek().kind is Kind.OP and self.s.peek().value in ("+", "-", "."):
            op = self.s.next().value
            right = self._mul()
            left = Binary(op, left, right, join(left.span, right.span))
        return left

    def _mul(self) -> Expr:
        left = self._unary()
        while self.s.peek().kind is Kind.OP and self.s.peek().value in ("*", "/", "%"):
            op = self.s.next().value
            right = self._unary()
            left = Binary(op, left, right, join(left.span, right.span))
        return left

    def _unary(self) -> Expr:
        tok = self.s.peek()
        if tok.is_(Kind.OP, "-"):
            self.s.next()
            operand = self._unary()
            if isinstance(operand, Num):
                return Num(-operand.value, "-" + operand.raw, join(tok.span, operand.span))
            return Unary("-", operand, join(tok.span, operand.span))
        return self._primary()

    def _args(self) -> list[Expr]:
        args: list[Expr] = []
        if self.s.at(Kind.RPAREN):
            return args
        while True:
            args.append(self.parse_expr())
            if len(args) > self.s.limits.max_list_items:
                raise syntax_error(
                    "Too many arguments", self.s.peek().span, "limits.too_many_items"
                )
            if not self.s.accept(Kind.COMMA):
                return args

    def _primary(self) -> Expr:
        tok = self.s.next()
        if tok.kind is Kind.NUMBER:
            value: int | float = float(tok.value) if "." in tok.value else int(tok.value)
            return Num(value, tok.value, tok.span)
        if tok.kind is Kind.STRING:
            return Str(tok.value, tok.span)
        if tok.kind is Kind.LPAREN:
            self.s.enter()
            inner = self._or()
            self.s.leave()
            close = self.s.expect(Kind.RPAREN)
            return _with_span(inner, join(tok.span, close.span))
        if tok.kind is Kind.IDENT:
            if tok.quote is None and self.s.at(Kind.LPAREN):
                self.s.next()
                args = self._args()
                close = self.s.expect(Kind.RPAREN)
                return Call(tok.value.lower(), tuple(args), join(tok.span, close.span))
            return Name(tok.value, tok.span)
        raise syntax_error(f"Unexpected {tok.describe()}", tok.span)


def _parse_rex(stream: TokenStream, span: Span) -> RexCmd:
    field: Name | None = None
    pattern: str | None = None
    while not stream.at(Kind.EOF):
        tok = stream.next()
        if stream.at(Kind.OP, "="):
            stream.next()
            value = stream.next()
            key = tok.value.lower()
            if key == "field":
                field = _name_from(value)
                continue
            if key == "max_match" and value.value == "1":
                continue
            raise unsupported(
                "spl.rex_option",
                "Only 'rex [field=<field>] \"<regex>\"' is supported "
                "(no mode=sed, offset_field, max_match)",
                tok.span,
            )
        if tok.kind is not Kind.STRING or pattern is not None:
            raise syntax_error("rex needs one quoted regular expression", tok.span)
        pattern = tok.value
    if pattern is None:
        raise syntax_error("rex needs a quoted regular expression", span)
    return RexCmd(field, pattern, span)


def _parse_top(stream: TokenStream, span: Span) -> TopCmd:
    limit = 10
    fields: list[Name] = []
    while not stream.at(Kind.EOF):
        tok = stream.next()
        if tok.kind is Kind.COMMA:
            continue
        if stream.at(Kind.OP, "="):
            stream.next()
            value = stream.next()
            if tok.value.lower() == "limit" and value.value.isdigit():
                limit = int(value.value)
                continue
            raise unsupported(
                "spl.top_option", "Only the 'limit=' option of top is supported", tok.span
            )
        if tok.is_(Kind.WORD, "by", ci=True):
            raise unsupported(
                "spl.top_by", "'top ... by' (top values per group) is not supported", tok.span
            )
        fields.append(_name_from(tok))
    if not fields:
        raise syntax_error("top needs at least one field", span)
    if limit == 0:
        raise unsupported("spl.top_option", "'top limit=0' (all values) is not supported", span)
    return TopCmd(limit, tuple(fields), span)


def _parse_timechart(stream: TokenStream, span: Span) -> TimechartCmd:
    seconds: int | None = None
    while stream.peek().kind is Kind.WORD and stream.peek(1).is_(Kind.OP, "="):
        tok = stream.next()
        stream.next()
        value = stream.next()
        if tok.value.lower() != "span":
            raise unsupported(
                "spl.timechart_option",
                "Only the 'span=' option of timechart is supported",
                tok.span,
            )
        m = _BIN_SPAN.match(value.value.lower()) if value.kind is Kind.WORD else None
        if not m:
            raise unsupported(
                "spl.bin_span", "span must be a duration such as 10m, 1h or 1d", value.span
            )
        seconds = int(m.group(1)) * DURATION_UNITS[_BIN_UNIT.get(m.group(2), m.group(2))]
    if seconds is None or seconds <= 0:
        raise unsupported(
            "spl.timechart_span",
            "timechart needs an explicit span=<duration> (the "
            "default depends on the search time range)",
            span,
        )
    stats = _parse_stats(stream, span)
    if len(stats.by) > 1:
        raise unsupported("spl.timechart_by", "timechart splits by at most one field", span)
    return TimechartCmd(seconds, stats, span)
