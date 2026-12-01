# Query converter

Converts detection queries between Cortex XSIAM **XQL**, Splunk **SPL** and
Microsoft Sentinel **KQL** (P0). Design: [ADR-0014](../adr/0014-query-converter-engine.md).

```
API ──POST …/conversions──► conversions table (QUEUED) ──BullMQ "conversion"──► worker
                                                                                   │ HMAC-signed
                                                                                   ▼
                                                                   converter service (FastAPI)
                                                                                   │
                                parse (AST) → lower (IR) → normalise → map fields → generate
                                → re-parse target + round-trip check → [AI fallback] → result
```

## Pipeline

| Step                        | Where                                                      |
| --------------------------- | ---------------------------------------------------------- |
| Input validation, limits    | `core/tokens.py`, `core/limits.py`, service request models |
| Dialect resolution          | `registry.py` (`platform:language[@version]`)              |
| Parsing → AST               | `parsers/{spl,kql,xql}.py` (hand-written, bounded)         |
| AST → IR                    | `translators/lower_{spl,kql,xql}.py`                       |
| Semantic checks             | `translators/scope.py` (fields removed by stats/project)   |
| Normalisation               | `translators/normalize.py`                                 |
| Data source + field mapping | `translators/mapping.py`, `mappings/data/default.json`     |
| Deterministic generation    | `generators/{spl,kql,xql}.py`                              |
| AI-assisted fallback        | `ai/__init__.py` (protocol), service `ai_provider.py`      |
| Target validation           | `engine.py` (`_validate_output`)                           |

## Supported subset

Everything outside these lists is rejected with an `unsupported.*`
diagnostic and a character span — never dropped or guessed.

| Dialect | Supported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SPL     | search (`field=value`, `!=`, `<`/`>` on numbers, `IN`, `NOT`/`OR`/implicit `AND`, `*` wildcards, **CIDR values** `dest_ip=10.0.0.0/8`, `index`/`sourcetype`/`source`/`tag`/`eventtype` selectors, `earliest=-<n><unit>`, `latest=now`), `where` (`==`, `!=`, comparisons, `match()`, `like()`, `isnull()`, `isnotnull()`, `in()`, `cidrmatch()`), `eval` (`lower`, `upper`, `len`, `coalesce`, `if`, `case`, `tostring`, `strftime`, `mvindex(f, n)`, `replace` (regex or literal), `substr`, `trim`/`ltrim`/`rtrim`, `tonumber`, `round`, `abs`, `spath`/`json_extract`, `.`, arithmetic), `rex [field=f] "(?<name>…)"`, `bin <field> span=<n><unit>`, `table`, `fields [+/-]`, `rename`, `stats` (`count`, `count(f)`, `dc`, `sum`, `avg`, `min`, `max`, `values`, `BY`), `timechart span=… <aggs> [by f]`, `top [limit=N] f…`, `sort [N]`, `head`, `dedup`                                                                                                                                                                                               |
| KQL     | `let` (scalar literals, `dynamic([...])` lists), `Table`, `where` (`==`, `!=`, `=~`, `!~`, comparisons, `contains[_cs]`, `startswith[_cs]`, `endswith[_cs]`, `has[_cs]`, `has_any`, `has_all`, negated forms, `in`, `in~`, `!in`, `matches regex`, `isnull`/`isnotnull`/`isempty`/`isnotempty`, `ipv4_is_private`, `ipv4_is_in_range`, `ipv4_is_in_any_range`, leading `TimeGenerated/Timestamp > ago(x)`), `project` (incl. `name = expr`), `project-away`, `project-rename`, `extend` (`iff`/`iif`, `case`, `tostring`, `format_datetime`, `replace_string`, `replace_regex`, `substring`, `trim(@"\s+", s)`, `extract(re, 1, s)`, `parse_json(s).a.b`, `extract_json`, `todouble`/`tolong`/…, `round`, `abs`; `extend T = bin(T, 10m)` as bin), `summarize` (`count()`, `countif(cond)`, `dcount`, `count_distinct`, `array_length(make_set(c))`, `sum`, `avg`, `min`, `max`, `make_set`, `sumif`/`avgif`/`minif`/`maxif`/`make_set_if`/`dcountif`, `arg_max/arg_min(T, *)` as dedup; `by bin(T, 1h)`), `sort/order by`, `take/limit`, `top`, `distinct` |
| XQL     | `config timeframe = <n><s/m/h/d/w>`, `config case_sensitive`, `dataset =`/`preset =`, `filter` (`=`, `!=`, comparisons, `contains`, `not contains`, `in`, `not in`, `~=`, `= null`, enum constants, `*` wildcards, `incidr` (operator and function), `is_known_private_ipv4`), `fields [-] f [as a]`, `alter` (`if`, `to_string`, `format_timestamp(fmt, t)`, `arrayindex(f, n)`, `arrayindex(regextract(s, "(g)"), 0)`, `replace`, `replex`, `trim`, `json_extract_scalar`, `to_number`/`to_integer`/`to_float`, `round`, `add`/`subtract`/`multiply`/`divide`), `bin <field> span = <n><unit>`, `comp` (`count`, `count(f)`, `count_distinct`, `sum`, `avg`, `min`, `max`, `values`, `by`), `sort asc/desc`, `limit`, `dedup … [by asc/desc _time]`                                                                                                                                                                                                                                                                                                       |

Not supported yet (examples): SPL subsearches, macros, `tstats`, `transaction`,
free-text terms, `top … by`, `timechart` without `span=`, `eval` inside `stats`;
KQL `join`, `union`, `parse`, `mv-expand`, computed group-by keys other than
`bin(T, …)`, array indexing; XQL `join`, `union`, `windowcomp`, `incidr6`,
`timeframe between`.

**Exact rewrites** (verified by the strict round trip):

- _Conditional aggregation._ `alter d = if(c, v, null) | comp count_distinct(d)`
  (and `values`, `sum`, `min`, `max`, `avg`, `count`) is the aggregation of `v`
  over rows where `c` holds. KQL writes it natively (`array_length(make_set_if(v, c))`,
  `countif(c)`, `sumif`, …); SPL and XQL write the `if(c, v, null)` column.
  KQL `countif(c)` / `sumif(1, c)` therefore convert to every dialect.
- _Distinct counts._ An exact distinct count becomes KQL
  `array_length(make_set(c))` (exact up to make_set's 1,048,576 values per
  group); KQL `dcount()` (an estimate) becomes an exact count elsewhere (info).
- _Regex extraction_ (`rex`, `extract`, `regextract`): pattern with exactly one
  capture group, first match, null when it does not match; SPL eval writes it
  as `if(match(s, P), replace(s, "(?s)^.*?P.*$", "\\1"), null())`.
- _SPL `replace()` takes a regex_: an escaped literal becomes a plain string
  replace, anything else a regex replace. SPL `trim()` removes spaces and tabs.
- _IP ranges._ `incidr`, `cidrmatch`, SPL search CIDR values, `ipv4_is_*` and
  `is_known_private_ipv4` (= 10/8, 172.16/12, 192.168/16) share one
  representation. Negated function tests drop rows without an address (the
  functions return null there).
- _`mvindex/arrayindex(f, 0|-1)`_ on a mapped field — single-valued in every
  target — is the field itself (info).
- _SPL `sort - _time | dedup k`_ keeps the newest event per key (oldest for `+_time`).

**Reported differences** (warnings, review required): `top` has no `percent`
column; `timechart` returns rows per bucket (and split value) instead of one
column per value and does not fill empty buckets.

## Semantics that are converted explicitly

- **Case sensitivity**: SPL search is case-insensitive, SPL `where` and KQL
  `==` are case-sensitive, KQL `=~`/`contains` are insensitive. XQL depends on
  the tenant's setting: XQL input without `config case_sensitive` needs the
  `xqlCaseSensitive` option in Strict mode; generated XQL always declares it
  and uses `lowercase()` when a query mixes both kinds of tests.
- **Missing fields**: SPL `field!=value` requires the field, `NOT field=value`
  does not; the IR keeps the difference and generators write it out
  (`isnotempty(f) and f !~ "v"`, `(f = null or f != "v")`, `isnull(f) OR …`).
- **SPL `sort` default limit** of 10 000 results becomes an explicit limit.
- **Dedup**: SPL `dedup` (first in result order, newest first by default),
  XQL `dedup … by desc _time`, KQL `summarize arg_max(TimeGenerated, *) by …`.
- **Approximations** (Best-effort only, reported as `lossy`): KQL `has` → substring
  match; exact distinct count → KQL `dcount()` (estimate).
- **Regex**: PCRE-only constructs (look-around, back-references) are not
  converted to RE2 targets (KQL, XQL).

## Modes and result

| Mode          | Behaviour                                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `strict`      | Exact deterministic output only; fails on unmapped fields, lossy mappings, unknown XQL case setting, unverifiable round trip. Never calls AI. |
| `assisted`    | Exact deterministic output; unmapped fields pass through (flagged). AI only when the deterministic path hits an unsupported construct.        |
| `best_effort` | Like assisted, plus documented approximations (flagged `lossy`).                                                                              |

Every result contains: source/target dialect, mode, status
(`succeeded`, `succeeded_with_warnings`, `failed`), method (`deterministic`,
`ai_assisted`), generated query, warnings, unsupported operations, field
mappings (`mapped`/`lossy`/`passthrough`/`unmapped`), semantic differences,
validation (`targetSyntaxValid`, `roundTripEquivalent`), `reviewRequired`,
profile version and engine version. There is no confidence score (no
measured metric exists yet). The platform never executes a converted query.

## Field mapping profile

`default.json` (version 2026.11.2) defines 87 canonical fields and these
logical sources. The first form per dialect is what generators write; the
others are accepted when reading.

| Source             | XQL                                                                                                                    | KQL                     | SPL                                                                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edr.process`      | `xdr_data` + `event_type = PROCESS`, `event_sub_type = PROCESS_START` (also `event_type` only, `preset = xdr_process`) | `DeviceProcessEvents`   | `tag=process tag=report` (CIM); Sysmon EventCode 1                                                                                                            |
| `edr.network`      | `xdr_data` + `event_type = NETWORK` (also `preset = xdr_network`)                                                      | `DeviceNetworkEvents`   | `tag=network tag=communicate`; Sysmon EventCode 3                                                                                                             |
| `edr.file`         | `xdr_data` + `event_type = FILE` (also `preset = xdr_file`)                                                            | `DeviceFileEvents`      | `tag=endpoint tag=filesystem`; Sysmon EventCode 11                                                                                                            |
| `edr.registry`     | `xdr_data` + `event_type = REGISTRY` (also `preset = xdr_registry`)                                                    | `DeviceRegistryEvents`  | `tag=endpoint tag=registry`; Sysmon EventCode 13                                                                                                              |
| `edr.image_load`   | `xdr_data` + `event_type = LOAD_IMAGE`                                                                                 | `DeviceImageLoadEvents` | Sysmon EventCode 7                                                                                                                                            |
| `windows.security` | `microsoft_windows_raw`                                                                                                | `SecurityEvent`         | `source="XmlWinEventLog:Security"` (also classic `WinEventLog:Security`, `sourcetype=…`; `index=wineventlog`/`index=windows` alone as a **lossy** assumption) |

- Windows Security fields use the XML EventData names (`TargetUserName`,
  `IpAddress`, `LogonType`, …), identical in all three dialects; classic
  WinEventLog names (`Account_Name`, `Source_Network_Address`, `Logon_Type`,
  `Workstation_Name`, …) and Sysmon names (`Image`, `CommandLine`,
  `TargetFilename`, …) are read as aliases (lossy where the meaning differs,
  e.g. classic `Account_Name` holds subject and target accounts).
- XSIAM `causality_actor_*` (process-tree root) has no Defender/CIM
  equivalent and is refused in strict mode; CIM network `src_*`/`dest_*` map
  to local/remote only approximately (lossy).
- **Unknown sources**: strict mode fails with `mapping.source_unmapped` and
  lists the supported sources; assisted and best-effort modes keep the source
  name (KQL table / XQL dataset / SPL `sourcetype=`) and every field name,
  flagged `mapping.source_passthrough` and `passthrough` for review.
- Splunk index/sourcetype layouts differ per customer: organizations store
  **field mapping sets** (`/field-mappings`) with source selectors and field
  names that override the profile per conversion.

## Golden tests

`converter/tests/golden/<case>/` holds `source.<ext>`, `case.json` (expected
status, error, round-trip, review flag and diagnostic codes per target and
mode) and expected outputs `<lang>.<mode>.txt`. 28 cases × 2 targets × 3
modes run on every `make test`; `tests/test_coverage.py` covers the extended
subset (sources, functions, CIDR ranges, conditional aggregation, SPL commands). Regenerate after an intended change with
`SEP_GOLDEN_UPDATE=1 pytest converter/tests/test_golden.py` and review the diff.

## Service API (internal)

All endpoints except health require `X-SEP-Timestamp` and `X-SEP-Signature`
(`v1=` HMAC-SHA256 over `v1\n{ts}\n{METHOD}\n{path}\n{sha256(body)}`, ±300 s).

| Method | Path                       | Purpose                                 |
| ------ | -------------------------- | --------------------------------------- |
| GET    | `/api/v1/dialects`         | Supported dialects and modes            |
| GET    | `/api/v1/mapping-profiles` | Built-in mapping profiles               |
| POST   | `/api/v1/convert`          | Convert one query (with overrides)      |
| POST   | `/api/v1/validate`         | Syntax/subset check of one query        |
| POST   | `/api/v1/validate/batch`   | Up to 500 queries (rule indexing)       |
| POST   | `/api/v1/identify`         | Dialects whose parser accepts the query |
| GET    | `/api/v1/info`             | Service and engine versions             |

## AI fallback configuration

| Variable                       | Default           | Notes                            |
| ------------------------------ | ----------------- | -------------------------------- |
| `CONVERTER_AI_PROVIDER`        | `none`            | `anthropic` enables the fallback |
| `CONVERTER_AI_API_KEY`         | —                 | Required when a provider is set  |
| `CONVERTER_AI_MODEL`           | `claude-opus-5-5` |                                  |
| `CONVERTER_AI_EFFORT`          | `medium`          | `low`, `medium`, `high`          |
| `CONVERTER_AI_TIMEOUT_SECONDS` | `60`              |                                  |

The Anthropic adapter uses structured JSON output and the server-side refusal
fallback (`server-side-fallback-2026-07-01`, `fallbacks: "default"`). It is
covered by tests with a mocked client only; it has not been exercised against
the live API in this repository.
