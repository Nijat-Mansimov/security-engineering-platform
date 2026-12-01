"""IR -> Cortex XSIAM XQL.

Generated queries always declare ``config case_sensitive`` because the
default is a tenant setting. When a query mixes case-sensitive and
case-insensitive string tests, case-sensitive mode is used and the
case-insensitive tests are written with ``lowercase()``.
"""

from __future__ import annotations

import re

from sep_converter.core import funcs, ir
from sep_converter.core.diagnostics import unsupported
from sep_converter.core.patterns import re2_incompatible, regex_escape
from sep_converter.generators.base import (
    GenContext,
    duration_text,
    expand_conditional_aggs,
    format_number,
)

IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_ENUM = re.compile(r"[A-Z][A-Z0-9_]*")
_TRIM_RE = r"^\s+|\s+$"
_UNITS = (("d", 86_400), ("h", 3_600), ("m", 60), ("s", 1))
_AGG = {
    ir.AggFunc.COUNT_NONNULL: "count",
    ir.AggFunc.DISTINCT_COUNT: "count_distinct",
    ir.AggFunc.DISTINCT_COUNT_APPROX: "count_distinct",
    ir.AggFunc.SUM: "sum",
    ir.AggFunc.AVG: "avg",
    ir.AggFunc.MIN: "min",
    ir.AggFunc.MAX: "max",
    ir.AggFunc.VALUES: "values",
}
DISTINCT_HELPER_ALIAS = "_sep_rows"


def field_name(name: str) -> str:
    if not IDENTIFIER.fullmatch(name):
        raise unsupported("field.invalid_identifier", "A field name cannot be written in XQL")
    return name


def string(text: str) -> str:
    """XQL string literal. Plain quotes process no escapes; triple quotes do."""
    if '"' not in text and "\n" not in text and "\r" not in text and "\t" not in text:
        return f'"{text}"'
    escaped = (
        text.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\t", "\\t")
        .replace("\r", "\\r")
    )
    return f'"""{escaped}"""'


def _string_tests(p: ir.Pred, out: list[bool]) -> None:
    """Collect case-insensitivity flags of every string test (True = insensitive)."""
    if isinstance(p, ir.And | ir.Or):
        for i in p.items:
            _string_tests(i, out)
    elif isinstance(p, ir.Not):
        _string_tests(p.item, out)
    elif isinstance(p, ir.Match):
        out.append(p.case_insensitive)
    elif isinstance(p, ir.Compare):
        if any(
            isinstance(v, ir.Literal) and v.type is ir.LitType.STRING for v in (p.left, p.right)
        ):
            out.append(p.case_insensitive)
    elif isinstance(p, ir.InSet) and any(v.type is ir.LitType.STRING for v in p.values):
        out.append(p.case_insensitive)


class _Expr:
    def __init__(self, ctx: GenContext, case_sensitive: bool) -> None:
        self.ctx = ctx
        self.cs = case_sensitive

    def _lower_needed(self, ci: bool) -> bool:
        return ci and self.cs

    def value(self, v: ir.Value, lower: bool = False) -> str:
        if isinstance(v, ir.Field):
            text = field_name(v.name)
        elif isinstance(v, ir.Literal):
            if v.type is ir.LitType.ENUM:
                if not isinstance(v.value, str) or not _ENUM.fullmatch(v.value):
                    raise unsupported(
                        "xql.enum_value", "This value cannot be written as an XQL enum constant"
                    )
                return v.value
            if v.type is ir.LitType.STRING:
                s = str(v.value)
                return string(s.lower() if lower else s)
            if v.type is ir.LitType.NUMBER and isinstance(v.value, int | float):
                return format_number(v.value)
            if v.type is ir.LitType.BOOL:
                return "true" if v.value else "false"
            return "null"
        elif isinstance(v, ir.Cond):
            # Nested if() keeps every XQL version happy: if(c1, v1, if(c2, v2, default)).
            text = self.value(v.default)
            for c, r in reversed(v.branches):
                text = f"if({self.pred(c)}, {self.value(r)}, {text})"
        elif isinstance(v, ir.Func) and v.name is ir.FuncName.FORMAT_TIME:
            time, fmt = v.args
            text = f"format_timestamp({self.value(fmt)}, {self.value(time)})"
        elif isinstance(v, ir.Func) and (special := self._func(v)) is not None:
            text = special
        elif isinstance(v, ir.Func):
            name = {
                ir.FuncName.LOWER: "lowercase",
                ir.FuncName.UPPER: "uppercase",
                ir.FuncName.LENGTH: "len",
                ir.FuncName.COALESCE: "coalesce",
                ir.FuncName.CONCAT: "concat",
                ir.FuncName.TO_STRING: "to_string",
                ir.FuncName.ARRAY_INDEX: "arrayindex",
            }[v.name]
            text = f"{name}({', '.join(self.value(a) for a in v.args)})"
        else:
            text = f"({self.value(v.left)} {v.op} {self.value(v.right)})"
        return f"lowercase({text})" if lower else text

    def _func(self, v: ir.Func) -> str | None:
        a = v.args
        if v.name is ir.FuncName.REPLACE:
            return f"replace({', '.join(self.value(x) for x in a)})"
        if v.name is ir.FuncName.REGEX_REPLACE:
            self._re2(funcs.literal_text(a[1]) or "")
            return f"replex({self.value(a[0])}, {self.value(a[1])}, {self.value(a[2])})"
        if v.name is ir.FuncName.TRIM:
            return f'replex({self.value(a[0])}, {string(_TRIM_RE)}, "")'
        if v.name is ir.FuncName.REGEX_EXTRACT:
            self._re2(funcs.literal_text(a[1]) or "")
            return f"arrayindex(regextract({self.value(a[0])}, {self.value(a[1])}), 0)"
        if v.name is ir.FuncName.SUBSTRING:
            start = funcs.literal_int(a[1])
            length = funcs.literal_int(a[2]) if len(a) == 3 else None
            if start is None or start < 0 or (len(a) == 3 and (length is None or length < 0)):
                raise unsupported(
                    "xql.substring",
                    "XQL has no substring(); only literal start/length are converted",
                )
            self.ctx.info(
                "semantics.substring_short",
                "XQL substring is written with regextract; strings shorter than "
                "the start give null instead of an empty string",
            )
            tail = f"(.{{0,{length}}})" if length is not None else "(.*)"
            pattern = f"(?s)^.{{{start}}}{tail}"
            return f"arrayindex(regextract({self.value(a[0])}, {string(pattern)}), 0)"
        if v.name is ir.FuncName.JSON_EXTRACT:
            path = funcs.literal_text(a[1]) or ""
            return f"json_extract_scalar({self.value(a[0])}, {string('$.' + path)})"
        if v.name is ir.FuncName.TO_NUMBER:
            return f"to_number({self.value(a[0])})"
        if v.name is ir.FuncName.ROUND:
            return f"round({self.value(a[0])})"
        if v.name is ir.FuncName.ABS:
            raise unsupported("xql.abs", "XQL has no abs() function")
        return None

    def _re2(self, pattern: str) -> None:
        if re2_incompatible(pattern):
            raise unsupported(
                "regex.re2_incompatible",
                "The regex uses PCRE features (look-around, "
                "back-references) that XQL (RE2) does not support",
            )

    def regex(self, target: ir.Value, pattern: str, ci: bool) -> str:
        if re2_incompatible(pattern):
            raise unsupported(
                "regex.re2_incompatible",
                (
                    "The regex uses PCRE features (look-around, back-references) "
                    "that XQL (RE2) does not support"
                ),
            )
        return f"{self.value(target)} ~= {string(('(?i)' if ci else '') + pattern)}"

    def pred(self, p: ir.Pred, nested: bool = False) -> str:
        if isinstance(p, ir.And):
            parts: list[str] = []
            used: set[int] = set()
            for i, item in enumerate(p.items):
                if i in used:
                    continue
                if isinstance(item, ir.Exists):
                    j = next(
                        (
                            j
                            for j, other in enumerate(p.items)
                            if j not in used
                            and j != i
                            and isinstance(other, ir.Not)
                            and self._existing_and_not(ir.And((item, other))) is not None
                        ),
                        None,
                    )
                    if j is not None:
                        used.update((i, j))
                        text = self._existing_and_not(ir.And((item, p.items[j])))
                        assert text is not None
                        parts.append(text)
                        continue
                parts.append(self.pred(item, True))
            text = " and ".join(parts)
            return f"({text})" if nested and len(parts) > 1 else text
        if isinstance(p, ir.Or):
            text = " or ".join(self.pred(i, True) for i in p.items)
            return f"({text})" if nested else text
        if isinstance(p, ir.Not):
            return self.negated(p.item)
        if isinstance(p, ir.Exists):
            return f"{self.value(p.target)} != null"
        if isinstance(p, ir.CidrMatch):
            return f"{self.value(p.target)} incidr {string(', '.join(p.cidrs))}"
        if isinstance(p, ir.Compare):
            return self.compare(p, negate=False)
        if isinstance(p, ir.Match):
            return self.match(p)
        assert isinstance(p, ir.InSet)
        return self.inset(p, negate=False)

    def compare(self, p: ir.Compare, negate: bool) -> str:
        lower = self._lower_needed(p.case_insensitive)
        if (
            isinstance(p.right, ir.Literal)
            and p.right.type is ir.LitType.STRING
            and "*" in str(p.right.value)
        ):
            if p.op is not ir.CmpOp.EQ:
                raise unsupported(
                    "xql.literal_star_ordering",
                    "Ordering comparisons with '*' in the value are not supported",
                )
            pattern = "^" + regex_escape(str(p.right.value)) + "$"
            text = self.regex(p.left, pattern, p.case_insensitive)
            return f"not {text}" if negate else text
        op = {"eq": "=", "ne": "!=", "lt": "<", "le": "<=", "gt": ">", "ge": ">="}[p.op.value]
        if negate:
            op = "!="
        return f"{self.value(p.left, lower)} {op} {self.value(p.right, lower)}"

    def match(self, p: ir.Match) -> str:
        kind, pattern, ci = p.kind, p.pattern, p.case_insensitive
        if kind is ir.MatchKind.TERM:
            self.ctx.lossy(
                "semantics.term_match",
                "KQL 'has' matches whole terms; XQL has no term match, converted to 'contains'",
            )
            kind = ir.MatchKind.CONTAINS
        if kind is ir.MatchKind.REGEX:
            return self.regex(p.target, pattern, ci)
        lower = self._lower_needed(ci)
        target = self.value(p.target, lower)
        text = pattern.lower() if lower else pattern
        if kind is ir.MatchKind.WILDCARD:
            return f"{target} = {string(text)}"
        if "*" in pattern:
            regex = {
                ir.MatchKind.CONTAINS: regex_escape(pattern),
                ir.MatchKind.STARTSWITH: "^" + regex_escape(pattern),
                ir.MatchKind.ENDSWITH: regex_escape(pattern) + "$",
            }[kind]
            return self.regex(p.target, regex, ci)
        if kind is ir.MatchKind.CONTAINS:
            return f"{target} contains {string(text)}"
        if kind is ir.MatchKind.STARTSWITH:
            return f"{target} = {string(text + '*')}"
        return f"{target} = {string('*' + text)}"

    def inset(self, p: ir.InSet, negate: bool) -> str:
        if any(v.type is ir.LitType.STRING and "*" in str(v.value) for v in p.values):
            alternatives = ir.Or(
                tuple(ir.Compare(p.target, ir.CmpOp.EQ, v, p.case_insensitive) for v in p.values)
            )
            text = self.pred(alternatives, True)
            return f"not {text}" if negate else text
        lower = self._lower_needed(p.case_insensitive)
        values = ", ".join(self.value(v, lower) for v in p.values)
        return f"{self.value(p.target, lower)} {'not in' if negate else 'in'} ({values})"

    def _existing_and_not(self, p: ir.And) -> str | None:
        """``exists(x) AND NOT p(x)`` -> ``x != null and <negated p>`` (no extra null clause)."""
        a, b = p.items
        if not (isinstance(a, ir.Exists) and isinstance(b, ir.Not)):
            return None
        rendered = self.negated(b.item)
        prefix = f"({self.value(a.target)} = null or "
        if not rendered.startswith(prefix):
            return None
        return f"{self.value(a.target)} != null and {rendered[len(prefix) : -1]}"

    def negated(self, p: ir.Pred) -> str:
        """IR NOT keeps rows without a value; written explicitly with '= null'."""
        if isinstance(p, ir.Exists):
            return f"{self.value(p.target)} = null"
        target: ir.Value | None = None
        if isinstance(p, ir.Compare) and p.op is ir.CmpOp.EQ and isinstance(p.left, ir.Field):
            target, text = p.left, self.compare(p, negate=True)
        elif isinstance(p, ir.Match) and isinstance(p.target, ir.Field):
            target = p.target
            text = self.match(p)
            text = (
                text.replace(" contains ", " not contains ", 1)
                if " contains " in text and p.kind is not ir.MatchKind.REGEX
                else f"not {text}"
            )
        elif isinstance(p, ir.InSet) and isinstance(p.target, ir.Field):
            target, text = p.target, self.inset(p, negate=True)
        elif isinstance(p, ir.CidrMatch):
            target, text = p.target, f"not ({self.pred(p)})"
        else:
            return f"not ({self.pred(p)})"
        return f"({self.value(target)} = null or {text})"


def _selector_value(p: ir.NativePredicate) -> str:
    if p.kind is ir.LitType.ENUM and _ENUM.fullmatch(p.value):
        return p.value
    if p.kind is ir.LitType.NUMBER:
        return p.value
    return string(p.value)


def generate(q: ir.Query, ctx: GenContext) -> str:
    native = q.source.native
    q = ir.Query(q.source, tuple(expand_conditional_aggs(q.stages)), q.time_window)
    if native.container_kind not in ("dataset", "preset") or not native.container:
        raise unsupported(
            "mapping.target_container",
            "The XQL target needs a dataset or preset in the mapping profile",
        )
    flags: list[bool] = []
    for stage in q.stages:
        if isinstance(stage, ir.Filter):
            _string_tests(stage.predicate, flags)
        elif isinstance(stage, ir.Assign):
            for _, v in stage.items:
                for c in ir.cond_preds(v):
                    _string_tests(c, flags)
    case_sensitive = not (flags and all(flags))
    expr = _Expr(ctx, case_sensitive)
    parts = [f"config case_sensitive = {'true' if case_sensitive else 'false'}"]
    if q.time_window:
        parts.append(f"config timeframe = {duration_text(q.time_window, _UNITS)}")
    parts.append(f"{native.container_kind} = {field_name(native.container)}")
    stages = list(q.stages)
    selectors = [f"{field_name(p.field)} = {_selector_value(p)}" for p in native.predicates]
    if selectors:
        if stages and isinstance(stages[0], ir.Filter):
            first = stages.pop(0)
            assert isinstance(first, ir.Filter)
            selectors.append(expr.pred(first.predicate, nested=isinstance(first.predicate, ir.Or)))
        parts.append("filter " + " and ".join(selectors))
    for stage in stages:
        if isinstance(stage, ir.Filter):
            parts.append("filter " + expr.pred(stage.predicate))
        elif isinstance(stage, ir.Project):
            parts.append("fields " + ", ".join(field_name(f.name) for f in stage.fields))
        elif isinstance(stage, ir.ProjectAway):
            parts.append("fields - " + ", ".join(field_name(f.name) for f in stage.fields))
        elif isinstance(stage, ir.Rename):
            parts.append(
                "alter "
                + ", ".join(f"{field_name(n)} = {field_name(f.name)}" for f, n in stage.pairs)
            )
            parts.append("fields - " + ", ".join(field_name(f.name) for f, _ in stage.pairs))
            ctx.info(
                "semantics.rename_column_order",
                "XQL has no rename stage; renamed columns move to the end of the row",
            )
        elif isinstance(stage, ir.Assign):
            parts.append(
                "alter " + ", ".join(f"{field_name(n)} = {expr.value(v)}" for n, v in stage.items)
            )
        elif isinstance(stage, ir.Aggregate):
            by = (" by " + ", ".join(field_name(f.name) for f in stage.by)) if stage.by else ""
            if not stage.aggs:
                parts.append(f"comp count() as {DISTINCT_HELPER_ALIAS}{by}")
                parts.append(f"fields - {DISTINCT_HELPER_ALIAS}")
                continue
            calls = []
            for a in stage.aggs:
                if a.func is ir.AggFunc.COUNT:
                    call = "count()"
                else:
                    assert a.field is not None
                    if a.func is ir.AggFunc.DISTINCT_COUNT_APPROX:
                        ctx.info(
                            "semantics.exact_distinct_count",
                            (
                                "The source estimated the distinct count; XQL "
                                "count_distinct() counts exactly"
                            ),
                        )
                    if a.func is ir.AggFunc.VALUES:
                        ctx.info(
                            "semantics.values_order", "values() ordering differs between platforms"
                        )
                    call = f"{_AGG[a.func]}({field_name(a.field.name)})"
                calls.append(f"{call} as {field_name(a.alias)}")
            parts.append("comp " + ", ".join(calls) + by)
        elif isinstance(stage, ir.Sort):
            parts.append(
                "sort "
                + ", ".join(
                    f"{'desc' if k.descending else 'asc'} {field_name(k.field.name)}"
                    for k in stage.keys
                )
            )
        elif isinstance(stage, ir.Limit):
            parts.append(f"limit {stage.count}")
        elif isinstance(stage, ir.Bin):
            parts.append(
                f"bin {field_name(stage.field.name)} span = {duration_text(stage.seconds, _UNITS)}"
            )
        elif isinstance(stage, ir.Dedup):
            fields = ", ".join(field_name(f.name) for f in stage.fields)
            if stage.keep is ir.DedupKeep.FIRST:
                parts.append(f"dedup {fields}")
            else:
                direction = "desc" if stage.keep is ir.DedupKeep.LATEST else "asc"
                parts.append(
                    f"dedup {fields} by {direction} {field_name(ctx.require_time_field())}"
                )
    return "\n| ".join(parts)
