import { context, propagation, trace, SpanStatusCode, type Span } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { PrismaInstrumentation } from '@prisma/instrumentation';

/** Paths that are never traced (probes and metric scrapes). */
const IGNORED_PATHS = [/\/health\//, /\/metrics$/, /\/connector\/v1\/health$/];

export interface TracingOptions {
  serviceName: string;
  serviceVersion: string;
  /** OTLP/HTTP endpoint, e.g. http://otel-collector:4318. Unset = tracing off. */
  endpoint: string | undefined;
  environment: string;
  /** Share of new traces recorded (0..1). Child spans follow the parent's decision. */
  sampleRatio?: number;
}

let sdk: NodeSDK | null = null;

/**
 * Starts OpenTelemetry tracing (ADR-0020). Must run before the instrumented
 * modules are loaded (first import of the entry point). No-op without an
 * endpoint. Query strings and headers are not recorded.
 */
export function startTracing(options: TracingOptions): boolean {
  if (!options.endpoint || sdk) return false;
  sdk = new NodeSDK({
    resource: defaultResource().merge(
      resourceFromAttributes({
        [ATTR_SERVICE_NAME]: options.serviceName,
        [ATTR_SERVICE_VERSION]: options.serviceVersion,
        'deployment.environment.name': options.environment,
      }),
    ),
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(Math.min(1, Math.max(0, options.sampleRatio ?? 0.1))),
    }),
    traceExporter: new OTLPTraceExporter({
      url: `${options.endpoint.replace(/\/$/, '')}/v1/traces`,
    }),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) =>
          IGNORED_PATHS.some((re) => re.test(request.url ?? '')),
        // Never record full URLs with query strings (they can carry search terms).
        requestHook: (span, request) => {
          const url = 'url' in request && typeof request.url === 'string' ? request.url : '';
          if (url) span.setAttribute('url.path', url.split('?')[0]!.slice(0, 200));
        },
        headersToSpanAttributes: {
          client: { requestHeaders: [], responseHeaders: [] },
          server: { requestHeaders: [], responseHeaders: [] },
        },
      }),
      new IORedisInstrumentation({ dbStatementSerializer: (command) => command }),
      // Keep query spans; drop the client's internal engine/serialisation spans (volume, CPU).
      new PrismaInstrumentation({
        ignoreSpanTypes: [
          /^prisma:engine:/,
          /^prisma:client:(serialize|connect|load_engine|detect_platform)/,
        ],
      }),
    ],
  });
  sdk.start();
  return true;
}

export async function stopTracing(): Promise<void> {
  if (sdk) await sdk.shutdown().catch(() => undefined);
  sdk = null;
}

/** W3C `traceparent` of the active span, for job envelopes. */
export function currentTraceparent(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent;
}

const TRACEPARENT_RE = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/**
 * Runs a background job inside a span that continues the trace of the request
 * that enqueued it. Only the job name and ids are recorded, never payloads.
 */
export async function runInJobSpan<T>(
  name: string,
  traceparent: string | undefined,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  const parent =
    traceparent && TRACEPARENT_RE.test(traceparent)
      ? propagation.extract(context.active(), { traceparent })
      : context.active();
  const tracer = trace.getTracer('sep.jobs');
  return tracer.startActiveSpan(
    `job ${name}`,
    { attributes: { 'messaging.operation.name': 'process', ...attributes } },
    parent,
    async (span) => {
      try {
        return await fn(span);
      } catch (error) {
        span.recordException(error instanceof Error ? error : new Error(String(error)));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}
