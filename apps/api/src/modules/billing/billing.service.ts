import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BillingSignatureError,
  ManualBillingProvider,
  SignedWebhookBillingProvider,
  type BillingEvent,
  type BillingProvider,
} from '@sep/billing';
import {
  PlanStatus,
  SubscriptionStatus,
  isUniqueViolation,
  setDbContext,
  setSecretLookup,
  type DbTransaction,
  type Plan,
  type PlanEntitlement,
  type Subscription,
} from '@sep/database';
import { monthlyUsage, resolveEntitlements } from '@sep/entitlements';
import {
  ENTITLEMENT_CATALOG,
  ENTITLEMENT_KEYS,
  EntitlementKey,
  ErrorCode,
  UsageMetric,
} from '@sep/shared-types';
import type { Redis } from 'ioredis';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import { TenantPolicyGuard, apiUsageKey } from '../../common/auth/tenant-policy.guard';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.constants';
import { AuditAction, AuditService } from '../audit/audit.service';
import {
  countActiveServiceAccounts,
  countPrivateRepositories,
  countSeats,
} from '../entitlements/usage-counts';

export const BILLING_PROVIDER = Symbol('BILLING_PROVIDER');

export function createBillingProvider(config: ApiConfig): BillingProvider {
  if (config.BILLING_PROVIDER === 'signed-webhook') {
    return new SignedWebhookBillingProvider(
      config.BILLING_WEBHOOK_SECRET ?? '',
      config.BILLING_CHECKOUT_URL_TEMPLATE ?? '',
    );
  }
  return new ManualBillingProvider();
}

const CURRENT = [
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];
const MONTH_MS = 30 * 24 * 3600_000;

export function planView(plan: Plan & { entitlements: PlanEntitlement[] }) {
  const entitlements: Record<string, number> = {};
  for (const e of plan.entitlements) entitlements[e.featureKey] = Number(e.value);
  return {
    key: plan.key,
    name: plan.name,
    description: plan.description,
    trialDays: plan.trialDays,
    priceMonthlyCents: plan.priceMonthlyCents,
    currency: plan.currency,
    entitlements,
  };
}

export function subscriptionView(s: Subscription & { plan: Plan; requestedPlan: Plan | null }) {
  return {
    id: s.id,
    plan: { key: s.plan.key, name: s.plan.name },
    status: s.status,
    provider: s.provider,
    currentPeriodStart: s.currentPeriodStart.toISOString(),
    currentPeriodEnd: s.currentPeriodEnd.toISOString(),
    trialEndsAt: s.trialEndsAt?.toISOString() ?? null,
    pastDueSince: s.pastDueSince?.toISOString() ?? null,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    requestedPlan: s.requestedPlan
      ? { key: s.requestedPlan.key, name: s.requestedPlan.name }
      : null,
    version: s.version,
  };
}

/**
 * Subscription lifecycle for tenants (ADR-0017). Activation of paid plans
 * comes from the billing provider (webhook) or a platform operator (manual
 * provider); tenants request changes and schedule cancellations.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly policies: TenantPolicyGuard,
    @Inject(BILLING_PROVIDER) private readonly provider: BillingProvider,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  async plans() {
    const plans = await this.db.global.plan.findMany({
      where: { status: PlanStatus.ACTIVE, isPublic: true },
      include: { entitlements: true },
      orderBy: { sortOrder: 'asc' },
    });
    return { items: plans.map(planView) };
  }

  overview(authz: AuthorizationContext, userId: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const subscription = await this.current(tx, authz.tenantId);
      const effective = await resolveEntitlements(tx, authz.tenantId);
      return {
        subscription: subscription ? subscriptionView(subscription) : null,
        effectivePlan: {
          key: effective.plan.key,
          name: effective.plan.name,
          fallback: effective.fallback,
        },
        entitlements: effective.values,
        overrides: effective.overrides,
        provider: this.provider.key,
      };
    });
  }

  usage(authz: AuthorizationContext, userId: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const { values } = await resolveEntitlements(tx, authz.tenantId);
      let apiRequests = await monthlyUsage(tx, authz.tenantId, UsageMetric.API_REQUESTS);
      try {
        apiRequests = Math.max(
          apiRequests,
          Number((await this.redis.get(apiUsageKey(authz.tenantId))) ?? 0),
        );
      } catch {
        // Redis unavailable: last flushed value
      }
      const used: Partial<Record<EntitlementKey, number>> = {
        [EntitlementKey.SEATS_MAX]: await countSeats(tx, authz.tenantId),
        [EntitlementKey.PRIVATE_REPOSITORIES_MAX]: await countPrivateRepositories(
          tx,
          authz.tenantId,
        ),
        [EntitlementKey.CONVERSIONS_MONTHLY]: await monthlyUsage(
          tx,
          authz.tenantId,
          UsageMetric.CONVERSIONS,
        ),
        [EntitlementKey.API_REQUESTS_MONTHLY]: apiRequests,
        [EntitlementKey.STORAGE_BYTES]: await monthlyUsage(
          tx,
          authz.tenantId,
          UsageMetric.STORAGE_BYTES,
        ),
        [EntitlementKey.INTEGRATIONS_MAX]: await tx.integration.count({
          where: { tenantId: authz.tenantId },
        }),
        [EntitlementKey.CONNECTORS_MAX]: await tx.connector.count({
          where: { tenantId: authz.tenantId },
        }),
        [EntitlementKey.SERVICE_ACCOUNTS]: await countActiveServiceAccounts(tx, authz.tenantId),
      };
      return {
        periodStart: new Date(
          Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1),
        ).toISOString(),
        items: ENTITLEMENT_KEYS.filter((k) => ENTITLEMENT_CATALOG[k].kind === 'limit').map(
          (key) => ({
            key,
            description: ENTITLEMENT_CATALOG[key].description,
            unit: ENTITLEMENT_CATALOG[key].unit,
            limit: values[key],
            used: used[key] ?? null,
          }),
        ),
      };
    });
  }

  async changePlan(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    planKey: string,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const plan = await tx.plan.findUnique({ where: { key: planKey } });
      if (!plan || plan.status !== PlanStatus.ACTIVE || !plan.isPublic) {
        throw new NotFoundException({ code: ErrorCode.NOT_FOUND, message: 'Plan not found' });
      }
      const subscription = await this.current(tx, authz.tenantId);
      if (!subscription)
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'No current subscription',
        });
      if (subscription.planId === plan.id && subscription.status === SubscriptionStatus.ACTIVE) {
        throw new ConflictException({ code: ErrorCode.CONFLICT, message: 'Already on this plan' });
      }
      if (plan.isFallback) {
        // Moving to the free plan = cancel at period end.
        await tx.subscription.update({
          where: { tenantId_id: { tenantId: authz.tenantId, id: subscription.id } },
          data: { cancelAtPeriodEnd: true, requestedPlanId: null, version: { increment: 1 } },
        });
        await this.record(
          tx,
          authz.tenantId,
          actor.userId,
          AuditAction.SUBSCRIPTION_CANCEL_SCHEDULED,
          subscription.id,
          { planKey },
          meta,
        );
        return {
          status: 'scheduled' as const,
          subscription: subscriptionView((await this.current(tx, authz.tenantId))!),
        };
      }
      const checkout = await this.provider.checkout({
        tenantId: authz.tenantId,
        subscriptionId: subscription.id,
        planKey,
        requestedByUserId: actor.userId,
      });
      await tx.subscription.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id: subscription.id } },
        data: {
          requestedPlanId: plan.id,
          ...(checkout.kind === 'redirect'
            ? { providerSubscriptionRef: checkout.reference, provider: this.provider.key }
            : {}),
          version: { increment: 1 },
        },
      });
      await this.record(
        tx,
        authz.tenantId,
        actor.userId,
        AuditAction.SUBSCRIPTION_CHANGE_REQUESTED,
        subscription.id,
        { planKey, provider: this.provider.key },
        meta,
      );
      return checkout.kind === 'redirect'
        ? { status: 'checkout' as const, checkoutUrl: checkout.url }
        : {
            status: 'pending_approval' as const,
            subscription: subscriptionView((await this.current(tx, authz.tenantId))!),
          };
    });
  }

  setCancel(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    cancel: boolean,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const subscription = await this.current(tx, authz.tenantId);
      if (!subscription)
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'No current subscription',
        });
      const plan = await tx.plan.findUniqueOrThrow({ where: { id: subscription.planId } });
      if (plan.isFallback) {
        throw new UnprocessableEntityException({
          code: ErrorCode.OPERATION_NOT_ALLOWED,
          message: 'The free plan cannot be canceled',
        });
      }
      await tx.subscription.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id: subscription.id } },
        data: { cancelAtPeriodEnd: cancel, version: { increment: 1 } },
      });
      await this.record(
        tx,
        authz.tenantId,
        actor.userId,
        cancel ? AuditAction.SUBSCRIPTION_CANCEL_SCHEDULED : AuditAction.SUBSCRIPTION_RESUMED,
        subscription.id,
        {},
        meta,
      );
      return subscriptionView((await this.current(tx, authz.tenantId))!);
    });
  }

  /** Inbound provider webhook (signature verified by the provider module). */
  async handleWebhook(
    providerKey: string,
    headers: Record<string, string | undefined>,
    rawBody: Buffer,
  ) {
    if (providerKey !== this.provider.key) throw new NotFoundException();
    let event: BillingEvent;
    try {
      event = this.provider.parseWebhook(headers, rawBody);
    } catch (error) {
      if (error instanceof BillingSignatureError)
        throw new UnprocessableEntityException({
          code: ErrorCode.UNPROCESSABLE,
          message: 'Invalid billing event',
        });
      throw error;
    }
    try {
      await this.db.global.billingEvent.create({
        data: {
          provider: providerKey,
          externalEventId: event.id,
          type: event.type,
          outcome: 'received',
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) return { status: 'duplicate' as const }; // replay
      throw error;
    }
    const outcome = await this.applyEvent(providerKey, event);
    await this.db.global.billingEvent.update({
      where: { provider_externalEventId: { provider: providerKey, externalEventId: event.id } },
      data: { outcome: outcome.status, subscriptionId: outcome.subscriptionId },
    });
    return { status: outcome.status };
  }

  private async applyEvent(
    providerKey: string,
    event: BillingEvent,
  ): Promise<{ status: string; subscriptionId: string | null }> {
    return this.db.context({ tenantId: null, userId: null }, async (tx) => {
      await setSecretLookup(tx, { billingSubscriptionRef: event.subscriptionRef });
      const found = await tx.subscription.findFirst({
        where: { provider: providerKey, providerSubscriptionRef: event.subscriptionRef },
        orderBy: { createdAt: 'desc' },
      });
      if (!found) return { status: 'unknown_subscription', subscriptionId: null };
      await setDbContext(tx, { tenantId: found.tenantId, userId: null });
      const now = new Date();
      const periodEnd = event.periodEnd ?? new Date(now.getTime() + MONTH_MS);
      let result = found;
      switch (event.type) {
        case 'subscription.activated': {
          const plan = event.planKey
            ? await tx.plan.findUnique({ where: { key: event.planKey } })
            : null;
          if (!plan) return { status: 'unknown_plan', subscriptionId: found.id };
          result = await this.replaceSubscription(
            tx,
            found,
            plan.id,
            providerKey,
            event.subscriptionRef,
            now,
            periodEnd,
          );
          break;
        }
        case 'subscription.renewed':
          result = await tx.subscription.update({
            where: { tenantId_id: { tenantId: found.tenantId, id: found.id } },
            data: {
              status: SubscriptionStatus.ACTIVE,
              pastDueSince: null,
              currentPeriodStart: now,
              currentPeriodEnd: periodEnd,
              version: { increment: 1 },
            },
          });
          break;
        case 'subscription.payment_failed':
          if (found.status === SubscriptionStatus.ACTIVE) {
            result = await tx.subscription.update({
              where: { tenantId_id: { tenantId: found.tenantId, id: found.id } },
              data: {
                status: SubscriptionStatus.PAST_DUE,
                pastDueSince: now,
                version: { increment: 1 },
              },
            });
          }
          break;
        case 'subscription.canceled':
          result = await tx.subscription.update({
            where: { tenantId_id: { tenantId: found.tenantId, id: found.id } },
            data: { cancelAtPeriodEnd: true, version: { increment: 1 } },
          });
          break;
      }
      await tx.auditLog.createMany({
        data: {
          tenantId: found.tenantId,
          action: AuditAction.SUBSCRIPTION_CHANGED,
          targetType: 'subscription',
          targetId: result.id,
          metadata: { source: `billing:${providerKey}`, event: event.type, status: result.status },
        },
      });
      this.policies.invalidate(found.tenantId);
      return { status: 'applied', subscriptionId: result.id };
    });
  }

  /** Ends the current subscription and starts a new ACTIVE one on `planId` (shared with operators). */
  async replaceSubscription(
    tx: DbTransaction,
    current: Subscription,
    planId: string,
    provider: string,
    providerRef: string | null,
    now: Date,
    periodEnd: Date,
  ): Promise<Subscription> {
    await tx.subscription.update({
      where: { tenantId_id: { tenantId: current.tenantId, id: current.id } },
      data: {
        status: SubscriptionStatus.CANCELED,
        endedAt: now,
        pastDueSince: null,
        requestedPlanId: null,
        version: { increment: 1 },
      },
    });
    return tx.subscription.create({
      data: {
        tenantId: current.tenantId,
        planId,
        status: SubscriptionStatus.ACTIVE,
        provider,
        providerSubscriptionRef: providerRef,
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd > now ? periodEnd : new Date(now.getTime() + MONTH_MS),
      },
    });
  }

  current(tx: DbTransaction, tenantId: string) {
    return tx.subscription.findFirst({
      where: { tenantId, status: { in: CURRENT } },
      orderBy: { createdAt: 'desc' },
      include: { plan: true, requestedPlan: true },
    });
  }

  private record(
    tx: DbTransaction,
    tenantId: string,
    actorUserId: string,
    action: AuditAction,
    subscriptionId: string,
    metadata: Record<string, string>,
    meta: RequestMeta,
  ) {
    void this.config;
    return this.audit.record(
      tx,
      {
        tenantId,
        actorUserId,
        action,
        targetType: 'subscription',
        targetId: subscriptionId,
        metadata,
      },
      meta,
    );
  }
}
