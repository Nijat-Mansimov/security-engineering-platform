import { subscriptionGrantsPlan, withinLimit, isEnabled, PAST_DUE_GRACE_MS } from './index';

const base = {
  id: 's',
  tenantId: 't',
  planId: 'p',
  provider: 'manual',
  providerCustomerRef: null,
  providerSubscriptionRef: null,
  currentPeriodStart: new Date(0),
  currentPeriodEnd: new Date(1),
  trialEndsAt: null,
  pastDueSince: null,
  cancelAtPeriodEnd: false,
  requestedPlanId: null,
  endedAt: null,
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

describe('subscriptionGrantsPlan', () => {
  const now = new Date('2026-11-21T00:00:00Z');
  it('grants ACTIVE, unexpired TRIALING and PAST_DUE within grace', () => {
    expect(subscriptionGrantsPlan({ ...base, status: 'ACTIVE' }, now)).toBe(true);
    expect(
      subscriptionGrantsPlan(
        { ...base, status: 'TRIALING', trialEndsAt: new Date(now.getTime() + 1000) },
        now,
      ),
    ).toBe(true);
    expect(
      subscriptionGrantsPlan(
        { ...base, status: 'TRIALING', trialEndsAt: new Date(now.getTime() - 1000) },
        now,
      ),
    ).toBe(false);
    expect(
      subscriptionGrantsPlan(
        { ...base, status: 'PAST_DUE', pastDueSince: new Date(now.getTime() - 1000) },
        now,
      ),
    ).toBe(true);
    expect(
      subscriptionGrantsPlan(
        {
          ...base,
          status: 'PAST_DUE',
          pastDueSince: new Date(now.getTime() - PAST_DUE_GRACE_MS - 1),
        },
        now,
      ),
    ).toBe(false);
    expect(subscriptionGrantsPlan({ ...base, status: 'CANCELED', endedAt: now }, now)).toBe(false);
  });
});

describe('limits', () => {
  const values = { 'seats.max': 5, 'connectors.max': -1, 'sso.enterprise': 0 } as never;
  it('treats -1 as unlimited and 0 as disabled', () => {
    expect(withinLimit(values, 'seats.max', 4)).toBe(true);
    expect(withinLimit(values, 'seats.max', 5)).toBe(false);
    expect(withinLimit(values, 'connectors.max', 10_000)).toBe(true);
    expect(isEnabled(values, 'sso.enterprise')).toBe(false);
    expect(isEnabled(values, 'connectors.max')).toBe(true);
  });
});
