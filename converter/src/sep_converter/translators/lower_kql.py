"""KQL AST -> IR."""

from __future__ import annotations

from sep_converter.core import funcs, ir
from sep_converter.core.diagnostics import DiagnosticBag, Span, syntax_error, unsupported
from sep_converter.core.patterns import strip_case_flag
from sep_converter.core.syntax import (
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
)
from sep_converter.core.timefmt import kql_to_strftime
from sep_converter.parsers import kql
from sep_converter.translators.scope import Scope

#: Columns treated as the event time for ``where T > ago(...)`` look-back windows.
TIME_COLUMNS = ("TimeGenerated", "Timestamp")

_MATCH = {
    "contains": (ir.MatchKind.CONTAINS, True),
    "contains_cs": (ir.MatchKind.CONTAINS, False),
    "startswith": (ir.MatchKind.STARTSWITH, True),
    "startswith_cs": (ir.MatchKind.STARTSWITH, False),
    "endswith": (ir.MatchKind.ENDSWITH, True),
    "endswith_cs": (ir.MatchKind.ENDSWITH, False),
    "has": (ir.MatchKind.TERM, True),
    "has_cs": (ir.MatchKind.TERM, False),
}
_CMP = {
    "==": (ir.CmpOp.EQ, False),
    "!=": (ir.CmpOp.NE, False),
    "=~": (ir.CmpOp.EQ, True),
    "!~": (ir.CmpOp.NE, True),
    "<": (ir.CmpOp.LT, False),
    "<=": (ir.CmpOp.LE, False),
    ">": (ir.CmpOp.GT, False),
    ">=": (ir.CmpOp.GE, False),
}
_FUNCS = {
    "tolower": ir.FuncName.LOWER,
    "toupper": ir.FuncName.UPPER,
    "strlen": ir.FuncName.LENGTH,
    "coalesce": ir.FuncName.COALESCE,
    "strcat": ir.FuncName.CONCAT,
}
_IF_AGG = {
    "sumif": (ir.AggFunc.SUM, "sumif_"),
    "avgif": (ir.AggFunc.AVG, "avgif_"),
    "minif": (ir.AggFunc.MIN, "minif_"),
    "maxif": (ir.AggFunc.MAX, "maxif_"),
    "make_set_if": (ir.AggFunc.VALUES, "set_"),
    "dcountif": (ir.AggFunc.DISTINCT_COUNT_APPROX, "dcountif_"),
}
_AGG = {
    "dcount": (ir.AggFunc.DISTINCT_COUNT_APPROX, "dcount_"),
    "count_distinct": (ir.AggFunc.DISTINCT_COUNT, "count_distinct_"),
    "sum": (ir.AggFunc.SUM, "sum_"),
    "avg": (ir.AggFunc.AVG, "avg_"),
    "min": (ir.AggFunc.MIN, "min_"),
    "max": (ir.AggFunc.MAX, "max_"),
    "make_set": (ir.AggFunc.VALUES, "set_"),
}


def lower(query: kql.KqlQuery, bag: DiagnosticBag) -> ir.Query:
    scope = Scope()
    stages: list[ir.Stage] = []
    time_window: int | None = None
    leading_where = True
    for op in query.operators:
        if isinstance(op, kql.Where):
            conjuncts = _conjuncts(op.expr)
            if leading_where:
                kept: list[Expr] = []
                for c in conjuncts:
                    window = _time_window(c)
                    if window is None:
                        kept.append(c)
                    elif time_window is not None:
                        raise unsupported(
                            "kql.time_window",
                            "Only one ago() look-back condition is supported",
                            c.span,
                        )
                    else:
                        time_window = window
                conjuncts = kept
            if conjuncts:
                stages.append(ir.Filter(_and([_pred(c, scope, bag) for c in conjuncts])))
            continue
        leading_where = False
        stages.extend(_operator(op, scope, bag))
    source = ir.Source(ir.NativeSource("table", query.table.value))
    return ir.Query(source, tuple(stages), time_window)


def _operator(op: kql.Operator, scope: Scope, bag: DiagnosticBag) -> list[ir.Stage]:
    if isinstance(op, kql.ProjectOp):
        assigns: list[tuple[str, ir.Value]] = []
        fields: list[ir.Field] = []
        for target, expr in op.items:
            if expr is None:
                fields.append(scope.ref(target.value, target.span))
            else:
                assigns.append((target.value, _value(expr, scope)))
        for name, _ in assigns:
            scope.define(name)
        out_fields = []
        for target, expr in op.items:
            out_fields.append(
                fields.pop(0) if expr is None else scope.ref(target.value, target.span)
            )
        scope.project([t.value for t, _ in op.items])
        stages: list[ir.Stage] = []
        if assigns:
            stages.append(ir.Assign(tuple(assigns)))
        stages.append(ir.Project(tuple(out_fields)))
        return stages
    if isinstance(op, kql.ProjectAway):
        refs = tuple(scope.ref(f.value, f.span) for f in op.fields)
        scope.drop([f.value for f in op.fields])
        return [ir.ProjectAway(refs)]
    if isinstance(op, kql.ProjectRename):
        pairs: list[tuple[ir.Field, str]] = []
        for new, old in op.pairs:
            pairs.append((scope.ref(old.value, old.span), new.value))
            scope.rename(old.value, new.value)
        return [ir.Rename(tuple(pairs))]
    if isinstance(op, kql.Extend):
        if len(op.assignments) == 1:
            binned = _bin(*op.assignments[0], scope)
            if binned is not None:
                return [binned]
        items: list[tuple[str, ir.Value]] = []
        for target, expr in op.assignments:
            items.append((target.value, _value(expr, scope)))
            scope.define(target.value)
        return [ir.Assign(tuple(items))]
    if isinstance(op, kql.Summarize):
        return _summarize(op, scope)
    if isinstance(op, kql.SortOp):
        scope.reordered = True
        return [ir.Sort(tuple(ir.SortKey(scope.ref(n.value, n.span), d) for n, d in op.keys))]
    if isinstance(op, kql.Take):
        return [ir.Limit(op.count)]
    if isinstance(op, kql.Top):
        key = scope.ref(op.key.value, op.key.span)
        scope.reordered = True
        return [ir.Sort((ir.SortKey(key, op.descending),)), ir.Limit(op.count)]
    assert isinstance(op, kql.Distinct)
    by = tuple(scope.ref(f.value, f.span) for f in op.fields)
    scope.aggregate([f.value for f in op.fields], [])
    return [ir.Aggregate((), by)]


def _summarize(op: kql.Summarize, scope: Scope) -> list[ir.Stage]:
    pre: list[ir.Stage] = []
    keys: list[Name] = []
    for key in op.by:
        if isinstance(key, Call):
            col, size = key.args
            assert isinstance(col, Name) and isinstance(size, Duration)
            if size.seconds <= 0:
                raise syntax_error("bin size must be positive", size.span)
            pre.append(ir.Bin(scope.ref(col.value, col.span), size.seconds))
            keys.append(col)
        else:
            keys.append(key)
    op = kql.Summarize(op.aggs, tuple(keys), op.span)
    return pre + _summarize_plain(op, scope)


def _summarize_plain(op: kql.Summarize, scope: Scope) -> list[ir.Stage]:
    by_names = [f.value for f in op.by if isinstance(f, Name)]
    # summarize arg_max(Time, *) by k  ==  latest event per key
    if len(op.aggs) == 1 and op.aggs[0][0] is None:
        call = op.aggs[0][1]
        if call.name in ("arg_max", "arg_min") and len(call.args) == 2:
            time_arg, star = call.args
            if isinstance(time_arg, Name) and time_arg.value in TIME_COLUMNS and _is_star(star):
                if not op.by:
                    raise unsupported(
                        "kql.arg_max_without_by", "arg_max/arg_min needs a 'by' clause", op.span
                    )
                keep = ir.DedupKeep.LATEST if call.name == "arg_max" else ir.DedupKeep.EARLIEST
                fields = tuple(scope.ref(f.value, f.span) for f in op.by if isinstance(f, Name))
                scope.reordered = True
                return [ir.Dedup(fields, keep)]
    aggs: list[ir.Agg] = []
    for alias, call in op.aggs:
        aggs.append(_agg(alias, call, scope))
    by = tuple(scope.ref(f.value, f.span) for f in op.by if isinstance(f, Name))
    if len({a.alias for a in aggs}) != len(aggs):
        raise syntax_error(
            "Two aggregations have the same output name", op.span, "semantic.duplicate_alias"
        )
    scope.aggregate(by_names, [a.alias for a in aggs])
    return [ir.Aggregate(tuple(aggs), by)]


def _is_star(expr: Expr) -> bool:
    return isinstance(expr, Name) and expr.value == "*"


def _agg(alias: Name | None, call: Call, scope: Scope) -> ir.Agg:
    name = call.name
    if name == "count":
        if call.args:
            raise unsupported(
                "kql.count_argument", "count() takes no arguments; use countif()", call.span
            )
        return ir.Agg(ir.AggFunc.COUNT, None, alias.value if alias else "count_")
    if name == "countif":
        arg = call.args[0] if len(call.args) == 1 else None
        if (
            isinstance(arg, Call)
            and arg.name in ("isnotnull", "isnotempty")
            and len(arg.args) == 1
            and isinstance(arg.args[0], Name)
        ):
            field = scope.ref(arg.args[0].value, arg.args[0].span)
            return ir.Agg(ir.AggFunc.COUNT_NONNULL, field, alias.value if alias else "countif_")
        if arg is None:
            raise syntax_error("countif() takes one condition", call.span)
        where = _pred(arg, scope, DiagnosticBag())
        # countif((c) and isnotempty(col)) is a conditional non-null count of col.
        if isinstance(where, ir.And):
            exists = [
                p
                for p in where.items
                if isinstance(p, ir.Exists) and isinstance(p.target, ir.Field)
            ]
            if len(exists) == 1 and len(where.items) >= 2:
                rest = tuple(p for p in where.items if p is not exists[0])
                target = exists[0].target
                assert isinstance(target, ir.Field)
                return ir.Agg(
                    ir.AggFunc.COUNT_NONNULL,
                    target,
                    alias.value if alias else "countif_",
                    rest[0] if len(rest) == 1 else ir.And(rest),
                )
        return ir.Agg(ir.AggFunc.COUNT, None, alias.value if alias else "countif_", where)
    if (
        name == "sumif"
        and len(call.args) == 2
        and isinstance(call.args[0], Num)
        and call.args[0].value == 1
    ):
        # sumif(1, c) counts the rows where c holds.
        return ir.Agg(
            ir.AggFunc.COUNT,
            None,
            alias.value if alias else "sumif_",
            _pred(call.args[1], scope, DiagnosticBag()),
        )
    if name in _IF_AGG and len(call.args) == 2 and isinstance(call.args[0], Name):
        if_func, if_prefix = _IF_AGG[name]
        if_col = call.args[0]
        return ir.Agg(
            if_func,
            scope.ref(if_col.value, if_col.span),
            alias.value if alias else f"{if_prefix}{if_col.value}",
            _pred(call.args[1], scope, DiagnosticBag()),
        )
    if (
        name == "array_length"
        and len(call.args) == 1
        and isinstance(call.args[0], Call)
        and call.args[0].name == "make_set_if"
        and len(call.args[0].args) == 2
        and isinstance(call.args[0].args[0], Name)
    ):
        set_col = call.args[0].args[0]
        return ir.Agg(
            ir.AggFunc.DISTINCT_COUNT,
            scope.ref(set_col.value, set_col.span),
            alias.value if alias else "array_length_",
            _pred(call.args[0].args[1], scope, DiagnosticBag()),
        )
    if (
        name == "array_length"
        and len(call.args) == 1
        and isinstance(call.args[0], Call)
        and call.args[0].name == "make_set"
        and len(call.args[0].args) == 1
        and isinstance(call.args[0].args[0], Name)
    ):
        set_col = call.args[0].args[0]
        return ir.Agg(
            ir.AggFunc.DISTINCT_COUNT,
            scope.ref(set_col.value, set_col.span),
            alias.value if alias else "array_length_",
        )
    if name not in _AGG:
        raise unsupported(
            "kql.aggregation", "This aggregation function is not supported", call.span
        )
    func, prefix = _AGG[name]
    if name == "dcount":
        if not 1 <= len(call.args) <= 2:
            raise syntax_error("dcount() takes a column and an optional accuracy", call.span)
    elif len(call.args) != 1:
        raise unsupported(
            "kql.aggregation_arguments", "Only single-column aggregations are supported", call.span
        )
    col = call.args[0]
    if not isinstance(col, Name):
        raise unsupported(
            "kql.aggregation_expression", "Aggregate a column, not an expression", call.span
        )
    field = scope.ref(col.value, col.span)
    return ir.Agg(func, field, alias.value if alias else f"{prefix}{col.value}")


def _conjuncts(expr: Expr) -> list[Expr]:
    if isinstance(expr, Binary) and expr.op == "and":
        return _conjuncts(expr.left) + _conjuncts(expr.right)
    return [expr]


def _time_window(expr: Expr) -> int | None:
    if (
        isinstance(expr, Binary)
        and expr.op in (">", ">=")
        and isinstance(expr.left, Name)
        and expr.left.value in TIME_COLUMNS
        and isinstance(expr.right, Call)
        and expr.right.name == "ago"
    ):
        args = expr.right.args
        if len(args) != 1 or not isinstance(args[0], Duration) or args[0].seconds <= 0:
            raise unsupported(
                "kql.time_window", "ago() needs a positive timespan literal", expr.span
            )
        return args[0].seconds
    return None


def _and(preds: list[ir.Pred]) -> ir.Pred:
    return preds[0] if len(preds) == 1 else ir.And(tuple(preds))


def _pred(expr: Expr, scope: Scope, bag: DiagnosticBag) -> ir.Pred:
    if isinstance(expr, Binary):
        if expr.op == "and":
            return ir.And((_pred(expr.left, scope, bag), _pred(expr.right, scope, bag)))
        if expr.op == "or":
            return ir.Or((_pred(expr.left, scope, bag), _pred(expr.right, scope, bag)))
        if expr.op in _CMP:
            op, ci = _CMP[expr.op]
            right = expr.right
            if isinstance(right, Call) and right.name in ("ago", "now"):
                raise unsupported(
                    "kql.time_comparison",
                    "Time comparisons other than a leading 'T > ago(x)' are not supported",
                    expr.span,
                )
            if (
                isinstance(expr.left, Call)
                and isinstance(right, Bool)
                and op in (ir.CmpOp.EQ, ir.CmpOp.NE)
            ):
                inner = _cidr_pred(expr.left, scope)
                if inner is not None:
                    positive = right.value == (op is ir.CmpOp.EQ)
                    return inner if positive else ir.And((ir.Exists(inner.target), ir.Not(inner)))
            return ir.Compare(_value(expr.left, scope), op, _value(right, scope), ci, expr.span)
        if expr.op == "matches regex":
            assert isinstance(expr.right, Str)
            pattern, ci = strip_case_flag(expr.right.value)
            return ir.Match(_value(expr.left, scope), ir.MatchKind.REGEX, pattern, ci, expr.span)
        negated = expr.op.startswith("!")
        word = expr.op[1:] if negated else expr.op
        if word in _MATCH:
            kind, ci = _MATCH[word]
            if not isinstance(expr.right, Str):
                raise unsupported(
                    "kql.dynamic_pattern", "String operators need a string literal", expr.right.span
                )
            match = ir.Match(_value(expr.left, scope), kind, expr.right.value, ci, expr.span)
            return ir.Not(match) if negated else match
    if isinstance(expr, InList) and expr.op in ("has_any", "has_all"):
        target = _value(expr.operand, scope)
        terms: list[ir.Pred] = []
        for v in expr.values:
            if not isinstance(v, Str):
                raise unsupported(
                    "kql.dynamic_pattern", "has_any/has_all need string literals", v.span
                )
            terms.append(ir.Match(target, ir.MatchKind.TERM, v.value, True, v.span))
        if len(terms) == 1:
            return terms[0]
        return ir.Or(tuple(terms)) if expr.op == "has_any" else ir.And(tuple(terms))
    if isinstance(expr, InList):
        negated = expr.op.startswith("!")
        ci = expr.op.endswith("~")
        values = tuple(_literal(v) for v in expr.values)
        inset = ir.InSet(_value(expr.operand, scope), values, ci, expr.span)
        return ir.Not(inset) if negated else inset
    if isinstance(expr, Unary) and expr.op == "not":
        operand = _pred(expr.operand, scope, bag)
        if isinstance(operand, ir.CidrMatch):
            # ipv4_* functions return null for empty values, so not() drops those rows.
            return ir.And((ir.Exists(operand.target), ir.Not(operand)))
        return ir.Not(operand)
    if isinstance(expr, Call):
        if expr.name in ("isnull", "isnotnull", "isempty", "isnotempty") and len(expr.args) == 1:
            if expr.name in ("isnull", "isnotnull"):
                bag.info(
                    "kql.null_vs_empty",
                    (
                        "KQL string columns are never null (only empty); "
                        "isnull/isnotnull were treated as 'has no value'/'has a "
                        "value'"
                    ),
                    expr.span,
                )
            exists = ir.Exists(_value(expr.args[0], scope), expr.span)
            return exists if expr.name in ("isnotnull", "isnotempty") else ir.Not(exists)
        cidr = _cidr_pred(expr, scope)
        if cidr is not None:
            return cidr
        raise unsupported(
            "kql.function", "This function is not supported in a condition", expr.span
        )
    raise unsupported("kql.condition", "This expression is not supported as a condition", expr.span)


def _literal(expr: Expr) -> ir.Literal:
    value = _value(expr, None)
    if not isinstance(value, ir.Literal):
        raise unsupported("kql.in_values", "in() lists must contain literals only", expr.span)
    return value


def _value(expr: Expr, scope: Scope | None) -> ir.Value:
    if isinstance(expr, Name):
        if expr.value == "*":
            raise unsupported(
                "kql.star_argument",
                "'*' arguments are only supported in arg_max/arg_min",
                expr.span,
            )
        if scope is None:
            raise unsupported("kql.in_values", "in() lists must contain literals only", expr.span)
        return scope.ref(expr.value, expr.span)
    if isinstance(expr, Str):
        return ir.Literal(expr.value, ir.LitType.STRING, span=expr.span)
    if isinstance(expr, Num):
        return ir.Literal(expr.value, ir.LitType.NUMBER, span=expr.span)
    if isinstance(expr, Bool):
        return ir.Literal(expr.value, ir.LitType.BOOL, span=expr.span)
    if isinstance(expr, Null):
        return ir.Literal(None, ir.LitType.NULL, span=expr.span)
    if isinstance(expr, Call):
        special = _special_value(expr, scope)
        if special is None:
            special = _func_value(expr, scope)
        if special is not None:
            return special
        func = _FUNCS.get(expr.name)
        if func is None:
            raise unsupported("kql.function", "This function is not supported", expr.span)
        many = func in (ir.FuncName.COALESCE, ir.FuncName.CONCAT)
        if (many and not expr.args) or (not many and len(expr.args) != 1):
            raise syntax_error("Wrong number of arguments", expr.span)
        return ir.Func(func, tuple(_value(a, scope) for a in expr.args), expr.span)
    if isinstance(expr, Binary) and expr.op in ("+", "-", "*", "/"):
        return ir.Arith(expr.op, _value(expr.left, scope), _value(expr.right, scope), expr.span)
    if isinstance(expr, Duration):
        raise unsupported(
            "kql.timespan", "Timespan values are only supported inside ago()", expr.span
        )
    raise unsupported("kql.expression", "This expression is not supported", _span(expr))


def _span(expr: Expr) -> Span:
    return expr.span


def _bin(target: Name, expr: Expr, scope: Scope) -> ir.Stage | None:
    """``extend T = bin(T, 10m)`` is a bin stage on T (other bin() uses are not)."""
    if not (isinstance(expr, Call) and expr.name in ("bin", "floor") and len(expr.args) == 2):
        return None
    field, size = expr.args
    if not (isinstance(field, Name) and field.value == target.value and isinstance(size, Duration)):
        return None
    if size.seconds <= 0:
        raise syntax_error("bin size must be positive", size.span)
    return ir.Bin(scope.ref(field.value, field.span), size.seconds)


def _special_value(expr: Call, scope: Scope | None) -> ir.Value | None:
    """iff/iif/case, tostring and format_datetime."""
    name, args = expr.name, expr.args
    if name in ("iff", "iif", "case"):
        if scope is None:
            raise unsupported("kql.in_values", "in() lists must contain literals only", expr.span)
        if len(args) < 3 or len(args) % 2 == 0 or (name != "case" and len(args) != 3):
            raise syntax_error("Wrong number of arguments", expr.span)
        # Conditions inside values carry no diagnostics worth reporting separately.
        bag = DiagnosticBag()
        branches = tuple(
            (_pred(args[i], scope, bag), _value(args[i + 1], scope))
            for i in range(0, len(args) - 1, 2)
        )
        return ir.Cond(branches, _value(args[-1], scope), expr.span)
    if name == "tostring":
        if len(args) != 1:
            raise syntax_error("tostring() takes one value", expr.span)
        return ir.Func(ir.FuncName.TO_STRING, (_value(args[0], scope),), expr.span)
    if name == "format_datetime":
        if len(args) != 2 or not isinstance(args[1], Str):
            raise syntax_error("format_datetime() takes a time and a format string", expr.span)
        fmt = ir.Literal(kql_to_strftime(args[1].value), ir.LitType.STRING, span=args[1].span)
        return ir.Func(ir.FuncName.FORMAT_TIME, (_value(args[0], scope), fmt), expr.span)
    return None


def _cidr_pred(expr: Call, scope: Scope) -> ir.CidrMatch | None:
    """ipv4_is_private(ip), ipv4_is_in_range(ip, "cidr"), ipv4_is_in_any_range(ip, ...)."""
    name, args = expr.name, expr.args
    if name == "ipv4_is_private" and len(args) == 1:
        return ir.CidrMatch(_value(args[0], scope), ir.PRIVATE_IPV4, expr.span)
    if name in ("ipv4_is_in_range", "ipv4_is_in_any_range") and len(args) >= 2:
        ranges: list[str] = []
        for a in args[1:]:
            if not isinstance(a, Str):
                raise unsupported("kql.cidr", "CIDR ranges must be string literals", a.span)
            ranges.extend(funcs.cidrs(a.value, a.span, many=False))
        if name == "ipv4_is_in_range" and len(args) != 2:
            raise syntax_error("ipv4_is_in_range() takes an address and one range", expr.span)
        return ir.CidrMatch(_value(args[0], scope), tuple(ranges), expr.span)
    return None


_NUMBER_FUNCS = ("todouble", "toreal", "tolong", "toint", "todecimal")


def _func_value(expr: Call, scope: Scope | None) -> ir.Value | None:
    """String, regex, JSON and numeric helpers with an exact IR meaning."""
    name, args = expr.name, expr.args

    def v(i: int) -> ir.Value:
        return _value(args[i], scope)

    def lit(i: int, what: str) -> str:
        a = args[i]
        if not isinstance(a, Str):
            raise unsupported(
                "kql.function_argument", f"The {what} must be a string literal", a.span
            )
        return a.value

    if name == "replace_string" and len(args) == 3:
        return ir.Func(ir.FuncName.REPLACE, (v(0), v(1), v(2)), expr.span)
    if name == "replace_regex" and len(args) == 3:
        pattern = lit(1, "regex")
        return ir.Func(
            ir.FuncName.REGEX_REPLACE,
            (
                v(0),
                ir.Literal(pattern, ir.LitType.STRING),
                ir.Literal(lit(2, "replacement"), ir.LitType.STRING),
            ),
            expr.span,
        )
    if name == "substring" and len(args) in (2, 3):
        return ir.Func(ir.FuncName.SUBSTRING, tuple(v(i) for i in range(len(args))), expr.span)
    if name == "trim" and len(args) == 2:
        if lit(0, "trim pattern") not in ("\\s", "\\s+", "\\s*", "[\\s]+"):
            raise unsupported(
                "kql.trim", 'trim() is converted for whitespace patterns (@"\\s+") only', expr.span
            )
        return ir.Func(ir.FuncName.TRIM, (v(1),), expr.span)
    if name == "extract" and len(args) == 3:
        pattern = lit(0, "regex")
        group = args[1]
        if not (isinstance(group, Num) and group.value == 1):
            raise unsupported(
                "kql.extract_group", "extract() is converted for capture group 1", group.span
            )
        funcs.check_single_group(pattern, args[0].span)
        return ir.Func(
            ir.FuncName.REGEX_EXTRACT, (v(2), ir.Literal(pattern, ir.LitType.STRING)), expr.span
        )
    if name == "extract_json" and len(args) in (2, 3):
        path = funcs.json_path(lit(0, "JSON path"), args[0].span)
        return ir.Func(
            ir.FuncName.JSON_EXTRACT, (v(1), ir.Literal(path, ir.LitType.STRING)), expr.span
        )
    if name == "__member":
        base, path_arg = args
        assert isinstance(path_arg, Str)
        if (
            isinstance(base, Call)
            and base.name in ("parse_json", "todynamic")
            and len(base.args) == 1
        ):
            source = _value(base.args[0], scope)
        else:
            source = _value(base, scope)
        path = funcs.json_path(path_arg.value, path_arg.span)
        return ir.Func(
            ir.FuncName.JSON_EXTRACT, (source, ir.Literal(path, ir.LitType.STRING)), expr.span
        )
    if name in _NUMBER_FUNCS and len(args) == 1:
        return ir.Func(ir.FuncName.TO_NUMBER, (v(0),), expr.span)
    if name == "round" and len(args) == 1:
        return ir.Func(ir.FuncName.ROUND, (v(0),), expr.span)
    if name == "abs" and len(args) == 1:
        return ir.Func(ir.FuncName.ABS, (v(0),), expr.span)
    return None
