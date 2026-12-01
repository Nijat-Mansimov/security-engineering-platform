import type { ExecutionContext } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { DatabaseService } from '../../infrastructure/database/database.service';
import { TenantPolicyGuard, apiUsageKey, type TenantPolicySnapshot } from './tenant-policy.guard';

const TENANT = '11111111-1111-4111-8111-111111111111';

function setup(policy: Partial<TenantPolicySnapshot>, counter = 1, redisFails = false) {
  const redis = {
    multi: () => ({
      incr: () => ({
        expire: () => ({
          exec: async () => {
            if (redisFails) throw new Error('down');
            return [[null, counter]];
          },
        }),
      }),
    }),
  } as unknown as Redis;
  const guard = new TenantPolicyGuard({} as DatabaseService, redis);
  const snapshot: TenantPolicySnapshot = {
    sso: null,
    requireMfa: false,
    acceptedAcr: [],
    apiRequestLimit: -1,
    ...policy,
  };
  (guard as unknown as { policy: () => Promise<TenantPolicySnapshot> }).policy = async () =>
    snapshot;
  return guard;
}

function ctx(principal: Record<string, unknown>, permissions: string[] = []): ExecutionContext {
  const request = { principal, authz: { tenantId: TENANT, permissions: new Set(permissions) } };
  return { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
}

const human = (session: Record<string, unknown> = {}) => ({
  userId: 'u',
  username: 'u',
  kind: 'user',
  session: { issuedAt: 1, identityProvider: null, amr: [], acr: null, ...session },
});

describe('TenantPolicyGuard', () => {
  it('requires the tenant SSO alias when SSO is enforced', async () => {
    const guard = setup({ sso: { alias: 'sso-abc', enforced: true, ownerBypass: false } });
    await expect(guard.canActivate(ctx(human()))).rejects.toMatchObject({
      response: { code: 'SSO_REQUIRED' },
    });
    await expect(
      guard.canActivate(ctx(human({ identityProvider: 'sso-other' }))),
    ).rejects.toMatchObject({ status: 403 });
    await expect(guard.canActivate(ctx(human({ identityProvider: 'sso-abc' })))).resolves.toBe(
      true,
    );
  });

  it('lets owners bypass enforced SSO only when allowed', async () => {
    const bypass = setup({ sso: { alias: 'sso-abc', enforced: true, ownerBypass: true } });
    await expect(bypass.canActivate(ctx(human(), ['tenant.billing.manage']))).resolves.toBe(true);
    await expect(
      bypass.canActivate(ctx(human(), ['tenant.settings.manage'])),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('requires MFA via amr or an accepted acr', async () => {
    const guard = setup({ requireMfa: true, acceptedAcr: ['gold'] });
    await expect(guard.canActivate(ctx(human()))).rejects.toMatchObject({
      response: { code: 'MFA_REQUIRED' },
    });
    await expect(guard.canActivate(ctx(human({ amr: ['pwd', 'otp'] })))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(human({ acr: 'gold' })))).resolves.toBe(true);
    await expect(guard.canActivate(ctx(human({ acr: 'silver' })))).rejects.toMatchObject({
      status: 403,
    });
  });

  it('does not apply SSO/MFA to service accounts but meters their requests', async () => {
    const guard = setup(
      {
        sso: { alias: 'a', enforced: true, ownerBypass: false },
        requireMfa: true,
        apiRequestLimit: 5,
      },
      6,
    );
    await expect(
      guard.canActivate(ctx({ userId: 's', username: 'svc', kind: 'service_account' })),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: 'QUOTA_EXCEEDED' },
    });
  });

  it('enforces the monthly API quota and fails open without Redis', async () => {
    await expect(setup({ apiRequestLimit: 10 }, 10).canActivate(ctx(human()))).resolves.toBe(true);
    await expect(
      setup({ apiRequestLimit: 10 }, 11).canActivate(ctx(human())),
    ).rejects.toMatchObject({ status: 429 });
    await expect(setup({ apiRequestLimit: 10 }, 0, true).canActivate(ctx(human()))).resolves.toBe(
      true,
    );
  });

  it('uses one counter per tenant and calendar month', () => {
    expect(apiUsageKey(TENANT, new Date('2026-11-21T10:00:00Z'))).toBe(
      `sep:usage:api.requests:${TENANT}:2026-11`,
    );
  });
});
