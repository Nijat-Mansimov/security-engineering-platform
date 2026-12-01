"""Semantics-preserving IR normalisation and a canonical fingerprint.

Normalisation picks one spelling for equivalent constructs (``*abc*`` ->
contains, ``lower(f) == "x"`` -> case-insensitive equality, nested ``and`` ->
flat), so that round-trip validation and golden tests compare meaning, not
syntax. Every rewrite here must be exactly equivalent.
"""

from __future__ import annotations

import re
from dataclasses import replace

from sep_converter.core import ir
from sep_converter.core.patterns import anchored_regex_to_wildcard, classify_wildcard, regex_literal

_SUBSTRING_RE = re.compile(r"\(\?s\)\^\.\{(\d+)\}\((?:\.\{0,(\d+)\}|\.\*)\)")


def _has_case(text: str) -> bool:
    return text.lower() != text.upper()


def _fold_lower(value: ir.Value, literal_ok: bool) -> ir.Value | None:
    """``lower(x)`` compared with lower-case literal(s) -> ``x`` compared case-insensitively."""
    if (
        isinstance(value, ir.Func)
        and value.name is ir.FuncName.LOWER
        and len(value.args) == 1
        and literal_ok
    ):
        return value.args[0]
    return None


def _tested_values(p: ir.Pred) -> list[ir.Value]:
    if isinstance(p, ir.Compare) and p.op is ir.CmpOp.EQ:
        return [p.left]
    if isinstance(p, ir.Match | ir.InSet | ir.CidrMatch):
        return [p.target]
    return []


def pred(p: ir.Pred) -> ir.Pred:
    if isinstance(p, ir.And | ir.Or):
        cls = type(p)
        items: list[ir.Pred] = []
        for item in p.items:
            n = pred(item)
            for part in n.items if isinstance(n, cls) else (n,):
                if part not in items:  # 'a and a' == 'a'
                    items.append(part)
        if cls is ir.Or:
            # 'ip in A or ip in B'  ==  'ip in (A, B)'
            merged: list[ir.Pred] = []
            for cand in items:
                prev = next(
                    (
                        k
                        for k, m in enumerate(merged)
                        if isinstance(m, ir.CidrMatch)
                        and isinstance(cand, ir.CidrMatch)
                        and m.target == cand.target
                    ),
                    None,
                )
                if prev is None:
                    merged.append(cand)
                else:
                    first = merged[prev]
                    assert isinstance(first, ir.CidrMatch) and isinstance(cand, ir.CidrMatch)
                    cidrs = tuple(dict.fromkeys((*first.cidrs, *cand.cidrs)))
                    merged[prev] = ir.CidrMatch(first.target, cidrs, first.span)
            items = merged
        if cls is ir.Or and len(items) == 2:
            # 'isnull(f) OR NOT f = v'  ==  'NOT f = v' (NOT-equal keeps rows without a value)
            for a, b in (items, items[::-1]):
                if not (isinstance(a, ir.Not) and isinstance(a.item, ir.Exists)):
                    continue
                x = a.item.target
                # 'isnull(x) OR NOT p(x)'  ==  'NOT p(x)'
                if isinstance(b, ir.Not) and x in _tested_values(b.item):
                    return b
                # 'isnull(x) OR (exists(x) AND NOT p(x))'  ==  'NOT p(x)'
                if (
                    isinstance(b, ir.And)
                    and len(b.items) == 2
                    and isinstance(b.items[0], ir.Exists)
                    and b.items[0].target == x
                    and isinstance(b.items[1], ir.Not)
                    and x in _tested_values(b.items[1].item)
                ):
                    return b.items[1]
        return items[0] if len(items) == 1 else cls(tuple(items))
    if isinstance(p, ir.Not):
        inner = pred(p.item)
        if isinstance(inner, ir.Not):
            return inner.item
        return ir.Not(inner)
    if isinstance(p, ir.Match):
        return _match(p)
    if isinstance(p, ir.Compare):
        return _compare(p)
    if isinstance(p, ir.InSet):
        target, ci = p.target, p.case_insensitive
        texts = [
            v.value for v in p.values if v.type is ir.LitType.STRING and isinstance(v.value, str)
        ]
        if len(texts) != len(p.values):
            ci = False
        else:
            if not ci and all(t == t.lower() for t in texts):
                folded = _fold_lower(target, True)
                if folded is not None:
                    target, ci = folded, True
            if not any(_has_case(t) for t in texts):
                ci = True
        if len(p.values) == 1:
            return _compare(ir.Compare(target, ir.CmpOp.EQ, p.values[0], ci, p.span))
        return ir.InSet(target, p.values, ci, p.span)
    return p


def _compare(p: ir.Compare) -> ir.Pred:
    left, right, ci = p.left, p.right, p.case_insensitive
    if isinstance(left, ir.Literal) and not isinstance(right, ir.Literal):
        flip = {
            ir.CmpOp.LT: ir.CmpOp.GT,
            ir.CmpOp.LE: ir.CmpOp.GE,
            ir.CmpOp.GT: ir.CmpOp.LT,
            ir.CmpOp.GE: ir.CmpOp.LE,
        }
        left, right = right, left
        p = replace(p, op=flip.get(p.op, p.op))
    if (
        isinstance(right, ir.Literal)
        and right.type is ir.LitType.STRING
        and isinstance(right.value, str)
    ):
        if not ci and p.op in (ir.CmpOp.EQ, ir.CmpOp.NE) and right.value == right.value.lower():
            folded = _fold_lower(left, True)
            if folded is not None:
                left, ci = folded, True
        if not _has_case(right.value):
            ci = True
    elif isinstance(right, ir.Literal):
        ci = False
    if p.op is ir.CmpOp.NE:
        return ir.Not(ir.Compare(left, ir.CmpOp.EQ, right, ci, p.span))
    return ir.Compare(left, p.op, right, ci, p.span)


def _match(p: ir.Match) -> ir.Pred:
    kind, pattern, ci, target = p.kind, p.pattern, p.case_insensitive, p.target
    if not ci and pattern == pattern.lower():
        folded = _fold_lower(target, True)
        if folded is not None:
            target, ci = folded, True
    if kind is ir.MatchKind.REGEX:
        wildcard = anchored_regex_to_wildcard(pattern)
        if wildcard is not None:
            kind, pattern = ir.MatchKind.WILDCARD, wildcard
        else:
            literal = regex_literal(pattern)
            starts = regex_literal(pattern[1:]) if pattern.startswith("^") else None
            ends = (
                regex_literal(pattern[:-1])
                if pattern.endswith("$") and not pattern.endswith("\\$")
                else None
            )
            if literal is not None and "*" not in literal:
                kind, pattern = ir.MatchKind.CONTAINS, literal
            elif starts is not None and "*" not in starts:
                kind, pattern = ir.MatchKind.STARTSWITH, starts
            elif ends is not None and "*" not in ends:
                kind, pattern = ir.MatchKind.ENDSWITH, ends
    if kind is ir.MatchKind.WILDCARD:
        form, literal = classify_wildcard(pattern)
        if form == "exists":
            return ir.Exists(target, p.span)
        if form == "eq":
            lit = ir.Literal(literal, ir.LitType.STRING)
            return _compare(ir.Compare(target, ir.CmpOp.EQ, lit, ci, p.span))
        if form != "wildcard":
            kind, pattern = ir.MatchKind(form), literal
    if kind is not ir.MatchKind.REGEX and not _has_case(pattern):
        ci = True
    return ir.Match(target, kind, pattern, ci, p.span)


def value(v: ir.Value) -> ir.Value:
    """Normalises conditions inside values; nested defaults flatten into one branch list."""
    if isinstance(v, ir.Cond):
        branches = [(pred(c), value(r)) for c, r in v.branches]
        default = value(v.default)
        while isinstance(default, ir.Cond):
            branches.extend(default.branches)
            default = default.default
        return ir.Cond(tuple(branches), default, v.span)
    if isinstance(v, ir.Func):
        args = tuple(value(a) for a in v.args)
        # to_string(json_extract(...)): the extraction already yields a string.
        if (
            v.name is ir.FuncName.TO_STRING
            and len(args) == 1
            and isinstance(args[0], ir.Func)
            and args[0].name is ir.FuncName.JSON_EXTRACT
        ):
            return args[0]
        # XQL substring idiom: regextract(s, "(?s)^.{N}(.{0,M})") -> substring(s, N, M).
        if v.name is ir.FuncName.REGEX_EXTRACT and isinstance(args[1], ir.Literal):
            m = _SUBSTRING_RE.fullmatch(str(args[1].value))
            if m:
                rest: tuple[ir.Value, ...] = (
                    (ir.Literal(int(m.group(2)), ir.LitType.NUMBER),) if m.group(2) else ()
                )
                return ir.Func(
                    ir.FuncName.SUBSTRING,
                    (args[0], ir.Literal(int(m.group(1)), ir.LitType.NUMBER), *rest),
                    v.span,
                )
        # Whitespace trim written as a regex replace (SPL) is trim().
        if (
            v.name is ir.FuncName.REGEX_REPLACE
            and isinstance(args[1], ir.Literal)
            and args[1].value in (r"^\s+|\s+$", r"^\s*|\s*$")
            and isinstance(args[2], ir.Literal)
            and args[2].value == ""
        ):
            return ir.Func(ir.FuncName.TRIM, (args[0],), v.span)
        return ir.Func(v.name, args, v.span)
    if isinstance(v, ir.Arith):
        return ir.Arith(v.op, value(v.left), value(v.right), v.span)
    return v


def query(q: ir.Query) -> ir.Query:
    stages: list[ir.Stage] = []
    for stage in q.stages:
        if isinstance(stage, ir.Assign):
            stage = ir.Assign(tuple((n, value(v)) for n, v in stage.items))
        if isinstance(stage, ir.Filter):
            p = pred(stage.predicate)
            if stages and isinstance(stages[-1], ir.Filter):
                p = pred(ir.And((stages[-1].predicate, p)))
                stages[-1] = ir.Filter(p)
            else:
                stages.append(ir.Filter(p))
            continue
        if (
            isinstance(stage, ir.ProjectAway)
            and stages
            and isinstance(stages[-1], ir.Aggregate)
            and stages[-1].aggs
            and {f.name for f in stage.fields} == {a.alias for a in stages[-1].aggs}
            and all(a.func is ir.AggFunc.COUNT for a in stages[-1].aggs)
        ):
            # 'stats count by a b | fields - count'  ==  distinct a, b
            stages[-1] = ir.Aggregate((), stages[-1].by)
            continue
        if isinstance(stage, ir.Assign) and not stage.items:
            continue
        if (
            isinstance(stage, ir.ProjectAway)
            and stages
            and isinstance(stages[-1], ir.Assign)
            and all(isinstance(v, ir.Field) for _, v in stages[-1].items)
            and [v.name for _, v in stages[-1].items if isinstance(v, ir.Field)]
            == [f.name for f in stage.fields]
        ):
            # 'alter new = old | fields - old'  ==  rename old AS new
            prev = stages[-1]
            stages[-1] = ir.Rename(tuple((v, n) for n, v in prev.items if isinstance(v, ir.Field)))
            continue
        stages.append(stage)
    return ir.Query(q.source, tuple(_fold_conditional_aggs(stages)), q.time_window)


_FOLDABLE = {
    ir.AggFunc.COUNT_NONNULL,
    ir.AggFunc.DISTINCT_COUNT,
    ir.AggFunc.DISTINCT_COUNT_APPROX,
    ir.AggFunc.SUM,
    ir.AggFunc.AVG,
    ir.AggFunc.MIN,
    ir.AggFunc.MAX,
    ir.AggFunc.VALUES,
}


def _null_default_branch(v: ir.Value) -> tuple[ir.Pred, ir.Value] | None:
    if (
        isinstance(v, ir.Cond)
        and len(v.branches) == 1
        and isinstance(v.default, ir.Literal)
        and v.default.type is ir.LitType.NULL
    ):
        return v.branches[0]
    return None


def _stage_reads(stage: ir.Stage, name: str) -> bool:
    """Whether a stage reads the derived column ``name`` outside aggregation fields."""
    fields: list[ir.Field] = []
    if isinstance(stage, ir.Filter):
        fields = ir.fields_in_pred(stage.predicate)
    elif isinstance(stage, ir.Assign):
        fields = [f for _, v in stage.items for f in ir.fields_in_value(v)]
    elif isinstance(stage, ir.Project | ir.ProjectAway):
        fields = list(stage.fields)
    elif isinstance(stage, ir.Rename):
        fields = [f for f, _ in stage.pairs]
    elif isinstance(stage, ir.Aggregate):
        fields = list(stage.by) + [
            f for a in stage.aggs if a.where is not None for f in ir.fields_in_pred(a.where)
        ]
    elif isinstance(stage, ir.Sort):
        fields = [k.field for k in stage.keys]
    elif isinstance(stage, ir.Dedup):
        fields = list(stage.fields)
    elif isinstance(stage, ir.Bin):
        fields = [stage.field]
    return any(f.name == name for f in fields)


def _fold_conditional_aggs(stages: list[ir.Stage]) -> list[ir.Stage]:
    """``alter d = if(c, v, null) | comp f(d)`` == ``comp f(v) where c`` when d is used only there.

    v must be a column (or, for count, any non-null literal).
    """
    out = list(stages)
    i = 0
    while i < len(out):
        stage = out[i]
        if not isinstance(stage, ir.Assign):
            i += 1
            continue
        changed = False
        for name, value in stage.items:
            branch = _null_default_branch(value)
            if branch is None:
                continue
            cond, result = branch
            # The next aggregation must be the only reader of `name`.
            j = i + 1
            ok = True
            while j < len(out) and not isinstance(out[j], ir.Aggregate):
                nxt = out[j]
                if _stage_reads(nxt, name) or (
                    isinstance(nxt, ir.Assign) and any(n == name for n, _ in nxt.items)
                ):
                    ok = False
                    break
                j += 1
            others = [v for n, v in stage.items if n != name]
            if (
                not ok
                or j >= len(out)
                or any(f.name == name for v in others for f in ir.fields_in_value(v))
                or _stage_reads(out[j], name)
            ):
                continue
            agg_stage = out[j]
            assert isinstance(agg_stage, ir.Aggregate)
            uses = [a for a in agg_stage.aggs if a.field is not None and a.field.name == name]
            if not uses or any(a.func not in _FOLDABLE or a.where is not None for a in uses):
                continue
            literal = isinstance(result, ir.Literal) and result.type is not ir.LitType.NULL
            if not isinstance(result, ir.Field) and not (
                literal and all(a.func is ir.AggFunc.COUNT_NONNULL for a in uses)
            ):
                continue
            new_aggs = []
            for a in agg_stage.aggs:
                if a.field is not None and a.field.name == name:
                    if isinstance(result, ir.Field):
                        new_aggs.append(ir.Agg(a.func, result, a.alias, pred(cond)))
                    else:
                        new_aggs.append(ir.Agg(ir.AggFunc.COUNT, None, a.alias, pred(cond)))
                else:
                    new_aggs.append(a)
            out[j] = ir.Aggregate(tuple(new_aggs), agg_stage.by)
            remaining = tuple((n, v) for n, v in stage.items if n != name)
            if remaining:
                out[i] = ir.Assign(remaining)
            else:
                out.pop(i)
            changed = True
            break
        if not changed:
            i += 1
    return out


# ---------------------------------------------------------------- fingerprint


def _v(value: ir.Value) -> str:
    if isinstance(value, ir.Field):
        return f"${value.name}"
    if isinstance(value, ir.Literal):
        if value.type in (ir.LitType.STRING, ir.LitType.NUMBER, ir.LitType.ENUM):
            text = str(value.value)
            if isinstance(value.value, float) and value.value.is_integer():
                text = str(int(value.value))
            return repr(text)
        return str(value.value).lower()
    if isinstance(value, ir.Func):
        return f"{value.name.value}({','.join(_v(a) for a in value.args)})"
    if isinstance(value, ir.Cond):
        branches = ",".join(f"{_p(c)}->{_v(r)}" for c, r in value.branches)
        return f"cond({branches};{_v(value.default)})"
    return f"({_v(value.left)}{value.op}{_v(value.right)})"


def _p(p: ir.Pred) -> str:
    if isinstance(p, ir.And):
        return "and(" + ",".join(sorted(_p(i) for i in p.items)) + ")"
    if isinstance(p, ir.Or):
        return "or(" + ",".join(sorted(_p(i) for i in p.items)) + ")"
    if isinstance(p, ir.Not):
        return f"not({_p(p.item)})"
    if isinstance(p, ir.Compare):
        return f"{p.op.value}{'~' if p.case_insensitive else ''}({_v(p.left)},{_v(p.right)})"
    if isinstance(p, ir.Match):
        return f"{p.kind.value}{'~' if p.case_insensitive else ''}({_v(p.target)},{p.pattern!r})"
    if isinstance(p, ir.InSet):
        values = ",".join(sorted(_v(v) for v in p.values))
        return f"in{'~' if p.case_insensitive else ''}({_v(p.target)},[{values}])"
    if isinstance(p, ir.CidrMatch):
        return f"cidr({_v(p.target)},[{','.join(sorted(p.cidrs))}])"
    return f"exists({_v(p.target)})"


def _agg_name(func: ir.AggFunc) -> str:
    if func is ir.AggFunc.DISTINCT_COUNT_APPROX:
        return ir.AggFunc.DISTINCT_COUNT.value
    return func.value


def _s(stage: ir.Stage) -> str:
    if isinstance(stage, ir.Filter):
        return f"filter {_p(stage.predicate)}"
    if isinstance(stage, ir.Project):
        return "project " + ",".join(f.name for f in stage.fields)
    if isinstance(stage, ir.ProjectAway):
        return "drop " + ",".join(sorted(f.name for f in stage.fields))
    if isinstance(stage, ir.Rename):
        return "rename " + ",".join(f"{f.name}>{n}" for f, n in stage.pairs)
    if isinstance(stage, ir.Assign):
        return "assign " + ",".join(f"{n}={_v(v)}" for n, v in stage.items)
    if isinstance(stage, ir.Aggregate):
        # An estimated distinct count converted to an exact one counts as the same aggregation.
        aggs = ",".join(
            f"{a.alias}={_agg_name(a.func)}({a.field.name if a.field else ''})"
            + (f"[{_p(pred(a.where))}]" if a.where is not None else "")
            for a in stage.aggs
        )
        return f"agg [{aggs}] by " + ",".join(f.name for f in stage.by)
    if isinstance(stage, ir.Sort):
        return "sort " + ",".join(
            f"{'-' if k.descending else '+'}{k.field.name}" for k in stage.keys
        )
    if isinstance(stage, ir.Limit):
        return f"limit {stage.count}"
    if isinstance(stage, ir.Bin):
        return f"bin {stage.field.name} {stage.seconds}"
    return f"dedup[{stage.keep.value}] " + ",".join(f.name for f in stage.fields)


def fingerprint(q: ir.Query) -> str:
    """Canonical text form of a (normalised) query, used for round-trip checks."""
    lines = [f"source {q.source.logical or q.source.native}", f"window {q.time_window}"]
    lines.extend(_s(s) for s in query(q).stages)
    return "\n".join(lines)
