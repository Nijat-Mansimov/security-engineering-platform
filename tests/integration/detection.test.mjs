// Phase 3 acceptance tests: detection rule indexing from Git (push -> webhook
// -> worker), metadata/MITRE mapping, versions, validation, search isolation
// and ATT&CK coverage.
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { API_URL } from './helpers/env.mjs';
import { eventually, withCredentials, workspace } from './helpers/git.mjs';
import { createUser } from './helpers/keycloak.mjs';

const suffix = randomBytes(3).toString('hex');
const uid = () => crypto.randomUUID();

async function call(user, method, path, body) {
  const headers = body !== undefined ? { 'content-type': 'application/json' } : {};
  if (user) headers.authorization = `Bearer ${await user.token()}`;
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function actor(prefix) {
  const kc = await createUser(prefix);
  let cached;
  const user = { ...kc, token: async () => (cached ??= await kc.accessToken()) };
  const me = await call(user, 'GET', '/users/me');
  return { ...user, id: me.body.id, username: me.body.username };
}

const LSASS_ID = uid();
const PS_ID = uid();
const PUBLIC_ID = uid();

const sepRule = (id, name, technique = 'T1003.001') => `schema: sep.detection/v1
id: ${id}
name: ${name}
description: Handle requests to lsass.exe by unusual processes
author: SOC
severity: high
status: stable
query:
  language: xql
  dialect: cortex-xsiam:xql
  text: |
    dataset = xdr_data
    | filter event_type = ENUM.PROCESS and action_process_image_name = "lsass.exe"
platforms: [cortex-xsiam]
mitre:
  techniques: [${technique}]
telemetry: [process_access]
data_sources: [Cortex XDR Agent]
false_positives: [EDR scanners]
references: [https://attack.mitre.org/techniques/T1003/001/]
`;

const sigmaRule = (id, title) => `title: ${title}
id: ${id}
status: test
level: high
tags: [attack.execution, attack.t1059.001]
logsource:
  product: windows
  category: process_creation
detection:
  selection:
    CommandLine|contains: ' -enc '
  condition: selection
`;

describe('Phase 3 — detection management', () => {
  const ws = workspace();
  let owner, bob, carol, token;
  let tenantId, organizationId, repo, publicRepo, base;

  const push = async (dir, message, ref = 'main') => {
    assert.ok((await ws.git(['add', '-A'], { cwd: dir })).ok);
    assert.ok((await ws.git(['commit', '-m', message], { cwd: dir })).ok);
    const pushed = await ws.git(['push', 'origin', `HEAD:${ref}`], { cwd: dir });
    assert.ok(pushed.ok, pushed.stderr);
    return (await ws.git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
  };

  const waitIndexed = (user, b, commitSha) =>
    eventually(
      async () => {
        const s = await call(user, 'GET', `${b}/rules/index-status`);
        return s.body.commitSha === commitSha && ['INDEXED', 'PARTIAL'].includes(s.body.status)
          ? s.body
          : null;
      },
      { timeoutMs: 45_000, message: `index of ${commitSha}` },
    );

  before(async () => {
    [owner, bob, carol] = await Promise.all([actor('downer'), actor('dbob'), actor('dcarol')]);
    const created = await call(owner, 'POST', '/organizations', {
      slug: `det-${suffix}`,
      name: 'Detections',
    });
    tenantId = created.body.tenant.id;
    organizationId = created.body.organization.id;
    assert.equal(
      (await call(owner, 'POST', `/tenants/${tenantId}/members`, { username: bob.username }))
        .status,
      201,
    );
    repo = (
      await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/repositories`,
        { name: 'detections' },
      )
    ).body;
    publicRepo = (
      await call(
        owner,
        'POST',
        `/tenants/${tenantId}/organizations/${organizationId}/repositories`,
        { name: 'community', visibility: 'PUBLIC' },
      )
    ).body;
    base = `/tenants/${tenantId}/repositories/${repo.id}`;
    token = (
      await call(owner, 'POST', '/users/me/git-tokens', {
        name: 'det',
        scopes: ['git:read', 'git:write'],
      })
    ).body;
    assert.ok(
      (
        await ws.git([
          'clone',
          withCredentials(repo.cloneUrls.https, owner.username, token.token),
          'det',
        ])
      ).ok,
    );
    assert.ok(
      (
        await ws.git([
          'clone',
          withCredentials(publicRepo.cloneUrls.https, owner.username, token.token),
          'pub',
        ])
      ).ok,
    );
  });

  describe('indexing from Git', () => {
    let firstCommit;

    it('indexes rule files of the default branch after a push', async () => {
      const dir = ws.path('det');
      ws.write(dir, 'rules/windows/lsass.yml', sepRule(LSASS_ID, 'LSASS memory access'));
      ws.write(dir, 'rules/windows/encoded_ps.yml', sigmaRule(PS_ID, 'Encoded PowerShell'));
      ws.write(
        dir,
        'rules/broken.yml',
        sepRule(uid(), 'Broken').replace('severity: high', 'severity: extreme'),
      );
      ws.write(dir, 'rules/zz_dupe.yml', sepRule(LSASS_ID, 'Duplicate id'));
      ws.write(dir, 'docs/notes.yml', 'owner: soc\nreviewed: true\n');
      ws.write(dir, '.github/workflows/ci.yml', sepRule(uid(), 'ignored'));
      firstCommit = await push(dir, 'Add detections');
      const status = await waitIndexed(owner, base, firstCommit);
      assert.equal(status.report.rules, 2);
      assert.deepEqual(
        status.report.invalidFiles.map((f) => f.path),
        ['rules/broken.yml'],
      );
      assert.deepEqual(
        status.report.duplicates.map((d) => [d.uid, d.path, d.firstPath]),
        [[LSASS_ID, 'rules/zz_dupe.yml', 'rules/windows/lsass.yml']],
      );
    });

    it('lists rules with normalised metadata and ATT&CK mapping', async () => {
      const list = await call(bob, 'GET', `${base}/rules`);
      assert.equal(list.status, 200);
      const byUid = Object.fromEntries(list.body.items.map((r) => [r.ruleUid, r]));
      assert.deepEqual(Object.keys(byUid).sort(), [LSASS_ID, PS_ID].sort());
      assert.deepEqual(byUid[LSASS_ID].techniques, ['T1003.001']);
      assert.deepEqual(byUid[LSASS_ID].tactics, ['TA0006']);
      assert.equal(byUid[LSASS_ID].validationStatus, 'VALID');
      assert.equal(byUid[LSASS_ID].currentCommitSha, firstCommit);
      assert.equal(byUid[LSASS_ID].name, 'LSASS memory access');
      assert.equal(byUid[LSASS_ID].path, 'rules/windows/lsass.yml');
      assert.equal(byUid[PS_ID].format, 'SIGMA');
      assert.deepEqual(byUid[PS_ID].tactics, ['TA0002']);
      assert.equal(byUid[PS_ID].deploymentStatus, 'NOT_DEPLOYED');
    });

    it('filters by technique (incl. sub-techniques), language and severity', async () => {
      const ids = async (q) =>
        (await call(owner, 'GET', `${base}/rules?${q}`)).body.items.map((r) => r.ruleUid);
      assert.deepEqual(await ids('technique=T1003'), [LSASS_ID]);
      assert.deepEqual(await ids('language=sigma'), [PS_ID]);
      assert.equal((await ids('severity=HIGH,CRITICAL')).length, 2);
      assert.deepEqual(await ids('tactic=TA0002'), [PS_ID]);
      assert.equal((await call(owner, 'GET', `${base}/rules?technique=bad`)).status, 400);
    });

    it('returns rule details with the native query', async () => {
      const list = await call(owner, 'GET', `${base}/rules?technique=T1003`);
      const detail = await call(owner, 'GET', `${base}/rules/${list.body.items[0].id}`);
      assert.equal(detail.status, 200);
      assert.match(detail.body.queryText, /dataset = xdr_data/);
      assert.equal(detail.body.dialect, 'cortex-xsiam:xql');
      assert.deepEqual(detail.body.telemetry, ['process_access']);
      assert.equal(detail.body.repository.fullName, `det-${suffix}/detections`);
    });

    it('tracks changes and deletions as versions', async () => {
      const dir = ws.path('det');
      ws.write(dir, 'rules/windows/lsass.yml', sepRule(LSASS_ID, 'LSASS memory access (tuned)'));
      // sorts before the current owner, but must not take the id over
      ws.write(dir, 'rules/aa_dupe.yml', sepRule(LSASS_ID, 'Late duplicate'));
      await ws.git(['rm', '-q', 'rules/windows/encoded_ps.yml'], { cwd: dir });
      const second = await push(dir, 'Tune lsass, drop encoded ps');
      const status = await waitIndexed(owner, base, second);
      assert.ok(
        status.report.duplicates.some(
          (d) => d.path === 'rules/aa_dupe.yml' && d.firstPath === 'rules/windows/lsass.yml',
        ),
      );
      const list = await call(owner, 'GET', `${base}/rules`);
      assert.deepEqual(
        list.body.items.map((r) => r.ruleUid),
        [LSASS_ID],
      );
      assert.equal(list.body.items[0].name, 'LSASS memory access (tuned)');
      const versions = await call(owner, 'GET', `${base}/rules/${list.body.items[0].id}/versions`);
      assert.deepEqual(
        versions.body.map((v) => v.commitSha),
        [second, firstCommit],
      );
      assert.equal(versions.body[1].document.name, 'LSASS memory access');
    });
  });

  describe('search', () => {
    it('finds rules in readable repositories of the workspace', async () => {
      const res = await eventually(
        async () => {
          const r = await call(bob, 'GET', `/tenants/${tenantId}/rules/search?q=lsass`);
          return r.body.items?.length ? r : null;
        },
        { message: 'search document' },
      );
      assert.equal(res.body.items[0].ruleUid, LSASS_ID);
      assert.equal(res.body.items[0].repository.fullName, `det-${suffix}/detections`);
      assert.equal(res.body.items[0].queryText, undefined, 'query text is not returned by search');
      const deleted = await call(
        bob,
        'GET',
        `/tenants/${tenantId}/rules/search?q=${encodeURIComponent('Encoded PowerShell')}`,
      );
      assert.equal(deleted.body.items.length, 0, 'deleted rules leave the index');
    });

    it('supports ATT&CK filters', async () => {
      const res = await call(
        owner,
        'GET',
        `/tenants/${tenantId}/rules/search?technique=T1003&severity=HIGH`,
      );
      assert.deepEqual(
        res.body.items.map((i) => i.ruleUid),
        [LSASS_ID],
      );
    });

    it('outsiders cannot search a workspace and private rules never appear in public search', async () => {
      assert.equal(
        (await call(carol, 'GET', `/tenants/${tenantId}/rules/search?q=lsass`)).status,
        404,
      );
      const pub = await call(carol, 'GET', '/rules/search?q=lsass');
      assert.equal(pub.status, 200);
      assert.ok(!pub.body.items.some((i) => i.ruleUid === LSASS_ID));
    });

    it('public repositories are searchable by everyone until made private', async () => {
      const dir = ws.path('pub');
      ws.write(dir, 'sigma/public_rule.yml', sigmaRule(PUBLIC_ID, `Community rule ${suffix}`));
      const sha = await push(dir, 'Community rule');
      await waitIndexed(owner, `/tenants/${tenantId}/repositories/${publicRepo.id}`, sha);
      await eventually(
        async () => {
          const r = await call(carol, 'GET', `/rules/search?q=${suffix}`);
          return r.body.items.some((i) => i.ruleUid === PUBLIC_ID);
        },
        { message: 'public search hit' },
      );
      // carol can read the public rule but not change indexing
      assert.equal(
        (await call(carol, 'GET', `/tenants/${tenantId}/repositories/${publicRepo.id}/rules`))
          .status,
        200,
      );
      assert.equal(
        (
          await call(
            carol,
            'POST',
            `/tenants/${tenantId}/repositories/${publicRepo.id}/rules/reindex`,
          )
        ).status,
        403,
      );

      assert.equal(
        (
          await call(owner, 'PATCH', `/tenants/${tenantId}/repositories/${publicRepo.id}`, {
            visibility: 'PRIVATE',
          })
        ).status,
        200,
      );
      await eventually(
        async () => {
          const r = await call(carol, 'GET', `/rules/search?q=${suffix}`);
          return !r.body.items.some((i) => i.ruleUid === PUBLIC_ID);
        },
        { message: 'removal from public search' },
      );
      assert.equal(
        (await call(carol, 'GET', `/tenants/${tenantId}/repositories/${publicRepo.id}/rules`))
          .status,
        404,
      );
    });

    it('a repository filter cannot escape the readable set', async () => {
      const res = await call(carol, 'GET', `/rules/search?repositoryId=${repo.id}`);
      assert.equal(res.body.items.length, 0);
    });
  });

  describe('validation', () => {
    it('validates a single document statelessly', async () => {
      const ok = await call(bob, 'POST', `${base}/rules/validate`, {
        content: sigmaRule(uid(), 'x'),
      });
      assert.equal(ok.body.validationStatus, 'VALID');
      const yaml = await call(bob, 'POST', `${base}/rules/validate`, { content: 'title: [broken' });
      assert.equal(yaml.body.validationStatus, 'INVALID');
      const tag = await call(bob, 'POST', `${base}/rules/validate`, {
        content: 'title: !!js/function "x"\n',
      });
      assert.equal(tag.body.issues[0].code, 'yaml.unsupported_tag');
      const warn = await call(bob, 'POST', `${base}/rules/validate`, {
        content: sepRule(uid(), 'w', 'T9999'),
      });
      assert.equal(warn.body.validationStatus, 'WARNING');
    });

    it('validates a branch (pull request review) without changing the index', async () => {
      const dir = ws.path('det');
      await ws.git(['checkout', '-q', '-b', 'feature/new-rules'], { cwd: dir });
      ws.write(
        dir,
        'rules/new_bad.yml',
        sepRule(uid(), 'Bad').replace('language: xql', 'language: cobol'),
      );
      ws.write(
        dir,
        'rules/zz_new_dupe.yml',
        sepRule(uid(), 'Dupe').replace(/^id: .*$/m, `id: ${LSASS_ID}`),
      );
      await push(dir, 'WIP rules', 'feature/new-rules');
      const res = await call(bob, 'GET', `${base}/rules/validation?ref=feature/new-rules`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const paths = Object.fromEntries(res.body.files.map((f) => [f.path, f]));
      assert.equal(paths['rules/new_bad.yml'].validationStatus, 'INVALID');
      assert.ok(paths['rules/zz_new_dupe.yml'].issues.some((i) => i.code === 'rule.duplicate_id'));
      assert.equal(
        paths['rules/windows/lsass.yml'].validationStatus,
        'VALID',
        'the indexed owner keeps its id',
      );
      assert.ok(res.body.summary.invalid >= 2);
      const list = await call(owner, 'GET', `${base}/rules`);
      assert.deepEqual(
        list.body.items.map((r) => r.ruleUid),
        [LSASS_ID],
        'non-default branches are not indexed',
      );
      assert.equal(
        (await call(bob, 'GET', `${base}/rules/validation?ref=does-not-exist`)).status,
        404,
      );
    });

    it('manual reindex requires repository.admin', async () => {
      assert.equal((await call(bob, 'POST', `${base}/rules/reindex`)).status, 403);
      assert.equal((await call(owner, 'POST', `${base}/rules/reindex`)).status, 202);
    });
  });

  describe('MITRE ATT&CK', () => {
    it('serves the catalogue', async () => {
      const tactics = await call(bob, 'GET', '/mitre/tactics');
      assert.equal(tactics.body.items.length, 15);
      assert.ok(tactics.body.version);
      const techniques = await call(bob, 'GET', '/mitre/techniques?q=lsass');
      assert.ok(techniques.body.items.some((t) => t.id === 'T1003.001' && t.parentId === 'T1003'));
    });

    it('computes coverage over readable rules', async () => {
      const coverage = await call(bob, 'GET', `/tenants/${tenantId}/rules/coverage`);
      assert.equal(coverage.status, 200);
      const credentialAccess = coverage.body.tactics.find((t) => t.id === 'TA0006');
      const t1003 = credentialAccess.techniques.find((t) => t.id === 'T1003');
      assert.ok(t1003.subTechniqueRules >= 1);
      assert.ok(credentialAccess.covered >= 1);
      assert.equal((await call(carol, 'GET', `/tenants/${tenantId}/rules/coverage`)).status, 404);
    });
  });
});
