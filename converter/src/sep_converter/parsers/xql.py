"""Cortex XSIAM XQL parser (detection subset).

Supported stages: ``config timeframe|case_sensitive``, ``dataset``/``preset``,
``filter``, ``fields``, ``alter``, ``comp``, ``sort``, ``limit``, ``dedup``.
``join``, ``union``, ``windowcomp``, ``arrayexpand``, ``transaction``,
... raise ``unsupported.xql.*``.

XQL quirks honoured here:
- ``"double quoted"`` strings do not process escape sequences; ``\"\"\"triple\"\"\"``
  strings do. In both, ``*`` is a wildcard for ``=``, ``!=`` and ``in``.
- A bare upper-case identifier (``PROCESS``) or ``ENUM.X`` on the right-hand
  side of a comparison is an enum constant, not a field.
- Stage names and keywords are case-insensitive.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from sep_converter.core.diagnostics import Span, syntax_error, unsupported
from sep_converter.core.limits import DEFAULT_LIMITS, Limits
from sep_converter.core.syntax import (
    DURATION_UNITS,
    Binary,
    Bool,
    Call,
    Expr,
    InList,
    Name,
    Null,
    Num,
    Str,
    Unary,
    join,
)
from sep_converter.core.tokens import Kind, Token, TokenStream, check_query_size

# ------------------------------------------------------------------ AST


@dataclass(frozen=True, slots=True)
class Config:
    timeframe_seconds: int | None
    case_sensitive: bool | None
    span: Span


@dataclass(frozen=True, slots=True)
class SourceStage:
    kind: str  # "dataset" | "preset"
    name: Name
    span: Span


@dataclass(frozen=True, slots=True)
class FilterStage:
    expr: Expr
    span: Span


@dataclass(frozen=True, slots=True)
class FieldsStage:
    exclude: bool
    items: tuple[tuple[Name, Name | None], ...]  # (field, alias)
    span: Span


@dataclass(frozen=True, slots=True)
class AlterStage:
    assignments: tuple[tuple[Name, Expr], ...]
    span: Span


@dataclass(frozen=True, slots=True)
class CompStage:
    aggs: tuple[tuple[Call, Name | None], ...]
    by: tuple[Name, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class SortStage:
    keys: tuple[tuple[Name, bool], ...]  # (field, descending)
    span: Span


@dataclass(frozen=True, slots=True)
class LimitStage:
    count: int
    span: Span


@dataclass(frozen=True, slots=True)
class DedupStage:
    fields: tuple[Name, ...]
    order: tuple[Name, bool] | None  # (field, descending)
    span: Span


@dataclass(frozen=True, slots=True)
class BinStage:
    field: Name
    seconds: int
    span: Span


Stage = (
    FilterStage
    | FieldsStage
    | AlterStage
    | CompStage
    | SortStage
    | LimitStage
    | DedupStage
    | BinStage
)


@dataclass(frozen=True, slots=True)
class XqlQuery:
    config: Config
    source: SourceStage
    stages: tuple[Stage, ...]


# ------------------------------------------------------------------ lexer

_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*")
_NUMBER = re.compile(r"\d+(?:\.\d+)?")
_DURATION = re.compile(r"(\d+)(mo|[smhdwy])(?![A-Za-z0-9_])", re.IGNORECASE)
_OPS = ("~=", "!=", "<=", ">=", "=", "<", ">", "+", "-", "*", "/")
_WS = " \t\r\n"


def _lex(text: str, limits: Limits) -> list[Token]:
    tokens: list[Token] = []
    i, n = 0, len(text)
    while i < n:
        ch = text[i]
        spaced = i == 0 or text[i - 1] in _WS
        if ch in _WS:
            i += 1
            continue
        if text.startswith("//", i):
            end = text.find("\n", i)
            i = n if end < 0 else end
            continue
        start = i
        if text.startswith('"""', i):
            end = text.find('"""', i + 3)
            if end < 0:
                raise syntax_error("Unterminated string literal", Span(i, n))
            value = _process_escapes(text[i + 3 : end], i + 3)
            i = end + 3
            tokens.append(Token(Kind.STRING, value, Span(start, i), '"""', spaced))
        elif ch == '"':
            end = text.find('"', i + 1)
            if end < 0:
                raise syntax_error("Unterminated string literal", Span(i, n))
            value = text[i + 1 : end]
            i = end + 1
            tokens.append(Token(Kind.STRING, value, Span(start, i), '"', spaced))
        elif ch in "|(),":
            kind = {"|": Kind.PIPE, "(": Kind.LPAREN, ")": Kind.RPAREN, ",": Kind.COMMA}[ch]
            tokens.append(Token(kind, ch, Span(i, i + 1), spaced=spaced))
            i += 1
        elif m := _DURATION.match(text, i):
            i = m.end()
            tokens.append(Token(Kind.DURATION, m.group(), Span(start, i), spaced=spaced))
        elif m := _NUMBER.match(text, i):
            i = m.end()
            tokens.append(Token(Kind.NUMBER, m.group(), Span(start, i), spaced=spaced))
        elif m := _IDENT.match(text, i):
            i = m.end()
            tokens.append(Token(Kind.IDENT, m.group(), Span(start, i), spaced=spaced))
        elif ch == "`":
            raise unsupported("xql.backtick", "Back-quoted names are not supported", Span(i, i + 1))
        else:
            op = next((o for o in _OPS if text.startswith(o, i)), None)
            if op is None:
                raise syntax_error("Unexpected character", Span(i, i + 1))
            tokens.append(Token(Kind.OP, op, Span(i, i + len(op)), spaced=spaced))
            i += len(op)
        if (
            tokens
            and tokens[-1].kind is Kind.STRING
            and len(tokens[-1].value) > limits.max_string_chars
        ):
            raise syntax_error(
                "String literal is too long", tokens[-1].span, "limits.string_too_long"
            )
        if len(tokens) > limits.max_tokens:
            raise syntax_error("Query has too many tokens", None, "limits.too_many_tokens")
    tokens.append(Token(Kind.EOF, "", Span(n, n)))
    return tokens


def _process_escapes(raw: str, base: int) -> str:
    out: list[str] = []
    i = 0
    mapping = {"n": "\n", "t": "\t", "r": "\r", "\\": "\\", '"': '"'}
    while i < len(raw):
        ch = raw[i]
        if ch == "\\" and i + 1 < len(raw):
            nxt = raw[i + 1]
            if nxt not in mapping:
                raise unsupported(
                    "xql.escape", "Unsupported escape sequence", Span(base + i, base + i + 2)
                )
            out.append(mapping[nxt])
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


# ------------------------------------------------------------------ parser

_UNSUPPORTED_STAGES = {
    "join",
    "union",
    "windowcomp",
    "arrayexpand",
    "transaction",
    "iploc",
    "top",
    "view",
    "call",
    "target",
    "tag",
    "replacenull",
    "getrole",
    "cold_dataset",
    "rename",
}
_SAFE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
_ENUM_CONST = re.compile(r"^(?:ENUM\.[A-Z0-9_]+|[A-Z][A-Z0-9_]*)$")
_DURATION_UNIT = {"s": "s", "m": "m", "h": "h", "d": "d", "w": "w"}


def parse(text: str, limits: Limits = DEFAULT_LIMITS) -> XqlQuery:
    check_query_size(text, limits)
    s = TokenStream(_lex(text, limits), limits)
    if s.at(Kind.EOF):
        raise syntax_error("Query is empty", s.peek().span, "syntax.empty")
    s.accept(Kind.PIPE)
    timeframe: int | None = None
    case_sensitive: bool | None = None
    config_start = s.peek().span
    while s.at(Kind.IDENT, "config", ci=True):
        s.next()
        key = s.expect(Kind.IDENT, what="a config setting")
        if key.is_(Kind.IDENT, "timeframe", ci=True):
            if s.at(Kind.IDENT, "between", ci=True):
                raise unsupported(
                    "xql.timeframe_between", "'timeframe between' is not supported", s.peek().span
                )
            s.expect(Kind.OP, "=")
            tok = s.expect(Kind.DURATION, what="a duration such as 24h")
            timeframe = _duration_seconds(tok)
        elif key.is_(Kind.IDENT, "case_sensitive", ci=True):
            s.expect(Kind.OP, "=")
            tok = s.expect(Kind.IDENT, what="true or false")
            if tok.value.lower() not in ("true", "false"):
                raise syntax_error("Expected true or false", tok.span)
            case_sensitive = tok.value.lower() == "true"
        else:
            raise unsupported(
                "xql.config",
                "Only 'config timeframe' and 'config case_sensitive' are supported",
                key.span,
            )
        s.expect(Kind.PIPE, what="'|' after config")
    config = Config(timeframe, case_sensitive, join(config_start, s.peek().span))

    src_tok = s.expect(Kind.IDENT, what="'dataset' or 'preset'")
    kind = src_tok.value.lower()
    if kind == "cold_dataset":
        raise unsupported("xql.cold_dataset", "cold_dataset is not supported", src_tok.span)
    if kind not in ("dataset", "preset"):
        raise syntax_error("Expected 'dataset =' or 'preset ='", src_tok.span)
    if s.at(Kind.IDENT, "in", ci=True):
        raise unsupported("xql.multi_dataset", "'dataset in (...)' is not supported", s.peek().span)
    s.expect(Kind.OP, "=")
    name_tok = s.expect(Kind.IDENT, what="a dataset name")
    source = SourceStage(
        kind, Name(name_tok.value, name_tok.span), join(src_tok.span, name_tok.span)
    )

    stages: list[Stage] = []
    while s.accept(Kind.PIPE):
        stages.append(_stage(s))
        if len(stages) > limits.max_stages:
            raise syntax_error("Query has too many stages", None, "limits.too_many_stages")
    tok = s.peek()
    if tok.kind is not Kind.EOF:
        raise syntax_error(f"Unexpected {tok.describe()}", tok.span)
    return XqlQuery(config, source, tuple(stages))


def _duration_seconds(tok: Token) -> int:
    m = _DURATION.fullmatch(tok.value)
    assert m
    unit = m.group(2).lower()
    if unit in ("mo", "y"):
        raise unsupported(
            "xql.timeframe_unit",
            "Month/year timeframes are not supported (variable length)",
            tok.span,
        )
    seconds = int(m.group(1)) * DURATION_UNITS[_DURATION_UNIT[unit]]
    if seconds <= 0:
        raise syntax_error("Timeframe must be positive", tok.span)
    return seconds


def _stage(s: TokenStream) -> Stage:
    tok = s.expect(Kind.IDENT, what="a stage")
    name = tok.value.lower()
    if name == "filter":
        expr = _ExprParser(s).parse_expr()
        return FilterStage(expr, join(tok.span, expr.span))
    if name == "fields":
        exclude = bool(s.accept(Kind.OP, "-"))
        items: list[tuple[Name, Name | None]] = []
        while True:
            f = _name(s)
            if s.at(Kind.OP, "*"):
                raise unsupported(
                    "xql.field_wildcard", "Wildcard field names are not supported", f.span
                )
            alias: Name | None = None
            if s.accept(Kind.IDENT, "as", ci=True):
                if exclude:
                    raise syntax_error("Excluded fields cannot have an alias", f.span)
                alias = _name(s)
            items.append((f, alias))
            if not s.accept(Kind.COMMA):
                break
            if exclude and s.at(Kind.OP, "-"):
                s.next()
        return FieldsStage(exclude, tuple(items), join(tok.span, items[-1][0].span))
    if name == "alter":
        assignments: list[tuple[Name, Expr]] = []
        while True:
            target = _name(s)
            s.expect(Kind.OP, "=")
            assignments.append((target, _ExprParser(s).parse_expr()))
            if not s.accept(Kind.COMMA):
                break
        return AlterStage(tuple(assignments), join(tok.span, assignments[-1][1].span))
    if name == "comp":
        aggs: list[tuple[Call, Name | None]] = []
        while True:
            func = s.expect(Kind.IDENT, what="an aggregation function")
            s.expect(Kind.LPAREN)
            args: list[Expr] = []
            if not s.at(Kind.RPAREN):
                args.append(_ExprParser(s).parse_expr())
                while s.accept(Kind.COMMA):
                    args.append(_ExprParser(s).parse_expr())
            close = s.expect(Kind.RPAREN)
            alias = _name(s) if s.accept(Kind.IDENT, "as", ci=True) else None
            aggs.append((Call(func.value.lower(), tuple(args), join(func.span, close.span)), alias))
            if not s.accept(Kind.COMMA):
                break
        by: list[Name] = []
        if s.accept(Kind.IDENT, "by", ci=True):
            by.append(_name(s))
            while s.accept(Kind.COMMA):
                by.append(_name(s))
        if s.at(Kind.IDENT, "addrawdata", ci=True):
            raise unsupported("xql.addrawdata", "addrawdata is not supported", s.peek().span)
        return CompStage(tuple(aggs), tuple(by), join(tok.span, s.peek().span))
    if name == "sort":
        keys: list[tuple[Name, bool]] = []
        while True:
            desc = False
            if s.at(Kind.IDENT, "asc", ci=True) or s.at(Kind.IDENT, "desc", ci=True):
                desc = s.next().value.lower() == "desc"
            keys.append((_name(s), desc))
            if not s.accept(Kind.COMMA):
                break
        return SortStage(tuple(keys), join(tok.span, keys[-1][0].span))
    if name == "limit":
        num = s.expect(Kind.NUMBER, what="a row count")
        if not num.value.isdigit():
            raise syntax_error("Expected a whole number", num.span)
        return LimitStage(int(num.value), join(tok.span, num.span))
    if name == "dedup":
        fields = [_name(s)]
        while s.accept(Kind.COMMA):
            fields.append(_name(s))
        order: tuple[Name, bool] | None = None
        if s.accept(Kind.IDENT, "by", ci=True):
            direction = s.expect(Kind.IDENT, what="asc or desc")
            if direction.value.lower() not in ("asc", "desc"):
                raise syntax_error("Expected asc or desc", direction.span)
            order = (_name(s), direction.value.lower() == "desc")
        return DedupStage(tuple(fields), order, join(tok.span, s.peek().span))
    if name == "bin":
        field = _name(s)
        option = s.expect(Kind.IDENT, what="span")
        if not option.is_(Kind.IDENT, "span", ci=True):
            raise unsupported(
                "xql.bin_option", "Only 'bin <field> span = <duration>' is supported", option.span
            )
        s.expect(Kind.OP, "=")
        duration = s.expect(Kind.DURATION, what="a duration such as 10m")
        if s.at(Kind.IDENT):
            raise unsupported(
                "xql.bin_option", "bin options other than span are not supported", s.peek().span
            )
        return BinStage(field, _duration_seconds(duration), join(tok.span, duration.span))
    label = name if _SAFE.match(name) else "this"
    if name in _UNSUPPORTED_STAGES:
        raise unsupported("xql.stage", f"The XQL '{label}' stage is not supported", tok.span)
    raise unsupported("xql.stage", f"Unknown or unsupported XQL stage '{label}'", tok.span)


def _name(s: TokenStream) -> Name:
    tok = s.expect(Kind.IDENT, what="a field name")
    return Name(tok.value, tok.span)


class _ExprParser:
    """or := and ('or' and)* ; and := not ('and' not)* ; not := 'not' not | cmp."""

    def __init__(self, s: TokenStream) -> None:
        self.s = s

    def parse_expr(self) -> Expr:
        self.s.enter()
        try:
            return self._or()
        finally:
            self.s.leave()

    def _or(self) -> Expr:
        left = self._and()
        while self.s.at(Kind.IDENT, "or", ci=True):
            self.s.next()
            right = self._and()
            left = Binary("or", left, right, join(left.span, right.span))
        return left

    def _and(self) -> Expr:
        left = self._not()
        while self.s.at(Kind.IDENT, "and", ci=True):
            self.s.next()
            right = self._not()
            left = Binary("and", left, right, join(left.span, right.span))
        return left

    def _not(self) -> Expr:
        tok = self.s.peek()
        if tok.is_(Kind.IDENT, "not", ci=True):
            self.s.next()
            self.s.enter()
            operand = self._not()
            self.s.leave()
            return Unary("not", operand, join(tok.span, operand.span))
        return self._cmp()

    def _cmp(self) -> Expr:
        left = self._add()
        tok = self.s.peek()
        if tok.kind is Kind.OP and tok.value in ("=", "!=", "<", "<=", ">", ">=", "~="):
            self.s.next()
            right = self._rhs()
            return Binary(tok.value, left, right, join(left.span, right.span))
        negated = False
        if tok.is_(Kind.IDENT, "not", ci=True) and (
            self.s.peek(1).is_(Kind.IDENT, "in", ci=True)
            or self.s.peek(1).is_(Kind.IDENT, "contains", ci=True)
        ):
            self.s.next()
            negated = True
            tok = self.s.peek()
        if tok.is_(Kind.IDENT, "contains", ci=True):
            self.s.next()
            right = self._rhs()
            return Binary(
                "not contains" if negated else "contains", left, right, join(left.span, right.span)
            )
        if tok.is_(Kind.IDENT, "in", ci=True):
            self.s.next()
            self.s.expect(Kind.LPAREN)
            values: list[Expr] = []
            while not self.s.at(Kind.RPAREN):
                values.append(self._rhs())
                if len(values) > self.s.limits.max_list_items:
                    raise syntax_error(
                        "List is too long", self.s.peek().span, "limits.too_many_items"
                    )
                if not self.s.accept(Kind.COMMA):
                    break
            close = self.s.expect(Kind.RPAREN)
            if not values:
                raise syntax_error("List is empty", close.span)
            return InList(
                "not in" if negated else "in", left, tuple(values), join(left.span, close.span)
            )
        if tok.is_(Kind.IDENT, "incidr6", ci=True):
            raise unsupported(
                "xql.incidr6", "IPv6 CIDR matching (incidr6) is not converted", tok.span
            )
        if tok.is_(Kind.IDENT, "incidr", ci=True):
            self.s.next()
            right = self._rhs()
            call = Call("incidr", (left, right), join(left.span, right.span))
            return Unary("not", call, call.span) if negated else call
        return left

    def _rhs(self) -> Expr:
        tok = self.s.peek()
        if (
            tok.kind is Kind.IDENT
            and _ENUM_CONST.match(tok.value)
            and not self.s.peek(1).is_(Kind.LPAREN)
        ):
            self.s.next()
            value = tok.value[5:] if tok.value.startswith("ENUM.") else tok.value
            return Str(value, tok.span, quoted=False)
        return self._add()

    def _add(self) -> Expr:
        left = self._mul()
        while self.s.peek().kind is Kind.OP and self.s.peek().value in ("+", "-"):
            op = self.s.next().value
            right = self._mul()
            left = Binary(op, left, right, join(left.span, right.span))
        return left

    def _mul(self) -> Expr:
        left = self._unary()
        while self.s.peek().kind is Kind.OP and self.s.peek().value in ("*", "/"):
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

    def _primary(self) -> Expr:
        tok = self.s.next()
        if tok.kind is Kind.NUMBER:
            value: int | float = float(tok.value) if "." in tok.value else int(tok.value)
            return Num(value, tok.value, tok.span)
        if tok.kind is Kind.STRING:
            return Str(tok.value, tok.span, wildcard=True)
        if tok.kind is Kind.LPAREN:
            self.s.enter()
            inner = self._or()
            self.s.leave()
            self.s.expect(Kind.RPAREN)
            return inner
        if tok.kind is Kind.IDENT:
            low = tok.value.lower()
            if low in ("true", "false"):
                return Bool(low == "true", tok.span)
            if low == "null":
                return Null(tok.span)
            if self.s.at(Kind.LPAREN):
                self.s.next()
                args: list[Expr] = []
                if not self.s.at(Kind.RPAREN):
                    while True:
                        args.append(self.parse_expr())
                        if not self.s.accept(Kind.COMMA):
                            break
                close = self.s.expect(Kind.RPAREN)
                return Call(low, tuple(args), join(tok.span, close.span))
            return Name(tok.value, tok.span)
        if tok.kind is Kind.DURATION:
            raise unsupported(
                "xql.duration", "Durations are only supported in config timeframe", tok.span
            )
        raise syntax_error(f"Unexpected {tok.describe()}", tok.span)
