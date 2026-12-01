import type { AdapterContext, HttpTransport, OutboundRequest } from '@sep/integration-sdk';
import { ProviderRegistry } from '@sep/integration-sdk';
import { SplunkAdapter, splunkConfigSchema, type SplunkConfig } from './index';

const TOKEN = 'fake-' + 'z'.repeat(30);

function fakeHttp(handler: (req: OutboundRequest) => { status: number; body?: unknown }) {
  const calls: OutboundRequest[] = [];
  const http: HttpTransport = {
    request: async (req) => {
      calls.push(req);
      const { status, body } = handler(req);
      return {
        status,
        headers: {},
        body: typeof body === 'string' ? body : JSON.stringify(body ?? {}),
      };
    },
  };
  return { http, calls };
}

const rule = {
  uid: 'win-001',
  name: 'Suspicious PowerShell',
  description: null,
  severity: 'HIGH' as const,
  dialect: 'splunk:spl',
  query: 'index=main process_name="powershell.exe"',
  commitSha: 'a'.repeat(40),
};

function ctx(http: HttpTransport): AdapterContext<SplunkConfig> {
  return {
    config: splunkConfigSchema.parse({ baseUrl: 'https://splunk.example:8089' }),
    credential: { kind: 'splunk_token', secret: TOKEN },
    http,
  };
}

describe('SplunkAdapter', () => {
  const adapter = new SplunkAdapter();

  it('is a valid registry entry declaring all seven capabilities', () => {
    expect(new ProviderRegistry([adapter]).get('splunk')).toBe(adapter);
    expect(adapter.descriptor.capabilities).toHaveLength(7);
  });

  it('creates a saved search when missing and updates it otherwise', async () => {
    let exists = false;
    const { http, calls } = fakeHttp((req) => {
      if (req.method === 'GET') return { status: exists ? 200 : 404, body: { entry: [] } };
      exists = true;
      return { status: 201 };
    });
    await expect(adapter.deployRule(ctx(http), rule)).resolves.toEqual({
      externalId: 'SEP-win-001',
      outcome: 'created',
    });
    const create = calls[1]!;
    expect(create.url).toContain('/servicesNS/nobody/search/saved/searches?output_mode=json');
    const form = new URLSearchParams(create.body);
    expect(form.get('name')).toBe('SEP-win-001');
    expect(form.get('search')).toBe('search index=main process_name="powershell.exe"');
    expect(form.get('is_scheduled')).toBe('1');
    expect(form.get('alert.severity')).toBe('5');
    expect(create.headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    await expect(adapter.deployRule(ctx(http), rule)).resolves.toMatchObject({
      outcome: 'updated',
    });
    expect(calls[3]!.url).toContain('/saved/searches/SEP-win-001?');
    expect(new URLSearchParams(calls[3]!.body).get('name')).toBeNull();
  });

  it('validates with the parser endpoint without running a search', async () => {
    const { http, calls } = fakeHttp((req) =>
      req.url.includes('broken')
        ? { status: 400, body: { messages: [{ type: 'FATAL', text: 'Unknown search command' }] } }
        : { status: 200, body: {} },
    );
    await expect(adapter.validateRule(ctx(http), rule)).resolves.toEqual({
      valid: true,
      messages: [],
    });
    expect(calls[0]!.url).toContain('/services/search/parser?');
    expect(calls[0]!.url).toContain('parse_only=t');
    await expect(adapter.validateRule(ctx(http), { ...rule, query: '| broken' })).resolves.toEqual({
      valid: false,
      messages: ['Unknown search command'],
    });
  });

  it('reports status and content drift', async () => {
    const { http } = fakeHttp(() => ({
      status: 200,
      body: {
        entry: [
          {
            name: 'SEP-win-001',
            content: { search: 'search index=other', disabled: false, is_scheduled: true },
          },
        ],
      },
    }));
    await expect(adapter.getRuleStatus(ctx(http), 'win-001', rule)).resolves.toEqual({
      exists: true,
      enabled: true,
      externalId: 'SEP-win-001',
      contentMatches: false,
    });
  });

  it('maps errors without leaking the token', async () => {
    const { http } = fakeHttp(() => ({ status: 401, body: 'denied' }));
    await expect(adapter.deployRule(ctx(http), rule)).rejects.toMatchObject({
      code: 'integration.auth_failed',
    });
    const health = await adapter.healthCheck(ctx(http));
    expect(health).toMatchObject({ healthy: false, errorCode: 'integration.auth_failed' });
    expect(JSON.stringify(health)).not.toContain(TOKEN);
    const unavailable = fakeHttp(() => ({ status: 503 }));
    await expect(adapter.deleteRule(ctx(unavailable.http), 'win-001')).rejects.toMatchObject({
      code: 'integration.unavailable',
      retryable: true,
    });
  });

  it('refuses rules in other dialects and missing credentials', async () => {
    const { http } = fakeHttp(() => ({ status: 200 }));
    await expect(
      adapter.deployRule(ctx(http), { ...rule, dialect: 'cortex-xsiam:xql' }),
    ).rejects.toMatchObject({
      code: 'integration.dialect_unsupported',
    });
    await expect(
      adapter.deployRule({ ...ctx(http), credential: null }, rule),
    ).rejects.toMatchObject({
      code: 'integration.credential_missing',
    });
  });

  it('rejects unsafe configuration', () => {
    expect(() => splunkConfigSchema.parse({ baseUrl: 'https://s', app: '../x' })).toThrow();
    expect(() => splunkConfigSchema.parse({ baseUrl: 'https://s', extra: 1 })).toThrow();
  });
});
