# Operations runbook

Day-to-day operation of the platform: service level objectives, dashboards,
and what to do for every alert in `infrastructure/monitoring/prometheus/alerts.yml`.
Related: [disaster recovery](disaster-recovery.md), [secret rotation](secret-rotation.md),
[incident response](incident-response.md), [production readiness](production-readiness.md).

## Service level objectives

Measured from `sep_http_request_duration_seconds` (route templates, health and
metrics routes excluded) and `sep_jobs_total`. Error budgets are per 30 days.

| SLO                  | Target                                         | Indicator (PromQL)                                                                                                                          |
| -------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| API availability     | 99.9 % of requests not 5xx                     | `1 - sum(rate(sep_http_request_duration_seconds_count{status_class="5xx"}[30d])) / sum(rate(sep_http_request_duration_seconds_count[30d]))` |
| API latency (reads)  | p95 < 300 ms, p99 < 800 ms                     | `histogram_quantile(0.95, sum by (le) (rate(sep_http_request_duration_seconds_bucket{method="GET"}[5m])))`                                  |
| API latency (writes) | p95 < 500 ms                                   | same with `method=~"POST\|PUT\|PATCH\|DELETE"`                                                                                              |
| Background jobs      | 99 % of jobs succeed (after retries)           | `sum(rate(sep_jobs_total{outcome="completed"}[1d])) / sum(rate(sep_jobs_total{outcome=~"completed\|failed"}[1d]))`                          |
| Search freshness     | rules searchable ≤ 2 min after a push          | worker log `RuleIndexer` + `sep_queue_jobs{queue="detection",state="waiting"}`                                                              |
| Recovery (ADR-0021)  | RPO ≤ 24 h (≤ 15 min with RDS PITR), RTO ≤ 4 h | DR drill report `tests/security/reports/dr-drill.json`                                                                                      |

The load-test thresholds (`make perf`) are the latency SLOs; measured capacity
is in [docs/performance](../performance/README.md).

## Where to look

| What        | Local                                                                       | AWS reference                     |
| ----------- | --------------------------------------------------------------------------- | --------------------------------- |
| Dashboards  | Grafana `http://localhost:13001` → "SEP overview" (`make up-observability`) | Grafana / Amazon Managed Grafana  |
| Metrics     | Prometheus `http://localhost:19090`                                         | Prometheus / AMP                  |
| Traces      | Grafana → Explore → Tempo (search by `service.name`, trace id)              | Tempo / X-Ray via OTLP            |
| Logs        | `docker compose logs <service>` (JSON, one line per event)                  | CloudWatch `/sep/<env>/<service>` |
| Errors      | Sentry (when `SENTRY_DSN` is set)                                           | Sentry                            |
| Queue state | `GET /api/v1/system/diagnostics/queues` (diagnostics token)                 | same                              |

Every request carries `x-request-id`; it is in every log line of that request,
in error responses (`requestId`) and as a Sentry tag. Trace ids link API and
worker spans (the job envelope carries `traceparent`).

## Alerts

### service-down

`SepTargetDown` — Prometheus cannot scrape a service for 2 minutes.

1. `docker compose ps` / ECS service events: is the container restarting?
2. Logs of the service: a configuration error is printed as
   `Invalid configuration` with the offending keys (values are never printed).
3. Dependencies: the API waits for PostgreSQL, Redis, OpenSearch init, Forgejo
   init and the converter; `GET /api/v1/health/ready` lists which check fails.
4. Out of memory: see [resources](#resources).
5. If a deploy caused it: roll back to the previous image tag (ECS circuit
   breaker does this automatically for failed health checks).

### high-error-rate

`SepHighErrorRate` — more than 5 % of API requests return 5xx for 10 minutes.

1. Grafana "SEP overview" → errors by route: one route or all?
2. All routes → a dependency: check `health/ready`, PostgreSQL connections
   (`SELECT count(*) FROM pg_stat_activity`), Redis (`INFO clients`).
3. One route → Sentry issue for that route (tag `route`), or logs filtered by
   `"statusCode":5`; follow the `requestId` into the trace.
4. `503` with `queue.unavailable` → Redis is down or full (`noeviction`):
   check `used_memory` vs `maxmemory`.

### latency

`SepSlowRequests` — API p95 above 1 s for 15 minutes.

1. Which routes (dashboard p95 by route)? Trace a slow request in Tempo:
   database spans (`prisma:client:operation`) vs. outbound calls.
2. PostgreSQL: `pg_stat_activity` for waiting sessions; connections in
   "idle in transaction" at the pool limit mean the pool is saturated — scale
   API replicas or raise `DATABASE_POOL_SIZE` within the database's
   `max_connections` budget (replicas × pool size + worker + migrator).
3. API CPU near the limit → scale out (the API is stateless).
4. Tracing overhead: keep `OTEL_TRACES_SAMPLE_RATIO` ≤ 0.1 in production
   (sampling all traces cost ~40 % throughput in the load test).

### queue-backlog

`SepQueueBacklog` — more than 500 jobs waiting in a queue for 15 minutes.

1. Is the worker running and consuming (`sep_jobs_total` increasing)?
2. Which queue? `detection` after mass pushes is expected to catch up;
   `integration`/`deployment` waiting means vendor calls are slow — check
   `sep_job_duration_seconds` and integration health in the API.
3. Scale workers (BullMQ consumers are safe to run in parallel; jobs are
   idempotent and locked per repository/deployment).

### job-failures

`SepJobFailures` — more than 10 failed jobs in a queue within 15 minutes.

1. Sentry (final failures only) or worker logs with `"outcome":"failed"`.
2. Typical causes: vendor credentials revoked (integration health turns
   `unhealthy`), Forgejo unavailable (git jobs), converter timeouts.
3. Failed jobs stay in BullMQ for inspection; once the cause is fixed, users
   re-run the action (deployments must be requested again by design).

### resources

`SepProcessMemoryHigh` — a process uses more than 1.5 GB resident memory.

1. Which service? A steady climb without traffic growth suggests a leak:
   capture a heap snapshot in staging, not production.
2. The worker holds repository trees while indexing (5 000 files × 256 KiB
   limit); large repositories cause short peaks.
3. Restarting the container is safe (jobs are retried); raise the memory limit
   only after the cause is known.

## Routine tasks

| Task                      | How                                                                                 | Frequency               |
| ------------------------- | ----------------------------------------------------------------------------------- | ----------------------- |
| Backup                    | `make backup` (cron/scheduled task) — see [disaster recovery](disaster-recovery.md) | daily (+ RDS PITR)      |
| DR drill                  | `DRILL_CONFIRM=destroy-local-data make dr-drill` in a non-production environment    | monthly, after upgrades |
| Vulnerability scan + SBOM | `make scan`, `make sbom` (CI does both on every run)                                | every build             |
| DAST                      | `make dast` against staging                                                         | every release           |
| Load test                 | `USERS=50 DURATION=5m make perf` against staging                                    | every release           |
| Secret rotation           | [secret rotation](secret-rotation.md)                                               | per policy / incident   |
| Rebuild search            | `docker compose exec worker node apps/worker/dist/cli/reindex-search.js`            | after restore           |
| Platform operators        | `scripts/platform-operator.sh`                                                      | on demand               |
