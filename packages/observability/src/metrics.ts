import { createServer, type Server } from 'node:http';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/**
 * Prometheus metrics (ADR-0020). Served on an internal port only. Labels never
 * contain tenant ids, user ids, raw URLs or query text.
 */
export class ServiceMetrics {
  readonly registry = new Registry();
  readonly httpDuration: Histogram<'method' | 'route' | 'status_class'>;
  readonly jobs: Counter<'queue' | 'job' | 'outcome'>;
  readonly jobDuration: Histogram<'queue' | 'job'>;
  readonly queueDepth: Gauge<'queue' | 'state'>;
  readonly events: Counter<'event' | 'outcome'>;

  constructor(service: string) {
    this.registry.setDefaultLabels({ service });
    collectDefaultMetrics({ register: this.registry, prefix: 'sep_' });
    this.httpDuration = new Histogram({
      name: 'sep_http_request_duration_seconds',
      help: 'HTTP request duration by route template',
      labelNames: ['method', 'route', 'status_class'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });
    this.jobs = new Counter({
      name: 'sep_jobs_total',
      help: 'Background jobs by queue, name and outcome',
      labelNames: ['queue', 'job', 'outcome'],
      registers: [this.registry],
    });
    this.jobDuration = new Histogram({
      name: 'sep_job_duration_seconds',
      help: 'Background job duration',
      labelNames: ['queue', 'job'],
      buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 30, 60, 300],
      registers: [this.registry],
    });
    this.queueDepth = new Gauge({
      name: 'sep_queue_jobs',
      help: 'BullMQ jobs by queue and state',
      labelNames: ['queue', 'state'],
      registers: [this.registry],
    });
    this.events = new Counter({
      name: 'sep_business_events_total',
      help: 'Business events (conversions, deployments, webhooks, connector health)',
      labelNames: ['event', 'outcome'],
      registers: [this.registry],
    });
  }

  /** Status classes keep cardinality low (2xx, 4xx, 5xx …). */
  static statusClass(status: number): string {
    return `${Math.floor(status / 100)}xx`;
  }
}

/** Starts the internal metrics listener (GET /metrics only). */
export function startMetricsServer(
  metrics: ServiceMetrics,
  port: number,
  host = '0.0.0.0',
): Server {
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    metrics.registry
      .metrics()
      .then((body) => {
        response.writeHead(200, { 'content-type': metrics.registry.contentType });
        response.end(body);
      })
      .catch(() => response.writeHead(500).end());
  });
  server.listen(port, host);
  return server;
}
