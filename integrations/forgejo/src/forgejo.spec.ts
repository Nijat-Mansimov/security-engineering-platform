import { ForgejoClient } from './client';
import { ForgejoApiError, ForgejoUnavailableError } from './errors';
import { forgejoUsernameFor, userIdFromForgejoUsername } from './naming';
import { desiredRepositoryAccess, type TenantAccessModel } from './access-sync';
import { SYSTEM_ROLES } from '@sep/shared-types';

function fakeFetch(
  responses: Array<{ status: number; body?: unknown; headers?: Record<string, string> }>,
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: URL | string, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const next = responses.shift() ?? { status: 200, body: {} };
    return new Response(next.body === undefined ? '' : JSON.stringify(next.body), {
      status: next.status,
      headers: next.headers,
    });
  }) as typeof fetch;
  return { impl, calls };
}

describe('ForgejoClient', () => {
  it('authenticates admin calls and encodes path segments', async () => {
    const { impl, calls } = fakeFetch([
      { status: 200, body: { id: 1, name: 'r', full_name: 'o/r' } },
    ]);
    const client = new ForgejoClient(
      'http://forgejo:3000/',
      { username: 'sep-platform', password: 'pw' },
      { fetchImpl: impl },
    );
    await client.getRepo('acme soc', 'a/b');
    expect(calls[0]!.url).toBe('http://forgejo:3000/api/v1/repos/acme%20soc/a%2Fb');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(
      `Basic ${Buffer.from('sep-platform:pw').toString('base64')}`,
    );
    expect(calls[0]!.init.redirect).toBe('error');
  });

  it('uses the acting user token for user calls', async () => {
    const { impl, calls } = fakeFetch([{ status: 201, body: { number: 1 } }]);
    const client = new ForgejoClient(
      'http://f',
      { username: 'a', token: 'admintoken' },
      { fetchImpl: impl },
    );
    await client.createPull({ kind: 'user', token: 'usertoken' }, 'o', 'r', {
      head: 'f',
      base: 'main',
      title: 't',
    });
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(
      'token usertoken',
    );
  });

  it('maps HTTP errors without leaking credentials', async () => {
    const { impl } = fakeFetch([{ status: 422, body: { message: 'branch already exists' } }]);
    const client = new ForgejoClient(
      'http://f',
      { username: 'a', password: 'supersecret' },
      { fetchImpl: impl },
    );
    const error = await client
      .createBranch({ kind: 'user', token: 't' }, 'o', 'r', 'b', 'main')
      .catch((e) => e);
    expect(error).toBeInstanceOf(ForgejoApiError);
    expect(error.status).toBe(422);
    expect(error.forgejoMessage).toBe('branch already exists');
    expect(JSON.stringify(error)).not.toContain('supersecret');
    expect(error.message).not.toContain('supersecret');
  });

  it('wraps network failures', async () => {
    const impl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const client = new ForgejoClient(
      'http://f',
      { username: 'a', password: 'p' },
      { fetchImpl: impl },
    );
    await expect(client.version()).rejects.toBeInstanceOf(ForgejoUnavailableError);
  });

  it('treats 404 as "absent" for idempotent deletes and lookups', async () => {
    const { impl } = fakeFetch([{ status: 404 }, { status: 404 }, { status: 404 }]);
    const client = new ForgejoClient(
      'http://f',
      { username: 'a', password: 'p' },
      { fetchImpl: impl },
    );
    await expect(client.getOrg('x')).resolves.toBeNull();
    await expect(client.deleteRepo('o', 'r')).resolves.toBeUndefined();
    await expect(client.deleteCollaborator('o', 'r', 'u')).resolves.toBeUndefined();
  });

  it('reports totals for paged lists', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: [{ name: 'main' }], headers: { 'x-total-count': '7' } },
    ]);
    const client = new ForgejoClient(
      'http://f',
      { username: 'a', password: 'p' },
      { fetchImpl: impl },
    );
    await expect(
      client.listBranches({ kind: 'user', token: 't' }, 'o', 'r', 1, 1),
    ).resolves.toEqual({
      items: [{ name: 'main' }],
      total: 7,
    });
  });

  it('requires admin credentials', () => {
    expect(() => new ForgejoClient('http://f', { username: 'a' })).toThrow();
  });
});

describe('naming', () => {
  it('derives Forgejo usernames from user ids and back', () => {
    const id = '0d3b2f6e-1c4a-4b8e-9f2d-7a6c5e4b3a21';
    const name = forgejoUsernameFor(id);
    expect(name).toBe('u-0d3b2f6e1c4a4b8e9f2d7a6c5e4b3a21');
    expect(name.length).toBeLessThanOrEqual(40);
    expect(userIdFromForgejoUsername(name)).toBe(id);
    expect(userIdFromForgejoUsername('sep-platform')).toBeNull();
    expect(() => forgejoUsernameFor('nope')).toThrow();
  });
});

describe('desiredRepositoryAccess', () => {
  const perms = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
  const ORG = 'org-1';
  const OTHER_ORG = 'org-2';
  const REPO = { id: 'repo-1', organizationId: ORG };
  const base = (
    assignments: TenantAccessModel['assignments'],
    teams: Record<string, string[]> = {},
  ): TenantAccessModel => ({
    members: ['owner', 'member', 'writer', 'teamie', 'outsider-org'],
    teamsByUser: new Map(Object.entries(teams).map(([u, t]) => [u, new Set(t)])),
    assignments,
  });
  const a = (
    userId: string | null,
    key: string,
    scope: 'TENANT' | 'ORGANIZATION' | 'TEAM' | 'REPOSITORY',
    target: Partial<{ organizationId: string; repositoryId: string; principalTeamId: string }> = {},
  ) => ({
    scope,
    userId,
    principalTeamId: target.principalTeamId ?? null,
    organizationId: target.organizationId ?? null,
    teamId: null,
    repositoryId: target.repositoryId ?? null,
    permissions: perms(key),
  });

  it('maps platform roles to Forgejo access levels', () => {
    const model = base(
      [
        a('owner', 'tenant.owner', 'TENANT'),
        a('member', 'tenant.member', 'TENANT'),
        a('writer', 'tenant.member', 'TENANT'),
        a('writer', 'repository.write', 'REPOSITORY', { repositoryId: REPO.id }),
        a(null, 'organization.admin', 'ORGANIZATION', {
          organizationId: ORG,
          principalTeamId: 'team-1',
        }),
        a('outsider-org', 'organization.admin', 'ORGANIZATION', { organizationId: OTHER_ORG }),
      ],
      { teamie: ['team-1'] },
    );
    expect(Object.fromEntries(desiredRepositoryAccess(model, REPO))).toEqual({
      owner: 'admin',
      member: 'read',
      writer: 'write',
      teamie: 'admin',
    });
  });

  it('grants nothing to members without repository permissions', () => {
    const model = base([a('member', 'team.member', 'TEAM')]);
    expect(desiredRepositoryAccess(model, REPO).size).toBe(0);
  });
});
