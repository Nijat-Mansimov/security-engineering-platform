"""Microsoft KQL parser (detection subset, Sentinel / Defender XDR tables).

Supported: scalar/list ``let`` statements, ``Table | where | project |
project-away | project-rename | extend | summarize | sort by/order by |
take/limit | top | distinct``. ``union``, ``join``, ``parse``, ``mv-expand``, ... raise
``unsupported.kql.*``. KQL keywords and operators are case-sensitive.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import cast

from sep_converter.core.diagnostics import Span, syntax_error, unsupported
from sep_converter.core.limits import DEFAULT_LIMITS, Limits
from sep_converter.core.syntax import (
    DURATION_UNITS,
    Binary,
    Bool,
    Call,
    Duration,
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
class Where:
    expr: Expr
    span: Span


@dataclass(frozen=True, slots=True)
class ProjectOp:
    items: tuple[
        tuple[Name, Expr | None], ...
    ]  # (output name, expression or None for plain column)
    span: Span


@dataclass(frozen=True, slots=True)
class ProjectAway:
    fields: tuple[Name, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class ProjectRename:
    pairs: tuple[tuple[Name, Name], ...]  # (new, old)
    span: Span


@dataclass(frozen=True, slots=True)
class Extend:
    assignments: tuple[tuple[Name, Expr], ...]
    span: Span


@dataclass(frozen=True, slots=True)
class Summarize:
    aggs: tuple[tuple[Name | None, Call], ...]
    #: Group-by keys: columns or ``bin(Column, timespan)``.
    by: tuple[Name | Call, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class SortOp:
    keys: tuple[tuple[Name, bool], ...]  # (column, descending)
    span: Span


@dataclass(frozen=True, slots=True)
class Take:
    count: int
    span: Span


@dataclass(frozen=True, slots=True)
class Top:
    count: int
    key: Name
    descending: bool
    span: Span


@dataclass(frozen=True, slots=True)
class Distinct:
    fields: tuple[Name, ...]
    span: Span


Operator = (
    Where
    | ProjectOp
    | ProjectAway
    | ProjectRename
    | Extend
    | Summarize
    | SortOp
    | Take
    | Top
    | Distinct
)


@dataclass(frozen=True, slots=True)
class DynArray:
    """``dynamic([...])`` list of literals (only valid in in()/has_any() lists and let)."""

    values: tuple[Expr, ...]
    span: Span


@dataclass(frozen=True, slots=True)
class KqlQuery:
    table: Name
    operators: tuple[Operator, ...]


# ------------------------------------------------------------------ lexer

_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_NUMBER = re.compile(r"\d+(?:\.\d+)?(?:[eE][+-]?\d+)?")
_TIMESPAN = re.compile(r"(\d+)(ms|d|h|m|s)\b")
_OPS = ("==", "!=", "=~", "!~", "<=", ">=", "<", ">", "=", "+", "-", "*", "/", "%", ";")
# Negated word operators are lexed as one token ('!contains').
_NEG_WORD = re.compile(
    r"!(contains_cs|contains|startswith_cs|startswith|endswith_cs|endswith|has_cs|has|in~|in)(?![A-Za-z0-9_~])"
)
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
        if ch in "\"'" or (ch == "@" and i + 1 < n and text[i + 1] in "\"'"):
            value, i, quote = _read_string(text, i)
            if len(value) > limits.max_string_chars:
                raise syntax_error(
                    "String literal is too long", Span(start, i), "limits.string_too_long"
                )
            tokens.append(Token(Kind.STRING, value, Span(start, i), quote, spaced))
        elif ch in "|(),":
            kind = {"|": Kind.PIPE, "(": Kind.LPAREN, ")": Kind.RPAREN, ",": Kind.COMMA}[ch]
            tokens.append(Token(kind, ch, Span(i, i + 1), spaced=spaced))
            i += 1
        elif ch == "[":
            # ['column name'] / ["column name"] — or the start of a list / index.
            quoted_column = False
            if i + 1 < n and text[i + 1] in "\"'":
                value, j, _ = _read_string(text, i + 1)
                index_access = (
                    not spaced
                    and bool(tokens)
                    and (
                        tokens[-1].kind in (Kind.IDENT, Kind.RPAREN) or tokens[-1].is_(Kind.OP, "]")
                    )
                )
                if j < n and text[j] == "]" and not index_access:
                    i = j + 1
                    tokens.append(Token(Kind.IDENT, value, Span(start, i), "[", spaced))
                    quoted_column = True
            if not quoted_column:
                tokens.append(Token(Kind.OP, "[", Span(i, i + 1), spaced=spaced))
                i += 1
        elif ch == "]":
            tokens.append(Token(Kind.OP, "]", Span(i, i + 1), spaced=spaced))
            i += 1
        elif m := _TIMESPAN.match(text, i):
            i = m.end()
            seconds = int(m.group(1)) * (DURATION_UNITS[m.group(2)] if m.group(2) != "ms" else 0)
            if m.group(2) == "ms":
                raise unsupported(
                    "kql.timespan_ms", "Millisecond timespans are not supported", Span(start, i)
                )
            tokens.append(Token(Kind.DURATION, str(seconds), Span(start, i), spaced=spaced))
        elif m := _NUMBER.match(text, i):
            i = m.end()
            tokens.append(Token(Kind.NUMBER, m.group(), Span(start, i), spaced=spaced))
        elif m := _IDENT.match(text, i):
            i = m.end()
            word = m.group()
            # Operator names with a dash: project-away, project-rename, ...
            while (
                i < n
                and text[i] == "-"
                and (m2 := _IDENT.match(text, i + 1))
                and word in ("project", "mv", "make", "parse", "top")
            ):
                word = f"{word}-{m2.group()}"
                i = m2.end()
            if word in ("in", "has_any", "has_all") and i < n and text[i] == "~":
                word += "~"
                i += 1
            tokens.append(Token(Kind.IDENT, word, Span(start, i), spaced=spaced))
        elif ch == ".":
            tokens.append(Token(Kind.OP, ".", Span(i, i + 1), spaced=spaced))
            i += 1
        elif ch == "!" and (m := _NEG_WORD.match(text, i)):
            i = m.end()
            tokens.append(Token(Kind.OP, m.group(), Span(start, i), spaced=spaced))
        else:
            op = next((o for o in _OPS if text.startswith(o, i)), None)
            if op is None:
                raise syntax_error("Unexpected character", Span(i, i + 1))
            tokens.append(Token(Kind.OP, op, Span(i, i + len(op)), spaced=spaced))
            i += len(op)
        if len(tokens) > limits.max_tokens:
            raise syntax_error("Query has too many tokens", None, "limits.too_many_tokens")
    tokens.append(Token(Kind.EOF, "", Span(n, n)))
    return tokens


def _read_string(text: str, i: int) -> tuple[str, int, str]:
    verbatim = text[i] == "@"
    if verbatim:
        i += 1
    quote = text[i]
    start = i
    i += 1
    out: list[str] = []
    while i < len(text):
        ch = text[i]
        if verbatim:
            if ch == quote:
                if i + 1 < len(text) and text[i + 1] == quote:
                    out.append(quote)
                    i += 2
                    continue
                return "".join(out), i + 1, "@" + quote
        else:
            if ch == "\\":
                if i + 1 >= len(text):
                    break
                nxt = text[i + 1]
                mapping = {"n": "\n", "t": "\t", "r": "\r", "\\": "\\", '"': '"', "'": "'"}
                if nxt not in mapping:
                    raise unsupported("kql.escape", "Unsupported escape sequence", Span(i, i + 2))
                out.append(mapping[nxt])
                i += 2
                continue
            if ch == quote:
                return "".join(out), i + 1, quote
            if ch == "\n":
                break
        out.append(ch)
        i += 1
    raise syntax_error("Unterminated string literal", Span(start, len(text)))


# ------------------------------------------------------------------ parser

_UNSUPPORTED_OPERATORS = {
    "join",
    "union",
    "lookup",
    "parse",
    "parse-where",
    "parse-kv",
    "mv-expand",
    "mv-apply",
    "make-series",
    "evaluate",
    "render",
    "serialize",
    "as",
    "invoke",
    "fork",
    "facet",
    "sample",
    "sample-distinct",
    "search",
    "find",
    "getschema",
    "scan",
    "partition",
    "project-keep",
    "project-reorder",
    "count",
    "top-nested",
    "top-hitters",
    "range",
    "print",
    "datatable",
    "externaldata",
}
_SAFE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")


def parse(text: str, limits: Limits = DEFAULT_LIMITS) -> KqlQuery:
    check_query_size(text, limits)
    stream = TokenStream(_lex(text, limits), limits)
    first = stream.peek()
    if first.kind is Kind.EOF:
        raise syntax_error("Query is empty", first.span, "syntax.empty")
    lets: dict[str, Expr] = {}
    while stream.at(Kind.IDENT, "let"):
        let_tok = stream.next()
        name_tok = stream.expect(Kind.IDENT, what="a name")
        stream.expect(Kind.OP, "=", what="'='")
        if stream.peek().kind is Kind.IDENT and stream.peek(1).kind is Kind.PIPE:
            raise unsupported(
                "kql.let_tabular", "'let' with a tabular expression is not supported", let_tok.span
            )
        value = _ExprParser(stream, lets).parse_expr()
        if not isinstance(value, Str | Num | Bool | DynArray | Duration):
            raise unsupported(
                "kql.let_value",
                "'let' is supported for scalar literals and dynamic([...]) lists",
                value.span,
            )
        lets[name_tok.value] = value
        stream.expect(Kind.OP, ";", what="';' after the let statement")
        first = stream.peek()
    if (
        first.is_(Kind.IDENT, "union")
        or first.is_(Kind.IDENT, "search")
        or first.is_(Kind.IDENT, "find")
    ):
        raise unsupported("kql.operator", "Multi-table queries are not supported", first.span)
    table_tok = stream.expect(Kind.IDENT, what="a table name")
    if stream.at(Kind.LPAREN):
        raise unsupported(
            "kql.function_call", "Tabular functions are not supported", table_tok.span
        )
    operators: list[Operator] = []
    while stream.accept(Kind.PIPE):
        operators.append(_operator(stream, lets))
        if len(operators) > limits.max_stages:
            raise syntax_error("Query has too many operators", None, "limits.too_many_stages")
    tok = stream.peek()
    if tok.kind is not Kind.EOF:
        if tok.is_(Kind.OP, ";") or tok.kind is Kind.IDENT:
            raise syntax_error(f"Unexpected {tok.describe()}; operators must follow '|'", tok.span)
        raise syntax_error(f"Unexpected {tok.describe()}", tok.span)
    return KqlQuery(Name(table_tok.value, table_tok.span), tuple(operators))


def _operator(s: TokenStream, lets: dict[str, Expr] | None = None) -> Operator:
    lets = lets or {}
    tok = s.expect(Kind.IDENT, what="an operator")
    name = tok.value
    if name in ("where", "filter"):
        expr = _ExprParser(s, lets).parse_expr()
        return Where(expr, join(tok.span, expr.span))
    if name == "project":
        items = _assignment_list(s, allow_plain=True, lets=lets)
        return ProjectOp(tuple(items), join(tok.span, s.peek().span))
    if name == "project-away":
        names = _name_list(s)
        return ProjectAway(tuple(names), join(tok.span, names[-1].span))
    if name == "project-rename":
        pairs: list[tuple[Name, Name]] = []
        while True:
            new = _name(s)
            s.expect(Kind.OP, "=", what="'='")
            old = _name(s)
            pairs.append((new, old))
            if not s.accept(Kind.COMMA):
                break
        return ProjectRename(tuple(pairs), join(tok.span, pairs[-1][1].span))
    if name == "extend":
        assignments: list[tuple[Name, Expr]] = []
        for target, value in _assignment_list(s, allow_plain=False, lets=lets):
            assert value is not None
            assignments.append((target, value))
        return Extend(tuple(assignments), join(tok.span, assignments[-1][1].span))
    if name == "summarize":
        return _summarize(s, tok, lets)
    if name in ("sort", "order"):
        s.expect(Kind.IDENT, "by", what="'by'")
        keys: list[tuple[Name, bool]] = []
        while True:
            col = _name(s)
            desc = True  # KQL default sort order is descending
            if s.accept(Kind.IDENT, "asc"):
                desc = False
            elif s.accept(Kind.IDENT, "desc"):
                desc = True
            if s.at(Kind.IDENT, "nulls"):
                raise unsupported(
                    "kql.nulls_order", "'nulls first/last' is not supported", s.peek().span
                )
            keys.append((col, desc))
            if not s.accept(Kind.COMMA):
                break
        return SortOp(tuple(keys), join(tok.span, keys[-1][0].span))
    if name in ("take", "limit"):
        num = s.expect(Kind.NUMBER, what="a row count")
        return Take(_int(num), join(tok.span, num.span))
    if name == "top":
        num = s.expect(Kind.NUMBER, what="a row count")
        s.expect(Kind.IDENT, "by", what="'by'")
        col = _name(s)
        desc = True
        if s.accept(Kind.IDENT, "asc"):
            desc = False
        else:
            s.accept(Kind.IDENT, "desc")
        if s.at(Kind.COMMA) or s.at(Kind.IDENT, "nulls"):
            raise unsupported(
                "kql.top_multi", "top supports one column without null ordering", s.peek().span
            )
        return Top(_int(num), col, desc, join(tok.span, col.span))
    if name == "distinct":
        if s.at(Kind.OP, "*"):
            raise unsupported("kql.distinct_all", "'distinct *' is not supported", s.peek().span)
        names = _name_list(s)
        return Distinct(tuple(names), join(tok.span, names[-1].span))
    label = name if _SAFE.match(name) else "this"
    if name in _UNSUPPORTED_OPERATORS:
        raise unsupported("kql.operator", f"The KQL '{label}' operator is not supported", tok.span)
    raise unsupported("kql.operator", f"Unknown or unsupported KQL operator '{label}'", tok.span)


def _int(tok: Token) -> int:
    if not tok.value.isdigit():
        raise syntax_error("Expected a whole number", tok.span)
    return int(tok.value)


def _name(s: TokenStream) -> Name:
    tok = s.expect(Kind.IDENT, what="a column name")
    return Name(tok.value, tok.span)


def _name_list(s: TokenStream) -> list[Name]:
    names = [_name(s)]
    while s.accept(Kind.COMMA):
        names.append(_name(s))
        if len(names) > s.limits.max_list_items:
            raise syntax_error("Too many columns", names[-1].span, "limits.too_many_items")
    for n in names:
        if s.at(Kind.OP, "*"):
            raise unsupported("kql.column_wildcard", "Column wildcards are not supported", n.span)
    return names


def _assignment_list(
    s: TokenStream, *, allow_plain: bool, lets: dict[str, Expr] | None = None
) -> list[tuple[Name, Expr | None]]:
    items: list[tuple[Name, Expr | None]] = []
    while True:
        target = _name(s)
        if s.at(Kind.OP, "*"):
            raise unsupported(
                "kql.column_wildcard", "Column wildcards are not supported", target.span
            )
        if s.accept(Kind.OP, "="):
            items.append((target, _ExprParser(s, lets).parse_expr()))
        elif allow_plain:
            if s.at(Kind.LPAREN) or (s.peek().kind is Kind.OP and s.peek().value not in ("=",)):
                raise unsupported(
                    "kql.unnamed_expression",
                    "Name computed columns explicitly (name = expr)",
                    target.span,
                )
            items.append((target, None))
        else:
            raise syntax_error("Expected 'name = expression'", target.span)
        if not s.accept(Kind.COMMA):
            return items


def _summarize(s: TokenStream, tok: Token, lets: dict[str, Expr] | None = None) -> Summarize:
    aggs: list[tuple[Name | None, Call]] = []
    if not s.at(Kind.IDENT, "by"):
        while True:
            alias: Name | None = None
            if s.peek().kind is Kind.IDENT and s.peek(1).is_(Kind.OP, "="):
                alias = _name(s)
                s.next()
            expr = _ExprParser(s, lets).parse_expr()
            if not isinstance(expr, Call):
                raise syntax_error("Expected an aggregation function", expr.span)
            aggs.append((alias, expr))
            if not s.accept(Kind.COMMA):
                break
    by: list[Name | Call] = []
    if s.accept(Kind.IDENT, "by"):
        while True:
            if s.peek().kind is Kind.IDENT and s.peek(1).kind is Kind.LPAREN:
                key = _ExprParser(s, lets).parse_expr()
                if not (
                    isinstance(key, Call)
                    and key.name in ("bin", "floor")
                    and len(key.args) == 2
                    and isinstance(key.args[0], Name)
                    and isinstance(key.args[1], Duration)
                ):
                    raise unsupported(
                        "kql.summarize_by_expression",
                        "Only columns and bin(<time column>, <timespan>) "
                        "are supported as group-by keys",
                        key.span,
                    )
                by.append(key)
            else:
                col = _name(s)
                if s.at(Kind.OP, "="):
                    raise unsupported(
                        "kql.summarize_by_expression",
                        "Named group-by expressions are not supported",
                        col.span,
                    )
                by.append(col)
            if not s.accept(Kind.COMMA):
                break
    end = by[-1].span if by else (aggs[-1][1].span if aggs else tok.span)
    if not aggs and not by:
        raise syntax_error("summarize needs an aggregation or a 'by' clause", tok.span)
    return Summarize(tuple(aggs), tuple(by), join(tok.span, end))


_WORD_OPS = {
    "contains",
    "contains_cs",
    "startswith",
    "startswith_cs",
    "endswith",
    "endswith_cs",
    "has",
    "has_cs",
    "in",
    "in~",
    "matches",
    "between",
    "hasprefix",
    "hassuffix",
    "has_any",
    "has_all",
    "has_any~",
    "has_all~",
    "notcontains",
    "notcontains_cs",
}
_SET_OPS = {"in", "in~", "!in", "!in~"}


class _ExprParser:
    """or := and ('or' and)* ; and := cmp ('and' cmp)* ; cmp := add [op add] ; add := mul ... ."""

    def __init__(self, s: TokenStream, lets: dict[str, Expr] | None = None) -> None:
        self.s = s
        self.lets = lets or {}

    def parse_expr(self) -> Expr:
        self.s.enter()
        try:
            return self._or()
        finally:
            self.s.leave()

    def _or(self) -> Expr:
        left = self._and()
        while self.s.at(Kind.IDENT, "or"):
            self.s.next()
            right = self._and()
            left = Binary("or", left, right, join(left.span, right.span))
        return left

    def _and(self) -> Expr:
        left = self._cmp()
        while self.s.at(Kind.IDENT, "and"):
            self.s.next()
            right = self._cmp()
            left = Binary("and", left, right, join(left.span, right.span))
        return left

    def _cmp(self) -> Expr:
        left = self._add()
        tok = self.s.peek()
        op: str | None = None
        if (
            (tok.kind is Kind.OP and tok.value in ("==", "!=", "=~", "!~", "<", "<=", ">", ">="))
            or (tok.kind is Kind.OP and tok.value.startswith("!") and len(tok.value) > 1)
            or (tok.kind is Kind.IDENT and tok.value in _WORD_OPS)
        ):
            op = tok.value
        if op is None:
            return left
        self.s.next()
        if op in (
            "between",
            "hasprefix",
            "hassuffix",
            "has_any~",
            "has_all~",
            "notcontains",
            "notcontains_cs",
        ):
            raise unsupported(
                "kql.operator_" + op.replace("~", "_ci"),
                "This string operator is not supported",
                tok.span,
            )
        if op == "matches":
            self.s.expect(Kind.IDENT, "regex", what="'regex'")
            pattern = self.s.expect(Kind.STRING, what="a regex string literal")
            return Binary(
                "matches regex",
                left,
                Str(pattern.value, pattern.span),
                join(left.span, pattern.span),
            )
        if op in _SET_OPS or op in ("has_any", "has_all"):
            self.s.expect(Kind.LPAREN)
            values: list[Expr] = []
            while not self.s.at(Kind.RPAREN):
                item = self._add()
                if isinstance(item, DynArray):
                    values.extend(item.values)
                else:
                    values.append(item)
                if len(values) > self.s.limits.max_list_items:
                    raise syntax_error(
                        "List is too long", self.s.peek().span, "limits.too_many_items"
                    )
                if not self.s.accept(Kind.COMMA):
                    break
            close = self.s.expect(Kind.RPAREN)
            if not values:
                raise syntax_error("List is empty", close.span)
            return InList(op, left, tuple(values), join(left.span, close.span))
        right = self._add()
        if self.s.peek().kind is Kind.OP and self.s.peek().value in (
            "==",
            "!=",
            "<",
            ">",
            "<=",
            ">=",
        ):
            raise syntax_error("Chained comparisons are not allowed", self.s.peek().span)
        return Binary(op, left, right, join(left.span, right.span))

    def _add(self) -> Expr:
        left = self._mul()
        while self.s.peek().kind is Kind.OP and self.s.peek().value in ("+", "-"):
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
        return self._postfix(self._primary())

    def _postfix(self, base: Expr) -> Expr:
        """Dynamic property access: ``x.a.b`` / ``x["a"]`` -> ``__member(x, "a.b")``."""
        path: list[str] = []
        end = base.span
        while True:
            if self.s.at(Kind.OP, "."):
                self.s.next()
                key = self.s.expect(Kind.IDENT, what="a property name")
                path.append(key.value)
                end = key.span
            elif self.s.at(Kind.OP, "["):
                self.s.next()
                key_tok = self.s.next()
                if key_tok.kind is not Kind.STRING:
                    raise unsupported(
                        "kql.dynamic_index",
                        "Only string keys are supported in [] property access",
                        key_tok.span,
                    )
                if "." in key_tok.value:
                    raise unsupported(
                        "kql.dynamic_key",
                        "Property names containing '.' are not supported",
                        key_tok.span,
                    )
                path.append(key_tok.value)
                end = self.s.expect(Kind.OP, "]", what="']'").span
            else:
                break
        if not path:
            return base
        return Call("__member", (base, Str(".".join(path), end)), join(base.span, end))

    def _primary(self) -> Expr:
        tok = self.s.next()
        if tok.kind is Kind.NUMBER:
            value: int | float = (
                float(tok.value) if any(c in tok.value for c in ".eE") else int(tok.value)
            )
            return Num(value, tok.value, tok.span)
        if tok.kind is Kind.DURATION:
            return Duration(int(tok.value), tok.value, tok.span)
        if tok.kind is Kind.STRING:
            return Str(tok.value, tok.span)
        if tok.kind is Kind.LPAREN:
            self.s.enter()
            inner = self._or()
            self.s.leave()
            self.s.expect(Kind.RPAREN)
            return inner
        if tok.kind is Kind.IDENT:
            if tok.quote is None and tok.value in ("true", "false"):
                return Bool(tok.value == "true", tok.span)
            if tok.quote is None and tok.value == "not" and self.s.at(Kind.LPAREN):
                self.s.next()
                inner = self.parse_expr()
                close = self.s.expect(Kind.RPAREN)
                return Unary("not", inner, join(tok.span, close.span))
            if tok.quote is None and self.s.at(Kind.LPAREN):
                self.s.next()
                args: list[Expr] = []
                if not self.s.at(Kind.RPAREN):
                    while True:
                        if self.s.at(Kind.OP, "*") and self.s.peek(1).kind in (
                            Kind.RPAREN,
                            Kind.COMMA,
                        ):
                            star = self.s.next()
                            args.append(Name("*", star.span))
                        else:
                            args.append(self.parse_expr())
                        if not self.s.accept(Kind.COMMA):
                            break
                close = self.s.expect(Kind.RPAREN)
                if tok.value == "dynamic":
                    if len(args) == 1 and isinstance(args[0], DynArray):
                        # A list literal is only valid where the parser expects a list
                        # (in/has_any/let); it travels through the Expr-typed paths.
                        return cast(Expr, DynArray(args[0].values, join(tok.span, close.span)))
                    raise unsupported(
                        "kql.dynamic",
                        'dynamic() is supported for lists of literals: dynamic(["a", "b"])',
                        tok.span,
                    )
                if tok.value in ("datetime", "timespan", "todatetime"):
                    raise unsupported(
                        "kql.datetime_literal", "Absolute time literals are not supported", tok.span
                    )
                return Call(tok.value, tuple(args), join(tok.span, close.span))
            if tok.quote is None and tok.value == "null":
                return Null(tok.span)
            if tok.quote is None and tok.value in self.lets:
                bound = self.lets[tok.value]
                return bound
            return Name(tok.value, tok.span)
        if tok.is_(Kind.OP, "["):
            items: list[Expr] = []
            while not self.s.at(Kind.OP, "]"):
                item = self._unary()
                if not isinstance(item, Str | Num | Bool):
                    raise unsupported(
                        "kql.dynamic", "dynamic() lists may only contain literals", item.span
                    )
                items.append(item)
                if len(items) > self.s.limits.max_list_items:
                    raise syntax_error("List is too long", item.span, "limits.too_many_items")
                if not self.s.accept(Kind.COMMA):
                    break
            close = self.s.expect(Kind.OP, "]", what="']'")
            return cast(Expr, DynArray(tuple(items), join(tok.span, close.span)))
        raise syntax_error(f"Unexpected {tok.describe()}", tok.span)
