# ADR-0020: Observability — OpenTelemetry traces, Prometheus metrics, Grafana, Sentry

- Status: Accepted
- Date: 2026-11-22
- Builds on: ADR-0002, ADR-0005

## Context

Phase 7 (production hardening) needs request tracing across API → queue →
worker → converter, service and business metrics with alerts, dashboards and
error reporting. The master prompt fixes the tools: OpenTelemetry,
Prometheus, Grafana, Sentry. Telemetry must not leak secrets or tenant
content (queries, rule text).

## Decision

- **Traces**: OpenTelemetry SDK in the API, connector gateway and worker
  (HTTP/Fastify, PostgreSQL via Prisma, Redis/BullMQ context propagation) and
  in the converter (FastAPI). Export over OTLP to an OpenTelemetry Collector,
  stored in Grafana Tempo locally (any OTLP backend in production). The
  correlation id of a request is a span attribute; job envelopes carry the
  W3C trace context so a conversion or deployment can be followed into the
  worker. Disabled unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set.
- **Metrics**: Prometheus exposition on an **internal port** (never the public
  listener): `METRICS_PORT` for API/gateway/worker, `/metrics` on the
  converter's internal port. Metrics: HTTP request rate/latency/status by route
  template (never raw URLs), BullMQ queue depth and job outcomes/duration,
  business counters (conversions, deployments, webhook deliveries, connector
  health), process metrics. Labels never contain tenant ids, user ids or
  query text (cardinality and privacy).
- **Dashboards and alerts**: Grafana dashboards and Prometheus alert rules are
  versioned in `infrastructure/monitoring` and provisioned automatically
  (Compose profile `observability`).
- **Errors**: Sentry is opt-in (`SENTRY_DSN`); only unexpected 5xx errors and
  failed jobs are reported; request headers, bodies, cookies and query
  strings are stripped before sending.

## Consequences

- Telemetry adds a few dependencies (OpenTelemetry SDK, prom-client, Sentry
  SDK); all are optional at runtime.
- The Go connector agent is not instrumented yet (gap register).
