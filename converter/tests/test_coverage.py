# ruff: noqa: E501  (test queries are kept on one line for readability)
"""Coverage of the extended dialect subset and mapping profile (2026.11.2).

Every case checks the generated text AND that strict mode verified the round
trip, so a construct is only "supported" when its meaning survives.
"""

from __future__ import annotations

import pytest

from sep_converter.engine import ConversionEngine, ConversionRequest, ConversionResult, Mode, Status
from sep_converter.registry import ParseOptions

ENGINE = ConversionEngine()
SPL, KQL, XQL = "splunk:spl", "microsoft-sentinel:kql", "cortex-xsiam:xql"


def convert(source: str, target: str, query: str, mode: Mode = Mode.STRICT) -> ConversionResult:
    options = ParseOptions(xql_case_sensitive=False) if source == XQL else ParseOptions()
    return ENGINE.convert(ConversionRequest(source, target, query, mode, options))


def ok(source: str, target: str, query: str, *fragments: str, mode: Mode = Mode.STRICT) -> str:
    r = convert(source, target, query, mode)
    assert r.query is not None, (r.error, r.warnings)
    assert r.validation.syntax_valid is True
    assert r.validation.roundtrip_equivalent is True, r.validation.diagnostics
    for fragment in fragments:
        assert fragment in r.query, (fragment, r.query)
    return str(r.query)


# ------------------------------------------------------------------ data sources


@pytest.mark.parametrize(
    ("query", "kql_table"),
    [
        (
            'dataset = xdr_data | filter event_type = ENUM.PROCESS and action_process_image_name = "a.exe"',
            "DeviceProcessEvents",
        ),
        (
            'preset = xdr_process | filter action_process_image_name = "a.exe"',
            "DeviceProcessEvents",
        ),
        ('preset = xdr_file | filter action_file_name = "a.ps1"', "DeviceFileEvents"),
        (
            'dataset = xdr_data | filter event_type = REGISTRY and action_registry_value_name = "x"',
            "DeviceRegistryEvents",
        ),
        (
            'dataset = xdr_data | filter event_type = LOAD_IMAGE and action_module_path contains "temp"',
            "DeviceImageLoadEvents",
        ),
    ],
)
def test_xql_sources_and_read_forms(query: str, kql_table: str) -> None:
    ok(XQL, KQL, query, kql_table)


def test_process_form_without_sub_type_is_reported() -> None:
    r = convert(
        XQL,
        KQL,
        'dataset = xdr_data | filter event_type = PROCESS and action_process_image_name = "lsass.exe"',
    )
    assert r.status is Status.SUCCEEDED
    assert any(
        d.code == "mapping.source_form" and d.severity == "info" for d in r.semantic_differences
    )


@pytest.mark.parametrize(
    "selector",
    [
        'source="XmlWinEventLog:Security"',
        'source="WinEventLog:Security"',
        'sourcetype="XmlWinEventLog" source="XmlWinEventLog:Security"',
        'index=wineventlog sourcetype="WinEventLog:Security"',
    ],
)
def test_windows_security_selectors(selector: str) -> None:
    ok(
        SPL,
        KQL,
        f"{selector} EventCode=4625 | stats count by TargetUserName",
        "SecurityEvent",
        "EventID == 4625",
    )


def test_index_only_selector_is_an_explicit_assumption() -> None:
    q = "index=windows EventCode=4625 | stats count by TargetUserName"
    strict = convert(SPL, KQL, q)
    assert strict.error is not None and strict.error.code == "strict.lossy_mapping"
    assert "index=windows" in strict.error.message
    assert convert(SPL, KQL, q, Mode.BEST_EFFORT).query is not None


def test_classic_windows_field_names_are_read_as_xml_names() -> None:
    q = 'source="WinEventLog:Security" EventCode=4625 Logon_Type=3 | stats dc(Source_Network_Address) AS s BY Workstation_Name'
    ok(SPL, XQL, q, "LogonType = 3", "count_distinct(IpAddress)", "by WorkstationName")


def test_sysmon_events_map_to_edr_sources() -> None:
    q = 'source="XmlWinEventLog:Microsoft-Windows-Sysmon/Operational" EventCode=1 Image="*\\\\certutil.exe" | table _time CommandLine'
    ok(
        SPL,
        KQL,
        q,
        "DeviceProcessEvents",
        'FolderPath endswith @"\\certutil.exe"',
        "ProcessCommandLine",
    )


def test_unknown_source_passes_through_in_assisted_mode() -> None:
    q = 'dataset = endpoints | filter endpoint_name = "PC1" | fields endpoint_name'
    assert convert(XQL, KQL, q).error.code == "mapping.source_unmapped"  # type: ignore[union-attr]
    r = convert(XQL, KQL, q, Mode.ASSISTED)
    assert r.query is not None and r.query.startswith("endpoints\n")
    assert r.review_required


def test_strict_errors_name_the_fields() -> None:
    r = convert(
        XQL,
        KQL,
        'dataset = xdr_data | filter event_type = PROCESS and causality_actor_process_image_name = "winword.exe"',
    )
    assert r.error is not None and "'causality.name'" in r.error.message


# ------------------------------------------------------------------ functions


def test_string_functions_round_trip_across_dialects() -> None:
    # SPL replace() takes a regex: an escaped literal becomes a plain string replace.
    q = 'tag=process tag=report | eval a=replace(process_name, "\\.exe", ""), b=substr(process, 1, 20), d=tonumber(process_id), e=round(process_id)'
    ok(
        SPL,
        KQL,
        q,
        'replace_string(FileName, ".exe", "")',
        "substring(ProcessCommandLine, 0, 20)",
        "todouble(",
        "round(",
    )
    ok(SPL, XQL, q, 'replace(action_process_image_name, ".exe", "")', "to_number(", "round(")
    # ...an unescaped '.' is a regex wildcard and stays a regex replace.
    ok(
        SPL,
        KQL,
        'tag=process tag=report | eval a=replace(process_name, ".exe", "")',
        'replace_regex(FileName, ".exe", "")',
    )
    # SPL trim() removes spaces and tabs only.
    ok(
        SPL,
        XQL,
        "tag=process tag=report | eval c=trim(process_name)",
        "replex(action_process_image_name, ",
        "[ \\t]+$",
    )


def test_regex_replace_and_extract() -> None:
    q = r'DeviceProcessEvents | extend exe = replace_regex(FolderPath, @"^.*\\", ""), b = extract(@"-enc\s+(\S+)", 1, ProcessCommandLine)'
    ok(
        KQL,
        XQL,
        q,
        "replex(action_process_image_path",
        "arrayindex(regextract(action_process_image_command_line",
    )
    ok(KQL, SPL, q, "replace(process_path", "if(match(process")


def test_rex_command_becomes_regex_extraction() -> None:
    q = 'tag=process tag=report | rex field=process "-enc\\s+(?<b64>\\S+)" | table b64'
    ok(SPL, KQL, q, 'extend b64 = extract(@"-enc\\s+(\\S+)", 1, ProcessCommandLine)')


def test_json_extraction() -> None:
    q = "DeviceProcessEvents | extend x = tostring(parse_json(AdditionalFields).Foo.Bar)"
    out = ok(KQL, XQL, q, mode=Mode.ASSISTED)
    assert 'json_extract_scalar(AdditionalFields, "$.Foo.Bar")' in out
    ok(
        XQL,
        SPL,
        'dataset = microsoft_windows_raw | filter event_id = 4624 | alter v = json_extract_scalar(message, "$.a.b")',
        'spath(Message, "a.b")',
    )


# ------------------------------------------------------------------ IP ranges


def test_cidr_tests_in_every_dialect() -> None:
    xql = 'dataset = xdr_data | filter event_type = NETWORK and action_remote_ip incidr "10.0.0.0/8, 192.168.0.0/16"'
    ok(XQL, KQL, xql, 'ipv4_is_in_any_range(RemoteIP, "10.0.0.0/8", "192.168.0.0/16")')
    ok(XQL, SPL, xql, "(dest_ip=10.0.0.0/8 OR dest_ip=192.168.0.0/16)", mode=Mode.BEST_EFFORT)
    kql = "DeviceNetworkEvents | where not(ipv4_is_private(RemoteIP))"
    ok(
        KQL,
        XQL,
        kql,
        'action_remote_ip != null and not (action_remote_ip incidr "10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16")',
    )
    spl = 'tag=network tag=communicate | where cidrmatch("10.0.0.0/8", dest_ip)'
    ok(SPL, KQL, spl, 'ipv4_is_in_range(RemoteIP, "10.0.0.0/8")', mode=Mode.BEST_EFFORT)


def test_spl_search_cidr_value_is_a_range_match() -> None:
    ok(
        SPL,
        XQL,
        "tag=network tag=communicate dest_ip=10.1.0.0/16",
        'incidr "10.1.0.0/16"',
        mode=Mode.BEST_EFFORT,
    )


# ------------------------------------------------------------------ KQL syntax


def test_kql_let_and_dynamic_lists() -> None:
    q = 'let bins = dynamic(["certutil.exe", "mshta.exe"]); let n = 5; DeviceProcessEvents | where FileName in~ (bins) | summarize c = count() by DeviceName | where c > n'
    ok(KQL, XQL, q, 'action_process_image_name in ("certutil.exe", "mshta.exe")', "filter c > 5")


def test_kql_has_any_is_term_matching() -> None:
    q = 'DeviceProcessEvents | where ProcessCommandLine has_any ("mimikatz", "sekurlsa")'
    assert convert(KQL, XQL, q).error.code == "unsupported.semantics.term_match"  # type: ignore[union-attr]
    r = convert(KQL, XQL, q, Mode.BEST_EFFORT)
    assert r.query is not None and 'contains "mimikatz" or' in r.query
    assert any(d.severity == "lossy" for d in r.semantic_differences)


def test_kql_summarize_by_bin() -> None:
    ok(
        KQL,
        SPL,
        "SecurityEvent | where EventID == 4625 | summarize c = count() by bin(TimeGenerated, 1h), Computer",
        "bin _time span=1h",
        "BY _time, dest",
    )


# ------------------------------------------------------------------ aggregations


def test_exact_distinct_count_in_kql() -> None:
    ok(
        SPL,
        KQL,
        'source="XmlWinEventLog:Security" EventCode=4625 | stats dc(TargetUserName) AS u BY IpAddress',
        "u = array_length(make_set(TargetUserName))",
    )


def test_conditional_aggregation_round_trips() -> None:
    xql = (
        "dataset = microsoft_windows_raw | filter event_id in (4624, 4625) "
        "| alter u = lowercase(TargetUserName) "
        "| alter fail_user = if(event_id = 4625, u, null), f = if(event_id = 4625, 1, null) "
        "| comp count_distinct(fail_user) as d, values(fail_user) as v, count(f) as n by IpAddress"
    )
    ok(
        XQL,
        KQL,
        xql,
        "d = array_length(make_set_if(u, EventID == 4625))",
        "v = make_set_if(u, EventID == 4625)",
        "n = countif(EventID == 4625)",
    )
    ok(XQL, SPL, xql, "dc(d_value) AS d", "count(n_value) AS n")
    kql = "SecurityEvent | summarize F = countif(EventID == 4625), S = sumif(1, EventID == 4624) by IpAddress"
    ok(KQL, XQL, kql, "count(F_value) as F", "count(S_value) as S")


# ------------------------------------------------------------------ SPL commands


def test_spl_top_and_timechart() -> None:
    top = convert(SPL, KQL, "tag=process tag=report | top limit=5 process_name")
    assert top.query is not None and "| take 5" in top.query
    assert any(w.code == "spl.top_percent" for w in top.warnings)
    tc = convert(
        SPL,
        XQL,
        'source="XmlWinEventLog:Security" EventCode=4625 | timechart span=1h count by dest',
    )
    assert tc.query is not None and "bin _time span = 1h" in tc.query
    assert any(w.code == "spl.timechart_shape" for w in tc.warnings)


def test_spl_dedup_after_time_sort_keeps_latest_event() -> None:
    ok(
        SPL,
        KQL,
        "tag=process tag=report | sort 0 - _time | dedup dest",
        "arg_max(TimeGenerated, *) by DeviceName",
    )


def test_mvindex_on_single_valued_field() -> None:
    q = 'source="WinEventLog:Security" EventCode=4624 | eval u=mvindex(Account_Name, -1)'
    out = ok(SPL, KQL, q, "u = TargetUserName", mode=Mode.BEST_EFFORT)
    assert "mvindex" not in out
