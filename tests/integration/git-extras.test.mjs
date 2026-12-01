// Phase 2b acceptance tests: labels, milestones, tags, releases, wiki, stars,
// watching, notifications, Forgejo token scope rotation, repository transfer
// and organization rename.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { before, describe, it } from 'node:test';
import { API_URL, COMPOSE, POSTGRES_SUPERUSER, UUID_RE } from './helpers/env.mjs';
import { eventually, withCredentials, workspace } from './helpers/git.mjs';
import { createUser } from './helpers/keycloak.mjs';

const exec = promisify(execFile);
const suffix = randomBytes(3).toString('hex');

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
  const personal = me.body.memberships.find((m) => m.tenant.kind === 'INDIVIDUAL').tenant;
  const orgs = await call(user, 'GET', `/tenants/${personal.id}/organizations`);
  return {
    ...user,
    id: me.body.id,
    username: me.body.username,
    personal,
    personalOrg: orgs.body.items[0],
  };
}

async function sql(database, query) {
  const { stdout } = await exec(COMPOSE[0], [
    ...COMPOSE.slice(1),
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    POSTGRES_SUPERUSER,
    '-d',
    database,
    '-tAc',
    query,
  ]);
  return stdout.trim();
}

const forgejoLogin = (userId) => `u-${userId.replace(/-/g, '')}`;

describe('Phase 2b — collaboration extras, transfer and rename', () => {
  const ws = workspace();
  let owner, bob, carol;
  let w1, w2, repo, base, issueNumber;

  before(async () => {
    [owner, bob, carol] = await Promise.all([actor('xowner'), actor('xbob'), actor('xcarol')]);
    const a = await call(owner, 'POST', '/organizations', { slug: `xw1-${suffix}`, name: 'W1' });
    const b = await call(owner, 'POST', '/organizations', { slug: `xw2-${suffix}`, name: 'W2' });
    w1 = { tenantId: a.body.tenant.id, organizationId: a.body.organization.id };
    w2 = { tenantId: b.body.tenant.id, organizationId: b.body.organization.id };
    assert.equal(
      (await call(owner, 'POST', `/tenants/${w1.tenantId}/members`, { username: bob.username }))
        .status,
      201,
    );
    const created = await call(
      owner,
      'POST',
      `/tenants/${w1.tenantId}/organizations/${w1.organizationId}/repositories`,
      { name: 'rules' },
    );
    assert.equal(created.status, 201);
    repo = created.body;
    base = `/tenants/${w1.tenantId}/repositories/${repo.id}`;
  });

  describe('labels and milestones', () => {
    let label;
    it('writers manage labels; readers cannot', async () => {
      const res = await call(owner, 'POST', `${base}/labels`, {
        name: 'false-positive',
        color: 'd73a4a',
        description: 'FP report',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      label = res.body;
      assert.equal(label.color, '#d73a4a');
      assert.equal(
        (await call(bob, 'POST', `${base}/labels`, { name: 'x', color: '#000000' })).status,
        403,
      );
      assert.ok((await call(bob, 'GET', `${base}/labels`)).body.some((l) => l.id === label.id));
      assert.equal(
        (
          await call(owner, 'PATCH', `${base}/labels/${label.id}`, {
            description: 'False positive',
          })
        ).body.description,
        'False positive',
      );
    });

    it('labels and milestones are applied to issues', async () => {
      const issue = await call(bob, 'POST', `${base}/issues`, {
        title: 'Noisy rule',
        body: 'Too many alerts',
      });
      assert.equal(issue.status, 201);
      issueNumber = issue.body.number;
      const labels = await call(owner, 'PUT', `${base}/issues/${issueNumber}/labels`, {
        labelIds: [label.id],
      });
      assert.deepEqual(
        labels.body.map((l) => l.name),
        ['false-positive'],
      );
      assert.equal(
        (await call(bob, 'PUT', `${base}/issues/${issueNumber}/labels`, { labelIds: [] })).status,
        403,
      );

      const milestone = await call(owner, 'POST', `${base}/milestones`, { title: 'Q1 tuning' });
      assert.equal(milestone.status, 201);
      assert.equal(
        (
          await call(owner, 'PUT', `${base}/issues/${issueNumber}/milestone`, {
            milestoneId: milestone.body.id,
          })
        ).status,
        204,
      );
      await eventually(
        async () => {
          const listed = await call(bob, 'GET', `${base}/milestones`);
          return listed.body.find((m) => m.id === milestone.body.id)?.openIssues === 1;
        },
        { message: 'milestone issue counter' },
      );
      assert.equal(
        (await call(owner, 'PATCH', `${base}/milestones/${milestone.body.id}`, { state: 'closed' }))
          .body.state,
        'closed',
      );
      assert.equal(
        (await call(owner, 'DELETE', `${base}/milestones/${milestone.body.id}`)).status,
        204,
      );
    });
  });

  describe('tags and releases', () => {
    it('creates tags and releases; readers cannot', async () => {
      const tag = await call(owner, 'POST', `${base}/tags`, {
        name: 'v1.0.0',
        target: 'main',
        message: 'First stable ruleset',
      });
      assert.equal(tag.status, 201, JSON.stringify(tag.body));
      assert.match(tag.body.commitSha, /^[0-9a-f]{40}$/);
      assert.ok(
        (await call(bob, 'GET', `${base}/tags`)).body.items.some((t) => t.name === 'v1.0.0'),
      );
      assert.equal(
        (await call(bob, 'POST', `${base}/tags`, { name: 'v9', target: 'main' })).status,
        403,
      );

      const release = await call(owner, 'POST', `${base}/releases`, {
        tag: 'v1.0.0',
        name: 'Ruleset 1.0',
        body: 'Initial release',
      });
      assert.equal(release.status, 201, JSON.stringify(release.body));
      assert.equal(release.body.author.id, owner.id);
      const updated = await call(owner, 'PATCH', `${base}/releases/${release.body.id}`, {
        prerelease: true,
      });
      assert.equal(updated.body.prerelease, true);
      assert.equal(
        (await call(bob, 'GET', `${base}/releases/${release.body.id}`)).body.tag,
        'v1.0.0',
      );
      assert.equal((await call(bob, 'DELETE', `${base}/releases/${release.body.id}`)).status, 403);
      assert.equal(
        (await call(owner, 'DELETE', `${base}/releases/${release.body.id}`)).status,
        204,
      );
      assert.equal((await call(owner, 'DELETE', `${base}/tags?name=v1.0.0`)).status, 204);
      const audit = await call(owner, 'GET', `/tenants/${w1.tenantId}/audit-logs?limit=50`);
      for (const action of ['tag.created', 'release.created', 'release.deleted', 'tag.deleted']) {
        assert.ok(
          audit.body.items.some((e) => e.action === action),
          action,
        );
      }
    });
  });

  describe('wiki', () => {
    it('writers edit pages; readers read them', async () => {
      const page = await call(owner, 'POST', `${base}/wiki/pages`, {
        title: 'Triage Guide',
        content: '# Triage\nCheck parent process.',
      });
      assert.equal(page.status, 201, JSON.stringify(page.body));
      assert.equal(page.body.content, '# Triage\nCheck parent process.');
      const slug = page.body.page;
      assert.ok((await call(bob, 'GET', `${base}/wiki/pages`)).body.some((p) => p.page === slug));
      assert.equal(
        (await call(bob, 'GET', `${base}/wiki/page?page=${encodeURIComponent(slug)}`)).body.title,
        'Triage Guide',
      );
      assert.equal(
        (
          await call(bob, 'PUT', `${base}/wiki/page?page=${encodeURIComponent(slug)}`, {
            content: 'pwned',
          })
        ).status,
        403,
      );
      const edited = await call(
        owner,
        'PUT',
        `${base}/wiki/page?page=${encodeURIComponent(slug)}`,
        { content: '# Triage v2' },
      );
      assert.equal(edited.body.content, '# Triage v2');
      assert.equal(edited.body.page, slug, 'editing content keeps the page name');
      assert.equal(
        (await call(owner, 'DELETE', `${base}/wiki/page?page=${encodeURIComponent(slug)}`)).status,
        204,
      );
      assert.equal((await call(carol, 'GET', `${base}/wiki/pages`)).status, 404);
    });
  });

  describe('stars, watching and notifications', () => {
    it('readers can star and watch', async () => {
      assert.deepEqual((await call(bob, 'PUT', `${base}/star`)).body, { starred: true });
      assert.deepEqual((await call(bob, 'GET', `${base}/star`)).body, { starred: true });
      assert.ok(
        (await call(owner, 'GET', `${base}/stargazers`)).body.items.some((u) => u.id === bob.id),
      );
      assert.deepEqual((await call(bob, 'DELETE', `${base}/star`)).body, { starred: false });
      assert.deepEqual((await call(bob, 'PUT', `${base}/subscription`)).body, { watching: true });
      assert.ok(
        (await call(owner, 'GET', `${base}/watchers`)).body.items.some((u) => u.id === bob.id),
      );
      assert.equal((await call(carol, 'PUT', `${base}/star`)).status, 404);
    });

    it('participants are notified; repositories are mapped to platform ids', async () => {
      assert.equal(
        (
          await call(owner, 'POST', `${base}/issues/${issueNumber}/comments`, {
            body: 'Tuning now',
          })
        ).status,
        201,
      );
      const inbox = await eventually(
        async () => {
          const res = await call(bob, 'GET', '/users/me/notifications');
          return res.body.items.find((n) => n.repository?.id === repo.id) ? res.body : null;
        },
        { message: 'notification for bob' },
      );
      const note = inbox.items.find((n) => n.repository?.id === repo.id);
      assert.equal(note.unread, true);
      assert.equal(note.repository.tenantId, w1.tenantId);
      assert.ok(!JSON.stringify(inbox).includes('forgejo:3000'), 'internal URLs must not leak');
      assert.equal((await call(bob, 'PATCH', `/users/me/notifications/${note.id}`)).status, 204);
      const after = await call(bob, 'GET', '/users/me/notifications');
      assert.ok(!after.body.items.some((n) => n.id === note.id));
      assert.equal((await call(bob, 'POST', '/users/me/notifications/mark-all-read')).status, 204);
    });
  });

  describe('Forgejo token scope rotation', () => {
    it('rotates outdated tokens on next use and revokes the old ones', async () => {
      await sql(
        'sep',
        `UPDATE git_user_accounts SET token_scopes_version = 1 WHERE user_id = '${owner.id}'`,
      );
      const tokenCount = () =>
        sql(
          'forgejo',
          `SELECT count(*) FROM access_token t JOIN "user" u ON u.id = t.uid WHERE u.lower_name = '${forgejoLogin(owner.id)}'`,
        );
      assert.equal((await call(owner, 'PUT', `${base}/star`)).status, 200);
      assert.equal(
        await sql(
          'sep',
          `SELECT token_scopes_version FROM git_user_accounts WHERE user_id = '${owner.id}'`,
        ),
        '2',
      );
      assert.equal(await tokenCount(), '1');
    });
  });

  describe('repository transfer', () => {
    let pub, carolFork;

    before(async () => {
      const p = await call(
        owner,
        'POST',
        `/tenants/${w1.tenantId}/organizations/${w1.organizationId}/repositories`,
        {
          name: 'public-rules',
          visibility: 'PUBLIC',
        },
      );
      pub = p.body;
      const fork = await call(
        carol,
        'POST',
        `/tenants/${w1.tenantId}/repositories/${pub.id}/forks`,
        {
          tenantId: carol.personal.id,
          organizationId: carol.personalOrg.id,
        },
      );
      assert.equal(fork.status, 201);
      carolFork = fork.body;
      // bob gets a repository-scoped grant in W1 that must not follow the repo
      assert.equal(
        (
          await call(owner, 'POST', `/tenants/${w1.tenantId}/role-assignments`, {
            roleKey: 'repository.write',
            principalType: 'user',
            principalId: bob.id,
            scopeType: 'REPOSITORY',
            scopeId: pub.id,
          })
        ).status,
        201,
      );
    });

    it('requires repository.admin on the source and repository.create on the target', async () => {
      const path = `/tenants/${w1.tenantId}/repositories/${pub.id}/transfer`;
      assert.equal((await call(bob, 'POST', path, w2)).status, 403);
      assert.equal(
        (
          await call(owner, 'POST', path, {
            tenantId: carol.personal.id,
            organizationId: carol.personalOrg.id,
          })
        ).status,
        404,
      );
    });

    it('moves a repository to another workspace atomically, keeping id and fork links', async () => {
      const res = await call(
        owner,
        'POST',
        `/tenants/${w1.tenantId}/repositories/${pub.id}/transfer`,
        w2,
      );
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.id, pub.id);
      assert.equal(res.body.tenantId, w2.tenantId);
      assert.equal(res.body.fullName, `xw2-${suffix}/public-rules`);
      assert.equal(
        (await call(owner, 'GET', `/tenants/${w1.tenantId}/repositories/${pub.id}`)).status,
        404,
      );
      assert.equal(
        (await call(owner, 'GET', `/tenants/${w2.tenantId}/repositories/${pub.id}`)).status,
        200,
      );
      assert.equal(
        (await call(carol, 'GET', `/tenants/${carol.personal.id}/repositories/${carolFork.id}`))
          .body.forkedFromId,
        pub.id,
        'forks stay linked',
      );
      const assignments = await call(
        owner,
        'GET',
        `/tenants/${w1.tenantId}/role-assignments?limit=100`,
      );
      assert.ok(
        !assignments.body.items.some((a) => a.repositoryId === pub.id),
        'source grants removed',
      );
      const target = await call(owner, 'GET', `/tenants/${w2.tenantId}/audit-logs?limit=20`);
      assert.ok(
        target.body.items.some(
          (e) => e.action === 'repository.transferred_in' && e.targetId === pub.id,
        ),
      );
      const source = await call(owner, 'GET', `/tenants/${w1.tenantId}/audit-logs?limit=20`);
      assert.ok(
        source.body.items.some(
          (e) => e.action === 'repository.transferred_out' && e.targetId === pub.id,
        ),
      );
    });

    it('git follows the new location; the old path is gone', async () => {
      const token = (
        await call(owner, 'POST', '/users/me/git-tokens', {
          name: 'transfer',
          scopes: ['git:read', 'git:write'],
        })
      ).body;
      const moved = (await call(owner, 'GET', `/tenants/${w2.tenantId}/repositories/${pub.id}`))
        .body;
      assert.ok(
        (
          await ws.git([
            'ls-remote',
            withCredentials(moved.cloneUrls.https, owner.username, token.token),
          ])
        ).ok,
      );
      assert.equal(
        (
          await ws.git([
            'ls-remote',
            withCredentials(pub.cloneUrls.https, owner.username, token.token),
          ])
        ).ok,
        false,
      );
    });
  });

  describe('organization rename', () => {
    it('validates and authorizes renames', async () => {
      const path = `/tenants/${w2.tenantId}/organizations/${w2.organizationId}/rename`;
      assert.equal((await call(owner, 'POST', path, { slug: `xw1-${suffix}` })).status, 409);
      assert.equal((await call(owner, 'POST', path, { slug: 'admin' })).status, 400);
      assert.equal((await call(bob, 'POST', path, { slug: `zz-${suffix}` })).status, 404);
      assert.equal(
        (
          await call(
            owner,
            'POST',
            `/tenants/${owner.personal.id}/organizations/${owner.personalOrg.id}/rename`,
            { slug: `me-${suffix}` },
          )
        ).status,
        400,
      );
    });

    it('renames the URL namespace; git and Forgejo follow', async () => {
      const newSlug = `renamed-${suffix}`;
      const res = await call(
        owner,
        'POST',
        `/tenants/${w2.tenantId}/organizations/${w2.organizationId}/rename`,
        { slug: newSlug },
      );
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.slug, newSlug);
      const tenant = await call(owner, 'GET', `/tenants/${w2.tenantId}`);
      assert.equal(tenant.body.slug, newSlug, 'single-organization workspace slug follows');

      const repos = await call(
        owner,
        'GET',
        `/tenants/${w2.tenantId}/organizations/${w2.organizationId}/repositories`,
      );
      const moved = repos.body.items.find((r) => r.name === 'public-rules');
      assert.equal(moved.fullName, `${newSlug}/public-rules`);
      // HTTPS works immediately (gateway routes by the platform slug) …
      const lsRemote = await ws.git(['ls-remote', moved.cloneUrls.https]);
      assert.ok(lsRemote.ok, lsRemote.stderr);
      assert.equal(
        (await ws.git(['ls-remote', moved.cloneUrls.https.replace(newSlug, `xw2-${suffix}`)])).ok,
        false,
      );
      // … and the Forgejo organization is renamed by the worker (SSH path follows).
      await eventually(
        async () => {
          const r = await call(owner, 'GET', `/tenants/${w2.tenantId}/repositories/${moved.id}`);
          return r.body.cloneUrls.ssh.includes(`/${newSlug}/public-rules.git`);
        },
        { message: 'Forgejo organization rename' },
      );
      assert.equal(
        await sql(
          'forgejo',
          `SELECT count(*) FROM "user" WHERE lower_name = '${newSlug}' AND type = 1`,
        ),
        '1',
      );
      assert.match(res.body.id, UUID_RE);
    });
  });
});
