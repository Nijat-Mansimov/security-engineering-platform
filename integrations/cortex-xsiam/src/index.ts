import { createHash, randomBytes } from 'node:crypto';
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
 * Cortex XSIAM adapter (ADR-0015): detection rules become correlation rules
 * through the public API (`/public_api/v1/correlations/{get,insert,delete}`).
 * Standard and advanced API keys are supported. There is no parse-only
 * endpoint, so `rule.validate` is not declared: syntax is checked by the
 * platform's converter (Phase 4) before a deployment can be requested.
 */
export const xsiamConfigSchema = z
  .object({
    /** API base, e.g. https://api-<tenant>.xdr.<region>.paloaltonetworks.com */
    baseUrl: z.string().url().max(2048),
    apiKeyId: z.string().regex(/^[0-9]{1,10}$/),
    keyType: z.enum(['standard', 'advanced']).default('advanced'),
    /** Correlation schedule and search window, as accepted by XSIAM. */
    schedule: z
      .string()
      .regex(/^[0-9]{1,3} (minutes|hours?)$/)
      .default('10 minutes'),
    searchWindow: z
      .string()
      .regex(/^[0-9]{1,3} (minutes|hours?|days?)$/)
      .default('20 minutes'),
    timezone: z
      .string()
      .regex(/^[A-Za-z_/+-]{1,64}$/)
      .default('UTC'),
    alertCategory: z
      .string()
      .regex(/^[A-Z_]{1,64}$/)
      .default('OTHER'),
    caCertificate: z.string().max(16384).optional(),
  })
  .strict();
export type XsiamConfig = z.infer<typeof xsiamConfigSchema>;

export const XSIAM_CREDENTIAL_KIND = 'xsiam_api_key';

const SEVERITY: Record<string, string> = {
  INFORMATIONAL: 'SEV_010_INFO',
  LOW: 'SEV_020_LOW',
  MEDIUM: 'SEV_030_MEDIUM',
  HIGH: 'SEV_040_HIGH',
  CRITICAL: 'SEV_050_CRITICAL',
};

export function correlationRuleName(ruleUid: string): string {
  return `SEP-${ruleUid}`;
}

const descriptor: ProviderDescriptor<XsiamConfig> = {
  key: 'cortex-xsiam',
  name: 'Cortex XSIAM',
  vendor: 'Palo Alto Networks',
  capabilities: [
    Capability.RULE_READ,
    Capability.RULE_CREATE,
    Capability.RULE_UPDATE,
    Capability.RULE_DEPLOY,
    Capability.RULE_DELETE,
    Capability.RULE_STATUS_READ,
  ],
  dialects: ['cortex-xsiam:xql'],
  credentialKinds: [{ kind: XSIAM_CREDENTIAL_KIND, description: 'Cortex XSIAM API key' }],
  executionModes: ['DIRECT', 'CONNECTOR'],
  configSchema: xsiamConfigSchema as z.ZodType<XsiamConfig>,
  notes: [
    'Verified against a contract stub of the XSIAM public API, not against a live tenant.',
    'No parse-only endpoint exists; XQL syntax is validated by the platform converter.',
    'Rules are stored as correlation rules named "SEP-<rule id>".',
  ],
};

const ruleSchema = z
  .object({
    rule_id: z.union([z.number(), z.string()]),
    name: z.string(),
    xql_query: z.string().optional(),
    is_enabled: z.boolean().optional(),
  })
  .passthrough();
const getResponseSchema = z.object({
  reply: z.object({ objects: z.array(ruleSchema).default([]) }).passthrough(),
});
const insertResponseSchema = z.object({
  reply: z
    .object({
      added_objects: z
        .array(z.object({ id: z.union([z.number(), z.string()]) }).passthrough())
        .default([]),
      updated_objects: z
        .array(z.object({ id: z.union([z.number(), z.string()]) }).passthrough())
        .default([]),
      errors: z.array(z.unknown()).default([]),
    })
    .passthrough(),
});

export class XsiamAdapter implements IntegrationAdapter<XsiamConfig> {
  readonly descriptor = descriptor;

  constructor(private readonly clock: () => number = Date.now) {}

  private headers(ctx: AdapterContext<XsiamConfig>): Record<string, string> {
    if (!ctx.credential || ctx.credential.kind !== XSIAM_CREDENTIAL_KIND) {
      throw new AdapterError(
        AdapterErrorCode.CREDENTIAL_MISSING,
        'XSIAM API key is not configured',
      );
    }
    const base = {
      'x-xdr-auth-id': ctx.config.apiKeyId,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (ctx.config.keyType === 'standard') return { ...base, Authorization: ctx.credential.secret };
    const nonce = randomBytes(32).toString('hex');
    const timestamp = String(this.clock());
    const signature = createHash('sha256')
      .update(`${ctx.credential.secret}${nonce}${timestamp}`, 'utf8')
      .digest('hex');
    return {
      ...base,
      'x-xdr-nonce': nonce,
      'x-xdr-timestamp': timestamp,
      Authorization: signature,
    };
  }

  private async post(
    ctx: AdapterContext<XsiamConfig>,
    path: string,
    body: unknown,
  ): Promise<OutboundResponse> {
    return ctx.http.request({
      method: 'POST',
      url: new URL(path, ctx.config.baseUrl.replace(/\/+$/, '') + '/').toString(),
      headers: this.headers(ctx),
      body: JSON.stringify(body),
      ...(ctx.config.caCertificate ? { caCertificate: ctx.config.caCertificate } : {}),
    });
  }

  private async find(ctx: AdapterContext<XsiamConfig>, name: string | null) {
    const filters = name ? [{ field: 'name', operator: 'EQ', value: name }] : [];
    const response = await this.post(ctx, 'public_api/v1/correlations/get', {
      request_data: { filters, search_from: 0, search_to: 500 },
    });
    if (response.status !== 200) throw errorForStatus(response.status, 'get correlations');
    try {
      return getResponseSchema.parse(JSON.parse(response.body)).reply.objects;
    } catch {
      throw new AdapterError(
        AdapterErrorCode.INVALID_RESPONSE,
        'get correlations: unexpected response',
      );
    }
  }

  async healthCheck(ctx: AdapterContext<XsiamConfig>) {
    try {
      await this.find(ctx, '__sep_health_check__');
      return { healthy: true, errorCode: null, detail: null };
    } catch (error) {
      if (error instanceof AdapterError)
        return { healthy: false, errorCode: error.code, detail: error.message };
      throw error;
    }
  }

  async deployRule(ctx: AdapterContext<XsiamConfig>, rule: RuleSnapshot) {
    if (!descriptor.dialects.includes(rule.dialect)) {
      throw new AdapterError(
        AdapterErrorCode.DIALECT_UNSUPPORTED,
        `XSIAM does not accept ${rule.dialect} rules`,
      );
    }
    const name = correlationRuleName(rule.uid);
    const existing = (await this.find(ctx, name)).find((r) => r.name === name);
    const object: Record<string, unknown> = {
      name,
      severity: SEVERITY[rule.severity ?? 'MEDIUM'] ?? 'SEV_030_MEDIUM',
      xql_query: rule.query,
      is_enabled: true,
      description: `${rule.name} — managed by Security Engineering Platform (rule ${rule.uid}, commit ${rule.commitSha.slice(0, 12)})`,
      alert_name: rule.name.slice(0, 255),
      alert_category: ctx.config.alertCategory,
      alert_description: (rule.description ?? rule.name).slice(0, 2000),
      execution_mode: 'SCHEDULED',
      search_window: ctx.config.searchWindow,
      simple_schedule: ctx.config.schedule,
      timezone: ctx.config.timezone,
      dataset: 'alerts',
      action: 'ALERTS',
      mapping_strategy: 'AUTO',
    };
    if (existing) object.rule_id = existing.rule_id;
    const response = await this.post(ctx, 'public_api/v1/correlations/insert', {
      request_data: [object],
    });
    if (response.status === 400) {
      throw new AdapterError(
        AdapterErrorCode.RULE_INVALID,
        'XSIAM rejected the correlation rule',
        false,
        400,
      );
    }
    if (response.status !== 200) throw errorForStatus(response.status, 'insert correlation');
    let reply;
    try {
      reply = insertResponseSchema.parse(JSON.parse(response.body)).reply;
    } catch {
      throw new AdapterError(
        AdapterErrorCode.INVALID_RESPONSE,
        'insert correlation: unexpected response',
      );
    }
    if (reply.errors.length > 0) {
      throw new AdapterError(AdapterErrorCode.RULE_INVALID, 'XSIAM rejected the correlation rule');
    }
    const id = existing?.rule_id ?? reply.added_objects[0]?.id ?? reply.updated_objects[0]?.id;
    if (id === undefined)
      throw new AdapterError(AdapterErrorCode.INVALID_RESPONSE, 'insert correlation: no id');
    return {
      externalId: String(id),
      outcome: existing ? ('updated' as const) : ('created' as const),
    };
  }

  async deleteRule(ctx: AdapterContext<XsiamConfig>, ruleUid: string) {
    const name = correlationRuleName(ruleUid);
    const existing = (await this.find(ctx, name)).find((r) => r.name === name);
    if (!existing) return { deleted: false };
    const response = await this.post(ctx, 'public_api/v1/correlations/delete', {
      request_data: { filters: [{ field: 'rule_id', operator: 'EQ', value: [existing.rule_id] }] },
    });
    if (response.status !== 200) throw errorForStatus(response.status, 'delete correlation');
    return { deleted: true };
  }

  async getRuleStatus(
    ctx: AdapterContext<XsiamConfig>,
    ruleUid: string,
    expected: RuleSnapshot | null,
  ) {
    const name = correlationRuleName(ruleUid);
    const existing = (await this.find(ctx, name)).find((r) => r.name === name);
    if (!existing)
      return {
        exists: false,
        enabled: null,
        externalId: null,
        contentMatches: expected ? false : null,
      };
    return {
      exists: true,
      enabled: existing.is_enabled ?? null,
      externalId: String(existing.rule_id),
      contentMatches: expected
        ? normalizeQuery(existing.xql_query ?? '') === normalizeQuery(expected.query)
        : null,
    };
  }

  async listRules(ctx: AdapterContext<XsiamConfig>): Promise<RemoteRuleSummary[]> {
    return (await this.find(ctx, null)).map((r) => ({
      externalId: String(r.rule_id),
      name: r.name,
      enabled: r.is_enabled ?? null,
      managedUid: r.name.startsWith('SEP-') ? r.name.slice(4) : null,
    }));
  }
}
