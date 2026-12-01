import { SYSTEM_ROLES } from '@sep/shared-types';
import {
  canDelegate,
  effectivePermissions,
  gitAccessLevel,
  type EffectiveAssignment,
} from './permission-evaluator';

const ORG_A = 'org-a';
const ORG_B = 'org-b';
const TEAM_A1 = 'team-a1';
const TEAM_B1 = 'team-b1';

const perms = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const assignment = (
  key: string,
  scope: EffectiveAssignment['scope'],
  organizationId: string | null = null,
  teamId: string | null = null,
  repositoryId: string | null = null,
): EffectiveAssignment => ({
  scope,
  organizationId,
  teamId,
  repositoryId,
  permissions: perms(key),
});

describe('effectivePermissions', () => {
  it('tenant-scope roles apply everywhere in the tenant', () => {
    const a = [assignment('tenant.admin', 'TENANT')];
    expect(
      effectivePermissions(a, { organizationId: null, teamId: null }).has('tenant.members.manage'),
    ).toBe(true);
    expect(
      effectivePermissions(a, { organizationId: ORG_A, teamId: TEAM_A1 }).has('team.manage'),
    ).toBe(true);
  });

  it('organization roles apply to that organization and its teams only', () => {
    const a = [assignment('organization.admin', 'ORGANIZATION', ORG_A)];
    expect(
      effectivePermissions(a, { organizationId: ORG_A, teamId: null }).has('team.create'),
    ).toBe(true);
    expect(
      effectivePermissions(a, { organizationId: ORG_A, teamId: TEAM_A1 }).has('team.manage'),
    ).toBe(true);
    expect(effectivePermissions(a, { organizationId: ORG_B, teamId: TEAM_B1 }).size).toBe(0);
    // no upward inheritance to tenant level
    expect(effectivePermissions(a, { organizationId: null, teamId: null }).size).toBe(0);
  });

  it('team roles apply to that team only', () => {
    const a = [assignment('team.maintainer', 'TEAM', null, TEAM_A1)];
    expect(
      effectivePermissions(a, { organizationId: ORG_A, teamId: TEAM_A1 }).has(
        'team.members.manage',
      ),
    ).toBe(true);
    expect(effectivePermissions(a, { organizationId: ORG_A, teamId: null }).size).toBe(0);
    expect(effectivePermissions(a, { organizationId: ORG_B, teamId: TEAM_B1 }).size).toBe(0);
  });

  it('unions permissions from several assignments', () => {
    const a = [
      assignment('tenant.member', 'TENANT'),
      assignment('team.member', 'TEAM', null, TEAM_A1),
    ];
    const p = effectivePermissions(a, { organizationId: ORG_A, teamId: TEAM_A1 });
    expect(p.has('tenant.read')).toBe(true);
    expect(p.has('team.read')).toBe(true);
    expect(p.has('team.manage')).toBe(false);
  });

  it('grants nothing without assignments', () => {
    expect(effectivePermissions([], { organizationId: ORG_A, teamId: TEAM_A1 }).size).toBe(0);
  });
});

describe('repository scope', () => {
  const REPO_A = 'repo-a';
  const REPO_B = 'repo-b';
  it('repository roles apply to that repository only', () => {
    const a = [assignment('repository.write', 'REPOSITORY', null, null, REPO_A)];
    expect(
      effectivePermissions(a, { organizationId: ORG_A, teamId: null, repositoryId: REPO_A }).has(
        'repository.write',
      ),
    ).toBe(true);
    expect(
      effectivePermissions(a, { organizationId: ORG_A, teamId: null, repositoryId: REPO_B }).size,
    ).toBe(0);
    expect(effectivePermissions(a, { organizationId: ORG_A, teamId: null }).size).toBe(0);
  });

  it('organization roles cover the organization repositories', () => {
    const a = [assignment('organization.admin', 'ORGANIZATION', ORG_A)];
    expect(
      effectivePermissions(a, { organizationId: ORG_A, teamId: null, repositoryId: REPO_A }).has(
        'repository.admin',
      ),
    ).toBe(true);
    expect(
      effectivePermissions(a, { organizationId: ORG_B, teamId: null, repositoryId: REPO_B }).size,
    ).toBe(0);
  });

  it('maps permissions to git access levels', () => {
    expect(gitAccessLevel(new Set(perms('repository.admin')))).toBe('admin');
    expect(gitAccessLevel(new Set(perms('repository.write')))).toBe('write');
    expect(gitAccessLevel(new Set(perms('tenant.member')))).toBe('read');
    expect(gitAccessLevel(new Set(perms('team.member')))).toBe('none');
  });
});

describe('canDelegate (anti-escalation)', () => {
  const owner = new Set(perms('tenant.owner'));
  const admin = new Set(perms('tenant.admin'));
  it('owner can delegate every system role', () => {
    for (const role of SYSTEM_ROLES) expect(canDelegate(owner, role.permissions)).toBe(true);
  });
  it('admin cannot grant owner (billing) but can grant admin/member', () => {
    expect(canDelegate(admin, perms('tenant.owner'))).toBe(false);
    expect(canDelegate(admin, perms('tenant.admin'))).toBe(true);
    expect(canDelegate(admin, perms('tenant.member'))).toBe(true);
  });
  it('organization admin cannot grant tenant roles', () => {
    const orgAdmin = new Set(perms('organization.admin'));
    expect(canDelegate(orgAdmin, perms('tenant.member'))).toBe(false);
    expect(canDelegate(orgAdmin, perms('organization.member'))).toBe(true);
  });
});
