# Architecture overview

A detailed walkthrough with diagrams for every subsystem is in
[backend.md](backend.md).

## Style

**Modular monolith** for business logic (NestJS Core API) plus a small number of
separately deployed services where the runtime, scaling profile or trust
boundary differs (ADR-0002).

```mermaid
flowchart LR
  FE[Frontend app<br/>separate repo/app] -->|REST /api/v1| API

  subgraph Platform
    API[Core API<br/>NestJS + Fastify]
    W[Background Worker<br/>NestJS + BullMQ]
    C[Query Converter<br/>Python FastAPI]
    PG[(PostgreSQL<br/>RLS)]
    R[(Redis<br/>BullMQ)]
    F[Forgejo]
    OS[(OpenSearch)]
    GW[Connector Gateway<br/>mTLS :8443]
    S3[(S3 / MinIO<br/>encrypted backups)]
  end

  API --> PG
  API -->|enqueue| R
  R -->|consume| W
  W --> PG
  API -- HMAC --> C
  W -- HMAC --> C
  API -->|ForgejoAdapter| F
  W -->|indexing| OS
  W --> F

  GW --> PG
  GW -->|finalize, webhooks| R
  W -- SafeHttpClient --> SIEM[(Customer SIEM/XDR<br/>DIRECT integrations)]
  W -- signed webhooks --> HOOK[Customer webhook endpoints]
  AG[Connector Agent<br/>Go, customer network] -- outbound mTLS --> GW
  AG --> LSIEM[(Customer SIEM/XDR<br/>local credentials)]
```

## Components

| Component                                  | Responsibility                                                                        | Phase 0                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Core API (`apps/api`)                      | All synchronous business APIs, authorization, orchestration                           | Phase 1: identity, tenancy, RBAC, audit modules; guard chain       |
| Worker (`apps/worker`)                     | Asynchronous jobs: conversions, indexing, deployments, webhooks                       | `system` queue consumer, health endpoint                           |
| Converter (`apps/converter`, `converter/`) | Deterministic + AI-assisted query conversion                                          | Health/info, request IDs, body limits, error envelope, `DialectId` |
| PostgreSQL                                 | System of record for metadata/app state (Git is the source of truth for rule content) | Role model for RLS, Prisma migrations                              |
| Redis                                      | BullMQ queues; later caching and rate limiting                                        | Auth, AOF, `noeviction`                                            |
| Forgejo                                    | Git hosting, PRs, reviews                                                             | Phase 2                                                            |
| Connector Agent                            | Executes allow-listed jobs inside customer networks                                   | Phase 5 (`apps/connector-agent`, ADR-0016)                         |

## Cross-cutting conventions already in place

- **API namespace** `/api/v1` (URI versioning) on every HTTP service.
- **Standard error envelope** `{ "error": { code, message, requestId, details? } }`
  shared by the API and the converter (`packages/shared-types/src/errors.ts`).
- **Correlation IDs**: `x-request-id` accepted if well-formed, otherwise
  generated; echoed in responses, included in logs and propagated into job
  envelopes (`correlationId`).
- **Job envelope** (`packages/shared-types/src/jobs.ts`): `version`,
  `correlationId`, `tenantId` (nullable only for system jobs), `requestedAt`,
  `payload`, validated with Zod by the consumer (ADR-0005).
- **Configuration**: validated at startup, fail-fast, frozen; error messages
  never contain values (ADR-0007).
- **Health**: `/health/live` (process) and `/health/ready` (dependencies);
  unauthenticated, no error details.
- **Logging**: structured JSON (pino / stdlib JSON formatter) with redaction
  of credentials headers.

## Request pipeline (Core API)

```
request → request-id → RateLimitGuard (per IP, Redis)
        → AuthenticationGuard (OIDC JWT → JIT user, deactivation check)
        → AuthorizationGuard (route access rule → membership + effective permissions, 404/403)
        → ValidationPipe (DTO, unknown fields rejected)
        → controller → service → DatabaseService.tenant(tenantId, userId, tx => …)  [RLS context]
        → AuditService.record(tx, …)  [same transaction]
```

Modules: `identity` (adapter, JIT provisioning), `authorization` (evaluator,
roles catalogue), `tenancy` (workspaces, organizations, members, teams, role
assignments), `git` (repositories, content, pull requests, issues, credentials,
gateway, webhooks, labels/milestones/releases/wiki, stars/watch/notifications,
transfer), `detection` (rules, validation, search, ATT&CK catalogue and
coverage), `audit`, `users`, `health`, `system-diagnostics`.
Modules communicate through the in-process `DomainEventBus` (e.g. tenancy
publishes `tenant.access_changed`, git enqueues access synchronisation).

## Git data flow (ADR-0012)

```
git client ──HTTPS──> API /git/* gateway ──(platform RBAC)──> Forgejo (as user's Forgejo account)
git client ──SSH───────────────────────────────────────────> Forgejo SSH (keys managed via API)
API (repos, PRs, reviews, issues) ──(admin or user token)──> Forgejo REST API
tenancy/RBAC change ──event──> git.sync-access job ──worker──> Forgejo collaborators
Forgejo push ──signed webhook──> API ──> audit + git.push-received job
git.push-received (default branch) ──> detection.index-repository ──worker──> rules / rule_versions / rule_metadata ──> OpenSearch
```

## Module rules for the Core API (enforced in review)

- Controllers are thin: validation + delegation; no business logic.
- Each module owns its controller, service, DTOs, validation and persistence.
- Modules communicate only through exported services or domain events — never
  through another module's repositories or internals.
- Tenant-owned persistence goes through a tenant-context transaction (ADR-0004).

## Roadmap

| Phase                      | Outcome                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------- |
| 0 Foundation               | Working development infrastructure — done                                               |
| 1 Identity & multi-tenancy | OIDC adapter, tenants/orgs/teams, RBAC, RLS, isolation tests — done                     |
| 2 Git infrastructure       | Forgejo, ForgejoAdapter, tenant-to-instance mapping, repos, PRs — done                  |
| 3 Detection management     | Detection schema, MITRE mapping, indexing, search, validation — done                    |
| 4 Query converter          | Parser registry, AST/IR, XQL/SPL/KQL, deterministic + AI fallback, golden tests — done  |
| 5 Enterprise integrations  | Adapter registry, Splunk/XSIAM, connector agent, deployment & approval workflows — done |
| 6 SaaS commercial layer    | Subscriptions, entitlements, metering, SSO/SCIM, dedicated Forgejo — done               |
| 7 Production hardening     | Load/security testing, backup/DR, observability, TLS/KMS, Terraform reference — done    |

Open items per phase and the operational limits of finished phases are tracked
in the [gap register](../status/gap-register.md).
