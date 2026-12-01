"""IR -> Microsoft KQL."""

from __future__ import annotations

import re

from sep_converter.core import funcs, ir
from sep_converter.core.diagnostics import unsupported
from sep_converter.core.patterns import re2_incompatible, wildcard_to_regex
from sep_converter.core.timefmt import strftime_to_kql
from sep_converter.generators.base import GenContext, duration_text, format_number, string_literal

IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_UNITS = (("d", 86_400), ("h", 3_600), ("m", 60), ("s", 1))
_RESERVED = {
    "and",
    "or",
    "not",
    "by",
    "count",
    "where",
    "project",
    "extend",
    "summarize",
    "sort",
    "order",
    "take",
    "limit",
    "top",
    "distinct",
    "in",
    "has",
    "contains",
    "between",
    "asc",
    "desc",
    "true",
    "false",
    "null",
    "let",
    "union",
    "join",
    "on",
    "kind",
    "with",
    "as",
    "typeof",
    "set",
    "range",
    "print",
    "datatable",
}
_MATCH = {
    ir.MatchKind.CONTAINS: "contains",
    ir.MatchKind.STARTSWITH: "startswith",
    ir.MatchKind.ENDSWITH: "endswith",
    ir.MatchKind.TERM: "has",
}
_AGG = {
    ir.AggFunc.SUM: "sum",
    ir.AggFunc.AVG: "avg",
    ir.AggFunc.MIN: "min",
    ir.AggFunc.MAX: "max",
    ir.AggFunc.VALUES: "make_set",
    ir.AggFunc.DISTINCT_COUNT_APPROX: "dcount",
    ir.AggFunc.DISTINCT_COUNT: "dcount",
}


def column(name: str) -> str:
    if IDENTIFIER.fullmatch(name) and name not in _RESERVED:
        return name
    if "'" in name and '"' in name:
        raise unsupported("field.invalid_identifier", "A column name cannot be written in KQL")
    return f"['{name}']" if "'" not in name else f'["{name}"]'


def string(text: str) -> str:
    if "\\" in text and '"' not in text and "\n" not in text:
        return f'@"{text}"'
    escaped = (
        text.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\t", "\\t")
        .replace("\r", "\\r")
    )
    return f'"{escaped}"'


class _Expr:
    def __init__(self, ctx: GenContext) -> None:
        self.ctx = ctx

    def value(self, v: ir.Value) -> str:
        if isinstance(v, ir.Field):
            return column(v.name)
        if isinstance(v, ir.Literal):
            if v.type in (ir.LitType.STRING, ir.LitType.ENUM):
                return string(str(v.value))
            if v.type is ir.LitType.NUMBER and isinstance(v.value, int | float):
                return format_number(v.value)
            if v.type is ir.LitType.BOOL:
                return "true" if v.value else "false"
            raise unsupported(
                "kql.null_literal", "KQL has no null literal; use isempty()/isnotempty()"
            )
        if isinstance(v, ir.Cond):
            parts = [f"{self.pred(c)}, {self.value(r)}" for c, r in v.branches]
            parts.append(self.value(v.default))
            name = "iff" if len(v.branches) == 1 else "case"
            return f"{name}({', '.join(parts)})"
        if isinstance(v, ir.Func) and v.name is ir.FuncName.FORMAT_TIME:
            time, fmt = v.args
            text = string_literal(fmt)
            if text is None:
                raise unsupported("function.time_format", "The time format must be a literal")
            return f"format_datetime({self.value(time)}, {string(strftime_to_kql(text))})"
        if isinstance(v, ir.Func) and v.name is ir.FuncName.ARRAY_INDEX:
            raise unsupported(
                "kql.array_index",
                "Multi-value indexing (mvindex/arrayindex) is not converted to KQL",
            )
        if isinstance(v, ir.Func):
            special = self._func(v)
            if special is not None:
                return special
        if isinstance(v, ir.Func):
            name = {
                ir.FuncName.LOWER: "tolower",
                ir.FuncName.UPPER: "toupper",
                ir.FuncName.LENGTH: "strlen",
                ir.FuncName.COALESCE: "coalesce",
                ir.FuncName.CONCAT: "strcat",
                ir.FuncName.TO_STRING: "tostring",
            }[v.name]
            return f"{name}({', '.join(self.value(a) for a in v.args)})"
        return f"({self.value(v.left)} {v.op} {self.value(v.right)})"

    def _func(self, v: ir.Func) -> str | None:
        a = v.args
        if v.name is ir.FuncName.REPLACE:
            return f"replace_string({', '.join(self.value(x) for x in a)})"
        if v.name is ir.FuncName.REGEX_REPLACE:
            self._re2(funcs.literal_text(a[1]) or "")
            return f"replace_regex({self.value(a[0])}, {self.value(a[1])}, {self.value(a[2])})"
        if v.name is ir.FuncName.SUBSTRING:
            return f"substring({', '.join(self.value(x) for x in a)})"
        if v.name is ir.FuncName.TRIM:
            return f'trim(@"\\s+", {self.value(a[0])})'
        if v.name is ir.FuncName.REGEX_EXTRACT:
            self._re2(funcs.literal_text(a[1]) or "")
            return f"extract({self.value(a[1])}, 1, {self.value(a[0])})"
        if v.name is ir.FuncName.JSON_EXTRACT:
            path = funcs.literal_text(a[1]) or ""
            access = "".join(
                f".{k}" if IDENTIFIER.fullmatch(k) and k not in _RESERVED else f"[{string(k)}]"
                for k in path.split(".")
            )
            return f"tostring(parse_json({self.value(a[0])}){access})"
        if v.name is ir.FuncName.TO_NUMBER:
            return f"todouble({self.value(a[0])})"
        if v.name is ir.FuncName.ROUND:
            return f"round({self.value(a[0])})"
        if v.name is ir.FuncName.ABS:
            return f"abs({self.value(a[0])})"
        return None

    def _re2(self, pattern: str) -> None:
        if re2_incompatible(pattern):
            raise unsupported(
                "regex.re2_incompatible",
                "The regex uses PCRE features (look-around, "
                "back-references) that KQL (RE2) does not support",
            )

    def regex(self, target: ir.Value, pattern: str, ci: bool) -> str:
        if re2_incompatible(pattern):
            raise unsupported(
                "regex.re2_incompatible",
                (
                    "The regex uses PCRE features (look-around, back-references) "
                    "that KQL (RE2) does not support"
                ),
            )
        return f"{self.value(target)} matches regex {string(('(?i)' if ci else '') + pattern)}"

    def pred(self, p: ir.Pred, nested: bool = False) -> str:
        if isinstance(p, ir.And | ir.Or):
            joiner = " and " if isinstance(p, ir.And) else " or "
            items = list(p.items)
            rendered: list[str] = []
            for item in items:
                # 'isnotempty(x) and not(ipv4_...(x))': not() already drops empty values.
                if (
                    isinstance(p, ir.And)
                    and isinstance(item, ir.Not)
                    and isinstance(item.item, ir.CidrMatch)
                    and ir.Exists(item.item.target) in items
                ):
                    rendered.append(f"not({self.pred(item.item)})")
                else:
                    rendered.append(self.pred(item, True))
            text = joiner.join(rendered)
            return f"({text})" if nested else text
        if isinstance(p, ir.Not):
            return self.negated(p.item)
        if isinstance(p, ir.Exists):
            return f"isnotempty({self.value(p.target)})"
        if isinstance(p, ir.CidrMatch):
            target = self.value(p.target)
            if set(p.cidrs) == set(ir.PRIVATE_IPV4) and len(p.cidrs) == 3:
                return f"ipv4_is_private({target})"
            if len(p.cidrs) == 1:
                return f"ipv4_is_in_range({target}, {string(p.cidrs[0])})"
            return f"ipv4_is_in_any_range({target}, {', '.join(string(c) for c in p.cidrs)})"
        if isinstance(p, ir.Compare):
            op = {"eq": "==", "ne": "!=", "lt": "<", "le": "<=", "gt": ">", "ge": ">="}[p.op.value]
            if p.case_insensitive:
                op = {"==": "=~", "!=": "!~"}.get(op, op)
                if op not in ("=~", "!~"):
                    raise unsupported(
                        "kql.ci_ordering", "Case-insensitive ordering comparisons are not supported"
                    )
            return f"{self.value(p.left)} {op} {self.value(p.right)}"
        if isinstance(p, ir.Match):
            if p.kind is ir.MatchKind.REGEX:
                return self.regex(p.target, p.pattern, p.case_insensitive)
            if p.kind is ir.MatchKind.WILDCARD:
                return self.regex(p.target, wildcard_to_regex(p.pattern), p.case_insensitive)
            op = _MATCH[p.kind] + ("" if p.case_insensitive else "_cs")
            return f"{self.value(p.target)} {op} {string(p.pattern)}"
        assert isinstance(p, ir.InSet)
        op = "in~" if p.case_insensitive else "in"
        return f"{self.value(p.target)} {op} ({', '.join(self.value(v) for v in p.values)})"

    def negated(self, p: ir.Pred) -> str:
        """IR NOT keeps rows without a value. KQL strings are never null (empty
        strings compare normally); numeric columns can be, so add isnull()."""
        if isinstance(p, ir.Exists):
            return f"isempty({self.value(p.target)})"
        numeric = (
            isinstance(p, ir.Compare)
            and isinstance(p.right, ir.Literal)
            and p.right.type is ir.LitType.NUMBER
        )
        if isinstance(p, ir.Compare) and p.op is ir.CmpOp.EQ:
            text = self.pred(ir.Compare(p.left, ir.CmpOp.NE, p.right, p.case_insensitive))
            return f"(isnull({self.value(p.left)}) or {text})" if numeric else text
        if isinstance(p, ir.Match) and p.kind in _MATCH:
            op = "!" + _MATCH[p.kind] + ("" if p.case_insensitive else "_cs")
            return f"{self.value(p.target)} {op} {string(p.pattern)}"
        if isinstance(p, ir.InSet):
            op = "!in~" if p.case_insensitive else "!in"
            text = f"{self.value(p.target)} {op} ({', '.join(self.value(v) for v in p.values)})"
            if any(v.type is ir.LitType.NUMBER for v in p.values):
                return f"(isnull({self.value(p.target)}) or {text})"
            return text
        if isinstance(p, ir.CidrMatch):
            return f"(isempty({self.value(p.target)}) or not({self.pred(p)}))"
        return f"not({self.pred(p)})"


def generate(q: ir.Query, ctx: GenContext) -> str:
    native = q.source.native
    if native.container_kind != "table" or not native.container:
        raise unsupported(
            "mapping.target_container", "The KQL target needs a table in the mapping profile"
        )
    expr = _Expr(ctx)
    lines = [column(native.container)]
    if native.predicates:
        preds = [
            ir.Compare(
                ir.Field(p.field),
                ir.CmpOp.EQ,
                ir.Literal(
                    p.value, ir.LitType.NUMBER if p.kind is ir.LitType.NUMBER else ir.LitType.STRING
                ),
            )
            for p in native.predicates
        ]
        lines.append("| where " + expr.pred(preds[0] if len(preds) == 1 else ir.And(tuple(preds))))
    if q.time_window:
        lines.append(
            f"| where {column(ctx.require_time_field())} > "
            f"ago({duration_text(q.time_window, _UNITS)})"
        )
    for stage in q.stages:
        if isinstance(stage, ir.Filter):
            lines.append("| where " + expr.pred(stage.predicate))
        elif isinstance(stage, ir.Project):
            lines.append("| project " + ", ".join(column(f.name) for f in stage.fields))
        elif isinstance(stage, ir.ProjectAway):
            lines.append("| project-away " + ", ".join(column(f.name) for f in stage.fields))
        elif isinstance(stage, ir.Rename):
            lines.append(
                "| project-rename "
                + ", ".join(f"{column(n)} = {column(f.name)}" for f, n in stage.pairs)
            )
        elif isinstance(stage, ir.Assign):
            lines.append(
                "| extend " + ", ".join(f"{column(n)} = {expr.value(v)}" for n, v in stage.items)
            )
        elif isinstance(stage, ir.Aggregate):
            by = (" by " + ", ".join(column(f.name) for f in stage.by)) if stage.by else ""
            if not stage.aggs:
                lines.append("| distinct " + ", ".join(column(f.name) for f in stage.by))
                continue
            parts = []
            for a in stage.aggs:
                if a.where is not None:
                    parts.append(f"{column(a.alias)} = {_conditional_agg(expr, a, ctx)}")
                    continue
                if a.func is ir.AggFunc.COUNT:
                    call = "count()"
                elif a.func is ir.AggFunc.COUNT_NONNULL:
                    assert a.field is not None
                    call = f"countif(isnotempty({column(a.field.name)}))"
                else:
                    assert a.field is not None
                    if a.func is ir.AggFunc.VALUES:
                        ctx.info(
                            "semantics.values_order", "make_set() does not guarantee value order"
                        )
                    if a.func is ir.AggFunc.DISTINCT_COUNT:
                        # Exact distinct count (dcount() is an estimate).
                        ctx.info(
                            "semantics.exact_distinct_count",
                            (
                                "Exact distinct count written as array_length(make_set(...)) "
                                "(make_set holds up to 1,048,576 values per group)"
                            ),
                        )
                        call = f"array_length(make_set({column(a.field.name)}))"
                    else:
                        call = f"{_AGG[a.func]}({column(a.field.name)})"
                parts.append(f"{column(a.alias)} = {call}")
            lines.append("| summarize " + ", ".join(parts) + by)
        elif isinstance(stage, ir.Sort):
            lines.append(
                "| sort by "
                + ", ".join(
                    f"{column(k.field.name)} {'desc' if k.descending else 'asc'}"
                    for k in stage.keys
                )
            )
        elif isinstance(stage, ir.Limit):
            lines.append(f"| take {stage.count}")
        elif isinstance(stage, ir.Bin):
            name = column(stage.field.name)
            lines.append(f"| extend {name} = bin({name}, {duration_text(stage.seconds, _UNITS)})")
        elif isinstance(stage, ir.Dedup):
            if stage.keep is ir.DedupKeep.FIRST:
                ctx.lossy(
                    "semantics.dedup_order",
                    (
                        "KQL rows have no stable order; 'first row per key' was "
                        "converted to 'latest event per key'"
                    ),
                )
            func = "arg_min" if stage.keep is ir.DedupKeep.EARLIEST else "arg_max"
            by = ", ".join(column(f.name) for f in stage.fields)
            lines.append(f"| summarize {func}({column(ctx.require_time_field())}, *) by {by}")
    return "\n".join(lines)


_IF_AGG = {
    ir.AggFunc.SUM: "sumif",
    ir.AggFunc.AVG: "avgif",
    ir.AggFunc.MIN: "minif",
    ir.AggFunc.MAX: "maxif",
    ir.AggFunc.VALUES: "make_set_if",
    ir.AggFunc.DISTINCT_COUNT_APPROX: "dcountif",
}


def _conditional_agg(expr: _Expr, a: ir.Agg, ctx: GenContext) -> str:
    assert a.where is not None
    cond = expr.pred(a.where)
    if a.func is ir.AggFunc.COUNT:
        return f"countif({cond})"
    assert a.field is not None
    col = column(a.field.name)
    if a.func is ir.AggFunc.COUNT_NONNULL:
        return f"countif(({cond}) and isnotempty({col}))"
    if a.func is ir.AggFunc.DISTINCT_COUNT:
        return f"array_length(make_set_if({col}, {cond}))"
    if a.func is ir.AggFunc.VALUES:
        ctx.info("semantics.values_order", "make_set() does not guarantee value order")
    return f"{_IF_AGG[a.func]}({col}, {cond})"
