import {
  ConverterClient,
  ConverterProtocolError,
  ConverterUnavailableError,
  signRequest,
  type ConverterResult,
} from './converter';

const SECRET = 'fake-' + 'x'.repeat(40);

const RESULT: ConverterResult = {
  sourceDialect: 'microsoft-sentinel:kql',
  targetDialect: 'splunk:spl',
  mode: 'strict',
  status: 'succeeded',
  method: 'deterministic',
  query: 'tag=process tag=report process_name="a.exe"',
  warnings: [],
  unsupported: [],
  fieldMappings: [
    {
      sourceField: 'FileName',
      canonicalField: 'process.name',
      targetField: 'process_name',
      status: 'mapped',
    },
  ],
  semanticDifferences: [],
  validation: { targetSyntaxValid: true, roundTripEquivalent: true, diagnostics: [] },
  reviewRequired: false,
  error: null,
  logicalSource: 'edr.process',
  ai: null,
  profile: { name: 'default', version: '2026.11.1' },
  engineVersion: '0.2.0',
};

function fakeFetch(
  status: number,
  body: unknown,
  capture?: (url: string, init: RequestInit) => void,
) {
  return (async (url: string, init: RequestInit) => {
    capture?.(url, init);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

describe('signRequest', () => {
  it('matches the Python service implementation (shared test vector)', () => {
    expect(signRequest(SECRET, '1700000000', 'POST', '/api/v1/convert', '{"a":1}')).toBe(
      'v1=40823231494c077c78cc658f927d06a6921f15a567809c9a24b3f46b53c8a5ec',
    );
  });

  it('binds method, path and body', () => {
    const base = signRequest(SECRET, '1', 'POST', '/a', 'x');
    expect(signRequest(SECRET, '1', 'GET', '/a', 'x')).not.toBe(base);
    expect(signRequest(SECRET, '1', 'POST', '/b', 'x')).not.toBe(base);
    expect(signRequest(SECRET, '1', 'POST', '/a', 'y')).not.toBe(base);
    expect(signRequest(SECRET, '2', 'POST', '/a', 'x')).not.toBe(base);
  });
});

describe('ConverterClient', () => {
  it('rejects weak secrets', () => {
    expect(() => new ConverterClient({ url: 'http://c', secret: 'short' })).toThrow();
  });

  it('signs requests and validates the response contract', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const client = new ConverterClient(
      { url: 'http://converter:8000/', secret: SECRET },
      fakeFetch(200, RESULT, (url, init) => (seen = { url, init })),
      () => 1_700_000_000_000,
    );
    const result = await client.convert(
      { source: 'microsoft-sentinel:kql', target: 'splunk:spl', query: 'q', mode: 'strict' },
      'req-1',
    );
    expect(result.query).toBe(RESULT.query);
    expect(seen?.url).toBe('http://converter:8000/api/v1/convert');
    const headers = seen?.init.headers as Record<string, string>;
    expect(headers['x-sep-timestamp']).toBe('1700000000');
    expect(headers['x-sep-signature']).toBe(
      signRequest(SECRET, '1700000000', 'POST', '/api/v1/convert', String(seen?.init.body)),
    );
    expect(headers['x-request-id']).toBe('req-1');
    expect(seen?.init.redirect).toBe('error');
  });

  it('drops unsafe request ids', async () => {
    let headers: Record<string, string> = {};
    const client = new ConverterClient(
      { url: 'http://c', secret: SECRET },
      fakeFetch(
        200,
        { dialects: [], modes: [] },
        (_u, init) => (headers = init.headers as Record<string, string>),
      ),
    );
    await client.dialects('bad id\r\nx: y');
    expect(headers['x-request-id']).toBeUndefined();
  });

  it('fails closed on unexpected response shapes', async () => {
    const client = new ConverterClient(
      { url: 'http://c', secret: SECRET },
      fakeFetch(200, { ...RESULT, extra: true }),
    );
    await expect(
      client.convert({ source: 'a:b', target: 'c:d', query: 'q', mode: 'strict' }),
    ).rejects.toBeInstanceOf(ConverterProtocolError);
  });

  it('maps 5xx/429/network errors to ConverterUnavailableError and 4xx to protocol errors', async () => {
    const req = { dialect: 'splunk:spl', query: 'x' };
    await expect(
      new ConverterClient({ url: 'http://c', secret: SECRET }, fakeFetch(503, {})).validate(req),
    ).rejects.toBeInstanceOf(ConverterUnavailableError);
    await expect(
      new ConverterClient({ url: 'http://c', secret: SECRET }, fakeFetch(429, {})).validate(req),
    ).rejects.toBeInstanceOf(ConverterUnavailableError);
    const failing = (async () => {
      throw new TypeError('connect ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(
      new ConverterClient({ url: 'http://c', secret: SECRET }, failing).validate(req),
    ).rejects.toBeInstanceOf(ConverterUnavailableError);
    const rejected = new ConverterClient(
      { url: 'http://c', secret: SECRET },
      fakeFetch(400, { error: { code: 'UNSUPPORTED_DIALECT', message: 'x' } }),
    );
    await expect(rejected.validate(req)).rejects.toMatchObject({
      status: 400,
      code: 'UNSUPPORTED_DIALECT',
    });
  });

  it('never puts the secret or the query into error messages', async () => {
    const query = 'SECRET-QUERY-MARKER';
    const client = new ConverterClient({ url: 'http://c', secret: SECRET }, fakeFetch(502, 'oops'));
    try {
      await client.validate({ dialect: 'splunk:spl', query });
      throw new Error('expected failure');
    } catch (error) {
      const text = String(error) + JSON.stringify(error);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(query);
    }
  });
});
