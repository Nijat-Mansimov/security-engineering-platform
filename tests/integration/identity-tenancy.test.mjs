// Phase 1 acceptance tests: identity, tenancy, RBAC and API-level tenant
// isolation, using real OIDC tokens from the local Keycloak realm.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { API_URL, COMPOSE, POSTGRES_DB, POSTGRES_SUPERUSER, UUID_RE } from './helpers/env.mjs';
import { createUser } from './helpers/keycloak.mjs';

const suffix = randomBytes(3).toString('hex');

async function call(user, method, path, body) {
  const headers = body !== undefined ? { 'content-type': 'application/json' } : {};
  if (user)
    headers.authorization = `Bearer ${typeof user === 'string' ? user : await user.token()}`;
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

async function actor(prefix) {
  const kc = await createUser(prefix);
  let cached;
  const user = {
    ...kc,
    token: async () => (cached ??= await kc.accessToken()),
  };
  const me = await call(user, 'GET', '/users/me');
  assert.equal(me.status, 200, JSON.stringify(me.body));
  return { ...user, id: me.body.id, me: me.body };
}

describe('Phase 1 — identity, tenancy and RBAC', () => {
  let owner, bob, carol, dave;
  let tenantId, organizationId, teamId, personalTenantId, personalOrgId;
  const orgSlug = `acme-${suffix}`;

  before(async () => {
    [owner, bob, carol, dave] = await Promise.all([
      actor('owner'),
      actor('bob'),
      actor('carol'),
      actor('dave'),
    ]);
  });

  describe('authentication', () => {
    it('rejects requests without a token', async () => {
      const res = await call(null, 'GET', '/users/me');
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('www-authenticate'), 'Bearer');
    });

    it('rejects ID tokens (wrong audience) used as access tokens', async () => {
      const res = await call(await owner.idToken(), 'GET', '/users/me');
      assert.equal(res.status, 401);
    });

    it('rejects tampered tokens', async () => {
      const token = await owner.token();
      const [h, p, s] = token.split('.');
      const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
      claims.sub = bob.id;
      const forged = `${h}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s}`;
      assert.equal((await call(forged, 'GET', '/users/me')).status, 401);
    });

    it('provisions users just-in-time with a personal workspace they own', async () => {
      assert.match(owner.id, UUID_RE);
      const personal = owner.me.memberships.find((m) => m.tenant.kind === 'INDIVIDUAL');
      assert.ok(personal, 'personal workspace missing');
      assert.deepEqual(personal.roles, ['tenant.owner']);
      assert.equal(personal.tenant.slug, owner.me.username);
      personalTenantId = personal.tenant.id;
      const orgs = await call(owner, 'GET', `/tenants/${personalTenantId}/organizations`);
      personalOrgId = orgs.body.items[0].id;
    });

    it('is idempotent: repeated requests resolve to the same user', async () => {
      const again = await call(owner, 'GET', '/users/me');
      assert.equal(again.body.id, owner.id);
      assert.equal(again.body.memberships.length, owner.me.memberships.length);
    });
  });

  describe('workspaces and organizations', () => {
    it('refuses members in personal workspaces', async () => {
      const res = await call(owner, 'POST', `/tenants/${personalTenantId}/members`, {
        username: bob.me.username,
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'OPERATION_NOT_ALLOWED');
    });

    it('creates a team workspace owned by the caller', async () => {
      const res = await call(owner, 'POST', '/organizations', { slug: orgSlug, name: 'ACME SOC' });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.tenant.kind, 'TEAM');
      tenantId = res.body.tenant.id;
      organizationId = res.body.organization.id;
    });

    it('rejects duplicate, reserved and malformed slugs', async () => {
      assert.equal(
        (await call(owner, 'POST', '/organizations', { slug: orgSlug, name: 'x' })).status,
        409,
      );
      const reserved = await call(owner, 'POST', '/organizations', { slug: 'admin', name: 'x' });
      assert.equal(reserved.status, 400);
      const bad = await call(owner, 'POST', '/organizations', { slug: 'Bad Slug', name: 'x' });
      assert.equal(bad.status, 400);
      assert.equal(bad.body.error.code, 'VALIDATION_FAILED');
    });

    it('lets the owner update the workspace', async () => {
      const res = await call(owner, 'PATCH', `/tenants/${tenantId}`, { name: 'ACME Security' });
      assert.equal(res.status, 200);
      assert.equal(res.body.name, 'ACME Security');
    });
  });

  describe('membership and permissions', () => {
    it('adds an existing user as member', async () => {
      const res = await call(owner, 'POST', `/tenants/${tenantId}/members`, {
        username: bob.me.username,
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.roles[0].roleKey, 'tenant.member');
      const dup = await call(owner, 'POST', `/tenants/${tenantId}/members`, {
        username: bob.me.username,
      });
      assert.equal(dup.status, 409);
    });

    it('member sees the workspace but cannot administer it', async () => {
      const tenants = await call(bob, 'GET', '/tenants');
      assert.ok(tenants.body.items.some((t) => t.id === tenantId));
      assert.equal((await call(bob, 'GET', `/tenants/${tenantId}`)).status, 200);
      assert.equal((await call(bob, 'GET', `/tenants/${tenantId}/members`)).status, 200);
      assert.equal(
        (await call(bob, 'PATCH', `/tenants/${tenantId}`, { name: 'pwned' })).status,
        403,
      );
      assert.equal(
        (await call(bob, 'POST', `/tenants/${tenantId}/members`, { username: carol.me.username }))
          .status,
        403,
      );
      assert.equal((await call(bob, 'GET', `/tenants/${tenantId}/audit-logs`)).status, 403);
    });

    it('paginates members with an opaque cursor', async () => {
      const first = await call(owner, 'GET', `/tenants/${tenantId}/members?limit=1`);
      assert.equal(first.body.items.length, 1);
      assert.ok(first.body.nextCursor);
      const second = await call(
        owner,
        'GET',
        `/tenants/${tenantId}/members?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`,
      );
      assert.equal(second.body.items.length, 1);
      assert.notEqual(second.body.items[0].user.id, first.body.items[0].user.id);
      assert.equal(
        (await call(owner, 'GET', `/tenants/${tenantId}/members?limit=1000`)).status,
        400,
      );
      assert.equal(
        (await call(owner, 'GET', `/tenants/${tenantId}/members?cursor=garbage`)).status,
        400,
      );
    });
  });

  describe('tenant isolation at the API', () => {
    it('outsiders get 404 for every resource of a foreign tenant', async () => {
      for (const [method, path, body] of [
        ['GET', `/tenants/${tenantId}`],
        ['PATCH', `/tenants/${tenantId}`, { name: 'x' }],
        ['GET', `/tenants/${tenantId}/members`],
        ['POST', `/tenants/${tenantId}/members`, { username: carol.me.username }],
        ['GET', `/tenants/${tenantId}/organizations/${organizationId}`],
        ['GET', `/tenants/${tenantId}/organizations/${organizationId}/teams`],
        ['GET', `/tenants/${tenantId}/audit-logs`],
        ['GET', `/tenants/${tenantId}/role-assignments`],
        [
          'POST',
          `/tenants/${tenantId}/role-assignments`,
          {
            roleKey: 'tenant.owner',
            principalType: 'user',
            principalId: carol.id,
            scopeType: 'TENANT',
          },
        ],
      ]) {
        const res = await call(carol, method, path, body);
        assert.equal(res.status, 404, `${method} ${path} -> ${res.status}`);
      }
    });

    it('resources of another tenant cannot be addressed through a tenant the user belongs to', async () => {
      // owner belongs to both tenants, but personalOrgId belongs to the personal tenant
      const res = await call(owner, 'GET', `/tenants/${tenantId}/organizations/${personalOrgId}`);
      assert.equal(res.status, 404);
      const teams = await call(
        owner,
        'GET',
        `/tenants/${tenantId}/organizations/${personalOrgId}/teams`,
      );
      assert.equal(teams.status, 404);
    });

    it('outsiders do not see the workspace in their own listings', async () => {
      const tenants = await call(carol, 'GET', '/tenants');
      assert.ok(!tenants.body.items.some((t) => t.id === tenantId));
    });
  });

  describe('teams and inheritance', () => {
    it('owner creates a team and becomes its maintainer', async () => {
      const res = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/teams`,
        {
          slug: 'detection-eng',
          name: 'Detection Engineering',
        },
      );
      assert.equal(res.status, 201, JSON.stringify(res.body));
      teamId = res.body.id;
      const members = await call(
        owner,
        'GET',
        `/tenants/${tenantId}/organizations/${organizationId}/teams/${teamId}/members`,
      );
      assert.equal(members.body.items[0].user.id, owner.id);
    });

    it('members can read teams but not create them', async () => {
      const base = `/tenants/${tenantId}/organizations/${organizationId}/teams`;
      assert.equal((await call(bob, 'GET', `${base}/${teamId}`)).status, 200);
      assert.equal((await call(bob, 'POST', base, { slug: 'nope', name: 'Nope' })).status, 403);
    });

    it('only workspace members can join teams', async () => {
      const base = `/tenants/${tenantId}/organizations/${organizationId}/teams/${teamId}/members`;
      assert.equal((await call(owner, 'POST', base, { username: carol.me.username })).status, 422);
      assert.equal((await call(owner, 'POST', base, { username: bob.me.username })).status, 201);
    });

    it('roles granted to a team are inherited by its members', async () => {
      const base = `/tenants/${tenantId}/organizations/${organizationId}/teams`;
      const grant = await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'organization.admin',
        principalType: 'team',
        principalId: teamId,
        scopeType: 'ORGANIZATION',
        scopeId: organizationId,
      });
      assert.equal(grant.status, 201, JSON.stringify(grant.body));
      const created = await call(bob, 'POST', base, { slug: 'threat-intel', name: 'Threat Intel' });
      assert.equal(created.status, 201, JSON.stringify(created.body));

      assert.equal(
        (await call(owner, 'DELETE', `/tenants/${tenantId}/role-assignments/${grant.body.id}`))
          .status,
        204,
      );
      assert.equal(
        (await call(bob, 'POST', base, { slug: 'red-team', name: 'Red Team' })).status,
        403,
      );
    });

    it('organization-scope roles do not leak to tenant-level permissions', async () => {
      const grant = await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'organization.admin',
        principalType: 'user',
        principalId: bob.id,
        scopeType: 'ORGANIZATION',
        scopeId: organizationId,
      });
      assert.equal(grant.status, 201);
      assert.equal((await call(bob, 'PATCH', `/tenants/${tenantId}`, { name: 'x' })).status, 403);
      assert.equal(
        (await call(bob, 'POST', `/tenants/${tenantId}/members`, { username: dave.me.username }))
          .status,
        403,
      );
      assert.equal(
        (await call(owner, 'DELETE', `/tenants/${tenantId}/role-assignments/${grant.body.id}`))
          .status,
        204,
      );
    });

    it('rejects role/scope mismatches and foreign scopes', async () => {
      const mismatch = await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'team.member',
        principalType: 'user',
        principalId: bob.id,
        scopeType: 'ORGANIZATION',
        scopeId: organizationId,
      });
      assert.equal(mismatch.status, 422);
      const foreignScope = await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'organization.member',
        principalType: 'user',
        principalId: bob.id,
        scopeType: 'ORGANIZATION',
        scopeId: personalOrgId,
      });
      assert.equal(foreignScope.status, 404);
    });
  });

  describe('privilege escalation and owner protection', () => {
    let bobAdminAssignment;

    before(async () => {
      assert.equal(
        (await call(owner, 'POST', `/tenants/${tenantId}/members`, { username: dave.me.username }))
          .status,
        201,
      );
      const res = await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'tenant.admin',
        principalType: 'user',
        principalId: bob.id,
        scopeType: 'TENANT',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      bobAdminAssignment = res.body.id;
    });

    it('admin can grant admin but not owner', async () => {
      const owner_ = await call(bob, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'tenant.owner',
        principalType: 'user',
        principalId: dave.id,
        scopeType: 'TENANT',
      });
      assert.equal(owner_.status, 403);
      const self = await call(bob, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'tenant.owner',
        principalType: 'user',
        principalId: bob.id,
        scopeType: 'TENANT',
      });
      assert.equal(self.status, 403);
      const admin = await call(bob, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'tenant.admin',
        principalType: 'user',
        principalId: dave.id,
        scopeType: 'TENANT',
      });
      assert.equal(admin.status, 201);
    });

    it('admin cannot remove the owner', async () => {
      assert.equal(
        (await call(bob, 'DELETE', `/tenants/${tenantId}/members/${owner.id}`)).status,
        403,
      );
    });

    it('the last owner can neither leave nor drop the owner role', async () => {
      const removeSelf = await call(owner, 'DELETE', `/tenants/${tenantId}/members/${owner.id}`);
      assert.equal(removeSelf.status, 409);
      assert.equal(removeSelf.body.error.code, 'LAST_OWNER');
      const assignments = await call(
        owner,
        'GET',
        `/tenants/${tenantId}/role-assignments?limit=100`,
      );
      const ownerRole = assignments.body.items.find(
        (a) => a.roleKey === 'tenant.owner' && a.principalId === owner.id,
      );
      const revoke = await call(
        owner,
        'DELETE',
        `/tenants/${tenantId}/role-assignments/${ownerRole.id}`,
      );
      assert.equal(revoke.status, 409);
    });

    it('owners cannot be teams', async () => {
      const res = await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'tenant.owner',
        principalType: 'team',
        principalId: teamId,
        scopeType: 'TENANT',
      });
      assert.equal(res.status, 400);
    });

    it('revoking a role removes the access it granted', async () => {
      assert.equal(
        (await call(owner, 'DELETE', `/tenants/${tenantId}/role-assignments/${bobAdminAssignment}`))
          .status,
        204,
      );
      assert.equal((await call(bob, 'PATCH', `/tenants/${tenantId}`, { name: 'x' })).status, 403);
    });
  });

  describe('concurrency', () => {
    it('two owners removing each other at once never leave the workspace ownerless', async () => {
      const ws = await call(owner, 'POST', '/organizations', {
        slug: `race-${suffix}`,
        name: 'Race',
      });
      assert.equal(ws.status, 201);
      const raceTenant = ws.body.tenant.id;
      assert.equal(
        (
          await call(owner, 'POST', `/tenants/${raceTenant}/members`, {
            username: carol.me.username,
            roleKey: 'tenant.owner',
          })
        ).status,
        201,
      );
      const results = await Promise.all([
        call(owner, 'DELETE', `/tenants/${raceTenant}/members/${carol.id}`),
        call(carol, 'DELETE', `/tenants/${raceTenant}/members/${owner.id}`),
      ]);
      const statuses = results.map((r) => r.status);
      // Exactly one removal wins. The loser is refused as LAST_OWNER (409) or,
      // if the winner committed first, because its actor is no longer a
      // member (404). Never both 204.
      assert.equal(statuses.filter((st) => st === 204).length, 1, JSON.stringify(statuses));
      assert.ok(
        statuses.every((st) => [204, 404, 409].includes(st)),
        JSON.stringify(statuses),
      );
      const survivor = statuses[0] === 204 ? owner : carol;
      const roles = await call(
        survivor,
        'GET',
        `/tenants/${raceTenant}/role-assignments?limit=100`,
      );
      assert.equal(roles.status, 200);
      assert.equal(roles.body.items.filter((a) => a.roleKey === 'tenant.owner').length, 1);
    });
  });

  describe('audit log', () => {
    it('records privileged operations, newest first, with pagination', async () => {
      const page = await call(owner, 'GET', `/tenants/${tenantId}/audit-logs?limit=100`);
      assert.equal(page.status, 200);
      const actions = new Set(page.body.items.map((e) => e.action));
      for (const action of [
        'tenant.created',
        'organization.created',
        'member.added',
        'team.created',
        'role.assigned',
        'role.revoked',
      ]) {
        assert.ok(actions.has(action), `missing ${action}`);
      }
      const times = page.body.items.map((e) => e.createdAt);
      assert.deepEqual([...times].sort().reverse(), times);
      const small = await call(owner, 'GET', `/tenants/${tenantId}/audit-logs?limit=2`);
      assert.equal(small.body.items.length, 2);
      const next = await call(
        owner,
        'GET',
        `/tenants/${tenantId}/audit-logs?limit=2&cursor=${encodeURIComponent(small.body.nextCursor)}`,
      );
      assert.ok(!next.body.items.some((e) => small.body.items.some((s) => s.id === e.id)));
    });
  });

  describe('lifecycle', () => {
    it('removed members lose access immediately', async () => {
      assert.equal(
        (await call(owner, 'DELETE', `/tenants/${tenantId}/members/${bob.id}`)).status,
        204,
      );
      assert.equal((await call(bob, 'GET', `/tenants/${tenantId}`)).status, 404);
      const team = await call(
        owner,
        'GET',
        `/tenants/${tenantId}/organizations/${organizationId}/teams/${teamId}/members`,
      );
      assert.ok(
        !team.body.items.some((m) => m.user.id === bob.id),
        'team membership should cascade',
      );
    });

    it('deactivated users are rejected even with a valid token', async () => {
      assert.match(dave.id, UUID_RE);
      execFileSync(COMPOSE[0], [
        ...COMPOSE.slice(1),
        'exec',
        '-T',
        'postgres',
        'psql',
        '-U',
        POSTGRES_SUPERUSER,
        '-d',
        POSTGRES_DB,
        '-v',
        'ON_ERROR_STOP=1',
        '-qc',
        `UPDATE users SET status = 'DEACTIVATED', deactivated_at = now() WHERE id = '${dave.id}'`,
      ]);
      const res = await call(dave, 'GET', '/users/me');
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'USER_DEACTIVATED');
    });
  });
});
