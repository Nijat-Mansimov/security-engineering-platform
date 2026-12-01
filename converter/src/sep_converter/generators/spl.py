"""IR -> Splunk SPL."""

from __future__ import annotations

import re

from sep_converter.core import funcs, ir
from sep_converter.core.diagnostics import unsupported
from sep_converter.core.patterns import regex_escape, wildcard_to_regex
from sep_converter.generators.base import (
    GenContext,
    duration_text,
    expand_conditional_aggs,
    format_number,
    string_literal,
)

IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_SEARCH_FIELD = re.compile(r"[A-Za-z_][A-Za-z0-9_.:\-]*")
_BARE_VALUE = re.compile(r"[A-Za-z0-9_.\-]+")
_UNITS = (("d", 86_400), ("h", 3_600), ("m", 60), ("s", 1))
_TRIM_RE = r"^\s+|\s+$"
_GROUP1 = "\\1"
_BIN_UNITS = (("w", 604_800), ("d", 86_400), ("h", 3_600), ("m", 60), ("s", 1))
_AGG = {
    ir.AggFunc.COUNT_NONNULL: "count",
    ir.AggFunc.DISTINCT_COUNT: "dc",
    ir.AggFunc.DISTINCT_COUNT_APPROX: "dc",
    ir.AggFunc.SUM: "sum",
    ir.AggFunc.AVG: "avg",
    ir.AggFunc.MIN: "min",
    ir.AggFunc.MAX: "max",
    ir.AggFunc.VALUES: "values",
}


def quote(text: str) -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def search_field(name: str) -> str:
    if not _SEARCH_FIELD.fullmatch(name):
        raise unsupported("field.invalid_identifier", "A field name cannot be written in SPL")
    return name


def eval_field(name: str) -> str:
    if IDENTIFIER.fullmatch(name):
        return name
    if "'" in name:
        raise unsupported("field.invalid_identifier", "A field name cannot be written in SPL")
    return f"'{name}'"


def output_name(name: str) -> str:
    return name if _SEARCH_FIELD.fullmatch(name) else quote(name)


class _Search:
    """Renders predicates in search syntax, or returns None when only where can express them."""

    def __init__(self, ctx: GenContext) -> None:
        self.ctx = ctx

    def pred(self, p: ir.Pred, top: bool = True) -> str | None:
        if isinstance(p, ir.And):
            ne = _search_ne(p)
            if ne is not None:
                return ne
            parts = [self.pred(i, False) for i in p.items]
            if any(x is None for x in parts):
                return None
            return " ".join(
                f"({x})" if isinstance(i, ir.Or) else x
                for x, i in zip(parts, p.items, strict=True)
                if x
            )
        if isinstance(p, ir.Or):
            parts = [self.pred(i, False) for i in p.items]
            if any(x is None for x in parts):
                return None
            return " OR ".join(
                f"({x})" if isinstance(i, ir.And) else x
                for x, i in zip(parts, p.items, strict=True)
                if x
            )
        if isinstance(p, ir.Not):
            inner = self.pred(p.item, False)
            if inner is None:
                return None
            wrap = isinstance(p.item, ir.And | ir.Or)
            return f"NOT ({inner})" if wrap else f"NOT {inner}"
        if isinstance(p, ir.Exists) and isinstance(p.target, ir.Field):
            return f"{search_field(p.target.name)}=*"
        if isinstance(p, ir.CidrMatch):
            if not isinstance(p.target, ir.Field):
                return None
            f = search_field(p.target.name)
            ranges = [f"{f}={c}" for c in p.cidrs]
            return ranges[0] if len(ranges) == 1 else "(" + " OR ".join(ranges) + ")"
        if not isinstance(getattr(p, "target", getattr(p, "left", None)), ir.Field):
            return None
        if isinstance(p, ir.Compare):
            assert isinstance(p.left, ir.Field)
            f = search_field(p.left.name)
            if not isinstance(p.right, ir.Literal):
                return None
            lit = p.right
            if lit.type is ir.LitType.NUMBER and isinstance(lit.value, int | float):
                op = {"eq": "=", "lt": "<", "le": "<=", "gt": ">", "ge": ">="}.get(p.op.value)
                if op is None:
                    return None  # NE -> where (null semantics)
                return f"{f}{op}{format_number(lit.value)}"
            text = string_literal(lit)
            if text is None or "*" in text or not p.case_insensitive:
                return None
            if p.op is ir.CmpOp.EQ:
                return f"{f}={quote(text)}"
            if p.op is ir.CmpOp.NE:
                self.ctx.info(
                    "semantics.null_comparison",
                    (
                        "Rows without the field are included by '!=' in the source; "
                        "the SPL form 'NOT field=value' keeps that behaviour"
                    ),
                )
                return f"NOT {f}={quote(text)}"
            return None
        if isinstance(p, ir.Match):
            assert isinstance(p.target, ir.Field)
            f = search_field(p.target.name)
            if not p.case_insensitive:
                return None
            if p.kind is ir.MatchKind.TERM:
                self.ctx.lossy(
                    "semantics.term_match",
                    (
                        "KQL 'has' matches whole terms; SPL has no field-scoped term "
                        "match, converted to a substring match"
                    ),
                )
                return f"{f}={quote('*' + p.pattern + '*')}" if "*" not in p.pattern else None
            if p.kind is ir.MatchKind.REGEX or (
                "*" in p.pattern and p.kind is not ir.MatchKind.WILDCARD
            ):
                return None
            pattern = {
                ir.MatchKind.CONTAINS: f"*{p.pattern}*",
                ir.MatchKind.STARTSWITH: f"{p.pattern}*",
                ir.MatchKind.ENDSWITH: f"*{p.pattern}",
                ir.MatchKind.WILDCARD: p.pattern,
            }[p.kind]
            return f"{f}={quote(pattern)}"
        if isinstance(p, ir.InSet):
            assert isinstance(p.target, ir.Field)
            f = search_field(p.target.name)
            values: list[str] = []
            for v in p.values:
                if v.type is ir.LitType.NUMBER and isinstance(v.value, int | float):
                    values.append(format_number(v.value))
                elif (
                    (text := string_literal(v)) is not None
                    and "*" not in text
                    and p.case_insensitive
                ):
                    values.append(quote(text))
                else:
                    return None
            return f"{f} IN ({', '.join(values)})"
        return None


def _tested_field(p: ir.Pred) -> ir.Value | None:
    if (
        isinstance(p, ir.Compare)
        and isinstance(p.left, ir.Field)
        and isinstance(p.right, ir.Literal)
    ):
        return p.left
    if isinstance(p, ir.Match | ir.InSet | ir.CidrMatch) and isinstance(p.target, ir.Field):
        return p.target
    return None


def _null_dropping_not(p: ir.And) -> ir.Pred | None:
    """``And(Exists(f), Not(x on f))`` -> ``x``."""
    if len(p.items) == 2:
        a, b = p.items
        if (
            isinstance(a, ir.Exists)
            and isinstance(b, ir.Not)
            and _tested_field(b.item) == a.target
            and a.target is not None
        ):
            return b.item
    return None


def _search_ne(p: ir.And) -> str | None:
    """``And(Exists(f), Not(f = v ci))`` is SPL's own ``f!=v``."""
    if len(p.items) != 2:
        return None
    a, b = p.items
    if (
        isinstance(a, ir.Exists)
        and isinstance(b, ir.Not)
        and isinstance(b.item, ir.Compare)
        and b.item.op is ir.CmpOp.EQ
        and isinstance(a.target, ir.Field)
        and b.item.left == a.target
        and isinstance(b.item.right, ir.Literal)
    ):
        lit = b.item.right
        if lit.type is ir.LitType.NUMBER and isinstance(lit.value, int | float):
            return f"{search_field(a.target.name)}!={format_number(lit.value)}"
        text = string_literal(lit)
        if text is not None and "*" not in text and b.item.case_insensitive:
            return f"{search_field(a.target.name)}!={quote(text)}"
    return None


class _Where:
    def __init__(self, ctx: GenContext) -> None:
        self.ctx = ctx

    def value(self, v: ir.Value, lower: bool = False) -> str:
        if isinstance(v, ir.Field):
            text = eval_field(v.name)
            return f"lower({text})" if lower else text
        if isinstance(v, ir.Literal):
            if v.type in (ir.LitType.STRING, ir.LitType.ENUM):
                s = str(v.value)
                return quote(s.lower() if lower else s)
            if v.type is ir.LitType.NUMBER and isinstance(v.value, int | float):
                return format_number(v.value)
            if v.type is ir.LitType.BOOL:
                return "true()" if v.value else "false()"
            return "null()"
        if isinstance(v, ir.Cond):
            if len(v.branches) == 1:
                ((c, r),) = v.branches
                text = f"if({self.pred(c)}, {self.value(r)}, {self.value(v.default)})"
            else:
                parts = [f"{self.pred(c)}, {self.value(r)}" for c, r in v.branches]
                if not (isinstance(v.default, ir.Literal) and v.default.type is ir.LitType.NULL):
                    parts.append(f"true(), {self.value(v.default)}")
                text = f"case({', '.join(parts)})"
            return f"lower({text})" if lower else text
        if isinstance(v, ir.Func):
            special = self._func(v)
            if special is not None:
                return f"lower({special})" if lower else special
            if v.name is ir.FuncName.CONCAT:
                text = "(" + ".".join(self.value(a) for a in v.args) + ")"
            else:
                name = {
                    ir.FuncName.LOWER: "lower",
                    ir.FuncName.UPPER: "upper",
                    ir.FuncName.LENGTH: "len",
                    ir.FuncName.COALESCE: "coalesce",
                    ir.FuncName.TO_STRING: "tostring",
                    ir.FuncName.FORMAT_TIME: "strftime",
                    ir.FuncName.ARRAY_INDEX: "mvindex",
                }[v.name]
                text = f"{name}({', '.join(self.value(a) for a in v.args)})"
            return f"lower({text})" if lower else text
        text = f"({self.value(v.left)} {v.op} {self.value(v.right)})"
        return f"lower({text})" if lower else text

    def _func(self, v: ir.Func) -> str | None:
        a = v.args
        if v.name is ir.FuncName.REPLACE:
            find, repl = funcs.literal_text(a[1]), funcs.literal_text(a[2])
            if find is None or repl is None:
                raise unsupported(
                    "spl.replace_literal", "SPL replace() needs literal search and replacement text"
                )
            return (
                f"replace({self.value(a[0])}, {quote(funcs.regex_escape(find))}, "
                f"{quote(funcs.replacement_escape(repl))})"
            )
        if v.name is ir.FuncName.REGEX_REPLACE:
            return f"replace({self.value(a[0])}, {self.value(a[1])}, {self.value(a[2])})"
        if v.name is ir.FuncName.SUBSTRING:
            first = funcs.literal_int(a[1])
            start = str(first + 1) if first is not None else f"({self.value(a[1])} + 1)"
            rest = f", {self.value(a[2])}" if len(a) == 3 else ""
            return f"substr({self.value(a[0])}, {start}{rest})"
        if v.name is ir.FuncName.TRIM:
            return f'replace({self.value(a[0])}, {quote(_TRIM_RE)}, "")'
        if v.name is ir.FuncName.REGEX_EXTRACT:
            pattern = funcs.literal_text(a[1])
            if pattern is None:
                raise unsupported("spl.regex_literal", "The regex must be a literal")
            target = self.value(a[0])
            # First match of the single capture group, null when the pattern does not match.
            return (
                f"if(match({target}, {quote(pattern)}), "
                f"replace({target}, {quote('(?s)^.*?' + pattern + '.*$')}, {quote(_GROUP1)}), "
                "null())"
            )
        if v.name is ir.FuncName.JSON_EXTRACT:
            return f"spath({self.value(a[0])}, {self.value(a[1])})"
        if v.name is ir.FuncName.TO_NUMBER:
            return f"tonumber({self.value(a[0])})"
        if v.name is ir.FuncName.ROUND:
            return f"round({self.value(a[0])})"
        if v.name is ir.FuncName.ABS:
            return f"abs({self.value(a[0])})"
        return None

    def negated(self, p: ir.Pred) -> str:
        if isinstance(p, ir.Compare) and p.op is ir.CmpOp.EQ:
            ci = p.case_insensitive
            return f"{self.value(p.left, ci)}!={self.value(p.right, ci)}"
        return f"NOT {self.pred(p)}"

    def regex(self, target: ir.Value, pattern: str, ci: bool) -> str:
        return f"match({self.value(target)}, {quote(('(?i)' if ci else '') + pattern)})"

    def pred(self, p: ir.Pred) -> str:
        if isinstance(p, ir.And):
            dropped = _null_dropping_not(p)
            if dropped is not None:
                # where-NOT already drops rows without the field.
                return self.negated(dropped)
            return "(" + " AND ".join(self.pred(i) for i in p.items) + ")"
        if isinstance(p, ir.Or):
            return "(" + " OR ".join(self.pred(i) for i in p.items) + ")"
        if isinstance(p, ir.Not):
            if isinstance(p.item, ir.Exists):
                return f"isnull({self.value(p.item.target)})"
            tested = _tested_field(p.item)
            if tested is not None:
                # IR NOT keeps rows without the field; SPL where-NOT would drop them.
                return f"(isnull({self.value(tested)}) OR {self.negated(p.item)})"
            return f"NOT {self.pred(p.item)}"
        if isinstance(p, ir.Exists):
            return f"isnotnull({self.value(p.target)})"
        if isinstance(p, ir.CidrMatch):
            target = self.value(p.target)
            parts = [f"cidrmatch({quote(c)}, {target})" for c in p.cidrs]
            return parts[0] if len(parts) == 1 else "(" + " OR ".join(parts) + ")"
        if isinstance(p, ir.Compare):
            ci = p.case_insensitive
            left = self.value(p.left, ci)
            right = self.value(p.right, ci)
            op = {"eq": "==", "ne": "!=", "lt": "<", "le": "<=", "gt": ">", "ge": ">="}[p.op.value]
            return f"{left}{op}{right}"
        if isinstance(p, ir.Match):
            if p.kind is ir.MatchKind.TERM:
                self.ctx.lossy(
                    "semantics.term_match",
                    "KQL 'has' matches whole terms; converted to a substring match",
                )
                return self.regex(p.target, regex_escape(p.pattern), p.case_insensitive)
            if p.kind is ir.MatchKind.REGEX:
                return self.regex(p.target, p.pattern, p.case_insensitive)
            pattern = {
                ir.MatchKind.CONTAINS: regex_escape(p.pattern),
                ir.MatchKind.STARTSWITH: "^" + regex_escape(p.pattern),
                ir.MatchKind.ENDSWITH: regex_escape(p.pattern) + "$",
                ir.MatchKind.WILDCARD: wildcard_to_regex(p.pattern),
            }[p.kind]
            return self.regex(p.target, pattern, p.case_insensitive)
        assert isinstance(p, ir.InSet)
        ci = p.case_insensitive
        values = ", ".join(self.value(v, ci) for v in p.values)
        return f"in({self.value(p.target, ci)}, {values})"


def generate(q: ir.Query, ctx: GenContext) -> str:
    q = ir.Query(q.source, tuple(expand_conditional_aggs(q.stages)), q.time_window)
    search = _Search(ctx)
    where = _Where(ctx)
    head: list[str] = []
    for p in q.source.native.predicates:
        value = p.value if _BARE_VALUE.fullmatch(p.value) else quote(p.value)
        head.append(f"{p.field}={value}")
    if q.time_window:
        head.append(f"earliest=-{duration_text(q.time_window, _UNITS)}")
    stages = list(q.stages)
    pipes: list[str] = []
    first = True
    i = 0
    while i < len(stages):
        stage = stages[i]
        if isinstance(stage, ir.Filter):
            conjuncts = (
                list(stage.predicate.items)
                if isinstance(stage.predicate, ir.And) and _search_ne(stage.predicate) is None
                else [stage.predicate]
            )
            searchable: list[str] = []
            rest: list[ir.Pred] = []
            for c in conjuncts:
                rendered = search.pred(c)
                if rendered is None:
                    rest.append(c)
                else:
                    searchable.append(
                        f"({rendered})" if isinstance(c, ir.Or) and len(conjuncts) > 1 else rendered
                    )
            if searchable:
                if first:
                    head.extend(searchable)
                else:
                    pipes.append("search " + " ".join(searchable))
            if rest:
                pred = rest[0] if len(rest) == 1 else ir.And(tuple(rest))
                text = where.pred(pred)
                if text.startswith("(") and text.endswith(")") and isinstance(pred, ir.And | ir.Or):
                    text = text[1:-1]
                pipes.append(f"where {text}")
            first = False
            i += 1
            continue
        first = False
        if isinstance(stage, ir.Sort):
            keys = ", ".join(
                f"{'-' if k.descending else '+'}{output_name(k.field.name)}" for k in stage.keys
            )
            count = 0
            if i + 1 < len(stages) and isinstance(stages[i + 1], ir.Limit):
                nxt = stages[i + 1]
                assert isinstance(nxt, ir.Limit)
                count = nxt.count
                i += 1
            pipes.append(f"sort {count} {keys}")
            ctx.reordered = True
        elif isinstance(stage, ir.Limit):
            pipes.append(f"head {stage.count}")
        elif isinstance(stage, ir.Bin):
            span = duration_text(stage.seconds, _BIN_UNITS)
            pipes.append(f"bin {output_name(stage.field.name)} span={span}")
        elif isinstance(stage, ir.Project):
            pipes.append("table " + ", ".join(output_name(f.name) for f in stage.fields))
        elif isinstance(stage, ir.ProjectAway):
            pipes.append("fields - " + ", ".join(output_name(f.name) for f in stage.fields))
        elif isinstance(stage, ir.Rename):
            pipes.append(
                "rename "
                + ", ".join(f"{output_name(f.name)} AS {output_name(n)}" for f, n in stage.pairs)
            )
        elif isinstance(stage, ir.Assign):
            pipes.append(
                "eval " + ", ".join(f"{eval_field(n)}={where.value(v)}" for n, v in stage.items)
            )
        elif isinstance(stage, ir.Aggregate):
            if not stage.aggs:
                pipes.append("stats count BY " + ", ".join(output_name(f.name) for f in stage.by))
                pipes.append("fields - count")
            else:
                parts = []
                for a in stage.aggs:
                    if a.func is ir.AggFunc.COUNT:
                        call = "count"
                    else:
                        assert a.field is not None
                        call = f"{_AGG[a.func]}({output_name(a.field.name)})"
                        if a.func is ir.AggFunc.DISTINCT_COUNT_APPROX:
                            ctx.info(
                                "semantics.exact_distinct_count",
                                "The source estimated the distinct count; SPL dc() counts exactly",
                            )
                        if a.func is ir.AggFunc.VALUES:
                            ctx.info(
                                "semantics.values_order",
                                (
                                    "values() returns distinct values in lexicographic order; "
                                    "ordering differs between platforms"
                                ),
                            )
                    parts.append(f"{call} AS {output_name(a.alias)}")
                by = (" BY " + ", ".join(output_name(f.name) for f in stage.by)) if stage.by else ""
                pipes.append("stats " + ", ".join(parts) + by)
            ctx.reordered = True
        elif isinstance(stage, ir.Dedup):
            fields = " ".join(output_name(f.name) for f in stage.fields)
            if stage.keep is ir.DedupKeep.FIRST or (
                stage.keep is ir.DedupKeep.LATEST and not ctx.reordered
            ):
                pipes.append(f"dedup {fields}")
            else:
                time_field = output_name(ctx.require_time_field())
                order = "-" if stage.keep is ir.DedupKeep.LATEST else "+"
                pipes.append(f"sort 0 {order}{time_field}")
                pipes.append(f"dedup {fields}")
                ctx.reordered = True
        i += 1
    first_line = " ".join(head) if head else "*"
    return " | ".join([first_line, *pipes])
