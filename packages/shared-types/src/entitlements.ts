/**
 * Entitlement catalogue (ADR-0017): which features and limits exist. Which
 * plan grants what is data (`plans`, `plan_entitlements`), never code —
 * business logic asks EntitlementService, never compares plan keys.
 */
export const EntitlementKey = {
  SEATS_MAX: 'seats.max',
  PRIVATE_REPOSITORIES_MAX: 'repositories.private.max',
  CONVERSIONS_MONTHLY: 'conversions.monthly',
  API_REQUESTS_MONTHLY: 'api.requests.monthly',
  STORAGE_BYTES: 'storage.bytes',
  INTEGRATIONS_MAX: 'integrations.max',
  CONNECTORS_MAX: 'connectors.max',
  AUDIT_RETENTION_DAYS: 'audit.retention_days',
  SSO_ENTERPRISE: 'sso.enterprise',
  IDENTITY_SCIM: 'identity.scim',
  MFA_ENFORCEMENT: 'security.mfa_enforcement',
  DEDICATED_GIT_INSTANCE: 'git.dedicated_instance',
  DEPLOYMENTS_ADVANCED: 'deployments.advanced',
  SERVICE_ACCOUNTS: 'api.service_accounts',
} as const;
export type EntitlementKey = (typeof EntitlementKey)[keyof typeof EntitlementKey];

export type EntitlementKind = 'boolean' | 'limit';

export interface EntitlementDefinition {
  kind: EntitlementKind;
  unit: 'count' | 'bytes' | 'days' | 'flag';
  description: string;
  /** Usage metric measured against this limit (if any). */
  metric?: UsageMetric;
}

export const UsageMetric = {
  CONVERSIONS: 'conversions',
  API_REQUESTS: 'api.requests',
  STORAGE_BYTES: 'storage.bytes',
} as const;
export type UsageMetric = (typeof UsageMetric)[keyof typeof UsageMetric];

export const ENTITLEMENT_CATALOG: Record<EntitlementKey, EntitlementDefinition> = {
  'seats.max': { kind: 'limit', unit: 'count', description: 'Active human members' },
  'repositories.private.max': {
    kind: 'limit',
    unit: 'count',
    description: 'Private and internal repositories',
  },
  'conversions.monthly': {
    kind: 'limit',
    unit: 'count',
    description: 'Query conversions per calendar month',
    metric: UsageMetric.CONVERSIONS,
  },
  'api.requests.monthly': {
    kind: 'limit',
    unit: 'count',
    description: 'Authenticated API requests per calendar month',
    metric: UsageMetric.API_REQUESTS,
  },
  'storage.bytes': {
    kind: 'limit',
    unit: 'bytes',
    description: 'Git repository storage',
    metric: UsageMetric.STORAGE_BYTES,
  },
  'integrations.max': { kind: 'limit', unit: 'count', description: 'SIEM/XDR integrations' },
  'connectors.max': { kind: 'limit', unit: 'count', description: 'Connector agents' },
  'audit.retention_days': { kind: 'limit', unit: 'days', description: 'Audit log retention' },
  'sso.enterprise': {
    kind: 'boolean',
    unit: 'flag',
    description: 'Enterprise SAML single sign-on',
  },
  'identity.scim': { kind: 'boolean', unit: 'flag', description: 'SCIM user provisioning' },
  'security.mfa_enforcement': {
    kind: 'boolean',
    unit: 'flag',
    description: 'Require MFA for members',
  },
  'git.dedicated_instance': {
    kind: 'boolean',
    unit: 'flag',
    description: 'Dedicated Git hosting instance',
  },
  'deployments.advanced': {
    kind: 'boolean',
    unit: 'flag',
    description: 'Rollback and multi-approval deployment policies',
  },
  'api.service_accounts': {
    kind: 'limit',
    unit: 'count',
    description: 'Service accounts with API keys',
  },
};

export const ENTITLEMENT_KEYS = Object.keys(ENTITLEMENT_CATALOG) as EntitlementKey[];
export const UNLIMITED = -1;

export function isEntitlementKey(value: string): value is EntitlementKey {
  return Object.prototype.hasOwnProperty.call(ENTITLEMENT_CATALOG, value);
}

/** First day of the UTC calendar month containing `date` (metering period). */
export function usagePeriodStart(date: Date = new Date()): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}
