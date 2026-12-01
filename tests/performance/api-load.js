// k6 load test of the Core API (Phase 7). Runs inside the Compose network:
//   make perf            (see Makefile; raises the per-IP rate limit for the run)
// Setup creates throw-away users in the dev realm, a workspace and a token
// per virtual user; scenarios mix authenticated reads and asynchronous writes.
import http from 'k6/http';
import { check, group } from 'k6';
import { Trend } from 'k6/metrics';

const API = __ENV.API_URL || 'http://api:3000/api/v1';
const KEYCLOAK = __ENV.KEYCLOAK_URL || 'http://keycloak:8080';
const ADMIN_PASSWORD = __ENV.KEYCLOAK_ADMIN_PASSWORD;
const USERS = Number(__ENV.USERS || 10);
const DURATION = __ENV.DURATION || '2m';

const readLatency = new Trend('sep_read_latency', true);
const writeLatency = new Trend('sep_write_latency', true);

export const options = {
  scenarios: {
    reads: {
      executor: 'constant-vus',
      vus: USERS,
      duration: DURATION,
      exec: 'reads',
    },
    writes: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.WRITE_RATE || 5),
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 5,
      exec: 'writes',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    sep_read_latency: ['p(95)<300', 'p(99)<800'],
    sep_write_latency: ['p(95)<500'],
  },
};

function form(params) {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

export function setup() {
  const admin = http
    .post(
      `${KEYCLOAK}/realms/master/protocol/openid-connect/token`,
      form({
        grant_type: 'password',
        client_id: 'admin-cli',
        username: 'admin',
        password: ADMIN_PASSWORD,
      }),
      { headers: { 'content-type': 'application/x-www-form-urlencoded' } },
    )
    .json('access_token');
  const users = [];
  const run = Date.now().toString(36);
  for (let i = 0; i < USERS; i += 1) {
    const username = `perf-${run}-${i}`;
    const password = `P${run}x${i}!long-enough`;
    http.post(
      `${KEYCLOAK}/admin/realms/sep/users`,
      JSON.stringify({
        username,
        email: `${username}@example.test`,
        emailVerified: true,
        firstName: 'Perf',
        lastName: 'User',
        enabled: true,
        credentials: [{ type: 'password', value: password, temporary: false }],
      }),
      { headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' } },
    );
    const token = http
      .post(
        `${KEYCLOAK}/realms/sep/protocol/openid-connect/token`,
        form({
          grant_type: 'password',
          client_id: 'sep-integration-tests',
          username,
          password,
          scope: 'openid',
        }),
        { headers: { 'content-type': 'application/x-www-form-urlencoded' } },
      )
      .json('access_token');
    const auth = {
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    };
    const created = http.post(
      `${API}/organizations`,
      JSON.stringify({ slug: `pw-${run}-${i}`, name: 'Perf' }),
      auth,
    );
    if (created.status !== 201)
      throw new Error(`workspace creation failed: ${created.status} ${created.body}`);
    const ws = created.json();
    users.push({ token, tenantId: ws.tenant.id, organizationId: ws.organization.id });
  }
  return { users };
}

function user(data) {
  return data.users[(__VU - 1) % data.users.length];
}

export function reads(data) {
  const u = user(data);
  const params = { headers: { authorization: `Bearer ${u.token}` } };
  group('reads', () => {
    for (const [name, path] of [
      ['me', '/users/me'],
      ['tenants', '/tenants'],
      ['tenant', `/tenants/${u.tenantId}`],
      ['usage', `/tenants/${u.tenantId}/usage`],
      [
        'conversions',
        `/tenants/${u.tenantId}/organizations/${u.organizationId}/conversions?limit=20`,
      ],
      ['rule-search', `/tenants/${u.tenantId}/rules/search?q=powershell&limit=10`],
    ]) {
      const res = http.get(`${API}${path}`, { ...params, tags: { name } });
      readLatency.add(res.timings.duration, { name });
      check(res, { [`${name} 200`]: (r) => r.status === 200 });
    }
  });
}

export function writes(data) {
  const u = data.users[Math.floor(Math.random() * data.users.length)];
  const res = http.post(
    `${API}/tenants/${u.tenantId}/organizations/${u.organizationId}/conversions`,
    JSON.stringify({
      sourceDialect: 'microsoft-sentinel:kql',
      targetDialect: 'splunk:spl',
      query: `DeviceProcessEvents | where FileName == "p${__ITER}.exe"`,
    }),
    {
      headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/json' },
      tags: { name: 'create-conversion' },
    },
  );
  writeLatency.add(res.timings.duration);
  check(res, { 'conversion 202': (r) => r.status === 202 });
}
