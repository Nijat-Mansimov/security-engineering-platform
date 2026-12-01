"""Syntax, edge-case and limit tests for the three parsers and their lowering."""

from __future__ import annotations

import pytest

from sep_converter.core import ir
from sep_converter.core.diagnostics import DiagnosticBag, QueryError
from sep_converter.core.limits import Limits
from sep_converter.parsers import kql, spl, xql
from sep_converter.registry import DEFAULT_REGISTRY, ParseOptions
from sep_converter.translators import normalize


def lower(dialect: str, text: str, **opts: object) -> ir.Query:
    entry = DEFAULT_REGISTRY.resolve(dialect)
    return entry.to_ir(text, DiagnosticBag(), ParseOptions(**opts))  # type: ignore[arg-type]


def error_code(dialect: str, text: str, **opts: object) -> str:
    with pytest.raises(QueryError) as exc:
        lower(dialect, text, **opts)
    return exc.value.code


# ---------------------------------------------------------------- SPL


def test_spl_boolean_precedence_or_binds_tighter_than_implicit_and() -> None:
    q = lower("splunk:spl", "a=1 b=2 OR c=3")
    pred = q.stages[0]
    assert isinstance(pred, ir.Filter)
    assert isinstance(pred.predicate, ir.And)
    assert isinstance(pred.predicate.items[1], ir.Or)


def test_spl_search_values_are_case_insensitive_and_where_is_case_sensitive() -> None:
    q = lower("splunk:spl", 'x="Abc" | where y=="Def"')
    first, second = q.stages
    assert isinstance(first, ir.Filter) and isinstance(first.predicate, ir.Compare)
    assert first.predicate.case_insensitive is True
    assert isinstance(second, ir.Filter) and isinstance(second.predicate, ir.Compare)
    assert second.predicate.case_insensitive is False


def test_spl_not_equal_requires_field_but_not_does_not() -> None:
    ne = lower("splunk:spl", "x!=1").stages[0]
    neg = lower("splunk:spl", "NOT x=1").stages[0]
    assert isinstance(ne, ir.Filter) and isinstance(ne.predicate, ir.And)
    assert isinstance(ne.predicate.items[0], ir.Exists)
    assert isinstance(neg, ir.Filter) and isinstance(neg.predicate, ir.Not)


def test_spl_selectors_and_time_window_are_lifted() -> None:
    q = lower("splunk:spl", "index=main sourcetype=x earliest=-15m latest=now user=bob")
    assert {(p.field, p.value) for p in q.source.native.predicates} == {
        ("index", "main"),
        ("sourcetype", "x"),
    }
    assert q.time_window == 900
    assert len(q.stages) == 1


def test_spl_sort_without_count_keeps_default_limit() -> None:
    q = lower("splunk:spl", "x=1 | sort - y")
    assert q.stages[-1] == ir.Limit(10_000)
    q0 = lower("splunk:spl", "x=1 | sort 0 -y")
    assert isinstance(q0.stages[-1], ir.Sort)


def test_spl_dedup_after_sort_keeps_first_row() -> None:
    q = lower("splunk:spl", "x=1 | sort 0 y | dedup z")
    assert q.stages[-1] == ir.Dedup((ir.Field("z"),), ir.DedupKeep.FIRST)
    q2 = lower("splunk:spl", "x=1 | dedup z")
    assert q2.stages[-1] == ir.Dedup((ir.Field("z"),), ir.DedupKeep.LATEST)


@pytest.mark.parametrize(
    ("text", "code"),
    [
        ("mimikatz", "unsupported.spl.free_text"),
        ("x=1 | transaction host", "unsupported.spl.command"),
        ("| tstats count from datamodel=Endpoint", "unsupported.spl.command"),
        ("x=1 [search y=2]", "unsupported.spl.subsearch"),
        ("`macro` x=1", "unsupported.spl.macro"),
        ('x=1 | where cidrmatch("10.0.0.0/8::1", y)', "unsupported.ip.cidr"),
        ("x=1 | bin _time bins=10", "unsupported.spl.bin_option"),
        ("x=1 | bin _time", "unsupported.spl.bin_span"),
        ("x=1 | bin _time span=10m AS t", "unsupported.spl.bin_alias"),
        ("x=1 | eval y=mvindex(z, 0, 2)", "unsupported.spl.mvindex_range"),
        ('x=1 | eval y=strftime(_time, "%A")', "unsupported.function.time_format"),
        ('x=1 | where y LIKE "a%"', "unsupported.spl.like"),
        ("x=1 | stats perc95(y)", "unsupported.spl.stats_function"),
        ("earliest=-1d@d x=1", "unsupported.spl.time_modifier"),
        ("(index=a OR index=b) x=1", "unsupported.spl.selector_position"),
        ("x=1 | dedup 2 host", "unsupported.spl.dedup_count"),
        ("x=1 | dedup host sortby -_time", "unsupported.spl.dedup_option"),
        ("x=1 | table *", "unsupported.spl.field_wildcard"),
        ('x="unterminated', "syntax.invalid"),
        ("x=1 | stats count by y | where z > 1", "semantic.field_not_available"),
        ("x=1 | stats count, count", "semantic.duplicate_alias"),
        ("", "syntax.empty"),
    ],
)
def test_spl_rejections(text: str, code: str) -> None:
    assert error_code("splunk:spl", text) == code


def test_spl_error_span_points_at_the_construct() -> None:
    text = "x=1 | transaction host"
    with pytest.raises(QueryError) as exc:
        spl.parse(text)
    span = exc.value.diagnostic.span
    assert span is not None and text[span.start : span.end] == "transaction"


# ---------------------------------------------------------------- KQL


def test_kql_operators_and_case_flags() -> None:
    q = lower(
        "microsoft-sentinel:kql",
        (
            'T | where a == "X" and b =~ "y" and c contains_cs "Z" and d '
            '!contains "w" and e in~ ("p", "q") and f has "t"'
        ),
    )
    f = q.stages[0]
    assert isinstance(f, ir.Filter) and isinstance(f.predicate, ir.And)
    items = f.predicate.items
    assert isinstance(items[0], ir.Compare) and not items[0].case_insensitive
    assert isinstance(items[1], ir.Compare) and items[1].case_insensitive
    assert isinstance(items[2], ir.Match) and not items[2].case_insensitive
    assert isinstance(items[3], ir.Not)
    assert isinstance(items[4], ir.InSet) and items[4].case_insensitive
    assert isinstance(items[5], ir.Match) and items[5].kind is ir.MatchKind.TERM


def test_kql_sort_default_is_descending_and_top_is_sort_plus_limit() -> None:
    q = lower("microsoft-sentinel:kql", "T | sort by x | top 5 by y asc")
    assert q.stages[0] == ir.Sort((ir.SortKey(ir.Field("x"), True),))
    assert q.stages[1] == ir.Sort((ir.SortKey(ir.Field("y"), False),))
    assert q.stages[2] == ir.Limit(5)


def test_kql_leading_ago_becomes_window() -> None:
    q = lower("microsoft-sentinel:kql", "T | where TimeGenerated > ago(2h) and x == 1")
    assert q.time_window == 7200


def test_kql_verbatim_and_escaped_strings() -> None:
    q = lower("microsoft-sentinel:kql", r'T | where a == @"C:\x" and b == "q\"t\\"')
    f = q.stages[0]
    assert isinstance(f, ir.Filter) and isinstance(f.predicate, ir.And)
    values = [
        i.right.value
        for i in f.predicate.items
        if isinstance(i, ir.Compare) and isinstance(i.right, ir.Literal)
    ]
    assert values == ["C:\\x", 'q"t\\']


@pytest.mark.parametrize(
    ("text", "code"),
    [
        ("let x = T | take 1; T", "unsupported.kql.let_tabular"),
        ("T | join (U) on a", "unsupported.kql.operator"),
        ("union T, U", "unsupported.kql.operator"),
        ("T | where a[0] == 1", "unsupported.kql.dynamic_index"),
        ("T | where a between (1 .. 2)", "unsupported.kql.operator_between"),
        ("T | summarize percentile(a, 95)", "unsupported.kql.aggregation"),
        (
            "T | summarize count() by tolower(Account)",
            "unsupported.kql.summarize_by_expression",
        ),
        (
            "T | where TimeGenerated between (ago(2d) .. ago(1d))",
            "unsupported.kql.operator_between",
        ),
        ("T | where x == datetime(2024-01-01)", "unsupported.kql.datetime_literal"),
        ("T | project a | where b == 1", "semantic.field_not_available"),
        ("T | where", "syntax.invalid"),
    ],
)
def test_kql_rejections(text: str, code: str) -> None:
    assert error_code("microsoft-sentinel:kql", text) == code


# ---------------------------------------------------------------- XQL


def test_xql_enum_constants_and_wildcards() -> None:
    q = lower(
        "cortex-xsiam:xql",
        (
            "config case_sensitive = true | dataset = xdr_data | filter "
            'event_type = ENUM.PROCESS and x = "*a*" and y = "b"'
        ),
    )
    f = q.stages[0]
    assert isinstance(f, ir.Filter) and isinstance(f.predicate, ir.And)
    flat = normalize.pred(f.predicate)
    assert isinstance(flat, ir.And)
    enum, wildcard, plain = flat.items
    assert (
        isinstance(enum, ir.Compare)
        and isinstance(enum.right, ir.Literal)
        and enum.right.type is ir.LitType.ENUM
    )
    assert isinstance(wildcard, ir.Match) and wildcard.kind is ir.MatchKind.CONTAINS
    assert isinstance(plain, ir.Compare) and not plain.case_insensitive


def test_xql_plain_strings_do_not_process_escapes_triple_quotes_do() -> None:
    q = lower(
        "cortex-xsiam:xql",
        'config case_sensitive = true | dataset = d | filter a = "C:\\t" and b = """x\\ty"""',
    )
    f = q.stages[0]
    assert isinstance(f, ir.Filter) and isinstance(f.predicate, ir.And)
    values = [
        i.right.value
        for i in f.predicate.items
        if isinstance(i, ir.Compare) and isinstance(i.right, ir.Literal)
    ]
    assert values == ["C:\\t", "x\ty"]


def test_xql_case_sensitivity_option_and_assumption() -> None:
    bag = DiagnosticBag()
    entry = DEFAULT_REGISTRY.resolve("cortex-xsiam:xql")
    q = entry.to_ir('dataset = d | filter a = "X"', bag, ParseOptions())
    assert any(d.code == "xql.case_sensitivity_assumed" for d in bag.items)
    f = q.stages[0]
    assert (
        isinstance(f, ir.Filter)
        and isinstance(f.predicate, ir.Compare)
        and f.predicate.case_insensitive
    )
    q2 = lower("cortex-xsiam:xql", 'dataset = d | filter a = "X"', xql_case_sensitive=True)
    f2 = q2.stages[0]
    assert (
        isinstance(f2, ir.Filter)
        and isinstance(f2.predicate, ir.Compare)
        and not f2.predicate.case_insensitive
    )


def test_xql_null_comparisons() -> None:
    q = lower(
        "cortex-xsiam:xql",
        "config case_sensitive = true | dataset = d | filter a != null and b = null",
    )
    f = q.stages[0]
    assert isinstance(f, ir.Filter) and isinstance(f.predicate, ir.And)
    assert isinstance(f.predicate.items[0], ir.Exists)
    assert isinstance(f.predicate.items[1], ir.Not)


@pytest.mark.parametrize(
    ("text", "code"),
    [
        ("dataset = d | join (dataset = e) as x x.a = a", "unsupported.xql.stage"),
        ("dataset = d | windowcomp count() as c", "unsupported.xql.stage"),
        ("dataset in (a, b)", "unsupported.xql.multi_dataset"),
        (
            'config timeframe between "1d" and "now" | dataset = d',
            "unsupported.xql.timeframe_between",
        ),
        ("config timeframe = 1mo | dataset = d", "unsupported.xql.timeframe_unit"),
        ('dataset = d | filter incidr6(ip, "::1/128") = true', "unsupported.xql.incidr6"),
        ('dataset = d | filter a contains "x*y"', "unsupported.xql.contains_wildcard"),
        ("dataset = d | dedup a by desc b", "unsupported.xql.dedup_order"),
        ("dataset = d | comp median(a) as m", "unsupported.xql.aggregation"),
        ("filter a = 1", "syntax.invalid"),
    ],
)
def test_xql_rejections(text: str, code: str) -> None:
    assert error_code("cortex-xsiam:xql", text, xql_case_sensitive=True) == code


# ---------------------------------------------------------------- limits (untrusted input)


@pytest.mark.parametrize("dialect", ["splunk:spl", "microsoft-sentinel:kql", "cortex-xsiam:xql"])
def test_deep_nesting_is_bounded(dialect: str) -> None:
    depth = 200
    if dialect == "splunk:spl":
        text = "(" * depth + "x=1" + ")" * depth
    elif dialect == "microsoft-sentinel:kql":
        text = "T | where " + "(" * depth + "x == 1" + ")" * depth
    else:
        text = "dataset = d | filter " + "(" * depth + "x = 1" + ")" * depth
    assert error_code(dialect, text, xql_case_sensitive=True) == "limits.too_deep"


def test_query_size_and_token_limits() -> None:
    with pytest.raises(QueryError) as exc:
        spl.parse("x=1 " * 30_000)
    assert exc.value.code in ("limits.query_too_long", "limits.too_many_tokens")
    small = Limits(max_tokens=10)
    with pytest.raises(QueryError) as exc2:
        kql.parse("T | where a == 1 and b == 2 and c == 3", small)
    assert exc2.value.code == "limits.too_many_tokens"
    with pytest.raises(QueryError) as exc3:
        xql.parse("dataset = d | filter a = 1\x00")
    assert exc3.value.code == "syntax.invalid_character"


def test_long_in_list_is_bounded() -> None:
    values = ", ".join(f'"v{i}"' for i in range(1_200))
    assert (
        error_code("microsoft-sentinel:kql", f"T | where a in ({values})")
        == "limits.too_many_items"
    )
