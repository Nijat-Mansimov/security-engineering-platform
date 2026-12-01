import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { EnvelopeCipher } from '@sep/crypto';
import {
  GitInstanceKind,
  GitInstanceStatus,
  SubscriptionStatus,
  type DbTransaction,
} from '@sep/database';
import { resolveEntitlements, isEnabled } from '@sep/entitlements';
import { ForgejoClient, gitInstanceCredentialAad } from '@sep/forgejo';
import type { SafeHttpClient } from '@sep/integration-sdk';
import {
  ENTITLEMENT_CATALOG,
  EntitlementKey,
  ErrorCode,
  isEntitlementKey,
} from '@sep/shared-types';
import type { AuthenticatedPrincipal, RequestMeta } from '../../common/auth/principal';
import { TenantPolicyGuard } from '../../common/auth/tenant-policy.guard';
import { DatabaseService } from '../../infrastructure/database/database.service';
import {
  CREDENTIAL_CIPHER,
  OUTBOUND_HTTP,
} from '../../infrastructure/integrations/integrations-infra.module';
import { AuditAction, AuditService } from '../audit/audit.service';
import { BillingService, planView, subscriptionView } from '../billing/billing.service';
import { GitInfrastructureService } from '../git/git-infrastructure.service';
import type { RegisterGitInstanceDto, SetOverrideDto, SetSubscriptionDto } from './dto';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Platform-operator API (ADR-0017, ADR-0019): plan composition, tenant
 * subscriptions, enterprise licence overrides and dedicated Git instances.
 * Every tenant change runs in that tenant's RLS context and is audited there.
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly billing: BillingService,
    private readonly policies: TenantPolicyGuard,
    private readonly git: GitInfrastructureService,
    @Inject(CREDENTIAL_CIPHER) private readonly cipher: EnvelopeCipher,
    @Inject(OUTBOUND_HTTP) private readonly http: SafeHttpClient,
  ) {}

  async plans() {
    const plans = await this.db.global.plan.findMany({
      include: { entitlements: true },
      orderBy: { sortOrder: 'asc' },
    });
    return {
      items: plans.map((p) => ({
        ...planView(p),
        status: p.status,
        isPublic: p.isPublic,
        isFallback: p.isFallback,
      })),
    };
  }

  async setPlanEntitlements(planKey: string, entitlements: Record<string, number>) {
    const entries = Object.entries(entitlements);
    for (const [key, value] of entries) {
      if (!isEntitlementKey(key)) throw invalid(`Unknown entitlement ${key}`);
      if (!Number.isInteger(value) || value < -1)
        throw invalid(`${key}: value must be an integer >= -1`);
      if (ENTITLEMENT_CATALOG[key].kind === 'boolean' && value !== 0 && value !== 1)
        throw invalid(`${key}: 0 or 1`);
    }
    const plan = await this.db.global.plan.findUnique({ where: { key: planKey } });
    if (!plan) throw new NotFoundException();
    await this.db.global.$transaction(
      entries.map(([featureKey, value]) =>
        this.db.global.planEntitlement.upsert({
          where: { planId_featureKey: { planId: plan.id, featureKey } },
          create: { planId: plan.id, featureKey, value: BigInt(value) },
          update: { value: BigInt(value) },
        }),
      ),
    );
    return planView(
      await this.db.global.plan.findUniqueOrThrow({
        where: { id: plan.id },
        include: { entitlements: true },
      }),
    );
  }

  async lookupTenant(slug: string) {
    if (!/^[a-z0-9-]{1,39}$/.test(slug)) throw new NotFoundException();
    const rows = await this.db.global.$queryRaw<
      { id: string | null }[]
    >`SELECT app_tenant_id_by_slug(${slug}) AS id`;
    const id = rows[0]?.id;
    if (!id) throw new NotFoundException();
    return { tenantId: id };
  }

  tenantSubscription(tenantId: string, operator: AuthenticatedPrincipal) {
    assertUuid(tenantId);
    return this.db.tenant(tenantId, operator.userId, async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { id: true, slug: true, kind: true, status: true, gitInstanceId: true },
      });
      if (!tenant) throw new NotFoundException();
      const subscription = await this.billing.current(tx, tenantId);
      const effective = await resolveEntitlements(tx, tenantId);
      return {
        tenant,
        subscription: subscription ? subscriptionView(subscription) : null,
        effectivePlan: { key: effective.plan.key, fallback: effective.fallback },
        entitlements: effective.values,
        overrides: effective.overrides,
      };
    });
  }

  /** Activates a plan for a tenant (approves manual plan changes, enterprise contracts). */
  async setSubscription(
    tenantId: string,
    operator: AuthenticatedPrincipal,
    dto: SetSubscriptionDto,
    meta: RequestMeta,
  ) {
    assertUuid(tenantId);
    const result = await this.db.tenant(tenantId, operator.userId, async (tx) => {
      const plan = await tx.plan.findUnique({ where: { key: dto.planKey } });
      if (!plan)
        throw new NotFoundException({ code: ErrorCode.NOT_FOUND, message: 'Plan not found' });
      const current = await this.billing.current(tx, tenantId);
      if (!current) throw new NotFoundException();
      const now = new Date();
      const end = new Date(now.getTime() + (dto.periodDays ?? 30) * 86_400_000);
      let next = await this.billing.replaceSubscription(
        tx,
        current,
        plan.id,
        'manual',
        dto.providerSubscriptionRef ?? null,
        now,
        end,
      );
      if (dto.status === 'PAST_DUE') {
        next = await tx.subscription.update({
          where: { tenantId_id: { tenantId, id: next.id } },
          data: { status: SubscriptionStatus.PAST_DUE, pastDueSince: now },
        });
      }
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: operator.userId,
          action: AuditAction.SUBSCRIPTION_CHANGED,
          targetType: 'subscription',
          targetId: next.id,
          metadata: { planKey: plan.key, status: next.status, source: 'platform_operator' },
        },
        meta,
      );
      return subscriptionView((await this.billing.current(tx, tenantId))!);
    });
    this.policies.invalidate(tenantId);
    return result;
  }

  async setOverride(
    tenantId: string,
    featureKey: string,
    operator: AuthenticatedPrincipal,
    dto: SetOverrideDto,
    meta: RequestMeta,
  ) {
    assertUuid(tenantId);
    if (!isEntitlementKey(featureKey)) throw invalid(`Unknown entitlement ${featureKey}`);
    if (ENTITLEMENT_CATALOG[featureKey].kind === 'boolean' && dto.value !== 0 && dto.value !== 1)
      throw invalid('Boolean entitlements take 0 or 1');
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now())
      throw invalid('expiresAt must be in the future');
    const row = await this.db.tenant(tenantId, operator.userId, async (tx) => {
      await this.assertTenant(tx, tenantId);
      const saved = await tx.entitlementOverride.upsert({
        where: { tenantId_featureKey: { tenantId, featureKey } },
        create: {
          tenantId,
          featureKey,
          value: BigInt(dto.value),
          reason: dto.reason,
          contractRef: dto.contractRef ?? null,
          expiresAt,
          createdByUserId: operator.userId,
        },
        update: {
          value: BigInt(dto.value),
          reason: dto.reason,
          contractRef: dto.contractRef ?? null,
          expiresAt,
          createdByUserId: operator.userId,
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: operator.userId,
          action: AuditAction.ENTITLEMENT_OVERRIDE_SET,
          targetType: 'entitlement_override',
          targetId: saved.id,
          metadata: {
            featureKey,
            value: dto.value,
            contractRef: dto.contractRef ?? null,
            expiresAt: expiresAt?.toISOString() ?? null,
          },
        },
        meta,
      );
      return saved;
    });
    this.policies.invalidate(tenantId);
    return {
      featureKey,
      value: Number(row.value),
      reason: row.reason,
      contractRef: row.contractRef,
      expiresAt: row.expiresAt?.toISOString() ?? null,
    };
  }

  async deleteOverride(
    tenantId: string,
    featureKey: string,
    operator: AuthenticatedPrincipal,
    meta: RequestMeta,
  ) {
    assertUuid(tenantId);
    await this.db.tenant(tenantId, operator.userId, async (tx) => {
      const deleted = await tx.entitlementOverride.deleteMany({ where: { tenantId, featureKey } });
      if (deleted.count === 0) throw new NotFoundException();
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: operator.userId,
          action: AuditAction.ENTITLEMENT_OVERRIDE_DELETED,
          targetType: 'entitlement_override',
          targetId: featureKey,
        },
        meta,
      );
    });
    this.policies.invalidate(tenantId);
  }

  // ------------------------------------------------------------ dedicated Git (ADR-0019)

  async gitInstances() {
    const rows = await this.db.global.gitInstance.findMany({
      orderBy: { createdAt: 'asc' },
      include: { credential: { select: { username: true, kind: true, rotatedAt: true } } },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        baseUrl: r.baseUrl,
        sshHost: r.sshHost,
        sshPort: r.sshPort,
        status: r.status,
        apiVersion: r.apiVersion,
        checkedAt: r.checkedAt?.toISOString() ?? null,
        credential: r.credential
          ? {
              username: r.credential.username,
              kind: r.credential.kind,
              rotatedAt: r.credential.rotatedAt.toISOString(),
            }
          : null,
      })),
    };
  }

  /** Registers a dedicated Forgejo after verifying connectivity, credentials and version. */
  async registerGitInstance(dto: RegisterGitInstanceDto) {
    if (!!dto.adminToken === !!dto.adminPassword)
      throw invalid('Provide exactly one of adminToken or adminPassword');
    const secret = (dto.adminToken ?? dto.adminPassword)!;
    const client = new ForgejoClient(dto.baseUrl, {
      username: dto.adminUsername,
      ...(dto.adminToken ? { token: dto.adminToken } : { password: dto.adminPassword }),
    });
    let version: string;
    try {
      version = await client.version();
      if (!(await client.getUser(dto.adminUsername))) throw new Error('admin user not found');
    } catch {
      throw new UnprocessableEntityException({
        code: ErrorCode.GIT_BACKEND_UNAVAILABLE,
        message: 'The Git instance could not be verified with these credentials',
      });
    }
    void this.http;
    const existing = await this.db.global.gitInstance.findUnique({ where: { name: dto.name } });
    if (existing)
      throw new ConflictException({
        code: ErrorCode.CONFLICT,
        message: 'A Git instance with this name exists',
      });
    const instance = await this.db.global.gitInstance.create({
      data: {
        name: dto.name,
        kind: GitInstanceKind.DEDICATED,
        baseUrl: dto.baseUrl.replace(/\/$/, ''),
        sshHost: dto.sshHost ?? null,
        sshPort: dto.sshPort ?? null,
        apiVersion: version.slice(0, 64),
        checkedAt: new Date(),
        status: GitInstanceStatus.ACTIVE,
      },
    });
    const { envelope, kekId } = await this.cipher.encrypt(
      secret,
      gitInstanceCredentialAad(instance.id),
    );
    await this.db.global.gitInstanceCredential.create({
      data: {
        gitInstanceId: instance.id,
        username: dto.adminUsername,
        kind: dto.adminToken ? 'token' : 'password',
        ciphertext: envelope,
        kekId,
      },
    });
    return {
      id: instance.id,
      name: instance.name,
      apiVersion: instance.apiVersion,
      status: instance.status,
    };
  }

  /** Assigns a dedicated instance to a tenant that is entitled and has no repositories yet. */
  async assignGitInstance(
    tenantId: string,
    instanceName: string,
    operator: AuthenticatedPrincipal,
    meta: RequestMeta,
  ) {
    assertUuid(tenantId);
    const instance = await this.db.global.gitInstance.findUnique({ where: { name: instanceName } });
    if (
      !instance ||
      instance.kind !== GitInstanceKind.DEDICATED ||
      instance.status !== GitInstanceStatus.ACTIVE
    ) {
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: 'Dedicated Git instance not found',
      });
    }
    await this.db.tenant(tenantId, operator.userId, async (tx) => {
      await this.assertTenant(tx, tenantId);
      const { values } = await resolveEntitlements(tx, tenantId);
      if (!isEnabled(values, EntitlementKey.DEDICATED_GIT_INSTANCE)) {
        throw new UnprocessableEntityException({
          code: ErrorCode.FEATURE_NOT_AVAILABLE,
          message: 'The tenant is not entitled to a dedicated Git instance',
        });
      }
      const repositories = await tx.repository.count({ where: { tenantId } });
      const gitOrgs = await tx.gitOrganization.count({ where: { tenantId } });
      if (repositories > 0 || gitOrgs > 0) {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message:
            'Git data exists on the current instance; migration between instances is not supported',
        });
      }
      await tx.tenant.update({ where: { id: tenantId }, data: { gitInstanceId: instance.id } });
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: operator.userId,
          action: AuditAction.GIT_INSTANCE_ASSIGNED,
          targetType: 'git_instance',
          targetId: instance.id,
          metadata: { name: instance.name },
        },
        meta,
      );
    });
    void this.git;
    return { tenantId, gitInstanceId: instance.id, name: instance.name };
  }

  private async assertTenant(tx: DbTransaction, tenantId: string) {
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!tenant) throw new NotFoundException();
  }
}

function assertUuid(value: string) {
  if (!UUID_RE.test(value)) throw new NotFoundException();
}

function invalid(message: string) {
  return new UnprocessableEntityException({ code: ErrorCode.VALIDATION_FAILED, message });
}
