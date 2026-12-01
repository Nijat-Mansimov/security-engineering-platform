# ADR-0005: Background jobs with BullMQ and the job envelope

- Status: Accepted
- Date: 2026-11-21

## Context

Conversions, repository indexing, deployments and webhook delivery are long
running or retryable and must not block HTTP requests. Jobs must preserve
tenant context and correlation for audit and debugging.

## Decision

- **BullMQ 5 on Redis**, via `@nestjs/bullmq`. The API only produces; the worker
  only consumes. Queue and job names are constants in `@sep/shared-types`;
  all keys use the prefix `sep`.
- Redis runs with `maxmemory-policy noeviction` (BullMQ requirement), password
  auth and AOF persistence.
- Every job's data is a versioned **envelope**:
  `{ version, correlationId, tenantId | null, requestedAt, payload }`.
  `tenantId` is `null` only for platform system jobs. Consumers validate the
  envelope with Zod and throw `UnrecoverableError` for invalid data (no retry).
- Defaults: 3 attempts with exponential backoff; completed jobs kept 1 h / 1000,
  failed jobs 7 days. Job handlers must be **idempotent** (at-least-once delivery).
- Business logic lives in plain handler classes; the `@Processor` only routes.
  Job payloads are never logged.
- Phase 0 diagnostic job `system.ping` proves the full path API → Redis →
  worker → PostgreSQL (`POST /api/v1/system/diagnostics/queue-ping`, disabled by
  default, token-protected).

## Consequences

- Horizontal scaling of workers is trivial; per-queue concurrency is configurable.
- Redis becomes a critical dependency; production needs HA Redis (Phase 7).
- Exactly-once semantics are not provided — idempotency keys are required for
  side-effecting jobs (deployments, webhooks).
