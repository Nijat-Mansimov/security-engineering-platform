import { createJobEnvelope, runHealthChecks, systemPingJobSchema } from './index';

describe('job envelope', () => {
  it('creates an envelope that satisfies the system.ping schema', () => {
    const envelope = createJobEnvelope(
      { correlationId: 'req-1', tenantId: null, payload: { note: 'hello' } },
      new Date('2026-01-01T00:00:00.000Z'),
    );
    expect(systemPingJobSchema.parse(envelope)).toEqual({
      version: 1,
      correlationId: 'req-1',
      tenantId: null,
      requestedAt: '2026-01-01T00:00:00.000Z',
      payload: { note: 'hello' },
    });
  });

  it('rejects unknown fields and invalid tenant ids', () => {
    const base = createJobEnvelope({ correlationId: 'req-1', tenantId: null, payload: {} });
    expect(systemPingJobSchema.safeParse({ ...base, extra: true }).success).toBe(false);
    expect(systemPingJobSchema.safeParse({ ...base, tenantId: 'not-a-uuid' }).success).toBe(false);
    expect(
      systemPingJobSchema.safeParse({ ...base, payload: { note: 'x', injected: 1 } }).success,
    ).toBe(false);
  });

  it('rejects a missing correlation id', () => {
    const base = createJobEnvelope({ correlationId: 'req-1', tenantId: null, payload: {} });
    expect(systemPingJobSchema.safeParse({ ...base, correlationId: '' }).success).toBe(false);
  });
});

describe('runHealthChecks', () => {
  it('reports ok when all probes succeed', async () => {
    const report = await runHealthChecks({ a: async () => 1, b: async () => 2 });
    expect(report.status).toBe('ok');
    expect(report.checks.a?.status).toBe('ok');
    expect(report.checks.b?.status).toBe('ok');
  });

  it('reports error without leaking failure details', async () => {
    const failures: string[] = [];
    const report = await runHealthChecks(
      { db: async () => Promise.reject(new Error('password=supersecret')), ok: async () => 1 },
      { onFailure: (name) => failures.push(name) },
    );
    expect(report.status).toBe('error');
    expect(report.checks.db?.status).toBe('error');
    expect(JSON.stringify(report)).not.toContain('supersecret');
    expect(failures).toEqual(['db']);
  });

  it('times out slow probes', async () => {
    const report = await runHealthChecks(
      { slow: () => new Promise((resolve) => setTimeout(resolve, 500)) },
      { timeoutMs: 20 },
    );
    expect(report.checks.slow?.status).toBe('error');
  });
});

describe('converterDialectFor', () => {
  it('only maps languages the converter parses', () => {
    const { converterDialectFor } = jest.requireActual(
      './converter',
    ) as typeof import('./converter');
    expect(converterDialectFor('kql', null)).toBe('microsoft-sentinel:kql');
    expect(converterDialectFor('xql', 'cortex-xdr:xql')).toBe('cortex-xdr:xql');
    expect(converterDialectFor('sigma', 'sigma:sigma')).toBeNull();
    expect(converterDialectFor('aql', null)).toBeNull();
  });
});
