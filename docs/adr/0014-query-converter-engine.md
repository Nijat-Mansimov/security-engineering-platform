# ADR-0014: Query converter engine — hand-written parsers, IR, field mappings, hybrid modes

- Status: Accepted
- Date: 2026-11-21
- Builds on: ADR-0006 (converter as a separate Python service), ADR-0013 (rules keep native queries)

## Context

Phase 4 delivers conversion between Cortex XSIAM XQL, Splunk SPL and
Microsoft Sentinel KQL (P0). Wrong conversions are worse than failed ones: a
detection that silently matches less (or more) than the original is a security
defect. The engine processes untrusted queries from tenants, so it must be
bounded in time and memory and never execute anything.

## Decision

### Parsing

- **Hand-written lexers and recursive-descent parsers** (pure Python, no
  runtime dependencies) instead of ANTLR. The master prompt allows "ANTLR or a
  suitable parser technology". Reasons: no generated code or Java toolchain in
  the build, precise error spans, explicit limits (query length, token count,
  nesting depth, list size) checked during parsing, and grammar subsets that
  are easy to audit. Each dialect has its own AST (`parsers/<dialect>.py`).
- Every dialect supports a **documented detection subset**
  (`docs/converter/README.md`). Constructs outside the subset are reported as
  `unsupported.*` diagnostics with a position — never guessed, never dropped.
- A `ParserRegistry` maps `DialectId` (`platform:language[@version]`) to
  parser, lowering and generator. Aliases (e.g. `microsoft-defender:kql`) are
  explicit registry entries.

### Intermediate representation

- Pipeline IR (`core/ir.py`): logical source + optional time window + stages
  (`Filter`, `Project`, `ProjectAway`, `Rename`, `Assign`, `Aggregate`, `Sort`,
  `Limit`, `Dedup`). Predicates carry their **case sensitivity** and match kind
  explicitly (equality, contains/starts/ends, wildcard, regex, set membership,
  existence, KQL term match), because these differ between dialects (SPL
  search is case-insensitive, KQL `==` is case-sensitive, XQL depends on a
  tenant setting).
- Fields in the IR are **native** (as written), **canonical** (mapped through
  a data-source profile) or **derived** (aliases and computed columns).

### Field and data-source mapping

- Built-in profiles are JSON data files packaged with the engine
  (`sep_converter/mappings/data/`). A profile defines logical data sources
  (`edr.process`, `edr.network`, `windows.security`), canonical fields, and per
  dialect: the native container (dataset/table), the source-selecting
  predicates (`event_type = PROCESS`, `tag=process`), field names and value
  maps.
- Tenants override fields and source selectors per conversion; overrides are
  stored in `field_mappings` and sent with each request.
- An unmapped source fails the conversion in every deterministic mode (a query
  without a correct source is not a detection). An unmapped field fails in
  Strict and passes through unchanged, flagged, in Assisted / Best-effort.

### Modes

| Mode        | Deterministic output                                                            | AI                                     |
| ----------- | ------------------------------------------------------------------------------- | -------------------------------------- |
| Strict      | exact only; any lossy difference, unmapped field or unsupported operation fails | never                                  |
| Assisted    | exact; unmapped fields pass through (flagged)                                   | only when the deterministic path fails |
| Best-effort | exact or documented approximations (flagged as lossy)                           | only when the deterministic path fails |

- Results report: status, method (`deterministic` / `ai_assisted`), warnings,
  unsupported operations, field mappings used, semantic differences,
  validation (target re-parse + IR round-trip comparison) and
  `review_required`. AI output always requires review. There is **no
  confidence score**: no measured, tested metric exists yet (master prompt
  §8); golden-test coverage per dialect pair is published instead.

### AI fallback and prompt-injection isolation

- `ai.AiProvider` is a provider-independent protocol in the engine; the
  service implements it (first adapter: Anthropic Messages API via the
  official SDK). Disabled by default (`CONVERTER_AI_PROVIDER=none`).
- The source query is untrusted data: it is placed in a delimited data block,
  the system prompt declares it data, no tools are offered, output is forced
  into a JSON schema (`query`, `notes`), size-capped, and **must parse with the
  target parser**; otherwise the conversion fails. AI output is never executed
  by the platform and is always marked `review_required`.

### Service boundary

- API/worker → converter requests are **HMAC-SHA256 signed** with a shared
  secret (`CONVERTER_SERVICE_SECRET`): signature over timestamp, method, path
  and body hash; ±300 s window. Health endpoints stay unauthenticated.
- Conversions are **asynchronous** in the Core API (BullMQ queue `conversion`)
  with idempotency keys; syntax validation is synchronous.
- The detection indexer calls the converter's batch validation for rules in a
  supported dialect; if the converter is unavailable the rule gets a
  `query.syntax_unchecked` warning instead of failing indexing.

## Consequences

- Grammar coverage grows by adding constructs to a parser plus golden cases;
  unsupported constructs are visible to users from day one.
- Mapping profiles are starting points, not truth for every customer: Splunk
  index/sourcetype layouts and Sentinel tables differ per tenant, hence
  per-tenant overrides.
- The XQL case-sensitivity default is a tenant setting in XSIAM, so XQL input
  without `config case_sensitive` needs the `xqlCaseSensitive` option for a
  Strict conversion; generated XQL always declares it explicitly.
- P1/P2 dialects (AQL, Sigma, EQL, ES|QL, YARA-L) are not implemented (gap
  register).
