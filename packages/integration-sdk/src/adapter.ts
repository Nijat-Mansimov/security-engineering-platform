import type { z } from 'zod';
import type { HttpTransport } from './http';

/** Capabilities an adapter may declare (master prompt §9). */
export const Capability = {
  RULE_READ: 'rule.read',
  RULE_CREATE: 'rule.create',
  RULE_UPDATE: 'rule.update',
  RULE_VALIDATE: 'rule.validate',
  RULE_DEPLOY: 'rule.deploy',
  RULE_DELETE: 'rule.delete',
  RULE_STATUS_READ: 'rule.status.read',
} as const;
export type Capability = (typeof Capability)[keyof typeof Capability];
export const ALL_CAPABILITIES: readonly Capability[] = Object.values(Capability);

export type ExecutionMode = 'DIRECT' | 'CONNECTOR';
export type RuleSeverityLevel = 'INFORMATIONAL' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

/** What gets deployed: an immutable snapshot taken when the deployment was requested. */
export interface RuleSnapshot {
  uid: string;
  name: string;
  description: string | null;
  severity: RuleSeverityLevel | null;
  dialect: string;
  query: string;
  commitSha: string;
}

export interface CredentialKindDescriptor {
  kind: string;
  description: string;
}

export interface ProviderDescriptor<TConfig = unknown> {
  /** Stable key stored in `integrations.provider`. */
  key: string;
  name: string;
  vendor: string;
  capabilities: readonly Capability[];
  /** Rule dialects the platform accepts natively (no implicit conversion). */
  dialects: readonly string[];
  credentialKinds: readonly CredentialKindDescriptor[];
  executionModes: readonly ExecutionMode[];
  /** Non-secret configuration (base URL, namespace, schedule defaults…). */
  configSchema: z.ZodType<TConfig>;
  /** Notes shown to users, e.g. what has not been verified against a live system. */
  notes: readonly string[];
}

export interface ResolvedCredential {
  kind: string;
  /** Plain secret; exists only in memory for the duration of one call. */
  secret: string;
}

export interface AdapterContext<TConfig = unknown> {
  config: TConfig;
  credential: ResolvedCredential | null;
  http: HttpTransport;
}

export interface HealthResult {
  healthy: boolean;
  errorCode: string | null;
  detail: string | null;
}

export interface ValidationResult {
  valid: boolean;
  /** Vendor parser messages, truncated; never contain credentials. */
  messages: string[];
}

export interface DeployResult {
  externalId: string;
  outcome: 'created' | 'updated';
}

export interface RuleStatusResult {
  exists: boolean;
  enabled: boolean | null;
  externalId: string | null;
  /** True when the deployed query equals the snapshot (whitespace-normalised). */
  contentMatches: boolean | null;
}

export interface RemoteRuleSummary {
  externalId: string;
  name: string;
  enabled: boolean | null;
  managedUid: string | null;
}

/**
 * One vendor adapter. Methods exist exactly for the declared capabilities;
 * the registry verifies this at start-up. Adapters never read the database or
 * environment and never log credentials.
 */
export interface IntegrationAdapter<TConfig = unknown> {
  readonly descriptor: ProviderDescriptor<TConfig>;
  healthCheck(ctx: AdapterContext<TConfig>): Promise<HealthResult>;
  validateRule?(ctx: AdapterContext<TConfig>, rule: RuleSnapshot): Promise<ValidationResult>;
  deployRule?(ctx: AdapterContext<TConfig>, rule: RuleSnapshot): Promise<DeployResult>;
  deleteRule?(ctx: AdapterContext<TConfig>, ruleUid: string): Promise<{ deleted: boolean }>;
  getRuleStatus?(
    ctx: AdapterContext<TConfig>,
    ruleUid: string,
    expected: RuleSnapshot | null,
  ): Promise<RuleStatusResult>;
  listRules?(ctx: AdapterContext<TConfig>): Promise<RemoteRuleSummary[]>;
}

/** Normalises whitespace for "is the deployed content what we sent" checks. */
export function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, ' ').trim();
}
