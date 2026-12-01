# Security Engineering Platform

A GitHub-style collaboration platform specialised for **Detection Engineering**:
Git-backed detection-rule repositories, query conversion between SIEM/XDR
dialects (XQL, SPL, KQL, …), rule validation, review and controlled deployment
to customer security platforms. Delivered as multi-tenant SaaS.

> **Status: Phases 0–7 complete.** Multi-tenant detection-engineering platform: OIDC identity with
> RBAC and PostgreSQL RLS (1), Git hosting on Forgejo with pull requests and review (2), detection
> management with ATT&CK coverage and search (3), query conversion XQL/SPL/KQL (4), SIEM
> integrations, approval-gated deployments, webhooks and the mTLS connector agent (5), plans,
> quotas, billing, service accounts, SSO and SCIM (6), and production hardening — tracing, metrics,
> encrypted backups and DR, TLS, KMS, security scanning, load tests and a Terraform reference (7).
> Open items: [gap register](docs/status/gap-register.md). Architecture:
> [docs/architecture/backend.md](docs/architecture/backend.md).

## Services

| Service               | Path                                        | Stack                            | Port (host, dev)          |
| --------------------- | ------------------------------------------- | -------------------------------- | ------------------------- |
| Core API              | `apps/api`                                  | NestJS 11 + Fastify, Prisma 6    | `127.0.0.1:13000`         |
| Background Worker     | `apps/worker`                               | NestJS 11, BullMQ 5              | internal (`:3001` health) |
| Query Converter       | `apps/converter` (+ engine in `converter/`) | Python 3.13, FastAPI             | `127.0.0.1:18000`         |
| PostgreSQL 17         | —                                           | roles `sep_migrator` / `sep_app` | `127.0.0.1:15432`         |
| Redis 7.4             | —                                           | password-protected, `noeviction` | `127.0.0.1:16379`         |
| Git Hosting (Forgejo) | —                                           | Phase 2                          | —                         |
| Connector Agent       | `apps/connector-agent`                      | Go — Phase 5                     | —                         |

## Prerequisites

- Docker Engine with Compose v2.20+ (Docker Desktop, Colima or OrbStack)
- Node.js 24 LTS and npm 11 (`.nvmrc`)
- Python 3.12+ (CI and images use 3.13)
- `openssl`, `make`, `bash`

## Quick start

```bash
git clone <repo-url> security-engineering-platform
cd security-engineering-platform

make env        # creates .env with random secrets (never committed)
make up         # builds images, runs migrations, waits until all services are healthy
make smoke      # end-to-end acceptance tests against the running stack
```

Then:

- API liveness: <http://127.0.0.1:13000/api/v1/health/live>
- API readiness: <http://127.0.0.1:13000/api/v1/health/ready>
- API OpenAPI UI (dev only): <http://127.0.0.1:13000/api/docs> — JSON at `/api/docs/openapi.json`
- Converter health: <http://127.0.0.1:18000/api/v1/health/ready>
- Converter OpenAPI UI (dev only): <http://127.0.0.1:18000/api/docs>

Authenticated requests need an OIDC access token. Locally, create a user in the
Keycloak admin console (<http://localhost:18080/admin>, user `admin`, password
`KEYCLOAK_ADMIN_PASSWORD` from `.env`) or see `tests/integration/helpers/keycloak.mjs`
for the scripted flow used by the tests. Then:

```bash
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:13000/api/v1/users/me
```

Git (after creating a repository through the API and a token with
`POST /api/v1/users/me/git-tokens`):

```bash
git clone http://<username>:<sep_git_token>@localhost:13000/git/<owner>/<repo>.git
```

Queue round-trip (API → Redis → worker → PostgreSQL):

```bash
source .env
curl -s -X POST -H "x-diagnostics-token: $DIAGNOSTICS_TOKEN" \
  http://127.0.0.1:13000/api/v1/system/diagnostics/queue-ping
```

If a host port is taken, change `*_PORT` in `.env` and run `make up` again.

## Local development without containers for the app code

```bash
make install            # npm ci + prisma generate + Python venv (.venv)
make up                 # still needed for PostgreSQL and Redis
make dev-api            # API on :3100 with watch mode (reads .env)
make dev-worker         # worker on :3101
make dev-converter      # converter on :8100 with reload
```

## Everyday commands

| Command                                | What it does                                                    |
| -------------------------------------- | --------------------------------------------------------------- |
| `make lint` / `make typecheck`         | ESLint + Prettier, Ruff, tsc, mypy (strict)                     |
| `make test`                            | Unit + HTTP tests for all components (no infrastructure needed) |
| `make test-node` / `make test-python`  | One side only                                                   |
| `make smoke`                           | Integration tests against the running Compose stack             |
| `make migrate-dev name=<change>`       | Create a Prisma migration from `database/prisma/schema.prisma`  |
| `make migrate` / `make migrate-status` | Apply / inspect migrations                                      |
| `make logs` / `make ps`                | Follow logs / show status                                       |
| `make down` / `make reset`             | Stop / stop **and delete local data**                           |
| `make test-go`                         | Connector agent: gofmt, vet, tests (in Docker)                  |
| `make ci`                              | Everything CI runs before the integration job                   |
| `make up-observability`                | Stack + OpenTelemetry Collector, Tempo, Prometheus, Grafana     |
| `make perf`                            | k6 load test (`USERS`, `DURATION`, `WRITE_RATE`)                |
| `make scan` / `make sbom`              | Trivy vulnerability scan / CycloneDX SBOMs                      |
| `make dast`                            | OWASP ZAP API scan of the running API                           |
| `make backup` / `make restore`         | Encrypted backup to MinIO/S3 / restore (`BACKUP_ID=`)           |
| `make dr-drill`                        | Destroy local data, restore from object storage, compare        |

Each component can also be built and tested on its own, e.g.
`npm test -w @sep/api`, `npm run build -w @sep/worker`, `.venv/bin/pytest apps/converter`.

## Repository layout

```
apps/            api (+ connector gateway entry point), worker, converter (service), connector-agent (Go)
packages/        shared-types, configuration, crypto, detection, search, api-contracts, integration-sdk (+ validation, sdk placeholders)
converter/       Python conversion engine package (parsers, generators, translators, ai, field-mappings)
database/        Prisma schema, migrations, seeds, RLS policies
integrations/    forgejo, splunk, cortex-xsiam adapters + catalog (registry); sentinel, elastic later
infrastructure/  docker (images, postgres init), terraform (AWS reference), monitoring (OTel, Prometheus, Grafana, Tempo), tls
docs/            architecture, adr, database, api, security, runbooks, performance, status
tests/           integration, isolation (RLS), security (OpenAPI sweep, ZAP), performance (k6), e2e (placeholder)
```

## Documentation

- [Architecture overview](docs/architecture/overview.md)
- [Architecture Decision Records](docs/adr/README.md)
- [Database conventions](docs/database/README.md)
- [API conventions](docs/api/README.md)
- [Security baseline](docs/security/README.md)
- [Runbook: local development & troubleshooting](docs/runbooks/local-development.md)
- [Query converter (dialects, modes, mappings, golden tests)](docs/converter/README.md)
- [Enterprise integrations, deployments, webhooks, connector agent](docs/integrations/README.md)
- [Connector agent (install, configuration)](apps/connector-agent/README.md)
- [Commercial layer and enterprise identity (plans, quotas, billing, SSO, SCIM, API keys)](docs/commercial/README.md)
- [Backend architecture with diagrams](docs/architecture/backend.md)
- [Runbooks: operations & SLOs](docs/runbooks/operations.md), [disaster recovery](docs/runbooks/disaster-recovery.md), [secret rotation](docs/runbooks/secret-rotation.md), [incident response](docs/runbooks/incident-response.md), [production readiness](docs/runbooks/production-readiness.md)
- [Performance and load tests](docs/performance/README.md)
- [Frontend build prompt (for building the web UI against this API)](docs/frontend/frontend-build-prompt.md), [OpenAPI + real response examples](docs/api/README.md)
- [Monitoring stack](infrastructure/monitoring/README.md), [Terraform reference](infrastructure/terraform/README.md)
- [Gap register — everything not implemented yet](docs/status/gap-register.md)

## Secrets

`.env` is generated locally and git-ignored. Never commit secrets, never paste
them into issues or logs. CI generates ephemeral secrets per run and scans the
history with gitleaks. In production, secrets come from a secret manager
(Terraform: AWS Secrets Manager) and credential envelopes are wrapped by KMS
(`KEK_PROVIDER=aws-kms`); see [secret rotation](docs/runbooks/secret-rotation.md).
