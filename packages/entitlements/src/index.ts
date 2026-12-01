import {
  SubscriptionStatus,
  type DbTransaction,
  type Plan,
  type Subscription,
} from '@sep/database';
import {
  ENTITLEMENT_CATALOG,
  ENTITLEMENT_KEYS,
  UNLIMITED,
  usagePeriodStart,
  type EntitlementKey,
  type UsageMetric,
} from '@sep/shared-types';

/** PAST_DUE subscriptions keep their plan this long before falling back. */
export const PAST_DUE_GRACE_MS = 7 * 24 * 3600_000;

export type EntitlementValues = Record<EntitlementKey, number>;

export interface EffectiveEntitlements {
  tenantId: string;
  /** Plan whose entitlements apply (the fallback plan when the subscription lapsed). */
  plan: Pick<Plan, 'id' | 'key' | 'name'>;
  subscription: Subscription | null;
  /** True when the subscription does not grant its plan (lapsed → fallback plan). */
  fallback: boolean;
  values: EntitlementValues;
  overrides: Partial<Record<EntitlementKey, number>>;
}

const CURRENT_STATUSES: SubscriptionStatus[] = [
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];

/** Whether a current subscription still grants its plan at `now`. */
export function subscriptionGrantsPlan(subscription: Subscription, now: Date): boolean {
  switch (subscription.status) {
    case SubscriptionStatus.ACTIVE:
      return true;
    case SubscriptionStatus.TRIALING:
      return !subscription.trialEndsAt || subscription.trialEndsAt.getTime() > now.getTime();
    case SubscriptionStatus.PAST_DUE:
      return (
        !!subscription.pastDueSince &&
        now.getTime() - subscription.pastDueSince.getTime() < PAST_DUE_GRACE_MS
      );
    default:
      return false;
  }
}

/**
 * Effective entitlements of a tenant (ADR-0017): plan of the current
 * subscription if it still grants it, otherwise the fallback plan; then
 * unexpired contract overrides. Must run in the tenant's RLS context.
 */
export async function resolveEntitlements(
  tx: DbTransaction,
  tenantId: string,
  now: Date = new Date(),
): Promise<EffectiveEntitlements> {
  const subscription = await tx.subscription.findFirst({
    where: { tenantId, status: { in: CURRENT_STATUSES } },
    orderBy: { createdAt: 'desc' },
  });
  const grants = subscription ? subscriptionGrantsPlan(subscription, now) : false;
  const plan = grants
    ? await tx.plan.findUnique({
        where: { id: subscription!.planId },
        include: { entitlements: true },
      })
    : await tx.plan.findFirst({ where: { isFallback: true }, include: { entitlements: true } });
  if (!plan) throw new Error('No plan (fallback plan missing)');

  const values = {} as EntitlementValues;
  for (const key of ENTITLEMENT_KEYS) values[key] = 0;
  for (const entry of plan.entitlements) {
    if (entry.featureKey in ENTITLEMENT_CATALOG)
      values[entry.featureKey as EntitlementKey] = Number(entry.value);
  }
  const overrides: Partial<Record<EntitlementKey, number>> = {};
  const rows = await tx.entitlementOverride.findMany({ where: { tenantId } });
  for (const row of rows) {
    if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) continue;
    if (!(row.featureKey in ENTITLEMENT_CATALOG)) continue;
    overrides[row.featureKey as EntitlementKey] = Number(row.value);
    values[row.featureKey as EntitlementKey] = Number(row.value);
  }
  return {
    tenantId,
    plan: { id: plan.id, key: plan.key, name: plan.name },
    subscription,
    fallback: !grants,
    values,
    overrides,
  };
}

export function isEnabled(values: EntitlementValues, key: EntitlementKey): boolean {
  const value = values[key];
  return value === UNLIMITED || value > 0;
}

/** True when `current + increment` stays within the limit. */
export function withinLimit(
  values: EntitlementValues,
  key: EntitlementKey,
  current: number,
  increment = 1,
): boolean {
  const limit = values[key];
  return limit === UNLIMITED || current + increment <= limit;
}

/**
 * Atomically adds `amount` to a monthly counter if the result stays within
 * `limit` (-1 = unlimited). Returns the new quantity, or null if the limit
 * would be exceeded (nothing is changed then).
 */
export async function consumeMonthly(
  tx: DbTransaction,
  tenantId: string,
  metric: UsageMetric,
  amount: number,
  limit: number,
  now: Date = new Date(),
): Promise<number | null> {
  const period = usagePeriodStart(now);
  const cap = limit === UNLIMITED ? Number.MAX_SAFE_INTEGER : limit;
  if (amount > cap) return null;
  const rows = await tx.$queryRaw<{ quantity: bigint }[]>`
    INSERT INTO usage_records (tenant_id, metric, period_start, quantity, updated_at)
    VALUES (${tenantId}::uuid, ${metric}, ${period}::date, ${amount}, now())
    ON CONFLICT (tenant_id, metric, period_start)
    DO UPDATE SET quantity = usage_records.quantity + EXCLUDED.quantity, updated_at = now()
      WHERE usage_records.quantity + EXCLUDED.quantity <= ${cap}
    RETURNING quantity`;
  return rows[0] ? Number(rows[0].quantity) : null;
}

/** Adds to a monthly counter without a limit (metering only). */
export async function addMonthly(
  tx: DbTransaction,
  tenantId: string,
  metric: UsageMetric,
  amount: number,
  now: Date = new Date(),
): Promise<void> {
  await consumeMonthly(tx, tenantId, metric, amount, UNLIMITED, now);
}

/** Sets a gauge (e.g. storage) for the current month. */
export async function setGauge(
  tx: DbTransaction,
  tenantId: string,
  metric: UsageMetric,
  value: number,
  now: Date = new Date(),
): Promise<void> {
  const period = usagePeriodStart(now);
  await tx.$executeRaw`
    INSERT INTO usage_records (tenant_id, metric, period_start, quantity, updated_at)
    VALUES (${tenantId}::uuid, ${metric}, ${period}::date, ${Math.max(0, Math.floor(value))}, now())
    ON CONFLICT (tenant_id, metric, period_start)
    DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()`;
}

/** Current-month value of a metric (0 when nothing was recorded). */
export async function monthlyUsage(
  tx: DbTransaction,
  tenantId: string,
  metric: UsageMetric,
  now: Date = new Date(),
): Promise<number> {
  const row = await tx.usageRecord.findUnique({
    where: {
      tenantId_metric_periodStart: { tenantId, metric, periodStart: usagePeriodStart(now) },
    },
    select: { quantity: true },
  });
  return row ? Number(row.quantity) : 0;
}
