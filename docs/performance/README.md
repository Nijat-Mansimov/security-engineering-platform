# Performance

Load tests: `tests/performance/api-load.js` (k6, `make perf`). The script
creates real Keycloak users and workspaces in `setup`, then runs two
scenarios against the API:

- **reads** — constant virtual users cycling through `/users/me`, workspace
  list and detail, usage, conversion list and rule search;
- **writes** — constant arrival rate of `POST` conversions (each one queues a
  worker job and a webhook dispatch).

Thresholds (= latency SLOs): failed requests < 1 %, reads p95 < 300 ms and
p99 < 800 ms, writes p95 < 500 ms. `make perf` raises the per-IP rate limit for
the test only and restores it afterwards.

```bash
USERS=50 DURATION=2m WRITE_RATE=20 make perf
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318 USERS=50 DURATION=2m WRITE_RATE=20 make perf   # with tracing
```

## Results (local, 2026-11-21)

Environment: Docker Desktop on Apple Silicon, 4 CPUs for the VM, every
service as a single container (API, worker, PostgreSQL, Redis, OpenSearch,
Forgejo, Keycloak and k6 on the same machine). Absolute numbers are
indicative only; the comparison between runs is the point.

| Run | Load                        | Tracing      | Throughput | Errors | Reads p95 | Writes p95 |
| --- | --------------------------- | ------------ | ---------: | -----: | --------: | ---------: |
| 1   | 10 VU, 1 min                | 100 %        |  507 req/s |    0 % |   40.7 ms |      52 ms |
| 2   | 50 VU + 20 writes/s, 2 min  | 100 %        |  377 req/s |    0 % |    280 ms |     345 ms |
| 3   | same as 2                   | off          |  633 req/s |    0 % |    150 ms |     192 ms |
| 4   | same as 2, **after tuning** | 10 % sampled |  527 req/s |    0 % |    173 ms |     239 ms |

## Findings and tuning

Diagnosis at run 2 (traces, `pg_stat_activity`, container CPU):

1. **API CPU-bound** (~170 % of 4 CPUs).
2. **Prisma pool saturated** — default pool (2 × CPUs + 1 = 9) with every
   connection busy; requests queued for a connection.
3. **Tracing overhead** — ~147 spans per request (mostly Prisma engine
   internals) cost ~40 % throughput (run 2 vs 3).

Changes:

| Change                                                                                                                                          | Where                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `DATABASE_POOL_SIZE` (Prisma `connection_limit`), Compose default 20                                                                            | `@sep/configuration`, PrismaService |
| Head sampling `ParentBased(TraceIdRatio)`, `OTEL_TRACES_SAMPLE_RATIO` default 0.1; worker spans follow the API's decision through `traceparent` | `@sep/observability`                |
| Prisma engine/serialisation spans dropped (`ignoreSpanTypes`), query spans kept                                                                 | `@sep/observability`                |

Result (run 4 vs run 2): +40 % throughput, reads p95 −38 %, writes p95 −31 %,
with tracing still on.

## Scaling guidance

- The API and the worker are stateless: scale horizontally (ECS
  `desired_count`). Keep `replicas × DATABASE_POOL_SIZE + worker pools +
migrator` below PostgreSQL `max_connections` (RDS r7g.large ≈ 1 700).
- Worker throughput scales with replicas; per-repository and per-deployment
  locks keep parallel workers safe.
- The converter is CPU-bound (parsing in a thread pool): scale replicas
  (G-CONV-9).
- Rate limiting is per client IP in Redis (shared across API replicas);
  monthly API quotas per tenant come from entitlements.
- Not yet measured: Git push/clone throughput through the Git gateway,
  indexing of very large repositories (5 000 files / 256 KiB per file limits),
  connector-agent fan-out. These belong in the next load-test iteration.
