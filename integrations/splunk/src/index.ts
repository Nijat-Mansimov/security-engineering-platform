import {
  AdapterError,
  AdapterErrorCode,
  Capability,
  errorForStatus,
  normalizeQuery,
  type AdapterContext,
  type IntegrationAdapter,
  type OutboundResponse,
  type ProviderDescriptor,
  type RemoteRuleSummary,
  type RuleSnapshot,
} from '@sep/integration-sdk';
import { z } from 'zod';

/**
 * Splunk adapter (ADR-0015): detection rules become scheduled saved searches
 * in one app namespace; validation uses the search parser endpoint, which
 * parses SPL without running it. Authentication: Splunk authentication token
 * (`Authorization: Bearer`).
 */
export const splunkConfigSchema = z
  .object({
    /** Management endpoint, e.g. https://splunk.example.com:8089 */
    baseUrl: z.string().url().max(2048),
    app: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,80}$/)
      .default('search'),
    owner: z
      .string()
      .regex(/^[A-Za-z0-9_.@-]{1,80}$/)
      .default('nobody'),
    cronSchedule: z
      .string()
      .regex(/^[0-9*/,\- ]{9,64}$/)
      .default('*/15 * * * *'),
    earliestTime: z
      .string()
      .regex(/^[-+@a-zA-Z0-9]{1,32}$/)
      .default('-20m'),
    latestTime: z
      .string()
      .regex(/^[-+@a-zA-Z0-9]{1,32}$/)
      .default('now'),
    /** Optional private CA (PEM) for self-signed management certificates. */
    caCertificate: z.string().max(16384).optional(),
  })
  .strict();
export type SplunkConfig = z.infer<typeof splunkConfigSchema>;

export const SPLUNK_CREDENTIAL_KIND = 'splunk_token';

const SEVERITY: Record<string, string> = {
  INFORMATIONAL: '2',
  LOW: '3',
  MEDIUM: '4',
  HIGH: '5',
  CRITICAL: '6',
};

export function savedSearchName(ruleUid: string): string {
  return `SEP-${ruleUid}`;
}

const descriptor: ProviderDescriptor<SplunkConfig> = {
  key: 'splunk',
  name: 'Splunk Enterprise / Splunk Cloud',
  vendor: 'Splunk',
  capabilities: [
    Capability.RULE_READ,
    Capability.RULE_CREATE,
    Capability.RULE_UPDATE,
    Capability.RULE_VALIDATE,
    Capability.RULE_DEPLOY,
    Capability.RULE_DELETE,
    Capability.RULE_STATUS_READ,
  ],
  dialects: ['splunk:spl'],
  credentialKinds: [{ kind: SPLUNK_CREDENTIAL_KIND, description: 'Splunk authentication token' }],
  executionModes: ['DIRECT', 'CONNECTOR'],
  configSchema: splunkConfigSchema as z.ZodType<SplunkConfig>,
  notes: [
    'Verified against a contract stub of the Splunk REST API, not against a live Splunk instance.',
    'Rules are stored as scheduled saved searches named "SEP-<rule id>" in the configured app.',
  ],
};

interface SavedSearchEntry {
  name: string;
  content: {
    search?: string;
    disabled?: boolean | string | number;
    is_scheduled?: boolean | string | number;
  };
}

const entriesSchema = z.object({
  entry: z
    .array(
      z.object({
        name: z.string(),
        content: z.record(z.string(), z.unknown()),
      }),
    )
    .default([]),
});

function truthy(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

export class SplunkAdapter implements IntegrationAdapter<SplunkConfig> {
  readonly descriptor = descriptor;

  private headers(ctx: AdapterContext<SplunkConfig>, form: boolean): Record<string, string> {
    if (!ctx.credential || ctx.credential.kind !== SPLUNK_CREDENTIAL_KIND) {
      throw new AdapterError(AdapterErrorCode.CREDENTIAL_MISSING, 'Splunk token is not configured');
    }
    return {
      Authorization: `Bearer ${ctx.credential.secret}`,
      Accept: 'application/json',
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    };
  }

  private url(
    ctx: AdapterContext<SplunkConfig>,
    path: string,
    query: Record<string, string> = {},
  ): string {
    const url = new URL(path, ctx.config.baseUrl.replace(/\/+$/, '') + '/');
    url.searchParams.set('output_mode', 'json');
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return url.toString();
  }

  private savedSearchesPath(ctx: AdapterContext<SplunkConfig>, name?: string): string {
    const base = `servicesNS/${encodeURIComponent(ctx.config.owner)}/${encodeURIComponent(ctx.config.app)}/saved/searches`;
    return name ? `${base}/${encodeURIComponent(name)}` : base;
  }

  private async send(
    ctx: AdapterContext<SplunkConfig>,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    form?: URLSearchParams,
  ): Promise<OutboundResponse> {
    return ctx.http.request({
      method,
      url,
      headers: this.headers(ctx, !!form),
      ...(form ? { body: form.toString() } : {}),
      ...(ctx.config.caCertificate ? { caCertificate: ctx.config.caCertificate } : {}),
    });
  }

  private parse(response: OutboundResponse, operation: string): SavedSearchEntry[] {
    try {
      return entriesSchema.parse(JSON.parse(response.body)).entry as SavedSearchEntry[];
    } catch {
      throw new AdapterError(
        AdapterErrorCode.INVALID_RESPONSE,
        `${operation}: unexpected response`,
      );
    }
  }

  async healthCheck(ctx: AdapterContext<SplunkConfig>) {
    try {
      const response = await this.send(ctx, 'GET', this.url(ctx, 'services/server/info'));
      if (response.status === 200) return { healthy: true, errorCode: null, detail: null };
      const error = errorForStatus(response.status, 'health check');
      return { healthy: false, errorCode: error.code, detail: error.message };
    } catch (error) {
      if (error instanceof AdapterError)
        return { healthy: false, errorCode: error.code, detail: error.message };
      throw error;
    }
  }

  async validateRule(ctx: AdapterContext<SplunkConfig>, rule: RuleSnapshot) {
    this.assertDialect(rule);
    const response = await this.send(
      ctx,
      'GET',
      this.url(ctx, 'services/search/parser', { q: searchString(rule.query), parse_only: 't' }),
    );
    if (response.status === 200) return { valid: true, messages: [] };
    if (response.status === 400) return { valid: false, messages: parserMessages(response.body) };
    throw errorForStatus(response.status, 'validate');
  }

  async deployRule(ctx: AdapterContext<SplunkConfig>, rule: RuleSnapshot) {
    this.assertDialect(rule);
    const name = savedSearchName(rule.uid);
    const existing = await this.send(ctx, 'GET', this.url(ctx, this.savedSearchesPath(ctx, name)));
    if (existing.status !== 200 && existing.status !== 404) {
      throw errorForStatus(existing.status, 'deploy');
    }
    const form = new URLSearchParams();
    if (existing.status === 404) form.set('name', name);
    form.set('search', searchString(rule.query));
    form.set('description', descriptionFor(rule));
    form.set('cron_schedule', ctx.config.cronSchedule);
    form.set('is_scheduled', '1');
    form.set('disabled', '0');
    form.set('dispatch.earliest_time', ctx.config.earliestTime);
    form.set('dispatch.latest_time', ctx.config.latestTime);
    form.set('alert_type', 'number of events');
    form.set('alert_comparator', 'greater than');
    form.set('alert_threshold', '0');
    form.set('alert.track', '1');
    form.set('alert.severity', SEVERITY[rule.severity ?? 'MEDIUM'] ?? '4');
    const path =
      existing.status === 404 ? this.savedSearchesPath(ctx) : this.savedSearchesPath(ctx, name);
    const response = await this.send(ctx, 'POST', this.url(ctx, path), form);
    if (response.status !== 200 && response.status !== 201) {
      if (response.status === 400) {
        throw new AdapterError(
          AdapterErrorCode.RULE_INVALID,
          'Splunk rejected the saved search',
          false,
          400,
        );
      }
      throw errorForStatus(response.status, 'deploy');
    }
    return {
      externalId: name,
      outcome: existing.status === 404 ? ('created' as const) : ('updated' as const),
    };
  }

  async deleteRule(ctx: AdapterContext<SplunkConfig>, ruleUid: string) {
    const response = await this.send(
      ctx,
      'DELETE',
      this.url(ctx, this.savedSearchesPath(ctx, savedSearchName(ruleUid))),
    );
    if (response.status === 200) return { deleted: true };
    if (response.status === 404) return { deleted: false };
    throw errorForStatus(response.status, 'delete');
  }

  async getRuleStatus(
    ctx: AdapterContext<SplunkConfig>,
    ruleUid: string,
    expected: RuleSnapshot | null,
  ) {
    const name = savedSearchName(ruleUid);
    const response = await this.send(ctx, 'GET', this.url(ctx, this.savedSearchesPath(ctx, name)));
    if (response.status === 404) {
      return {
        exists: false,
        enabled: null,
        externalId: null,
        contentMatches: expected ? false : null,
      };
    }
    if (response.status !== 200) throw errorForStatus(response.status, 'status');
    const entry = this.parse(response, 'status')[0];
    if (!entry) throw new AdapterError(AdapterErrorCode.INVALID_RESPONSE, 'status: empty response');
    const enabled = !truthy(entry.content.disabled) && truthy(entry.content.is_scheduled);
    const contentMatches = expected
      ? normalizeQuery(String(entry.content.search ?? '')) ===
        normalizeQuery(searchString(expected.query))
      : null;
    return { exists: true, enabled, externalId: name, contentMatches };
  }

  async listRules(ctx: AdapterContext<SplunkConfig>): Promise<RemoteRuleSummary[]> {
    const response = await this.send(
      ctx,
      'GET',
      this.url(ctx, this.savedSearchesPath(ctx), { count: '500', search: 'name=SEP-*' }),
    );
    if (response.status !== 200) throw errorForStatus(response.status, 'list');
    return this.parse(response, 'list').map((entry) => ({
      externalId: entry.name,
      name: entry.name,
      enabled: !truthy(entry.content.disabled),
      managedUid: entry.name.startsWith('SEP-') ? entry.name.slice(4) : null,
    }));
  }

  private assertDialect(rule: RuleSnapshot): void {
    if (!descriptor.dialects.includes(rule.dialect)) {
      throw new AdapterError(
        AdapterErrorCode.DIALECT_UNSUPPORTED,
        `Splunk does not accept ${rule.dialect} rules`,
      );
    }
  }
}

/** Saved searches and the parser expect a full search string. */
export function searchString(query: string): string {
  const trimmed = query.trim();
  return trimmed.startsWith('|') || /^search\s/i.test(trimmed) ? trimmed : `search ${trimmed}`;
}

function descriptionFor(rule: RuleSnapshot): string {
  const text = `${rule.name} — managed by Security Engineering Platform (rule ${rule.uid}, commit ${rule.commitSha.slice(0, 12)})`;
  return rule.description ? `${text}\n\n${rule.description}`.slice(0, 4000) : text;
}

function parserMessages(body: string): string[] {
  try {
    const parsed = z
      .object({ messages: z.array(z.object({ text: z.string() })).default([]) })
      .parse(JSON.parse(body));
    return parsed.messages.map((m) => m.text.slice(0, 500)).slice(0, 10);
  } catch {
    return ['Splunk rejected the search'];
  }
}
