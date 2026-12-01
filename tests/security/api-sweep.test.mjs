// Automated security sweep over the live OpenAPI document (Phase 7):
//  - every non-public operation refuses anonymous callers (401);
//  - every tenant-scoped operation refuses a member of another workspace,
//    with a user token and with a service-account API key (403/404, never 2xx
//    or 5xx) — an IDOR check for all current and future routes;
//  - security headers are present on API responses.
// Requires SWAGGER_ENABLED=true (local stack).
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { API_URL } from '../integration/helpers/env.mjs';
import { createUser } from '../integration/helpers/keycloak.mjs';

const suffix = randomBytes(3).toString('hex');
const PUBLIC = [
  /^\/api\/v1\/health\//,
  /^\/api\/v1\/system\/diagnostics\//,
  /^\/api\/v1\/internal\/git\/webhooks\//,
  /^\/api\/v1\/billing\/webhooks\//,
  /^\/api\/v1\/scim\/v2\//,
];
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

async function call(token, method, path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method: method.toUpperCase(),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

async function actor(prefix) {
  const kc = await createUser(prefix);
  const token = await kc.accessToken();
  const me = JSON.parse((await call(token, 'get', '/api/v1/users/me')).text);
  return { token, id: me.id, username: me.username };
}

describe('API security sweep (OpenAPI-driven)', () => {
  let operations = [];
  let victim, attacker, attackerKey;
  const ids = {};

  before(async () => {
    const spec = await fetch(`${API_URL}/api/docs/openapi.json`);
    assert.equal(spec.status, 200, 'SWAGGER_ENABLED=true is required for the sweep');
    const doc = await spec.json();
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const method of METHODS) if (item[method]) operations.push({ method, path });
    }
    [victim, attacker] = await Promise.all([actor('sweepv'), actor('sweepa')]);
    const ws = JSON.parse(
      (
        await call(victim.token, 'post', '/api/v1/organizations', {
          slug: `sv-${suffix}`,
          name: 'Victim',
        })
      ).text,
    );
    ids.tenantId = ws.tenant.id;
    ids.organizationId = ws.organization.id;
    const repo = JSON.parse(
      (
        await call(
          victim.token,
          'post',
          `/api/v1/tenants/${ids.tenantId}/organizations/${ids.organizationId}/repositories`,
          { name: 'secret' },
        )
      ).text,
    );
    ids.repositoryId = repo.id;
    const own = JSON.parse(
      (
        await call(attacker.token, 'post', '/api/v1/organizations', {
          slug: `sa-${suffix}`,
          name: 'Attacker',
        })
      ).text,
    );
    const account = JSON.parse(
      (
        await call(attacker.token, 'post', `/api/v1/tenants/${own.tenant.id}/service-accounts`, {
          name: 'sweeper',
        })
      ).text,
    );
    await call(attacker.token, 'post', `/api/v1/tenants/${own.tenant.id}/role-assignments`, {
      roleKey: 'tenant.admin',
      principalType: 'user',
      principalId: account.userId,
      scopeType: 'TENANT',
      scopeId: own.tenant.id,
    });
    attackerKey = JSON.parse(
      (
        await call(
          attacker.token,
          'post',
          `/api/v1/tenants/${own.tenant.id}/service-accounts/${account.id}/api-keys`,
          { name: 'k' },
        )
      ).text,
    ).key;
    assert.match(attackerKey, /^sep_key_/);
  });

  const fill = (path) =>
    path.replace(/\{([A-Za-z]+)\}/g, (_m, name) => {
      if (ids[name]) return ids[name];
      if (/Id$/.test(name)) return '00000000-0000-4000-8000-000000000000';
      if (/(index|number|id)$/i.test(name)) return '1';
      return 'x';
    });

  it('discovers the API surface', () => {
    assert.ok(operations.length > 150, `only ${operations.length} operations`);
  });

  it('refuses anonymous callers on every non-public operation', async () => {
    const failures = [];
    for (const op of operations) {
      if (PUBLIC.some((re) => re.test(op.path))) continue;
      const res = await call(
        null,
        op.method,
        fill(op.path),
        op.method === 'get' || op.method === 'delete' ? undefined : {},
      );
      if (res.status !== 401)
        failures.push(`${op.method.toUpperCase()} ${op.path} → ${res.status}`);
    }
    assert.deepEqual(failures, []);
  });

  for (const kind of ['user token', 'service-account API key']) {
    it(`hides another workspace's resources from a foreign ${kind}`, async () => {
      const token = kind === 'user token' ? attacker.token : attackerKey;
      const failures = [];
      let checked = 0;
      for (const op of operations.filter((o) => o.path.includes('{tenantId}'))) {
        if (PUBLIC.some((re) => re.test(op.path)) || op.path.startsWith('/api/v1/platform/'))
          continue;
        const res = await call(
          token,
          op.method,
          fill(op.path),
          op.method === 'get' || op.method === 'delete' ? undefined : {},
        );
        checked += 1;
        if (![403, 404].includes(res.status))
          failures.push(
            `${op.method.toUpperCase()} ${op.path} → ${res.status} ${res.text.slice(0, 80)}`,
          );
        if (res.text.includes(ids.tenantId) || res.text.includes(ids.repositoryId))
          failures.push(`${op.path} leaks ids`);
      }
      assert.ok(checked > 100, `only ${checked} tenant operations`);
      assert.deepEqual(failures, []);
    });
  }

  it('sends security headers and no framework banners', async () => {
    const res = await call(victim.token, 'get', '/api/v1/users/me');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('content-security-policy'));
    assert.ok(res.headers.get('strict-transport-security'));
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('access-control-allow-origin'), null, 'no wildcard CORS');
    const error = await call(null, 'get', '/api/v1/does-not-exist');
    assert.equal(error.status, 404);
    assert.doesNotMatch(error.text, /stack|prisma|nestjs|at \//i);
  });
});
