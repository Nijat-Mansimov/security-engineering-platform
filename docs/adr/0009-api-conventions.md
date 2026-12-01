# ADR-0009: HTTP API conventions

- Status: Accepted
- Date: 2026-11-21

## Decision

- REST, JSON, URI versioning: `/api/v1/...`. Breaking changes require `/api/v2`;
  additive changes are allowed within a version.
- OpenAPI generated from code (`@nestjs/swagger`, FastAPI); served at
  `/api/docs` only when explicitly enabled (dev).
- Standard error envelope (see `docs/api/README.md`); 5xx never expose internals.
- `x-request-id` correlation on every request/response/log line/job.
- Global `ValidationPipe` with `whitelist` + `forbidNonWhitelisted` — unknown
  fields are rejected.
- Planned in Phase 1+: cursor pagination (`limit`, `cursor`), filtering and
  sorting conventions, `Idempotency-Key` for POSTs with side effects, rate
  limiting (Redis), API keys/service accounts with rotation, audit logging of
  privileged operations. Long-running operations return `202` + a job resource.
