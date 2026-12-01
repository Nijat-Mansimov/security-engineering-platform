import type { Redis } from 'ioredis';
import type { PrismaService } from '../../infrastructure/infrastructure.module';
import type { GitJobHandler } from '../git/git-job.handler';
import { CommercialMaintenance } from './commercial-maintenance';

const TENANT = '11111111-1111-4111-8111-111111111111';
const now = new Date('2026-11-22T12:00:00Z');
const day = 86_400_000;

function setup(current: Record<string, unknown> | null) {
  const updates: Record<string, unknown>[] = [];
  const created: Record<string, unknown>[] = [];
  const tx = {
    subscription: {
      findFirst: jest.fn(async () => current),
      update: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => (updates.push(data), data),
      ),
      create: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => (created.push(data), data),
      ),
    },
    plan: { findFirst: jest.fn(async () => ({ id: 'fallback-plan' })) },
    auditLog: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const maintenance = new CommercialMaintenance(
    {} as PrismaService,
    {} as GitJobHandler,
    {} as Redis,
  );
  return { maintenance, tx, updates, created };
}

const sub = (extra: Record<string, unknown>) => ({
  id: 's1',
  tenantId: TENANT,
  status: 'ACTIVE',
  provider: 'manual',
  cancelAtPeriodEnd: false,
  trialEndsAt: null,
  pastDueSince: null,
  currentPeriodStart: new Date(now.getTime() - 30 * day),
  currentPeriodEnd: new Date(now.getTime() + day),
  plan: { isFallback: false },
  ...extra,
});

describe('subscription lifecycle', () => {
  it('expires ended trials and falls back to the free plan', async () => {
    const s = setup(sub({ status: 'TRIALING', trialEndsAt: new Date(now.getTime() - 1000) }));
    await expect(s.maintenance.lifecycleForTenant(s.tx as never, TENANT, now)).resolves.toBe(
      'expired',
    );
    expect(s.updates[0]).toMatchObject({ status: 'EXPIRED', endedAt: now });
    expect(s.created[0]).toMatchObject({
      tenantId: TENANT,
      planId: 'fallback-plan',
      status: 'ACTIVE',
    });
  });

  it('keeps PAST_DUE within the grace period and expires it afterwards', async () => {
    const grace = setup(
      sub({ status: 'PAST_DUE', pastDueSince: new Date(now.getTime() - 2 * day) }),
    );
    await expect(
      grace.maintenance.lifecycleForTenant(grace.tx as never, TENANT, now),
    ).resolves.toBeNull();
    const late = setup(
      sub({ status: 'PAST_DUE', pastDueSince: new Date(now.getTime() - 8 * day) }),
    );
    await expect(late.maintenance.lifecycleForTenant(late.tx as never, TENANT, now)).resolves.toBe(
      'expired',
    );
  });

  it('cancels at period end only', async () => {
    const early = setup(sub({ cancelAtPeriodEnd: true }));
    await expect(
      early.maintenance.lifecycleForTenant(early.tx as never, TENANT, now),
    ).resolves.toBeNull();
    const due = setup(
      sub({ cancelAtPeriodEnd: true, currentPeriodEnd: new Date(now.getTime() - 1000) }),
    );
    await expect(due.maintenance.lifecycleForTenant(due.tx as never, TENANT, now)).resolves.toBe(
      'canceled',
    );
    expect(due.updates[0]).toMatchObject({ status: 'CANCELED' });
    expect(due.created).toHaveLength(1);
  });

  it('renews manual and free subscriptions per period; provider-billed ones wait for events', async () => {
    const manual = setup(sub({ currentPeriodEnd: new Date(now.getTime() - 1000) }));
    await expect(
      manual.maintenance.lifecycleForTenant(manual.tx as never, TENANT, now),
    ).resolves.toBe('renewed');
    const provider = setup(
      sub({ provider: 'signed-webhook', currentPeriodEnd: new Date(now.getTime() - 1000) }),
    );
    await expect(
      provider.maintenance.lifecycleForTenant(provider.tx as never, TENANT, now),
    ).resolves.toBeNull();
  });

  it('repairs tenants without a current subscription', async () => {
    const s = setup(null);
    await expect(s.maintenance.lifecycleForTenant(s.tx as never, TENANT, now)).resolves.toBe(
      'expired',
    );
    expect(s.created[0]).toMatchObject({ planId: 'fallback-plan' });
  });
});
