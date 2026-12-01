#!/usr/bin/env node
// Captures REAL response examples from a running local stack for frontend
// developers (docs/api/response-examples.json) and exports the OpenAPI
// document (docs/api/openapi.json). Many operations have no response schema in
// OpenAPI; these examples are the reference for response shapes.
//
//   set -a; source .env; set +a; node scripts/capture-api-examples.mjs
//
// Creates throw-away users/workspaces in the dev realm. One-time secrets in
// responses (API keys, tokens, webhook secrets) are replaced by placeholders;
// ids, times and names are kept as returned (they are random test data).
import { writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { API_URL } from '../tests/integration/helpers/env.mjs';
import { eventually, withCredentials, workspace } from '../tests/integration/helpers/git.mjs';
import { createUser } from '../tests/integration/helpers/keycloak.mjs';

const suffix = randomBytes(3).toString('hex');
const examples = {};
// Every platform token has a "sep_<kind>_" prefix (scanner-friendly).
const SECRET_PATTERNS = [
  [/\b(sep_[a-z]{2,5}_)[A-Za-z0-9_-]{4,}/g, '$1<shown-once>'],
  [/whsec_[A-Za-z0-9_-]+/g, 'whsec_<shown-once>'],
];

function scrub(value) {
  let text = JSON.stringify(value);
  for (const [re, placeholder] of SECRET_PATTERNS) text = text.replace(re, placeholder);
  return JSON.parse(text);
}

/** Keeps the first two items of long arrays so the file stays readable. */
function trim(value) {
  if (Array.isArray(value)) return value.slice(0, 2).map(trim);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trim(v)]));
  }
  return value;
}

async function actor(prefix) {
  const kc = await createUser(prefix);
  return { username: kc.username, token: kc.accessToken };
}

async function call(user, method, path, body, { record, template } = {}) {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: {
      ...(user ? { authorization: `Bearer ${await user.token()}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (record !== false) {
    const key = `${method} ${template ?? path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '{id}')}`;
    examples[key] ??= {
      status: res.status,
      ...(body !== undefined ? { request: scrub(body) } : {}),
      response: trim(scrub(json)),
    };
  }
  return { status: res.status, body: json };
}

const rule = (id) => `schema: sep.detection/v1
id: ${id}
name: LSASS memory access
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
  techniques: [T1003.001]
telemetry: [process_access]
data_sources: [Cortex XDR Agent]
false_positives: [EDR scanners]
references: [https://attack.mitre.org/techniques/T1003/001/]
`;

const splRule = `schema: sep.detection/v1
id: 7c9e2f41-1a2b-4c3d-8e4f-5a6b7c8d9e0f
name: Many failed logons
description: More than 20 failed logons for one user in 5 minutes
author: SOC
severity: medium
status: test
query:
  language: spl
  dialect: splunk:spl
  text: |
    index=windows EventCode=4625 | stats count by user | where count > 20
platforms: [splunk]
mitre:
  techniques: [T1110]
`;

async function main() {
  const spec = await (await fetch(`${API_URL}/api/docs/openapi.json`)).json();
  writeFileSync('docs/api/openapi.json', `${JSON.stringify(spec, null, 2)}\n`);

  const [owner, member] = await Promise.all([actor('exowner'), actor('exmember')]);
  await call(member, 'GET', '/users/me', undefined, { record: false });

  // ---- identity & tenancy
  await call(owner, 'GET', '/users/me');
  await call(owner, 'GET', '/users/me/sessions');
  const ws = await call(
    owner,
    'POST',
    '/organizations',
    { slug: `ex-${suffix}`, name: 'Example SOC' },
    { template: '/organizations' },
  );
  const t = ws.body.tenant.id;
  const o = ws.body.organization.id;
  const T = `/tenants/${t}`;
  const O = `${T}/organizations/${o}`;
  await call(owner, 'GET', '/tenants');
  await call(owner, 'GET', T, undefined, { template: '/tenants/{tenantId}' });
  await call(owner, 'PATCH', T, { name: 'Example SOC Team' }, { template: '/tenants/{tenantId}' });
  await call(owner, 'GET', `${T}/organizations`, undefined, {
    template: '/tenants/{tenantId}/organizations',
  });
  await call(owner, 'GET', O, undefined, {
    template: '/tenants/{tenantId}/organizations/{organizationId}',
  });
  await call(
    owner,
    'POST',
    `${T}/members`,
    { username: member.username },
    { template: '/tenants/{tenantId}/members' },
  );
  await call(owner, 'GET', `${T}/members`, undefined, { template: '/tenants/{tenantId}/members' });
  const team = await call(
    owner,
    'POST',
    `${O}/teams`,
    { slug: 'detection', name: 'Detection engineering' },
    { template: '/tenants/{tenantId}/organizations/{organizationId}/teams' },
  );
  await call(owner, 'GET', `${O}/teams`, undefined, {
    template: '/tenants/{tenantId}/organizations/{organizationId}/teams',
  });
  if (team.body?.id) {
    const me = (await call(member, 'GET', '/users/me', undefined, { record: false })).body;
    await call(
      owner,
      'POST',
      `${O}/teams/${team.body.id}/members`,
      { username: me.username },
      { template: '/tenants/{tenantId}/organizations/{organizationId}/teams/{teamId}/members' },
    );
    await call(owner, 'GET', `${O}/teams/${team.body.id}/members`, undefined, {
      template: '/tenants/{tenantId}/organizations/{organizationId}/teams/{teamId}/members',
    });
  }
  await call(owner, 'GET', '/roles');
  await call(owner, 'GET', `${T}/role-assignments`, undefined, {
    template: '/tenants/{tenantId}/role-assignments',
  });
  await call(owner, 'GET', `${T}/audit-logs`, undefined, {
    template: '/tenants/{tenantId}/audit-logs',
  });

  // ---- commercial & enterprise identity
  await call(owner, 'GET', '/plans');
  await call(owner, 'GET', `${T}/subscription`, undefined, {
    template: '/tenants/{tenantId}/subscription',
  });
  await call(owner, 'GET', `${T}/usage`, undefined, { template: '/tenants/{tenantId}/usage' });
  await call(owner, 'GET', `${T}/security-policy`, undefined, {
    template: '/tenants/{tenantId}/security-policy',
  });
  await call(owner, 'GET', `${T}/sso-connection`, undefined, {
    template: '/tenants/{tenantId}/sso-connection (none configured → 404)',
  });
  await call(owner, 'GET', `${T}/scim-tokens`, undefined, {
    template: '/tenants/{tenantId}/scim-tokens',
  });
  const sa = await call(
    owner,
    'POST',
    `${T}/service-accounts`,
    { name: 'ci-pipeline', description: 'CI deploys' },
    { template: '/tenants/{tenantId}/service-accounts' },
  );
  await call(owner, 'GET', `${T}/service-accounts`, undefined, {
    template: '/tenants/{tenantId}/service-accounts',
  });
  if (sa.body?.id) {
    await call(
      owner,
      'POST',
      `${T}/service-accounts/${sa.body.id}/api-keys`,
      { name: 'ci', expiresInDays: 90 },
      { template: '/tenants/{tenantId}/service-accounts/{serviceAccountId}/api-keys' },
    );
    await call(owner, 'GET', `${T}/service-accounts/${sa.body.id}/api-keys`, undefined, {
      template: '/tenants/{tenantId}/service-accounts/{serviceAccountId}/api-keys',
    });
  }

  // ---- git credentials & repositories
  const token = await call(owner, 'POST', '/users/me/git-tokens', {
    name: 'laptop',
    scopes: ['git:read', 'git:write'],
  });
  await call(owner, 'GET', '/users/me/git-tokens');
  await call(owner, 'GET', '/users/me/ssh-keys');
  const repo = await call(
    owner,
    'POST',
    `${O}/repositories`,
    { name: 'detections', description: 'Production detections' },
    { template: '/tenants/{tenantId}/organizations/{organizationId}/repositories' },
  );
  await call(owner, 'GET', `${O}/repositories`, undefined, {
    template: '/tenants/{tenantId}/organizations/{organizationId}/repositories',
  });
  const R = `${T}/repositories/${repo.body.id}`;
  const RT = '/tenants/{tenantId}/repositories/{repositoryId}';
  await call(owner, 'GET', R, undefined, { template: RT });
  await call(owner, 'GET', `/repositories/by-path/ex-${suffix}/detections`, undefined, {
    template: '/repositories/by-path/{owner}/{name}',
  });

  // push one rule so indexing, rules, commits and PRs have data
  const git = workspace();
  const url = withCredentials(repo.body.cloneUrls.https, owner.username, token.body.token);
  await git.git(['clone', url, 'repo']);
  const dir = git.path('repo');
  git.write(dir, 'rules/windows/lsass.yml', rule('3f0c2a10-5d4b-4e8f-9a61-0c1d2e3f4a5b'));
  git.write(dir, 'rules/splunk/failed_logons.yml', splRule);
  await git.git(['add', '-A'], { cwd: dir });
  await git.git(['commit', '-m', 'Add LSASS detection'], { cwd: dir });
  const pushed = await git.git(['push', 'origin', 'HEAD:main'], { cwd: dir });
  if (!pushed.ok) throw new Error(`push failed: ${pushed.stderr}`);
  await eventually(
    async () => {
      const r = await call(owner, 'GET', `${R}/rules`, undefined, { record: false });
      return r.body?.items?.length >= 2 ? r : null;
    },
    { timeoutMs: 60_000, message: 'indexing' },
  );
  await call(owner, 'GET', `${R}/rules/index-status`, undefined, {
    template: `${RT}/rules/index-status`,
  });
  const rules = await call(owner, 'GET', `${R}/rules`, undefined, { template: `${RT}/rules` });
  const ruleId = rules.body.items.find((r) => r.name === 'LSASS memory access').id;
  const splRuleId = rules.body.items.find((r) => r.name === 'Many failed logons').id;
  await call(owner, 'GET', `${R}/rules/${ruleId}`, undefined, { template: `${RT}/rules/{ruleId}` });
  await call(owner, 'GET', `${R}/rules/${ruleId}/versions`, undefined, {
    template: `${RT}/rules/{ruleId}/versions`,
  });
  await call(owner, 'GET', `${R}/rules/validation`, undefined, {
    template: `${RT}/rules/validation`,
  });
  await call(
    owner,
    'POST',
    `${R}/rules/validate`,
    { content: rule('5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d') },
    { template: `${RT}/rules/validate` },
  );
  await call(owner, 'GET', `${T}/rules/search?q=lsass`, undefined, {
    template: '/tenants/{tenantId}/rules/search?q=lsass',
  });
  await call(owner, 'GET', `${T}/rules/coverage`, undefined, {
    template: '/tenants/{tenantId}/rules/coverage',
  });
  await call(owner, 'GET', '/mitre/tactics');
  await call(owner, 'GET', '/search/repositories?q=rules', undefined, {
    template: '/search/repositories?q={query}',
  });
  await call(owner, 'GET', '/users/search?q=owner', undefined, {
    template: '/users/search?q={query}',
  });
  await call(owner, 'GET', `/users/by-username/${owner.username}`, undefined, {
    template: '/users/by-username/{username}',
  });
  await call(owner, 'GET', `/users/by-username/${owner.username}/contributions`, undefined, {
    template: '/users/by-username/{username}/contributions',
  });
  await call(
    null,
    'GET',
    `/auth/sso?workspace=${encodeURIComponent('no-such-workspace')}`,
    undefined,
    {
      template: '/auth/sso?workspace={slug} (rejected: no SSO configured)',
    },
  );
  await call(owner, 'GET', '/mitre/techniques?tactic=credential-access');

  await call(owner, 'GET', `${R}/branches`, undefined, { template: `${RT}/branches` });
  await call(
    owner,
    'POST',
    `${R}/branches`,
    { name: 'feature/tuning', from: 'main' },
    { template: `${RT}/branches` },
  );
  const commits = await call(owner, 'GET', `${R}/commits`, undefined, {
    template: `${RT}/commits`,
  });
  const head = commits.body?.items?.[0]?.sha;
  if (head) {
    await call(owner, 'GET', `${R}/commits/${head}`, undefined, {
      template: `${RT}/commits/{sha}`,
    });
  }
  await call(owner, 'GET', `${R}/files`, undefined, { template: `${RT}/files` });
  await call(
    owner,
    'POST',
    `${R}/contents`,
    {
      branch: 'main',
      newBranch: 'web-upload',
      message: 'Add notes via upload',
      files: [{ path: 'docs/notes.md', content: Buffer.from('# Notes\n').toString('base64') }],
    },
    { template: `${RT}/contents` },
  );
  await call(owner, 'GET', `${R}/tree`, undefined, { template: `${RT}/tree` });
  await call(owner, 'GET', `${R}/tree?path=rules/windows`, undefined, {
    template: `${RT}/tree?path={path}`,
  });
  await call(owner, 'GET', `${R}/blob?path=rules/windows/lsass.yml`, undefined, {
    template: `${RT}/blob?path={path}`,
  });
  await call(owner, 'GET', `${R}/branch-protections`, undefined, {
    template: `${RT}/branch-protections`,
  });
  await git.git(['checkout', '-b', 'feature/tuning-2'], { cwd: dir });
  git.write(
    dir,
    'rules/windows/lsass.yml',
    rule('3f0c2a10-5d4b-4e8f-9a61-0c1d2e3f4a5b').replace('severity: high', 'severity: critical'),
  );
  await git.git(['commit', '-am', 'Raise severity'], { cwd: dir });
  await git.git(['push', 'origin', 'HEAD:feature/tuning-2'], { cwd: dir });
  const pr = await call(
    owner,
    'POST',
    `${R}/pulls`,
    {
      title: 'Raise LSASS severity',
      head: 'feature/tuning-2',
      base: 'main',
      body: 'Seen in the wild.',
    },
    { template: `${RT}/pulls` },
  );
  await call(owner, 'GET', `${R}/pulls`, undefined, { template: `${RT}/pulls` });
  if (pr.body?.number) {
    const P = `${R}/pulls/${pr.body.number}`;
    await call(owner, 'GET', P, undefined, { template: `${RT}/pulls/{number}` });
    await call(owner, 'GET', `${P}/files`, undefined, { template: `${RT}/pulls/{number}/files` });
    await call(owner, 'GET', `${P}/diff`, undefined, { template: `${RT}/pulls/{number}/diff` });
    await call(owner, 'GET', `${P}/reviews`, undefined, {
      template: `${RT}/pulls/{number}/reviews`,
    });
  }
  const issue = await call(
    owner,
    'POST',
    `${R}/issues`,
    { title: 'False positives from EDR scanner', body: 'Tune exclusions.' },
    { template: `${RT}/issues` },
  );
  await call(owner, 'GET', `${R}/issues`, undefined, { template: `${RT}/issues` });
  if (issue.body?.number) {
    await call(
      owner,
      'POST',
      `${R}/issues/${issue.body.number}/comments`,
      { body: 'Working on it.' },
      { template: `${RT}/issues/{number}/comments` },
    );
    await call(owner, 'GET', `${R}/issues/${issue.body.number}/comments`, undefined, {
      template: `${RT}/issues/{number}/comments`,
    });
  }
  await call(
    owner,
    'POST',
    `${R}/labels`,
    { name: 'tuning', color: '#0e8a16' },
    { template: `${RT}/labels` },
  );
  await call(owner, 'GET', `${R}/labels`, undefined, { template: `${RT}/labels` });
  await call(owner, 'GET', `${R}/milestones`, undefined, { template: `${RT}/milestones` });
  await call(owner, 'GET', `${R}/tags`, undefined, { template: `${RT}/tags` });
  await call(owner, 'GET', `${R}/releases`, undefined, { template: `${RT}/releases` });
  await call(owner, 'GET', `${R}/wiki/pages`, undefined, {
    template: `${RT}/wiki/pages (no wiki yet → 404)`,
  });
  await call(owner, 'PUT', `${R}/star`, undefined, { template: `${RT}/star` });
  await call(owner, 'GET', `${R}/star`, undefined, { template: `${RT}/star` });
  await call(owner, 'GET', `${R}/stargazers`, undefined, { template: `${RT}/stargazers` });
  await call(owner, 'GET', `${R}/subscription`, undefined, { template: `${RT}/subscription` });
  await call(owner, 'GET', '/users/me/notifications');

  // ---- conversion
  await call(owner, 'GET', '/conversions/dialects');
  const conv = await call(
    owner,
    'POST',
    `${O}/conversions`,
    {
      sourceDialect: 'splunk:spl',
      targetDialect: 'cortex-xsiam:xql',
      query: 'index=windows EventCode=4625 | stats count by user',
      mode: 'strict',
    },
    { template: '/tenants/{tenantId}/organizations/{organizationId}/conversions' },
  );
  if (conv.body?.id) {
    await eventually(
      async () => {
        const c = await call(owner, 'GET', `${O}/conversions/${conv.body.id}`, undefined, {
          record: false,
        });
        return ['QUEUED', 'RUNNING'].includes(c.body?.status) ? null : c;
      },
      { timeoutMs: 60_000, message: 'conversion' },
    );
    await call(owner, 'GET', `${O}/conversions/${conv.body.id}`, undefined, {
      template:
        '/tenants/{tenantId}/organizations/{organizationId}/conversions/{conversionId} (failed: unmapped field)',
    });
  }
  const ok = await call(
    owner,
    'POST',
    `${O}/conversions`,
    {
      sourceDialect: 'microsoft-sentinel:kql',
      targetDialect: 'splunk:spl',
      query:
        'DeviceProcessEvents\n| where FileName =~ "powershell.exe" and ProcessCommandLine contains "-enc"',
    },
    {
      template:
        '/tenants/{tenantId}/organizations/{organizationId}/conversions (kql → spl, default strict)',
    },
  );
  if (ok.body?.id) {
    const done = await eventually(
      async () => {
        const c = await call(owner, 'GET', `${O}/conversions/${ok.body.id}`, undefined, {
          record: false,
        });
        return ['QUEUED', 'RUNNING'].includes(c.body?.status) ? null : c;
      },
      { timeoutMs: 60_000, message: 'conversion' },
    );
    examples[
      'GET /tenants/{tenantId}/organizations/{organizationId}/conversions/{conversionId} (succeeded)'
    ] = {
      status: done.status,
      response: trim(scrub(done.body)),
    };
  }
  await call(owner, 'GET', `${O}/conversions`, undefined, {
    template: '/tenants/{tenantId}/organizations/{organizationId}/conversions',
  });
  await call(
    owner,
    'POST',
    `${O}/conversions/validate-query`,
    { dialect: 'splunk:spl', query: 'index=windows | stats count' },
    { template: '/tenants/{tenantId}/organizations/{organizationId}/conversions/validate-query' },
  );
  await call(owner, 'GET', `${O}/field-mappings`, undefined, {
    template: '/tenants/{tenantId}/organizations/{organizationId}/field-mappings',
  });

  // ---- integrations, deployments, connectors, webhooks
  await call(owner, 'GET', '/integrations/providers');
  const integ = await call(
    owner,
    'POST',
    `${O}/integrations`,
    {
      name: 'Splunk production',
      provider: 'splunk',
      environment: 'PRODUCTION',
      executionMode: 'DIRECT',
      config: { baseUrl: 'http://fake-siem:8088', app: 'search' },
    },
    { template: '/tenants/{tenantId}/organizations/{organizationId}/integrations' },
  );
  await call(owner, 'GET', `${O}/integrations`, undefined, {
    template: '/tenants/{tenantId}/organizations/{organizationId}/integrations',
  });
  if (integ.body?.id) {
    const I = `${O}/integrations/${integ.body.id}`;
    const IT = '/tenants/{tenantId}/organizations/{organizationId}/integrations/{integrationId}';
    await call(
      owner,
      'PUT',
      `${I}/credential`,
      { kind: 'splunk_token', secret: 'example-token-not-real' },
      { template: `${IT}/credential` },
    );
    await call(owner, 'GET', I, undefined, { template: IT });
    await call(owner, 'POST', `${I}/health-check`, undefined, { template: `${IT}/health-check` });
    await call(owner, 'GET', `${I}/events`, undefined, { template: `${IT}/events` });
    await call(
      owner,
      'PUT',
      `${O}/deployment-policy`,
      { productionApprovals: 1, nonProductionApprovals: 0 },
      { template: '/tenants/{tenantId}/organizations/{organizationId}/deployment-policy' },
    );
    await call(owner, 'GET', `${O}/deployment-policy`, undefined, {
      template: '/tenants/{tenantId}/organizations/{organizationId}/deployment-policy',
    });
    const dep = await call(
      owner,
      'POST',
      `${O}/deployments`,
      { integrationId: integ.body.id, repositoryId: repo.body.id, ruleId: splRuleId },
      { template: '/tenants/{tenantId}/organizations/{organizationId}/deployments' },
    );
    await call(
      owner,
      'POST',
      `${O}/deployments`,
      { integrationId: integ.body.id, repositoryId: repo.body.id, ruleId },
      {
        template:
          '/tenants/{tenantId}/organizations/{organizationId}/deployments (XQL rule to Splunk → 422)',
      },
    );
    await call(owner, 'GET', `${O}/deployments`, undefined, {
      template: '/tenants/{tenantId}/organizations/{organizationId}/deployments',
    });
    if (dep.body?.id) {
      const D = `${O}/deployments/${dep.body.id}`;
      const DT = '/tenants/{tenantId}/organizations/{organizationId}/deployments/{deploymentId}';
      await call(owner, 'GET', D, undefined, { template: DT });
      await call(
        owner,
        'POST',
        `${D}/approve`,
        { comment: 'self-approval attempt' },
        { template: `${DT}/approve (author — rejected)` },
      );
      await call(owner, 'GET', `${D}/logs`, undefined, { template: `${DT}/logs` });
    }
  }
  const conn = await call(
    owner,
    'POST',
    `${O}/connectors`,
    { name: 'dc1-agent', description: 'Data centre 1' },
    { template: '/tenants/{tenantId}/organizations/{organizationId}/connectors' },
  );
  await call(owner, 'GET', `${O}/connectors`, undefined, {
    template: '/tenants/{tenantId}/organizations/{organizationId}/connectors',
  });
  if (conn.body?.id) {
    const C = `${O}/connectors/${conn.body.id}`;
    const CT = '/tenants/{tenantId}/organizations/{organizationId}/connectors/{connectorId}';
    await call(owner, 'POST', `${C}/enrollment-tokens`, undefined, {
      template: `${CT}/enrollment-tokens`,
    });
    await call(owner, 'GET', C, undefined, { template: CT });
    await call(owner, 'GET', `${C}/jobs`, undefined, { template: `${CT}/jobs` });
  }
  const hook = await call(
    owner,
    'POST',
    `${O}/webhooks`,
    {
      url: 'http://fake-siem:8088/webhooks/example',
      events: ['deployment.succeeded', 'conversion.completed'],
    },
    { template: '/tenants/{tenantId}/organizations/{organizationId}/webhooks' },
  );
  await call(owner, 'GET', `${O}/webhooks`, undefined, {
    template: '/tenants/{tenantId}/organizations/{organizationId}/webhooks',
  });
  if (hook.body?.id) {
    const W = `${O}/webhooks/${hook.body.id}`;
    const WT = '/tenants/{tenantId}/organizations/{organizationId}/webhooks/{webhookId}';
    await call(owner, 'POST', `${W}/ping`, undefined, { template: `${WT}/ping` });
    await call(owner, 'GET', `${W}/deliveries`, undefined, { template: `${WT}/deliveries` });
  }

  // ---- error envelopes
  await call(null, 'GET', '/users/me', undefined, { template: '/users/me (no token → 401)' });
  await call(member, 'GET', `${T}/audit-logs`, undefined, {
    template: '/tenants/{tenantId}/audit-logs (member without permission → 403)',
  });
  await call(owner, 'GET', `${T}/repositories/00000000-0000-4000-8000-000000000000`, undefined, {
    template: `${RT} (unknown id → 404)`,
  });
  await call(
    owner,
    'POST',
    `${O}/repositories`,
    { name: '../bad name' },
    { template: '/tenants/{tenantId}/organizations/{organizationId}/repositories (invalid → 400)' },
  );

  const sorted = Object.fromEntries(
    Object.entries(examples).sort(([a], [b]) => a.localeCompare(b)),
  );
  writeFileSync(
    'docs/api/response-examples.json',
    `${JSON.stringify({ capturedAt: new Date().toISOString(), note: 'Real responses from the local stack (arrays trimmed to 2 items, one-time secrets replaced). Keys: "<METHOD> <path template>".', examples: sorted }, null, 2)}\n`,
  );
  process.stdout.write(`captured ${Object.keys(sorted).length} examples\n`);
  const failures = Object.entries(sorted).filter(
    ([k, v]) => v.status >= 400 && !/→|rejected/.test(k),
  );
  if (failures.length)
    process.stdout.write(
      `unexpected errors:\n${failures.map(([k, v]) => `  ${v.status} ${k} ${JSON.stringify(v.response).slice(0, 160)}`).join('\n')}\n`,
    );
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(1);
});
