import { Inject, Injectable } from '@nestjs/common';
import { DbRoleScope, SubscriptionStatus, TenantKind, type DbTransaction } from '@sep/database';
import { SystemRoleKey } from '@sep/shared-types';
import type { RequestMeta } from '../../common/auth/principal';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { AuditAction, AuditService } from '../audit/audit.service';

export interface CreateWorkspaceInput {
  /** Pre-generated id: the RLS context must equal it before the tenant row exists. */
  tenantId: string;
  kind: TenantKind;
  slug: string;
  name: string;
  description?: string | null;
  ownerUserId: string;
}

/**
 * Creates a tenant with its (initially single) organization and makes the
 * owner a member with tenant.owner and organization.admin. Must run inside a
 * transaction whose RLS context is `input.tenantId`.
 */
@Injectable()
export class WorkspaceService {
  constructor(
    private readonly audit: AuditService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  async create(tx: DbTransaction, input: CreateWorkspaceInput, meta: RequestMeta | null) {
    const tenant = await tx.tenant.create({
      data: {
        id: input.tenantId,
        slug: input.slug,
        name: input.name,
        kind: input.kind,
        createdByUserId: input.ownerUserId,
      },
    });
    const organization = await tx.organization.create({
      data: {
        tenantId: tenant.id,
        slug: input.slug,
        name: input.name,
        description: input.description ?? null,
      },
    });
    await tx.tenantMember.create({ data: { tenantId: tenant.id, userId: input.ownerUserId } });
    await tx.memberRole.createMany({
      data: [
        {
          tenantId: tenant.id,
          roleKey: SystemRoleKey.TENANT_OWNER,
          scope: DbRoleScope.TENANT,
          userId: input.ownerUserId,
          principalKey: input.ownerUserId,
          scopeKey: tenant.id,
          createdByUserId: input.ownerUserId,
        },
        {
          tenantId: tenant.id,
          roleKey: SystemRoleKey.ORGANIZATION_ADMIN,
          scope: DbRoleScope.ORGANIZATION,
          userId: input.ownerUserId,
          organizationId: organization.id,
          principalKey: input.ownerUserId,
          scopeKey: organization.id,
          createdByUserId: input.ownerUserId,
        },
      ],
    });
    await this.startSubscription(tx, tenant.id, input.kind);
    await this.audit.record(
      tx,
      {
        tenantId: tenant.id,
        actorUserId: input.ownerUserId,
        action: AuditAction.TENANT_CREATED,
        targetType: 'tenant',
        targetId: tenant.id,
        metadata: { kind: tenant.kind, slug: tenant.slug, organizationId: organization.id },
      },
      meta,
    );
    return { tenant, organization };
  }

  /**
   * Every tenant starts with a subscription (ADR-0017). The initial plan per
   * workspace kind is configuration; the plan's trial days decide whether it
   * starts as a trial.
   */
  private async startSubscription(tx: DbTransaction, tenantId: string, kind: TenantKind) {
    const planKey =
      kind === TenantKind.INDIVIDUAL
        ? this.config.DEFAULT_PLAN_INDIVIDUAL
        : this.config.DEFAULT_PLAN_TEAM;
    const plan =
      (await tx.plan.findUnique({ where: { key: planKey } })) ??
      (await tx.plan.findFirst({ where: { isFallback: true } }));
    if (!plan) throw new Error('No plan configured for new workspaces');
    const now = new Date();
    const trial = plan.trialDays > 0;
    const end = new Date(now.getTime() + (trial ? plan.trialDays : 30) * 24 * 3600_000);
    await tx.subscription.create({
      data: {
        tenantId,
        planId: plan.id,
        status: trial ? SubscriptionStatus.TRIALING : SubscriptionStatus.ACTIVE,
        provider: 'manual',
        currentPeriodStart: now,
        currentPeriodEnd: end,
        trialEndsAt: trial ? end : null,
      },
    });
  }
}
