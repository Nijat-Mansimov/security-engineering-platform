// Phase 4 acceptance tests: query conversion through the Core API, worker and
// converter service (async jobs, idempotency, field mappings, rule
// conversion, query syntax validation of indexed rules, isolation).
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { API_URL, CONVERTER_URL } from './helpers/env.mjs';
import { eventually, withCredentials, workspace } from './helpers/git.mjs';
import { createUser } from './helpers/keycloak.mjs';

const suffix = randomBytes(3).toString('hex');

async function call(user, method, path, body, headers = {}) {
  const h = { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
  if (user) h.authorization = `Bearer ${await user.token()}`;
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: h,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

async function actor(prefix) {
  const kc = await createUser(prefix);
  let cached;
  const user = { ...kc, token: async () => (cached ??= await kc.accessToken()) };
  const me = await call(user, 'GET', '/users/me');
  return { ...user, id: me.body.id, username: me.body.username };
}

const KQL =
  'DeviceProcessEvents\n| where FileName =~ "powershell.exe" and ProcessCommandLine contains "-enc"';
const SPL = 'tag=process tag=report process_name="powershell.exe" process="*-enc*"';

const kqlRule = (id, text) => `schema: sep.detection/v1
id: ${id}
name: Rule ${id.slice(0, 8)}
description: Test rule
severity: medium
query:
  language: kql
  text: |
${text
  .split('\n')
  .map((l) => `    ${l}`)
  .join('\n')}
`;

describe('Phase 4 — query converter', () => {
  const ws = workspace();
  let owner, bob, carol, outsider;
  let tenantId, organizationId, base, otherBase;

  const waitDone = (user, b, id) =>
    eventually(
      async () => {
        const r = await call(user, 'GET', `${b}/conversions/${id}`);
        return ['SUCCEEDED', 'SUCCEEDED_WITH_WARNINGS', 'FAILED'].includes(r.body?.status)
          ? r.body
          : null;
      },
      { timeoutMs: 30_000, message: `conversion ${id}` },
    );

  before(async () => {
    [owner, bob, carol, outsider] = await Promise.all([
      actor('cowner'),
      actor('cbob'),
      actor('ccarol'),
      actor('cout'),
    ]);
    const created = await call(owner, 'POST', '/organizations', {
      slug: `conv-${suffix}`,
      name: 'Conversions',
    });
    tenantId = created.body.tenant.id;
    organizationId = created.body.organization.id;
    base = `/tenants/${tenantId}/organizations/${organizationId}`;
    // bob: plain workspace member (tenant.member: no conversion permissions)
    assert.equal(
      (await call(owner, 'POST', `/tenants/${tenantId}/members`, { username: bob.username }))
        .status,
      201,
    );
    // carol: organization member (may convert, may not manage field mappings)
    assert.equal(
      (await call(owner, 'POST', `/tenants/${tenantId}/members`, { username: carol.username }))
        .status,
      201,
    );
    assert.equal(
      (
        await call(owner, 'POST', `/tenants/${tenantId}/role-assignments`, {
          roleKey: 'organization.member',
          principalType: 'user',
          principalId: carol.id,
          scopeType: 'ORGANIZATION',
          scopeId: organizationId,
        })
      ).status,
      201,
    );
    const other = await call(outsider, 'POST', '/organizations', {
      slug: `convx-${suffix}`,
      name: 'Other',
    });
    otherBase = `/tenants/${other.body.tenant.id}/organizations/${other.body.organization.id}`;
  });

  describe('catalogue and synchronous validation', () => {
    it('lists the supported dialects and modes', async () => {
      const r = await call(owner, 'GET', '/conversions/dialects');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.dialects.map((d) => d.id).sort(), [
        'cortex-xsiam:xql',
        'microsoft-sentinel:kql',
        'splunk:spl',
      ]);
      assert.deepEqual(r.body.modes, ['strict', 'assisted', 'best_effort']);
      assert.equal((await call(null, 'GET', '/conversions/dialects')).status, 401);
    });

    it('validates a query and reports the position of an error', async () => {
      const ok = await call(owner, 'POST', `${base}/conversions/validate-query`, {
        dialect: 'microsoft-sentinel:kql',
        query: KQL,
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.valid, true);
      const bad = await call(owner, 'POST', `${base}/conversions/validate-query`, {
        dialect: 'splunk:spl',
        query: 'tag=process | transaction host',
      });
      assert.equal(bad.body.valid, false);
      assert.equal(bad.body.diagnostics[0].code, 'unsupported.spl.command');
      assert.deepEqual(bad.body.diagnostics[0].span, { start: 14, end: 25 });
      const unknown = await call(owner, 'POST', `${base}/conversions/validate-query`, {
        dialect: 'ibm-qradar:aql',
        query: 'SELECT 1',
      });
      assert.equal(unknown.status, 422);
    });
  });

  describe('asynchronous conversions', () => {
    let first;

    it('queues a conversion and the worker stores the converter result', async () => {
      const r = await call(
        carol,
        'POST',
        `${base}/conversions`,
        { sourceDialect: 'microsoft-sentinel:kql', targetDialect: 'splunk:spl', query: KQL },
        { 'idempotency-key': `key-${suffix}` },
      );
      assert.equal(r.status, 202);
      assert.equal(r.body.status, 'QUEUED');
      assert.equal(r.body.mode, 'strict');
      first = await waitDone(carol, base, r.body.id);
      assert.equal(first.status, 'SUCCEEDED');
      assert.equal(first.result.query, SPL);
      assert.equal(first.result.method, 'deterministic');
      assert.equal(first.result.reviewRequired, false);
      assert.equal(first.result.validation.targetSyntaxValid, true);
      assert.equal(first.result.validation.roundTripEquivalent, true);
      assert.ok(first.result.fieldMappings.some((m) => m.targetField === 'process_name'));
      assert.ok(first.completedAt);
    });

    it('replays a retried request with the same idempotency key', async () => {
      const again = await call(
        carol,
        'POST',
        `${base}/conversions`,
        { sourceDialect: 'microsoft-sentinel:kql', targetDialect: 'splunk:spl', query: KQL },
        { 'idempotency-key': `key-${suffix}` },
      );
      assert.equal(again.status, 202);
      assert.equal(again.body.id, first.id);
      assert.equal(again.headers.get('idempotent-replayed'), 'true');
      const reused = await call(
        carol,
        'POST',
        `${base}/conversions`,
        { sourceDialect: 'microsoft-sentinel:kql', targetDialect: 'cortex-xsiam:xql', query: KQL },
        { 'idempotency-key': `key-${suffix}` },
      );
      assert.equal(reused.status, 409);
      assert.equal(reused.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
      const malformed = await call(
        carol,
        'POST',
        `${base}/conversions`,
        { sourceDialect: 'microsoft-sentinel:kql', targetDialect: 'splunk:spl', query: KQL },
        { 'idempotency-key': 'bad key with spaces' },
      );
      assert.equal(malformed.status, 400);
    });

    it('reports unsupported operations as a failed conversion instead of guessing', async () => {
      const r = await call(owner, 'POST', `${base}/conversions`, {
        sourceDialect: 'microsoft-sentinel:kql',
        targetDialect: 'cortex-xsiam:xql',
        query: 'DeviceProcessEvents | join (DeviceNetworkEvents) on DeviceId',
        mode: 'best_effort',
      });
      const done = await waitDone(owner, base, r.body.id);
      assert.equal(done.status, 'FAILED');
      assert.equal(done.result.query, null);
      assert.equal(done.result.unsupported[0].code, 'unsupported.kql.operator');
      assert.equal(done.errorCode, 'unsupported.kql.operator');
    });

    it('flags lossy approximations in best-effort mode and requires review', async () => {
      const r = await call(owner, 'POST', `${base}/conversions`, {
        sourceDialect: 'microsoft-sentinel:kql',
        targetDialect: 'splunk:spl',
        query: 'DeviceProcessEvents | where ProcessCommandLine has "mimikatz"',
        mode: 'best_effort',
      });
      const done = await waitDone(owner, base, r.body.id);
      assert.equal(done.status, 'SUCCEEDED_WITH_WARNINGS');
      assert.equal(done.result.reviewRequired, true);
      assert.ok(done.result.semanticDifferences.some((d) => d.severity === 'lossy'));
    });

    it('lists the conversion history newest first, filterable by status', async () => {
      const all = await call(owner, 'GET', `${base}/conversions?limit=10`);
      assert.equal(all.status, 200);
      assert.ok(all.body.items.length >= 3);
      const failed = await call(owner, 'GET', `${base}/conversions?status=FAILED`);
      assert.ok(failed.body.items.every((c) => c.status === 'FAILED'));
    });

    it('validates requests', async () => {
      for (const body of [
        { targetDialect: 'splunk:spl' },
        { sourceDialect: 'splunk:spl', targetDialect: 'splunk:spl', query: 'x=1' },
        { sourceDialect: 'Bad Dialect', targetDialect: 'splunk:spl', query: 'x=1' },
        {
          sourceDialect: 'splunk:spl',
          targetDialect: 'microsoft-sentinel:kql',
          query: 'x',
          mode: 'yolo',
        },
        {
          sourceDialect: 'splunk:spl',
          targetDialect: 'microsoft-sentinel:kql',
          query: 'x',
          extra: 1,
        },
      ]) {
        assert.equal(
          (await call(owner, 'POST', `${base}/conversions`, body)).status,
          400,
          JSON.stringify(body),
        );
      }
    });
  });

  describe('field mappings', () => {
    let set;

    it('lets organization admins manage field mapping sets', async () => {
      const r = await call(owner, 'POST', `${base}/field-mappings`, {
        name: 'Sysmon in Splunk',
        fields: [
          {
            dialect: 'splunk:spl',
            source: 'edr.process',
            canonical: 'process.name',
            native: 'Image',
          },
        ],
        sources: [
          {
            dialect: 'splunk:spl',
            source: 'edr.process',
            predicates: [{ field: 'index', value: 'sysmon' }],
          },
        ],
      });
      assert.equal(r.status, 201);
      set = r.body;
      assert.equal(set.version, 1);
      const dup = await call(owner, 'POST', `${base}/field-mappings`, {
        name: 'Sysmon in Splunk',
        fields: [],
        sources: [],
      });
      assert.equal(dup.status, 409);
      const update = await call(owner, 'PUT', `${base}/field-mappings/${set.id}`, {
        name: set.name,
        fields: set.fields,
        sources: set.sources,
        version: 99,
      });
      assert.equal(update.status, 409);
    });

    it('applies the mapping set to conversions', async () => {
      const r = await call(carol, 'POST', `${base}/conversions`, {
        sourceDialect: 'microsoft-sentinel:kql',
        targetDialect: 'splunk:spl',
        query: 'DeviceProcessEvents | where FileName =~ "a.exe"',
        fieldMappingSetId: set.id,
      });
      const done = await waitDone(carol, base, r.body.id);
      assert.equal(done.status, 'SUCCEEDED');
      assert.equal(done.result.query, 'index=sysmon Image="a.exe"');
    });

    it('enforces RBAC on field mappings', async () => {
      const body = { name: 'Nope', fields: [], sources: [] };
      assert.equal((await call(carol, 'POST', `${base}/field-mappings`, body)).status, 403);
      assert.equal((await call(carol, 'GET', `${base}/field-mappings`)).status, 200);
      assert.equal((await call(bob, 'GET', `${base}/field-mappings`)).status, 403);
      assert.equal((await call(outsider, 'GET', `${base}/field-mappings/${set.id}`)).status, 404);
      assert.equal((await call(owner, 'DELETE', `${base}/field-mappings/${set.id}`)).status, 204);
    });
  });

  describe('authorization and isolation', () => {
    it('requires conversion permissions in the organization', async () => {
      const body = {
        sourceDialect: 'splunk:spl',
        targetDialect: 'microsoft-sentinel:kql',
        query: 'x=1',
      };
      assert.equal((await call(bob, 'POST', `${base}/conversions`, body)).status, 403);
      assert.equal((await call(bob, 'GET', `${base}/conversions`)).status, 403);
      assert.equal((await call(outsider, 'POST', `${base}/conversions`, body)).status, 404);
      assert.equal((await call(outsider, 'GET', `${base}/conversions`)).status, 404);
    });

    it('never shows a conversion to another workspace', async () => {
      const mine = (await call(owner, 'GET', `${base}/conversions?limit=1`)).body.items[0];
      assert.equal((await call(outsider, 'GET', `${base}/conversions/${mine.id}`)).status, 404);
      assert.equal(
        (await call(outsider, 'GET', `${otherBase}/conversions/${mine.id}`)).status,
        404,
      );
      const theirs = await call(outsider, 'GET', `${otherBase}/conversions`);
      assert.equal(theirs.status, 200);
      assert.equal(theirs.body.items.length, 0);
    });

    it('audits conversion requests without the query text', async () => {
      const page = await call(owner, 'GET', `/tenants/${tenantId}/audit-logs?limit=100`);
      const events = page.body.items.filter((e) => e.action === 'conversion.requested');
      assert.ok(events.length >= 3);
      assert.ok(!JSON.stringify(events).includes('powershell'));
      assert.ok(page.body.items.some((e) => e.action === 'field_mapping.created'));
    });

    it('the converter rejects unsigned requests', async () => {
      const res = await fetch(`${CONVERTER_URL}/api/v1/convert`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: 'splunk:spl',
          target: 'microsoft-sentinel:kql',
          query: 'x=1',
        }),
      });
      assert.equal(res.status, 401);
      const info = await fetch(`${CONVERTER_URL}/api/v1/info`);
      assert.equal(info.status, 401);
    });
  });

  describe('stored rules', () => {
    let repo, rulesBase, goodId, badId, unsupportedId;

    before(async () => {
      repo = (await call(owner, 'POST', `${base}/repositories`, { name: 'kql-rules' })).body;
      rulesBase = `/tenants/${tenantId}/repositories/${repo.id}`;
      const token = (
        await call(owner, 'POST', '/users/me/git-tokens', {
          name: 'conv',
          scopes: ['git:read', 'git:write'],
        })
      ).body;
      assert.ok(
        (
          await ws.git([
            'clone',
            withCredentials(repo.cloneUrls.https, owner.username, token.token),
            'kql',
          ])
        ).ok,
      );
      const dir = ws.path('kql');
      goodId = crypto.randomUUID();
      badId = crypto.randomUUID();
      unsupportedId = crypto.randomUUID();
      ws.write(dir, 'rules/good.yml', kqlRule(goodId, KQL));
      ws.write(dir, 'rules/bad.yml', kqlRule(badId, 'DeviceProcessEvents | where ('));
      ws.write(
        dir,
        'rules/unsupported.yml',
        kqlRule(unsupportedId, 'DeviceProcessEvents | join (DeviceNetworkEvents) on DeviceId'),
      );
      assert.ok((await ws.git(['add', '-A'], { cwd: dir })).ok);
      assert.ok((await ws.git(['commit', '-m', 'KQL rules'], { cwd: dir })).ok);
      assert.ok((await ws.git(['push', 'origin', 'HEAD:main'], { cwd: dir })).ok);
      const head = (await ws.git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
      await eventually(
        async () => {
          const s = await call(owner, 'GET', `${rulesBase}/rules/index-status`);
          return s.body.commitSha === head && s.body.status !== 'INDEXING' ? s.body : null;
        },
        { timeoutMs: 45_000, message: 'index of KQL rules' },
      );
    });

    it('validates query syntax of indexed rules with the converter', async () => {
      const rules = (await call(owner, 'GET', `${rulesBase}/rules?limit=50`)).body.items;
      const byUid = Object.fromEntries(rules.map((r) => [r.ruleUid, r]));
      const good = (await call(owner, 'GET', `${rulesBase}/rules/${byUid[goodId].id}`)).body;
      assert.notEqual(good.validationStatus, 'INVALID');
      assert.ok(
        !good.validationIssues.some((i) =>
          [
            'query.syntax_invalid',
            'query.unsupported_construct',
            'query.syntax_unchecked',
          ].includes(i.code),
        ),
      );
      assert.equal(byUid[badId].validationStatus, 'INVALID');
      assert.equal(byUid[unsupportedId].validationStatus, 'WARNING');
      const bad = (await call(owner, 'GET', `${rulesBase}/rules/${byUid[badId].id}`)).body;
      assert.ok(bad.validationIssues.some((i) => i.code === 'query.syntax_invalid'));
      const unsupported = (
        await call(owner, 'GET', `${rulesBase}/rules/${byUid[unsupportedId].id}`)
      ).body;
      assert.ok(unsupported.validationIssues.some((i) => i.code === 'query.unsupported_construct'));
    });

    it('checks query syntax in the stateless rule validator', async () => {
      const r = await call(owner, 'POST', `${rulesBase}/rules/validate`, {
        content: kqlRule(crypto.randomUUID(), 'DeviceProcessEvents | where ('),
      });
      assert.equal(r.status, 200);
      assert.equal(r.body.validationStatus, 'INVALID');
      assert.ok(r.body.issues.some((i) => i.code === 'query.syntax_invalid'));
    });

    it('converts a stored rule and records its provenance', async () => {
      const rules = (await call(owner, 'GET', `${rulesBase}/rules?limit=50`)).body.items;
      const good = rules.find((r) => r.ruleUid === goodId);
      const r = await call(carol, 'POST', `${base}/conversions`, {
        targetDialect: 'cortex-xsiam:xql',
        rule: { repositoryId: repo.id, ruleId: good.id },
      });
      assert.equal(r.status, 202);
      assert.equal(r.body.sourceDialect, 'microsoft-sentinel:kql');
      assert.equal(r.body.source.type, 'rule');
      assert.equal(r.body.source.commitSha, good.currentCommitSha);
      const done = await waitDone(carol, base, r.body.id);
      assert.equal(done.status, 'SUCCEEDED');
      assert.match(done.result.query, /^config case_sensitive = false\n\| dataset = xdr_data/);
      // A user who cannot read the repository cannot convert its rules.
      const denied = await call(bob, 'POST', `${base}/conversions`, {
        targetDialect: 'cortex-xsiam:xql',
        rule: { repositoryId: repo.id, ruleId: good.id },
      });
      assert.equal(denied.status, 403);
    });
  });
});
