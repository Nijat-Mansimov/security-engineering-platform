import { TenantPolicyGuard } from '../src/common/auth/tenant-policy.guard';
import 'reflect-metadata';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { parseEnv } from '@sep/configuration';
import { hmacSha256Hex, deriveSecret } from '@sep/crypto';
import { QueueName, SystemJobName } from '@sep/shared-types';
import { AppModule } from '../src/app.module';
import { configureApp, createFastifyAdapter } from '../src/bootstrap';
import { apiConfigSchema, type ApiConfig } from '../src/config/api-config';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { REDIS_CLIENT } from '../src/infrastructure/redis/redis.module';
import { SystemQueueEvents } from '../src/modules/system-diagnostics/system-queue-events.provider';
import { AuthorizationService } from '../src/modules/authorization/authorization.service';
import {
  IDENTITY_PROVIDER_ADAPTER,
  InvalidTokenError,
} from '../src/modules/identity/identity-provider.adapter';
import { IdentityService, UserDeactivatedError } from '../src/modules/identity/identity.service';

/**
 * HTTP-level tests of the fully configured API with infrastructure replaced by
 * fakes. Runs without PostgreSQL/Redis; the real round-trip is covered by
 * tests/integration against Docker Compose.
 */

const TOKEN = 'test-diagnostics-token-0123456789abcdef';
const PRINCIPAL_ID = '6a1f0c3e-2b4d-4e5f-8a9b-0c1d2e3f4a5b';
const TENANT_ID = '11111111-2222-4333-8444-555555555555';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makeConfig(overrides: Record<string, string> = {}): ApiConfig {
  return parseEnv(apiConfigSchema, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://user:pw@127.0.0.1:1/db',
    REDIS_HOST: '127.0.0.1',
    DIAGNOSTICS_ENABLED: 'true',
    DIAGNOSTICS_TOKEN: TOKEN,
    OIDC_ISSUER: 'https://idp.example.test/realms/sep',
    OIDC_AUDIENCE: 'sep-api',
    RATE_LIMIT_MAX_REQUESTS: '1000',
    FORGEJO_URL: 'http://forgejo.test:3000',
    FORGEJO_ADMIN_PASSWORD: 'test-admin-password-0123',
    FORGEJO_WEBHOOK_SECRET: 'w'.repeat(40),
    CONVERTER_SERVICE_SECRET: 'c'.repeat(40),
    CREDENTIALS_KEKS: `k1:${'b'.repeat(64)}`,
    SECRETS_ENCRYPTION_KEY: 'a'.repeat(64),
    OPENSEARCH_URL: 'http://opensearch.test:9200',
    OPENSEARCH_USERNAME: 'sep_app',
    OPENSEARCH_PASSWORD: 'test-password',
    ...overrides,
  });
}

function makeFakes() {
  const waitUntilFinished = jest.fn().mockResolvedValue({
    systemCheckId: '3f1c7a4e-8a5b-4c2d-9e6f-1a2b3c4d5e6f',
    processedAt: '2026-11-21T00:00:00.000Z',
  });
  return {
    prisma: {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
      $disconnect: jest.fn(),
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: jest.fn().mockResolvedValue([]),
          repository: { findUnique: jest.fn().mockResolvedValue(null) },
        }),
      ),
    },
    redis: {
      ping: jest.fn().mockResolvedValue('PONG'),
      set: jest.fn().mockResolvedValue('OK'),
      status: 'end',
      rateLimitCount: 1,
      multi() {
        const count = () => this.rateLimitCount;
        const chain = {
          incr: () => chain,
          expire: () => chain,
          exec: async () => [
            [null, count()],
            [null, 1],
          ],
        };
        return chain;
      },
    },
    idp: {
      providerName: 'fake',
      verifyAccessToken: jest.fn(async (token: string) => {
        if (token === 'valid-token') {
          return {
            issuer: 'https://idp.example.test/realms/sep',
            subject: 'sub-1',
            email: null,
            emailVerified: false,
            displayName: null,
            preferredUsername: 'alice',
          };
        }
        if (token === 'idp-down') throw new Error('connect ECONNREFUSED');
        throw new InvalidTokenError('ERR_JWS_SIGNATURE_VERIFICATION_FAILED');
      }),
    },
    identity: {
      resolvePrincipal: jest.fn().mockResolvedValue({ userId: PRINCIPAL_ID, username: 'alice' }),
    },
    authorization: { resolve: jest.fn() },
    queue: { add: jest.fn().mockResolvedValue({ id: '7', waitUntilFinished }) },
    gitQueue: { add: jest.fn().mockResolvedValue({ id: '9' }) },
    events: { events: { waitUntilReady: jest.fn().mockResolvedValue(undefined) } },
    waitUntilFinished,
  };
}

type Fakes = ReturnType<typeof makeFakes>;

async function createApp(config: ApiConfig, fakes: Fakes): Promise<NestFastifyApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] })
    .overrideProvider(PrismaService)
    .useValue(fakes.prisma)
    .overrideProvider(REDIS_CLIENT)
    .useValue(fakes.redis)
    .overrideProvider(getQueueToken(QueueName.SYSTEM))
    .useValue(fakes.queue)
    .overrideProvider(getQueueToken(QueueName.GIT))
    .useValue(fakes.gitQueue)
    .overrideProvider(getQueueToken(QueueName.DETECTION))
    .useValue(fakes.gitQueue)
    // Every registered queue is faked: the suite must not need a Redis server.
    .overrideProvider(getQueueToken(QueueName.CONVERSION))
    .useValue(fakes.gitQueue)
    .overrideProvider(getQueueToken(QueueName.DEPLOYMENT))
    .useValue(fakes.gitQueue)
    .overrideProvider(getQueueToken(QueueName.CONNECTOR))
    .useValue(fakes.gitQueue)
    .overrideProvider(getQueueToken(QueueName.WEBHOOK))
    .useValue(fakes.gitQueue)
    .overrideProvider(SystemQueueEvents)
    .useValue(fakes.events)
    .overrideProvider(IDENTITY_PROVIDER_ADAPTER)
    .useValue(fakes.idp)
    .overrideProvider(IdentityService)
    .useValue(fakes.identity)
    .overrideProvider(AuthorizationService)
    .useValue(fakes.authorization)
    // Tenant policies (SSO/MFA/API quota) need real tables; unit-tested in tenant-policy.guard.spec.ts.
    .overrideProvider(TenantPolicyGuard)
    .useValue({ canActivate: () => true, invalidate: () => undefined, mfaSatisfied: () => true })
    .compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    createFastifyAdapter(config),
    {
      rawBody: true,
    },
  );
  await configureApp(app, config);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

describe('Core API (HTTP)', () => {
  let app: NestFastifyApplication;
  let fakes: Fakes;

  beforeEach(async () => {
    fakes = makeFakes();
    app = await createApp(makeConfig(), fakes);
  });

  afterEach(async () => {
    await app.close();
  });

  describe('health', () => {
    it('GET /api/v1/health/live returns ok with a generated request id', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok' });
      expect(res.headers['x-request-id']).toMatch(UUID_RE);
    });

    it('GET /api/v1/health/ready returns ok when dependencies are reachable', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.status).toBe('ok');
      expect(body.checks.database.status).toBe('ok');
      expect(body.checks.redis.status).toBe('ok');
    });

    it('GET /api/v1/health/ready returns 503 without leaking error details', async () => {
      fakes.prisma.$queryRaw.mockRejectedValueOnce(new Error('connect ECONNREFUSED secret-host'));
      const res = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json().checks.database.status).toBe('error');
      expect(res.body).not.toContain('secret-host');
    });
  });

  describe('cross-cutting HTTP behaviour', () => {
    it('echoes a well-formed client request id', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/health/live',
        headers: { 'x-request-id': 'client-abc.123' },
      });
      expect(res.headers['x-request-id']).toBe('client-abc.123');
    });

    it('replaces a malformed client request id', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/health/live',
        headers: { 'x-request-id': 'bad id\r\nwith injection' },
      });
      expect(res.headers['x-request-id']).toMatch(UUID_RE);
    });

    it('returns the standard error envelope for unknown routes', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error.code).toBe('NOT_FOUND');
      expect(body.error.requestId).toBe(res.headers['x-request-id']);
    });

    it('sets security headers', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBeDefined();
    });

    it('maps malformed JSON to a generic 400 without echoing input', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/system/diagnostics/queue-ping',
        headers: { 'content-type': 'application/json', 'x-diagnostics-token': TOKEN },
        payload: '{"<script>alert(1)</script>',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('BAD_REQUEST');
      expect(res.body).not.toContain('<script>');
    });
  });

  describe('POST /api/v1/system/diagnostics/queue-ping', () => {
    const url = '/api/v1/system/diagnostics/queue-ping';

    it('rejects requests without a token', async () => {
      const res = await app.inject({ method: 'POST', url });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('UNAUTHENTICATED');
      expect(fakes.queue.add).not.toHaveBeenCalled();
    });

    it('rejects requests with a wrong token', async () => {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { 'x-diagnostics-token': `${TOKEN}x` },
      });
      expect(res.statusCode).toBe(401);
      expect(fakes.queue.add).not.toHaveBeenCalled();
    });

    it('enqueues a system.ping job carrying the request correlation id', async () => {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { 'x-diagnostics-token': TOKEN, 'x-request-id': 'corr-1' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        jobId: '7',
        status: 'completed',
        systemCheckId: '3f1c7a4e-8a5b-4c2d-9e6f-1a2b3c4d5e6f',
      });
      expect(fakes.queue.add).toHaveBeenCalledWith(
        SystemJobName.PING,
        expect.objectContaining({ version: 1, correlationId: 'corr-1', tenantId: null }),
      );
    });

    it('returns 504 JOB_TIMEOUT when the worker does not finish in time', async () => {
      fakes.waitUntilFinished.mockRejectedValueOnce(
        new Error('Job wait system.ping timed out before finishing'),
      );
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { 'x-diagnostics-token': TOKEN },
      });
      expect(res.statusCode).toBe(504);
      expect(res.json().error.code).toBe('JOB_TIMEOUT');
    });
  });
});

describe('Core API with diagnostics disabled', () => {
  it('hides diagnostics routes', async () => {
    const fakes = makeFakes();
    const app = await createApp(
      makeConfig({ DIAGNOSTICS_ENABLED: 'false', DIAGNOSTICS_TOKEN: '' }),
      fakes,
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/system/diagnostics/queue-ping',
        headers: { 'x-diagnostics-token': TOKEN },
      });
      expect(res.statusCode).toBe(404);
      expect(fakes.queue.add).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

describe('API configuration', () => {
  it('requires a diagnostics token when diagnostics are enabled', () => {
    expect(() => makeConfig({ DIAGNOSTICS_TOKEN: '' })).toThrow(/DIAGNOSTICS_TOKEN/);
  });

  it('rejects short diagnostics tokens', () => {
    expect(() => makeConfig({ DIAGNOSTICS_TOKEN: 'short' })).toThrow(/at least 32/);
  });
});

describe('Authentication and authorization (HTTP)', () => {
  let app: NestFastifyApplication;
  let fakes: Fakes;
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  beforeEach(async () => {
    fakes = makeFakes();
    app = await createApp(makeConfig(), fakes);
  });

  afterEach(async () => {
    await app.close();
  });

  it('rejects protected routes without a token (401 + WWW-Authenticate)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/users/me' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(res.json().error.code).toBe('UNAUTHENTICATED');
    expect(fakes.idp.verifyAccessToken).not.toHaveBeenCalled();
  });

  it.each(['Basic abc', 'Bearer', 'Bearer a b', 'bearer valid-token'])(
    'rejects malformed Authorization header %p',
    async (header) => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/tenants',
        headers: { authorization: header },
      });
      expect(res.statusCode).toBe(401);
    },
  );

  it('rejects invalid tokens without leaking the reason', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants',
      headers: bearer('forged'),
    });
    expect(res.statusCode).toBe(401);
    expect(res.body).not.toContain('SIGNATURE');
  });

  it('returns 503 when the identity provider is unreachable', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants',
      headers: bearer('idp-down'),
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('IDENTITY_PROVIDER_UNAVAILABLE');
  });

  it('blocks deactivated users', async () => {
    fakes.identity.resolvePrincipal.mockRejectedValueOnce(new UserDeactivatedError());
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants',
      headers: bearer('valid-token'),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('USER_DEACTIVATED');
  });

  it('answers 404 (not 403) for tenants the user is not a member of', async () => {
    fakes.authorization.resolve.mockResolvedValueOnce({ outcome: 'not_found' });
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/tenants/${TENANT_ID}`,
      headers: bearer('valid-token'),
    });
    expect(res.statusCode).toBe(404);
    expect(fakes.authorization.resolve).toHaveBeenCalledWith(PRINCIPAL_ID, {
      tenantId: TENANT_ID,
      organizationId: null,
      teamId: null,
      repositoryId: null,
    });
  });

  it('answers 403 when the member lacks the permission', async () => {
    fakes.authorization.resolve.mockResolvedValueOnce({
      outcome: 'resolved',
      context: {
        tenantId: TENANT_ID,
        organizationId: null,
        teamId: null,
        permissions: new Set(['tenant.read']),
      },
    });
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/tenants/${TENANT_ID}`,
      headers: bearer('valid-token'),
      payload: { name: 'x' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
  });

  it('answers 404 for non-UUID resource ids without querying', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants/not-a-uuid',
      headers: bearer('valid-token'),
    });
    expect(res.statusCode).toBe(404);
    expect(fakes.authorization.resolve).not.toHaveBeenCalled();
  });

  it('rejects unknown body fields', async () => {
    fakes.authorization.resolve.mockResolvedValueOnce({
      outcome: 'resolved',
      context: {
        tenantId: TENANT_ID,
        organizationId: null,
        teamId: null,
        permissions: new Set(['tenant.settings.manage']),
      },
    });
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/tenants/${TENANT_ID}`,
      headers: bearer('valid-token'),
      payload: { name: 'ok', kind: 'ENTERPRISE' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('rate limits with 429 and Retry-After', async () => {
    fakes.redis.rateLimitCount = 1001;
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/tenants',
      headers: bearer('valid-token'),
    });
    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(fakes.idp.verifyAccessToken).not.toHaveBeenCalled();
  });

  it('never rate limits health probes', async () => {
    fakes.redis.rateLimitCount = 1001;
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(res.statusCode).toBe(200);
  });
});

describe('Git gateway (HTTP)', () => {
  let app: NestFastifyApplication;
  let fakes: Fakes;

  beforeEach(async () => {
    fakes = makeFakes();
    app = await createApp(makeConfig(), fakes);
  });

  afterEach(async () => {
    await app.close();
  });

  it.each([
    ['GET', '/git/acme/repo.git/HEAD'],
    ['GET', '/git/acme/repo.git/info/refs'],
    ['GET', '/git/acme/repo.git/info/refs?service=evil'],
    ['GET', '/git/acme/repo.git/git-upload-pack'],
    ['GET', '/git/acme/../../api/v1/admin/users'],
    ['GET', '/git/acme/repo.git/objects/info/packs'],
    ['GET', '/git/ACME/repo.git/info/refs?service=git-upload-pack'],
  ])('rejects non-smart-HTTP or malformed path %s %s with 404', async (method, url) => {
    const res = await app.inject({ method: method as 'GET', url });
    expect(res.statusCode).toBe(404);
  });

  it('challenges anonymous requests for unknown/private repositories with 401', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/git/acme/secret.git/info/refs?service=git-upload-pack',
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toContain('Basic');
  });

  it('rejects invalid tokens with 401 without touching repositories', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/git/acme/repo.git/info/refs?service=git-receive-pack',
      headers: { authorization: `Basic ${Buffer.from('alice:not-a-token').toString('base64')}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it('is rate limited', async () => {
    fakes.redis.rateLimitCount = 5000;
    const res = await app.inject({
      method: 'GET',
      url: '/git/acme/repo.git/info/refs?service=git-upload-pack',
    });
    expect(res.statusCode).toBe(429);
  });
});

describe('Forgejo webhook receiver (HTTP)', () => {
  const tenantId = '22222222-3333-4444-8555-666666666666';
  const url = `/api/v1/internal/git/webhooks/forgejo/${tenantId}`;
  const secret = deriveSecret('w'.repeat(40), `forgejo-webhook:tenant:${tenantId}`);
  const body = JSON.stringify({ ref: 'refs/heads/main', repository: { id: 1 } });
  let app: NestFastifyApplication;
  let fakes: Fakes;

  beforeEach(async () => {
    fakes = makeFakes();
    app = await createApp(makeConfig(), fakes);
  });

  afterEach(async () => {
    await app.close();
  });

  const send = (headers: Record<string, string>, payload = body) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      headers: { 'content-type': 'application/json', ...headers },
    });

  it('rejects missing or invalid signatures', async () => {
    expect((await send({ 'x-forgejo-event': 'push' })).statusCode).toBe(401);
    const forged = await send({
      'x-forgejo-event': 'push',
      'x-forgejo-delivery': '0b6c1e0e-7a52-4a43-9f43-2b7f2c9b1a10',
      'x-forgejo-signature': hmacSha256Hex('wrong-secret', body),
    });
    expect(forged.statusCode).toBe(401);
  });

  it('rejects a signature made for another tenant', async () => {
    const otherTenantSecret = deriveSecret(
      'w'.repeat(40),
      'forgejo-webhook:tenant:33333333-3333-4444-8555-666666666666',
    );
    const res = await send({
      'x-forgejo-event': 'push',
      'x-forgejo-delivery': '0b6c1e0e-7a52-4a43-9f43-2b7f2c9b1a10',
      'x-forgejo-signature': hmacSha256Hex(otherTenantSecret, body),
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects a body modified after signing', async () => {
    const res = await send(
      {
        'x-forgejo-event': 'push',
        'x-forgejo-delivery': '0b6c1e0e-7a52-4a43-9f43-2b7f2c9b1a10',
        'x-forgejo-signature': hmacSha256Hex(secret, body),
      },
      body.replace('main', 'evil'),
    );
    expect(res.statusCode).toBe(401);
  });

  it('ignores replayed deliveries', async () => {
    fakes.redis.set.mockResolvedValueOnce(null);
    const res = await send({
      'x-forgejo-event': 'push',
      'x-forgejo-delivery': '0b6c1e0e-7a52-4a43-9f43-2b7f2c9b1a10',
      'x-forgejo-signature': hmacSha256Hex(secret, body),
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'duplicate' });
  });

  it('accepts and ignores signed non-push events', async () => {
    const res = await send({
      'x-forgejo-event': 'issues',
      'x-forgejo-delivery': '1b6c1e0e-7a52-4a43-9f43-2b7f2c9b1a10',
      'x-forgejo-signature': hmacSha256Hex(secret, body),
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'ignored' });
  });
});
