import { NotFoundException } from '@nestjs/common';
import { SsoDiscoveryController } from './sso-discovery.controller';

function controller(options: {
  tenantId: string | null;
  tenant?: { slug: string; status: string } | null;
  sso?: { alias: string; displayName: string; status: string } | null;
}) {
  const tx = {
    tenant: { findUnique: jest.fn().mockResolvedValue(options.tenant ?? null) },
    tenantSsoConnection: { findUnique: jest.fn().mockResolvedValue(options.sso ?? null) },
  };
  const db = {
    global: { $queryRaw: jest.fn().mockResolvedValue([{ id: options.tenantId }]) },
    tenant: jest.fn((_id: string, _user: null, fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { ctrl: new SsoDiscoveryController(db as never), db };
}

describe('SsoDiscoveryController', () => {
  it('returns the identity-provider hint for a workspace with active SSO', async () => {
    const { ctrl, db } = controller({
      tenantId: 't1',
      tenant: { slug: 'acme', status: 'ACTIVE' },
      sso: { alias: 'sso-abc', displayName: 'Acme Okta', status: 'ACTIVE' },
    });
    await expect(ctrl.discover({ workspace: 'acme' })).resolves.toEqual({
      workspace: 'acme',
      identityProvider: 'sso-abc',
      displayName: 'Acme Okta',
    });
    expect(db.tenant).toHaveBeenCalledWith('t1', null, expect.any(Function));
  });

  it.each([
    ['unknown workspace', { tenantId: null }],
    ['no SSO connection', { tenantId: 't1', tenant: { slug: 'acme', status: 'ACTIVE' } }],
    [
      'disabled SSO',
      {
        tenantId: 't1',
        tenant: { slug: 'acme', status: 'ACTIVE' },
        sso: { alias: 'sso-abc', displayName: 'Acme', status: 'DISABLED' },
      },
    ],
    [
      'suspended workspace',
      {
        tenantId: 't1',
        tenant: { slug: 'acme', status: 'SUSPENDED' },
        sso: { alias: 'sso-abc', displayName: 'Acme', status: 'ACTIVE' },
      },
    ],
  ])('answers 404 for %s', async (_label, options) => {
    const { ctrl } = controller(options);
    await expect(ctrl.discover({ workspace: 'acme' })).rejects.toBeInstanceOf(NotFoundException);
  });
});
