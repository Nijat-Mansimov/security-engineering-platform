// Phase 6 acceptance tests: plans and subscriptions, entitlements and quotas,
// usage metering, billing provider webhooks, platform operators, enterprise
// licence overrides, service accounts and API keys, enterprise SSO (IdP
// brokering), SCIM 2.0, MFA policy, session revocation and dedicated Forgejo.
import { createHmac, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import databasePkg from '@sep/database';
import { API_URL, COMPOSE } from './helpers/env.mjs';
import { eventually, withCredentials, workspace } from './helpers/git.mjs';
import { createUser, keycloakAdmin } from './helpers/keycloak.mjs';

const { PrismaClient, withDbContext } = databasePkg;
const run = promisify(execFile);
const suffix = randomBytes(3).toString('hex');
const BILLING_SECRET = process.env.BILLING_WEBHOOK_SECRET ?? '';
const DEDICATED_PASSWORD = process.env.FORGEJO_DEDICATED_ADMIN_PASSWORD ?? '';

async function call(user, method, path, body, headers = {}) {
  const h = { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
  if (typeof user === 'string') h.authorization = `Bearer ${user}`;
  else if (user) h.authorization = `Bearer ${await user.token()}`;
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: h,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, text, body: parsed };
}

async function actor(prefix) {
  const kc = await createUser(prefix);
  let cached;
  const user = {
    ...kc,
    token: async () => (cached ??= await kc.accessToken()),
    fresh: async () => (cached = await kc.accessToken()),
  };
  const me = await call(user, 'GET', '/users/me');
  return { ...user, id: me.body.id, username: me.body.username };
}

const scim = (token, method, path, body) =>
  call(
    token,
    method,
    `/scim/v2${path}`,
    body,
    body !== undefined ? { 'content-type': 'application/scim+json' } : {},
  );

function billingEvent(event) {
  const body = JSON.stringify({
    schema: 'sep.billing/v1',
    occurredAt: new Date().toISOString(),
    planKey: null,
    periodEnd: null,
    ...event,
  });
  const ts = Math.floor(Date.now() / 1000);
  const signature = `v1=${createHmac('sha256', BILLING_SECRET).update(`${ts}.${body}`).digest('hex')}`;
  return {
    body,
    headers: { 'x-sep-billing-timestamp': String(ts), 'x-sep-billing-signature': signature },
  };
}

function selfSignedCertificate() {
  const dir = mkdtempSync(join(tmpdir(), 'sep-saml-'));
  return run('sh', [
    '-c',
    `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout ${dir}/k.pem -out ${dir}/c.pem -days 30 -subj /CN=idp.acme.test 2>/dev/null`,
  ]).then(() => {
    const pem = readFileSync(`${dir}/c.pem`, 'utf8');
    rmSync(dir, { recursive: true, force: true });
    return pem;
  });
}

describe('Phase 6 — commercial layer and enterprise identity', () => {
  const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  const ws = workspace();
  let owner, member, operator, outsider;
  let tenantId, organizationId, slug;
  let enterpriseTenant, enterpriseOrg, enterpriseSlug;

  const override = (tenant, key, value) =>
    call(operator, 'PUT', `/platform/tenants/${tenant}/entitlement-overrides/${key}`, {
      value,
      reason: 'integration test',
    });
  const dropOverride = (tenant, key) =>
    call(operator, 'DELETE', `/platform/tenants/${tenant}/entitlement-overrides/${key}`);

  before(async () => {
    [owner, member, operator, outsider] = await Promise.all([
      actor('cowner6'),
      actor('cmember6'),
      actor('coper6'),
      actor('cout6'),
    ]);
    slug = `com-${suffix}`;
    const created = await call(owner, 'POST', '/organizations', { slug, name: 'Commercial' });
    tenantId = created.body.tenant.id;
    organizationId = created.body.organization.id;
    enterpriseSlug = `ent-${suffix}`;
    const ent = await call(owner, 'POST', '/organizations', {
      slug: enterpriseSlug,
      name: 'Enterprise',
    });
    enterpriseTenant = ent.body.tenant.id;
    enterpriseOrg = ent.body.organization.id;
    const granted = await run(
      './scripts/platform-operator.sh',
      ['grant', operator.username, 'phase 6 test'],
      { cwd: process.cwd() },
    );
    assert.match(granted.stdout + granted.stderr, /INSERT|user_id/);
  });

  after(async () => {
    await run('./scripts/platform-operator.sh', ['revoke', operator.username]).catch(
      () => undefined,
    );
    await db.$disconnect();
  });

  describe('plans, subscriptions and usage', () => {
    it('publishes the plan catalogue as data', async () => {
      const r = await call(owner, 'GET', '/plans');
      assert.equal(r.status, 200);
      const byKey = Object.fromEntries(r.body.items.map((p) => [p.key, p]));
      assert.deepEqual(Object.keys(byKey).sort(), ['community', 'enterprise', 'team']);
      assert.equal(byKey.community.entitlements['sso.enterprise'], 0);
      assert.equal(byKey.enterprise.entitlements['seats.max'], -1);
      assert.equal(byKey.team.trialDays, 14);
    });

    it('starts team workspaces on a Team trial and personal workspaces on Community', async () => {
      const team = await call(owner, 'GET', `/tenants/${tenantId}/subscription`);
      assert.equal(team.status, 200);
      assert.equal(team.body.subscription.status, 'TRIALING');
      assert.equal(team.body.subscription.plan.key, 'team');
      assert.ok(team.body.subscription.trialEndsAt);
      assert.equal(team.body.entitlements['api.service_accounts'], 20);
      const tenants = await call(owner, 'GET', '/tenants');
      const personal = tenants.body.items.find((t) => t.kind === 'INDIVIDUAL');
      const mine = await call(owner, 'GET', `/tenants/${personal.id}/subscription`);
      assert.equal(mine.body.subscription.plan.key, 'community');
      assert.equal(mine.body.subscription.status, 'ACTIVE');
    });

    it('reports usage against every limit; members without subscription.read are refused', async () => {
      assert.equal(
        (await call(owner, 'POST', `/tenants/${tenantId}/members`, { username: member.username }))
          .status,
        201,
      );
      const usage = await call(owner, 'GET', `/tenants/${tenantId}/usage`);
      assert.equal(usage.status, 200);
      const seats = usage.body.items.find((i) => i.key === 'seats.max');
      assert.deepEqual([seats.used, seats.limit], [2, 50]);
      const api = usage.body.items.find((i) => i.key === 'api.requests.monthly');
      assert.ok(api.used > 0, 'API requests are metered');
      assert.equal((await call(member, 'GET', `/tenants/${tenantId}/subscription`)).status, 403);
      assert.equal((await call(outsider, 'GET', `/tenants/${tenantId}/usage`)).status, 404);
    });
  });

  describe('platform operators and enterprise licensing', () => {
    it('restricts the platform API to operators', async () => {
      assert.equal((await call(owner, 'GET', '/platform/plans')).status, 403);
      assert.equal((await call(operator, 'GET', '/platform/plans')).status, 200);
      const found = await call(operator, 'GET', `/platform/tenants?slug=${slug}`);
      assert.deepEqual(found.body, { tenantId });
      assert.equal(
        (await call(operator, 'GET', '/platform/tenants?slug=does-not-exist-x')).status,
        404,
      );
    });

    it('validates plan entitlement changes', async () => {
      const bad = await call(operator, 'PUT', '/platform/plans/team/entitlements', {
        entitlements: { 'no.such.key': 1 },
      });
      assert.equal(bad.status, 422);
      const badBool = await call(operator, 'PUT', '/platform/plans/team/entitlements', {
        entitlements: { 'sso.enterprise': 5 },
      });
      assert.equal(badBool.status, 422);
    });

    it('applies contract overrides immediately and audits them', async () => {
      assert.equal((await override(tenantId, 'seats.max', 2)).status, 200);
      const third = await actor('cthird6');
      const refused = await call(owner, 'POST', `/tenants/${tenantId}/members`, {
        username: third.username,
      });
      assert.equal(refused.status, 402);
      assert.equal(refused.body.error.code, 'QUOTA_EXCEEDED');
      assert.equal(refused.body.error.details[0].field, 'seats.max');
      assert.equal((await dropOverride(tenantId, 'seats.max')).status, 204);
      assert.equal(
        (await call(owner, 'POST', `/tenants/${tenantId}/members`, { username: third.username }))
          .status,
        201,
      );
      const audit = await call(owner, 'GET', `/tenants/${tenantId}/audit-logs?limit=100`);
      assert.ok(
        audit.body.items.some(
          (a) => a.action === 'entitlement_override.set' && a.actorUserId === operator.id,
        ),
      );
    });

    it('activates the Enterprise plan for a tenant', async () => {
      const r = await call(operator, 'POST', `/platform/tenants/${enterpriseTenant}/subscription`, {
        planKey: 'enterprise',
        periodDays: 365,
      });
      assert.equal(r.status, 200);
      assert.equal(r.body.plan.key, 'enterprise');
      assert.equal(r.body.status, 'ACTIVE');
      const view = await call(owner, 'GET', `/tenants/${enterpriseTenant}/subscription`);
      assert.equal(view.body.entitlements['sso.enterprise'], 1);
    });
  });

  describe('quotas', () => {
    it('meters monthly conversions atomically', async () => {
      assert.equal((await override(tenantId, 'conversions.monthly', 1)).status, 200);
      const body = {
        sourceDialect: 'microsoft-sentinel:kql',
        targetDialect: 'splunk:spl',
        query: 'DeviceProcessEvents | where FileName == "a.exe"',
      };
      const first = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
        body,
        { 'idempotency-key': `q1-${suffix}` },
      );
      assert.equal(first.status, 202);
      const replay = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
        body,
        { 'idempotency-key': `q1-${suffix}` },
      );
      assert.equal(replay.status, 202, 'idempotent replays do not consume quota');
      const second = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
        body,
      );
      assert.equal(second.status, 402);
      await dropOverride(tenantId, 'conversions.monthly');
    });

    it('refuses features and resources outside the plan', async () => {
      await override(tenantId, 'connectors.max', 0);
      const connector = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/connectors`,
        { name: `c-${suffix}` },
      );
      assert.equal(connector.status, 403);
      assert.equal(connector.body.error.code, 'FEATURE_NOT_AVAILABLE');
      await dropOverride(tenantId, 'connectors.max');

      await override(tenantId, 'repositories.private.max', 0);
      const priv = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/repositories`,
        { name: `p-${suffix}` },
      );
      assert.equal(priv.status, 403);
      const pub = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/repositories`,
        { name: `pub-${suffix}`, visibility: 'PUBLIC' },
      );
      assert.equal(pub.status, 201);
      const toPrivate = await call(
        owner,
        'PATCH',
        `/tenants/${tenantId}/repositories/${pub.body.id}`,
        { visibility: 'PRIVATE' },
      );
      assert.equal(toPrivate.status, 403);
      await dropOverride(tenantId, 'repositories.private.max');

      await override(tenantId, 'deployments.advanced', 0);
      const policy = await call(
        owner,
        'PUT',
        `/tenants/${tenantId}/organizations/${organizationId}/deployment-policy`,
        { productionApprovals: 2, nonProductionApprovals: 0 },
      );
      assert.equal(policy.status, 403);
      const simple = await call(
        owner,
        'PUT',
        `/tenants/${tenantId}/organizations/${organizationId}/deployment-policy`,
        { productionApprovals: 1, nonProductionApprovals: 0 },
      );
      assert.equal(simple.status, 200);
      await dropOverride(tenantId, 'deployments.advanced');
    });

    it('refuses pushes and new repositories over the storage quota', async () => {
      const repo = (
        await call(
          owner,
          'POST',
          `/tenants/${tenantId}/organizations/${organizationId}/repositories`,
          { name: `s-${suffix}` },
        )
      ).body;
      const token = (
        await call(owner, 'POST', '/users/me/git-tokens', {
          name: 'p6',
          scopes: ['git:read', 'git:write'],
        })
      ).body;
      assert.ok(
        (
          await ws.git([
            'clone',
            withCredentials(repo.cloneUrls.https, owner.username, token.token),
            'store',
          ])
        ).ok,
      );
      const dir = ws.path('store');
      ws.write(dir, 'README.md', 'hello');
      assert.ok((await ws.git(['add', '-A'], { cwd: dir })).ok);
      assert.ok((await ws.git(['commit', '-m', 'one'], { cwd: dir })).ok);
      assert.ok((await ws.git(['push', 'origin', 'HEAD:main'], { cwd: dir })).ok);
      // The worker measures storage hourly; simulate a measurement over the limit.
      await override(tenantId, 'storage.bytes', 1024);
      const period = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
      await withDbContext(db, { tenantId }, (tx) =>
        tx.usageRecord.upsert({
          where: {
            tenantId_metric_periodStart: { tenantId, metric: 'storage.bytes', periodStart: period },
          },
          create: { tenantId, metric: 'storage.bytes', periodStart: period, quantity: 4096n },
          update: { quantity: 4096n },
        }),
      );
      ws.write(dir, 'README.md', 'hello again');
      await ws.git(['commit', '-am', 'two'], { cwd: dir });
      const push = await ws.git(['push', 'origin', 'HEAD:main'], { cwd: dir });
      assert.equal(push.ok, false);
      assert.match(push.stderr, /403|Storage quota/);
      const repoRefused = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/repositories`,
        { name: `s2-${suffix}`, visibility: 'PUBLIC' },
      );
      assert.equal(repoRefused.status, 402);
      await dropOverride(tenantId, 'storage.bytes');
      await withDbContext(db, { tenantId }, (tx) =>
        tx.usageRecord.deleteMany({ where: { tenantId, metric: 'storage.bytes' } }),
      );
    });

    it('enforces the monthly API request quota (429)', async () => {
      const usage = await call(owner, 'GET', `/tenants/${tenantId}/usage`);
      const used = usage.body.items.find((i) => i.key === 'api.requests.monthly').used;
      await override(tenantId, 'api.requests.monthly', used + 5);
      let limited = null;
      for (let i = 0; i < 10 && !limited; i += 1) {
        const r = await call(owner, 'GET', `/tenants/${tenantId}`);
        if (r.status === 429) limited = r;
      }
      assert.ok(limited, 'quota was enforced');
      assert.equal(limited.body.error.code, 'QUOTA_EXCEEDED');
      await dropOverride(tenantId, 'api.requests.monthly');
      assert.equal((await call(owner, 'GET', `/tenants/${tenantId}`)).status, 200);
    });
  });

  describe('billing provider (signed webhooks) and lifecycle requests', () => {
    let reference;

    it('starts a checkout for a plan change', async () => {
      assert.equal(
        (
          await call(member, 'POST', `/tenants/${tenantId}/subscription/plan-change`, {
            planKey: 'team',
          })
        ).status,
        403,
      );
      const r = await call(owner, 'POST', `/tenants/${tenantId}/subscription/plan-change`, {
        planKey: 'team',
      });
      assert.equal(r.status, 202);
      assert.equal(r.body.status, 'checkout');
      const url = new URL(r.body.checkoutUrl);
      assert.equal(url.protocol, 'https:');
      reference = url.searchParams.get('ref');
      assert.match(reference, /^sub_/);
      assert.equal(
        (
          await call(owner, 'POST', `/tenants/${tenantId}/subscription/plan-change`, {
            planKey: 'nope',
          })
        ).status,
        404,
      );
    });

    it('activates the paid plan from a signed provider event; replays and forgeries are refused', async () => {
      const event = billingEvent({
        id: `evt_${suffix}_1`,
        type: 'subscription.activated',
        subscriptionRef: reference,
        planKey: 'team',
      });
      const forged = await call(null, 'POST', '/billing/webhooks/signed-webhook', event.body, {
        'content-type': 'application/json',
        'x-sep-billing-timestamp': event.headers['x-sep-billing-timestamp'],
        'x-sep-billing-signature': `v1=${'0'.repeat(64)}`,
      });
      assert.equal(forged.status, 422);
      const ok = await call(null, 'POST', '/billing/webhooks/signed-webhook', event.body, {
        'content-type': 'application/json',
        ...event.headers,
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.status, 'applied');
      const replay = await call(null, 'POST', '/billing/webhooks/signed-webhook', event.body, {
        'content-type': 'application/json',
        ...event.headers,
      });
      assert.equal(replay.body.status, 'duplicate');
      const view = await call(owner, 'GET', `/tenants/${tenantId}/subscription`);
      assert.equal(view.body.subscription.status, 'ACTIVE');
      assert.equal(view.body.subscription.plan.key, 'team');
      assert.equal(
        (
          await call(null, 'POST', '/billing/webhooks/manual', '{}', {
            'content-type': 'application/json',
          })
        ).status,
        404,
      );
    });

    it('marks payment failures PAST_DUE (plan kept during grace) and schedules cancellations', async () => {
      const failed = billingEvent({
        id: `evt_${suffix}_2`,
        type: 'subscription.payment_failed',
        subscriptionRef: reference,
      });
      await call(null, 'POST', '/billing/webhooks/signed-webhook', failed.body, {
        'content-type': 'application/json',
        ...failed.headers,
      });
      const view = await call(owner, 'GET', `/tenants/${tenantId}/subscription`);
      assert.equal(view.body.subscription.status, 'PAST_DUE');
      assert.equal(view.body.effectivePlan.key, 'team');
      assert.equal(view.body.effectivePlan.fallback, false);
      const cancel = await call(owner, 'POST', `/tenants/${tenantId}/subscription/cancel`);
      assert.equal(cancel.body.cancelAtPeriodEnd, true);
      const resume = await call(owner, 'POST', `/tenants/${tenantId}/subscription/resume`);
      assert.equal(resume.body.cancelAtPeriodEnd, false);
    });
  });

  describe('service accounts and API keys', () => {
    let account, key;

    it('creates a service account with an API key shown once', async () => {
      const r = await call(owner, 'POST', `/tenants/${tenantId}/service-accounts`, {
        name: `ci-${suffix}`,
      });
      assert.equal(r.status, 201);
      account = r.body;
      assert.match(account.username, /^svc-/);
      const assigned = await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'organization.member',
        principalType: 'user',
        principalId: account.userId,
        scopeType: 'ORGANIZATION',
        scopeId: organizationId,
      });
      assert.equal(assigned.status, 201);
      const owners = await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
        roleKey: 'tenant.owner',
        principalType: 'user',
        principalId: account.userId,
        scopeType: 'TENANT',
        scopeId: tenantId,
      });
      assert.equal(owners.status, 422, 'service accounts never own a workspace');
      const k = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/service-accounts/${account.id}/api-keys`,
        { name: 'pipeline', expiresInDays: 30 },
      );
      assert.equal(k.status, 201);
      key = k.body;
      assert.match(key.key, /^sep_key_[A-Za-z0-9_-]{43}$/);
      const list = await call(
        owner,
        'GET',
        `/tenants/${tenantId}/service-accounts/${account.id}/api-keys`,
      );
      assert.ok(!list.text.includes(key.key));
      const stored = await withDbContext(db, { tenantId }, (tx) =>
        tx.apiKey.findFirst({ where: { tenantId, id: key.id } }),
      );
      assert.ok(!JSON.stringify(stored).includes(key.key));
    });

    it('authenticates API keys for the own workspace only', async () => {
      const own = await call(
        key.key,
        'GET',
        `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
      );
      assert.equal(own.status, 200);
      assert.equal((await call(key.key, 'GET', '/users/me')).status, 403, 'no personal routes');
      assert.equal(
        (await call(key.key, 'GET', `/tenants/${enterpriseTenant}`)).status,
        404,
        'other workspaces are invisible',
      );
      assert.equal(
        (await call(key.key, 'GET', `/tenants/${tenantId}/service-accounts`)).status,
        403,
        'only granted permissions',
      );
      assert.equal(
        (await call(`sep_key_${'A'.repeat(43)}`, 'GET', `/tenants/${tenantId}`)).status,
        401,
      );
      // The service account is the audited actor.
      const conv = await call(
        key.key,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
        {
          sourceDialect: 'microsoft-sentinel:kql',
          targetDialect: 'splunk:spl',
          query: 'DeviceProcessEvents | where FileName == "b.exe"',
        },
      );
      assert.equal(conv.status, 202);
      assert.equal(conv.body.createdByUserId, account.userId);
      // Service accounts are no seats.
      const usage = await call(owner, 'GET', `/tenants/${tenantId}/usage`);
      assert.equal(usage.body.items.find((i) => i.key === 'seats.max').used, 3);
    });

    it('rotates with a grace period and revokes immediately', async () => {
      const rotated = await call(
        owner,
        'POST',
        `/tenants/${tenantId}/service-accounts/${account.id}/api-keys/${key.id}/rotate`,
        { graceHours: 1 },
      );
      assert.equal(rotated.status, 201);
      assert.notEqual(rotated.body.key, key.key);
      assert.equal(rotated.body.rotatedFromId, key.id);
      assert.equal(
        (
          await call(
            key.key,
            'GET',
            `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
          )
        ).status,
        200,
        'old key works during grace',
      );
      assert.equal(
        (
          await call(
            rotated.body.key,
            'GET',
            `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
          )
        ).status,
        200,
      );
      await call(
        owner,
        'POST',
        `/tenants/${tenantId}/service-accounts/${account.id}/api-keys/${key.id}/revoke`,
      );
      assert.equal(
        (
          await call(
            key.key,
            'GET',
            `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
          )
        ).status,
        401,
      );
      await call(owner, 'PATCH', `/tenants/${tenantId}/service-accounts/${account.id}`, {
        status: 'DISABLED',
      });
      assert.equal(
        (
          await call(
            rotated.body.key,
            'GET',
            `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
          )
        ).status,
        401,
      );
      await call(owner, 'PATCH', `/tenants/${tenantId}/service-accounts/${account.id}`, {
        status: 'ACTIVE',
      });
      await override(tenantId, 'api.service_accounts', 0);
      assert.equal(
        (
          await call(
            rotated.body.key,
            'GET',
            `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
          )
        ).status,
        401,
        'keys stop when the plan lacks the feature',
      );
      await dropOverride(tenantId, 'api.service_accounts');
      assert.equal(
        (
          await call(
            rotated.body.key,
            'GET',
            `/tenants/${tenantId}/organizations/${organizationId}/conversions`,
          )
        ).status,
        200,
      );
    });
  });

  describe('enterprise SSO, SCIM, MFA policy and sessions', () => {
    let certificate, scimToken, scimUserId, groupId;
    let alias;

    before(async () => {
      certificate = await selfSignedCertificate();
    });

    it('requires the sso.enterprise entitlement', async () => {
      const r = await call(owner, 'PUT', `/tenants/${tenantId}/sso-connection`, {
        displayName: 'Acme',
        idpEntityId: 'https://idp.acme.test/metadata',
        ssoUrl: 'https://idp.acme.test/sso',
        signingCertificate: certificate,
      });
      assert.equal(r.status, 403);
      assert.equal(r.body.error.code, 'FEATURE_NOT_AVAILABLE');
    });

    it('configures a brokered SAML identity provider', async () => {
      const bad = await call(owner, 'PUT', `/tenants/${enterpriseTenant}/sso-connection`, {
        displayName: 'Acme',
        idpEntityId: 'https://idp.acme.test/metadata',
        ssoUrl: 'https://idp.acme.test/sso',
        signingCertificate: `-----BEGIN CERTIFICATE-----\n${'A'.repeat(120)}\n-----END CERTIFICATE-----`,
      });
      assert.equal(bad.status, 422);
      const r = await call(owner, 'PUT', `/tenants/${enterpriseTenant}/sso-connection`, {
        displayName: 'Acme',
        idpEntityId: 'https://idp.acme.test/metadata',
        ssoUrl: 'https://idp.acme.test/sso',
        signingCertificate: certificate,
        allowedDomains: ['acme.test'],
      });
      assert.equal(r.status, 200, r.text);
      alias = r.body.alias;
      assert.match(alias, /^sso-[0-9a-f]{16}$/);
      assert.match(r.body.serviceProvider.acsUrl, new RegExp(`/broker/${alias}/endpoint$`));
      const idp = await keycloakAdmin('GET', `/identity-provider/instances/${alias}`);
      assert.equal(idp.status, 200);
      assert.equal(idp.body.providerId, 'saml');
      assert.equal(idp.body.config.validateSignature, 'true');
      assert.equal(idp.body.config.singleSignOnServiceUrl, 'https://idp.acme.test/sso');
    });

    it('enforces SSO for members; owners keep break-glass access', async () => {
      assert.equal(
        (
          await call(owner, 'POST', `/tenants/${enterpriseTenant}/members`, {
            username: member.username,
          })
        ).status,
        201,
      );
      assert.equal((await call(member, 'GET', `/tenants/${enterpriseTenant}`)).status, 200);
      const lockout = await call(owner, 'PUT', `/tenants/${enterpriseTenant}/sso-connection`, {
        displayName: 'Acme',
        idpEntityId: 'https://idp.acme.test/metadata',
        ssoUrl: 'https://idp.acme.test/sso',
        signingCertificate: certificate,
        enforced: true,
        ownerBypass: false,
      });
      assert.equal(lockout.status, 422, 'cannot lock yourself out');
      const enforced = await call(owner, 'PUT', `/tenants/${enterpriseTenant}/sso-connection`, {
        displayName: 'Acme',
        idpEntityId: 'https://idp.acme.test/metadata',
        ssoUrl: 'https://idp.acme.test/sso',
        signingCertificate: certificate,
        enforced: true,
      });
      assert.equal(enforced.status, 200);
      const denied = await call(member, 'GET', `/tenants/${enterpriseTenant}`);
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.code, 'SSO_REQUIRED');
      assert.equal((await call(owner, 'GET', `/tenants/${enterpriseTenant}`)).status, 200);
      assert.equal(
        (await call(member, 'GET', `/tenants/${tenantId}`)).status,
        200,
        'other workspaces are unaffected',
      );
    });

    it('refuses an MFA requirement the requester does not satisfy', async () => {
      const r = await call(owner, 'PUT', `/tenants/${enterpriseTenant}/security-policy`, {
        requireMfa: true,
      });
      assert.equal(r.status, 422);
      assert.equal(
        (await call(owner, 'GET', `/tenants/${enterpriseTenant}/security-policy`)).body.requireMfa,
        false,
      );
    });

    it('issues SCIM tokens and answers SCIM errors in RFC 7644 format', async () => {
      assert.equal(
        (await call(owner, 'POST', `/tenants/${tenantId}/scim-tokens`, { name: 'x' })).status,
        403,
      );
      const t = await call(owner, 'POST', `/tenants/${enterpriseTenant}/scim-tokens`, {
        name: 'okta',
      });
      assert.equal(t.status, 201);
      scimToken = t.body.token;
      assert.match(scimToken, /^sep_scim_/);
      assert.match(t.body.baseUrl, /\/api\/v1\/scim\/v2$/);
      const anonymous = await scim(null, 'GET', '/ServiceProviderConfig');
      assert.equal(anonymous.status, 401);
      assert.deepEqual(anonymous.body.schemas, ['urn:ietf:params:scim:api:messages:2.0:Error']);
      const config = await scim(scimToken, 'GET', '/ServiceProviderConfig');
      assert.equal(config.status, 200);
      assert.equal(config.body.patch.supported, true);
    });

    it('provisions users linked to the SSO broker, with membership', async () => {
      const userName = `jane.${suffix}@acme.test`;
      const r = await scim(scimToken, 'POST', '/Users', {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        userName,
        externalId: `00u${suffix}`,
        name: { givenName: 'Jane', familyName: 'Doe' },
        emails: [{ value: userName, primary: true }],
        active: true,
      });
      assert.equal(r.status, 201, r.text);
      scimUserId = r.body.id;
      assert.equal(r.body.userName, userName);
      const dup = await scim(scimToken, 'POST', '/Users', { userName });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.scimType, 'uniqueness');
      const kc = await keycloakAdmin(
        'GET',
        `/users?exact=true&username=${encodeURIComponent(userName)}`,
      );
      assert.equal(kc.body.length, 1);
      const links = await keycloakAdmin('GET', `/users/${kc.body[0].id}/federated-identity`);
      assert.deepEqual(
        links.body.map((l) => [l.identityProvider, l.userId]),
        [[alias, `00u${suffix}`]],
      );
      const members = await call(owner, 'GET', `/tenants/${enterpriseTenant}/members?limit=100`);
      assert.ok(members.body.items.some((m) => m.user.id === scimUserId && m.status === 'ACTIVE'));
      const filtered = await scim(
        scimToken,
        'GET',
        `/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`,
      );
      assert.equal(filtered.body.totalResults, 1);
    });

    it('maps SCIM groups to teams', async () => {
      const r = await scim(scimToken, 'POST', '/Groups', {
        displayName: `SOC ${suffix}`,
        members: [{ value: scimUserId }],
      });
      assert.equal(r.status, 201, r.text);
      groupId = r.body.id;
      const teams = await call(
        owner,
        'GET',
        `/tenants/${enterpriseTenant}/organizations/${enterpriseOrg}/teams`,
      );
      assert.ok(teams.body.items.some((t) => t.id === groupId));
      const removed = await scim(scimToken, 'PATCH', `/Groups/${groupId}`, {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: [{ op: 'remove', path: `members[value eq "${scimUserId}"]` }],
      });
      assert.equal(removed.status, 200);
      assert.deepEqual(removed.body.members, []);
    });

    it('deactivates and deprovisions users', async () => {
      const off = await scim(scimToken, 'PATCH', `/Users/${scimUserId}`, {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: [{ op: 'replace', value: { active: false } }],
      });
      assert.equal(off.status, 200);
      assert.equal(off.body.active, false);
      const members = await call(owner, 'GET', `/tenants/${enterpriseTenant}/members?limit=100`);
      assert.equal(members.body.items.find((m) => m.user.id === scimUserId).status, 'SUSPENDED');
      assert.equal((await scim(scimToken, 'DELETE', `/Users/${scimUserId}`)).status, 204);
      assert.equal((await scim(scimToken, 'GET', `/Users/${scimUserId}`)).status, 404);
    });

    it('revokes all sessions of a user', async () => {
      const user = await actor('csess6');
      const before = await user.token();
      assert.equal((await call(before, 'GET', '/users/me')).status, 200);
      await new Promise((r) => setTimeout(r, 1100));
      const revoked = await call(before, 'POST', '/users/me/sessions/revoke');
      assert.equal(revoked.status, 200);
      assert.equal(revoked.body.idpLoggedOut, true);
      assert.equal((await call(before, 'GET', '/users/me')).status, 401);
    });
  });

  describe('dedicated Forgejo instance', () => {
    it('registers a verified instance and assigns it to an entitled tenant', async () => {
      const wrong = await call(operator, 'POST', '/platform/git-instances', {
        name: `ded-bad-${suffix}`,
        baseUrl: 'http://forgejo-dedicated:3000',
        adminUsername: 'sep-dedicated',
        adminPassword: 'wrong-password-123',
      });
      assert.equal(wrong.status, 422);
      const r = await call(operator, 'POST', '/platform/git-instances', {
        name: `ded-${suffix}`,
        baseUrl: 'http://forgejo-dedicated:3000',
        adminUsername: 'sep-dedicated',
        adminPassword: DEDICATED_PASSWORD,
      });
      assert.equal(r.status, 201, r.text);
      const list = await call(operator, 'GET', '/platform/git-instances');
      assert.ok(!list.text.includes(DEDICATED_PASSWORD));
      const notEntitled = await call(
        operator,
        'PUT',
        `/platform/tenants/${tenantId}/git-instance`,
        { instanceName: `ded-${suffix}` },
      );
      assert.equal(notEntitled.status, 422);
      const assigned = await call(
        operator,
        'PUT',
        `/platform/tenants/${enterpriseTenant}/git-instance`,
        { instanceName: `ded-${suffix}` },
      );
      assert.equal(assigned.status, 200, assigned.text);
    });

    it('hosts the tenant repositories on the dedicated instance (gateway and indexing)', async () => {
      const repo = await call(
        owner,
        'POST',
        `/tenants/${enterpriseTenant}/organizations/${enterpriseOrg}/repositories`,
        { name: 'detections' },
      );
      assert.equal(repo.status, 201, repo.text);
      const stored = await withDbContext(db, { tenantId: enterpriseTenant }, (tx) =>
        tx.repository.findFirst({
          where: { tenantId: enterpriseTenant, id: repo.body.id },
          include: { gitInstance: true },
        }),
      );
      assert.equal(stored.gitInstance.name, `ded-${suffix}`);
      const token = (
        await call(owner, 'POST', '/users/me/git-tokens', {
          name: 'ded',
          scopes: ['git:read', 'git:write'],
        })
      ).body;
      assert.ok(
        (
          await ws.git([
            'clone',
            withCredentials(repo.body.cloneUrls.https, owner.username, token.token),
            'ded',
          ])
        ).ok,
      );
      const dir = ws.path('ded');
      ws.write(
        dir,
        'rules/r.yml',
        `schema: sep.detection/v1\nid: ded-${suffix}\nname: Dedicated rule\nseverity: low\nquery:\n  language: spl\n  dialect: splunk:spl\n  text: tag=process process_name="x.exe"\nmitre:\n  techniques: [T1059.001]\n`,
      );
      assert.ok((await ws.git(['add', '-A'], { cwd: dir })).ok);
      assert.ok((await ws.git(['commit', '-m', 'rule'], { cwd: dir })).ok);
      assert.ok((await ws.git(['push', 'origin', 'HEAD:main'], { cwd: dir })).ok);
      const rules = await eventually(
        async () => {
          const r = await call(
            owner,
            'GET',
            `/tenants/${enterpriseTenant}/repositories/${repo.body.id}/rules`,
          );
          return r.body?.items?.length === 1 ? r.body.items : null;
        },
        { timeoutMs: 45_000, message: 'indexing on the dedicated instance' },
      );
      assert.equal(rules[0].ruleUid, `ded-${suffix}`);
      const again = await call(
        operator,
        'PUT',
        `/platform/tenants/${enterpriseTenant}/git-instance`,
        { instanceName: `ded-${suffix}` },
      );
      assert.equal(again.status, 409, 'no re-assignment once Git data exists');
    });
  });
});
