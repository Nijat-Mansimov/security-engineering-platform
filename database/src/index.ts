import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Single import point for the generated Prisma client so that applications do
 * not depend on '@prisma/client' directly.
 */
export { Prisma, PrismaClient } from '@prisma/client';
export * from './reference-data';
export type {
  AuditLog,
  Rule,
  RuleVersion,
  RuleMetadata,
  GitAccessToken,
  GitInstance,
  GitOrganization,
  GitUserAccount,
  Repository,
  UserSshKey,
  ExternalIdentity,
  MemberRole,
  Organization,
  Role,
  SystemCheck,
  Team,
  TeamMember,
  Tenant,
  TenantMember,
  User,
  Conversion,
  ConversionResult,
  FieldMappingSet,
  Integration,
  IntegrationCredential,
  IntegrationEvent,
  Connector,
  ConnectorEnrollmentToken,
  ConnectorInstance,
  ConnectorJob,
  DeploymentPolicy,
  Deployment,
  DeploymentApproval,
  DeploymentLog,
  WebhookSubscription,
  WebhookDelivery,
  Plan,
  PlanEntitlement,
  Subscription,
  EntitlementOverride,
  UsageRecord,
  ServiceAccount,
  ApiKey,
  TenantSsoConnection,
  ScimToken,
  ScimUser,
  ScimGroup,
  TenantSecurityPolicy,
  GitInstanceCredential,
} from '@prisma/client';
export {
  ConversionMode,
  ConversionStatus,
  IntegrationEnvironment,
  IntegrationExecutionMode,
  IntegrationStatus,
  IntegrationHealth,
  ConnectorStatus,
  ConnectorHealth,
  ConnectorInstanceStatus,
  ConnectorJobType,
  ConnectorJobStatus,
  DeploymentAction,
  DeploymentStatus,
  ApprovalDecision,
  WebhookStatus,
  WebhookDeliveryStatus,
  UserKind,
  PlanStatus,
  SubscriptionStatus,
  ServiceAccountStatus,
  SsoConnectionStatus,
  GitInstanceStatus,
  RepositoryIndexStatus,
  RuleDeploymentStatus,
  RuleFormat,
  RuleMetadataKind,
  RuleSeverity,
  RuleStatus,
  RuleValidationStatus,
  GitInstanceKind,
  MemberStatus,
  RepositoryStatus,
  RepositoryVisibility,
  RoleScope as DbRoleScope,
  TenantKind,
  TenantStatus,
  UserStatus,
} from '@prisma/client';

export const SystemCheckKind = {
  QUEUE_PING: 'queue.ping',
} as const;

export const SystemCheckStatus = {
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
} as const;

export type DbTransaction = Prisma.TransactionClient;

export interface DbContext {
  /** Tenant whose rows are visible/writable. Null = no tenant context. */
  tenantId?: string | null;
  /** Acting user; enables "my memberships" visibility without a tenant context. */
  userId?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidDbContextError extends Error {
  constructor(field: string) {
    super(`Invalid database context: ${field} has an invalid format`);
    this.name = 'InvalidDbContextError';
  }
}

function assertUuid(field: string, value: string | null | undefined): void {
  if (value !== null && value !== undefined && !UUID_RE.test(value)) {
    throw new InvalidDbContextError(field);
  }
}

/**
 * Runs `fn` in a transaction whose PostgreSQL RLS context is set to the given
 * tenant/user (ADR-0004). This is the only sanctioned way to access
 * tenant-owned tables. The settings are transaction-local (`is_local = true`)
 * so they cannot leak across pooled connections.
 */
export async function withDbContext<T>(
  client: PrismaClient,
  context: DbContext,
  fn: (tx: DbTransaction) => Promise<T>,
  options: { timeoutMs?: number; isolationLevel?: Prisma.TransactionIsolationLevel } = {},
): Promise<T> {
  assertUuid('tenantId', context.tenantId);
  assertUuid('userId', context.userId);
  return client.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${context.tenantId ?? ''}, true),
                                set_config('app.user_id', ${context.userId ?? ''}, true)`;
      return fn(tx);
    },
    {
      maxWait: 5_000,
      timeout: options.timeoutMs ?? 10_000,
      ...(options.isolationLevel ? { isolationLevel: options.isolationLevel } : {}),
    },
  );
}

/**
 * Switches the RLS context inside an already open transaction (used by
 * operations that legitimately span two tenants, e.g. repository transfer).
 */
export async function setDbContext(tx: DbTransaction, context: DbContext): Promise<void> {
  assertUuid('tenantId', context.tenantId);
  assertUuid('userId', context.userId);
  await tx.$queryRaw`SELECT set_config('app.tenant_id', ${context.tenantId ?? ''}, true),
                            set_config('app.user_id', ${context.userId ?? ''}, true)`;
}

/**
 * Declares, for the current transaction only, the tenant a repository may be
 * transferred to (policy `repositories_transfer`). Call only after the actor
 * has been authorized on both tenants.
 */
export async function allowRepositoryTransferTo(
  tx: DbTransaction,
  targetTenantId: string,
): Promise<void> {
  assertUuid('targetTenantId', targetTenantId);
  await tx.$queryRaw`SELECT set_config('app.transfer_target_tenant_id', ${targetTenantId}, true)`;
}

const HEX64_RE = /^[0-9a-f]{64}$/;

/**
 * Connector gateway lookups before the tenant is known (ADR-0016): makes the
 * connector instance with this certificate fingerprint, or the enrollment
 * token with this hash, visible in the current transaction only (SELECT-only
 * policies). Call only with values derived from a verified client
 * certificate or a presented enrollment token.
 */
export async function setConnectorLookup(
  tx: DbTransaction,
  lookup: { certFingerprint?: string; enrollmentTokenHash?: string },
): Promise<void> {
  const fingerprint = lookup.certFingerprint ?? '';
  const tokenHash = lookup.enrollmentTokenHash ?? '';
  if (fingerprint && !HEX64_RE.test(fingerprint))
    throw new InvalidDbContextError('certFingerprint');
  if (tokenHash && !HEX64_RE.test(tokenHash))
    throw new InvalidDbContextError('enrollmentTokenHash');
  await tx.$queryRaw`SELECT set_config('app.connector_fingerprint', ${fingerprint}, true),
                            set_config('app.connector_enrollment_hash', ${tokenHash}, true)`;
}

/**
 * Lookups before the tenant is known by the hash of a presented secret
 * (API key, SCIM token) or a billing-provider reference (ADR-0018, ADR-0017).
 * SELECT-only policies; values are validated before use.
 */
export async function setSecretLookup(
  tx: DbTransaction,
  lookup: { apiKeyHash?: string; scimTokenHash?: string; billingSubscriptionRef?: string },
): Promise<void> {
  const apiKey = lookup.apiKeyHash ?? '';
  const scim = lookup.scimTokenHash ?? '';
  const billing = lookup.billingSubscriptionRef ?? '';
  if (apiKey && !HEX64_RE.test(apiKey)) throw new InvalidDbContextError('apiKeyHash');
  if (scim && !HEX64_RE.test(scim)) throw new InvalidDbContextError('scimTokenHash');
  if (billing && !/^[A-Za-z0-9_.:-]{1,255}$/.test(billing)) {
    throw new InvalidDbContextError('billingSubscriptionRef');
  }
  await tx.$queryRaw`SELECT set_config('app.api_key_hash', ${apiKey}, true),
                            set_config('app.scim_token_hash', ${scim}, true),
                            set_config('app.billing_subscription_ref', ${billing}, true)`;
}

/** True when the error is a unique-constraint violation (optionally on `target` columns). */
export function isUniqueViolation(error: unknown, target?: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return false;
  }
  if (!target) return true;
  const meta = error.meta?.target;
  return Array.isArray(meta) ? meta.includes(target) : String(meta ?? '').includes(target);
}
