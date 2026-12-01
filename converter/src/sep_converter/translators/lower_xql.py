"""XQL AST -> IR."""

from __future__ import annotations

from sep_converter.core import funcs, ir
from sep_converter.core.diagnostics import DiagnosticBag, syntax_error, unsupported
from sep_converter.core.patterns import strip_case_flag
from sep_converter.core.syntax import Binary, Bool, Call, Expr, InList, Name, Null, Num, Str, Unary
from sep_converter.core.timefmt import check_strftime
from sep_converter.parsers import xql
from sep_converter.translators.scope import Scope

#: Assumed when neither the query nor the request says how XQL compares strings.
#: XSIAM makes this a tenant setting, so the assumption is always reported.
ASSUMED_CASE_SENSITIVE = False
XQL_TIME_FIELD = "_time"

_FUNCS = {
    "lowercase": ir.FuncName.LOWER,
    "uppercase": ir.FuncName.UPPER,
    "len": ir.FuncName.LENGTH,
    "coalesce": ir.FuncName.COALESCE,
    "concat": ir.FuncName.CONCAT,
}
_AGG = {
    "count_distinct": ir.AggFunc.DISTINCT_COUNT,
    "sum": ir.AggFunc.SUM,
    "avg": ir.AggFunc.AVG,
    "min": ir.AggFunc.MIN,
    "max": ir.AggFunc.MAX,
    "values": ir.AggFunc.VALUES,
}
_CMP = {
    "=": ir.CmpOp.EQ,
    "!=": ir.CmpOp.NE,
    "<": ir.CmpOp.LT,
    "<=": ir.CmpOp.LE,
    ">": ir.CmpOp.GT,
    ">=": ir.CmpOp.GE,
}


class _Ctx:
    def __init__(self, scope: Scope, ci: bool, bag: DiagnosticBag) -> None:
        self.scope = scope
        self.ci = ci
        self.bag = bag


def lower(
    query: xql.XqlQuery, bag: DiagnosticBag, *, case_sensitive: bool | None = None
) -> ir.Query:
    cs = query.config.case_sensitive
    if cs is None:
        cs = case_sensitive
    if cs is None:
        cs = ASSUMED_CASE_SENSITIVE
        bag.warning(
            "xql.case_sensitivity_assumed",
            "The query does not set 'config case_sensitive' and no xqlCaseSensitive option "
            "was given; string comparisons were assumed to be case-insensitive "
            "(XSIAM tenant setting)",
            query.config.span,
        )
    ctx = _Ctx(Scope(), not cs, bag)
    stages: list[ir.Stage] = []
    for stage in query.stages:
        stages.extend(_stage(stage, ctx))
    source = ir.Source(ir.NativeSource(query.source.kind, query.source.name.value))
    return ir.Query(source, tuple(stages), query.config.timeframe_seconds)


def _stage(stage: xql.Stage, ctx: _Ctx) -> list[ir.Stage]:
    scope = ctx.scope
    if isinstance(stage, xql.FilterStage):
        return [ir.Filter(_pred(stage.expr, ctx))]
    if isinstance(stage, xql.FieldsStage):
        if stage.exclude:
            refs = tuple(scope.ref(f.value, f.span) for f, _ in stage.items)
            scope.drop([f.value for f, _ in stage.items])
            return [ir.ProjectAway(refs)]
        assigns: list[tuple[str, ir.Value]] = []
        out: list[ir.Field] = []
        for f, alias in stage.items:
            ref = scope.ref(f.value, f.span)
            if alias is None:
                out.append(ref)
            else:
                assigns.append((alias.value, ref))
        for name, _ in assigns:
            scope.define(name)
        result: list[ir.Field] = []
        for f, alias in stage.items:
            result.append(scope.ref((alias or f).value, (alias or f).span))
        scope.project([(alias or f).value for f, alias in stage.items])
        stages: list[ir.Stage] = [ir.Assign(tuple(assigns))] if assigns else []
        stages.append(ir.Project(tuple(result)))
        return stages
    if isinstance(stage, xql.AlterStage):
        items: list[tuple[str, ir.Value]] = []
        for target, expr in stage.assignments:
            items.append((target.value, _value(expr, ctx)))
            scope.define(target.value)
        return [ir.Assign(tuple(items))]
    if isinstance(stage, xql.CompStage):
        aggs: list[ir.Agg] = []
        for call, alias in stage.aggs:
            aggs.append(_agg(call, alias, ctx))
        by = tuple(scope.ref(f.value, f.span) for f in stage.by)
        if len({a.alias for a in aggs}) != len(aggs):
            raise syntax_error(
                "Two aggregations have the same output name", stage.span, "semantic.duplicate_alias"
            )
        scope.aggregate([f.value for f in stage.by], [a.alias for a in aggs])
        return [ir.Aggregate(tuple(aggs), by)]
    if isinstance(stage, xql.SortStage):
        scope.reordered = True
        return [ir.Sort(tuple(ir.SortKey(scope.ref(n.value, n.span), d) for n, d in stage.keys))]
    if isinstance(stage, xql.LimitStage):
        return [ir.Limit(stage.count)]
    if isinstance(stage, xql.BinStage):
        return [ir.Bin(scope.ref(stage.field.value, stage.field.span), stage.seconds)]
    assert isinstance(stage, xql.DedupStage)
    fields = tuple(scope.ref(f.value, f.span) for f in stage.fields)
    if stage.order is None:
        keep = ir.DedupKeep.FIRST
    else:
        order_field, desc = stage.order
        if order_field.value != XQL_TIME_FIELD:
            raise unsupported(
                "xql.dedup_order", "dedup ... by is only supported on _time", order_field.span
            )
        keep = ir.DedupKeep.LATEST if desc else ir.DedupKeep.EARLIEST
    return [ir.Dedup(fields, keep)]


def _agg(call: Call, alias: Name | None, ctx: _Ctx) -> ir.Agg:
    name = call.name
    if name == "count":
        if len(call.args) > 1:
            raise syntax_error("count() takes at most one field", call.span)
        field = _field_arg(call, ctx) if call.args else None
        func = ir.AggFunc.COUNT_NONNULL if field else ir.AggFunc.COUNT
    elif name in _AGG:
        if len(call.args) != 1:
            raise syntax_error("Aggregation takes one field", call.span)
        field = _field_arg(call, ctx)
        func = _AGG[name]
    else:
        raise unsupported(
            "xql.aggregation", "This aggregation function is not supported", call.span
        )
    if alias is None:
        ctx.bag.info(
            "xql.default_alias",
            "Aggregations without 'as' get an assumed output name; add 'as <name>'",
            call.span,
        )
        default = name if field is None else f"{name}_{field.name}"
        return ir.Agg(func, field, default)
    return ir.Agg(func, field, alias.value)


def _field_arg(call: Call, ctx: _Ctx) -> ir.Field:
    arg = call.args[0]
    if not isinstance(arg, Name):
        raise unsupported(
            "xql.aggregation_expression", "Aggregate a field, not an expression", call.span
        )
    return ctx.scope.ref(arg.value, arg.span)


def _pred(expr: Expr, ctx: _Ctx) -> ir.Pred:
    if isinstance(expr, Binary):
        if expr.op == "and":
            return ir.And((_pred(expr.left, ctx), _pred(expr.right, ctx)))
        if expr.op == "or":
            return ir.Or((_pred(expr.left, ctx), _pred(expr.right, ctx)))
        if expr.op == "~=":
            if not isinstance(expr.right, Str) or not expr.right.quoted:
                raise unsupported("xql.regex_value", "~= needs a string literal", expr.span)
            pattern, ci = strip_case_flag(expr.right.value)
            if ctx.ci and not ci:
                ctx.bag.warning(
                    "xql.regex_case",
                    (
                        "With case_sensitive = false the case behaviour of ~= is not "
                        "specified; the regex was treated as case-sensitive"
                    ),
                    expr.span,
                )
            return ir.Match(_value(expr.left, ctx), ir.MatchKind.REGEX, pattern, ci, expr.span)
        if expr.op in ("contains", "not contains"):
            if not isinstance(expr.right, Str) or not expr.right.quoted:
                raise unsupported(
                    "xql.contains_value", "contains needs a string literal", expr.span
                )
            if "*" in expr.right.value:
                raise unsupported(
                    "xql.contains_wildcard",
                    "'*' inside contains is ambiguous; use = \"*text*\"",
                    expr.right.span,
                )
            m = ir.Match(
                _value(expr.left, ctx), ir.MatchKind.CONTAINS, expr.right.value, ctx.ci, expr.span
            )
            return ir.Not(m) if expr.op == "not contains" else m
        if expr.op in _CMP:
            right = expr.right
            if isinstance(expr.left, Call) and isinstance(right, Bool) and expr.op in ("=", "!="):
                inner = _cidr_pred(expr.left, ctx)
                if inner is not None:
                    positive = right.value == (expr.op == "=")
                    return inner if positive else ir.And((ir.Exists(inner.target), ir.Not(inner)))
            left = _value(expr.left, ctx)
            if isinstance(right, Null):
                if expr.op not in ("=", "!="):
                    raise syntax_error("null can only be compared with = or !=", expr.span)
                exists = ir.Exists(left, expr.span)
                return exists if expr.op == "!=" else ir.Not(exists)
            if (
                isinstance(right, Str)
                and right.quoted
                and "*" in right.value
                and expr.op in ("=", "!=")
            ):
                if set(right.value) == {"*"}:
                    pred: ir.Pred = ir.Exists(left, expr.span)
                else:
                    pred = ir.Match(left, ir.MatchKind.WILDCARD, right.value, ctx.ci, expr.span)
                return pred if expr.op == "=" else ir.Not(pred)
            if isinstance(expr.left, Call) and isinstance(right, Bool) and expr.op in ("=", "!="):
                inner = _cidr_pred(expr.left, ctx)
                if inner is not None:
                    positive = right.value == (expr.op == "=")
                    return inner if positive else ir.And((ir.Exists(inner.target), ir.Not(inner)))
            rv = _value(right, ctx)
            ci = ctx.ci and isinstance(rv, ir.Literal) and rv.type is ir.LitType.STRING
            return ir.Compare(left, _CMP[expr.op], rv, ci, expr.span)
    if isinstance(expr, Unary) and expr.op == "not":
        negated = _pred(expr.operand, ctx)
        if isinstance(negated, ir.CidrMatch):
            # incidr on a null address is null, so the negation drops those rows.
            return ir.And((ir.Exists(negated.target), ir.Not(negated)))
        return ir.Not(negated)
    if isinstance(expr, InList):
        target = _value(expr.operand, ctx)
        plain: list[ir.Literal] = []
        others: list[ir.Pred] = []
        for v in expr.values:
            if isinstance(v, Str) and v.quoted and "*" in v.value:
                others.append(ir.Match(target, ir.MatchKind.WILDCARD, v.value, ctx.ci, v.span))
                continue
            lit = _value(v, ctx)
            if not isinstance(lit, ir.Literal):
                raise unsupported("xql.in_values", "in lists must contain literals only", v.span)
            plain.append(lit)
        preds: list[ir.Pred] = []
        if plain:
            ci = ctx.ci and all(p.type is ir.LitType.STRING for p in plain)
            preds.append(ir.InSet(target, tuple(plain), ci, expr.span))
        preds.extend(others)
        result = preds[0] if len(preds) == 1 else ir.Or(tuple(preds))
        return ir.Not(result) if expr.op == "not in" else result
    if isinstance(expr, Call):
        cidr = _cidr_pred(expr, ctx)
        if cidr is not None:
            return cidr
    raise unsupported("xql.condition", "This expression is not supported as a condition", expr.span)


def _cidr_pred(expr: Call, ctx: _Ctx) -> ir.CidrMatch | None:
    """incidr(ip, "a, b"), is_known_private_ipv4(ip)."""
    if expr.name == "incidr6":
        raise unsupported("xql.incidr6", "IPv6 CIDR matching (incidr6) is not converted", expr.span)
    if expr.name == "incidr" and len(expr.args) == 2:
        ranges = expr.args[1]
        if not (isinstance(ranges, Str) and ranges.quoted):
            raise unsupported("xql.cidr", "incidr needs a literal CIDR string", expr.span)
        return ir.CidrMatch(
            _value(expr.args[0], ctx), funcs.cidrs(ranges.value, ranges.span, many=True), expr.span
        )
    if expr.name == "is_known_private_ipv4" and len(expr.args) == 1:
        return ir.CidrMatch(_value(expr.args[0], ctx), ir.PRIVATE_IPV4, expr.span)
    return None


def _value(expr: Expr, ctx: _Ctx) -> ir.Value:
    if isinstance(expr, Name):
        return ctx.scope.ref(expr.value, expr.span)
    if isinstance(expr, Str):
        if not expr.quoted:
            return ir.Literal(expr.value, ir.LitType.ENUM, span=expr.span)
        return ir.Literal(expr.value, ir.LitType.STRING, span=expr.span)
    if isinstance(expr, Num):
        return ir.Literal(expr.value, ir.LitType.NUMBER, span=expr.span)
    if isinstance(expr, Bool):
        return ir.Literal(expr.value, ir.LitType.BOOL, span=expr.span)
    if isinstance(expr, Null):
        return ir.Literal(None, ir.LitType.NULL, span=expr.span)
    if isinstance(expr, Call):
        if expr.name in ("incidr", "incidr6", "is_known_private_ipv4"):
            raise unsupported(
                "xql.boolean_value", "IP tests are converted in filter conditions only", expr.span
            )
        special = _special_value(expr, ctx)
        if special is not None:
            return special
        func = _FUNCS.get(expr.name)
        if func is None:
            raise unsupported("xql.function", "This function is not supported", expr.span)
        many = func in (ir.FuncName.COALESCE, ir.FuncName.CONCAT)
        if (many and not expr.args) or (not many and len(expr.args) != 1):
            raise syntax_error("Wrong number of arguments", expr.span)
        return ir.Func(func, tuple(_value(a, ctx) for a in expr.args), expr.span)
    if isinstance(expr, Binary) and expr.op in ("+", "-", "*", "/"):
        return ir.Arith(expr.op, _value(expr.left, ctx), _value(expr.right, ctx), expr.span)
    raise unsupported("xql.expression", "This expression is not supported", expr.span)


def _special_value(expr: Call, ctx: _Ctx) -> ir.Value | None:
    """if(), to_string(), format_timestamp() and arrayindex()."""
    name, args = expr.name, expr.args
    if name == "if":
        # if(c, v, default) or the chained form if(c1, v1, c2, v2, ..., default)
        if len(args) < 3 or len(args) % 2 == 0:
            raise syntax_error("if() takes condition/value pairs and a default", expr.span)
        branches = tuple(
            (_pred(args[i], ctx), _value(args[i + 1], ctx)) for i in range(0, len(args) - 1, 2)
        )
        return ir.Cond(branches, _value(args[-1], ctx), expr.span)
    if name == "to_string":
        if len(args) != 1:
            raise syntax_error("to_string() takes one value", expr.span)
        return ir.Func(ir.FuncName.TO_STRING, (_value(args[0], ctx),), expr.span)
    if name == "format_timestamp":
        if len(args) != 2 or not isinstance(args[0], Str) or not args[0].quoted:
            raise unsupported(
                "xql.format_timestamp",
                'Only format_timestamp("<format>", <time>) without a time zone is supported',
                expr.span,
            )
        fmt = ir.Literal(check_strftime(args[0].value), ir.LitType.STRING, span=args[0].span)
        return ir.Func(ir.FuncName.FORMAT_TIME, (_value(args[1], ctx), fmt), expr.span)
    func = _func_value(expr, ctx)
    if func is not None:
        return func
    if name == "arrayindex":
        inner = args[0] if args else None
        if (
            isinstance(inner, Call)
            and inner.name == "regextract"
            and len(args) == 2
            and isinstance(args[1], Num)
            and args[1].value == 0
        ):
            # arrayindex(regextract(s, "p(g)"), 0): first match of the capture group.
            if len(inner.args) != 2 or not (
                isinstance(inner.args[1], Str) and inner.args[1].quoted
            ):
                raise unsupported(
                    "xql.regextract", "regextract needs a literal pattern", inner.span
                )
            pattern = funcs.check_single_group(inner.args[1].value, inner.args[1].span)
            return ir.Func(
                ir.FuncName.REGEX_EXTRACT,
                (_value(inner.args[0], ctx), ir.Literal(pattern, ir.LitType.STRING)),
                expr.span,
            )
        if len(args) != 2 or not isinstance(args[1], Num) or not isinstance(args[1].value, int):
            raise unsupported(
                "xql.arrayindex", "Only arrayindex(field, <integer>) is supported", expr.span
            )
        index = ir.Literal(args[1].value, ir.LitType.NUMBER, span=args[1].span)
        return ir.Func(ir.FuncName.ARRAY_INDEX, (_value(args[0], ctx), index), expr.span)
    return None


_XQL_NUMBER = ("to_number", "to_integer", "to_float")


def _func_value(expr: Call, ctx: _Ctx) -> ir.Value | None:
    """replace, replex, trim, json_extract_scalar, to_number, round, arithmetic helpers."""
    name, args = expr.name, expr.args

    def v(i: int) -> ir.Value:
        return _value(args[i], ctx)

    def lit(i: int, what: str) -> str:
        a = args[i]
        if not (isinstance(a, Str) and a.quoted):
            raise unsupported(
                "xql.function_argument", f"The {what} must be a string literal", a.span
            )
        return a.value

    if name == "replace" and len(args) == 3:
        return ir.Func(ir.FuncName.REPLACE, (v(0), v(1), v(2)), expr.span)
    if name == "replex" and len(args) == 3:
        return ir.Func(
            ir.FuncName.REGEX_REPLACE,
            (
                v(0),
                ir.Literal(lit(1, "regex"), ir.LitType.STRING),
                ir.Literal(lit(2, "replacement"), ir.LitType.STRING),
            ),
            expr.span,
        )
    if name == "trim" and len(args) == 1:
        return ir.Func(ir.FuncName.TRIM, (v(0),), expr.span)
    if name in ("json_extract_scalar", "json_extract") and len(args) == 2:
        path = funcs.json_path(lit(1, "JSON path"), args[1].span)
        source = args[0]
        if isinstance(source, Call) and source.name == "to_json_string" and len(source.args) == 1:
            source = source.args[0]
        return ir.Func(
            ir.FuncName.JSON_EXTRACT,
            (_value(source, ctx), ir.Literal(path, ir.LitType.STRING)),
            expr.span,
        )
    if name in _XQL_NUMBER and len(args) == 1:
        return ir.Func(ir.FuncName.TO_NUMBER, (v(0),), expr.span)
    if name == "round" and len(args) == 1:
        return ir.Func(ir.FuncName.ROUND, (v(0),), expr.span)
    ops = {"add": "+", "subtract": "-", "multiply": "*", "divide": "/"}
    if name in ops and len(args) == 2:
        return ir.Arith(ops[name], v(0), v(1), expr.span)
    if name == "regextract":
        raise unsupported(
            "xql.regextract",
            'regextract returns an array; use arrayindex(regextract(s, "(group)"), 0)',
            expr.span,
        )
    return None
