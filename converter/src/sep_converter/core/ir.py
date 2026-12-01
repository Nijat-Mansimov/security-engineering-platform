"""Intermediate representation (IR) of a detection query.

The IR is dialect-neutral but deliberately explicit about semantics that
differ between query languages: case sensitivity, match kind (equality,
substring, wildcard, regex, term), null handling and deduplication order.
All nodes are immutable; spans are excluded from equality.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum

from sep_converter.core.diagnostics import Span


class FieldKind(StrEnum):
    NATIVE = "native"  # field name as written in the source dialect
    CANONICAL = "canonical"  # logical field from a mapping profile (e.g. process.name)
    DERIVED = "derived"  # alias or computed column defined inside the query


@dataclass(frozen=True, slots=True)
class Field:
    name: str
    kind: FieldKind = FieldKind.NATIVE
    span: Span | None = field(default=None, compare=False)


class LitType(StrEnum):
    STRING = "string"
    NUMBER = "number"
    BOOL = "bool"
    NULL = "null"
    ENUM = "enum"  # XQL enum constants (PROCESS, ENUM.TCP)


@dataclass(frozen=True, slots=True)
class Literal:
    value: str | int | float | bool | None
    type: LitType
    #: Type was inferred from an unquoted token (SPL search values).
    inferred: bool = field(default=False, compare=False)
    span: Span | None = field(default=None, compare=False)


class FuncName(StrEnum):
    LOWER = "lower"
    UPPER = "upper"
    LENGTH = "length"
    COALESCE = "coalesce"
    CONCAT = "concat"
    TO_STRING = "to_string"
    #: (time, format) — format uses strftime tokens (%Y-%m-%d %H:%M:%S).
    FORMAT_TIME = "format_time"
    #: (multi-value field, integer index); negative counts from the end.
    ARRAY_INDEX = "array_index"
    #: (string, find, replacement) — every literal occurrence is replaced.
    REPLACE = "replace"
    #: (string, 0-based start, length) — length may be omitted (to the end).
    SUBSTRING = "substring"
    #: (string, RE2 pattern, replacement with \\1 back-references) — all matches.
    REGEX_REPLACE = "regex_replace"
    #: (string) — leading and trailing whitespace removed.
    TRIM = "trim"
    #: (string, RE2 pattern with exactly one capture group) — first match of the
    #: group, null when the pattern does not match.
    REGEX_EXTRACT = "regex_extract"
    #: (JSON string, dotted path "a.b.c") — scalar value as a string.
    JSON_EXTRACT = "json_extract"
    #: (value) — number, null when not numeric.
    TO_NUMBER = "to_number"
    #: (number) — rounded to the nearest integer.
    ROUND = "round"
    #: (number) — absolute value.
    ABS = "abs"


@dataclass(frozen=True, slots=True)
class Func:
    name: FuncName
    args: tuple[Value, ...]
    span: Span | None = field(default=None, compare=False)


@dataclass(frozen=True, slots=True)
class Arith:
    op: str  # + - * /
    left: Value
    right: Value
    span: Span | None = field(default=None, compare=False)


@dataclass(frozen=True, slots=True)
class Cond:
    """First branch whose condition holds, else ``default`` (SPL if/case, XQL if, KQL iff/case)."""

    branches: tuple[tuple[Pred, Value], ...]
    default: Value
    span: Span | None = field(default=None, compare=False)


Value = Field | Literal | Func | Arith | Cond


class CmpOp(StrEnum):
    EQ = "eq"
    NE = "ne"
    LT = "lt"
    LE = "le"
    GT = "gt"
    GE = "ge"


class MatchKind(StrEnum):
    CONTAINS = "contains"
    STARTSWITH = "startswith"
    ENDSWITH = "endswith"
    WILDCARD = "wildcard"  # '*' matches any sequence, everything else literal
    REGEX = "regex"  # RE2-compatible pattern, unanchored
    TERM = "term"  # KQL 'has': whole-term match on indexed terms


@dataclass(frozen=True, slots=True)
class Compare:
    left: Value
    op: CmpOp
    right: Value
    case_insensitive: bool = False
    span: Span | None = field(default=None, compare=False)


@dataclass(frozen=True, slots=True)
class Match:
    target: Value
    kind: MatchKind
    pattern: str
    case_insensitive: bool
    span: Span | None = field(default=None, compare=False)


@dataclass(frozen=True, slots=True)
class InSet:
    target: Value
    values: tuple[Literal, ...]
    case_insensitive: bool = False
    span: Span | None = field(default=None, compare=False)


@dataclass(frozen=True, slots=True)
class Exists:
    """The field has a value (not null / not missing)."""

    target: Value
    span: Span | None = field(default=None, compare=False)


#: RFC 1918 ranges: XQL is_known_private_ipv4(), KQL ipv4_is_private().
PRIVATE_IPV4 = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")


@dataclass(frozen=True, slots=True)
class CidrMatch:
    """The IPv4 address is inside any of the CIDR ranges.

    XQL incidr / is_known_private_ipv4, SPL cidrmatch / field=CIDR, KQL ipv4_is_in_range.
    """

    target: Value
    cidrs: tuple[str, ...]
    span: Span | None = field(default=None, compare=False)


@dataclass(frozen=True, slots=True)
class And:
    items: tuple[Pred, ...]


@dataclass(frozen=True, slots=True)
class Or:
    items: tuple[Pred, ...]


@dataclass(frozen=True, slots=True)
class Not:
    item: Pred


Pred = Compare | Match | InSet | Exists | CidrMatch | And | Or | Not


# ---------------------------------------------------------------- stages


@dataclass(frozen=True, slots=True)
class Filter:
    predicate: Pred


@dataclass(frozen=True, slots=True)
class Project:
    fields: tuple[Field, ...]


@dataclass(frozen=True, slots=True)
class ProjectAway:
    fields: tuple[Field, ...]


@dataclass(frozen=True, slots=True)
class Rename:
    pairs: tuple[tuple[Field, str], ...]


@dataclass(frozen=True, slots=True)
class Assign:
    items: tuple[tuple[str, Value], ...]


class AggFunc(StrEnum):
    COUNT = "count"  # rows
    COUNT_NONNULL = "count_nonnull"  # rows where the field has a value
    DISTINCT_COUNT = "distinct_count"  # exact
    DISTINCT_COUNT_APPROX = "distinct_count_approx"  # estimate (KQL dcount)
    SUM = "sum"
    AVG = "avg"
    MIN = "min"
    MAX = "max"
    VALUES = "values"  # set of distinct values


@dataclass(frozen=True, slots=True)
class Agg:
    func: AggFunc
    field: Field | None
    alias: str
    #: Conditional aggregation: only rows where the predicate holds are aggregated
    #: (KQL countif/make_set_if/..., ``if(c, v, null)`` columns in SPL and XQL).
    where: Pred | None = None


@dataclass(frozen=True, slots=True)
class Aggregate:
    aggs: tuple[Agg, ...]
    by: tuple[Field, ...]


@dataclass(frozen=True, slots=True)
class SortKey:
    field: Field
    descending: bool


@dataclass(frozen=True, slots=True)
class Sort:
    keys: tuple[SortKey, ...]


@dataclass(frozen=True, slots=True)
class Limit:
    count: int


class DedupKeep(StrEnum):
    LATEST = "latest"  # newest event per key (by event time)
    EARLIEST = "earliest"  # oldest event per key
    FIRST = "first"  # first row in the current result order


@dataclass(frozen=True, slots=True)
class Dedup:
    fields: tuple[Field, ...]
    keep: DedupKeep


@dataclass(frozen=True, slots=True)
class Bin:
    """Rounds a time field down to a bucket of ``seconds`` (SPL/XQL bin, KQL bin())."""

    field: Field
    seconds: int


Stage = Filter | Project | ProjectAway | Rename | Assign | Aggregate | Sort | Limit | Dedup | Bin


# ---------------------------------------------------------------- source


@dataclass(frozen=True, slots=True)
class NativePredicate:
    """Equality that selects a data source (``tag=process``, ``event_type = PROCESS``)."""

    field: str
    value: str
    kind: LitType = LitType.STRING


@dataclass(frozen=True, slots=True)
class NativeSource:
    container_kind: str | None  # "dataset" | "preset" | "table" | None (SPL)
    container: str | None
    predicates: tuple[NativePredicate, ...] = ()


@dataclass(frozen=True, slots=True)
class Source:
    native: NativeSource
    logical: str | None = None


@dataclass(frozen=True, slots=True)
class Query:
    source: Source
    stages: tuple[Stage, ...]
    #: Relative look-back window in seconds (SPL earliest=-1h, KQL ago(1h), XQL timeframe).
    time_window: int | None = None


# ---------------------------------------------------------------- helpers


def walk_values(value: Value) -> list[Value]:
    out: list[Value] = [value]
    if isinstance(value, Func):
        for arg in value.args:
            out.extend(walk_values(arg))
    elif isinstance(value, Arith):
        out.extend(walk_values(value.left))
        out.extend(walk_values(value.right))
    elif isinstance(value, Cond):
        for cond, result in value.branches:
            out.extend(pred_values(cond))
            out.extend(walk_values(result))
        out.extend(walk_values(value.default))
    return out


def cond_preds(value: Value) -> list[Pred]:
    """Conditions nested in a value (for generators that inspect string tests)."""
    out: list[Pred] = []
    for v in walk_values(value):
        if isinstance(v, Cond):
            out.extend(c for c, _ in v.branches)
    return out


def pred_values(pred: Pred) -> list[Value]:
    if isinstance(pred, Compare):
        return walk_values(pred.left) + walk_values(pred.right)
    if isinstance(pred, Match | Exists | CidrMatch):
        return walk_values(pred.target)
    if isinstance(pred, InSet):
        return walk_values(pred.target) + list(pred.values)
    if isinstance(pred, And | Or):
        return [v for item in pred.items for v in pred_values(item)]
    return pred_values(pred.item)


def fields_in_value(value: Value) -> list[Field]:
    return [v for v in walk_values(value) if isinstance(v, Field)]


def fields_in_pred(pred: Pred) -> list[Field]:
    return [v for v in pred_values(pred) if isinstance(v, Field)]
