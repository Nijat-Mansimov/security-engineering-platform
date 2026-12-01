# Monitoring (ADR-0020)

`make up-observability` starts the stack with the Compose profile
`observability`:

| Component               | Purpose                                                               | Local URL                                                                   |
| ----------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| OpenTelemetry Collector | OTLP receiver (traces), scrubs sensitive attributes                   | internal `otel-collector:4318`                                              |
| Tempo                   | Trace storage (72 h)                                                  | via Grafana                                                                 |
| Prometheus              | Scrapes the internal metrics ports, evaluates `prometheus/alerts.yml` | http://localhost:19090                                                      |
| Grafana                 | Dashboards (`grafana/dashboards`), datasources provisioned            | http://localhost:13001 (admin password: `GRAFANA_ADMIN_PASSWORD` in `.env`) |

Metrics ports (internal only): API and connector gateway `9464`, worker
`9465`, converter `9466`. Sentry is enabled by setting `SENTRY_DSN` (Node) /
`CONVERTER_SENTRY_DSN` (converter). Alert routing (Alertmanager, paging) is
deployment-specific and not part of the local stack; see
`docs/runbooks/operations.md` for what each alert means.
