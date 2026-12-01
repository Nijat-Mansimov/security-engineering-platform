/**
 * Must be the first import of the worker entry point: OpenTelemetry patches
 * modules when they are loaded (ADR-0020).
 */
import { initSentry, startTracing } from '@sep/observability';
import { setTraceparentProvider } from '@sep/shared-types';
import { currentTraceparent } from '@sep/observability';

const service = process.env.OTEL_SERVICE_NAME ?? 'sep-worker';
const version = process.env.SEP_VERSION ?? '0.1.0';
const environment = process.env.NODE_ENV ?? 'development';

if (
  startTracing({
    serviceName: service,
    serviceVersion: version,
    endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    environment,
  })
) {
  setTraceparentProvider(currentTraceparent);
}
initSentry({ dsn: process.env.SENTRY_DSN, service, environment, release: version });
