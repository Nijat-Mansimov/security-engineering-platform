"""Token model and a bounded token stream shared by the dialect parsers."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

from sep_converter.core.diagnostics import Span, syntax_error
from sep_converter.core.limits import Limits


class Kind(StrEnum):
    IDENT = "identifier"
    WORD = "word"  # SPL unquoted search value / free word
    STRING = "string"
    NUMBER = "number"
    DURATION = "duration"
    OP = "operator"
    PIPE = "|"
    LPAREN = "("
    RPAREN = ")"
    COMMA = ","
    EOF = "end of query"


@dataclass(frozen=True, slots=True)
class Token:
    kind: Kind
    value: str
    span: Span
    #: Quote style for strings (``"``, ``'``, ``@"``, ``\"\"\"``); ``None`` otherwise.
    quote: str | None = None
    #: Whitespace precedes the token (needed for SPL ``fields - x`` vs ``-x``).
    spaced: bool = False

    def is_(self, kind: Kind, value: str | None = None, *, ci: bool = False) -> bool:
        if self.kind is not kind:
            return False
        if value is None:
            return True
        return self.value.lower() == value.lower() if ci else self.value == value

    def describe(self) -> str:
        if self.kind in (Kind.IDENT, Kind.WORD, Kind.STRING, Kind.NUMBER, Kind.DURATION):
            return self.kind.value
        if self.kind is Kind.OP:
            return f"operator '{self.value}'"
        return f"'{self.kind.value}'" if self.kind is not Kind.EOF else Kind.EOF.value


class TokenStream:
    """Cursor over tokens with depth accounting for recursive parsers."""

    def __init__(self, tokens: list[Token], limits: Limits) -> None:
        if len(tokens) > limits.max_tokens:
            raise syntax_error("Query has too many tokens", None, code="limits.too_many_tokens")
        self._tokens = tokens
        self._pos = 0
        self._depth = 0
        self.limits = limits

    @property
    def position(self) -> int:
        return self._pos

    def reset(self, position: int) -> None:
        self._pos = position

    def peek(self, offset: int = 0) -> Token:
        index = min(self._pos + offset, len(self._tokens) - 1)
        return self._tokens[index]

    def next(self) -> Token:
        token = self.peek()
        if token.kind is not Kind.EOF:
            self._pos += 1
        return token

    def at(self, kind: Kind, value: str | None = None, *, ci: bool = False) -> bool:
        return self.peek().is_(kind, value, ci=ci)

    def accept(self, kind: Kind, value: str | None = None, *, ci: bool = False) -> Token | None:
        if self.at(kind, value, ci=ci):
            return self.next()
        return None

    def expect(
        self, kind: Kind, value: str | None = None, *, ci: bool = False, what: str | None = None
    ) -> Token:
        token = self.peek()
        if token.is_(kind, value, ci=ci):
            return self.next()
        expected = what or (f"'{value}'" if value else kind.value)
        raise syntax_error(f"Expected {expected}, found {token.describe()}", token.span)

    def enter(self) -> None:
        self._depth += 1
        if self._depth > self.limits.max_depth:
            raise syntax_error(
                "Query nesting is too deep", self.peek().span, code="limits.too_deep"
            )

    def leave(self) -> None:
        self._depth -= 1


def check_query_size(text: str, limits: Limits) -> None:
    if len(text) > limits.max_query_chars:
        raise syntax_error("Query is too long", None, code="limits.query_too_long")
    if "\x00" in text:
        raise syntax_error("Query contains a NUL character", None, code="syntax.invalid_character")
