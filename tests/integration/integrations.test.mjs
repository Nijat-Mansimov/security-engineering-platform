// Phase 5 acceptance tests: integration registry, credentials (envelope
// encryption, write-only), SSRF protection, deployment policy + approval
// workflow, rollback, webhooks (signed), connector gateway (mTLS) and the Go
// connector agent end to end. Vendor APIs are a contract stub (fake-siem).
import { createHmac, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import databasePkg from '@sep/database';
import { API_URL, COMPOSE } from './helpers/env.mjs';
import { eventually, withCredentials, workspace } from './helpers/git.mjs';
import { createUser } from './helpers/keycloak.mjs';

const { PrismaClient, withDbContext } = databasePkg;
const run = promisify(execFile);
const suffix = randomBytes(3).toString('hex');
const FAKE_SIEM_URL = process.env.FAKE_SIEM_URL ?? 'http://127.0.0.1:18088';
const GATEWAY_URL = process.env.CONNECTOR_GATEWAY_URL ?? 'https://127.0.0.1:18443';
const CA_PEM = Buffer.from(process.env.CONNECTOR_CA_CERT ?? '', 'base64').toString('utf8');
const SPLUNK_TOKEN = 'fake-splunk-token';
const XSIAM_KEY = 'fake-xsiam-key';
const SIEM_IN_STACK = 'http://fake-siem:8088';

async function call(user, method, path, body, headers = {}) {
  const h = { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
  if (user) h.authorization = `Bearer ${await user.token()}`;
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: h,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
}

async function actor(prefix) {
  const kc = await createUser(prefix);
  let cached;
  const user = { ...kc, token: async () => (cached ??= await kc.accessToken()) };
  const me = await call(user, 'GET', '/users/me');
  return { ...user, id: me.body.id, username: me.body.username };
}

const siemState = async () => (await fetch(`${FAKE_SIEM_URL}/_test/state`)).json();

/** HTTPS request to the connector gateway (optionally with a client certificate). */
function gateway(method, path, body, tls = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, GATEWAY_URL);
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = httpsRequest(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        method,
        servername: 'localhost',
        ca: CA_PEM,
        headers: data ? { 'content-type': 'application/json' } : {},
        ...tls,
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () =>
          resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }),
        );
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** Runs the real Go agent once inside the compose network. */
async function runAgent({ volume, token, credentials }) {
  const args = [
    ...COMPOSE.slice(1),
    '--profile',
    'connector',
    'run',
    '--rm',
    '--no-deps',
    '-v',
    `${volume}:/var/lib/sep-connector`,
    '-e',
    `SEP_CREDENTIALS_JSON=${JSON.stringify(credentials)}`,
    ...(token ? ['-e', `SEP_ENROLLMENT_TOKEN=${token}`] : []),
    'connector-agent',
    'run',
    '--once',
  ];
  try {
    const { stdout, stderr } = await run(COMPOSE[0], args, { timeout: 120_000 });
    return { ok: true, output: stdout + stderr };
  } catch (error) {
    return { ok: false, output: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
}

const rule = ({ id, name, language, dialect, text, mitre = true }) => `schema: sep.detection/v1
id: ${id}
name: ${name}
description: Phase 5 test rule
severity: high
status: stable
query:
  language: ${language}
  dialect: ${dialect}
  text: |
${text
  .split('\n')
  .map((l) => `    ${l}`)
  .join('\n')}
${mitre ? 'mitre:\n  techniques: [T1059.001]\n' : ''}`;

const SPL_V1 = 'tag=process tag=report process_name="powershell.exe"';
const SPL_V2 = 'tag=process tag=report process_name="pwsh.exe"';
const XQL =
  'config case_sensitive = false\n| dataset = xdr_data\n| filter event_type = PROCESS and action_process_image_name = "powershell.exe"';

describe('Phase 5 — enterprise integrations', () => {
  const ws = workspace();
  const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  let owner, carol, dave, outsider;
  let tenantId, organizationId, base, outsiderBase;
  let repo, rulesBase, repoDir, gitToken;
  const ids = {
    spl: `spl-${suffix}`,
    xql: `xql-${suffix}`,
    warn: `warn-${suffix}`,
    conn: `conn-${suffix}`,
  };
  const ruleIds = {};
  let splunk, xsiam, webhook;
  const agentVolume = `sep-agent-it-${suffix}`;

  const role = (roleKey, user) =>
    call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
      roleKey,
      principalType: 'user',
      principalId: user.id,
      scopeType: 'ORGANIZATION',
      scopeId: organizationId,
    });

  const waitFinal = (id) =>
    eventually(
      async () => {
        const r = await call(owner, 'GET', `${base}/deployments/${id}`);
        return ['SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED'].includes(r.body?.status)
          ? r.body
          : null;
      },
      { timeoutMs: 45_000, message: `deployment ${id}` },
    );

  async function pushAndIndex(files, message) {
    for (const [path, content] of Object.entries(files)) ws.write(repoDir, path, content);
    assert.ok((await ws.git(['add', '-A'], { cwd: repoDir })).ok);
    assert.ok((await ws.git(['commit', '-m', message], { cwd: repoDir })).ok);
    assert.ok((await ws.git(['push', 'origin', 'HEAD:main'], { cwd: repoDir })).ok);
    const head = (await ws.git(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout.trim();
    await eventually(
      async () => {
        const s = await call(owner, 'GET', `${rulesBase}/rules/index-status`);
        return s.body.commitSha === head && s.body.status !== 'INDEXING' ? s.body : null;
      },
      { timeoutMs: 45_000, message: 'rule indexing' },
    );
    const rules = (await call(owner, 'GET', `${rulesBase}/rules?limit=50`)).body.items;
    for (const r of rules) ruleIds[r.ruleUid] = r.id;
    return head;
  }

  before(async () => {
    await fetch(`${FAKE_SIEM_URL}/_test/reset`, { method: 'POST' });
    [owner, carol, dave, outsider] = await Promise.all([
      actor('iowner'),
      actor('icarol'),
      actor('idave'),
      actor('iout'),
    ]);
    const created = await call(owner, 'POST', '/organizations', {
      slug: `int-${suffix}`,
      name: 'Integrations',
    });
    tenantId = created.body.tenant.id;
    organizationId = created.body.organization.id;
    base = `/tenants/${tenantId}/organizations/${organizationId}`;
    for (const user of [carol, dave]) {
      assert.equal(
        (await call(owner, 'POST', `/tenants/${tenantId}/members`, { username: user.username }))
          .status,
        201,
      );
    }
    assert.equal((await role('organization.member', carol)).status, 201);
    assert.equal((await role('organization.deployment_approver', dave)).status, 201);
    const other = await call(outsider, 'POST', '/organizations', {
      slug: `intx-${suffix}`,
      name: 'Other',
    });
    outsiderBase = `/tenants/${other.body.tenant.id}/organizations/${other.body.organization.id}`;

    repo = (await call(owner, 'POST', `${base}/repositories`, { name: 'detections' })).body;
    rulesBase = `/tenants/${tenantId}/repositories/${repo.id}`;
    gitToken = (
      await call(owner, 'POST', '/users/me/git-tokens', {
        name: 'p5',
        scopes: ['git:read', 'git:write'],
      })
    ).body;
    assert.ok(
      (
        await ws.git([
          'clone',
          withCredentials(repo.cloneUrls.https, owner.username, gitToken.token),
          'det',
        ])
      ).ok,
    );
    repoDir = ws.path('det');
    await pushAndIndex(
      {
        'rules/spl.yml': rule({
          id: ids.spl,
          name: 'PowerShell SPL',
          language: 'spl',
          dialect: 'splunk:spl',
          text: SPL_V1,
        }),
        'rules/xql.yml': rule({
          id: ids.xql,
          name: 'PowerShell XQL',
          language: 'xql',
          dialect: 'cortex-xsiam:xql',
          text: XQL,
        }),
        'rules/warn.yml': rule({
          id: ids.warn,
          name: 'Unmapped SPL',
          language: 'spl',
          dialect: 'splunk:spl',
          text: SPL_V1,
          mitre: false,
        }),
        'rules/conn.yml': rule({
          id: ids.conn,
          name: 'Connector SPL',
          language: 'spl',
          dialect: 'splunk:spl',
          text: SPL_V1,
        }),
      },
      'Phase 5 rules',
    );
  });

  after(async () => {
    await db.$disconnect();
    await run('docker', ['volume', 'rm', '-f', agentVolume]).catch(() => undefined);
  });

  describe('integration registry and credentials', () => {
    it('lists providers with capabilities, dialects and configuration schema', async () => {
      const r = await call(owner, 'GET', '/integrations/providers');
      assert.equal(r.status, 200);
      const byKey = Object.fromEntries(r.body.items.map((p) => [p.key, p]));
      assert.deepEqual(byKey.splunk.capabilities.sort(), [
        'rule.create',
        'rule.delete',
        'rule.deploy',
        'rule.read',
        'rule.status.read',
        'rule.update',
        'rule.validate',
      ]);
      assert.deepEqual(byKey['cortex-xsiam'].dialects, ['cortex-xsiam:xql']);
      assert.ok(!byKey['cortex-xsiam'].capabilities.includes('rule.validate'));
      assert.equal(byKey.splunk.configSchema.type, 'object');
      assert.equal((await call(null, 'GET', '/integrations/providers')).status, 401);
    });

    it('rejects private, loopback and metadata destinations for DIRECT integrations (SSRF)', async () => {
      for (const baseUrl of [
        'http://169.254.169.254/latest',
        'http://127.0.0.1:8089',
        'http://localhost:8089',
        'http://10.1.2.3:8089',
        'http://[::1]:8089',
        'file:///etc/passwd',
      ]) {
        const r = await call(owner, 'POST', `${base}/integrations`, {
          name: `ssrf-${randomBytes(2).toString('hex')}`,
          provider: 'splunk',
          environment: 'PRODUCTION',
          executionMode: 'DIRECT',
          config: { baseUrl },
        });
        assert.equal(r.status, 422, baseUrl);
        assert.ok(
          ['DESTINATION_NOT_ALLOWED', 'VALIDATION_FAILED'].includes(r.body.error.code),
          baseUrl,
        );
      }
    });

    it('validates provider configuration strictly', async () => {
      const r = await call(owner, 'POST', `${base}/integrations`, {
        name: 'bad-config',
        provider: 'splunk',
        environment: 'PRODUCTION',
        executionMode: 'DIRECT',
        config: { baseUrl: SIEM_IN_STACK, app: '../../etc', extra: true },
      });
      assert.equal(r.status, 422);
      assert.equal(r.body.error.code, 'VALIDATION_FAILED');
      const unknown = await call(owner, 'POST', `${base}/integrations`, {
        name: 'x',
        provider: 'qradar',
        environment: 'PRODUCTION',
        executionMode: 'DIRECT',
        config: {},
      });
      assert.equal(unknown.status, 422);
    });

    it('creates integrations; credentials are write-only and envelope-encrypted', async () => {
      const r = await call(owner, 'POST', `${base}/integrations`, {
        name: 'Splunk production',
        provider: 'splunk',
        environment: 'PRODUCTION',
        executionMode: 'DIRECT',
        config: { baseUrl: SIEM_IN_STACK, app: 'search' },
      });
      assert.equal(r.status, 201);
      splunk = r.body;
      assert.equal(splunk.credential, null);
      assert.ok(splunk.capabilities.includes('rule.deploy'));
      const wrongKind = await call(owner, 'PUT', `${base}/integrations/${splunk.id}/credential`, {
        kind: 'xsiam_api_key',
        secret: SPLUNK_TOKEN,
      });
      assert.equal(wrongKind.status, 422);
      const set = await call(owner, 'PUT', `${base}/integrations/${splunk.id}/credential`, {
        kind: 'splunk_token',
        secret: SPLUNK_TOKEN,
      });
      assert.equal(set.status, 200);
      assert.equal(set.body.credential.kind, 'splunk_token');
      assert.ok(!set.text.includes(SPLUNK_TOKEN));
      const read = await call(owner, 'GET', `${base}/integrations/${splunk.id}`);
      assert.ok(!read.text.includes(SPLUNK_TOKEN));
      const stored = await withDbContext(db, { tenantId }, (tx) =>
        tx.integrationCredential.findFirst({ where: { tenantId, integrationId: splunk.id } }),
      );
      assert.match(stored.ciphertext, /^v1e:k1:/);
      assert.ok(!stored.ciphertext.includes(SPLUNK_TOKEN));
      const events = await call(owner, 'GET', `${base}/integrations/${splunk.id}/events`);
      assert.equal(events.body.items[0].type, 'credential.set');
      assert.ok(!events.text.includes(SPLUNK_TOKEN));
      const dup = await call(owner, 'POST', `${base}/integrations`, {
        name: 'Splunk production',
        provider: 'splunk',
        environment: 'STAGING',
        executionMode: 'DIRECT',
        config: { baseUrl: SIEM_IN_STACK },
      });
      assert.equal(dup.status, 409);
    });

    it('runs a connection test through the worker', async () => {
      const r = await call(owner, 'POST', `${base}/integrations/${splunk.id}/health-check`);
      assert.equal(r.status, 202);
      const healthy = await eventually(
        async () => {
          const i = await call(owner, 'GET', `${base}/integrations/${splunk.id}`);
          return i.body.health === 'HEALTHY' ? i.body : null;
        },
        { message: 'integration health' },
      );
      assert.ok(healthy.healthCheckedAt);
    });

    it('enforces permissions and tenant isolation', async () => {
      assert.equal((await call(carol, 'GET', `${base}/integrations`)).status, 200);
      assert.equal(
        (
          await call(carol, 'PUT', `${base}/integrations/${splunk.id}/credential`, {
            kind: 'splunk_token',
            secret: 'x',
          })
        ).status,
        403,
      );
      assert.equal(
        (await call(carol, 'POST', `${base}/integrations/${splunk.id}/health-check`)).status,
        403,
      );
      assert.equal((await call(outsider, 'GET', `${base}/integrations`)).status, 404);
      assert.equal((await call(outsider, 'GET', `${base}/integrations/${splunk.id}`)).status, 404);
      assert.equal(
        (await call(owner, 'GET', `${outsiderBase}/integrations/${splunk.id}`)).status,
        404,
      );
    });
  });

  describe('webhooks', () => {
    it('creates a subscription; the secret is shown once and destinations are SSRF-checked', async () => {
      const blocked = await call(owner, 'POST', `${base}/webhooks`, {
        url: 'http://169.254.169.254/hook',
        events: ['deployment.succeeded'],
      });
      assert.equal(blocked.status, 422);
      assert.equal(blocked.body.error.code, 'DESTINATION_NOT_ALLOWED');
      const r = await call(owner, 'POST', `${base}/webhooks`, {
        url: `${SIEM_IN_STACK}/webhooks/${suffix}`,
        events: ['deployment.requested', 'deployment.succeeded', 'deployment.rejected'],
      });
      assert.equal(r.status, 201);
      webhook = r.body;
      assert.match(webhook.secret, /^whsec_/);
      const read = await call(owner, 'GET', `${base}/webhooks/${webhook.id}`);
      assert.ok(!read.text.includes(webhook.secret));
      assert.equal(
        (
          await call(carol, 'POST', `${base}/webhooks`, {
            url: `${SIEM_IN_STACK}/x`,
            events: ['deployment.failed'],
          })
        ).status,
        403,
      );
    });

    it('delivers a signed ping', async () => {
      assert.equal((await call(owner, 'POST', `${base}/webhooks/${webhook.id}/ping`)).status, 202);
      const delivery = await eventually(
        async () =>
          (await siemState()).webhooks.find(
            (w) =>
              w.path === `/webhooks/${suffix}` && w.headers['x-sep-event-type'] === 'webhook.ping',
          ),
        { message: 'webhook ping' },
      );
      const ts = delivery.headers['x-sep-timestamp'];
      const expected = `v1=${createHmac('sha256', webhook.secret).update(`${ts}.${delivery.body}`).digest('hex')}`;
      assert.equal(delivery.headers['x-sep-signature'], expected);
      assert.ok(Math.abs(Date.now() / 1000 - Number(ts)) < 120);
      assert.equal(JSON.parse(delivery.body).type, 'webhook.ping');
      assert.equal(delivery.headers['x-sep-event-id'], JSON.parse(delivery.body).id);
    });
  });

  describe('deployment policy and approval workflow', () => {
    let first, second;

    it('refuses deployments without an organization policy (fail closed)', async () => {
      const r = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: splunk.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.spl],
      });
      assert.equal(r.status, 422);
      assert.equal(r.body.error.code, 'DEPLOYMENT_POLICY_REQUIRED');
    });

    it('never allows a production policy without approvals', async () => {
      const zero = await call(owner, 'PUT', `${base}/deployment-policy`, {
        productionApprovals: 0,
        nonProductionApprovals: 0,
      });
      assert.equal(zero.status, 400);
      assert.equal(
        (
          await call(carol, 'PUT', `${base}/deployment-policy`, {
            productionApprovals: 1,
            nonProductionApprovals: 0,
          })
        ).status,
        403,
      );
      const r = await call(owner, 'PUT', `${base}/deployment-policy`, {
        productionApprovals: 1,
        nonProductionApprovals: 0,
      });
      assert.equal(r.status, 200);
      assert.equal(r.body.version, 1);
      const stale = await call(owner, 'PUT', `${base}/deployment-policy`, {
        productionApprovals: 2,
        nonProductionApprovals: 0,
        version: 7,
      });
      assert.equal(stale.status, 409);
    });

    it('refuses rules that are not deployable to the target', async () => {
      const warn = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: splunk.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.warn],
      });
      assert.equal(warn.status, 422);
      assert.equal(warn.body.error.code, 'RULE_NOT_DEPLOYABLE');
      const dialect = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: splunk.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.xql],
      });
      assert.equal(dialect.status, 422);
      assert.match(dialect.body.error.message, /splunk:spl/);
      // carol (organization member) has no rule.deploy
      assert.equal(
        (
          await call(carol, 'POST', `${base}/deployments`, {
            integrationId: splunk.id,
            repositoryId: repo.id,
            ruleId: ruleIds[ids.spl],
          })
        ).status,
        403,
      );
    });

    it('requires a human approval by someone other than the requester for production', async () => {
      const r = await call(
        owner,
        'POST',
        `${base}/deployments`,
        { integrationId: splunk.id, repositoryId: repo.id, ruleId: ruleIds[ids.spl] },
        { 'idempotency-key': `dep-${suffix}` },
      );
      assert.equal(r.status, 202);
      first = r.body;
      assert.equal(first.status, 'PENDING_APPROVAL');
      assert.equal(first.requiredApprovals, 1);
      assert.equal(first.allowSelfApproval, false);
      assert.equal(first.environment, 'PRODUCTION');
      const replay = await call(
        owner,
        'POST',
        `${base}/deployments`,
        { integrationId: splunk.id, repositoryId: repo.id, ruleId: ruleIds[ids.spl] },
        { 'idempotency-key': `dep-${suffix}` },
      );
      assert.equal(replay.body.id, first.id);
      assert.equal(replay.headers.get('idempotent-replayed'), 'true');

      const self = await call(owner, 'POST', `${base}/deployments/${first.id}/approve`, {});
      assert.equal(self.status, 403);
      assert.equal(self.body.error.code, 'APPROVAL_NOT_ALLOWED');
      assert.equal(
        (await call(carol, 'POST', `${base}/deployments/${first.id}/approve`, {})).status,
        403,
      );
      assert.equal(
        (await call(outsider, 'POST', `${base}/deployments/${first.id}/approve`, {})).status,
        404,
      );
      assert.equal((await siemState()).savedSearches[`SEP-${ids.spl}`], undefined);

      const approved = await call(dave, 'POST', `${base}/deployments/${first.id}/approve`, {
        comment: 'reviewed',
      });
      assert.equal(approved.status, 200);
      assert.ok(['QUEUED', 'RUNNING', 'SUCCEEDED'].includes(approved.body.status));
      assert.equal(approved.body.approvals[0].approverUserId, dave.id);
      assert.equal(
        (await call(dave, 'POST', `${base}/deployments/${first.id}/approve`, {})).status,
        409,
      );
    });

    it('executes through the Splunk adapter and verifies the target state', async () => {
      const done = await waitFinal(first.id);
      assert.equal(done.status, 'SUCCEEDED', JSON.stringify(done));
      assert.equal(done.externalId, `SEP-${ids.spl}`);
      const saved = (await siemState()).savedSearches[`SEP-${ids.spl}`];
      assert.equal(saved.search, `search ${SPL_V1}`);
      assert.equal(saved.is_scheduled, '1');
      assert.equal(saved['alert.severity'], '5');
      const logs = await call(owner, 'GET', `${base}/deployments/${first.id}/logs?limit=50`);
      const events = logs.body.items.map((l) => l.event);
      for (const e of [
        'deployment.requested',
        'deployment.approved',
        'deployment.queued',
        'deployment.running',
        'deployment.applied',
        'deployment.succeeded',
      ]) {
        assert.ok(events.includes(e), e);
      }
      assert.equal(
        logs.body.items.find((l) => l.event === 'deployment.succeeded').data.verified,
        true,
      );
      const ruleView = await call(owner, 'GET', `${rulesBase}/rules/${ruleIds[ids.spl]}`);
      assert.equal(ruleView.body.deploymentStatus, 'DEPLOYED');
      assert.ok(!logs.text.includes(SPLUNK_TOKEN));
    });

    it('announces deployment events to webhooks', async () => {
      const received = await eventually(
        async () => {
          const hooks = (await siemState()).webhooks.filter(
            (w) => w.path === `/webhooks/${suffix}`,
          );
          const types = hooks.map((w) => w.headers['x-sep-event-type']);
          return types.includes('deployment.requested') && types.includes('deployment.succeeded')
            ? hooks
            : null;
        },
        { message: 'deployment webhooks' },
      );
      const succeeded = received.find(
        (w) => w.headers['x-sep-event-type'] === 'deployment.succeeded',
      );
      const payload = JSON.parse(succeeded.body);
      assert.equal(payload.data.deploymentId, first.id);
      assert.ok(!succeeded.body.includes(SPL_V1), 'webhook payloads never carry query text');
      const deliveries = await call(owner, 'GET', `${base}/webhooks/${webhook.id}/deliveries`);
      assert.ok(
        deliveries.body.items.some(
          (d) => d.status === 'SUCCEEDED' && d.eventType === 'deployment.succeeded',
        ),
      );
    });

    it('supports rejection and cancellation', async () => {
      const r1 = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: splunk.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.spl],
        action: 'UNDEPLOY',
      });
      assert.equal(r1.status, 202);
      const rejected = await call(dave, 'POST', `${base}/deployments/${r1.body.id}/reject`, {
        comment: 'not now',
      });
      assert.equal(rejected.body.status, 'REJECTED');
      assert.equal(
        (await call(dave, 'POST', `${base}/deployments/${r1.body.id}/approve`, {})).status,
        409,
      );
      const r2 = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: splunk.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.spl],
        action: 'UNDEPLOY',
      });
      assert.equal(
        (await call(carol, 'POST', `${base}/deployments/${r2.body.id}/cancel`)).status,
        403,
      );
      const cancelled = await call(owner, 'POST', `${base}/deployments/${r2.body.id}/cancel`);
      assert.equal(cancelled.body.status, 'CANCELLED');
      assert.ok((await siemState()).savedSearches[`SEP-${ids.spl}`], 'rule still deployed');
    });

    it('rolls back to the previous deployed version', async () => {
      await pushAndIndex(
        {
          'rules/spl.yml': rule({
            id: ids.spl,
            name: 'PowerShell SPL',
            language: 'spl',
            dialect: 'splunk:spl',
            text: SPL_V2,
          }),
        },
        'v2',
      );
      const r = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: splunk.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.spl],
      });
      await call(dave, 'POST', `${base}/deployments/${r.body.id}/approve`, {});
      second = await waitFinal(r.body.id);
      assert.equal(second.status, 'SUCCEEDED');
      assert.equal((await siemState()).savedSearches[`SEP-${ids.spl}`].search, `search ${SPL_V2}`);

      const tooOld = await call(owner, 'POST', `${base}/deployments/${first.id}/rollback`);
      assert.equal(tooOld.status, 422);
      const rollback = await call(owner, 'POST', `${base}/deployments/${second.id}/rollback`);
      assert.equal(rollback.status, 202);
      assert.equal(rollback.body.action, 'ROLLBACK');
      assert.equal(rollback.body.rollbackOfId, second.id);
      assert.equal(rollback.body.status, 'PENDING_APPROVAL');
      assert.equal(rollback.body.rule.query.trim(), SPL_V1);
      await call(dave, 'POST', `${base}/deployments/${rollback.body.id}/approve`, {});
      const done = await waitFinal(rollback.body.id);
      assert.equal(done.status, 'SUCCEEDED');
      assert.equal((await siemState()).savedSearches[`SEP-${ids.spl}`].search, `search ${SPL_V1}`);
    });

    it('deploys to non-production targets without approval when the policy allows it (Cortex XSIAM)', async () => {
      const created = await call(owner, 'POST', `${base}/integrations`, {
        name: 'XSIAM staging',
        provider: 'cortex-xsiam',
        environment: 'STAGING',
        executionMode: 'DIRECT',
        config: { baseUrl: SIEM_IN_STACK, apiKeyId: '7', keyType: 'advanced' },
      });
      assert.equal(created.status, 201);
      xsiam = created.body;
      assert.ok(!xsiam.capabilities.includes('rule.validate'));
      await call(owner, 'PUT', `${base}/integrations/${xsiam.id}/credential`, {
        kind: 'xsiam_api_key',
        secret: XSIAM_KEY,
      });
      const r = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: xsiam.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.xql],
      });
      assert.equal(r.status, 202);
      assert.equal(r.body.requiredApprovals, 0);
      assert.notEqual(r.body.status, 'PENDING_APPROVAL');
      const done = await waitFinal(r.body.id);
      assert.equal(done.status, 'SUCCEEDED', JSON.stringify(done));
      const correlation = Object.values((await siemState()).correlations).find(
        (c) => c.name === `SEP-${ids.xql}`,
      );
      assert.equal(correlation.severity, 'SEV_040_HIGH');
      assert.equal(correlation.xql_query.trim(), XQL);
      assert.equal(done.externalId, String(correlation.rule_id));
    });

    it('fails a deployment whose credential is wrong and reports it', async () => {
      await call(owner, 'PUT', `${base}/integrations/${xsiam.id}/credential`, {
        kind: 'xsiam_api_key',
        secret: 'wrong-key',
      });
      const r = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: xsiam.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.xql],
      });
      const done = await waitFinal(r.body.id);
      assert.equal(done.status, 'FAILED');
      assert.equal(done.errorCode, 'integration.auth_failed');
      await call(owner, 'PUT', `${base}/integrations/${xsiam.id}/credential`, {
        kind: 'xsiam_api_key',
        secret: XSIAM_KEY,
      });
    });

    it('is invisible to other tenants', async () => {
      assert.equal((await call(outsider, 'GET', `${base}/deployments`)).status, 404);
      assert.equal((await call(outsider, 'GET', `${base}/deployments/${first.id}`)).status, 404);
      assert.equal(
        (await call(owner, 'GET', `${outsiderBase}/deployments/${first.id}`)).status,
        404,
      );
      const list = await call(outsider, 'GET', `${outsiderBase}/deployments`);
      assert.equal(list.body.items.length, 0);
    });
  });

  describe('connector agent (mTLS gateway, Go agent)', () => {
    let connector, token, connIntegration;
    const credentials = () => ({
      integrations: [
        {
          id: connIntegration.id,
          provider: 'splunk',
          secret: SPLUNK_TOKEN,
          allowInsecureHttp: true,
        },
      ],
    });

    it('creates a connector and a single-use enrollment token', async () => {
      const r = await call(owner, 'POST', `${base}/connectors`, { name: 'datacenter-1' });
      assert.equal(r.status, 201);
      connector = r.body;
      assert.equal(connector.health, 'PENDING');
      const t = await call(owner, 'POST', `${base}/connectors/${connector.id}/enrollment-tokens`, {
        ttlMinutes: 30,
      });
      assert.equal(t.status, 201);
      token = t.body.token;
      assert.match(token, /^sep_cet_[A-Za-z0-9_-]{43}$/);
      assert.equal(
        (await call(carol, 'POST', `${base}/connectors/${connector.id}/enrollment-tokens`, {}))
          .status,
        403,
      );
      const integration = await call(owner, 'POST', `${base}/integrations`, {
        name: 'Splunk via connector',
        provider: 'splunk',
        environment: 'PRODUCTION',
        executionMode: 'CONNECTOR',
        connectorId: connector.id,
        // Customer-internal address: not subject to the platform's SSRF policy.
        config: { baseUrl: SIEM_IN_STACK },
      });
      assert.equal(integration.status, 201);
      connIntegration = integration.body;
      const cred = await call(
        owner,
        'PUT',
        `${base}/integrations/${connIntegration.id}/credential`,
        { kind: 'splunk_token', secret: 'x' },
      );
      assert.equal(cred.status, 422, 'connector credentials stay with the customer');
    });

    it('refuses gateway requests without a valid client certificate', async () => {
      assert.equal((await gateway('GET', '/connector/v1/health')).status, 200);
      assert.equal(
        (
          await gateway('POST', '/connector/v1/heartbeat', {
            agentVersion: '1',
            os: 'linux',
            arch: 'amd64',
          })
        ).status,
        401,
      );
      assert.equal((await gateway('POST', '/connector/v1/jobs/lease', { max: 1 })).status, 401);
      // A self-signed client certificate is not chained to the connector CA.
      const dir = mkdtempSync(join(tmpdir(), 'sep-rogue-'));
      try {
        await run('sh', [
          '-c',
          `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout ${dir}/k.pem -out ${dir}/c.pem -days 1 -subj /CN=rogue 2>/dev/null`,
        ]);
        const rogue = await gateway(
          'POST',
          '/connector/v1/jobs/lease',
          { max: 1 },
          {
            key: readFileSync(`${dir}/k.pem`),
            cert: readFileSync(`${dir}/c.pem`),
          },
        );
        assert.equal(rogue.status, 401);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      const badToken = await gateway('POST', '/connector/v1/enroll', {
        token: `sep_cet_${'A'.repeat(43)}`,
        csr: '-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----',
        hostname: 'h',
        agentVersion: '1.0.0',
        os: 'linux',
        arch: 'amd64',
      });
      assert.equal(badToken.status, 401);
    });

    it('enrolls the Go agent over mTLS and reports health', async () => {
      const first = await runAgent({ volume: agentVolume, token, credentials: credentials() });
      assert.ok(first.ok, first.output);
      assert.ok(!first.output.includes(SPLUNK_TOKEN), 'agent logs never contain credentials');
      const view = await call(owner, 'GET', `${base}/connectors/${connector.id}`);
      assert.equal(view.body.instances.length, 1);
      assert.equal(view.body.instances[0].status, 'ACTIVE');
      assert.equal(view.body.health, 'ONLINE');
      assert.match(view.body.instances[0].certFingerprint, /^[0-9a-f]{64}$/);
      assert.deepEqual(
        view.body.instances[0].integrationHealth.map((h) => [h.integrationId, h.healthy]),
        [[connIntegration.id, true]],
      );
      const integration = await call(owner, 'GET', `${base}/integrations/${connIntegration.id}`);
      assert.equal(integration.body.health, 'HEALTHY');
      // The enrollment token is single use.
      const reuse = await runAgent({
        volume: `${agentVolume}-2`,
        token,
        credentials: credentials(),
      });
      assert.equal(reuse.ok, false);
      await run('docker', ['volume', 'rm', '-f', `${agentVolume}-2`]).catch(() => undefined);
    });

    it('deploys through the connector after approval; credentials never reach the platform', async () => {
      const r = await call(owner, 'POST', `${base}/deployments`, {
        integrationId: connIntegration.id,
        repositoryId: repo.id,
        ruleId: ruleIds[ids.conn],
      });
      assert.equal(r.body.status, 'PENDING_APPROVAL');
      await call(dave, 'POST', `${base}/deployments/${r.body.id}/approve`, {});
      const jobs = await call(owner, 'GET', `${base}/connectors/${connector.id}/jobs`);
      const job = jobs.body.items.find((j) => j.deploymentId === r.body.id);
      assert.equal(job.type, 'RULE_DEPLOY');
      assert.equal(job.status, 'QUEUED');
      const stored = await withDbContext(db, { tenantId }, (tx) =>
        tx.connectorJob.findFirst({ where: { tenantId, id: job.id } }),
      );
      assert.ok(!JSON.stringify(stored.payload).includes(SPLUNK_TOKEN));

      const cycle = await runAgent({ volume: agentVolume, credentials: credentials() });
      assert.ok(cycle.ok, cycle.output);
      const done = await waitFinal(r.body.id);
      assert.equal(done.status, 'SUCCEEDED', JSON.stringify(done));
      assert.equal(done.executionMode, 'CONNECTOR');
      assert.equal((await siemState()).savedSearches[`SEP-${ids.conn}`].search, `search ${SPL_V1}`);
      const logs = await call(owner, 'GET', `${base}/deployments/${r.body.id}/logs?limit=50`);
      const succeeded = logs.body.items.find((l) => l.event === 'deployment.succeeded');
      assert.equal(succeeded.data.via, 'connector');
      assert.equal(succeeded.data.verified, true);
    });

    it('rejects a revoked instance on its next request', async () => {
      const view = await call(owner, 'GET', `${base}/connectors/${connector.id}`);
      const instanceId = view.body.instances[0].id;
      assert.equal(
        (
          await call(
            carol,
            'POST',
            `${base}/connectors/${connector.id}/instances/${instanceId}/revoke`,
          )
        ).status,
        403,
      );
      const revoked = await call(
        owner,
        'POST',
        `${base}/connectors/${connector.id}/instances/${instanceId}/revoke`,
      );
      assert.equal(revoked.body.status, 'REVOKED');
      const after = await runAgent({ volume: agentVolume, credentials: credentials() });
      assert.equal(after.ok, false);
      assert.match(after.output, /403/);
    });
  });
});
