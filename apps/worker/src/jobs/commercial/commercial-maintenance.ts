import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  SubscriptionStatus,
  withDbContext,
  type DbTransaction,
  type Subscription,
} from '@sep/database';
import { resolveEntitlements, setGauge, subscriptionGrantsPlan } from '@sep/entitlements';
import { EntitlementKey, UNLIMITED, UsageMetric } from '@sep/shared-types';
import type { Redis } from 'ioredis';
import { PrismaService, REDIS_CLIENT } from '../../infrastructure/infrastructure.module';
import { GitJobHandler } from '../git/git-job.handler';

const MONTH_MS = 30 * 24 * 3600_000;
const MIN_AUDIT_RETENTION_DAYS = 30;
const CURRENT = [
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];

export interface LifecycleOutcome {
  expired: number;
  canceled: number;
  renewed: number;
}

/**
 * Cross-tenant commercial maintenance (ADR-0017). Tenants are discovered
 * through `app_tenant_ids` (ids only); every change runs in that tenant's
 * RLS context and is audited with `actor_user_id = null`.
 */
@Injectable()
export class CommercialMaintenance {
  private readonly logger = new Logger(CommercialMaintenance.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly git: GitJobHandler,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async *tenantIds(): AsyncGenerator<string> {
    let after: string | null = null;
    for (;;) {
      const page: { tenant_id: string }[] = await withDbContext(
        this.prisma,
        {},
        (tx) =>
          tx.$queryRaw<
            { tenant_id: string }[]
          >`SELECT tenant_id FROM app_tenant_ids(${after}::uuid, 500)`,
      );
      for (const row of page) yield row.tenant_id;
      if (page.length < 500) return;
      after = page[page.length - 1]!.tenant_id;
    }
  }

  async subscriptionLifecycle(now = new Date()): Promise<LifecycleOutcome> {
    const outcome: LifecycleOutcome = { expired: 0, canceled: 0, renewed: 0 };
    for await (const tenantId of this.tenantIds()) {
      const result = await withDbContext(this.prisma, { tenantId }, (tx) =>
        this.lifecycleForTenant(tx, tenantId, now),
      );
      if (result) outcome[result] += 1;
    }
    if (outcome.expired || outcome.canceled || outcome.renewed)
      this.logger.log(outcome, 'subscription lifecycle');
    return outcome;
  }

  /** Applies at most one transition to the tenant's current subscription. */
  async lifecycleForTenant(
    tx: DbTransaction,
    tenantId: string,
    now: Date,
  ): Promise<keyof LifecycleOutcome | null> {
    const current = await tx.subscription.findFirst({
      where: { tenantId, status: { in: CURRENT } },
      orderBy: { createdAt: 'desc' },
      include: { plan: true },
    });
    if (!current) {
      await this.startFallback(tx, tenantId, now);
      return 'expired';
    }
    const periodOver = current.currentPeriodEnd.getTime() <= now.getTime();
    if (current.cancelAtPeriodEnd && periodOver) {
      await this.end(tx, current, SubscriptionStatus.CANCELED, now);
      await this.startFallback(tx, tenantId, now);
      return 'canceled';
    }
    if (current.status !== SubscriptionStatus.ACTIVE && !subscriptionGrantsPlan(current, now)) {
      await this.end(tx, current, SubscriptionStatus.EXPIRED, now);
      await this.startFallback(tx, tenantId, now);
      return 'expired';
    }
    if (
      current.status === SubscriptionStatus.ACTIVE &&
      periodOver &&
      (current.provider === 'manual' || current.plan.isFallback)
    ) {
      // Contract/invoice billing and the free plan renew per period; provider-billed
      // subscriptions are renewed by provider events.
      await tx.subscription.update({
        where: { tenantId_id: { tenantId, id: current.id } },
        data: {
          currentPeriodStart: current.currentPeriodEnd,
          currentPeriodEnd: new Date(
            Math.max(current.currentPeriodEnd.getTime(), now.getTime()) + MONTH_MS,
          ),
          version: { increment: 1 },
        },
      });
      return 'renewed';
    }
    return null;
  }

  private async end(
    tx: DbTransaction,
    current: Subscription,
    status: SubscriptionStatus,
    now: Date,
  ) {
    await tx.subscription.update({
      where: { tenantId_id: { tenantId: current.tenantId, id: current.id } },
      data: {
        status,
        endedAt: now,
        pastDueSince: null,
        requestedPlanId: null,
        version: { increment: 1 },
      },
    });
    await tx.auditLog.createMany({
      data: {
        tenantId: current.tenantId,
        action: 'subscription.changed',
        targetType: 'subscription',
        targetId: current.id,
        metadata: { status, source: 'lifecycle' },
      },
    });
  }

  private async startFallback(tx: DbTransaction, tenantId: string, now: Date) {
    const plan = await tx.plan.findFirst({ where: { isFallback: true } });
    if (!plan) throw new Error('fallback plan missing');
    await tx.subscription.create({
      data: {
        tenantId,
        planId: plan.id,
        status: SubscriptionStatus.ACTIVE,
        provider: 'manual',
        currentPeriodStart: now,
        currentPeriodEnd: new Date(now.getTime() + MONTH_MS),
      },
    });
  }

  /** Copies the Redis API request counters into usage_records (idempotent). */
  async flushApiUsage(): Promise<number> {
    let cursor = '0';
    let flushed = 0;
    const pattern = `sep:usage:${UsageMetric.API_REQUESTS}:*`;
    do {
      const [next, keys] = await this.redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      cursor = next;
      for (const key of keys) {
        const match = /^sep:usage:api\.requests:([0-9a-f-]{36}):(\d{4})-(\d{2})$/.exec(key);
        if (!match) continue;
        const [, tenantId, year, month] = match as unknown as [string, string, string, string];
        const value = Number((await this.redis.get(key)) ?? 0);
        const periodDate = new Date(Date.UTC(Number(year), Number(month) - 1, 15));
        await withDbContext(this.prisma, { tenantId }, (tx) =>
          setGauge(tx, tenantId, UsageMetric.API_REQUESTS, value, periodDate),
        );
        flushed += 1;
      }
    } while (cursor !== '0');
    return flushed;
  }

  /** Measures repository storage per tenant from Git hosting. */
  async meterStorage(): Promise<number> {
    let tenants = 0;
    for await (const tenantId of this.tenantIds()) {
      const repositories = await withDbContext(this.prisma, { tenantId }, (tx) =>
        tx.repository.findMany({
          where: { tenantId },
          select: { forgejoOwner: true, forgejoName: true },
        }),
      );
      if (repositories.length === 0) {
        await withDbContext(this.prisma, { tenantId }, (tx) =>
          setGauge(tx, tenantId, UsageMetric.STORAGE_BYTES, 0),
        );
        continue;
      }
      let bytes = 0;
      try {
        const { client } = await this.git.clientForTenant(tenantId);
        for (const repo of repositories) {
          const info = await client.getRepo(repo.forgejoOwner, repo.forgejoName).catch(() => null);
          bytes += (info?.size ?? 0) * 1024;
        }
      } catch (error) {
        this.logger.warn(
          { tenantId, reason: (error as Error).message },
          'storage metering skipped',
        );
        continue;
      }
      await withDbContext(this.prisma, { tenantId }, (tx) =>
        setGauge(tx, tenantId, UsageMetric.STORAGE_BYTES, bytes),
      );
      tenants += 1;
    }
    return tenants;
  }

  /** Deletes audit records older than the plan's retention (never younger than 30 days). */
  async auditRetention(now = new Date()): Promise<number> {
    let removed = 0;
    for await (const tenantId of this.tenantIds()) {
      const days = await withDbContext(
        this.prisma,
        { tenantId },
        async (tx) =>
          (await resolveEntitlements(tx, tenantId, now)).values[
            EntitlementKey.AUDIT_RETENTION_DAYS
          ],
      );
      if (days === UNLIMITED) continue;
      const before = new Date(
        now.getTime() - Math.max(days, MIN_AUDIT_RETENTION_DAYS) * 86_400_000,
      );
      const rows = await withDbContext(
        this.prisma,
        { tenantId },
        (tx) =>
          tx.$queryRaw<
            { removed: bigint }[]
          >`SELECT app_purge_audit_logs(${tenantId}::uuid, ${before}) AS removed`,
      );
      removed += Number(rows[0]?.removed ?? 0);
    }
    return removed;
  }
}
