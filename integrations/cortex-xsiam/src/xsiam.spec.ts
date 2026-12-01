import { createHash } from 'node:crypto';
import {
  ProviderRegistry,
  type AdapterContext,
  type HttpTransport,
  type OutboundRequest,
} from '@sep/integration-sdk';
import { XsiamAdapter, xsiamConfigSchema, type XsiamConfig } from './index';

const KEY = 'fake-' + 'k'.repeat(40);
const rule = {
  uid: 'xsiam-001',
  name: 'Office spawns shell',
  description: null,
  severity: 'CRITICAL' as const,
  dialect: 'cortex-xsiam:xql',
  query: 'dataset = xdr_data | filter event_type = PROCESS',
  commitSha: 'b'.repeat(40),
};

function fakeHttp(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double parses arbitrary JSON
  handler: (req: OutboundRequest, body: any) => { status: number; body?: unknown },
) {
  const calls: OutboundRequest[] = [];
  const http: HttpTransport = {
    request: async (req) => {
      calls.push(req);
      const r = handler(req, req.body ? JSON.parse(req.body) : null);
      return { status: r.status, headers: {}, body: JSON.stringify(r.body ?? {}) };
    },
  };
  return { http, calls };
}

const ctx = (http: HttpTransport, keyType = 'advanced'): AdapterContext<XsiamConfig> => ({
  config: xsiamConfigSchema.parse({
    baseUrl: 'https://api-t.xdr.eu.paloaltonetworks.com',
    apiKeyId: '7',
    keyType,
  }),
  credential: { kind: 'xsiam_api_key', secret: KEY },
  http,
});

describe('XsiamAdapter', () => {
  const adapter = new XsiamAdapter(() => 1_700_000_000_000);

  it('registers without rule.validate', () => {
    expect(new ProviderRegistry([adapter]).has('cortex-xsiam', 'rule.validate')).toBe(false);
  });

  it('signs advanced keys with sha256(key + nonce + timestamp) and never sends the key', async () => {
    const { http, calls } = fakeHttp(() => ({ status: 200, body: { reply: { objects: [] } } }));
    await adapter.healthCheck(ctx(http));
    const h = calls[0]!.headers!;
    expect(h['x-xdr-auth-id']).toBe('7');
    expect(h['x-xdr-timestamp']).toBe('1700000000000');
    expect(h['x-xdr-nonce']).toMatch(/^[0-9a-f]{64}$/);
    expect(h.Authorization).toBe(
      createHash('sha256').update(`${KEY}${h['x-xdr-nonce']}${h['x-xdr-timestamp']}`).digest('hex'),
    );
    expect(JSON.stringify(calls)).not.toContain(KEY);
  });

  it('uses the key directly for standard keys', async () => {
    const { http, calls } = fakeHttp(() => ({ status: 200, body: { reply: { objects: [] } } }));
    await adapter.healthCheck(ctx(http, 'standard'));
    expect(calls[0]!.headers!.Authorization).toBe(KEY);
  });

  it('inserts new rules and updates existing ones by rule_id', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- stub storage
    let stored: any = null;
    const { http, calls } = fakeHttp((req, body) => {
      if (req.url.endsWith('/get'))
        return { status: 200, body: { reply: { objects: stored ? [stored] : [] } } };
      const obj = body.request_data[0];
      const created = !obj.rule_id;
      stored = { ...obj, rule_id: obj.rule_id ?? 42 };
      return {
        status: 200,
        body: {
          reply: created
            ? { added_objects: [{ id: 42 }] }
            : { updated_objects: [{ id: obj.rule_id }] },
        },
      };
    });
    await expect(adapter.deployRule(ctx(http), rule)).resolves.toEqual({
      externalId: '42',
      outcome: 'created',
    });
    const inserted = JSON.parse(calls[1]!.body!).request_data[0];
    expect(inserted).toMatchObject({
      name: 'SEP-xsiam-001',
      severity: 'SEV_050_CRITICAL',
      xql_query: rule.query,
    });
    await expect(adapter.deployRule(ctx(http), rule)).resolves.toEqual({
      externalId: '42',
      outcome: 'updated',
    });
    expect(JSON.parse(calls[3]!.body!).request_data[0].rule_id).toBe(42);
    await expect(adapter.getRuleStatus(ctx(http), 'xsiam-001', rule)).resolves.toMatchObject({
      exists: true,
      contentMatches: true,
    });
  });

  it('deletes by rule id and reports vendor rejections', async () => {
    const { http, calls } = fakeHttp((req) =>
      req.url.endsWith('/get')
        ? { status: 200, body: { reply: { objects: [{ rule_id: 9, name: 'SEP-xsiam-001' }] } } }
        : { status: 200, body: { reply: {} } },
    );
    await expect(adapter.deleteRule(ctx(http), 'xsiam-001')).resolves.toEqual({ deleted: true });
    expect(JSON.parse(calls[1]!.body!).request_data.filters[0].value).toEqual([9]);
    const rejecting = fakeHttp((req) =>
      req.url.endsWith('/get')
        ? { status: 200, body: { reply: { objects: [] } } }
        : { status: 200, body: { reply: { errors: [{ msg: 'bad xql' }] } } },
    );
    await expect(adapter.deployRule(ctx(rejecting.http), rule)).rejects.toMatchObject({
      code: 'integration.rule_invalid',
    });
    const denied = fakeHttp(() => ({ status: 401 }));
    await expect(adapter.healthCheck(ctx(denied.http))).resolves.toMatchObject({
      healthy: false,
      errorCode: 'integration.auth_failed',
    });
  });
});
