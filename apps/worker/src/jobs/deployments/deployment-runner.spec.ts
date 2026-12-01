import type { PrismaService } from '../../infrastructure/infrastructure.module';
import type { IntegrationRuntime, WebhookEmitter } from '../integrations/integration-runtime';
import { DeploymentRunner, operationOf, type ExecutionReport } from './deployment-runner';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ID = '55555555-5555-4555-8555-555555555555';

function setup(deployment: Record<string, unknown>) {
  const updates: Record<string, unknown>[] = [];
  const ruleUpdates: Record<string, unknown>[] = [];
  const logs: Record<string, unknown>[] = [];
  const audits: Record<string, unknown>[] = [];
  const tx = {
    $queryRaw: jest.fn(async () => []),
    deployment: {
      findFirst: jest.fn(async () => deployment),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return { ...deployment, ...data };
      }),
    },
    rule: {
      updateMany: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => (
          ruleUpdates.push(data),
          { count: 1 }
        ),
      ),
    },
    deploymentLog: {
      create: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => (logs.push(data), data),
      ),
    },
    auditLog: {
      createMany: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => (audits.push(data), { count: 1 }),
      ),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const emitted: Record<string, unknown>[] = [];
  const webhooks = {
    emit: jest.fn(async (e: Record<string, unknown>) => void emitted.push(e)),
  } as unknown as WebhookEmitter;
  const runner = new DeploymentRunner(prisma, {} as IntegrationRuntime, webhooks);
  return { runner, updates, ruleUpdates, logs, audits, emitted };
}

const running = {
  id: ID,
  tenantId: TENANT,
  organizationId: '22222222-2222-4222-8222-222222222222',
  integrationId: '33333333-3333-4333-8333-333333333333',
  ruleId: '44444444-4444-4444-8444-444444444444',
  ruleUid: 'r-1',
  action: 'DEPLOY',
  status: 'RUNNING',
  environment: 'PRODUCTION',
  queryText: 'index=main',
  commitSha: 'a'.repeat(40),
  externalId: null,
  startedAt: new Date(),
};

const report = (r: Partial<ExecutionReport>): ExecutionReport => ({
  succeeded: true,
  errorCode: null,
  externalId: 'SEP-r-1',
  observed: { exists: true, contentMatches: true },
  via: 'direct',
  ...r,
});

describe('operationOf', () => {
  it('maps actions and empty rollback snapshots', () => {
    expect(operationOf({ action: 'DEPLOY', queryText: 'q' } as never)).toBe('deploy');
    expect(operationOf({ action: 'UNDEPLOY', queryText: 'q' } as never)).toBe('delete');
    expect(operationOf({ action: 'ROLLBACK', queryText: 'q' } as never)).toBe('deploy');
    expect(operationOf({ action: 'ROLLBACK', queryText: '' } as never)).toBe('delete');
  });
});

describe('DeploymentRunner.finalize', () => {
  it('succeeds only when the target state is verified', async () => {
    const s = setup(running);
    await expect(s.runner.finalize(TENANT, ID, 'c', report({}))).resolves.toBe('succeeded');
    expect(s.updates[0]).toMatchObject({
      status: 'SUCCEEDED',
      errorCode: null,
      externalId: 'SEP-r-1',
    });
    expect(s.ruleUpdates[0]).toEqual({ deploymentStatus: 'DEPLOYED' });
    expect(s.audits[0]).toMatchObject({ action: 'deployment.succeeded', actorUserId: null });
    expect(s.emitted[0]).toMatchObject({ type: 'deployment.succeeded' });
  });

  it('fails when the deployed content differs or the rule is missing', async () => {
    for (const observed of [
      { exists: true, contentMatches: false },
      { exists: false, contentMatches: null },
    ]) {
      const s = setup(running);
      await expect(s.runner.finalize(TENANT, ID, 'c', report({ observed }))).resolves.toBe(
        'failed:deployment.verification_failed',
      );
      expect(s.updates[0]).toMatchObject({
        status: 'FAILED',
        errorCode: 'deployment.verification_failed',
      });
      expect(s.ruleUpdates[0]).toEqual({ deploymentStatus: 'FAILED' });
      expect(s.emitted[0]).toMatchObject({ type: 'deployment.failed' });
    }
  });

  it('verifies deletions by absence', async () => {
    const s = setup({ ...running, action: 'UNDEPLOY' });
    await s.runner.finalize(
      TENANT,
      ID,
      'c',
      report({ observed: { exists: true, contentMatches: null } }),
    );
    expect(s.updates[0]).toMatchObject({ status: 'FAILED' });
    const ok = setup({ ...running, action: 'UNDEPLOY' });
    await ok.runner.finalize(
      TENANT,
      ID,
      'c',
      report({ observed: { exists: false, contentMatches: null } }),
    );
    expect(ok.ruleUpdates[0]).toEqual({ deploymentStatus: 'NOT_DEPLOYED' });
  });

  it('never touches final or unapproved deployments', async () => {
    for (const status of ['SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED', 'PENDING_APPROVAL']) {
      const s = setup({ ...running, status });
      await expect(s.runner.finalize(TENANT, ID, 'c', report({}))).resolves.toBe('skipped:final');
      expect(s.updates).toHaveLength(0);
      expect(s.emitted).toHaveLength(0);
    }
  });

  it('records executor failures with their code', async () => {
    const s = setup(running);
    await s.runner.finalize(
      TENANT,
      ID,
      'c',
      report({ succeeded: false, errorCode: 'integration.auth_failed', observed: null }),
    );
    expect(s.updates[0]).toMatchObject({ status: 'FAILED', errorCode: 'integration.auth_failed' });
  });
});
