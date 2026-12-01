"""SPL AST -> IR."""

from __future__ import annotations

import re

from sep_converter.core import funcs, ir
from sep_converter.core.diagnostics import DiagnosticBag, Span, syntax_error, unsupported
from sep_converter.core.patterns import strip_case_flag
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
)
from sep_converter.core.timefmt import check_strftime, like_to_regex
from sep_converter.parsers import spl
from sep_converter.translators.scope import Scope

#: Search fields that select the data source rather than filter events.
SELECTOR_FIELDS = ("index", "sourcetype", "source", "tag", "eventtype")
SPL_SORT_DEFAULT_LIMIT = 10_000
_NUMERIC = re.compile(r"^-?\d+(?:\.\d+)?$")
_RELATIVE_TIME = re.compile(
    r"^-(\d+)(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$"
)
_UNIT_ALIASES = {
    "sec": "s",
    "secs": "s",
    "second": "s",
    "seconds": "s",
    "min": "m",
    "mins": "m",
    "minute": "m",
    "minutes": "m",
    "hr": "h",
    "hrs": "h",
    "hour": "h",
    "hours": "h",
    "day": "d",
    "days": "d",
    "week": "w",
    "weeks": "w",
}
_AGG = {
    "dc": ir.AggFunc.DISTINCT_COUNT,
    "distinct_count": ir.AggFunc.DISTINCT_COUNT,
    "sum": ir.AggFunc.SUM,
    "avg": ir.AggFunc.AVG,
    "mean": ir.AggFunc.AVG,
    "min": ir.AggFunc.MIN,
    "max": ir.AggFunc.MAX,
    "values": ir.AggFunc.VALUES,
}


def lower(query: spl.SplQuery, bag: DiagnosticBag) -> ir.Query:
    scope = Scope()
    stages: list[ir.Stage] = []
    predicates: list[ir.NativePredicate] = []
    time_window: int | None = None
    commands = list(query.commands)

    if commands and isinstance(commands[0], spl.SearchCmd) and commands[0].expr is not None:
        first = commands.pop(0)
        assert isinstance(first, spl.SearchCmd) and first.expr is not None
        remaining: list[Expr] = []
        for conjunct in _conjuncts(first.expr):
            selector = _selector(conjunct)
            if selector is not None:
                predicates.append(selector)
                continue
            window = _time_modifier(conjunct, bag)
            if window is not None:
                if window > 0:
                    time_window = window
                continue
            remaining.append(conjunct)
        if remaining:
            stages.append(ir.Filter(_and([_search_pred(c, scope) for c in remaining])))

    for cmd in commands:
        stages.extend(_command(cmd, scope, bag))

    source = ir.Source(ir.NativeSource(None, None, tuple(predicates)))
    return ir.Query(source, tuple(stages), time_window)


# ---------------------------------------------------------------- commands


def _command(cmd: spl.Command, scope: Scope, bag: DiagnosticBag) -> list[ir.Stage]:
    if isinstance(cmd, spl.SearchCmd):
        if cmd.expr is None:
            return []
        return [ir.Filter(_search_pred(cmd.expr, scope))]
    if isinstance(cmd, spl.WhereCmd):
        return [ir.Filter(_pred(cmd.expr, scope))]
    if isinstance(cmd, spl.EvalCmd):
        items: list[tuple[str, ir.Value]] = []
        for target, expr in cmd.assignments:
            items.append((target.value, _value(expr, scope)))
            scope.define(target.value)
        return [ir.Assign(tuple(items))]
    if isinstance(cmd, spl.TableCmd) or (isinstance(cmd, spl.FieldsCmd) and not cmd.exclude):
        fields = tuple(scope.ref(f.value, f.span) for f in cmd.fields)
        scope.project([f.value for f in cmd.fields])
        return [ir.Project(fields)]
    if isinstance(cmd, spl.FieldsCmd):
        fields = tuple(scope.ref(f.value, f.span) for f in cmd.fields)
        scope.drop([f.value for f in cmd.fields])
        return [ir.ProjectAway(fields)]
    if isinstance(cmd, spl.RenameCmd):
        pairs: list[tuple[ir.Field, str]] = []
        for old, new in cmd.pairs:
            pairs.append((scope.ref(old.value, old.span), new.value))
            scope.rename(old.value, new.value)
        return [ir.Rename(tuple(pairs))]
    if isinstance(cmd, spl.StatsCmd):
        aggs: list[ir.Agg] = []
        for agg in cmd.aggs:
            field = scope.ref(agg.field.value, agg.field.span) if agg.field else None
            if agg.func == "count":
                func = ir.AggFunc.COUNT_NONNULL if field else ir.AggFunc.COUNT
            else:
                func = _AGG[agg.func]
            default = (
                agg.func if field is None else f"{agg.func}({agg.field.value if agg.field else ''})"
            )
            aggs.append(ir.Agg(func, field, agg.alias.value if agg.alias else default))
        by = tuple(scope.ref(f.value, f.span) for f in cmd.by)
        _unique_aliases(aggs, cmd.span)
        scope.aggregate([f.value for f in cmd.by], [a.alias for a in aggs])
        return [ir.Aggregate(tuple(aggs), by)]
    if isinstance(cmd, spl.SortCmd):
        keys = tuple(ir.SortKey(scope.ref(f.value, f.span), desc) for f, desc in cmd.keys)
        was_reordered = scope.reordered
        scope.reordered = True
        only_time = len(cmd.keys) == 1 and cmd.keys[0][0].value == "_time" and not was_reordered
        scope.time_order = ("desc" if cmd.keys[0][1] else "asc") if only_time else None
        stages: list[ir.Stage] = [ir.Sort(keys)]
        if cmd.limit is None:
            bag.info(
                "spl.sort_default_limit",
                (
                    "SPL sort without a count keeps only the first 10000 "
                    "results; the limit is converted explicitly"
                ),
                cmd.span,
            )
            stages.append(ir.Limit(SPL_SORT_DEFAULT_LIMIT))
        elif cmd.limit > 0:
            stages.append(ir.Limit(cmd.limit))
        return stages
    if isinstance(cmd, spl.HeadCmd):
        return [ir.Limit(cmd.count)]
    if isinstance(cmd, spl.BinCmd):
        return [ir.Bin(scope.ref(cmd.field.value, cmd.field.span), cmd.seconds)]
    if isinstance(cmd, spl.RexCmd):
        return _rex(cmd, scope)
    if isinstance(cmd, spl.TopCmd):
        by = tuple(scope.ref(f.value, f.span) for f in cmd.fields)
        bag.warning(
            "spl.top_percent",
            "top's 'percent' column is not produced; values and counts are converted exactly",
            cmd.span,
        )
        scope.aggregate([f.value for f in cmd.fields], ["count"])
        count = ir.Field("count", ir.FieldKind.DERIVED)
        scope.reordered = True
        return [
            ir.Aggregate((ir.Agg(ir.AggFunc.COUNT, None, "count"),), by),
            ir.Sort((ir.SortKey(count, True),)),
            ir.Limit(cmd.limit),
        ]
    if isinstance(cmd, spl.TimechartCmd):
        time = scope.ref("_time", cmd.span)
        bag.warning(
            "spl.timechart_shape",
            (
                "timechart returns one column per split-by value and fills empty time buckets "
                "with 0; the converted query returns one row per bucket (and value) that has events"
            ),
            cmd.span,
        )
        stats = spl.StatsCmd(cmd.stats.aggs, (Name("_time", cmd.span), *cmd.stats.by), cmd.span)
        stages = [ir.Bin(time, cmd.seconds), *_command(stats, scope, bag)]
        stages.append(ir.Sort((ir.SortKey(scope.ref("_time", cmd.span), False),)))
        return stages
    assert isinstance(cmd, spl.DedupCmd)
    fields = tuple(scope.ref(f.value, f.span) for f in cmd.fields)
    keep = ir.DedupKeep.FIRST if scope.reordered else ir.DedupKeep.LATEST
    time_order = scope.time_order
    if scope.reordered and time_order is not None:
        # 'sort - _time | dedup k' keeps the newest event per key ('+_time': the oldest).
        keep = ir.DedupKeep.LATEST if time_order == "desc" else ir.DedupKeep.EARLIEST
    return [ir.Dedup(fields, keep)]


def _unique_aliases(aggs: list[ir.Agg], span: Span) -> None:
    seen: set[str] = set()
    for agg in aggs:
        if agg.alias in seen:
            raise syntax_error(
                "Two aggregations have the same output name", span, "semantic.duplicate_alias"
            )
        seen.add(agg.alias)


# ---------------------------------------------------------------- search


def _conjuncts(expr: Expr) -> list[Expr]:
    if isinstance(expr, Binary) and expr.op == "and":
        return _conjuncts(expr.left) + _conjuncts(expr.right)
    return [expr]


def _selector(expr: Expr) -> ir.NativePredicate | None:
    if (
        isinstance(expr, Binary)
        and expr.op == "="
        and isinstance(expr.left, Name)
        and expr.left.value.lower() in SELECTOR_FIELDS
        and isinstance(expr.right, Str)
    ):
        return ir.NativePredicate(expr.left.value.lower(), expr.right.value)
    return None


def _time_modifier(expr: Expr, bag: DiagnosticBag) -> int | None:
    if not (isinstance(expr, Binary) and isinstance(expr.left, Name)):
        return None
    name = expr.left.value.lower()
    if name not in ("earliest", "latest"):
        return None
    if expr.op != "=" or not isinstance(expr.right, Str):
        raise unsupported("spl.time_modifier", "Unsupported time modifier", expr.span)
    value = expr.right.value.strip().lower()
    if name == "latest":
        if value == "now":
            return 0
        raise unsupported("spl.time_modifier", "Only latest=now is supported", expr.span)
    m = _RELATIVE_TIME.match(value)
    if not m:
        raise unsupported(
            "spl.time_modifier",
            "Only relative earliest=-<n><s|m|h|d|w> is supported (no snapping)",
            expr.span,
        )
    unit = _UNIT_ALIASES.get(m.group(2), m.group(2))
    seconds = int(m.group(1)) * DURATION_UNITS[unit]
    if seconds <= 0:
        raise syntax_error("Time window must be positive", expr.span)
    return seconds


def _and(preds: list[ir.Pred]) -> ir.Pred:
    return preds[0] if len(preds) == 1 else ir.And(tuple(preds))


def _search_pred(expr: Expr, scope: Scope) -> ir.Pred:
    if isinstance(expr, Binary):
        if expr.op == "and":
            return ir.And((_search_pred(expr.left, scope), _search_pred(expr.right, scope)))
        if expr.op == "or":
            return ir.Or((_search_pred(expr.left, scope), _search_pred(expr.right, scope)))
        assert isinstance(expr.left, Name) and isinstance(expr.right, Str)
        if expr.left.value.lower() in (*SELECTOR_FIELDS, "earliest", "latest"):
            raise unsupported(
                "spl.selector_position",
                (
                    "index/sourcetype/source/tag/eventtype and time modifiers "
                    "must be top-level conditions of the first search"
                ),
                expr.span,
            )
        field = scope.ref(expr.left.value, expr.left.span)
        value = expr.right
        if expr.op == "=":
            return _search_eq(field, value)
        if expr.op == "!=":
            # SPL: field!=value only matches events that have the field.
            return ir.And((ir.Exists(field, expr.span), ir.Not(_search_eq(field, value))))
        if not value.quoted and _NUMERIC.match(value.value):
            op = {"<": ir.CmpOp.LT, "<=": ir.CmpOp.LE, ">": ir.CmpOp.GT, ">=": ir.CmpOp.GE}[expr.op]
            return ir.Compare(field, op, _number(value), span=expr.span)
        raise unsupported(
            "spl.string_ordering", "Ordering comparisons need a numeric value", expr.span
        )
    if isinstance(expr, Unary):
        return ir.Not(_search_pred(expr.operand, scope))
    if isinstance(expr, InList):
        assert isinstance(expr.operand, Name)
        field = scope.ref(expr.operand.value, expr.operand.span)
        plain: list[ir.Literal] = []
        others: list[ir.Pred] = []
        for v in expr.values:
            assert isinstance(v, Str)
            if "*" in v.value:
                others.append(_search_eq(field, v))
            elif not v.quoted and _NUMERIC.match(v.value):
                plain.append(_number(v))
            else:
                plain.append(ir.Literal(v.value, ir.LitType.STRING, span=v.span))
        preds: list[ir.Pred] = []
        if plain:
            preds.append(ir.InSet(field, tuple(plain), case_insensitive=True, span=expr.span))
        preds.extend(others)
        return preds[0] if len(preds) == 1 else ir.Or(tuple(preds))
    if isinstance(expr, Str):
        raise unsupported(
            "spl.free_text",
            "Free-text search terms are not portable; compare a field instead (field=value)",
            expr.span,
        )
    raise syntax_error("Unexpected search expression", expr.span)  # pragma: no cover


def _number(value: Str) -> ir.Literal:
    num: int | float = float(value.value) if "." in value.value else int(value.value)
    return ir.Literal(num, ir.LitType.NUMBER, inferred=True, span=value.span)


def _search_eq(field: ir.Field, value: Str) -> ir.Pred:
    if funcs.is_cidr_literal(value.value):
        # Splunk search matches IP fields against a CIDR value by range.
        return ir.CidrMatch(field, funcs.cidrs(value.value, value.span, many=False), value.span)
    if "*" in value.value:
        if set(value.value) == {"*"}:
            return ir.Exists(field, value.span)
        return ir.Match(field, ir.MatchKind.WILDCARD, value.value, True, value.span)
    if not value.quoted and _NUMERIC.match(value.value):
        return ir.Compare(field, ir.CmpOp.EQ, _number(value), span=value.span)
    lit = ir.Literal(value.value, ir.LitType.STRING, span=value.span)
    return ir.Compare(field, ir.CmpOp.EQ, lit, case_insensitive=True, span=value.span)


# ---------------------------------------------------------------- where / eval

_CMP = {
    "==": ir.CmpOp.EQ,
    "!=": ir.CmpOp.NE,
    "<": ir.CmpOp.LT,
    "<=": ir.CmpOp.LE,
    ">": ir.CmpOp.GT,
    ">=": ir.CmpOp.GE,
}


def _pred(expr: Expr, scope: Scope) -> ir.Pred:
    if isinstance(expr, Binary):
        if expr.op == "and":
            return ir.And((_pred(expr.left, scope), _pred(expr.right, scope)))
        if expr.op == "or":
            return ir.Or((_pred(expr.left, scope), _pred(expr.right, scope)))
        if expr.op in _CMP:
            left, right = _value(expr.left, scope), _value(expr.right, scope)
            if expr.op == "!=":
                # where: a comparison with a missing field is null, so '!=' drops those rows.
                eq = ir.Compare(left, ir.CmpOp.EQ, right, span=expr.span)
                return _null_excluding(eq, left, right)
            return ir.Compare(left, _CMP[expr.op], right, span=expr.span)
    if isinstance(expr, Unary) and expr.op == "not":
        inner = _pred(expr.operand, scope)
        target = _single_field(inner)
        if target is not None:
            return ir.And((ir.Exists(target), ir.Not(inner)))
        return ir.Not(inner)
    if isinstance(expr, InList):
        return ir.InSet(
            _value(expr.operand, scope), _literals(expr.values, expr.span), span=expr.span
        )
    if isinstance(expr, Call):
        if expr.name in ("isnull", "isnotnull") and len(expr.args) == 1:
            exists = ir.Exists(_value(expr.args[0], scope), expr.span)
            return exists if expr.name == "isnotnull" else ir.Not(exists)
        if expr.name == "match" and len(expr.args) == 2 and isinstance(expr.args[1], Str):
            pattern, ci = strip_case_flag(expr.args[1].value)
            return ir.Match(_value(expr.args[0], scope), ir.MatchKind.REGEX, pattern, ci, expr.span)
        if expr.name == "in" and len(expr.args) >= 2:
            return ir.InSet(
                _value(expr.args[0], scope), _literals(expr.args[1:], expr.span), span=expr.span
            )
        if expr.name == "cidrmatch" and len(expr.args) == 2:
            cidr = expr.args[0]
            if not isinstance(cidr, Str):
                raise unsupported("spl.cidr", "cidrmatch() needs a literal CIDR range", expr.span)
            return ir.CidrMatch(
                _value(expr.args[1], scope),
                funcs.cidrs(cidr.value, cidr.span, many=False),
                expr.span,
            )
        if expr.name == "like" and len(expr.args) == 2 and isinstance(expr.args[1], Str):
            # SPL like(): '%' any sequence, '_' one character, case-sensitive.
            return ir.Match(
                _value(expr.args[0], scope),
                ir.MatchKind.REGEX,
                like_to_regex(expr.args[1].value),
                False,
                expr.span,
            )
        raise unsupported(
            "spl.function", "This function is not supported in a condition", expr.span
        )
    raise unsupported("spl.condition", "This expression is not supported as a condition", expr.span)


def _null_excluding(eq: ir.Compare, left: ir.Value, right: ir.Value) -> ir.Pred:
    fields = [v for v in (left, right) if isinstance(v, ir.Field)]
    if len(fields) == 1:
        return ir.And((ir.Exists(fields[0]), ir.Not(eq)))
    return ir.Not(eq)


def _single_field(p: ir.Pred) -> ir.Field | None:
    """The field a simple comparison/match tests (where-NOT drops rows where it is missing)."""
    if isinstance(p, ir.Compare):
        fields = [v for v in (p.left, p.right) if isinstance(v, ir.Field)]
        return fields[0] if len(fields) == 1 else None
    if isinstance(p, ir.Match | ir.InSet | ir.CidrMatch) and isinstance(p.target, ir.Field):
        return p.target
    return None


def _literals(values: tuple[Expr, ...], span: Span) -> tuple[ir.Literal, ...]:
    out: list[ir.Literal] = []
    for v in values:
        lit = _value(v, None)
        if not isinstance(lit, ir.Literal):
            raise unsupported("spl.in_values", "IN lists must contain literals only", span)
        out.append(lit)
    return tuple(out)


_FUNCS = {
    "lower": ir.FuncName.LOWER,
    "upper": ir.FuncName.UPPER,
    "len": ir.FuncName.LENGTH,
    "coalesce": ir.FuncName.COALESCE,
}


def _value(expr: Expr, scope: Scope | None) -> ir.Value:
    if isinstance(expr, Name):
        if scope is None:
            raise unsupported("spl.in_values", "IN lists must contain literals only", expr.span)
        return scope.ref(expr.value, expr.span)
    if isinstance(expr, Str):
        return ir.Literal(expr.value, ir.LitType.STRING, span=expr.span)
    if isinstance(expr, Num):
        return ir.Literal(expr.value, ir.LitType.NUMBER, span=expr.span)
    if isinstance(expr, Call):
        if expr.name in ("true", "false") and not expr.args:
            return ir.Literal(expr.name == "true", ir.LitType.BOOL, span=expr.span)
        if expr.name == "null" and not expr.args:
            return ir.Literal(None, ir.LitType.NULL, span=expr.span)
        special = _special_value(expr, scope)
        if special is not None:
            return special
        func = _FUNCS.get(expr.name)
        if func is None:
            raise unsupported("spl.function", "This function is not supported", expr.span)
        arity_ok = len(expr.args) >= 1 if func is ir.FuncName.COALESCE else len(expr.args) == 1
        if not arity_ok:
            raise syntax_error("Wrong number of arguments", expr.span)
        return ir.Func(func, tuple(_value(a, scope) for a in expr.args), expr.span)
    if isinstance(expr, Binary):
        if expr.op == ".":
            parts: list[ir.Value] = []
            for side in (expr.left, expr.right):
                v = _value(side, scope)
                parts.extend(
                    v.args if isinstance(v, ir.Func) and v.name is ir.FuncName.CONCAT else [v]
                )
            return ir.Func(ir.FuncName.CONCAT, tuple(parts), expr.span)
        if expr.op in ("+", "-", "*", "/"):
            if expr.op == "+" and (_is_string(expr.left) or _is_string(expr.right)):
                raise unsupported("spl.plus_concat", "Use '.' to concatenate strings", expr.span)
            return ir.Arith(expr.op, _value(expr.left, scope), _value(expr.right, scope), expr.span)
    raise unsupported("spl.expression", "This expression is not supported", expr.span)


def _special_value(expr: Call, scope: Scope | None) -> ir.Value | None:
    """if/case, tostring, strftime and mvindex."""
    name, args = expr.name, expr.args
    if name == "if":
        if len(args) != 3:
            raise syntax_error("if() takes a condition and two values", expr.span)
        if scope is None:
            raise unsupported("spl.in_values", "IN lists must contain literals only", expr.span)
        extract = _regex_extract_idiom(args, scope)
        if extract is not None:
            return extract
        return ir.Cond(
            ((_pred(args[0], scope), _value(args[1], scope)),), _value(args[2], scope), expr.span
        )
    if name == "case":
        if len(args) < 2 or len(args) % 2:
            raise syntax_error("case() takes condition/value pairs", expr.span)
        if scope is None:
            raise unsupported("spl.in_values", "IN lists must contain literals only", expr.span)
        pairs = [(args[i], args[i + 1]) for i in range(0, len(args), 2)]
        default: ir.Value = ir.Literal(None, ir.LitType.NULL, span=expr.span)
        last_cond = pairs[-1][0]
        if isinstance(last_cond, Call) and last_cond.name == "true" and not last_cond.args:
            default = _value(pairs.pop()[1], scope)
            if not pairs:
                return default
        return ir.Cond(
            tuple((_pred(c, scope), _value(v, scope)) for c, v in pairs), default, expr.span
        )
    if name == "tostring":
        if len(args) != 1:
            raise unsupported(
                "spl.tostring_format",
                "Only tostring(value) without a format is supported",
                expr.span,
            )
        return ir.Func(ir.FuncName.TO_STRING, (_value(args[0], scope),), expr.span)
    if name == "strftime":
        if len(args) != 2 or not isinstance(args[1], Str):
            raise syntax_error("strftime() takes a time and a format string", expr.span)
        fmt = ir.Literal(check_strftime(args[1].value), ir.LitType.STRING, span=args[1].span)
        return ir.Func(ir.FuncName.FORMAT_TIME, (_value(args[0], scope), fmt), expr.span)
    func = _func_value(expr, scope)
    if func is not None:
        return func
    if name == "mvindex":
        if len(args) != 2 or not isinstance(args[1], Num) or not isinstance(args[1].value, int):
            raise unsupported(
                "spl.mvindex_range", "Only mvindex(field, <integer>) is supported", expr.span
            )
        index = ir.Literal(args[1].value, ir.LitType.NUMBER, span=args[1].span)
        return ir.Func(ir.FuncName.ARRAY_INDEX, (_value(args[0], scope), index), expr.span)
    return None


def _is_string(expr: Expr) -> bool:
    return isinstance(expr, Str)


_REGEX_META = re.compile(r"[\\.^$|?*+()\[\]{}]")
#: SPL trim()/ltrim()/rtrim() without a character list remove spaces and tabs.
_SPL_TRIM = {"trim": "^[ \t]+|[ \t]+$", "ltrim": "^[ \t]+", "rtrim": "[ \t]+$"}


def _func_value(expr: Call, scope: Scope | None) -> ir.Value | None:
    """replace, substr, trim, tonumber, round, abs, spath/json_extract."""
    name, args = expr.name, expr.args

    def v(i: int) -> ir.Value:
        return _value(args[i], scope)

    def lit(i: int, what: str) -> str:
        a = args[i]
        if not isinstance(a, Str):
            raise unsupported(
                "spl.function_argument", f"The {what} must be a string literal", a.span
            )
        return a.value

    if name == "replace" and len(args) == 3:
        pattern, repl = lit(1, "regex"), lit(2, "replacement")
        literal = _unescape_regex_literal(pattern)
        plain_repl = _unescape_replacement(repl)
        if literal is not None and plain_repl is not None:
            return ir.Func(
                ir.FuncName.REPLACE,
                (
                    v(0),
                    ir.Literal(literal, ir.LitType.STRING),
                    ir.Literal(plain_repl, ir.LitType.STRING),
                ),
                expr.span,
            )
        return ir.Func(
            ir.FuncName.REGEX_REPLACE,
            (v(0), ir.Literal(pattern, ir.LitType.STRING), ir.Literal(repl, ir.LitType.STRING)),
            expr.span,
        )
    if name == "substr" and len(args) in (2, 3):
        start = v(1)
        first = funcs.literal_int(start)
        if first is not None:
            if first < 1:
                raise unsupported(
                    "spl.substr_start",
                    "substr() with a start below 1 (from the end) is not converted",
                    expr.span,
                )
            start0: ir.Value = ir.Literal(first - 1, ir.LitType.NUMBER)
        else:
            start0 = ir.Arith("-", start, ir.Literal(1, ir.LitType.NUMBER))
        rest = (v(2),) if len(args) == 3 else ()
        return ir.Func(ir.FuncName.SUBSTRING, (v(0), start0, *rest), expr.span)
    if name in _SPL_TRIM and len(args) == 1:
        return ir.Func(
            ir.FuncName.REGEX_REPLACE,
            (
                v(0),
                ir.Literal(_SPL_TRIM[name], ir.LitType.STRING),
                ir.Literal("", ir.LitType.STRING),
            ),
            expr.span,
        )
    if name == "tonumber" and len(args) == 1:
        return ir.Func(ir.FuncName.TO_NUMBER, (v(0),), expr.span)
    if name == "round" and len(args) == 1:
        return ir.Func(ir.FuncName.ROUND, (v(0),), expr.span)
    if name == "abs" and len(args) == 1:
        return ir.Func(ir.FuncName.ABS, (v(0),), expr.span)
    if name in ("spath", "json_extract") and len(args) == 2:
        path = funcs.json_path(lit(1, "JSON path"), args[1].span)
        return ir.Func(
            ir.FuncName.JSON_EXTRACT, (v(0), ir.Literal(path, ir.LitType.STRING)), expr.span
        )
    return None


_NAMED_GROUP = re.compile(r"\(\?P?<([A-Za-z_][A-Za-z0-9_]*)>")


def _rex(cmd: spl.RexCmd, scope: Scope) -> list[ir.Stage]:
    """Each named group becomes ``name = regex_extract(field, pattern with only that group)``."""
    names = _NAMED_GROUP.findall(cmd.pattern)
    if not names:
        raise unsupported(
            "spl.rex_groups", "rex needs at least one named group (?<name>...)", cmd.span
        )
    if funcs.capture_groups(cmd.pattern) != len(names):
        raise unsupported(
            "spl.rex_groups", "rex patterns with unnamed capture groups are not converted", cmd.span
        )
    source = scope.ref(
        cmd.field.value if cmd.field else "_raw", cmd.field.span if cmd.field else cmd.span
    )
    items: list[tuple[str, ir.Value]] = []
    for wanted in names:

        def keep_only(m: re.Match[str], w: str = wanted) -> str:
            return "(" if m.group(1) == w else "(?:"

        pattern = _NAMED_GROUP.sub(keep_only, cmd.pattern)
        items.append(
            (
                wanted,
                ir.Func(
                    ir.FuncName.REGEX_EXTRACT,
                    (source, ir.Literal(pattern, ir.LitType.STRING)),
                    cmd.span,
                ),
            )
        )
    for name in names:
        scope.define(name)
    return [ir.Assign(tuple(items))]


def _unescape_regex_literal(pattern: str) -> str | None:
    """The literal text a regex matches when it is only escaped literal characters."""
    out: list[str] = []
    i = 0
    while i < len(pattern):
        ch = pattern[i]
        if ch == "\\":
            if (i + 1 < len(pattern) and _REGEX_META.match(pattern[i + 1])) or pattern[
                i + 1 : i + 2
            ] == "/":
                out.append(pattern[i + 1])
                i += 2
                continue
            return None
        if _REGEX_META.match(ch):
            return None
        out.append(ch)
        i += 1
    return "".join(out)


def _unescape_replacement(text: str) -> str | None:
    """Replacement text without back-references (\\\\ is a literal backslash)."""
    out: list[str] = []
    i = 0
    while i < len(text):
        if text[i] == "\\":
            if text[i + 1 : i + 2] == "\\":
                out.append("\\")
                i += 2
                continue
            return None
        out.append(text[i])
        i += 1
    return "".join(out)


def _regex_extract_idiom(args: tuple[Expr, ...], scope: Scope) -> ir.Value | None:
    """``if(match(t, P), replace(t, "(?s)^.*?P.*$", "\\1"), null())`` is regex_extract(t, P)."""
    cond, then, other = args
    if not (
        isinstance(cond, Call)
        and cond.name == "match"
        and len(cond.args) == 2
        and isinstance(cond.args[1], Str)
        and isinstance(then, Call)
        and then.name == "replace"
        and len(then.args) == 3
        and isinstance(then.args[1], Str)
        and isinstance(then.args[2], Str)
        and then.args[2].value == "\\1"
        and isinstance(other, Call)
        and other.name == "null"
        and not other.args
    ):
        return None
    pattern = cond.args[1].value
    same_target = (
        isinstance(then.args[0], Name)
        and isinstance(cond.args[0], Name)
        and then.args[0].value == cond.args[0].value
    )
    if then.args[1].value != "(?s)^.*?" + pattern + ".*$" or not same_target:
        return None
    if funcs.capture_groups(pattern) != 1:
        return None
    return ir.Func(
        ir.FuncName.REGEX_EXTRACT,
        (_value(cond.args[0], scope), ir.Literal(pattern, ir.LitType.STRING)),
        then.span,
    )
