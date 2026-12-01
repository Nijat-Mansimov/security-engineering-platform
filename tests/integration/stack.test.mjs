// Phase 0 acceptance tests against the running Docker Compose stack.
// Run with `make smoke` (scripts/smoke-test.sh sets the environment).
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const API_URL = process.env.API_URL ?? 'http://127.0.0.1:3000';
const CONVERTER_URL = process.env.CONVERTER_URL ?? 'http://127.0.0.1:8000';
const DIAGNOSTICS_TOKEN = process.env.DIAGNOSTICS_TOKEN ?? '';
const COMPOSE = (process.env.COMPOSE ?? 'docker compose').split(' ');
const POSTGRES_DB = process.env.POSTGRES_DB ?? 'sep';
const POSTGRES_SUPERUSER = process.env.POSTGRES_SUPERUSER ?? 'sep_admin';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function compose(args, { allowFailure = false } = {}) {
  try {
    return execFileSync(COMPOSE[0], [...COMPOSE.slice(1), ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    if (!allowFailure) throw error;
    return `${error.stdout ?? ''}${error.stderr ?? ''}`.trim();
  }
}

/** Runs SQL inside the postgres container over the local socket. */
function psql(sql, { user = POSTGRES_SUPERUSER, allowFailure = false } = {}) {
  return compose(
    [
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      user,
      '-d',
      POSTGRES_DB,
      '-tAX',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      sql,
    ],
    { allowFailure },
  );
}

async function getJson(url, init) {
  const res = await fetch(url, init);
  return { status: res.status, headers: res.headers, body: await res.json() };
}

describe('Core API', () => {
  it('liveness is ok', async () => {
    const { status, body } = await getJson(`${API_URL}/api/v1/health/live`);
    assert.equal(status, 200);
    assert.deepEqual(body, { status: 'ok' });
  });

  it('readiness reports PostgreSQL and Redis as ok', async () => {
    const { status, body } = await getJson(`${API_URL}/api/v1/health/ready`);
    assert.equal(status, 200);
    assert.equal(body.checks.database.status, 'ok');
    assert.equal(body.checks.redis.status, 'ok');
  });

  it('propagates the correlation id', async () => {
    const res = await fetch(`${API_URL}/api/v1/health/live`, {
      headers: { 'x-request-id': 'smoke-1' },
    });
    assert.equal(res.headers.get('x-request-id'), 'smoke-1');
  });

  it('returns the standard error envelope', async () => {
    const { status, body } = await getJson(`${API_URL}/api/v1/unknown-route`);
    assert.equal(status, 404);
    assert.equal(body.error.code, 'NOT_FOUND');
    assert.ok(body.error.requestId);
  });
});

describe('Query Converter', () => {
  it('liveness and readiness are ok', async () => {
    const live = await getJson(`${CONVERTER_URL}/api/v1/health/live`);
    assert.equal(live.status, 200);
    const ready = await getJson(`${CONVERTER_URL}/api/v1/health/ready`);
    assert.equal(ready.status, 200);
    assert.equal(ready.body.checks.engine.status, 'ok');
  });
});

describe('BullMQ round-trip (API -> Redis -> worker -> PostgreSQL)', () => {
  it('rejects the diagnostics endpoint without a token', async () => {
    const res = await fetch(`${API_URL}/api/v1/system/diagnostics/queue-ping`, { method: 'POST' });
    assert.ok([401, 404].includes(res.status), `unexpected status ${res.status}`);
  });

  it(
    'processes a system.ping job and persists the result',
    { skip: !DIAGNOSTICS_TOKEN && 'DIAGNOSTICS_TOKEN not set' },
    async () => {
      const correlationId = `smoke-${Date.now()}`;
      const { status, body } = await getJson(`${API_URL}/api/v1/system/diagnostics/queue-ping`, {
        method: 'POST',
        headers: { 'x-diagnostics-token': DIAGNOSTICS_TOKEN, 'x-request-id': correlationId },
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.status, 'completed');
      assert.match(body.systemCheckId, UUID_RE);

      const row = psql(
        `SELECT kind || '|' || status || '|' || correlation_id FROM system_checks WHERE id = '${body.systemCheckId}'`,
      );
      assert.equal(row, `queue.ping|succeeded|${correlationId}`);
    },
  );
});

describe('Database foundation', () => {
  it('has applied the initial Prisma migration', () => {
    const applied = psql(
      "SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261121000000_init' AND finished_at IS NOT NULL",
    );
    assert.equal(applied, '1');
  });

  it('runtime role cannot bypass RLS and is not privileged', () => {
    const flags = psql(
      "SELECT rolsuper || ',' || rolbypassrls || ',' || rolcreaterole || ',' || rolcreatedb FROM pg_roles WHERE rolname = 'sep_app'",
    );
    assert.equal(flags, 'false,false,false,false');
  });

  it('runtime role does not own application tables', () => {
    const owner = psql("SELECT tableowner FROM pg_tables WHERE tablename = 'system_checks'");
    assert.equal(owner, 'sep_migrator');
  });

  it('runtime role cannot read migration history', () => {
    const output = psql('SELECT count(*) FROM _prisma_migrations', {
      user: 'sep_app',
      allowFailure: true,
    });
    assert.match(output, /permission denied/);
  });

  it('runtime role cannot change the schema', () => {
    const output = psql('CREATE TABLE should_fail (id int)', {
      user: 'sep_app',
      allowFailure: true,
    });
    assert.match(output, /permission denied/);
  });
});

describe('Redis', () => {
  it('requires authentication', () => {
    const output = compose(['exec', '-T', '-e', 'REDISCLI_AUTH=', 'redis', 'redis-cli', 'ping'], {
      allowFailure: true,
    });
    assert.match(output, /NOAUTH/);
  });
});
