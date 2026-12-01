# ADR-0006: Query converter as a separate Python service

- Status: Accepted
- Date: 2026-11-21

## Context

Query conversion requires parsers (ANTLR grammars), AST/IR transformations and
extensive golden testing. Python has the most mature tooling for this, and the
workload is CPU-bound and processes untrusted input.

## Decision

- The engine is a pure Python package `sep-converter-engine` in `converter/`
  (`src/sep_converter/{core,parsers,translators,generators,ai}`,
  `field-mappings/` data, `tests/`), with no HTTP dependency.
- The HTTP service `sep-converter-service` in `apps/converter/` (FastAPI)
  exposes the engine. It is internal: reachable only by the Core API/worker on
  the platform network (published to localhost in dev only).
- Dialects are identified by `DialectId` = `platform:language[@version]`.
- Deterministic conversion first; AI-assisted fallback only in Assisted /
  Best-effort modes; unsupported operations are reported, never hidden; AI
  output is never executed automatically.
- Service hardening from day one: request body size limit (declared and
  streamed), standard error envelope that never echoes input, request IDs,
  non-root read-only container.

## Consequences

- The engine can be tested and versioned independently of the service.
- Cross-language contract (request/response schemas) must be kept in sync —
  `packages/api-contracts` will hold the OpenAPI-derived types (Phase 4).
- Service-to-service authentication between API and converter is required
  before conversions handle tenant content (Phase 4).
