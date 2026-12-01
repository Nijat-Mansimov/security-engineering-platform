import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ServiceMetrics,
  scrubEvent,
  startMetricsServer,
  startTracing,
  runInJobSpan,
  currentTraceparent,
} from './index';

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    })
      .on('error', reject)
      .end();
  });
}

describe('ServiceMetrics', () => {
  it('serves Prometheus text on /metrics only, without tenant labels', async () => {
    const metrics = new ServiceMetrics('test');
    metrics.httpDuration.observe(
      { method: 'GET', route: '/api/v1/tenants/:tenantId', status_class: '2xx' },
      0.01,
    );
    metrics.jobs.inc({ queue: 'conversion', job: 'conversion.run', outcome: 'completed' });
    const server = startMetricsServer(metrics, 0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;
    const ok = await get(port, '/metrics');
    expect(ok.status).toBe(200);
    expect(ok.body).toContain('sep_http_request_duration_seconds_bucket');
    expect(ok.body).toContain('route="/api/v1/tenants/:tenantId"');
    expect(ok.body).toContain('service="test"');
    expect((await get(port, '/other')).status).toBe(404);
    server.close();
  });

  it('collapses status codes into classes', () => {
    expect(ServiceMetrics.statusClass(201)).toBe('2xx');
    expect(ServiceMetrics.statusClass(503)).toBe('5xx');
  });
});

describe('Sentry scrubbing', () => {
  it('keeps only method and path of requests and drops user data', () => {
    const event = scrubEvent({
      request: {
        method: 'POST',
        url: 'https://api/x?q=secret',
        headers: { authorization: 'Bearer t' },
        data: '{"query":"x"}',
        cookies: 'a',
      },
      user: { id: 'u' },
      extra: { body: 'x' },
      breadcrumbs: [],
    });
    expect(event).toEqual({ request: { method: 'POST', url: 'https://api/x' } });
  });
});

describe('tracing', () => {
  it('is a no-op without an endpoint and jobs still run', async () => {
    expect(
      startTracing({
        serviceName: 's',
        serviceVersion: '1',
        endpoint: undefined,
        environment: 'test',
      }),
    ).toBe(false);
    expect(currentTraceparent()).toBeUndefined();
    await expect(runInJobSpan('x', 'bad', {}, async () => 42)).resolves.toBe(42);
    await expect(
      runInJobSpan('x', undefined, {}, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });
});
