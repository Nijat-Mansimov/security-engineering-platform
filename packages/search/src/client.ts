export interface OpenSearchConfig {
  url: string;
  username: string;
  password: string;
  timeoutMs?: number;
}

export class SearchUnavailableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'SearchUnavailableError';
  }
}

export class SearchRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly reason: string,
  ) {
    super(`OpenSearch request failed with HTTP ${status}: ${reason}`);
    this.name = 'SearchRequestError';
  }
}

/** Minimal OpenSearch REST client (no SDK dependency). Credentials never appear in errors. */
export class OpenSearchClient {
  private readonly base: string;
  private readonly auth: string;
  private readonly timeoutMs: number;

  constructor(
    config: OpenSearchConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.base = config.url.replace(/\/$/, '');
    this.auth = `Basic ${Buffer.from(`${config.username}:${config.password}`).toString('base64')}`;
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  async request<T>(method: string, path: string, body?: unknown, ndjson = false): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          authorization: this.auth,
          accept: 'application/json',
          ...(body !== undefined
            ? { 'content-type': ndjson ? 'application/x-ndjson' : 'application/json' }
            : {}),
        },
        body: body === undefined ? undefined : ndjson ? (body as string) : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      throw new SearchUnavailableError(`OpenSearch ${method} ${path} unreachable`, error);
    }
    const text = await response.text();
    if (!response.ok) {
      let reason = 'unknown';
      try {
        const parsed = JSON.parse(text) as { error?: { type?: string } | string };
        reason =
          typeof parsed.error === 'string' ? parsed.error : (parsed.error?.type ?? 'unknown');
      } catch {
        reason = 'unparseable';
      }
      if (response.status >= 500)
        throw new SearchUnavailableError(`OpenSearch ${method} ${path}: ${response.status}`);
      throw new SearchRequestError(response.status, reason.slice(0, 120));
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async ping(): Promise<void> {
    await this.request('GET', '/_cluster/health?timeout=2s');
  }

  /** Creates the index if missing (idempotent). */
  async ensureIndex(name: string, definition: unknown): Promise<void> {
    try {
      await this.request('HEAD', `/${encodeURIComponent(name)}`);
      return;
    } catch (error) {
      if (!(error instanceof SearchRequestError && error.status === 404)) throw error;
    }
    try {
      await this.request('PUT', `/${encodeURIComponent(name)}`, definition);
    } catch (error) {
      if (
        error instanceof SearchRequestError &&
        error.reason === 'resource_already_exists_exception'
      )
        return;
      throw error;
    }
  }

  /** Bulk index/delete; throws if any item failed. */
  async bulk(
    index: string,
    operations: Array<{ index: { id: string; doc: unknown } } | { delete: { id: string } }>,
  ): Promise<void> {
    if (operations.length === 0) return;
    const lines: string[] = [];
    for (const op of operations) {
      if ('index' in op) {
        lines.push(
          JSON.stringify({ index: { _index: index, _id: op.index.id } }),
          JSON.stringify(op.index.doc),
        );
      } else {
        lines.push(JSON.stringify({ delete: { _index: index, _id: op.delete.id } }));
      }
    }
    const result = await this.request<{
      errors: boolean;
      items: Array<Record<string, { status: number }>>;
    }>('POST', '/_bulk?refresh=wait_for', `${lines.join('\n')}\n`, true);
    if (result.errors) {
      const failed = result.items
        .map((item) => Object.values(item)[0])
        .filter((r) => r && r.status >= 300 && r.status !== 404).length;
      if (failed > 0) throw new SearchRequestError(500, `${failed} bulk operation(s) failed`);
    }
  }

  async search<T>(
    index: string,
    body: unknown,
  ): Promise<{ total: number; hits: Array<{ id: string; source: T }> }> {
    const result = await this.request<{
      hits: { total: { value: number }; hits: Array<{ _id: string; _source: T }> };
    }>('POST', `/${encodeURIComponent(index)}/_search`, body);
    return {
      total: result.hits.total.value,
      hits: result.hits.hits.map((h) => ({ id: h._id, source: h._source })),
    };
  }

  async deleteByQuery(index: string, query: unknown): Promise<void> {
    await this.request(
      'POST',
      `/${encodeURIComponent(index)}/_delete_by_query?refresh=true&conflicts=proceed`,
      { query },
    );
  }

  async updateByQuery(
    index: string,
    query: unknown,
    script: { source: string; params: Record<string, unknown> },
  ): Promise<void> {
    await this.request(
      'POST',
      `/${encodeURIComponent(index)}/_update_by_query?refresh=true&conflicts=proceed`,
      {
        query,
        script: { lang: 'painless', ...script },
      },
    );
  }
}
