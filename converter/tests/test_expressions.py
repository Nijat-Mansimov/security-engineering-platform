"""Conditional values, bin, time formatting, multi-value index and LIKE across dialects."""

from __future__ import annotations

import pytest

from sep_converter.core import ir
from sep_converter.core.diagnostics import QueryError
from sep_converter.core.timefmt import kql_to_strftime, like_to_regex, strftime_to_kql
from sep_converter.engine import ConversionEngine, ConversionRequest, Mode
from sep_converter.registry import ParseOptions

ENGINE = ConversionEngine()
KQL = "microsoft-sentinel:kql"
SPL = "splunk:spl"
XQL = "cortex-xsiam:xql"

SPL_QUERY = (
    'tag=process tag=report | eval is_fail=if(process_name="cmd.exe", 1, 0), '
    'kind=case(process_id>10, "big", process_id>5, "mid", true(), "small"), '
    't=strftime(_time, "%Y-%m-%d %H:%M:%S"), s=tostring(process_id) '
    '| where like(process, "%-enc%") | bin _time span=10m '
    "| stats sum(is_fail) AS fails BY _time, dest"
)


def convert(source: str, target: str, query: str, mode: Mode = Mode.STRICT) -> dict[str, object]:
    options = ParseOptions(xql_case_sensitive=True)
    return ENGINE.convert(ConversionRequest(source, target, query, mode, options)).to_dict()


@pytest.mark.parametrize("target", [XQL, KQL])
def test_spl_constructs_convert_and_verify(target: str) -> None:
    result = convert(SPL, target, SPL_QUERY)
    assert result["status"] == "succeeded", result.get("error")
    validation = result["validation"]
    assert isinstance(validation, dict) and validation["roundTripEquivalent"] is True


def test_xql_output_uses_nested_if_and_bin_stage() -> None:
    query = str(convert(SPL, XQL, SPL_QUERY)["query"])
    assert 'kind = if(action_process_os_pid > 10, "big", if(action_process_os_pid > 5' in query
    assert 'format_timestamp("%Y-%m-%d %H:%M:%S", _time)' in query
    assert "| bin _time span = 10m" in query
    assert "to_string(action_process_os_pid)" in query


def test_kql_output_uses_iff_case_and_bin() -> None:
    query = str(convert(SPL, KQL, SPL_QUERY)["query"])
    assert 'iff(FileName == "cmd.exe", 1, 0)' in query
    assert 'case(ProcessId > 10, "big", ProcessId > 5, "mid", "small")' in query
    assert 'format_datetime(TimeGenerated, "yyyy-MM-dd HH:mm:ss")' in query
    assert "| extend TimeGenerated = bin(TimeGenerated, 10m)" in query


@pytest.mark.parametrize("source", [XQL, KQL])
def test_round_trip_back_to_spl(source: str) -> None:
    intermediate = str(convert(SPL, source, SPL_QUERY)["query"])
    back = convert(source, SPL, intermediate)
    assert back["status"] == "succeeded", back.get("error")
    text = str(back["query"])
    assert 'case(process_id>10, "big", process_id>5, "mid", true(), "small")' in text
    assert "bin _time span=10m" in text


def test_spl_case_without_default_is_null() -> None:
    from sep_converter.core.diagnostics import DiagnosticBag
    from sep_converter.parsers import spl
    from sep_converter.translators import lower_spl

    q = lower_spl.lower(spl.parse('x=1 | eval y=case(a=1, "one")'), DiagnosticBag())
    assign = q.stages[-1]
    assert isinstance(assign, ir.Assign)
    cond = assign.items[0][1]
    assert isinstance(cond, ir.Cond)
    assert cond.default == ir.Literal(None, ir.LitType.NULL)


def test_like_is_an_anchored_case_sensitive_match() -> None:
    assert like_to_regex("a%b_c.") == r"^a.*b.c\.$"
    result = convert(SPL, XQL, 'tag=process tag=report | where like(process, "%-enc%")')
    assert 'contains "-enc"' in str(result["query"])


def test_time_format_tokens_are_converted_exactly() -> None:
    assert strftime_to_kql("%Y-%m-%dT%H:%M:%S") == "yyyy-MM-ddTHH:mm:ss"
    assert kql_to_strftime("yyyy/MM/dd HH:mm") == "%Y/%m/%d %H:%M"
    with pytest.raises(QueryError):
        strftime_to_kql("%A %B")
    with pytest.raises(QueryError):
        kql_to_strftime("dddd")


def test_multi_value_index_on_single_valued_target_field_is_dropped() -> None:
    # Every profile field is single-valued in KQL/XQL: mvindex(f, -1) is the value itself.
    for target, expected in (
        (KQL, "u = InitiatingProcessFileName"),
        (XQL, "u = actor_process_image_name"),
    ):
        result = convert(
            SPL, target, "tag=process tag=report | eval u=mvindex(parent_process_name, -1)"
        )
        assert expected in str(result["query"])
        differences = result["semanticDifferences"]
        assert isinstance(differences, list)
        assert any(d["code"] == "mapping.single_value" for d in differences)


def test_multi_value_index_of_unmapped_field_is_refused_for_kql() -> None:
    result = convert(
        SPL, KQL, "tag=process tag=report | eval u=mvindex(custom_mv, 1)", mode=Mode.ASSISTED
    )
    error = result["error"]
    assert isinstance(error, dict) and error["code"] == "unsupported.kql.array_index"


def test_xql_bin_options_other_than_span_are_refused() -> None:
    result = convert(XQL, SPL, "dataset = xdr_data | bin _time span = 1h timeshift = 10")
    error = result["error"]
    assert isinstance(error, dict) and error["code"] == "unsupported.xql.bin_option"


@pytest.mark.parametrize(
    "selector",
    [
        'sourcetype="WinEventLog:Security"',
        'sourcetype="XmlWinEventLog:Security"',
        'sourcetype IN ("WinEventLog:Security", "XmlWinEventLog:Security")',
        'index=wineventlog source="WinEventLog:Security"',
    ],
)
def test_windows_security_selector_variants(selector: str) -> None:
    result = convert(SPL, XQL, f"{selector} EventCode=4625 | stats count BY ComputerName")
    assert result["status"] in ("succeeded", "succeeded_with_warnings"), result.get("error")
    assert "dataset = microsoft_windows_raw" in str(result["query"])


def test_brute_force_detection_with_bin_and_case_converts_best_effort() -> None:
    query = """index=wineventlog sourcetype IN ("WinEventLog:Security", "XmlWinEventLog:Security") \
EventCode IN (4624, 4625) earliest=-1h latest=now
| eval user = lower(coalesce(TargetUserName, mvindex(Account_Name, -1))),
       logon_type = tostring(Logon_Type)
| where in(logon_type, "2", "3", "10") AND isnotnull(user) AND NOT like(user, "%$")
| eval is_fail = if(EventCode=4625, 1, 0), fail_user = if(EventCode=4625, user, null())
| bin _time span=10m
| stats sum(is_fail) as failed_count, dc(fail_user) as users, min(_time) as first_seen by _time
| where failed_count >= 10
| eval detection = case(users >= 5, "Password Spraying", true(), "Brute Force"),
       first_seen = strftime(first_seen, "%Y-%m-%d %H:%M:%S")
| sort - failed_count"""
    result = convert(SPL, XQL, query, Mode.BEST_EFFORT)
    assert result["status"] == "succeeded_with_warnings", result.get("error")
    text = str(result["query"])
    assert "| bin _time span = 10m" in text
    assert 'if(users >= 5, "Password Spraying", "Brute Force")' in text
    validation = result["validation"]
    assert isinstance(validation, dict) and validation["roundTripEquivalent"] is True
