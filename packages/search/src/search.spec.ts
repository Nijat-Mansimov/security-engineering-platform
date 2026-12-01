import { buildRuleSearchQuery, InvalidSearchScopeError } from './rules-index';
import { OpenSearchClient, SearchRequestError, SearchUnavailableError } from './client';

describe('buildRuleSearchQuery', () => {
  const tenantScope = { kind: 'tenant' as const, tenantId: 't1', repositoryIds: ['r1', 'r2'] };

  it('always confines tenant queries to the tenant and readable repositories', () => {
    const body = buildRuleSearchQuery({ scope: tenantScope, from: 0, size: 20 }) as {
      query: { bool: { filter: unknown[] } };
    };
    expect(body.query.bool.filter).toEqual(
      expect.arrayContaining([
        { term: { tenant_id: 't1' } },
        { terms: { repository_id: ['r1', 'r2'] } },
      ]),
    );
  });

  it('an empty readable set matches nothing (never everything)', () => {
    const body = buildRuleSearchQuery({
      scope: { ...tenantScope, repositoryIds: [] },
      from: 0,
      size: 20,
    }) as {
      query: { bool: { filter: unknown[] } };
    };
    expect(body.query.bool.filter).toContainEqual({ terms: { repository_id: [] } });
  });

  it('public scope only matches public repositories', () => {
    const body = buildRuleSearchQuery({
      scope: { kind: 'public' },
      text: 'lsass',
      from: 0,
      size: 5,
    }) as {
      query: { bool: { filter: unknown[]; must: unknown[] } };
    };
    expect(body.query.bool.filter).toEqual([{ term: { repository_visibility: 'PUBLIC' } }]);
    expect(JSON.stringify(body.query.bool.must)).toContain('lsass');
  });

  it('rejects missing or unknown scopes', () => {
    expect(() =>
      buildRuleSearchQuery({
        scope: { kind: 'tenant', tenantId: '', repositoryIds: [] },
        from: 0,
        size: 1,
      }),
    ).toThrow(InvalidSearchScopeError);
    expect(() =>
      buildRuleSearchQuery({ scope: { kind: 'all' } as never, from: 0, size: 1 }),
    ).toThrow(InvalidSearchScopeError);
  });

  it('technique filters include sub-techniques; query text is never returned', () => {
    const body = buildRuleSearchQuery({
      scope: tenantScope,
      filters: { technique: 'T1003', severity: ['high'] },
      from: 0,
      size: 1,
    });
    expect(JSON.stringify(body)).toContain('"prefix":{"techniques":"T1003."}');
    expect(body._source).toEqual({ excludes: ['query_text'] });
  });
});

describe('OpenSearchClient', () => {
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('sends basic auth and maps errors without leaking credentials', async () => {
    const calls: RequestInit[] = [];
    const client = new OpenSearchClient(
      { url: 'http://os:9200/', username: 'u', password: 'p@ss' },
      (async (_u: string, init: RequestInit) => {
        calls.push(init);
        return ok({ error: { type: 'index_not_found_exception' } }, 404);
      }) as unknown as typeof fetch,
    );
    const error = await client.search('x', {}).catch((e) => e);
    expect(error).toBeInstanceOf(SearchRequestError);
    expect(error.reason).toBe('index_not_found_exception');
    expect(String(error.message)).not.toContain('p@ss');
    expect((calls[0]!.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from('u:p@ss').toString('base64')}`,
    );
  });

  it('treats network failures and 5xx as unavailability', async () => {
    const down = new OpenSearchClient(
      { url: 'http://os', username: 'u', password: 'p' },
      (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    );
    await expect(down.ping()).rejects.toBeInstanceOf(SearchUnavailableError);
    const err500 = new OpenSearchClient(
      { url: 'http://os', username: 'u', password: 'p' },
      (async () => ok({}, 503)) as unknown as typeof fetch,
    );
    await expect(err500.ping()).rejects.toBeInstanceOf(SearchUnavailableError);
  });

  it('fails bulk requests when an item fails', async () => {
    const client = new OpenSearchClient(
      { url: 'http://os', username: 'u', password: 'p' },
      (async () =>
        ok({ errors: true, items: [{ index: { status: 400 } }] })) as unknown as typeof fetch,
    );
    await expect(client.bulk('i', [{ index: { id: '1', doc: {} } }])).rejects.toBeInstanceOf(
      SearchRequestError,
    );
  });
});
