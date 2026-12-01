import { createCan, safeRoles } from './rbac.fixtures';

describe('createCan', () => {
  it('grants everything to owners and nothing to strangers', () => {
    const can = createCan(...safeRoles('tenant.owner'));
    expect(can('deployment.approve')).toBe(true);
    expect(can.isOwner).toBe(true);
    const stranger = createCan(...safeRoles(null));
    expect(stranger('repository.read')).toBe(false);
    expect(stranger.isMember).toBe(false);
  });

  it('resolves permissions from the role catalogue', () => {
    const can = createCan(...safeRoles('tenant.member'));
    expect(can('repository.read')).toBe(true);
    expect(can('tenant.billing.manage')).toBe(false);
  });
});
